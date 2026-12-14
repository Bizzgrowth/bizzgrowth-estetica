import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  bucketDesde,
  leerCuentaServicio,
  type CambioCopiaExterna,
  type ResultadoPruebaCopiaExterna,
  type VistaCopiaExterna,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorValidacion } from '../../nucleo/errores-http';
import { CasosMfa } from '../identidad/casos-mfa';
import { AlmacenConectores } from './almacen-conectores';
import { booleano, objeto, OPCIONES_CONECTORES, type OpcionesConectores } from './casos-conectores';
import { probarBucket } from './gcs';
import { leerPolitica, repartirCopias, RETENCION_POR_DEFECTO, type PoliticaRetencion } from './retencion-gfs';

/**
 * La copia externa en Google Cloud (antes). Un solo dueño de toda su lógica: la tarjeta de «Conexiones»
 * (`/api/conexiones/copia-externa`), lo que lee el script del servidor (`/api/interno/respaldo/copia-externa*`) y la
 * política de copias viejas. La copia que se sube es la cifrada que ya hace el servidor cada noche; aquí solo se
 * guarda a dónde, a qué hora y cuántas copias se conservan. La clave de la cuenta de servicio se guarda cifrada y no
 * vuelve a salir hacia el panel.
 */

export const HORA_POR_DEFECTO = '04:00';
const PATRON_HORA = /^([01]\d|2[0-3]):[0-5]\d$/u;
/** Una copia «en curso» que lleva más de esto sin cerrar se da por fallida (el servidor corta a las 3 h). */
const MAX_EN_CURSO_MS = 4 * 3_600_000;

interface UltimaGuardada {
  fecha: string;
  estado: 'ok' | 'error' | 'en-curso';
  tamanoBytes: number | null;
  mensaje: string;
}

const textoLimpio = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/[^\p{L}\p{N} .,:;()«»/_-]/gu, '').slice(0, max) : '');

@Injectable()
export class CasosCopiaExterna {
  constructor(
    @Inject(AlmacenConectores) private readonly almacen: AlmacenConectores,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(CasosMfa) private readonly mfa: Pick<CasosMfa, 'exigirSegundoFactor'>,
    @Inject(OPCIONES_CONECTORES) private readonly opciones: OpcionesConectores,
  ) {}

  async vista(ahora: Date = new Date()): Promise<VistaCopiaExterna> {
    const fila = await this.almacen.leer('copia_externa');
    const d = fila?.datos ?? {};
    const politica = leerPolitica(d['retencion']);
    const guardada = d['ultima'] as UltimaGuardada | undefined;
    let ultima: VistaCopiaExterna['ultima'] = null;
    if (guardada && typeof guardada.fecha === 'string') {
      ultima = { fecha: guardada.fecha, estado: guardada.estado, tamanoBytes: guardada.tamanoBytes ?? null, mensaje: guardada.mensaje ?? '' };
      if (ultima.estado === 'en-curso' && ahora.getTime() - new Date(ultima.fecha).getTime() > MAX_EN_CURSO_MS) {
        ultima = { ...ultima, estado: 'error', mensaje: 'La copia no terminó. Se vuelve a intentar a la próxima hora programada.' };
      }
    }
    return {
      activa: fila?.encendido ?? false,
      bucket: (d['bucket'] as string | undefined) ?? null,
      cuentaServicio: { guardada: !!fila?.secretoCifrado, correo: (d['correo'] as string | undefined) ?? null },
      hora: typeof d['hora'] === 'string' && PATRON_HORA.test(d['hora']) ? d['hora'] : HORA_POR_DEFECTO,
      retencion: politica.ok ? politica.politica : RETENCION_POR_DEFECTO,
      ultima,
    };
  }

