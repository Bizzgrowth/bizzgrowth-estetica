import { createHmac } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  erroresRespuestaApartarAgendaIa,
  erroresRespuestaCancelarAgendaIa,
  erroresRespuestaCitasAgendaIa,
  erroresRespuestaConfirmarAgendaIa,
  erroresRespuestaReagendarAgendaIa,
  erroresRespuestaFranjasAgendaIa,
  erroresRespuestaLiberarAgendaIa,
  erroresRespuestaValidarAgendaIa,
  PREFIJO_HUELLA_CODIGO_PROMOCION,
  RUTAS_AGENTE_AGENDA_IA,
  RUTAS_LISTA_ESPERA_AGENTE,
  RUTA_ALERTA_TURNO_AGENTE,
  RUTA_BIENVENIDA_ANUNCIO_AGENTE,
  type PeticionAlertaTurno,
  type PeticionAnotarListaEspera,
  type PeticionBienvenidaAnuncio,
  type RespuestaAlertaTurno,
  type RespuestaAnotarListaEspera,
  type RespuestaBienvenidaAnuncio,
  type PeticionPromocionNoAplica,
  type PeticionValidarCodigoPromocion,
  type PeticionPromocionesPersona,
  type ConsultaFranjasAgendaIa,
  type ContextoAgente,
  type PeticionApartarAgendaIa,
  type PeticionCancelarAgendaIa,
  type PeticionCitasAgendaIa,
  type PeticionConfirmarAgendaIa,
  type PeticionReagendarAgendaIa,
  type RespuestaCancelarAgendaIa,
  type RespuestaCitasAgendaIa,
  type RespuestaReagendarAgendaIa,
  type PeticionConsentimiento,
  type PeticionContextoAgente,
  type PeticionLiberarAgendaIa,
  type PeticionPrimeraRespuesta,
  type PeticionUnirCelular,
  type RespuestaUnirCelular,
  type PeticionValidarAgendaIa,
  type RespuestaApartarAgendaIa,
  type RespuestaConfirmarAgendaIa,
  type RespuestaFranjasAgendaIa,
  type RespuestaLiberarAgendaIa,
  type RespuestaValidarAgendaIa,
} from '../comun/contratos';
import { RUTAS_CATALOGO_AGENTE } from '../cerebro/contrato-catalogo';
import { ErrorDependencia } from '../nucleo/errores';
import { Configuracion } from '../nucleo/configuracion';
import { leerOperacionCrm, type ContextoConOperacion, type OperacionCrm } from '../nucleo/operacion';
import type { PuertoCrm } from '../turnos/puertos';
import { getJson, patchJson, postJson } from './http';
import { medirEtapa } from '../nucleo/tiempos';

/** API interna del CRM (`/api/interno/agente/*`, ADR-018), con el token de servicio. */
@Injectable()
export class CrmInterno implements PuertoCrm {
  private readonly log = new Logger('CrmInterno');
  /** Los avisos de `operacion` ya escritos en este proceso: el mismo valor inválido llega en cada turno y se avisa una vez. */
  private readonly avisados = new Set<string>();
  /**
   * Fase T (operación): el último bloque `operacion` que llegó (ya validado) y cuándo, solo para mostrarlo en `/salud` y en
   * `/interno/prompt`. Ningún turno decide con esto: cada uno usa el de su propio contexto.
   */
  ultimaOperacion: { operacion: OperacionCrm | null; vistoEn: string } | null = null;

  /**
   * (B): la última respuesta buena de «¿lista de espera encendida?» y cuándo. Se pregunta al empezar cada turno; lo leído
   * hace menos de un minuto vale sin volver a preguntar, como lo fijo del prefijo (`VIGENCIA_FIJOS_MS`).
   */
  private listaEspera: { activa: boolean; en: number } | null = null;

  constructor(private readonly configuracion: Configuracion) {}

  /**
   * Fase T (operación): la respuesta trae además el bloque `operacion` y `actualizadoEn`. Se lee y se valida aquí con tolerancia (`leerOperacionCrm`): lo que no vale queda en `null` (manda el entorno),
   * con un aviso en el log sin el valor recibido. Un CRM anterior no lo trae: `operacion: null`.
   */
  async contexto(peticion: PeticionContextoAgente): Promise<ContextoConOperacion> {
    const crudo = await medirEtapa('contexto_crm', () => postJson<ContextoAgente & Record<string, unknown>>('crm', `${this.configuracion.crm.url}/contexto`, this.cabeceras(), peticion));
    const operacion = leerOperacionCrm(crudo, (aviso) => this.avisarUnaVez(aviso));
    this.ultimaOperacion = { operacion, vistoEn: new Date().toISOString() };
    const { operacion: _crudo, actualizadoEn: _fecha, ...resto } = crudo;
    return { ...(resto as unknown as ContextoAgente), operacion };
  }

