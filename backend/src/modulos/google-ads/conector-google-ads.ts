import { Inject, Injectable } from '@nestjs/common';
import {
  EVENTOS_GOOGLE_ADS,
  EVENTO_GOOGLE_ADS,
  idAccionConversionDesde,
  idClienteGoogleAdsDesde,
  idClienteLegible,
  leerCuentaServicio,
  type ConteoEnviosGoogleAds,
  type EventoGoogleAds,
  type ResultadoConector,
  type VistaConectorGoogleAds,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorValidacion } from '../../nucleo/errores-http';
import { AlmacenConectores, type FilaConector } from '../conectores-servicios/almacen-conectores';
import { booleano, objeto } from '../conectores-servicios/casos-conectores';
import { CasosMfa } from '../identidad/casos-mfa';
import { ClienteGoogleAds, type CuentaServicioGoogle } from './cliente-google-ads';
import { accionesGuardadas, cuerpoIngesta, estadoGoogleAds, eventoDePrueba, idClienteGuardado, sinDatos } from './reglas-google-ads';

/**
 * La fila «Google Ads» de «Conexiones»: ver, guardar, «Probar conexión» (`validateOnly`: Google revisa todo y no
 * registra nada) y el interruptor por línea de WhatsApp. El archivo de la cuenta de servicio va cifrado en
 * `secreto_cifrado` y nunca vuelve al panel: solo su correo. Subir otro pide el segundo factor. Encender exige el ID de
 * cliente, la cuenta de servicio, al menos una acción y una prueba buena; al encender se anota `desde`: lo que pasó
 * antes no se envía.
 */

const SERVICIO = 'google_ads' as const;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function resultado(ok: boolean | null, en: Date | null, mensaje: string | null): ResultadoConector | null {
  return ok === null || !en ? null : { ok, en: en.toISOString(), mensaje: mensaje ?? '' };
}

/** Lo que se ve en la fila, en palabras del negocio. Pura. */
export function resumenGoogleAds(fila: FilaConector | null): string {
  const { estado, faltan } = estadoGoogleAds(fila);
  if (estado === 'pendiente') return 'Sin conectar: no se envía nada a Google Ads.';
  if (estado === 'apagado') {
    const listos = faltan.length === 0 && fila?.pruebaOk === true ? ' Los datos están guardados y probados.' : '';
    return `Apagada: no se envía nada a Google Ads.${listos}`;
  }
  if (estado === 'falla') return `Encendida, pero la última prueba falló. ${fila?.pruebaDetalle ?? 'Revisa los datos y vuelve a probar.'} Mientras tanto, no se envía nada.`;
  if (estado === 'falta') return `Encendida, pero falta: ${faltan.join(', ').toLowerCase()}. Mientras tanto, no se envía nada.`;
  return 'Conectada: los eventos con acción de conversión se envían a Google Ads.';
}

/** La cuenta de servicio guardada, lista para firmar. null si no hay o no se puede leer. */
export function cuentaDeServicio(almacen: Pick<AlmacenConectores, 'secreto'>, fila: FilaConector | null): CuentaServicioGoogle | null {
  const crudo = almacen.secreto(fila);
  if (!crudo) return null;
  try {
    const d = JSON.parse(crudo) as Record<string, unknown>;
    return typeof d['client_email'] === 'string' && typeof d['private_key'] === 'string' ? { client_email: d['client_email'], private_key: d['private_key'] } : null;
  } catch {
    return null;
  }
}

@Injectable()
export class CasosConectorGoogleAds {
  constructor(
    @Inject(AlmacenConectores) private readonly almacen: AlmacenConectores,
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(CasosMfa) private readonly mfa: Pick<CasosMfa, 'exigirSegundoFactor'>,
    @Inject(ClienteGoogleAds) private readonly cliente: Pick<ClienteGoogleAds, 'ingerir' | 'olvidarToken'>,
  ) {}

