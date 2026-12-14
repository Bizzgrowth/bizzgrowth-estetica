import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  claveDeMeta,
  validarEntradaCrmLinea,
  validarEntradaIaLinea,
  validarEntradaNumeroOficial,
  validarEntradaPaginaMeta,
  validarEntradaAppMeta,
  validarEntradaCuentaMeta,
  validarEntradaMetaLinea,
  validarEntradaProbarMetaLinea,
  finalDeAppId,
  type AppMetaConexion,
  type CuentaMetaConexion,
  type EntradaAlCrm,
  type EstadoConexiones,
  type EstadoMetaConexion,
  type EstadoWhatsappConexiones,
  type InformeQuitarLinea,
  type LineaWhatsapp,
  type PruebaEnvioMeta,
  type PruebaNumeroOficial,
  type PruebaPaginaMeta,
  type QuienConectaNumeros,
  type ResumenQuitarLinea,
  type TipoLineaWhatsapp,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { OPCIONES_BOTONES_IA, type OpcionesBotonesIa } from '../chatwoot-botones/controlador-botones-ia';
import { api, cambiarLineaExclusiva, estadoDeLinea, type CuentaChatwoot } from '../chatwoot-botones/interruptores';
import { estadoDeConexion, formatearNumero, medirActividad } from '../chatwoot-botones/lineas';
import {
  ErrorDatosNumeroOficial,
  ErrorMetaNoDisponible,
  NucleoNumerosOficiales,
  OPCIONES_NUMEROS_OFICIALES,
  nombrePropuesto,
  type EstadoLineaOficial,
  type LineaOficial,
  type OpcionesNumerosOficiales,
} from '../chatwoot-botones/numeros-oficiales';
import { estadoInstanciaQr, MAXIMO_NUMEROS_QR_POR_DEFECTO, NucleoNumerosQr, OPCIONES_NUMEROS_QR, type OpcionesNumerosQr, validarNombreNumero } from '../chatwoot-botones/numeros-qr';
import { personasConPermiso } from '../chatwoot-botones/quien-conecta';
import { CANAL_WHATSAPP, esLineaOficialAdicional, lineasFijas, PROVEEDOR_CLOUD_API } from '../crm/bandejas-oficiales';
import { CANAL_API, esBandejaQr, instanciaDeBandeja } from '../crm/bandejas-qr';
import { bandejasRedesConIa, redDeBandeja } from '../crm/bandejas-redes';
import { bandejasDelCrm } from '../pipeline-asesoras/pipeline-estandar';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { RepartoLineas } from '../crm/reparto-lineas';
import { AlmacenAppMeta } from '../redes-sociales/app-meta';
import { botDeRedes, configMeta, faltaTecnicoMeta } from '../redes-sociales/entorno-redes';
import { envioDeLinea, estadoSinBase, leerEstadoEnvioMeta, vistaGeneral, type EstadoEnvioMeta } from '../meta-capi/estado-envio-meta';
import { ProbadorMetaCapi } from '../meta-capi/prueba-meta-capi';
import { AlmacenPaginaMeta } from '../redes-sociales/pagina-meta';
import { AvisosMarketing } from '../conectores-servicios/avisos-marketing';
import { appIdEnChatwoot, claveDePaginaDesdeUsuario, crearBandejaDePagina, cuentasDesdeBandejas, nombreDeBandeja, probarAppMeta, suscribirPagina, CANAL_FACEBOOK, CANAL_INSTAGRAM, type PaginaDelCrm } from './meta-cuentas';

/** Lo que el módulo lee del entorno (las pruebas pasan el suyo). */
export interface OpcionesConexiones {
  /** La Graph API de Meta, solo lectura (la misma versión que «Números oficiales»). */
  graphUrl: string;
  /** La dirección pública de Chatwoot (`CRM_CHATWOOT_ORIGEN`), para los enlaces; null si no está. */
  chatwootPublico: string | null;
  /** El entorno del CRM (la aplicación de Meta y las variables de la página del servidor). */
  entorno: NodeJS.ProcessEnv;
  /** Cuánto vale la medida de las líneas (cada una son unas tres llamadas a Chatwoot). Las pruebas usan 0. */
  cacheMs: number;
}

export const OPCIONES_CONEXIONES = Symbol('OPCIONES_CONEXIONES');

/** Una línea tal como se mide en Chatwoot (con caché); su envío a Meta se lee aparte, de la base, en cada consulta. */
type LineaMedida = Omit<LineaWhatsapp, 'meta'>;

/** Lo que se mide de WhatsApp en Chatwoot (con caché); quién puede conectar y el envío a Meta se leen aparte, de la base, en cada consulta. */
type WhatsappMedido = Omit<EstadoWhatsappConexiones, 'quienConecta' | 'meta' | 'lineas'> & { lineas: LineaMedida[] };

/** Como «IA de WhatsApp» (`CACHE_LINEAS_MS`): lo medido vale 30 s para todos; se tira al cambiar algo. */
export const CACHE_CONEXIONES_MS = 30_000;

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const texto = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

/**
 * El tipo de una bandeja de Chatwoot si es una línea de WhatsApp; null si no lo es. Pura.: una bandeja de API que
 * no es de un número por QR es la de pruebas si lleva IA (`conIa`, el interruptor de la línea) o se llama «WhatsApp…»
 *; cualquier otra bandeja de API (una integración propia) no es una línea.
 */
export function tipoDeLinea(b: Obj, conIa = false): TipoLineaWhatsapp | null {
  const canal = String(b.channel_type ?? '');
  if (canal === CANAL_WHATSAPP) return b.provider === PROVEEDOR_CLOUD_API ? 'oficial' : 'otro';
  if (canal === 'Channel::TwilioSms' && b.medium === 'whatsapp') return 'otro';
  if (canal === CANAL_API) {
    if (esBandejaQr({ canal, webhook: texto(b.webhook_url) })) return 'qr';
    if (conIa || /^\s*whatsapp\b/i.test(String(b.name ?? ''))) return 'pruebas';
  }
  return null;
}

/**
 * si las conversaciones de una línea entran al CRM, con la misma regla que el alta desde Chatwoot
 * (`interno/alta-desde-chatwoot.ts`) y el sincronizador: las de `CHATWOOT_BANDEJAS_CRM` siempre (`fija`); las de los
 * números por QR y las oficiales adicionales, si el usuario de lectura del CRM las ve (`leidas`; `null` =
 * el CRM lee con el token de administración y las ve todas); el resto, nunca. Pura.
 */
export function entradaAlCrm(b: Obj, tipo: TipoLineaWhatsapp, leidas: ReadonlySet<number> | null, entorno: NodeJS.ProcessEnv): EntradaAlCrm {
  const id = Number(b.id);
  if (bandejasDelCrm(entorno)?.has(id)) return 'fija';
  const sola =
    tipo === 'qr' ||
    (tipo === 'oficial' && esLineaOficialAdicional({ id, canal: String(b.channel_type ?? ''), proveedor: texto(b.provider) }, lineasFijas(entorno)));
  if (!sola) return 'nunca';
  return leidas === null || leidas.has(id) ? 'si' : 'no';
}

/** El token con que lee el CRM (`CHATWOOT_TOKEN_LECTURA`) si es distinto del de administración; `null` si lee con este. */
export function tokenLecturaPropio(entorno: NodeJS.ProcessEnv, tokenAdmin: string): string | null {
  const t = (entorno.CHATWOOT_TOKEN_LECTURA ?? '').trim();
  return t && t !== tokenAdmin ? t : null;
}