  private avisarUnaVez(aviso: string): void {
    if (this.avisados.has(aviso)) return;
    if (this.avisados.size < 100) this.avisados.add(aviso);
    this.log.warn(`Configuración del panel del CRM: ${aviso}`);
  }

  /**
   * El CRM no tiene un punto solo para el corte: se pide el contexto entero
   * (para una persona ya identificada no escribe nada) y se toma la pausa.
   */
  async pausa(peticion: PeticionContextoAgente): Promise<ContextoAgente['pausa']> {
    return (await this.contexto(peticion)).pausa;
  }

  /**
   * el celular que dio quien escribe por Instagram o Facebook, al mismo lead o cliente. Plazo corto
   * (el turno no lo espera para responder); si falla, lanza y quien llama solo lo anota.
   */
  async unirCelular(peticion: PeticionUnirCelular): Promise<RespuestaUnirCelular> {
    return postJson<RespuestaUnirCelular>('crm', `${this.configuracion.crm.url}/celular`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  async registrarConsentimiento(peticion: PeticionConsentimiento): Promise<void> {
    await postJson('crm', `${this.configuracion.crm.url}/consentimientos`, this.cabeceras(), peticion);
  }

  async marcarReferente(clienteId: string): Promise<void> {
    await postJson('crm', `${this.configuracion.crm.url}/clientes/${encodeURIComponent(clienteId)}/referente`, this.cabeceras(), {});
  }

  async registrarPrimeraRespuesta(leadId: string, peticion: PeticionPrimeraRespuesta): Promise<void> {
    await postJson('crm', `${this.configuracion.crm.url}/leads/${encodeURIComponent(leadId)}/primera-respuesta`, this.cabeceras(), peticion);
  }

  /*
   * el calendario de la IA (`contratos/src/agenda-ia.ts`). Plazo corto (el turno espera):
   * si el CRM tarda o responde fuera del contrato, lanza y el turno sigue como con la agenda apagada.
   */
  async agendaIaFranjas(consulta: ConsultaFranjasAgendaIa): Promise<RespuestaFranjasAgendaIa> {
    const q = new URLSearchParams();
    if (consulta.desde) q.set('desde', consulta.desde);
    if (consulta.dias) q.set('dias', String(consulta.dias));
    if (consulta.servicio) q.set('servicio', consulta.servicio.slice(0, 120));
    const r = await getJson<RespuestaFranjasAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.franjas}${q.size ? `?${q}` : ''}`, this.cabeceras(), PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaFranjasAgendaIa(r), 'franjas');
  }

  /** (A): avisa al CRM de un traspaso o una marca para que alerte a la persona de turno (el CRM decide con su configuración; sin texto del cliente). */
  async alertaTurno(peticion: PeticionAlertaTurno): Promise<RespuestaAlertaTurno> {
    return postJson<RespuestaAlertaTurno>('crm', `${this.configuracion.crm.url}/${RUTA_ALERTA_TURNO_AGENTE}`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /** (B): ¿está encendida la lista de espera? */
  async listaEsperaActiva(): Promise<boolean> {
    if (this.listaEspera && Date.now() - this.listaEspera.en < VIGENCIA_LISTA_ESPERA_MS) return this.listaEspera.activa;
    const r = await getJson<{ activa?: unknown }>('crm', `${this.configuracion.crm.url}/${RUTAS_LISTA_ESPERA_AGENTE.estado}`, this.cabeceras(), PLAZO_CATALOGO_MS);
    this.listaEspera = { activa: r?.activa === true, en: Date.now() };
    return this.listaEspera.activa;
  }

  async listaEsperaAnotar(peticion: PeticionAnotarListaEspera): Promise<RespuestaAnotarListaEspera> {
    return postJson<RespuestaAnotarListaEspera>('crm', `${this.configuracion.crm.url}/${RUTAS_LISTA_ESPERA_AGENTE.anotar}`, this.cabeceras(), peticion, PLAZO_AGENDA_IA_MS);
  }

  async listaEsperaPorAvisar(): Promise<{ id: string; conversacionId: string; servicio: string | null; cupoInicio: string }[]> {
    const r = await getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_LISTA_ESPERA_AGENTE.porAvisar}`, this.cabeceras(), PLAZO_CATALOGO_MS);
    return Array.isArray(r) ? (r as { id: string; conversacionId: string; servicio: string | null; cupoInicio: string }[]) : [];
  }