  async vista(contexto: Contexto): Promise<VistaConectorGoogleAds> {
    const cuentaId = this.cuenta(contexto);
    const fila = await this.almacen.leer(SERVICIO);
    const { estado, faltan } = estadoGoogleAds(fila);
    const guardadas = accionesGuardadas(fila);
    const acciones = Object.fromEntries(EVENTOS_GOOGLE_ADS.map(e => [e, guardadas[e] ?? null])) as Record<EventoGoogleAds, string | null>;
    const lineas = await this.db.query<{ bandeja_id: number }>(`SELECT bandeja_id FROM google_ads_lineas WHERE cuenta_id = $1 AND NOT activo ORDER BY bandeja_id`, [cuentaId]);
    const conteos = await this.db.query<{ evento: EventoGoogleAds; estado: string; n: number | string }>(
      `SELECT evento, estado, count(*) AS n FROM google_ads_envios WHERE cuenta_id = $1 AND creado_en > now() - interval '30 days' GROUP BY evento, estado`,
      [cuentaId],
    );
    const envios: ConteoEnviosGoogleAds[] = EVENTOS_GOOGLE_ADS.map(evento => {
      const de = (e: string) => Number(conteos.rows.find(r => r.evento === evento && r.estado === e)?.n ?? 0);
      return { evento, enviados: de('enviado'), pendientes: de('pendiente'), omitidos: de('omitido'), fallidos: de('fallido') };
    });
    const fallo = await this.db.query<{ ultimo_error: string; actualizado_en: Date | string }>(
      `SELECT ultimo_error, actualizado_en FROM google_ads_envios WHERE cuenta_id = $1 AND estado = 'fallido' AND ultimo_error IS NOT NULL
       ORDER BY actualizado_en DESC LIMIT 1`,
      [cuentaId],
    );
    const f = fallo.rows[0];
    return {
      servicio: SERVICIO,
      estado,
      resumen: resumenGoogleAds(fila),
      encendido: fila?.encendido ?? false,
      origen: fila ? 'panel' : 'ninguno',
      faltan,
      ultimaPrueba: resultado(fila?.pruebaOk ?? null, fila?.pruebaEn ?? null, fila?.pruebaDetalle ?? null),
      actualizadoEn: iso(fila?.actualizadoEn ?? null),
      actualizadoPor: fila?.actualizadoPor ?? null,
      datos: {
        idCliente: idClienteLegible(idClienteGuardado(fila)),
        acciones,
        cuentaServicio: { guardada: !!fila?.secretoCifrado, correo: typeof fila?.datos['correoCuenta'] === 'string' ? (fila.datos['correoCuenta'] as string) : null },
        lineasApagadas: lineas.rows.map(r => Number(r.bandeja_id)),
        envios,
        ultimoFallo: f ? { mensaje: f.ultimo_error, en: new Date(f.actualizado_en).toISOString() } : null,
        enviosReales: estado === 'conectado',
      },
    };
  }

  async guardar(contexto: Contexto, cuerpo: unknown): Promise<VistaConectorGoogleAds> {
    const origen = objeto(cuerpo);
    const datos: Record<string, unknown> = {};
    const campos: string[] = [];

    let idCliente: string | null | undefined;
    if (origen['idCliente'] !== undefined) {
      const crudo = origen['idCliente'];
      idCliente = crudo === null || crudo === '' ? null : typeof crudo === 'string' ? idClienteGoogleAdsDesde(crudo) : null;
      if (crudo !== null && crudo !== '' && !idCliente) {
        throw new ErrorValidacion('Revisa el ID de cliente.', [{ campo: 'idCliente', mensaje: 'Son los 10 números de la cuenta de Google Ads (123-456-7890).' }]);
      }
      datos['idCliente'] = idCliente;
      campos.push('idCliente');
    }

    const actual = await this.almacen.leer(SERVICIO);
    if (origen['acciones'] !== undefined) {
      const crudas = objeto(origen['acciones']);
      const acciones: Record<string, string> = { ...accionesGuardadas(actual) };
      for (const [evento, valor] of Object.entries(crudas)) {
        if (!(EVENTOS_GOOGLE_ADS as readonly string[]).includes(evento)) {
          throw new ErrorValidacion('Evento desconocido.', [{ campo: 'acciones', mensaje: `No existe el evento «${evento}».` }]);
        }
        if (valor === null || valor === '') {
          delete acciones[evento];
          continue;
        }
        const id = typeof valor === 'string' ? idAccionConversionDesde(valor) : null;
        if (!id) {
          const nombre = EVENTO_GOOGLE_ADS[evento as EventoGoogleAds].nombre;
          throw new ErrorValidacion(`Revisa la acción de «${nombre}».`, [{ campo: `acciones.${evento}`, mensaje: 'Pega el número de la acción o la dirección de su página en Google Ads.' }]);
        }
        acciones[evento] = id;
      }
      datos['acciones'] = acciones;
      campos.push('acciones');
    }

    let secreto: string | null | undefined;
    if (origen['cuentaServicioJson'] !== undefined) {
      const crudo = origen['cuentaServicioJson'];
      if (crudo === null || crudo === '') {
        secreto = null;
        datos['correoCuenta'] = null;
        datos['proyecto'] = null;
      } else {
        const leida = leerCuentaServicio(typeof crudo === 'string' ? crudo : null);
        if (!leida.ok) throw new ErrorValidacion(leida.motivo, [{ campo: 'cuentaServicioJson', mensaje: leida.motivo }]);
        await this.mfa.exigirSegundoFactor(contexto, origen['codigoSegundoFactor']);
        secreto = (crudo as string).trim();
        datos['correoCuenta'] = leida.correo;
        datos['proyecto'] = leida.proyecto;
      }
      campos.push('cuentaServicio');
      this.cliente.olvidarToken();
    }

    const encendido = booleano(origen, 'encendido');
    // Cambiar a dónde o con qué se envía obliga a probar de nuevo.
    const cambiaConexion = campos.length > 0;
    if (encendido === true && !actual?.encendido) {
      const futura: FilaConector | null = actual
        ? {
            ...actual,
            datos: { ...actual.datos, ...datos },
            secretoCifrado: secreto === undefined ? actual.secretoCifrado : secreto === null ? null : 'x',
            pruebaOk: cambiaConexion ? null : actual.pruebaOk,
          }
        : null;
      const { faltan } = estadoGoogleAds(futura ? { ...futura, encendido: true } : null);
      if (!futura || faltan.length > 0) {
        throw new ErrorConflicto('Antes de encenderla, guarda el ID de cliente, la cuenta de servicio y al menos una acción, y prueba la conexión.');
      }
      datos['desde'] = new Date().toISOString();
    }
    // Sin cuenta de servicio no se puede enviar: quitarla apaga la fila.
    const apagar = secreto === null ? { encendido: false } : {};
    await this.almacen.guardar(
      SERVICIO,
      {
        ...(encendido !== undefined ? { encendido } : {}),
        ...apagar,
        datos,
        ...(secreto !== undefined ? { secreto, huella: null } : {}),
        olvidarPrueba: cambiaConexion,
      },
      contexto.actor.id,
    );
    await this.auditar(contexto, 'conector_guardado', { campos, encendido: secreto === null ? false : (encendido ?? null) });
    return this.vista(contexto);
  }

