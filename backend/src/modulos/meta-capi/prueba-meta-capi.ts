import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntradaProbarMetaLinea, PruebaEnvioMeta, TipoLineaWhatsapp } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { ErrorConflicto, ErrorValidacion } from '../../nucleo/errores-http';
import { ConsultaChatwoot } from '../chatwoot-app/consulta-chatwoot';
import { SalidaPaginaNegocio, TIEMPO_PAGINA_MS, resultadoPagina, type PuertoMetaCapi } from './ejecutor-meta-capi';
import { leerEstadoEnvioMeta } from './estado-envio-meta';
import { avisoPagina, configuracionMetaCapi, contactosPruebaMetaCapi, modoMetaCapi, sinDatos } from './reglas-meta-capi';

/**
 * «Probar» en una línea de «Conexiones». Manda UN aviso de prueba a la página del negocio
 * (`CRM_META_CAPI_PAGINA_URL`) con el `test_event_code` de Meta, para validar en el Administrador de eventos sin
 * activar el envío real. Garantías (las fija `backend/test/meta-lineas.test.ts`):
 *  · Nunca un cliente: la persona es SIEMPRE el primer contacto del equipo de `CRM_META_CAPI_PRUEBA_CONTACTOS`, leído
 *    de Chatwoot por su id. Sin ese contacto, no hay prueba.
 *  · Siempre con el código de prueba (el que se escribe, el guardado en la cuenta o `CRM_META_CAPI_TEST_CODE`). Sin
 *    código, no hay prueba.
 *  · No pasa por la cola (`meta_capi_envios`) ni toca el interruptor de la cuenta ni el de la línea: funciona con ellos
 *    apagados y no hace que salga nada más. Es la ÚNICA salida a la página que no exige las tres capas.
 *  · Respeta el tope General (`CRM_META_CAPI`): con `apagado` no sale ni la prueba (es el corte del servidor). Con
 *    `prueba` o `encendido` sí.
 *  · Lleva `appointment_date` de hoy (zona del negocio): la página arma entonces `schedule_<teléfono>_<fecha>` y su marca
 *    permanente contra duplicados no gasta la del contacto del equipo para siempre; el mismo contacto se puede probar una
 *    vez al día (la segunda sale como «duplicado» en el registro de la página).
 *  · Una prueba a la vez por proceso.
 * La página contesta antes de llamar a Meta; lo que dijo Meta se lee después de su registro (`GET ?log=`, el mismo de
 * `ops/compose/prod/verificar-meta-pagina.sh`), dos veces como mucho. Ni el secreto, ni el teléfono, ni el correo del
 * contacto llegan a la respuesta, al registro del CRM o a la auditoría.
 *
 * `action_source`: lo pone la página (`chat`, avance). Es el que corresponde también a una línea por
 * QR: la guía de Meta «Conversions API for Business Messaging»
 * (https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging, consultada)
 * limita `business_messaging` a Purchase, LeadSubmitted, InitiateCheckout, AddToCart, ViewContent, OrderCreated,
 * OrderShipped, OrderDelivered, OrderCanceled, OrderReturned, CartAbandoned, QualifiedLead, RatingProvided y
 * ReviewProvided (Schedule no está) y pide `ctwa_clid` o `page_id`, que una línea por QR no tiene. `chat` es
 * «Conversion was made via a messaging app, SMS, or online messaging feature» (documentación de Meta del evento de
 * servidor, «Server Event»).
 */

/** Lo que se lee de Chatwoot: un contacto por su id. */
export type PuertoContacto = Pick<ConsultaChatwoot, 'contacto'>;

/** Lo que se busca en el registro de la página para la prueba. */
export type RespuestaMetaRegistro = NonNullable<PruebaEnvioMeta['meta']>;

const FBTRACE = /^[A-Za-z0-9_-]{1,64}$/;

/** Los objetos JSON del registro de la página: un arreglo, un objeto con un arreglo, o una línea JSON por renglón. */
function objetosDelRegistro(texto: string): Record<string, unknown>[] {
  const comoObjeto = (x: unknown): Record<string, unknown> | null => {
    if (typeof x === 'string') {
      const i = x.indexOf('{');
      if (i < 0) return null;
      try {
        return comoObjeto(JSON.parse(x.slice(i)));
      } catch {
        return null;
      }
    }
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
  };
  try {
    const todo: unknown = JSON.parse(texto);
    const lista = Array.isArray(todo) ? todo : todo && typeof todo === 'object' ? Object.values(todo).find(Array.isArray) : null;
    if (Array.isArray(lista)) return lista.map(comoObjeto).filter((o): o is Record<string, unknown> => o !== null);
  } catch {
    // Una línea por renglón.
  }
  return texto
    .split(/\r?\n/)
    .map(comoObjeto)
    .filter((o): o is Record<string, unknown> => o !== null);
}

