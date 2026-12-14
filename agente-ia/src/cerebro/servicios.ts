/*
 * ─── los servicios del agente («skills») y las solicitudes sobre los datos (protección de datos) ──────────────────────
 *
 * módulo IA: los servicios (comprobante de pago, solicitud sobre los datos, crisis, síntoma
 * tras un servicio, pide una persona, queja y los que agregue el negocio) son DATOS que el modelo consulta en vivo
 * (`GET ia/servicios?q=&tema=` y `GET ia/servicios/:clave`). Si el CRM no responde (o todavía no tiene la ruta),
 * los de por defecto (`IA_POR_DEFECTO` de contratos/src/modulo-ia.ts). El modelo decide cuándo aplica uno (lenguaje); el
 * código ejecuta su efecto: una nota para la persona responsable con la etiqueta del servicio y, si el protocolo lo
 * dice (`pasaAPersona`,: el comprobante de pago), el paso de la conversación a una persona; y la guía de lo que se le
 * dice al cliente.
 *
 * Solicitud sobre los datos (`registrar_solicitud_datos`, tipo y resumen): la registra en el CRM
 * (`POST /api/interno/agente/solicitudes-datos`), deja la nota para la persona responsable de datos personales y, con una
 * revocación de la autorización, la registra además en `POST /consentimientos` como hoy. Sin regex sobre lo que escribió.
 *
 * Puro salvo las llamadas al CRM.
 */
import { IA_POR_DEFECTO, TIPOS_SOLICITUD_DATOS, type ServicioIaParaAgente, type TipoSolicitudDatos } from '../comun/contratos';

/** Lo que el agente necesita del CRM para los servicios y las solicitudes (las funciones de `CrmInterno`). */
export interface FuenteServiciosCrm {
  iaServicios?(filtro: { q?: string; tema?: string; estado?: 'publicada' | 'borrador' }): Promise<unknown>;
  iaServicio?(clave: string, estado?: 'publicada' | 'borrador'): Promise<unknown>;
  registrarSolicitudDatos?(peticion: unknown): Promise<unknown>;
  /** `POST /api/interno/agente/preguntas-sin-respuesta`. */
  registrarPreguntaSinRespuesta?(peticion: PeticionPreguntaSinRespuesta): Promise<unknown>;
  registrarConsentimiento?(peticion: { persona: { tipo: 'cliente' | 'lead'; id: string }; estado: 'aceptado' | 'rechazado'; chatwootConversacionId: string; chatwootMensajeId: string }): Promise<void>;
}

/** Los servicios por defecto, ya con su responsable resuelto (como los devuelve el CRM). Pura. */
export function serviciosPorDefecto(): ServicioIaParaAgente[] {
  const responsables = new Map(IA_POR_DEFECTO.elementos.responsable.map((r) => [r.clave, r.datos]));
  return IA_POR_DEFECTO.elementos.servicio
    .filter((p) => p.activo)
    .map((p) => {
      const d = p.datos;
      const r = d.responsable ? responsables.get(d.responsable) : undefined;
      return {
        clave: p.clave,
        nombre: d.nombre,
        cuandoAplica: d.cuandoAplica,
        queHace: d.queHace,
        responsable: r && d.responsable ? { clave: d.responsable, ...r } : null,
        etiqueta: d.etiqueta,
        mensajeCliente: d.mensajeCliente,
        sigueAtendiendo: d.sigueAtendiendo !== false,
        pasaAPersona: d.pasaAPersona === true,
        urgente: d.urgente === true,
        registra: d.registra,
        pideDatos: d.pideDatos === true,
        palabrasClave: d.palabrasClave ?? [],
        editado: false,
      } as ServicioIaParaAgente;
    });
}

/** Un servicio del CRM, validado (lo que no tiene la forma, `null`). Pura. */
export function leerServicio(v: unknown): ServicioIaParaAgente | null {
  const o = v as Partial<ServicioIaParaAgente> | null;
  if (!o || typeof o !== 'object' || typeof o.clave !== 'string' || typeof o.nombre !== 'string' || typeof o.queHace !== 'string') return null;
  return {
    clave: o.clave.slice(0, 60),
    nombre: o.nombre.slice(0, 80),
    cuandoAplica: typeof o.cuandoAplica === 'string' ? o.cuandoAplica.slice(0, 1_500) : '',
    queHace: o.queHace.slice(0, 2_000),
    responsable: o.responsable && typeof o.responsable === 'object' && typeof o.responsable.nombre === 'string' ? o.responsable : null,
    etiqueta: typeof o.etiqueta === 'string' && /^[a-z0-9][a-z0-9_-]{0,49}$/.test(o.etiqueta) ? o.etiqueta : null,
    mensajeCliente: typeof o.mensajeCliente === 'string' ? o.mensajeCliente.slice(0, 1_000) : null,
    sigueAtendiendo: o.sigueAtendiendo !== false,
    // un CRM que todavía no manda el campo (anterior a la 095) no pasa a nadie, como antes.
    pasaAPersona: o.pasaAPersona === true,
    urgente: o.urgente === true,
    registra: o.registra === 'solicitud_datos' ? 'solicitud_datos' : null,
    pideDatos: o.pideDatos === true,
    palabrasClave: Array.isArray(o.palabrasClave) ? o.palabrasClave.filter((x): x is string => typeof x === 'string').slice(0, 20) : [],
    editado: o.editado === true,
  };
}