  async listaEsperaAvisada(peticion: { id: string; resultado: 'enviada' | 'fallo'; motivo?: string }): Promise<void> {
    await postJson('crm', `${this.configuracion.crm.url}/${RUTAS_LISTA_ESPERA_AGENTE.avisada}`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /** (C): el enfoque de saludo que el negocio definió para este anuncio o campaña (solo lee). */
  async bienvenidaAnuncio(peticion: PeticionBienvenidaAnuncio): Promise<RespuestaBienvenidaAnuncio> {
    return postJson<RespuestaBienvenidaAnuncio>('crm', `${this.configuracion.crm.url}/${RUTA_BIENVENIDA_ANUNCIO_AGENTE}`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  async agendaIaValidar(peticion: PeticionValidarAgendaIa): Promise<RespuestaValidarAgendaIa> {
    const r = await postJson<RespuestaValidarAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.validar}`, this.cabeceras(), peticion, PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaValidarAgendaIa(r), 'validar');
  }

  async agendaIaApartar(peticion: PeticionApartarAgendaIa): Promise<RespuestaApartarAgendaIa> {
    const r = await postJson<RespuestaApartarAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.apartar}`, this.cabeceras(), peticion, PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaApartarAgendaIa(r), 'apartar');
  }

  async agendaIaLiberar(peticion: PeticionLiberarAgendaIa): Promise<RespuestaLiberarAgendaIa> {
    const r = await postJson<RespuestaLiberarAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.liberar}`, this.cabeceras(), peticion, PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaLiberarAgendaIa(r), 'liberar');
  }

  /**
   * la IA confirma la reserva con los datos de. El cuerpo lleva solo el id de la reserva, la
   * conversación y las partes del perfil que dio el cliente (`nombre`, `documento`, `mayor_de_edad`…), nunca sus valores.
   */
  async agendaIaConfirmar(peticion: PeticionConfirmarAgendaIa): Promise<RespuestaConfirmarAgendaIa> {
    const cuerpo: PeticionConfirmarAgendaIa = {
      reservaId: peticion.reservaId,
      conversacionId: peticion.conversacionId,
      perfil: [...new Set(peticion.perfil)],
    };
    const r = await postJson<RespuestaConfirmarAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.confirmar}`, this.cabeceras(), cuerpo, PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaConfirmarAgendaIa(r), 'confirmar');
  }