/**
 * Lo que Meta contestó a la prueba, según el registro de la página: la ÚLTIMA línea cuyo `event_id` lleva el teléfono
 * del contacto de prueba. Pura y tolerante (el formato es de la página): `status` o `http_code`; `meta_response` o
 * `response` con `events_received`, `fbtrace_id` y `error`; `skipped` «duplicado». `encontrado: false` si no está.
 */
export function respuestaMetaEnRegistro(texto: string, telefonoDigitos: string | null): RespuestaMetaRegistro {
  const vacio: RespuestaMetaRegistro = { encontrado: false, estado: null, eventosRecibidos: null, fbtraceId: null, duplicado: false, error: null };
  if (!telefonoDigitos) return vacio;
  const linea = objetosDelRegistro(texto)
    .filter(o => JSON.stringify(o).includes(telefonoDigitos))
    .at(-1);
  if (!linea) return vacio;
  const o = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
  const respuesta = o(linea['meta_response'] ?? linea['response']);
  const error = o(respuesta['error'] ?? linea['error']);
  const estado = Number(linea['status'] ?? linea['http_code']);
  const recibidos = Number(respuesta['events_received']);
  const traza = respuesta['fbtrace_id'] ?? error['fbtrace_id'];
  const textoError = [error['error_user_msg'], error['message'], typeof linea['error'] === 'string' ? linea['error'] : null].find(x => typeof x === 'string' && x.trim());
  return {
    encontrado: true,
    estado: Number.isSafeInteger(estado) && estado > 0 ? estado : null,
    eventosRecibidos: Number.isSafeInteger(recibidos) && recibidos >= 0 ? recibidos : null,
    fbtraceId: typeof traza === 'string' && FBTRACE.test(traza) ? traza : null,
    duplicado: typeof linea['skipped'] === 'string' && /duplic/i.test(linea['skipped']),
    error: typeof textoError === 'string' ? sinDatos(textoError).slice(0, 200) : null,
  };
}

/** Quién prueba y en qué línea (lo comprobó «Conexiones» contra Chatwoot). */
export interface DatosPrueba {
  cuentaId: string;
  actorId: string | null;
  solicitudId: string;
  bandeja: { id: number; nombre: string; tipo: TipoLineaWhatsapp };
}