  async guardar(contexto: Contexto, cuerpo: unknown): Promise<VistaCopiaExterna> {
    const origen = objeto(cuerpo) as Record<string, unknown> & Partial<Record<keyof CambioCopiaExterna, unknown>>;
    const actual = await this.almacen.leer('copia_externa');
    const datos: Record<string, unknown> = {};
    let secreto: string | null | undefined;
    let huella: string | null | undefined;

    const cuentaCruda = origen['cuentaServicioJson'];
    if (cuentaCruda !== undefined) {
      if (cuentaCruda === null || cuentaCruda === '') {
        secreto = null;
        datos['proyecto'] = null;
        datos['correo'] = null;
      } else {
        const leida = leerCuentaServicio(typeof cuentaCruda === 'string' ? cuentaCruda : '');
        if (!leida.ok) throw new ErrorValidacion(leida.motivo, [{ campo: 'cuentaServicioJson', mensaje: leida.motivo }]);
        secreto = (cuentaCruda as string).trim();
        huella = leida.idClave.slice(-4);
        datos['proyecto'] = leida.proyecto;
        datos['correo'] = leida.correo;
      }
    }
    if (origen['bucket'] !== undefined) {
      if (origen['bucket'] === null || origen['bucket'] === '') datos['bucket'] = null;
      else {
        const bucket = bucketDesde(typeof origen['bucket'] === 'string' ? origen['bucket'] : '');
        if (!bucket) {
          throw new ErrorValidacion('No reconocemos el nombre del bucket.', [
            { campo: 'bucket', mensaje: 'Escribe el nombre (minúsculas, números, guiones), o pega gs://… o el enlace de la consola.' },
          ]);
        }
        datos['bucket'] = bucket;
      }
    }
    if (origen['hora'] !== undefined) {
      if (typeof origen['hora'] !== 'string' || !PATRON_HORA.test(origen['hora'])) {
        throw new ErrorValidacion('La hora no es válida.', [{ campo: 'hora', mensaje: 'Escríbela como HH:MM, de 00:00 a 23:59.' }]);
      }
      datos['hora'] = origen['hora'];
    }
    if (origen['retencion'] !== undefined) {
      const previa = leerPolitica(actual?.datos['retencion']);
      const nueva = leerPolitica(origen['retencion'], previa.ok ? previa.politica : RETENCION_POR_DEFECTO);
      if (!nueva.ok) throw new ErrorValidacion(nueva.motivo, [{ campo: 'retencion', mensaje: nueva.motivo }]);
      datos['retencion'] = nueva.politica;
    }

    const activa = booleano(origen, 'activa');
    const destinoNuevo = typeof secreto === 'string' || (datos['bucket'] !== undefined && datos['bucket'] !== (actual?.datos['bucket'] ?? null));
    if (destinoNuevo) await this.mfa.exigirSegundoFactor(contexto, origen['codigoSegundoFactor']);

    const tendraCuenta = secreto === undefined ? !!actual?.secretoCifrado : secreto !== null;
    const tendraBucket = datos['bucket'] === undefined ? !!actual?.datos['bucket'] : datos['bucket'] !== null;
    // Sin cuenta o sin bucket no se puede seguir encendida.
    const encendidoFinal = activa ?? actual?.encendido ?? false;
    const apagarPorFalta = encendidoFinal && (!tendraCuenta || !tendraBucket);
    if (activa === true) {
      if (!tendraCuenta || !tendraBucket) throw new ErrorConflicto('Para encenderla hace falta la cuenta de servicio y el nombre del bucket.');
      if (destinoNuevo || actual?.pruebaOk !== true) throw new ErrorConflicto('Antes de encenderla, prueba la conexión: tiene que salir bien con esta cuenta y este bucket.');
    }

    await this.almacen.guardar(
      'copia_externa',
      {
        ...(activa !== undefined || apagarPorFalta ? { encendido: apagarPorFalta ? false : activa } : {}),
        datos,
        ...(secreto !== undefined ? { secreto, huella: secreto === null ? null : (huella ?? null) } : {}),
        olvidarPrueba: secreto !== undefined || datos['bucket'] !== undefined,
      },
      contexto.actor.id,
    );
    await this.auditar(contexto, {
      campos: Object.keys(datos).filter(c => c !== 'proyecto' && c !== 'correo').concat(secreto !== undefined ? ['cuentaServicioJson'] : []),
      activa: activa ?? null,
    });
    return this.vista();
  }

  async probar(contexto: Contexto): Promise<ResultadoPruebaCopiaExterna> {
    const fila = await this.almacen.leer('copia_externa');
    const bucket = (fila?.datos['bucket'] as string | undefined) ?? null;
    const json = this.almacen.secreto(fila);
    let ok = false;
    let mensaje: string;
    if (!json || !bucket) {
      mensaje = 'Faltan datos para probar: el archivo de la cuenta de servicio y el nombre del bucket.';
    } else {
      let cuenta: { client_email: string; private_key: string } | null = null;
      try {
        cuenta = JSON.parse(json) as { client_email: string; private_key: string };
      } catch {
        cuenta = null;
      }
      if (!cuenta) mensaje = 'El archivo guardado no se puede leer. Vuelve a subirlo.';
      else {
        const r = await probarBucket(cuenta, bucket, this.opciones.fetchGcs ? { fetch: this.opciones.fetchGcs } : {});
        ok = r.ok;
        mensaje = r.mensaje;
      }
    }
    await this.almacen.anotarPrueba('copia_externa', ok, mensaje);
    await this.auditar(contexto, { prueba: ok });
    return { ok, mensaje };
  }

