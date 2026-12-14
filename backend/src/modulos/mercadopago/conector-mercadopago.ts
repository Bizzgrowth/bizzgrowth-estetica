import { Inject, Injectable } from '@nestjs/common';
import {
  claveAvisosMercadoPagoDesde,
  tokenMercadoPagoDesde,
  type EstadoConector,
  type ResultadoConector,
  type VistaConectorMercadoPago,
} from '../../comun/contratos';
import { probarMercadoPago, mensajeMercadoPago, type OpcionesMercadoPago } from '../../integraciones/mercadopago/cliente';
import { Auditor } from '../../nucleo/auditor';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorValidacion } from '../../nucleo/errores-http';
import { CasosMfa } from '../identidad/casos-mfa';
import { AlmacenConectores, type FilaConector } from '../conectores-servicios/almacen-conectores';
import { booleano, objeto } from '../conectores-servicios/casos-conectores';

/**
 * La fila de Mercado Pago del módulo «Conexiones»: ver, guardar y «Probar conexión». El
 * Access Token va en `secreto_cifrado`; la clave secreta de los avisos, cifrada con la misma llave, en
 * `datos.claveAvisosCifrada`. Ninguno vuelve al panel: solo sus 4 últimos caracteres. Guardar un secreto pide el código
 * del segundo factor. Encender exige los dos datos y una prueba buena.
 */

export const OPCIONES_MERCADO_PAGO = 'OPCIONES_MERCADO_PAGO';

export interface OpcionesConectorMercadoPago {
  entorno: NodeJS.ProcessEnv;
  /** Para las pruebas: el `fetch` y la dirección base (un servidor falso). */
  http?: OpcionesMercadoPago;
}

/** Ruta pública que recibe los avisos de Mercado Pago (la sirve `ControladorAvisosMercadoPago`). */
export const RUTA_AVISOS_MERCADO_PAGO = '/api/webhooks/mercadopago';

/**
 * La dirección que se pega en Mercado Pago para los avisos: la dirección pública del panel (`CRM_PANEL_URL`, la misma
 * que usa el aviso de Meta; su `/api/` llega a esta API) más la ruta de avisos. Solo https: Mercado Pago entrega los
 * avisos a una dirección pública. null si no está o no es https. Pura.
 */
export function direccionAvisosMercadoPago(entorno: NodeJS.ProcessEnv): string | null {
  try {
    const url = new URL((entorno['CRM_PANEL_URL'] ?? '').trim());
    return url.protocol === 'https:' && !url.username && !url.password ? `${url.origin}${RUTA_AVISOS_MERCADO_PAGO}` : null;
  } catch {
    return null;
  }
}

/** Lo guardado de la clave de los avisos dentro de `datos`. */
export function claveAvisosCifrada(fila: FilaConector | null): string | null {
  const valor = fila?.datos['claveAvisosCifrada'];
  return typeof valor === 'string' && valor ? valor : null;
}

/**
 * El estado de la fila de Mercado Pago. Lo usan la vista, la pasarela (que solo cobra de verdad si es `conectado`) y
 * el semáforo. Pura.
 * - `pendiente` («Sin conectar»): nada guardado y apagada.
 * - `apagado`: con algo guardado, pero el interruptor apagado.
 * - `falta`: encendida, pero falta un dato o probar la conexión.
 * - `falla`: encendida, con los dos datos, pero la última prueba salió mal.
 * - `conectado`: encendida, con los dos datos y la última prueba bien.
 */