@Injectable()
export class ProbadorMetaCapi {
  private readonly log = new Logger('MetaCapiPrueba');
  private enCurso = false;
  /** Cuánto se espera antes de cada lectura del registro de la página (la página llama a Meta después de contestar). */
  esperasMs: readonly number[] = [2_500, 4_000];
  /** Las pruebas lo cambian para no esperar de verdad. */
  esperar: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms));

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(ConsultaChatwoot) private readonly chatwoot: PuertoContacto,
    @Inject(SalidaPaginaNegocio) private readonly pagina: PuertoMetaCapi,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  async probar(datos: DatosPrueba, entrada: EntradaProbarMetaLinea, ahora: Date = new Date(), entorno: NodeJS.ProcessEnv = process.env): Promise<PruebaEnvioMeta> {
    // 1. El tope General: con `apagado` no sale ni la prueba (es el corte del servidor).
    if (modoMetaCapi(entorno) === 'apagado') {
      throw new ErrorValidacion('Falta activar: General.', [{ campo: 'general', mensaje: 'La prueba necesita el nivel General en «Activo» o «Solo pruebas».' }]);
    }
    const config = configuracionMetaCapi(entorno).config;
    if (!config) throw new ErrorValidacion('La conexión con la página del negocio no está configurada.', [{ campo: 'general', mensaje: 'Falta la dirección o la clave de la página del negocio en el servidor.' }]);
    const estado = await leerEstadoEnvioMeta(this.db, datos.cuentaId, entorno);
    const codigo = entrada.codigoPrueba ?? estado.codigoPrueba;
    if (!codigo) throw new ErrorValidacion('Falta el código de prueba de Meta.', [{ campo: 'codigoPrueba', mensaje: 'Cópialo de Meta: Administrador de eventos › Probar eventos.' }]);
    // 2. Nunca un cliente: solo el contacto de prueba del equipo.
    const [contactoId] = contactosPruebaMetaCapi(entorno);
    if (!contactoId) throw new ErrorValidacion('No hay contacto de prueba configurado.', [{ campo: 'general', mensaje: 'Falta el contacto de prueba del equipo en el servidor.' }]);
    if (this.enCurso) throw new ErrorConflicto('Ya hay una prueba en curso. Espera unos segundos.');
    this.enCurso = true;
    try {
      const contacto = await this.chatwoot.contacto(contactoId);
      const extra = (contacto.additional_attributes && typeof contacto.additional_attributes === 'object' ? contacto.additional_attributes : {}) as { city?: unknown; country_code?: unknown };
      const aviso = avisoPagina({ telefono: contacto.phone_number, correo: contacto.email, nombreCompleto: contacto.name, ciudad: extra.city, pais: extra.country_code, inicioCita: ahora }, true);
      if (!aviso) throw new ErrorValidacion('El contacto de prueba no tiene teléfono ni correo.', [{ campo: 'general', mensaje: 'Agrega un teléfono o un correo al contacto de prueba en Chatwoot.' }]);
      const cuerpo = { ...aviso.cuerpo, test_event_code: codigo };
      const digitos = (aviso.cuerpo['phone'] ?? '').replace(/\D/g, '') || null;

      let pagina: PruebaEnvioMeta['pagina'];
      try {
        const r = await this.pagina.enviar({ url: config.url, secreto: config.secreto, cuerpo, tiempoMs: TIEMPO_PAGINA_MS });
        const resultado = resultadoPagina(r.estado, r.respuesta);
        pagina =
          resultado.tipo === 'recibido'
            ? { estado: r.estado, recibido: true, mensaje: 'La página del negocio recibió la prueba.' }
            : { estado: r.estado, recibido: false, mensaje: sinDatos(resultado.mensaje, [config.secreto]) };
      } catch (error) {
        pagina = { estado: 0, recibido: false, mensaje: sinDatos((error as Error).message, [config.secreto]).slice(0, 200) };
      }

      // 3. Lo que dijo Meta, del registro de la página (contesta antes de llamar a Meta).
      let meta: PruebaEnvioMeta['meta'] = null;
      if (pagina.recibido && this.pagina.leerRegistro) {
        for (const espera of this.esperasMs) {
          await this.esperar(espera);
          try {
            const registro = await this.pagina.leerRegistro({ url: config.url, secreto: config.secreto, tiempoMs: TIEMPO_PAGINA_MS });
            meta = registro.estado === 200 ? respuestaMetaEnRegistro(registro.texto, digitos) : null;
          } catch (error) {
            this.log.warn(`No se pudo leer el registro de la página del negocio: ${sinDatos((error as Error).message, [config.secreto])}`);
            meta = null;
          }
          if (meta?.encontrado) break;
        }
      }

      if (entrada.codigoPrueba && entrada.codigoPrueba !== estado.codigoPrueba) {
        await this.db.query(`UPDATE ajustes_cuenta SET meta_capi_codigo_prueba = $2 WHERE cuenta_id = $1`, [datos.cuentaId, entrada.codigoPrueba]);
      }
      // Solo ids y el resultado: nada de la persona.
      await this.auditor.registrar({
        cuentaId: datos.cuentaId,
        actorId: datos.actorId,
        accion: 'meta_capi_prueba',
        recurso: 'linea_whatsapp',
        recursoId: null,
        solicitudId: datos.solicitudId,
        despues: {
          bandeja: String(datos.bandeja.id),
          tipo: datos.bandeja.tipo,
          general: estado.general.estado,
          http: pagina.estado,
          recibido: pagina.recibido,
          eventosRecibidos: meta?.eventosRecibidos ?? null,
          duplicado: meta?.duplicado ?? false,
          fbtraceId: meta?.fbtraceId ?? null,
          campos: aviso.campos,
        },
      });
      this.log.log(`prueba bandeja=${datos.bandeja.id} http=${pagina.estado} recibido=${pagina.recibido} meta=${meta?.encontrado ? (meta.estado ?? '-') : 'sin dato'}`);
      return { bandejaId: datos.bandeja.id, codigoPrueba: codigo, pagina, meta, probadoEn: ahora.toISOString() };
    } finally {
      this.enCurso = false;
    }
  }
}