  /** las citas vigentes de quien escribe (reservas confirmadas). Sin datos de ella. */
  async agendaIaCitas(peticion: PeticionCitasAgendaIa): Promise<RespuestaCitasAgendaIa> {
    const r = await postJson<RespuestaCitasAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.citas}`, this.cabeceras(), peticion, PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaCitasAgendaIa(r), 'citas');
  }

  /** cancelar por el chat una cita confirmada (si no se puede, el motivo). */
  async agendaIaCancelar(peticion: PeticionCancelarAgendaIa): Promise<RespuestaCancelarAgendaIa> {
    const r = await postJson<RespuestaCancelarAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.cancelar}`, this.cabeceras(), peticion, PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaCancelarAgendaIa(r), 'cancelar');
  }

  /** mover una cita confirmada a la hora ya apartada (la anterior se suelta solo si la nueva quedó). */
  async agendaIaReagendar(peticion: PeticionReagendarAgendaIa): Promise<RespuestaReagendarAgendaIa> {
    const r = await postJson<RespuestaReagendarAgendaIa>('crm', `${this.configuracion.crm.url}/${RUTAS_AGENTE_AGENDA_IA.reagendar}`, this.cabeceras(), peticion, PLAZO_AGENDA_IA_MS);
    return conContrato(r, erroresRespuestaReagendarAgendaIa(r), 'reagendar');
  }

  /*
   * AGENTE_CEREBRO=herramientas (`src/cerebro/`): el catálogo, los datos y las reglas del negocio desde la base
   * del CRM (la que el negocio edita), no desde los JSON del agente. Devuelven el cuerpo crudo: lo valida
   * `cerebro/contrato-catalogo.ts`. Plazo corto: el turno espera. Lanzan si el CRM no responde o la ruta no existe (404);
   * entonces el cerebro usa la última respuesta buena del CRM (`cerebro/cache-conocimiento.ts`), nunca los JSON.
   */
  agenteCatalogoBuscar(consulta: string): Promise<unknown> {
    const q = new URLSearchParams({ q: consulta.slice(0, 120) });
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.buscar}?${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  agenteCatalogoIndice(): Promise<unknown> {
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.indice}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  agenteNegocio(tema: string): Promise<unknown> {
    //: `q=` texto libre (lo que escribió el modelo) además del tema.
    const q = new URLSearchParams({ tema: tema.slice(0, 80), q: tema.slice(0, 200) });
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.negocio}?${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  /** todos los temas vigentes de una categoría (la ficha del negocio del prefijo). */
  agenteNegocioCategoria(categoria: string): Promise<unknown> {
    const q = new URLSearchParams({ categoria: categoria.slice(0, 40) });
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.negocio}?${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  /** el material encendido que la IA puede mandar. Solo lee. */
  agenteMaterial(): Promise<unknown> {
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.material}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  /** el archivo de una pieza encendida (base64). Solo lee. */
  agenteMaterialArchivo(id: string): Promise<unknown> {
    // Un archivo pesa más que una consulta del catálogo (hasta 5 MB): más plazo.
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.material}/${encodeURIComponent(id)}/archivo`, this.cabeceras(), PLAZO_CATALOGO_MS * 4);
  }

  /** Un documento que la IA puede enviar: el mensaje con un enlace nuevo que vence, para esa conversación. */
  agenteDocumentoEnlace(documentoId: string, conversacionId: number): Promise<unknown> {
    return postJson<unknown>(
      'crm',
      `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.documentos}/${encodeURIComponent(documentoId)}/enlace`,
      this.cabeceras(),
      { conversacionId },
      PLAZO_CATALOGO_MS,
    );
  }

  /** Promociones (099): solo las encendidas y vigentes hoy en la ciudad del negocio. Solo lee: el agente no crea ni cambia promociones. */
  agentePromociones(): Promise<unknown> {
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.promociones}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  /**
   * las promociones que le aplican hoy a quien escribe (la persona que identificó `contexto`: el CRM la vuelve a
   * leer y decide; el agente no). Solo lee.
   */
  agentePromocionesPersona(peticion: PeticionPromocionesPersona): Promise<unknown> {
    return postJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.promocionesPersona}`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /**
   * valida el código de una promoción que escribió ella (el CRM cuenta los intentos fallidos por conversación y
   * día). El código va solo en el cuerpo de esta petición: nunca en la URL ni en el log.
   */
  agentePromocionValidarCodigo(peticion: PeticionValidarCodigoPromocion): Promise<unknown> {
    return postJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.validarCodigoPromocion}`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /** Para la nota del equipo: cuál promoción de Promociones nombró y por qué no le aplica hoy. Solo lee. */
  agentePromocionNoAplica(peticion: PeticionPromocionNoAplica): Promise<unknown> {
    return postJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.promocionNoAplica}`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /**
   * la huella con que el CRM marca el código de una promoción (`PREFIJO_HUELLA_CODIGO_PROMOCION`: HMAC-SHA256 con
   * el token de servicio), para que el cerebro reconozca el código en su propia respuesta sin recibirlo.
   */
  huellaCodigoPromocion(ref: string, normalizado: string): string {
    return createHmac('sha256', this.configuracion.crm.token).update(`${PREFIJO_HUELLA_CODIGO_PROMOCION}${ref}:${normalizado}`).digest('hex');
  }

  agenteReglas(tema: string): Promise<unknown> {
    const q = new URLSearchParams({ tema: tema.slice(0, 80) });
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/${RUTAS_CATALOGO_AGENTE.reglas}?${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  /*
   * módulo IA: la configuración corta (con ETag), las consultas en vivo de los
   * servicios del agente y los profesionales, la ficha del cliente y las solicitudes de datos (protección de datos). Todas con
   * el token de servicio; `estado=borrador` solo para «Qué ve el agente» y «Probar».
   */
  async configuracionIa(estado: 'publicada' | 'borrador', etag: string | null): Promise<{ estado: 304 } | { estado: 200; cuerpo: unknown; etag: string | null }> {
    const q = estado === 'borrador' ? '?estado=borrador' : '';
    const r = await fetch(`${this.configuracion.crm.url}/ia${q}`, {
      // 195: el agente cuenta sus variables de freno, para que «Inteligencia artificial» diga si el servidor frena algo.
      headers: { Accept: 'application/json', ...this.cabeceras(), 'x-agente-servidor': this.servidorAgente(), ...(etag ? { 'If-None-Match': etag } : {}) },
      signal: AbortSignal.timeout(PLAZO_CATALOGO_MS),
    });
    if (r.status === 304) return { estado: 304 };
    if (!r.ok) throw new ErrorDependencia('crm', `la configuración del módulo IA respondió ${r.status}`);
    return { estado: 200, cuerpo: await r.json(), etag: r.headers.get('etag') };
  }

  iaServicios(filtro: { q?: string; tema?: string; estado?: 'publicada' | 'borrador' }): Promise<unknown> {
    const q = new URLSearchParams({ ...(filtro.q ? { q: filtro.q.slice(0, 120) } : {}), ...(filtro.tema ? { tema: filtro.tema.slice(0, 80) } : {}), ...(filtro.estado === 'borrador' ? { estado: 'borrador' } : {}) });
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/ia/servicios?${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  iaServicio(clave: string, estado: 'publicada' | 'borrador' = 'publicada'): Promise<unknown> {
    const q = estado === 'borrador' ? '?estado=borrador' : '';
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/ia/servicios/${encodeURIComponent(clave.slice(0, 60))}${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  iaProfesionales(servicio: string | null): Promise<unknown> {
    const q = new URLSearchParams(servicio ? { servicio: servicio.slice(0, 120) } : {});
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/ia/profesionales?${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  fichaIa(persona: { tipo: 'lead' | 'cliente' | 'beneficiario'; id: string }): Promise<unknown> {
    const q = new URLSearchParams({ personaTipo: persona.tipo, personaId: persona.id });
    return getJson<unknown>('crm', `${this.configuracion.crm.url}/ficha?${q}`, this.cabeceras(), PLAZO_CATALOGO_MS);
  }

  actualizarFichaIa(peticion: unknown): Promise<unknown> {
    return patchJson<unknown>('crm', `${this.configuracion.crm.url}/ficha`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /** crea (o devuelve) el beneficiario de esta conversación, con su relación. */
  crearBeneficiario(peticion: unknown): Promise<unknown> {
    return postJson<unknown>('crm', `${this.configuracion.crm.url}/beneficiarios`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /** la pregunta que el agente no supo responder, agrupada por su clave. */
  registrarPreguntaSinRespuesta(peticion: unknown): Promise<unknown> {
    return postJson<unknown>('crm', `${this.configuracion.crm.url}/preguntas-sin-respuesta`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  registrarSolicitudDatos(peticion: unknown): Promise<unknown> {
    return postJson<unknown>('crm', `${this.configuracion.crm.url}/solicitudes-datos`, this.cabeceras(), peticion, PLAZO_CATALOGO_MS);
  }

  /** «AGENTE_SEGUIMIENTO=panel;…»: solo los modos de los interruptores que decide el negocio, nunca un secreto. */
  private servidorAgente(): string {
    const c = this.configuracion as unknown as { seguimientoServidor?: string; seguimientoAgendaServidor?: string; queSigaLaIaServidor?: string };
    return [
      `AGENTE_SEGUIMIENTO=${c.seguimientoServidor ?? 'panel'}`,
      `AGENTE_SEGUIMIENTO_AGENDA=${c.seguimientoAgendaServidor ?? 'panel'}`,
      `AGENTE_QUE_SIGA_LA_IA=${c.queSigaLaIaServidor ?? 'panel'}`,
    ].join(';');
  }

  private cabeceras(): Record<string, string> {
    return { Authorization: `Bearer ${this.configuracion.crm.token}` };
  }
}

/** plazo de cada llamada al calendario de la IA (el turno la espera con la conversación bloqueada). */
export const PLAZO_AGENDA_IA_MS = 4_000;
/** AGENTE_CEREBRO=herramientas: plazo de cada consulta al catálogo, los datos o las reglas del negocio. */
export const PLAZO_CATALOGO_MS = 3_000;
/** (B): cuánto vale la respuesta de «¿lista de espera encendida?» (encender o apagar llega en un minuto). */
export const VIGENCIA_LISTA_ESPERA_MS = 60_000;

/** La respuesta si cumple el contrato; si no, un error de dependencia (sin el cuerpo: puede traer datos). */
function conContrato<T>(respuesta: T, errores: string[], ruta: string): T {
  if (errores.length) throw new ErrorDependencia('crm', `agenda-ia/${ruta} fuera del contrato: ${errores.slice(0, 3).join('; ')}`);
  return respuesta;
}