/** El usuario de Chatwoot del token de lectura del CRM (`GET /api/v1/profile`). Lanza si Chatwoot no contesta. */
async function usuarioDeLectura(cuenta: CuentaChatwoot, token: string): Promise<number> {
  const r = await fetch(`${cuenta.baseUrl}/api/v1/profile`, {
    headers: { 'api-access-token': token, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`Chatwoot /profile respondió ${r.status}`);
  const id = Number(o(await r.json()).id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Chatwoot no dijo quién es el usuario de lectura del CRM');
  return id;
}

/** El 422 de la clave de la página con el nombre de campo del formulario que la pidió (las demás, tal cual). */
function comoCampo(e: unknown, campo: string): unknown {
  if (!(e instanceof ErrorDatosNumeroOficial) || !e.errores['clave']) return e;
  return new ErrorDatosNumeroOficial({ [campo]: e.errores['clave'] });
}

/** «La atiende la IA» en Facebook e Instagram, preparado y apagado: la IA todavía no responde ahí. */
const IA_REDES_PRONTO = { disponible: false as const, encendida: false, nota: 'Disponible pronto' };

const MOTIVO_QR_DESCONECTADO = 'El celular de esta línea no está conectado. Vuelve a escanear el código en Chatwoot › Números por QR.';

/** `https://chat.ejemplo.com` (sin barra final) o null si no es una dirección http(s). Pura. */
export function origenPublico(crudo: string | undefined): string | null {
  const t = (crudo ?? '').trim().replace(/\/+$/, '');
  try {
    const u = new URL(t);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * La clave de una página de Facebook, comprobada en Meta en SOLO LECTURA: `GET /me` con la clave de una página devuelve
 * la página, y `instagram_business_account` su cuenta profesional de Instagram vinculada. La clave va en la cabecera,
 * nunca en la URL; ningún mensaje la lleva. Lanza el 422 del campo `clave` o el 502 si Meta no contesta.
 * Códigos de la Graph API: 190 clave no válida o vencida; 100 campo inexistente (es la clave de un usuario, no de una
 * página); 10 y 200 sin permiso.
 */
export async function probarClavePagina(graphUrl: string, clave: string): Promise<PruebaPaginaMeta> {
  let r: Response;
  try {
    r = await fetch(`${graphUrl}/me?fields=id,name,instagram_business_account%7Bid,username%7D`, {
      headers: { Authorization: `Bearer ${clave}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ErrorMetaNoDisponible();
  }
  let cuerpo: Obj = {};
  try {
    cuerpo = o(JSON.parse((await r.text()) || '{}'));
  } catch {
    cuerpo = {};
  }
  if (!r.ok) {
    const codigo = Number(o(cuerpo.error).code);
    if (codigo === 190 || r.status === 401) throw new ErrorDatosNumeroOficial({ clave: 'Meta no acepta esa clave: no es válida o venció. Genera una nueva y pégala.' });
    if (codigo === 100) throw new ErrorDatosNumeroOficial({ clave: 'Esa clave no es de una página. Pega la clave de acceso de la página, no la de tu usuario.' });
    if (codigo === 10 || codigo === 200 || r.status === 403) throw new ErrorDatosNumeroOficial({ clave: 'La clave no tiene permiso sobre la página. Al generarla, acepta todos los permisos que pide Meta.' });
    throw new ErrorDatosNumeroOficial({ general: `Meta respondió ${r.status}${Number.isFinite(codigo) ? ` (código ${codigo})` : ''}. Vuelve a intentarlo en un momento.` });
  }
  const paginaId = typeof cuerpo.id === 'string' && /^\d{1,40}$/.test(cuerpo.id) ? cuerpo.id : null;
  const paginaNombre = texto(cuerpo.name);
  if (!paginaId || !paginaNombre) throw new ErrorDatosNumeroOficial({ clave: 'Meta no dijo de qué página es esa clave. Pega la clave de acceso de la página.' });
  const ig = o(cuerpo.instagram_business_account);
  const instagramId = typeof ig.id === 'string' && /^\d{1,40}$/.test(ig.id) ? ig.id : null;
  return { paginaId, paginaNombre, instagramId, instagramUsuario: instagramId ? texto(ig.username) : null };
}

/**
 * «Conexiones». Una sola fuente por dato:
 *  · las líneas de WhatsApp son de Chatwoot (se leen por su API en cada consulta, con 30 s de caché);
 *  · la IA por línea es el interruptor que ya existía (`CRM_INTERRUPTORES_IA`, `chatwoot-botones/interruptores.ts`): se
 *    mide y se cambia con las mismas funciones;
 * agregar un número de la API oficial es `NucleoNumerosOficiales`, el mismo de Chatwoot;
 *  · la página de Facebook es `AlmacenPaginaMeta` (clave cifrada).
 * Todas las rutas exigen `conexiones:administrar` (la guardia); AUDITORÍA no lo tiene.
 */
@Injectable()
export class CasosConexiones {
  private readonly log = new Logger('Conexiones');
  private cache: { vence: number; datos: Promise<WhatsappMedido> } | null = null;
  private nucleoInterno: NucleoNumerosOficiales | null = null;
  private nucleoQrInterno: NucleoNumerosQr | null = null;

  constructor(
    @Inject(OPCIONES_CONEXIONES) private readonly opciones: OpcionesConexiones,
    @Inject(OPCIONES_BOTONES_IA) private readonly botones: Pick<OpcionesBotonesIa, 'cuenta' | 'lineas'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(AlmacenPaginaMeta)
    private readonly pagina: Pick<AlmacenPaginaMeta, 'actual' | 'vista' | 'guardar' | 'quitar'> &
      Partial<Pick<AlmacenPaginaMeta, 'vistas' | 'iaActivaEn' | 'bandejas' | 'anotarBandeja'>>,
    @Optional() @Inject(OPCIONES_NUMEROS_OFICIALES) private readonly oficiales?: OpcionesNumerosOficiales | null,
    @Optional() @Inject(BaseDatos) private readonly db?: Pick<BaseDatos, 'query' | 'transaccion'> | null,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'estado' | 'todas'> | null,
    // el estado real de los números por QR (Evolution) y el respaldo `CRM_NUMEROS_QR_USUARIOS`. Opcional.
    @Optional() @Inject(OPCIONES_NUMEROS_QR) private readonly qr?: OpcionesNumerosQr | null,
    // la aplicación de Meta que pega el negocio (cifrada). Opcional: sin ella, «sin configurar».
    @Optional() @Inject(AlmacenAppMeta) private readonly app?: Pick<AlmacenAppMeta, 'actual' | 'vista' | 'guardar' | 'quitar'> | null,
    // al registrar una línea, entra al mismo reparto que la de referencia (`crm/reparto-lineas.ts`). Opcional.
    @Optional() @Inject(RepartoLineas) private readonly reparto?: Pick<RepartoLineas, 'igualarLinea'> | null,
    // «Probar» el envío a Meta de una línea. Opcional: sin él, la prueba no está disponible (503 claro).
    @Optional() @Inject(ProbadorMetaCapi) private readonly probador?: Pick<ProbadorMetaCapi, 'probar'> | null,
    // Apagar el envío a Meta de una línea deja en cola el correo a marketing con el motivo. Opcional: sin él, no hay correo.
    @Optional() @Inject(AvisosMarketing) private readonly avisosMarketing?: Pick<AvisosMarketing, 'apagadoMeta'> | null,
  ) {}

  private get cuenta(): CuentaChatwoot | null {
    return this.botones.cuenta;
  }

  private get nucleo(): NucleoNumerosOficiales | null {
    if (!this.oficiales) return null;
    this.nucleoInterno ??= new NucleoNumerosOficiales(this.oficiales, this.db ?? undefined, this.auditor, this.sincronizador ?? undefined, this.log);
    return this.nucleoInterno;
  }

  /** «Números por QR» sin la puerta, para quitar una línea por QR; null si está apagado en el servidor. */
  private get nucleoQr(): NucleoNumerosQr | null {
    if (!this.qr?.activo || !this.qr.evolution || !this.qr.cuenta) return null;
    this.nucleoQrInterno ??= new NucleoNumerosQr(this.qr, this.db ?? undefined, this.auditor, this.sincronizador ?? undefined, this.log);
    return this.nucleoQrInterno;
  }

  /**
   * por qué no se puede quitar una línea desde aquí (null si se puede). Por QR: la instancia del CRM y «Números por
   * QR» encendido. De la API oficial: solo las adicionales (las principales del servidor, nunca) y «Números oficiales»
   * encendido. Las demás, en Chatwoot.
   */
  private motivoNoQuitar(b: Obj, tipo: TipoLineaWhatsapp): string | null {
    if (tipo === 'qr') {
      if (!instanciaDeBandeja({ canal: String(b.channel_type ?? ''), webhook: texto(b.webhook_url) })) return 'No es un número por QR conectado desde el CRM: se quita en Chatwoot.';
      return this.nucleoQr ? null : 'Quitar números por QR no está disponible por ahora.';
    }
    if (tipo === 'oficial') {
      const fijas = this.oficiales?.fijas() ?? lineasFijas(this.opciones.entorno);
      if (!esLineaOficialAdicional({ id: Number(b.id), canal: String(b.channel_type ?? ''), proveedor: texto(b.provider) }, fijas)) {
        return 'Es una de las líneas principales del negocio: no se quita desde aquí.';
      }
      return this.nucleo?.activo ? null : 'Quitar números oficiales no está disponible por ahora.';
    }
    return 'Esta línea no se quita desde aquí.';
  }

  /** por qué no se puede editar (nombre o clave) una línea desde aquí; null si se puede. Solo las oficiales adicionales. */
  private motivoNoEditar(b: Obj, tipo: TipoLineaWhatsapp): string | null {
    if (tipo === 'qr') return 'Una línea por QR no cambia de nombre: Chatwoot la reconoce por él. Para otro número, quítala y conecta otra.';
    if (tipo !== 'oficial') return 'Esta línea no se edita desde aquí.';
    return this.motivoNoQuitar(b, tipo);
  }

  private enlace(ruta: string): string | null {
    const origen = this.opciones.chatwootPublico;
    const cuenta = this.cuenta;
    return origen && cuenta ? `${origen}/app/accounts/${encodeURIComponent(cuenta.accountId)}/settings/inboxes/${ruta}` : null;
  }

  // ───────────────────────────── Lectura ─────────────────────────────

  async resumen(contexto: Contexto, fresco = false): Promise<EstadoConexiones> {
    const cuentaId = exigirCuenta(contexto);
    const [whatsapp, quienConecta, envio] = await Promise.all([this.whatsapp(fresco), this.quienConecta(cuentaId), this.envioMeta(cuentaId)]);
    // cada línea con su «Enviar citas a Meta» y su «Envío real» (las tres capas), leídos de la base en cada consulta.
    const lineas = whatsapp.lineas.map((l): LineaWhatsapp => ({ ...l, meta: envioDeLinea(envio, l.bandejaId) }));
    return { whatsapp: { ...whatsapp, lineas, quienConecta, meta: vistaGeneral(envio) }, meta: await this.meta(cuentaId, contexto.actor.id) };
  }

  /** las tres capas del envío a Meta (sin base, las pruebas antiguas: la cuenta y toda línea apagadas). */
  private envioMeta(cuentaId: string): Promise<EstadoEnvioMeta> {
    return this.db ? leerEstadoEnvioMeta(this.db, cuentaId, this.opciones.entorno) : Promise.resolve(estadoSinBase(this.opciones.entorno));
  }

  /**
   * quién puede conectar números (el permiso «Conexiones», `quien-conecta.ts`) y cuántos usuarios de Chatwoot sin
   * vínculo deja además el respaldo del servidor (`CRM_NUMEROS_QR_USUARIOS`).
   */
  private async quienConecta(cuentaId: string): Promise<QuienConectaNumeros> {
    if (!this.db) return { personas: [], respaldo: 0 };
    const personas = await personasConPermiso(this.db, cuentaId);
    const lista = this.qr?.usuarios?.length ? this.qr.usuarios : (this.oficiales?.usuarios ?? []);
    let respaldo = 0;
    if (lista.length) {
      const vinculados = await this.db.query<{ chatwoot_user_id: number }>(
        `SELECT chatwoot_user_id FROM usuarios_chatwoot WHERE cuenta_id = $1 AND chatwoot_user_id = ANY($2::int[])`,
        [cuentaId, lista],
      );
      const ya = new Set(vinculados.rows.map((f) => Number(f.chatwoot_user_id)));
      respaldo = lista.filter((id) => !ya.has(id)).length;
    }
    return { personas: personas.map(({ nombre, rol, chatwoot }) => ({ nombre, rol, chatwoot })), respaldo };
  }

  private whatsapp(fresco: boolean): Promise<WhatsappMedido> {
    const ahora = Date.now();
    if (fresco || !this.cache || this.cache.vence <= ahora) {
      const datos = this.medirWhatsapp();
      this.cache = { vence: ahora + this.opciones.cacheMs, datos };
      datos.catch(() => {
        if (this.cache?.datos === datos) this.cache = null;
      });
    }
    return this.cache.datos;
  }

  private agregarOficial(): EstadoWhatsappConexiones['agregarOficial'] {
    if (!this.cuenta) return { activo: false, motivo: 'Chatwoot no está conectado al CRM.' };
    const nucleo = this.nucleo;
    if (nucleo?.activo) return { activo: true, motivo: null };
    if (!this.oficiales?.activo) return { activo: false, motivo: 'Agregar números oficiales está apagado en el servidor.' };
    return { activo: false, motivo: 'Falta marcar en el servidor cuáles son las líneas principales del negocio.' };
  }

  /** Las bandejas que ve el usuario de lectura del CRM; `null` si lee con el de administración (las ve todas). */
  private async bandejasLeidas(cuenta: CuentaChatwoot): Promise<ReadonlySet<number> | null> {
    const lectura = tokenLecturaPropio(this.opciones.entorno, cuenta.token);
    if (!lectura) return null;
    const r = await api({ ...cuenta, token: lectura }, '/inboxes');
    return new Set((Array.isArray(r.payload) ? (r.payload as unknown[]) : []).map((b) => Number(o(b).id)).filter((id) => Number.isSafeInteger(id) && id > 0));
  }

  private async medirWhatsapp(): Promise<WhatsappMedido> {
    const medidoEn = new Date().toISOString();
    const base = {
      agregarOficial: this.agregarOficial(),
      enlaceChatwoot: this.enlace('list'),
      medidoEn,
      limites: { qr: { enUso: 0, maximo: this.qr?.maximo ?? MAXIMO_NUMEROS_QR_POR_DEFECTO }, oficial: { enUso: 0 } },
    };
    const cuenta = this.cuenta;
    if (!cuenta) return { ...base, chatwoot: 'sin_configurar', lineas: [], puedeCambiarIa: false };
    let bandejas: Obj[];
    try {
      const r = await api(cuenta, '/inboxes');
      bandejas = Array.isArray(r.payload) ? (r.payload as unknown[]).map(o) : [];
    } catch (e) {
      this.log.warn(`No se pudieron leer las bandejas de Chatwoot: ${(e as Error).message}`);
      return { ...base, chatwoot: 'sin_respuesta', lineas: [], puedeCambiarIa: false };
    }
    const ahora = Math.floor(Date.now() / 1000);
    // qué bandejas ve el usuario de lectura del CRM (las que entran al CRM). Si no se puede saber, «no entra».
    const lecturaPropia = tokenLecturaPropio(this.opciones.entorno, cuenta.token) !== null;
    const leidas = await this.bandejasLeidas(cuenta).catch((e: Error): ReadonlySet<number> => {
      this.log.warn(`No se pudo leer qué líneas ve el usuario de lectura del CRM: ${e.message}`);
      return new Set<number>();
    });
    const evolution = this.qr?.evolution ?? null;
    const candidatas = bandejas.map((b) => {
      const id = Number(b.id);
      const interruptor = this.botones.lineas.find((l) => l.bandeja === String(id));
      return { b, id, interruptor, tipo: tipoDeLinea(b, !!interruptor) };
    });
    const lineas = await Promise.all(
      candidatas
        .filter((x): x is (typeof candidatas)[number] & { tipo: TipoLineaWhatsapp } => x.tipo !== null && Number.isSafeInteger(x.id) && x.id > 0)
        .sort((a, b) => a.id - b.id)
        .map(async ({ b, tipo, id, interruptor }): Promise<LineaMedida> => {
          const instancia = tipo === 'qr' ? instanciaDeBandeja({ canal: String(b.channel_type ?? ''), webhook: texto(b.webhook_url) }) : null;
          const [conexion, encendida, enEvolution] = await Promise.all([
            medirActividad(cuenta, String(id)).then(
              (a) => estadoDeConexion(b.reauthorization_required === true, a, ahora),
              (e: Error) => ({ estado: 'sin-medida' as const, motivo: `No se pudo medir: ${e.message}` }),
            ),
            interruptor ? estadoDeLinea(cuenta, interruptor).then((x) => x.encendido, () => null) : Promise.resolve(null),
            // un número por QR cuyo celular no está conectado no está «sin mensajes»: hay que volver a escanear.
            instancia && evolution ? estadoInstanciaQr(evolution, instancia) : Promise.resolve(null),
          ]);
          const desconectado = enEvolution === 'close' || enEvolution === 'connecting';
          const entrada = entradaAlCrm(b, tipo, leidas, this.opciones.entorno);
          return {
            bandejaId: id,
            nombre: texto(b.name) ?? `Bandeja ${id}`,
            numero: formatearNumero(b.phone_number),
            tipo,
            conexion: desconectado ? { estado: 'revisar', motivo: MOTIVO_QR_DESCONECTADO } : { estado: conexion.estado, motivo: conexion.motivo },
            ia: { disponible: !!interruptor, encendida },
            crm: { entrada, cambiable: lecturaPropia && (entrada === 'si' || entrada === 'no') },
            quitar: ((motivo) => ({ disponible: motivo === null, motivo }))(this.motivoNoQuitar(b, tipo)),
            editar: ((motivo) => ({ disponible: motivo === null, motivo }))(this.motivoNoEditar(b, tipo)),
            enlaceChatwoot: this.enlace(String(id)),
          };
        }),
    );
    const limites = {
      qr: { enUso: lineas.filter((l) => l.tipo === 'qr').length, maximo: this.qr?.maximo ?? MAXIMO_NUMEROS_QR_POR_DEFECTO },
      oficial: { enUso: lineas.filter((l) => l.tipo === 'oficial').length },
    };
    return { ...base, chatwoot: 'conectado', lineas, limites, puedeCambiarIa: this.botones.lineas.length > 0 };
  }

  /**
   * Facebook e Instagram como WhatsApp: las páginas conectadas aquí (varias, 146) y las bandejas de mensajes que
   * tiene Chatwoot (`Channel::FacebookPage`, `Channel::Instagram`).
   *
   * además, la aplicación de Meta que pegó el negocio (`app`, con si Chatwoot ya la tiene) y las cuentas
   * (`cuentas`): una por bandeja de Chatwoot de esos dos tipos, con lo que sabe el CRM de su página. Lo que se borró en
   * Chatwoot y había conectado el CRM se quita también aquí (con la auditoría); si Chatwoot no contesta, no se borra nada.
   */
  private async meta(cuentaId: string, actorId: string | null = null): Promise<EstadoMetaConexion> {
    const vistas = this.pagina.vistas ? await this.pagina.vistas(cuentaId) : [await this.pagina.vista(cuentaId)].filter((p): p is NonNullable<typeof p> => !!p);
    const paginas = await Promise.all(
      vistas.map(async (p) => ({ ...p, ia: { ...IA_REDES_PRONTO, encendida: this.pagina.iaActivaEn ? await this.pagina.iaActivaEn(cuentaId, p.paginaId) : false } })),
    );
    const delServidor = configMeta(this.opciones.entorno, this.pagina.actual(), this.app?.actual() ?? null);
    const leidas = await this.bandejasDeChatwoot();
    const bandejas = (leidas ?? [])
      .map((b) => ({ b, red: redDeBandeja({ channel_type: texto(b.channel_type) }) }))
      .filter((x): x is { b: Obj; red: 'facebook' | 'instagram' } => x.red !== null && Number.isSafeInteger(Number(x.b.id)))
      .sort((x, y) => Number(x.b.id) - Number(y.b.id))
      .map(({ b, red }) => ({ bandejaId: Number(b.id), nombre: texto(b.name) ?? `Bandeja ${b.id}`, red, ia: { ...IA_REDES_PRONTO }, enlaceChatwoot: this.enlace(String(b.id)) }));
    const chatwoot: EstadoMetaConexion['chatwoot'] = !this.cuenta ? 'sin_configurar' : leidas === null ? 'sin_respuesta' : bandejas.length ? 'con_bandejas' : 'sin_bandejas';
    const [app, cuentas] = await Promise.all([this.appVista(cuentaId), this.cuentasMeta(cuentaId, leidas, actorId)]);
    return {
      pagina: paginas[0] ?? null,
      paginas,
      bandejas,
      chatwoot,
      origen: paginas.length ? 'crm' : delServidor.tokenPagina && delServidor.paginaId ? 'servidor' : null,
      faltaTecnico: faltaTecnicoMeta(delServidor),
      app,
      cuentas,
    };
  }

  /** Las bandejas de Chatwoot (todas); null si Chatwoot no está o no contestó. */
  private async bandejasDeChatwoot(): Promise<Obj[] | null> {
    const cuenta = this.cuenta;
    if (!cuenta) return null;
    try {
      const r = await api(cuenta, '/inboxes');
      return Array.isArray(r.payload) ? (r.payload as unknown[]).map(o) : [];
    } catch (e) {
      this.log.warn(`No se pudieron leer las bandejas de Chatwoot: ${(e as Error).message}`);
      return null;
    }
  }

  /** la aplicación de Meta, sin la clave, con si Chatwoot ya la tiene y lo que hay que pegar en Meta › Webhooks. */
  private async appVista(cuentaId: string): Promise<AppMetaConexion> {
    const vista = this.app ? await this.app.vista(cuentaId) : null;
    if (!vista) return { configurada: false, appIdFinal: null, appNombre: null, secretoTermina: null, guardadaEn: null, guardadaPor: null, chatwoot: 'sin_dato', webhook: null };
    const enChatwoot = this.cuenta ? await appIdEnChatwoot(this.cuenta) : null;
    const panel = origenPublico(this.opciones.entorno.CRM_PANEL_URL);
    return {
      configurada: true,
      appIdFinal: finalDeAppId(vista.appId),
      appNombre: vista.appNombre,
      secretoTermina: vista.secretoTermina,
      guardadaEn: vista.guardadaEn,
      guardadaPor: vista.guardadaPor,
      chatwoot: enChatwoot === null ? 'sin_dato' : enChatwoot === vista.appId ? 'aplicada' : 'pendiente',
      webhook: { url: panel ? `${panel}/api/webhooks/meta` : null, tokenVerificacion: vista.tokenVerificacion },
    };
  }

  /** las cuentas (bandejas de Chatwoot + páginas del CRM). Limpia las páginas cuya bandeja se borró en Chatwoot. */
  private async cuentasMeta(cuentaId: string, bandejas: Obj[] | null, actorId: string | null): Promise<CuentaMetaConexion[]> {
    const vistas = this.pagina.vistas ? await this.pagina.vistas(cuentaId) : [];
    const anotadas = this.pagina.bandejas ? await this.pagina.bandejas(cuentaId) : [];
    const paginas: PaginaDelCrm[] = vistas.map((p) => {
      const a = anotadas.find((x) => x.paginaId === p.paginaId);
      return { paginaId: p.paginaId, paginaNombre: p.paginaNombre, instagramId: p.instagramId, instagramUsuario: p.instagramUsuario, claveTermina: p.claveTermina, bandejaId: a?.bandejaId ?? null, canal: a?.canal ?? null };
    });
    const cuenta = this.cuenta;
    const bot = botDeRedes(this.opciones.entorno);
    const permitidas = bandejasRedesConIa(this.opciones.entorno);
    const medidas = new Map<number, boolean | null>();
    if (cuenta && bot && bandejas) {
      await Promise.all(
        bandejas
          .filter((b) => b.channel_type === CANAL_FACEBOOK || b.channel_type === CANAL_INSTAGRAM)
          .map(async (b) => medidas.set(Number(b.id), await estadoDeLinea(cuenta, { bandeja: String(b.id), botId: bot.botId, nombre: String(b.name ?? '') }).then((e) => e.encendido, () => null))),
      );
    }
    const { cuentas, huerfanas } = cuentasDesdeBandejas(bandejas ?? [], bandejas === null ? paginas.map((p) => ({ ...p, bandejaId: null })) : paginas, (b) => ({
      ia: { disponible: !!cuenta && !!bot && permitidas.has(Number(b.id)), encendida: medidas.get(Number(b.id)) ?? null },
      enlaceChatwoot: this.enlace(String(b.id)),
    }));
    if (bandejas === null) return cuentas.map((c) => ({ ...c, estado: 'sin_bandeja' as const, motivo: 'No pudimos leer Chatwoot ahora. Vuelve a intentarlo en un momento.' }));
    for (const h of huerfanas) {
      // La bandeja que creó el CRM ya no está en Chatwoot: la borraron allí. Se quita aquí también (un solo dueño).
      if (await this.pagina.quitar(cuentaId, h.paginaId)) {
        await this.auditor.registrar({
          cuentaId,
          actorId,
          accion: 'meta_cuenta_quitada',
          recurso: 'conexion_meta',
          recursoId: null,
          solicitudId: randomUUID(),
          antes: { paginaId: h.paginaId, bandejaId: h.bandejaId },
          despues: { desde: 'chatwoot' },
        });
        this.log.log(`La bandeja ${h.bandejaId} se borró en Chatwoot: su página se quita también del CRM.`);
      }
    }
    return cuentas;
  }

  // ───────────────────────────── WhatsApp ─────────────────────────────

  /**
   * Enciende o apaga la IA en una línea con el interruptor que ya existía.: una sola línea con la IA a la vez
   * (`cambiarLineaExclusiva`, la misma regla que el menú de Chatwoot): encender una apaga antes la que la tenía.
   * Devuelve el estado medido.
   */
  async iaDeLinea(contexto: Contexto, crudo: string, cuerpo: unknown): Promise<EstadoConexiones> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaIaLinea(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa el interruptor.', detalles);
    const cuenta = this.cuenta;
    if (!cuenta) throw new ErrorConflicto('Chatwoot no está conectado al CRM.');
    const linea = this.botones.lineas.find((l) => l.bandeja === String(Number(crudo)));
    if (!linea) throw new ErrorNoEncontrado('Esa línea no tiene interruptor de la IA.');
    const antes = await estadoDeLinea(cuenta, linea).then((e) => e.encendido, () => null);
    this.cache = null;
    try {
      const hecho = await cambiarLineaExclusiva(cuenta, this.botones.lineas, linea, valor.encendido);
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: valor.encendido ? 'ia_linea_encendida' : 'ia_linea_apagada',
        recurso: 'linea_whatsapp',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        antes: { bandeja: linea.bandeja, encendido: antes },
        despues: { bandeja: linea.bandeja, encendido: hecho.encendido, conversacionesAbiertas: hecho.abiertas, apagadasPorExclusiva: hecho.apagadas, desde: 'conexiones' },
      });
      this.log.log(`IA de la bandeja ${linea.bandeja} ${valor.encendido ? 'ENCENDIDA' : 'APAGADA'} desde «Conexiones»`);
    } catch (e) {
      const msg = (e as Error).message;
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'ia_linea_fallida',
        recurso: 'linea_whatsapp',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        despues: { bandeja: linea.bandeja, encendidoPedido: valor.encendido, error: msg.slice(0, 200), desde: 'conexiones' },
      });
      throw new ErrorChatwootNoDisponible(`No se pudo ${valor.encendido ? 'encender' : 'apagar'}: ${msg}`);
    } finally {
      this.cache = null;
    }
    return this.resumen(contexto, true);
  }

  /**
   * registra (o deja de registrar) en el CRM las conversaciones de una línea por QR o de una oficial adicional.
   * El dato vive en Chatwoot: el usuario de lectura del CRM pasa a ser miembro de la bandeja (`POST /inbox_members`,
   * `inbox_members_controller.rb#create` de Chatwoot v4.17.1, solo administrador: lo hace el token de administración del
   * CRM) o deja de serlo (`DELETE /inbox_members`, `#destroy`). Las líneas fijas, las de pruebas y las de otro proveedor
   * no se tocan (409). Lo que ya entró al CRM se queda.
   */
  async crmDeLinea(contexto: Contexto, crudo: string, cuerpo: unknown): Promise<EstadoConexiones> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaCrmLinea(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa el interruptor.', detalles);
    const cuenta = this.cuenta;
    if (!cuenta) throw new ErrorConflicto('Chatwoot no está conectado al CRM.');
    const lectura = tokenLecturaPropio(this.opciones.entorno, cuenta.token);
    if (!lectura) throw new ErrorConflicto('El CRM ya lee todas las líneas de Chatwoot: no hay nada que registrar.');
    const { id, b, tipo } = await this.leerLinea(crudo);
    const entrada = entradaAlCrm(b, tipo, null, this.opciones.entorno);
    if (entrada === 'fija') throw new ErrorConflicto('Es una línea principal: siempre entra al CRM.');
    if (entrada === 'nunca') throw new ErrorConflicto('Las líneas de pruebas y las de otro proveedor no entran al CRM.');
    this.cache = null;
    try {
      const usuario = await usuarioDeLectura(cuenta, lectura);
      await api(cuenta, '/inbox_members', valor.incluir ? 'POST' : 'DELETE', { inbox_id: id, user_ids: [usuario] });
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No se pudo ${valor.incluir ? 'registrar' : 'dejar de registrar'} la línea: ${(e as Error).message}`);
    } finally {
      this.cache = null;
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: valor.incluir ? 'linea_crm_incluida' : 'linea_crm_excluida',
      recurso: 'linea_whatsapp',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { bandeja: String(id), tipo, desde: 'conexiones' },
    });
    this.log.log(`La bandeja ${id} (${tipo}) ${valor.incluir ? 'ENTRA' : 'deja de entrar'} al CRM desde «Conexiones»`);
    // registrada, sus chats se reparten como en la línea de referencia (mismas personas, reparto automático).
    // Si Chatwoot falla aquí, la línea queda registrada igual: lo dice el registro y lo completa la herramienta de reparto.
    if (valor.incluir && this.reparto) {
      await this.reparto
        .igualarLinea(id, cuentaId, contexto.actor.id)
        .catch((e: Error) => this.log.warn(`La bandeja ${id} quedó registrada, pero no se pudo copiar el reparto de la línea principal: ${e.message.slice(0, 160)}`));
    }
    return this.resumen(contexto, true);
  }

  /** Una línea de WhatsApp leída ahora de Chatwoot por su id; 409 sin Chatwoot, 404 si no existe o no es de WhatsApp. */
  private async leerLinea(crudo: string): Promise<{ id: number; b: Obj; tipo: TipoLineaWhatsapp }> {
    const cuenta = this.cuenta;
    if (!cuenta) throw new ErrorConflicto('Chatwoot no está conectado al CRM.');
    const id = /^\d{1,10}$/.test(String(crudo)) ? Number(crudo) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) throw new ErrorNoEncontrado('Esa línea no existe en Chatwoot.');
    let bandejas: Obj[];
    try {
      const r = await api(cuenta, '/inboxes');
      bandejas = Array.isArray(r.payload) ? (r.payload as unknown[]).map(o) : [];
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos leer las líneas de Chatwoot: ${(e as Error).message}`);
    }
    const b = bandejas.find((x) => Number(x.id) === id);
    const tipo = b ? tipoDeLinea(b, this.botones.lineas.some((l) => l.bandeja === String(id))) : null;
    if (!b || !tipo) throw new ErrorNoEncontrado('Esa línea no existe en Chatwoot.');
    return { id, b, tipo };
  }

  /** la línea que se quita, leída ahora de Chatwoot; 404 si no existe, 409 si no se quita desde aquí. */
  private async lineaAQuitar(crudo: string): Promise<{ id: number; b: Obj; tipo: TipoLineaWhatsapp }> {
    const linea = await this.leerLinea(crudo);
    const motivo = this.motivoNoQuitar(linea.b, linea.tipo);
    if (motivo) throw new ErrorConflicto(motivo);
    return linea;
  }

  // ───────────────────────────── Envío a Meta por línea ─────────────────────────────

  /**
   * «Enviar citas a Meta» en una línea de WhatsApp (oficial, por QR o de pruebas). Lo cambian quienes cambian el
   * interruptor de la cuenta (`ajuste:cuenta`, Dirección y Administración: lo exige la ruta). Con el nivel General
   * inactivo en el servidor no se puede activar (422); desactivar, siempre. Activarlo con la Cuenta apagada se puede (se
   * prepara la línea) y la respuesta lo dice: `lineas[].meta.falta`. Cada cambio deja auditoría (`meta_capi_linea`)
   * con quién, cuándo, la línea, el antes y el después; repetir el mismo valor no escribe.
   * Apagar pide un motivo (`validarEntradaMetaLinea`) y deja en cola un correo a marketing con él (`AvisosMarketing`);
   * la auditoría guarda el motivo y el id del correo. Encender no pide motivo.
   */
  async metaDeLinea(contexto: Contexto, crudo: string, cuerpo: unknown): Promise<EstadoConexiones> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaMetaLinea(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa el interruptor.', detalles);
    if (!this.db) throw new ErrorConflicto('El envío a Meta por línea no está disponible por ahora.');
    const { id, b, tipo } = await this.leerLinea(crudo);
    const antes = await this.envioMeta(cuentaId);
    const linea = envioDeLinea(antes, id);
    if (valor.encendido && antes.general.estado === 'inactivo' && !linea.activo) {
      throw new ErrorValidacion('Falta activar: General.', [{ campo: 'encendido', mensaje: 'Falta activar: General. Requiere autorización escrita del negocio.' }]);
    }
    if (linea.activo !== valor.encendido) {
      await this.db.query(
        `INSERT INTO meta_capi_lineas (cuenta_id, bandeja_id, activo, cambiado_en, cambiado_por) VALUES ($1, $2, $3, now(), $4)
         ON CONFLICT (cuenta_id, bandeja_id) DO UPDATE SET activo = EXCLUDED.activo, cambiado_en = EXCLUDED.cambiado_en, cambiado_por = EXCLUDED.cambiado_por`,
        [cuentaId, id, valor.encendido, contexto.actor.id],
      );
      const aviso =
        !valor.encendido && valor.motivo && this.avisosMarketing
          ? await this.avisosMarketing.apagadoMeta(contexto, cuentaId, { alcance: 'linea', linea: texto(b.name) ?? `Línea ${id}` }, valor.motivo)
          : null;
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'meta_capi_linea',
        recurso: 'linea_whatsapp',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        antes: { bandeja: String(id), activo: linea.activo },
        despues: {
          bandeja: String(id),
          nombre: texto(b.name),
          tipo,
          activo: valor.encendido,
          general: antes.general.estado,
          cuenta: antes.cuenta.activo,
          desde: 'conexiones',
          ...(valor.encendido ? {} : { motivo: valor.motivo, avisoMarketing: aviso }),
        },
      });
      this.log.log(`Enviar citas a Meta ${valor.encendido ? 'ACTIVO' : 'INACTIVO'} en la bandeja ${id} (${tipo}) desde «Conexiones»`);
    }
    return this.resumen(contexto);
  }

  /**
   * «Probar» el envío a Meta en una línea: UN aviso de prueba, con el contacto de prueba del equipo y el código de
   * prueba de Meta (`ProbadorMetaCapi`). Funciona con la Cuenta y la línea apagadas; con el nivel General inactivo, no.
   * Mismo permiso que el interruptor (`ajuste:cuenta`, lo exige la ruta).
   */
  async probarMetaLinea(contexto: Contexto, crudo: string, cuerpo: unknown): Promise<PruebaEnvioMeta> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaProbarMetaLinea(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa el código de prueba.', detalles);
    if (!this.probador) throw new ErrorConflicto('Probar el envío a Meta no está disponible por ahora.');
    const { id, b, tipo } = await this.leerLinea(crudo);
    return this.probador.probar(
      { cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId, bandeja: { id, nombre: texto(b.name) ?? `Bandeja ${id}`, tipo } },
      valor,
      new Date(),
      this.opciones.entorno,
    );
  }

  /** lo que borraría «Quitar esta línea», contado (no toca nada). El mismo cálculo que el menú de Chatwoot. */
  async resumenQuitar(contexto: Contexto, crudo: string): Promise<ResumenQuitarLinea> {
    exigirCuenta(contexto);
    const { id, b, tipo } = await this.lineaAQuitar(crudo);
    const r =
      tipo === 'qr'
        ? await (this.nucleoQr as NucleoNumerosQr).resumenQuitar(instanciaDeBandeja({ canal: String(b.channel_type ?? ''), webhook: texto(b.webhook_url) }) as string)
        : await (this.nucleo as NucleoNumerosOficiales).resumenQuitar(id);
    return { bandejaId: id, nombre: r.nombre, tipo, conversaciones: r.conversaciones, leads: r.leads, contactos: r.contactos };
  }

  /**
   * «Quitar esta línea» desde el CRM, con la confirmación escribiendo el nombre. Es el flujo de «Quitar número» de
   * Chatwoot: por QR, desconecta el celular (Evolution), borra en Chatwoot los contactos que solo eran de esa línea
   * y la bandeja con sus conversaciones, borra en el CRM los leads que nacieron en ella sin actividad en otra y quita la
   * instancia; de la API oficial, lo mismo sin Evolution (la cuenta de Meta no se toca). La auditoría lleva al usuario del
   * CRM (`actorId`). Para en el primer fallo; lo hecho queda y se puede repetir.
   */
  async quitarLinea(contexto: Contexto, crudo: string, cuerpo: unknown): Promise<InformeQuitarLinea> {
    exigirCuenta(contexto);
    const { id, b, tipo } = await this.lineaAQuitar(crudo);
    const confirmacion = o(cuerpo).confirmacion;
    const quien = { chatwootUsuarioId: null, actorId: contexto.actor.id };
    this.cache = null;
    try {
      return tipo === 'qr'
        ? await (this.nucleoQr as NucleoNumerosQr).quitar(instanciaDeBandeja({ canal: String(b.channel_type ?? ''), webhook: texto(b.webhook_url) }) as string, confirmacion, quien)
        : await (this.nucleo as NucleoNumerosOficiales).quitar(id, confirmacion, quien);
    } finally {
      this.cache = null;
    }
  }

  /**
   * «Editar» (el nombre) y «Cambiar» (la clave de acceso) de una línea oficial adicional, con el mismo corazón que el
   * menú de Chatwoot: la clave nueva se comprueba en Meta antes, va solo a Chatwoot y el webhook se vuelve a
   * registrar. Las principales del servidor, no (409). La clave no vuelve ni queda en la auditoría.
   */
  async editarOficial(contexto: Contexto, crudo: string, cuerpo: unknown): Promise<EstadoConexiones> {
    const cuentaId = exigirCuenta(contexto);
    const c = o(cuerpo);
    const quiereNombre = typeof c.nombre === 'string' && c.nombre.trim() !== '';
    const quiereClave = typeof c.clave === 'string' && c.clave.trim() !== '';
    if (!quiereNombre && !quiereClave) throw new ErrorDatosNumeroOficial({ general: 'No hay nada que cambiar: escribe un nombre nuevo o pega una clave nueva.' });
    const nombre = quiereNombre ? validarNombreNumero(c.nombre) : null;
    const token = quiereClave ? claveDeMeta(c.clave) : null;
    if (quiereClave && !token) throw new ErrorDatosNumeroOficial({ clave: 'Pega la clave de acceso completa, sin espacios.' });
    const { id, tipo } = await this.lineaEditable(crudo);
    if (tipo !== 'oficial') throw new ErrorConflicto('Esta línea no se edita desde aquí.');
    this.cache = null;
    try {
      await (this.nucleo as NucleoNumerosOficiales).actualizar(id, { nombre, token }, { chatwootUsuarioId: null, actorId: contexto.actor.id });
    } finally {
      this.cache = null;
    }
    this.log.log(`línea oficial ${id} editada desde «Conexiones» (cuenta ${cuentaId})`);
    return this.resumen(contexto, true);
  }

  /** La línea que se edita: leída de Chatwoot; 404 si no existe, 409 si no se edita desde aquí. */
  private async lineaEditable(crudo: string): Promise<{ id: number; b: Obj; tipo: TipoLineaWhatsapp }> {
    const cuenta = this.cuenta;
    if (!cuenta) throw new ErrorConflicto('Chatwoot no está conectado al CRM.');
    const id = /^\d{1,10}$/.test(String(crudo)) ? Number(crudo) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) throw new ErrorNoEncontrado('Esa línea no existe en Chatwoot.');
    let bandejas: Obj[];
    try {
      const r = await api(cuenta, '/inboxes');
      bandejas = Array.isArray(r.payload) ? (r.payload as unknown[]).map(o) : [];
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos leer las líneas de Chatwoot: ${(e as Error).message}`);
    }
    const b = bandejas.find((x) => Number(x.id) === id);
    const tipo = b ? tipoDeLinea(b, this.botones.lineas.some((l) => l.bandeja === String(id))) : null;
    if (!b || !tipo) throw new ErrorNoEncontrado('Esa línea no existe en Chatwoot.');
    const motivo = this.motivoNoEditar(b, tipo);
    if (motivo) throw new ErrorConflicto(motivo);
    return { id, b, tipo };
  }

  private nucleoActivo(): NucleoNumerosOficiales {
    const a = this.agregarOficial();
    const nucleo = this.nucleo;
    if (!a.activo || !nucleo) throw new ErrorConflicto(a.motivo ?? 'Agregar números desde aquí está apagado en este servidor.');
    return nucleo;
  }

  private altaDe(cuerpo: unknown) {
    const { valor, detalles } = validarEntradaNumeroOficial(cuerpo);
    if (!valor) throw new ErrorDatosNumeroOficial(Object.fromEntries(detalles.map((d) => [d.campo, d.mensaje])));
    return { nombre: valor.nombre, phoneNumberId: valor.phoneNumberId, wabaId: valor.wabaId, token: valor.clave };
  }

  /** «Probar conexión»: todo lo que se comprueba antes de conectar, en Meta y en Chatwoot, sin crear nada. */
  async probarOficial(contexto: Contexto, cuerpo: unknown): Promise<PruebaNumeroOficial> {
    exigirCuenta(contexto);
    const nucleo = this.nucleoActivo();
    const alta = this.altaDe(cuerpo);
    const { meta, nombre } = await nucleo.comprobarAlta(alta);
    return { numero: formatearNumero(meta.numero) ?? meta.numero, nombreVerificado: meta.nombreVerificado, nombrePropuesto: alta.nombre ? nombre : nombrePropuesto(meta.numero) };
  }

  /** Conecta el número: crea la bandeja en Chatwoot. La clave va solo a Chatwoot. */
  async conectarOficial(contexto: Contexto, cuerpo: unknown): Promise<{ linea: LineaOficial; estado: EstadoLineaOficial }> {
    const cuentaId = exigirCuenta(contexto);
    const nucleo = this.nucleoActivo();
    const alta = this.altaDe(cuerpo);
    this.cache = null;
    try {
      return await nucleo.crear(alta, async (bandejaId) => {
        this.log.log(`línea oficial CONECTADA en la bandeja ${bandejaId} desde «Conexiones»`);
        await this.auditor.registrar({
          cuentaId,
          actorId: contexto.actor.id,
          accion: 'numero_oficial_conectado',
          recurso: 'numero_whatsapp_oficial',
          recursoId: null,
          solicitudId: contexto.solicitudId,
          despues: { bandejaId, desde: 'conexiones' },
        });
      });
    } finally {
      this.cache = null;
    }
  }

  // ───────────────────────────── Facebook e Instagram ─────────────────────────────

  /** «Probar conexión»: la clave que se pega o, sin ella, la guardada. No guarda nada. */
  async probarMeta(contexto: Contexto, cuerpo: unknown): Promise<PruebaPaginaMeta> {
    exigirCuenta(contexto);
    const vacio = !cuerpo || (typeof cuerpo === 'object' && !(cuerpo as Obj).clave);
    if (vacio) {
      const guardada = this.pagina.actual();
      if (!guardada) throw new ErrorConflicto('No hay ninguna página conectada: pega su clave de acceso.');
      return probarClavePagina(this.opciones.graphUrl, guardada.clave);
    }
    const { valor, detalles } = validarEntradaPaginaMeta(cuerpo);
    if (!valor) throw new ErrorDatosNumeroOficial(Object.fromEntries(detalles.map((d) => [d.campo, d.mensaje])));
    return probarClavePagina(this.opciones.graphUrl, valor.clave);
  }

  /** Prueba la clave en Meta y, si sirve, la guarda cifrada con su página y su Instagram. Nunca la devuelve. */
  async guardarMeta(contexto: Contexto, cuerpo: unknown): Promise<EstadoMetaConexion> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaPaginaMeta(cuerpo);
    if (!valor) throw new ErrorDatosNumeroOficial(Object.fromEntries(detalles.map((d) => [d.campo, d.mensaje])));
    const prueba = await probarClavePagina(this.opciones.graphUrl, valor.clave);
    // si ya estaba esa página, se actualiza; si es otra, se agrega (varias cuentas, como WhatsApp).
    const antes = (this.pagina.vistas ? await this.pagina.vistas(cuentaId) : []).find((p) => p.paginaId === prueba.paginaId) ?? null;
    await this.pagina.guardar(cuentaId, prueba, valor.clave, contexto.actor.id);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'meta_pagina_conectada',
      recurso: 'conexion_meta',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: antes ? { paginaId: antes.paginaId, instagramId: antes.instagramId } : null,
      despues: { paginaId: prueba.paginaId, instagramId: prueba.instagramId },
    });
    return this.meta(cuentaId, contexto.actor.id);
  }

  /** Quita una página (`paginaId`) o, sin ella, todas. */
  async quitarMeta(contexto: Contexto, paginaId?: string): Promise<EstadoMetaConexion> {
    const cuentaId = exigirCuenta(contexto);
    if (paginaId !== undefined && !/^\d{1,40}$/.test(paginaId)) throw new ErrorNoEncontrado('Esa página no está conectada.');
    const todas = this.pagina.vistas ? await this.pagina.vistas(cuentaId) : [];
    const antes = paginaId ? (todas.find((p) => p.paginaId === paginaId) ?? null) : await this.pagina.vista(cuentaId);
    if (paginaId && !antes) throw new ErrorNoEncontrado('Esa página no está conectada.');
    if (await this.pagina.quitar(cuentaId, paginaId)) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'meta_pagina_quitada',
        recurso: 'conexion_meta',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        antes: antes ? { paginaId: antes.paginaId, instagramId: antes.instagramId } : null,
        despues: null,
      });
    }
    return this.meta(cuentaId, contexto.actor.id);
  }

  // ─────────────────────────────: la aplicación de Meta y las cuentas ─────────────────────────────

  /** «Probar conexión» de la aplicación: con el App ID y la clave que se pegan o, sin ellos, con los guardados. No guarda. */
  async probarApp(contexto: Contexto, cuerpo: unknown): Promise<{ appIdFinal: string | null; appNombre: string | null }> {
    exigirCuenta(contexto);
    const c = o(cuerpo);
    if (!c.appId && !c.appSecret) {
      const guardada = this.app?.actual();
      if (!guardada) throw new ErrorConflicto('No hay ninguna aplicación guardada: pega su identificador y su clave secreta.');
      const r = await probarAppMeta(this.opciones.graphUrl, guardada.appId, guardada.secreto);
      return { appIdFinal: finalDeAppId(guardada.appId), appNombre: r.appNombre };
    }
    const { valor, detalles } = validarEntradaAppMeta(cuerpo);
    if (!valor) throw new ErrorDatosNumeroOficial(Object.fromEntries(detalles.map((d) => [d.campo, d.mensaje])));
    const r = await probarAppMeta(this.opciones.graphUrl, valor.appId, valor.appSecret);
    return { appIdFinal: finalDeAppId(valor.appId), appNombre: r.appNombre };
  }

  /**
   * `PUT /api/conexiones/meta/app` `{ appId, appSecret }`: la comprueba en Meta y, si sirve, la guarda cifrada (con los
   * textos de verificación que genera el CRM). Chatwoot la recibe de la tarea del servidor en unos minutos (`app.chatwoot`
   * dice cuándo). La clave nunca vuelve ni queda en la auditoría.
   */
  async guardarApp(contexto: Contexto, cuerpo: unknown): Promise<EstadoMetaConexion> {
    const cuentaId = exigirCuenta(contexto);
    if (!this.app) throw new ErrorConflicto('Este servidor no puede guardar la aplicación de Meta.');
    const { valor, detalles } = validarEntradaAppMeta(cuerpo);
    if (!valor) throw new ErrorDatosNumeroOficial(Object.fromEntries(detalles.map((d) => [d.campo, d.mensaje])));
    const { appNombre } = await probarAppMeta(this.opciones.graphUrl, valor.appId, valor.appSecret);
    const antes = await this.app.vista(cuentaId);
    await this.app.guardar(cuentaId, { appId: valor.appId, appSecret: valor.appSecret, appNombre }, contexto.actor.id);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'meta_app_guardada',
      recurso: 'conexion_meta',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: antes ? { appIdFinal: finalDeAppId(antes.appId), version: antes.version } : null,
      despues: { appIdFinal: finalDeAppId(valor.appId) },
    });
    this.log.log(`Aplicación de Meta guardada desde «Conexiones» (cuenta ${cuentaId}).`);
    return this.meta(cuentaId, contexto.actor.id);
  }

  /** `DELETE /api/conexiones/meta/app`: «Desconectar». La tarea del servidor la vacía en Chatwoot. */
  async quitarApp(contexto: Contexto): Promise<EstadoMetaConexion> {
    const cuentaId = exigirCuenta(contexto);
    const antes = this.app ? await this.app.vista(cuentaId) : null;
    if (this.app && (await this.app.quitar(cuentaId))) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'meta_app_quitada',
        recurso: 'conexion_meta',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        antes: antes ? { appIdFinal: finalDeAppId(antes.appId) } : null,
        despues: null,
      });
    }
    return this.meta(cuentaId, contexto.actor.id);
  }

  /**
   * `POST /api/conexiones/meta/cuentas` `{ canal, tokenPagina }`: comprueba la clave en Meta, crea la bandeja en Chatwoot
   * (o usa la que ya tenga esa página), suscribe la página a los avisos (mensajes y comentarios) y la guarda en el CRM
   * con la clave cifrada. Pide la aplicación antes: sin ella, Chatwoot no recibiría los mensajes.
   */
  async conectarCuenta(contexto: Contexto, cuerpo: unknown): Promise<EstadoMetaConexion> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaCuentaMeta(cuerpo);
    if (!valor) throw new ErrorDatosNumeroOficial(Object.fromEntries(detalles.map((d) => [d.campo, d.mensaje])));
    if (!this.app?.actual()) throw new ErrorConflicto('Primero guarda los datos de la aplicación de Meta.');
    const cuenta = this.cuenta;
    if (!cuenta) throw new ErrorConflicto('Chatwoot no está conectado al CRM.');
    // La clave de la página o, si el negocio pegó la de su usuario, la de la página que sale de ella (no vence).
    const app = this.app.actual()!;
    let clave = valor.tokenPagina;
    let prueba: PruebaPaginaMeta;
    try {
      prueba = await probarClavePagina(this.opciones.graphUrl, clave);
    } catch (e) {
      const esDeUsuario = e instanceof ErrorDatosNumeroOficial && /no es de una página/.test(e.errores['clave'] ?? '');
      if (!esDeUsuario) throw comoCampo(e, 'tokenPagina');
      const paginaId = typeof o(cuerpo).paginaId === 'string' && /^\d{1,40}$/.test(String(o(cuerpo).paginaId)) ? String(o(cuerpo).paginaId) : null;
      clave = await claveDePaginaDesdeUsuario(this.opciones.graphUrl, app, clave, paginaId);
      prueba = await probarClavePagina(this.opciones.graphUrl, clave).catch((x: unknown) => {
        throw comoCampo(x, 'tokenPagina');
      });
    }
    if (valor.canal === 'instagram' && !prueba.instagramId) {
      throw new ErrorDatosNumeroOficial({ tokenPagina: 'Esa página no tiene una cuenta de Instagram profesional vinculada. Vincúlala en Meta y vuelve a pegar la clave.' });
    }
    const bandejas = await this.bandejasDeChatwoot();
    if (bandejas === null) throw new ErrorChatwootNoDisponible('No pudimos leer Chatwoot. Vuelve a intentarlo en un momento.');
    const ya = bandejas.find(
      (b) =>
        (b.channel_type === CANAL_FACEBOOK && String(b.page_id ?? '') === prueba.paginaId) ||
        (valor.canal === 'instagram' && b.channel_type === CANAL_INSTAGRAM && !!prueba.instagramId && String(b.instagram_id ?? '') === prueba.instagramId),
    );
    let bandejaId: number;
    let creada = false;
    if (ya) bandejaId = Number(ya.id);
    else {
      try {
        bandejaId = await crearBandejaDePagina(cuenta, prueba, clave, nombreDeBandeja(valor.canal, prueba));
        creada = true;
      } catch (e) {
        throw new ErrorChatwootNoDisponible(`Chatwoot no pudo crear la línea: ${(e as Error).message.slice(0, 160)}`);
      }
    }
    const suscrita = await suscribirPagina(this.opciones.graphUrl, prueba.paginaId, clave);
    if (!suscrita) this.log.warn(`Meta no aceptó suscribir la página a los avisos (bandeja ${bandejaId}); los mensajes pueden no llegar hasta reintentar.`);
    await this.pagina.guardar(cuentaId, prueba, clave, contexto.actor.id);
    // La bandeja queda anotada en la página (también si ya existía en Chatwoot: desde ahora se quita desde aquí).
    if (this.pagina.anotarBandeja) await this.pagina.anotarBandeja(cuentaId, prueba.paginaId, bandejaId, valor.canal);
    this.cache = null;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'meta_cuenta_conectada',
      recurso: 'conexion_meta',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { canal: valor.canal, paginaId: prueba.paginaId, instagramId: prueba.instagramId, bandejaId, creada, suscrita },
    });
    this.log.log(`Cuenta de ${valor.canal} conectada desde «Conexiones» en la bandeja ${bandejaId}${creada ? ' (nueva)' : ''}.`);
    return this.meta(cuentaId, contexto.actor.id);
  }

  /**
   * `DELETE /api/conexiones/meta/cuentas/:id`: quita la cuenta en los dos lados. Con bandeja: la borra en Chatwoot (con
   * sus conversaciones, como «Borrar bandeja» de Chatwoot; Chatwoot desuscribe la página) y borra la página del CRM si
   * ninguna otra bandeja la usa. Sin bandeja (`pagina-<id>`): solo la página del CRM.
   */
  async quitarCuenta(contexto: Contexto, crudo: string): Promise<EstadoMetaConexion> {
    const cuentaId = exigirCuenta(contexto);
    const sinBandeja = /^pagina-(\d{1,40})$/.exec(crudo);
    if (sinBandeja) return this.quitarMeta(contexto, sinBandeja[1]);
    const id = /^\d{1,10}$/.test(crudo) ? Number(crudo) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) throw new ErrorNoEncontrado('Esa cuenta no está conectada.');
    const cuenta = this.cuenta;
    if (!cuenta) throw new ErrorConflicto('Chatwoot no está conectado al CRM.');
    const bandejas = await this.bandejasDeChatwoot();
    if (bandejas === null) throw new ErrorChatwootNoDisponible('No pudimos leer Chatwoot. Vuelve a intentarlo en un momento.');
    const b = bandejas.find((x) => Number(x.id) === id && (x.channel_type === CANAL_FACEBOOK || x.channel_type === CANAL_INSTAGRAM));
    if (!b) throw new ErrorNoEncontrado('Esa cuenta no está conectada.');
    try {
      await api(cuenta, `/inboxes/${id}`, 'DELETE');
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`Chatwoot no pudo quitar la línea: ${(e as Error).message.slice(0, 160)}`);
    }
    const paginaId = texto(b.page_id);
    const anotadas = this.pagina.bandejas ? await this.pagina.bandejas(cuentaId) : [];
    const propia = anotadas.find((x) => x.bandejaId === id)?.paginaId ?? paginaId;
    const otra = bandejas.some((x) => Number(x.id) !== id && x.channel_type === CANAL_FACEBOOK && !!propia && String(x.page_id ?? '') === propia);
    if (propia && !otra) await this.pagina.quitar(cuentaId, propia);
    this.cache = null;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'meta_cuenta_quitada',
      recurso: 'conexion_meta',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { bandejaId: id, paginaId: propia ?? null, canal: b.channel_type === CANAL_INSTAGRAM ? 'instagram' : 'facebook' },
      despues: { desde: 'conexiones' },
    });
    this.log.log(`Cuenta de la bandeja ${id} quitada desde «Conexiones».`);
    // Chatwoot borra la bandeja en segundo plano (`DeleteObjectJob`): hasta que termine, se enseña sin ella.
    const estado = await this.meta(cuentaId, contexto.actor.id);
    return { ...estado, cuentas: estado.cuentas.filter((c) => c.bandejaId !== id), bandejas: estado.bandejas.filter((x) => x.bandejaId !== id) };
  }
}