export function estadoMercadoPago(fila: FilaConector | null): { estado: EstadoConector; faltan: string[] } {
  const faltan: string[] = [];
  if (!fila?.secretoCifrado) faltan.push('La clave de acceso (Access Token)');
  if (!claveAvisosCifrada(fila)) faltan.push('La clave secreta de los avisos');
  if (!fila?.encendido) return { estado: faltan.length === 2 ? 'pendiente' : 'apagado', faltan };
  if (faltan.length === 0 && fila.pruebaOk === false) return { estado: 'falla', faltan: ['Que la prueba de conexión salga bien'] };
  if (faltan.length === 0 && fila.pruebaOk !== true) faltan.push('Probar la conexión');
  return { estado: faltan.length ? 'falta' : 'conectado', faltan };
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function resultado(ok: boolean | null, en: Date | null, mensaje: string | null): ResultadoConector | null {
  return ok === null || !en ? null : { ok, en: en.toISOString(), mensaje: mensaje ?? '' };
}

/** Lo que se ve en la fila, en palabras del negocio. */
export function resumenMercadoPago(fila: FilaConector | null): string {
  const { estado, faltan } = estadoMercadoPago(fila);
  const problema = fila?.usoOk === false && fila.usoDetalle ? ` Último problema: ${fila.usoDetalle}` : '';
  if (estado === 'pendiente') return 'Sin conectar: los enlaces de pago son de prueba y no cobran nada de verdad.';
  if (estado === 'apagado') {
    const listos = faltan.length === 0 && fila?.pruebaOk === true ? ' Los datos están guardados y probados.' : '';
    return `Apagada: los enlaces de pago son de prueba y no cobran nada de verdad.${listos}`;
  }
  if (estado === 'falla') return `Encendida, pero la última prueba falló. ${fila?.pruebaDetalle ?? 'Revisa los dos datos y vuelve a probar.'} Mientras tanto, los cobros nuevos quedan sin enlace.`;
  if (estado === 'falta') return `Encendida, pero falta: ${faltan.join(', ').toLowerCase()}. Mientras tanto, los cobros nuevos quedan sin enlace.`;
  return `Conectada: los cobros nuevos llevan un enlace de pago real. Un pago aprobado espera la revisión de una persona.${problema}`;
}

@Injectable()
export class CasosConectorMercadoPago {
  constructor(
    @Inject(AlmacenConectores) private readonly almacen: AlmacenConectores,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(CasosMfa) private readonly mfa: Pick<CasosMfa, 'exigirSegundoFactor'>,
    @Inject(OPCIONES_MERCADO_PAGO) private readonly opciones: OpcionesConectorMercadoPago,
  ) {}

  async vista(): Promise<VistaConectorMercadoPago> {
    const fila = await this.almacen.leer('mercadopago');
    const { estado, faltan } = estadoMercadoPago(fila);
    return {
      servicio: 'mercadopago',
      estado,
      resumen: resumenMercadoPago(fila),
      encendido: fila?.encendido ?? false,
      origen: fila?.secretoCifrado ? 'panel' : 'ninguno',
      faltan,
      ultimaPrueba: resultado(fila?.pruebaOk ?? null, fila?.pruebaEn ?? null, fila?.pruebaDetalle ?? null),
      actualizadoEn: iso(fila?.actualizadoEn ?? null),
      actualizadoPor: fila?.actualizadoPor ?? null,
      datos: {
        tokenGuardado: !!fila?.secretoCifrado,
        huellaToken: fila?.huella ?? null,
        claveAvisosGuardada: !!claveAvisosCifrada(fila),
        huellaClaveAvisos: typeof fila?.datos['huellaClaveAvisos'] === 'string' ? (fila.datos['huellaClaveAvisos'] as string) : null,
        direccionAvisos: direccionAvisosMercadoPago(this.opciones.entorno),
        cobrosReales: estado === 'conectado',
      },
    };
  }

  async guardar(contexto: Contexto, cuerpo: unknown): Promise<VistaConectorMercadoPago> {
    const origen = objeto(cuerpo);
    const leerSecreto = (campo: string, normalizar: (t: string) => string | null, mensaje: string): string | null | undefined => {
      const valor = origen[campo];
      if (valor === undefined) return undefined;
      if (valor === null || valor === '') return null;
      const limpio = typeof valor === 'string' ? normalizar(valor) : null;
      if (!limpio) throw new ErrorValidacion(mensaje, [{ campo, mensaje }]);
      return limpio;
    };
    const token = leerSecreto('accessToken', tokenMercadoPagoDesde, 'Pega el Access Token completo, tal como lo muestra Mercado Pago.');
    const claveAvisos = leerSecreto('claveAvisos', claveAvisosMercadoPagoDesde, 'Pega la clave secreta de los avisos completa, sin espacios.');
    const encendido = booleano(origen, 'encendido');
    if (typeof token === 'string' || typeof claveAvisos === 'string') {
      await this.mfa.exigirSegundoFactor(contexto, origen['codigoSegundoFactor']);
    }
    const actual = await this.almacen.leer('mercadopago');
    const cambiaToken = token !== undefined;
    if (encendido === true) {
      const tendraToken = token === undefined ? !!actual?.secretoCifrado : token !== null;
      const tendraClave = claveAvisos === undefined ? !!claveAvisosCifrada(actual) : claveAvisos !== null;
      if (!tendraToken || !tendraClave || cambiaToken || actual?.pruebaOk !== true) {
        throw new ErrorConflicto('Antes de encenderla, guarda el Access Token y la clave de los avisos y prueba la conexión.');
      }
    }
    const datos: Record<string, unknown> = {};
    if (claveAvisos !== undefined) {
      datos['claveAvisosCifrada'] = claveAvisos === null ? null : this.almacen.cifrarAparte(claveAvisos);
      datos['huellaClaveAvisos'] = claveAvisos === null ? null : claveAvisos.slice(-4);
    }
    // Sin Access Token no se puede cobrar: borrarlo apaga la fila.
    const apagar = token === null ? { encendido: false } : {};
    await this.almacen.guardar(
      'mercadopago',
      {
        ...(encendido !== undefined ? { encendido } : {}),
        ...apagar,
        datos,
        ...(token !== undefined ? { secreto: token, huella: token === null ? null : token.slice(-4) } : {}),
        olvidarPrueba: cambiaToken,
      },
      contexto.actor.id,
    );
    await this.auditar(contexto, {
      campos: [...(token !== undefined ? ['accessToken'] : []), ...(claveAvisos !== undefined ? ['claveAvisos'] : [])],
      encendido: token === null ? false : (encendido ?? null),
    });
    return this.vista();
  }

  /** Solo lee: una búsqueda de pagos por una referencia que no existe. No crea ningún cobro. */
  async probar(contexto: Contexto): Promise<VistaConectorMercadoPago> {
    const fila = await this.almacen.leer('mercadopago');
    const token = this.almacen.secreto(fila);
    let r: { ok: boolean; mensaje: string };
    if (!token) r = { ok: false, mensaje: 'Falta el Access Token de Mercado Pago.' };
    else {
      try {
        r = await probarMercadoPago(token, this.opciones.http ?? {});
      } catch (error) {
        r = { ok: false, mensaje: mensajeMercadoPago(error) };
      }
    }
    if (fila) await this.almacen.anotarPrueba('mercadopago', r.ok, r.mensaje);
    await this.auditar(contexto, { prueba: r.ok });
    const vista = await this.vista();
    // Sin nada guardado no se crea una fila vacía: la prueba se devuelve, pero no se anota.
    return fila ? vista : { ...vista, ultimaPrueba: { ok: r.ok, en: new Date().toISOString(), mensaje: r.mensaje } };
  }

  private async auditar(contexto: Contexto, despues: Record<string, unknown>): Promise<void> {
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'prueba' in despues ? 'conector_probado' : 'conector_guardado',
      recurso: 'conector',
      recursoId: null,
      despues: { servicio: 'mercadopago', ...despues },
      solicitudId: contexto.solicitudId,
    });
  }
}