  /**
   * «Probar conexión»: un evento inventado (un correo de ejemplo con hash, sin ninguna persona) por cada acción
   * guardada, con `validateOnly`. Google revisa la cuenta, la acción, los permisos y el formato, y no registra nada.
   */
  async probar(contexto: Contexto): Promise<VistaConectorGoogleAds> {
    const fila = await this.almacen.leer(SERVICIO);
    const cuenta = cuentaDeServicio(this.almacen, fila);
    const idCliente = idClienteGuardado(fila);
    const acciones = Object.entries(accionesGuardadas(fila)) as [EventoGoogleAds, string][];
    let r: { ok: boolean; mensaje: string };
    if (!cuenta) r = { ok: false, mensaje: 'Falta el archivo de la cuenta de servicio.' };
    else if (!idCliente) r = { ok: false, mensaje: 'Falta el ID de cliente de Google Ads.' };
    else if (acciones.length === 0) r = { ok: false, mensaje: 'Falta al menos una acción de conversión.' };
    else {
      r = { ok: true, mensaje: `Funciona: Google aceptó ${acciones.length === 1 ? 'la acción' : `las ${acciones.length} acciones`} sin registrar nada.` };
      for (const [evento, idAccion] of acciones) {
        const res = await this.cliente.ingerir(cuenta, cuerpoIngesta({ idCliente, idAccion, eventos: [eventoDePrueba(new Date())], validateOnly: true }));
        if (res.tipo === 'ok' || res.tipo === 'duplicado') continue;
        r = { ok: false, mensaje: `${EVENTO_GOOGLE_ADS[evento].nombre}: ${sinDatos(res.mensaje)}` };
        break;
      }
    }
    if (fila) await this.almacen.anotarPrueba(SERVICIO, r.ok, r.mensaje);
    await this.auditar(contexto, 'conector_probado', { prueba: r.ok });
    const vista = await this.vista(contexto);
    return fila ? vista : { ...vista, ultimaPrueba: { ok: r.ok, en: new Date().toISOString(), mensaje: r.mensaje } };
  }

  /** «Enviar a Google Ads» de una línea de WhatsApp (bandeja de Chatwoot). Sin fila, la línea envía. */
  async linea(contexto: Contexto, crudo: string, cuerpo: unknown): Promise<VistaConectorGoogleAds> {
    const cuentaId = this.cuenta(contexto);
    const bandeja = Number(crudo);
    if (!/^\d{1,9}$/u.test(crudo) || !Number.isSafeInteger(bandeja) || bandeja <= 0) {
      throw new ErrorValidacion('Línea no válida.', [{ campo: 'bandeja', mensaje: 'Línea no válida.' }]);
    }
    const activo = booleano(objeto(cuerpo), 'activo');
    if (activo === undefined) throw new ErrorValidacion('Falta «activo».', [{ campo: 'activo', mensaje: 'Sí o no.' }]);
    await this.db.query(
      `INSERT INTO google_ads_lineas (cuenta_id, bandeja_id, activo, cambiado_en, cambiado_por) VALUES ($1, $2, $3, now(), $4)
       ON CONFLICT (cuenta_id, bandeja_id) DO UPDATE SET activo = EXCLUDED.activo, cambiado_en = now(), cambiado_por = EXCLUDED.cambiado_por`,
      [cuentaId, bandeja, activo, contexto.actor.id],
    );
    await this.auditar(contexto, 'google_ads_linea', { bandeja: String(bandeja), activo });
    return this.vista(contexto);
  }

  private cuenta(contexto: Contexto): string {
    if (!contexto.cuentaId) throw new ErrorValidacion('Falta la cuenta.', [{ campo: 'cuenta', mensaje: 'Entra con una cuenta del negocio.' }]);
    return contexto.cuentaId;
  }

  private async auditar(contexto: Contexto, accion: string, despues: Record<string, unknown>): Promise<void> {
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion,
      recurso: 'conector',
      recursoId: null,
      despues: { servicio: SERVICIO, ...despues },
      solicitudId: contexto.solicitudId,
    });
  }
}