  //*********************************************//
  //****  Para el script del servidor          ****//
  //*********************************************//

  /** Lo necesario para subir, solo si está encendida y completa. Queda en la auditoría (sin valores). */
  async credencial(): Promise<
    { encendido: false } | { encendido: true; bucket: string; cuentaServicio: unknown; claveCustodia: string | null; hora: string; retencion: PoliticaRetencion }
  > {
    const fila = await this.almacen.leer('copia_externa');
    const bucket = (fila?.datos['bucket'] as string | undefined) ?? null;
    const json = this.almacen.secreto(fila);
    if (!fila?.encendido || !bucket || !json) return { encendido: false };
    let cuentaServicio: unknown;
    try {
      cuentaServicio = JSON.parse(json);
    } catch {
      return { encendido: false };
    }
    await this.auditor.registrar({
      cuentaId: null,
      actorId: null,
      accion: 'conector_credencial_entregada',
      recurso: 'conector',
      recursoId: null,
      despues: { servicio: 'copia_externa', a: 'respaldo del servidor' },
      solicitudId: randomUUID(),
    });
    const vista = await this.vista();
    return { encendido: true, bucket, cuentaServicio, claveCustodia: (fila.datos['claveCustodia'] as string | undefined) ?? null, hora: vista.hora, retencion: vista.retencion };
  }

  /** El servidor informa cómo va: `{ estado: 'ok'|'error'|'en-curso' (o ok: boolean), detalle, tamanoBytes }`. Sin datos ni secretos. */
  async resultado(cuerpo: unknown, ahora: Date = new Date()): Promise<{ anotado: true }> {
    const origen = objeto(cuerpo);
    let estado: UltimaGuardada['estado'];
    if (origen['estado'] === 'ok' || origen['estado'] === 'error' || origen['estado'] === 'en-curso') estado = origen['estado'];
    else if (typeof origen['ok'] === 'boolean') estado = origen['ok'] ? 'ok' : 'error';
    else throw new ErrorValidacion('Falta el estado.', [{ campo: 'estado', mensaje: 'ok, error o en-curso.' }]);
    const bytes = origen['tamanoBytes'];
    const tamanoBytes = typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? Math.floor(bytes) : null;
    const porDefecto = estado === 'ok' ? 'Copia subida.' : estado === 'en-curso' ? 'Subiendo la copia.' : 'La copia no subió.';
    const ultima: UltimaGuardada = { fecha: ahora.toISOString(), estado, tamanoBytes, mensaje: textoLimpio(origen['detalle']) || porDefecto };
    await this.almacen.mezclarDatos('copia_externa', { ultima });
    return { anotado: true };
  }

  /**
   * El servidor pregunta qué borrar del bucket: le manda los nombres que hay en `diario/` y se le devuelve cuáles
   * sobran según la política del negocio. Nunca incluye la copia más reciente. Si la copia está apagada, nada.
   */
  async podar(cuerpo: unknown): Promise<{ borrar: string[]; conservar: string[] }> {
    const origen = objeto(cuerpo);
    const nombres = origen['nombres'];
    if (!Array.isArray(nombres) || nombres.length > 5000 || nombres.some(n => typeof n !== 'string')) {
      throw new ErrorValidacion('Faltan los nombres.', [{ campo: 'nombres', mensaje: 'Una lista de nombres de paquetes.' }]);
    }
    const fila = await this.almacen.leer('copia_externa');
    if (!fila?.encendido) return { borrar: [], conservar: nombres as string[] };
    const politica = leerPolitica(fila.datos['retencion']);
    return repartirCopias(nombres as string[], politica.ok ? politica.politica : RETENCION_POR_DEFECTO);
  }

  private async auditar(contexto: Contexto, despues: Record<string, unknown>): Promise<void> {
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'prueba' in despues ? 'conector_probado' : 'conector_guardado',
      recurso: 'conector',
      recursoId: null,
      despues: { servicio: 'copia_externa', ...despues },
      solicitudId: contexto.solicitudId,
    });
  }
}