/** Los servicios: del CRM y, si no responde, los de por defecto. Nunca lanza. */
export class ServiciosConRespaldo {
  constructor(
    private readonly crm: FuenteServiciosCrm | null,
    private readonly estado: 'publicada' | 'borrador' = 'publicada',
  ) {}

  async indice(): Promise<{ fuente: 'crm' | 'por_defecto'; servicios: { clave: string; nombre: string; cuandoAplica: string }[] }> {
    try {
      if (this.crm?.iaServicios) {
        const r = (await this.crm.iaServicios({ estado: this.estado })) as { servicios?: unknown };
        if (Array.isArray(r?.servicios)) {
          return {
            fuente: 'crm',
            servicios: r.servicios
              .filter((p): p is { clave: string; nombre: string; cuandoAplica?: string } => Boolean(p) && typeof (p as { clave?: unknown }).clave === 'string' && typeof (p as { nombre?: unknown }).nombre === 'string')
              .map((p) => ({ clave: p.clave, nombre: p.nombre, cuandoAplica: (p.cuandoAplica ?? '').slice(0, 300) })),
          };
        }
      }
    } catch {
      // Sigue con los de por defecto.
    }
    return { fuente: 'por_defecto', servicios: serviciosPorDefecto().map((p) => ({ clave: p.clave, nombre: p.nombre, cuandoAplica: p.cuandoAplica.slice(0, 300) })) };
  }

  async leer(clave: string): Promise<{ fuente: 'crm' | 'por_defecto'; servicio: ServicioIaParaAgente } | null> {
    try {
      if (this.crm?.iaServicio) {
        const p = leerServicio(await this.crm.iaServicio(clave, this.estado));
        if (p) return { fuente: 'crm', servicio: p };
      }
    } catch {
      // Sigue con los de por defecto.
    }
    const p = serviciosPorDefecto().find((x) => x.clave === clave);
    return p ? { fuente: 'por_defecto', servicio: p } : null;
  }
}

/** ¿Es un tipo de solicitud de datos del contrato? Pura. */
export function esTipoSolicitud(v: unknown): v is TipoSolicitudDatos {
  return typeof v === 'string' && (TIPOS_SOLICITUD_DATOS as readonly string[]).includes(v);
}

/** La respuesta del CRM al registrar la solicitud, validada (lo que no viene, `null`). Pura. */
export function leerRespuestaSolicitud(v: unknown): { id: string | null; venceEn: string | null; plazoRespuestaDiasHabiles: number | null; nueva: boolean } {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const plazo = o['plazoRespuestaDiasHabiles'];
  return {
    id: typeof o['id'] === 'string' ? o['id'] : null,
    venceEn: typeof o['venceEn'] === 'string' ? o['venceEn'] : null,
    plazoRespuestaDiasHabiles: typeof plazo === 'number' && Number.isInteger(plazo) && plazo > 0 ? plazo : null,
    nueva: o['nueva'] !== false,
  };
}

/** la petición de una pregunta sin respuesta. */
export interface PeticionPreguntaSinRespuesta {
  clave: string;
  tema: string;
  pregunta: string;
  chatwootMensajeId: string | null;
}

/**
 * La clave con la que el CRM agrupa las preguntas iguales o muy parecidas (`^[a-z0-9][a-z0-9-]{0,119}$`, ): la da el
 * modelo (que es quien entiende que dos preguntas son la misma, con sinónimos) y el código solo le da la forma: minúsculas,
 * sin tildes ni signos, palabras con guion. Sin clave del modelo, la del tema. Pura.
 */
export function clavePregunta(clave: string, tema: string): string | null {
  const forma = (t: string) =>
    t
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120)
      .replace(/-+$/g, '');
  const k = forma(clave) || forma(tema);
  return /^[a-z0-9][a-z0-9-]{0,119}$/.test(k) ? k : null;
}

/**
 * Lo que el CRM rechaza por parecer un dato personal en el resumen: una cifra de
 * 7 o más dígitos, un celular con espacios o guiones, o un correo. Mira el resumen que escribió el MODELO, no lo que escribió
 * el cliente. Pura.
 */
export const PARECE_DATO_PERSONAL = /\d{7,}|\+?\d{2,3}[ -]\d{3}[ -]?\d{4}\b|[\w.+-]+@[\w-]+\.[\w.-]+/;
