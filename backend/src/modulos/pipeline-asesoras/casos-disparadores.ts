import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DISPARADORES_MAX,
  ESTADOS_ACCION_PENDIENTE,
  INTERRUPTOR_DISPARADORES,
  NOMBRE_DISPARADOR_MAX,
  PERMISO_PIPELINE,
  TEXTO_PRUEBA_MAX,
  coincideMensaje,
  dominioWebhook,
  instanteDeFecha,
  miraLinea,
  proximaCorrida,
  validarEntradaDisparador,
  type AccionDisparador,
  type AccionDisparadorValidada,
  type AccionDisparadorVista,
  type CombinarCondiciones,
  type CondicionDisparador,
  type DisparadorValidado,
  type DisparadorVista,
  type EditarDisparadorEntrada,
  type EjecucionDisparadorVista,
  type EstadoAccionPendiente,
  type EstadoDisparadoresVista,
  type FrecuenciaRegla,
  type ModoPalabras,
  type NivelLead,
  type OpcionesDisparadoresVista,
  type OrigenDisparador,
  type ProbarDisparadorResultado,
  type CodigoPermiso,
  type RamaDisparador,
} from '../../comun/contratos';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { CasosCampanas } from '../supervision/casos-campanas';
import { estadoEnvioDesdeEntorno } from '../supervision/envio-campanas';
import { SQL_CON_LEADS, SQL_PERSONA_DE_LA_NEGOCIO } from '../crm/asesora-del-lead';
import { validarUrlWebhook } from './acciones-etapa';
import {
  MAX_INTENTOS_DISPARADOR,
  accionesGuardadas,
  columnasDeProgramacion,
  condicionesGuardadas,
  disparadoresEncendidos,
  pasosGuardados,
  programacionDeFila,
  type AccionGuardada,
} from './disparadores';
import { cuerpoObjeto, idValido, texto } from './validar-pipeline';

/** El mismo permiso que «Enviar campaña». */
const PERMISO_ENVIAR_CAMPANAS = 'campana:enviar' as CodigoPermiso;

const REGISTRO_POR_DEFECTO = 50;
const REGISTRO_MAXIMO = 200;

/** Lo que estos casos leen de Chatwoot: las líneas (del sincronizador) y los equipos. */
export type PuertoLineas = Pick<SincronizadorChatwoot, 'estado'>;
export type PuertoEquipos = Pick<AdministracionChatwoot, 'configurada' | 'equipos'>;

interface FilaDisparador {
  id: string;
  nombre: string;
  activo: boolean;
  condicion: CondicionDisparador;
  palabras: string[] | string;
  modo_palabras: ModoPalabras;
  lineas: number[] | string;
  horas: number | null;
  temperatura: NivelLead | null;
  origen: OrigenDisparador | null;
  etapa_condicion_id: string | null;
  etapa_condicion_nombre: string | null;
  pipeline_condicion_nombre: string | null;
  salvo_etiqueta: string | null;
  una_vez: boolean;
  accion: AccionDisparador;
  pipeline_id: string | null;
  pipeline_nombre: string | null;
  etapa_id: string | null;
  etapa_nombre: string | null;
  etiqueta: string | null;
  equipo_chatwoot_id: number | null;
  equipo_nombre: string | null;
  nota: string | null;
  condiciones: unknown;
  combinar: CombinarCondiciones;
  acciones: unknown;
  acciones_si_no: unknown;
  programada_para: Date | string | null;
  frecuencia: FrecuenciaRegla | null;
  dia_semana: number | null;
  dia_mes: number | null;
  hora_programada: string | null;
  tope_corrida: number | null;
  ultima_corrida: Date | string | null;
  ultima_corrida_cumplian: number | null;
  ultima_corrida_tocadas: number | null;
  activo_desde: Date | string;
  creado_en: Date | string;
}

/** Nombre de cada etapa y de su pipeline, para enseñar las acciones y condiciones guardadas en la lista. */
type NombresEtapas = ReadonlyMap<string, { etapa: string; pipeline: string }>;

interface FilaEjecucion {
  id: string;
  disparador_id: string | null;
  nombre: string;
  condicion: CondicionDisparador;
  accion: AccionDisparador;
  detalle: string;
  chatwoot_conversacion_id: number | null;
  estado: EstadoAccionPendiente;
  intentos: number;
  max_intentos: number;
  ultimo_error: string | null;
  rama: RamaDisparador | null;
  pasos: unknown;
  proximo_intento_en: Date | string;
  creado_en: Date | string;
  terminado_en: Date | string | null;
}

const SELECT_DISPARADOR = `SELECT d.id, d.nombre, d.activo, d.condicion, d.palabras, d.modo_palabras, d.lineas, d.horas, d.temperatura, d.origen,
    d.etapa_condicion_id, ec.nombre AS etapa_condicion_nombre, pc.nombre AS pipeline_condicion_nombre, d.salvo_etiqueta,
    d.una_vez, d.accion, d.pipeline_id, p.nombre AS pipeline_nombre, d.etapa_id, e.nombre AS etapa_nombre, d.etiqueta,
    d.equipo_chatwoot_id, d.equipo_nombre, d.nota, d.condiciones, d.combinar, d.acciones, d.acciones_si_no, d.activo_desde, d.creado_en,
    d.programada_para, d.frecuencia, d.dia_semana, d.dia_mes, d.hora_programada, d.tope_corrida, d.ultima_corrida, d.ultima_corrida_cumplian,
    d.ultima_corrida_tocadas
  FROM disparadores d
  LEFT JOIN pipelines p ON p.id = d.pipeline_id
  LEFT JOIN pipeline_etapas e ON e.id = d.etapa_id
  LEFT JOIN pipeline_etapas ec ON ec.id = d.etapa_condicion_id
  LEFT JOIN pipelines pc ON pc.id = ec.pipeline_id`;

/** `varchar[]` / `integer[]` de PostgreSQL: un arreglo (pg, PGlite) o su texto `{a,b}`. */
export function arregloDe(valor: unknown): string[] {
  if (Array.isArray(valor)) return valor.map(String);
  if (typeof valor === 'string') {
    const dentro = valor.replace(/^\{|\}$/g, '').trim();
    return dentro === '' ? [] : dentro.split(',').map(v => v.trim().replace(/^"|"$/g, ''));
  }
  return [];
}

/**
 * Configurar, probar y ver lo que hicieron los disparadores por mensaje o por condición (migración 129). Se
 * gestionan en el Pipeline › Automatizaciones. Todo exige `pipeline:administrar`, en la ruta (`@Permiso`) y aquí.
 *
 * Con `CRM_DISPARADORES` apagado (por defecto) se crean, se editan y se prueban, pero el motor no mira ni ejecuta nada;
 * `estado` lo dice para que la pantalla lo enseñe.
 */
@Injectable()
export class CasosDisparadores {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Optional() @Inject(SincronizadorChatwoot) private readonly lineas?: PuertoLineas | null,
    @Optional() @Inject(AdministracionChatwoot) private readonly chatwoot?: PuertoEquipos | null,
    /** Cifra la clave de cada aviso a otro sistema (sin él, no se puede crear un aviso). */
    @Optional() @Inject(Cifrador) private readonly cifrador?: Pick<Cifrador, 'cifrar'> | null,
    /** «Mandarle un WhatsApp»: si la campaña elegida puede salir hoy (sin él, esa acción no se puede crear). */
    @Optional() @Inject(CasosCampanas) private readonly campanas?: Pick<CasosCampanas, 'motivoParaRegla' | 'cancelarPendientesDeRegla'> | null,
  ) {}

  /** El entorno que se mira para el envío de campañas (las pruebas lo cambian). */
  entorno: NodeJS.ProcessEnv = process.env;

  async estado(contexto: Contexto, entorno: NodeJS.ProcessEnv = process.env): Promise<EstadoDisparadoresVista> {
    await this.exigir(contexto);
    return {
      encendidos: disparadoresEncendidos(entorno),
      interruptor: INTERRUPTOR_DISPARADORES,
      lecturaChatwoot: Boolean(this.lineas?.estado().disponible),
      conectandoChatwoot: Boolean((this.lineas?.estado() as { conectando?: boolean } | undefined)?.conectando),
      maxIntentos: MAX_INTENTOS_DISPARADOR,
    };
  }

  /** Las líneas que lee el CRM y los equipos de Chatwoot, para elegir en el formulario. */
  async opciones(contexto: Contexto): Promise<OpcionesDisparadoresVista> {
    const cuentaId = await this.exigir(contexto);
    const estado = this.lineas?.estado();
    const lineas = (estado?.bandejas ?? []).map(b => ({ id: Number(b.id), nombre: b.nombre }));
    let aviso: string | null = estado?.disponible ? null : 'No hemos podido leer Chatwoot: la lista de líneas puede estar incompleta. Vuelve a abrirla en un minuto.';
    let equipos: OpcionesDisparadoresVista['equipos'] = [];
    if (this.chatwoot?.configurada()) {
      try {
        equipos = (await this.chatwoot.equipos()).map(e => ({ id: e.id, nombre: e.nombre, asignaSolo: e.asignaSolo }));
      } catch {
        aviso = 'No pudimos leer los equipos de Chatwoot. Vuelve a intentarlo en un momento.';
      }
    }
    // Para «Asignar a una persona» y el responsable de una tarea: las personas activas y los equipos del CRM.
    const personas = await this.db.query<{ id: string; nombre_completo: string; chatwoot_user_id: number | null; con_leads: boolean }>(
      `SELECT u.id, u.nombre_completo, v.chatwoot_user_id, ${SQL_CON_LEADS} AS con_leads
       FROM usuarios u LEFT JOIN usuarios_chatwoot v ON v.cuenta_id = u.cuenta_id AND v.usuario_id = u.id
       WHERE ${SQL_PERSONA_DE_LA_NEGOCIO} ORDER BY lower(u.nombre_completo)`,
      [cuentaId],
    );
    const equiposCrm = await this.db.query<{ id: string; nombre: string; personas: number }>(
      `SELECT e.id, e.nombre, (SELECT count(*)::int FROM equipo_miembros m JOIN usuarios u ON u.id = m.usuario_id
         WHERE m.equipo_id = e.id AND ${SQL_PERSONA_DE_LA_NEGOCIO}) AS personas
       FROM equipos e WHERE e.cuenta_id = $1 AND e.activo ORDER BY lower(e.nombre)`,
      [cuentaId],
    );
    return {
      lineas,
      equipos,
      personas: personas.rows.map(f => ({ id: String(f.id), nombre: f.nombre_completo, enChatwoot: f.chatwoot_user_id !== null, conLeads: f.con_leads === true })),
      equiposCrm: equiposCrm.rows.map(f => ({ id: String(f.id), nombre: f.nombre, personas: Number(f.personas) })),
      aviso,
    };
  }

  async listar(contexto: Contexto): Promise<DisparadorVista[]> {
    const cuentaId = await this.exigir(contexto);
    const filas = await this.db.query<FilaDisparador>(`${SELECT_DISPARADOR} WHERE d.cuenta_id = $1 ORDER BY d.creado_en, d.id`, [cuentaId]);
    const nombres = await this.nombresEtapas(cuentaId, filas.rows);
    const vistas = filas.rows.map(f => vista(f, nombres));
    // «Mandarle un WhatsApp»: si el mensaje automático hoy no saldría (Meta lo rechazó, falta aprobarlo, se borró…), la
    // frase de la regla lo dice.
    const avisos = new Map<string, string | null>();
    for (const a of vistas.flatMap(v => [...v.acciones, ...v.accionesSiNo])) {
      if (a.tipo !== 'plantilla' || !a.campanaId) continue;
      if (!avisos.has(a.campanaId)) {
        avisos.set(a.campanaId, this.campanas ? await this.campanas.motivoParaRegla(cuentaId, a.campanaId) : 'El envío de WhatsApp no está disponible en este servidor.');
      }
      a.campanaAviso = avisos.get(a.campanaId) ?? null;
    }
    return vistas;
  }

  /**
   * Uno nuevo (como mucho {@link DISPARADORES_MAX} por cuenta). Mover y «está en la etapa»: a una etapa de un pipeline
   * ACTIVO de la cuenta. En una etapa: la que mira, también de un pipeline activo de la cuenta.
   * Equipo: uno de Chatwoot que no asigne solo a una persona (así la IA sigue igual). Líneas: de las que lee el CRM.
   * Aviso a otro sistema: URL https pública (`validarUrlWebhook`) y la clave, cifrada; nunca se devuelve ni se audita.
   * Las acciones se guardan en orden en la lista; la primera, también en las columnas de siempre.
   */
  private async preparar(contexto: Contexto, cuentaId: string, cuerpo: unknown) {
    const { valor: datos, detalles } = validarEntradaDisparador(cuerpo);
    if (!datos) throw new ErrorValidacion(detalles[0]?.mensaje ?? 'Revisa el disparador.', detalles);
    const todas = [...datos.acciones, ...datos.accionesSiNo];

    // Etapas destino y etapas de «está en la etapa»: de un pipeline activo de esta cuenta.
    const pedidas = [
      ...todas.filter(a => a.tipo === 'mover_etapa').map(a => ({ id: a.etapaId!, campo: 'etapaId' })),
      ...datos.condiciones.filter(c => c.tipo === 'etapa').map(c => ({ id: c.etapaId!, campo: 'condiciones' })),
    ];
    const pipelineDeEtapa = new Map<string, string>();
    if (pedidas.length > 0) {
      const etapas = await this.db.query<{ id: string; pipeline_id: string; activo: boolean }>(
        `SELECT e.id, e.pipeline_id, p.activo FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
         WHERE e.id::text = ANY($1::text[]) AND p.cuenta_id = $2`,
        [[...new Set(pedidas.map(p => p.id))], cuentaId],
      );
      const porId = new Map(etapas.rows.map(f => [String(f.id).toLowerCase(), f]));
      for (const p of pedidas) {
        const fila = porId.get(p.id);
        if (!fila) throw new ErrorNoEncontrado('No encontramos esa etapa en este negocio.');
        if (!fila.activo) throw new ErrorValidacion('Ese pipeline está desactivado.', [{ campo: p.campo, mensaje: 'Elige una etapa de un pipeline activo.' }]);
        pipelineDeEtapa.set(p.id, fila.pipeline_id);
      }
    }

    if (datos.condicion === 'en_etapa') {
      const etapa = await this.db.query<{ activo: boolean }>(
        `SELECT p.activo FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id WHERE e.id = $1 AND p.cuenta_id = $2`,
        [datos.etapaCondicionId, cuentaId],
      );
      const fila = etapa.rows[0];
      if (!fila) throw new ErrorNoEncontrado('No encontramos esa etapa.');
      if (!fila.activo) throw new ErrorValidacion('Ese pipeline está desactivado.', [{ campo: 'etapaCondicionId', mensaje: 'Elige una etapa de un pipeline activo.' }]);
    }

    const nombreDeEquipo = new Map<number, string>();
    if (todas.some(a => a.tipo === 'equipo')) {
      if (!this.chatwoot?.configurada()) throw new ErrorValidacion('Chatwoot no está conectado al CRM: no se pueden elegir equipos.', [{ campo: 'equipoId', mensaje: 'Sin Chatwoot.' }]);
      let equipos: Awaited<ReturnType<PuertoEquipos['equipos']>>;
      try {
        equipos = await this.chatwoot.equipos();
      } catch {
        throw new ErrorValidacion('No pudimos leer los equipos de Chatwoot. Vuelve a intentarlo en un momento.', [{ campo: 'equipoId', mensaje: 'Chatwoot no respondió.' }]);
      }
      for (const a of todas.filter(x => x.tipo === 'equipo')) {
        const equipo = equipos.find(e => e.id === a.equipoId);
        if (!equipo) throw new ErrorValidacion('Ese equipo no existe en Chatwoot.', [{ campo: 'equipoId', mensaje: 'Elige otro equipo.' }]);
        if (equipo.asignaSolo) {
          throw new ErrorValidacion(
            `El equipo «${equipo.nombre}» asigna solo cada conversación a una persona, y eso cambiaría cómo atiende la IA. Elige un equipo sin asignación automática.`,
            [{ campo: 'equipoId', mensaje: 'Equipo con asignación automática.' }],
          );
        }
        nombreDeEquipo.set(equipo.id, equipo.nombre.slice(0, 120));
      }
    }

    // Aviso a otro sistema: la URL, otra vez con las reglas del servidor (nunca a la red interna), y la clave, cifrada.
    if (todas.some(a => a.tipo === 'webhook')) {
      if (!this.cifrador) throw new ErrorValidacion('No se puede guardar la clave del aviso en este momento.', [{ campo: 'secreto', mensaje: 'Sin cifrado.' }]);
      for (const a of todas.filter(x => x.tipo === 'webhook')) a.url = validarUrlWebhook(a.url);
    }
    // Mandarle un WhatsApp: lo activa quien puede enviar campañas, con un mensaje automático aprobado que hoy podría salir.
    const nombreDeCampana = new Map<string, string>();
    if (todas.some(a => a.tipo === 'plantilla')) {
      if (!(await puedeEfectivo(this.db, contexto, PERMISO_ENVIAR_CAMPANAS))) {
        throw new ErrorValidacion('Mandar un WhatsApp desde una regla lo activa quien puede enviar campañas. Pídeselo a administración.', [{ campo: 'campanaId', mensaje: 'Sin permiso.' }]);
      }
      const envio = estadoEnvioDesdeEntorno(this.entorno);
      if (!envio.configurado) throw new ErrorValidacion(envio.motivo ?? 'El envío de WhatsApp está apagado en el servidor.', [{ campo: 'campanaId', mensaje: 'Envío apagado.' }]);
      for (const a of todas.filter(x => x.tipo === 'plantilla')) {
        const motivo = this.campanas ? await this.campanas.motivoParaRegla(cuentaId, a.campanaId!) : 'El envío de campañas no está disponible en este servidor.';
        if (motivo) throw new ErrorValidacion(motivo, [{ campo: 'campanaId', mensaje: 'Mensaje no disponible.' }]);
        const r = await this.db.query<{ nombre: string }>(`SELECT nombre FROM campanas WHERE id = $1 AND cuenta_id = $2`, [a.campanaId, cuentaId]);
        nombreDeCampana.set(a.campanaId!, (r.rows[0]?.nombre ?? '').slice(0, 160));
      }
    }
    // Fecha y hora: una que venga (lo que ya pasó no se haría nunca).
    if (datos.condicion === 'fecha_hora' && datos.programada?.fecha && instanteDeFecha(datos.programada.fecha, datos.programada.hora) <= Date.now()) {
      throw new ErrorValidacion('Ese día y esa hora ya pasaron: elige unos que vengan.', [{ campo: 'programada.fecha', mensaje: 'Ya pasó.' }]);
    }
    // Asignar y tareas: personas activas del negocio y equipos activos del CRM; se guardan con su nombre.
    const nombreDePersona = new Map<string, string>();
    const usuariosPedidos = [...new Set(todas.map(a => a.usuarioId).filter((x): x is string => Boolean(x)))];
    if (usuariosPedidos.length > 0) {
      const r = await this.db.query<{ id: string; nombre_completo: string; con_leads: boolean }>(
        `SELECT u.id, u.nombre_completo, ${SQL_CON_LEADS} AS con_leads FROM usuarios u WHERE ${SQL_PERSONA_DE_LA_NEGOCIO} AND u.id::text = ANY($2::text[])`,
        [cuentaId, usuariosPedidos],
      );
      for (const f of r.rows) nombreDePersona.set(String(f.id).toLowerCase(), f.nombre_completo.slice(0, 120));
      const falta = usuariosPedidos.find(u => !nombreDePersona.has(u));
      if (falta) throw new ErrorValidacion('Esa persona no está activa en el negocio: elige otra.', [{ campo: 'usuarioId', mensaje: 'Persona no activa.' }]);
      // Asignar un lead: solo a quien atiende leads (`SQL_CON_LEADS`); si no, quedaría con alguien que no lo ve o solo consulta.
      const conLeads = new Set(r.rows.filter(f => f.con_leads).map(f => String(f.id).toLowerCase()));
      const sinLeads = todas.find(a => a.tipo === 'asignar' && a.usuarioId && !conLeads.has(a.usuarioId));
      if (sinLeads) {
        throw new ErrorValidacion(`${nombreDePersona.get(sinLeads.usuarioId!) ?? 'Esa persona'} no atiende leads (no tiene el módulo Leads o solo consulta). Elige a alguien que atienda leads.`, [
          { campo: 'usuarioId', mensaje: 'No atiende leads.' },
        ]);
      }
    }
    const nombreDeEquipoCrm = new Map<string, string>();
    const equiposPedidos = [...new Set(todas.map(a => a.equipoCrmId).filter((x): x is string => Boolean(x)))];
    if (equiposPedidos.length > 0) {
      const r = await this.db.query<{ id: string; nombre: string }>(
        `SELECT id, nombre FROM equipos WHERE cuenta_id = $1 AND activo AND id::text = ANY($2::text[])`,
        [cuentaId, equiposPedidos],
      );
      for (const f of r.rows) nombreDeEquipoCrm.set(String(f.id).toLowerCase(), f.nombre.slice(0, 120));
      if (equiposPedidos.some(e => !nombreDeEquipoCrm.has(e))) {
        throw new ErrorValidacion('Ese equipo no existe o está desactivado: elige otro en Pipeline › Equipos.', [{ campo: 'equipoCrmId', mensaje: 'Equipo no activo.' }]);
      }
    }
    const guardar = (a: AccionDisparadorValidada): AccionGuardada => {
      switch (a.tipo) {
        case 'asignar':
          return a.usuarioId
            ? { tipo: a.tipo, usuarioId: a.usuarioId, usuarioNombre: nombreDePersona.get(a.usuarioId) ?? null }
            : { tipo: a.tipo, equipoCrmId: a.equipoCrmId, equipoCrmNombre: nombreDeEquipoCrm.get(a.equipoCrmId!) ?? null };
        case 'tarea':
          return {
            tipo: a.tipo,
            titulo: a.titulo,
            dias: a.dias,
            responsable: a.responsable,
            ...(a.responsable === 'persona' ? { usuarioId: a.usuarioId, usuarioNombre: nombreDePersona.get(a.usuarioId!) ?? null } : {}),
          };
        case 'cambiar_dato':
          return { tipo: a.tipo, campo: a.campo, valor: a.valor };
        case 'mover_etapa':
          return { tipo: a.tipo, pipelineId: pipelineDeEtapa.get(a.etapaId!)!, etapaId: a.etapaId };
        case 'etiqueta':
          return { tipo: a.tipo, etiqueta: a.etiqueta };
        case 'equipo':
          return { tipo: a.tipo, equipoId: a.equipoId, equipoNombre: nombreDeEquipo.get(a.equipoId!) ?? null };
        case 'nota':
          return { tipo: a.tipo, nota: a.nota };
        case 'webhook':
          return { tipo: a.tipo, url: a.url, campos: a.campos, secretoCifrado: this.cifrador!.cifrar(a.secreto!) };
        case 'plantilla':
          return { tipo: a.tipo, campanaId: a.campanaId, campanaNombre: nombreDeCampana.get(a.campanaId!) ?? null };
      }
    };
    const acciones = datos.acciones.map(guardar);
    const accionesSiNo = datos.accionesSiNo.map(guardar);
    // La primera acción, también en las columnas de siempre (las lee el código anterior si se vuelve atrás).
    const primera = acciones[0]!;

    const estadoLineas = this.lineas?.estado();
    if (datos.lineas.length > 0 && estadoLineas?.disponible) {
      const conocidas = new Set(estadoLineas.bandejas.map(b => Number(b.id)));
      const desconocida = datos.lineas.find(l => !conocidas.has(l));
      if (desconocida !== undefined) throw new ErrorValidacion('Esa línea no la lee el CRM.', [{ campo: 'lineas', mensaje: `La línea ${desconocida} no está entre las que lee el CRM.` }]);
    }
    return { datos, acciones, accionesSiNo, primera };
  }

  /** Crea la regla; con `activo: false` nace pausada (no mira nada hasta que alguien la reanude). */
  async crear(contexto: Contexto, cuerpo: unknown): Promise<DisparadorVista> {
    const cuentaId = await this.exigir(contexto);
    const crudo = cuerpoObjeto(cuerpo)['activo'];
    const activo = crudo === undefined ? true : activoDeLaRegla(crudo);
    const { datos, acciones, accionesSiNo, primera } = await this.preparar(contexto, cuentaId, cuerpo);
    const prog = columnasDeProgramacion(datos.programada);
    const id = randomUUID();
    await this.db.transaccion(async cliente => {
      // Bloquea la cuenta: dos altas a la vez no se saltan el máximo.
      await cliente.query(`SELECT id FROM cuentas WHERE id = $1 FOR UPDATE`, [cuentaId]);
      const conteo = await cliente.query<{ n: number }>(`SELECT count(*)::int AS n FROM disparadores WHERE cuenta_id = $1`, [cuentaId]);
      if ((conteo.rows[0]?.n ?? 0) >= DISPARADORES_MAX) {
        throw new ErrorValidacion(`Como máximo ${DISPARADORES_MAX} disparadores. Borra alguno que ya no uses.`, [{ campo: 'nombre', mensaje: 'Demasiados disparadores.' }]);
      }
      await cliente.query(
        `INSERT INTO disparadores (id, cuenta_id, nombre, condicion, palabras, modo_palabras, lineas, horas, temperatura, origen, una_vez,
           accion, pipeline_id, etapa_id, etiqueta, equipo_chatwoot_id, equipo_nombre, nota, creado_por, etapa_condicion_id, salvo_etiqueta,
           condiciones, combinar, acciones, acciones_si_no, activado_por,
           programada_para, frecuencia, dia_semana, dia_mes, hora_programada, tope_corrida, activo)
         VALUES ($1, $2, $3, $4, $5::varchar[], $6, $7::integer[], $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21,
           $22::jsonb, $23, $24::jsonb, $25::jsonb, $19, $26, $27, $28, $29, $30, $31, $32)`,
        [
          id, cuentaId, datos.nombre, datos.condicion, datos.palabras, datos.modoPalabras, datos.lineas, datos.horas, datos.temperatura, datos.origen,
          datos.unaVez, primera.tipo, primera.pipelineId ?? null, primera.etapaId ?? null, primera.etiqueta ?? null, primera.equipoId ?? null,
          primera.equipoNombre ?? null, primera.nota ?? null, contexto.actor.id, datos.etapaCondicionId, datos.salvoEtiqueta,
          JSON.stringify(datos.condiciones), datos.combinar, JSON.stringify(acciones), JSON.stringify(accionesSiNo),
          prog.programadaPara, prog.frecuencia, prog.diaSemana, prog.diaMes, prog.hora, prog.tope, activo,
        ],
      );
    });
    await this.registrar(contexto, cuentaId, 'disparador_creado', id, null, { ...resumenAuditoria(datos), activo });
    return this.uno(cuentaId, id);
  }

  /**
   * Cambiar lo que hace una regla (el editor de reglas): las mismas validaciones que al crearla. Mira desde ahora (como
   * al reactivarla): lo que estaba pendiente con la regla anterior se cancela («omitida»), para no ejecutar algo que la
   * negocio ya cambió. Sigue activa o pausada como estaba. Un aviso a otro sistema pide otra vez su clave (no se
   * devuelve nunca).
   */
  async reemplazar(contexto: Contexto, idCrudo: string, cuerpo: unknown): Promise<DisparadorVista> {
    const cuentaId = await this.exigir(contexto);
    const id = idValido(idCrudo);
    const antes = await this.uno(cuentaId, id);
    const { datos, acciones, accionesSiNo, primera } = await this.preparar(contexto, cuentaId, cuerpo);
    const prog = columnasDeProgramacion(datos.programada);
    await this.db.transaccion(async cliente => {
      const r = await cliente.query(
        `UPDATE disparadores SET nombre = $3, condicion = $4, palabras = $5::varchar[], modo_palabras = $6, lineas = $7::integer[], horas = $8,
           temperatura = $9, origen = $10, una_vez = $11, accion = $12, pipeline_id = $13, etapa_id = $14, etiqueta = $15,
           equipo_chatwoot_id = $16, equipo_nombre = $17, nota = $18, etapa_condicion_id = $19, salvo_etiqueta = $20,
           condiciones = $21::jsonb, combinar = $22, acciones = $23::jsonb, acciones_si_no = $24::jsonb,
           activado_por = $25, activo_desde = now(), actualizado_en = now(),
           programada_para = $26, frecuencia = $27, dia_semana = $28, dia_mes = $29, hora_programada = $30, tope_corrida = $31
         WHERE id = $1 AND cuenta_id = $2`,
        [
          id, cuentaId, datos.nombre, datos.condicion, datos.palabras, datos.modoPalabras, datos.lineas, datos.horas, datos.temperatura, datos.origen,
          datos.unaVez, primera.tipo, primera.pipelineId ?? null, primera.etapaId ?? null, primera.etiqueta ?? null, primera.equipoId ?? null,
          primera.equipoNombre ?? null, primera.nota ?? null, datos.etapaCondicionId, datos.salvoEtiqueta,
          JSON.stringify(datos.condiciones), datos.combinar, JSON.stringify(acciones), JSON.stringify(accionesSiNo), contexto.actor.id,
          prog.programadaPara, prog.frecuencia, prog.diaSemana, prog.diaMes, prog.hora, prog.tope,
        ],
      );
      if ((r.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos esa regla.');
      await cliente.query(
        `UPDATE disparador_ejecuciones SET estado = 'omitida', terminado_en = now(), actualizado_en = now(),
           ultimo_error = 'La regla cambió antes de ejecutarse: se canceló.'
         WHERE disparador_id = $1 AND cuenta_id = $2 AND estado = 'pendiente'`,
        [id, cuentaId],
      );
    });
    // Lo que la versión anterior había sumado a una campaña y todavía no salió, ya no sale.
    await this.campanas?.cancelarPendientesDeRegla(cuentaId, id);
    await this.registrar(contexto, cuentaId, 'disparador_cambiado', id, { nombre: antes.nombre, condicion: antes.condicion, accion: antes.accion }, resumenAuditoria(datos));
    return this.uno(cuentaId, id);
  }

  /** Cambiar el nombre o encender y apagar. Al volver a activarlo, mira desde ese momento (no lo de mientras estuvo apagado). */
  async editar(contexto: Contexto, idCrudo: string, cuerpo: unknown): Promise<DisparadorVista> {
    const cuentaId = await this.exigir(contexto);
    const id = idValido(idCrudo);
    const cambios = validarEditar(cuerpo);
    const antes = await this.uno(cuentaId, id);
    const reactivar = cambios.activo === true && !antes.activo;
    // Reactivar una regla que manda WhatsApp lo hace quien puede enviar campañas; queda como quien la activó.
    if (reactivar && [...antes.acciones, ...antes.accionesSiNo].some(a => a.tipo === 'plantilla') && !(await puedeEfectivo(this.db, contexto, PERMISO_ENVIAR_CAMPANAS))) {
      throw new ErrorValidacion('Esta regla manda un WhatsApp: la reactiva quien puede enviar campañas. Pídeselo a administración.', [{ campo: 'activo', mensaje: 'Sin permiso.' }]);
    }
    await this.db.query(
      `UPDATE disparadores SET nombre = coalesce($3, nombre), activo = coalesce($4, activo),
         activo_desde = CASE WHEN $5::boolean THEN now() ELSE activo_desde END,
         activado_por = CASE WHEN $5::boolean THEN $6::uuid ELSE activado_por END, actualizado_en = now()
       WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId, cambios.nombre ?? null, cambios.activo ?? null, reactivar, contexto.actor.id],
    );
    // Pausada: lo que había sumado a una campaña y todavía no salió, ya no sale.
    if (cambios.activo === false && antes.activo) await this.campanas?.cancelarPendientesDeRegla(cuentaId, id);
    await this.registrar(contexto, cuentaId, 'disparador_editado', id, { nombre: antes.nombre, activo: antes.activo }, { nombre: cambios.nombre, activo: cambios.activo });
    return this.uno(cuentaId, id);
  }

  /** Borra el disparador. Su registro se queda; lo que estuviera pendiente, «omitida» al ejecutarse. */
  async borrar(contexto: Contexto, idCrudo: string): Promise<{ borrado: true }> {
    const cuentaId = await this.exigir(contexto);
    const id = idValido(idCrudo);
    const antes = await this.uno(cuentaId, id);
    await this.campanas?.cancelarPendientesDeRegla(cuentaId, id);
    await this.db.query(`DELETE FROM disparadores WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    await this.registrar(contexto, cuentaId, 'disparador_borrado', id, { condicion: antes.condicion, accion: antes.accion }, null);
    return { borrado: true };
  }

  /**
   * «Probar con un texto»: qué disparadores por mensaje (activos o no) se cumplirían con ese texto, en esa línea. No
   * guarda el texto, no lo registra y no ejecuta nada.
   */
  async probar(contexto: Contexto, cuerpo: unknown): Promise<ProbarDisparadorResultado> {
    const cuentaId = await this.exigir(contexto);
    const c = cuerpoObjeto(cuerpo);
    const textoPrueba = typeof c['texto'] === 'string' ? c['texto'] : '';
    if (!textoPrueba.trim()) throw new ErrorValidacion('Escribe un mensaje de ejemplo.', [{ campo: 'texto', mensaje: 'Vacío.' }]);
    if (textoPrueba.length > TEXTO_PRUEBA_MAX) throw new ErrorValidacion(`Como máximo ${TEXTO_PRUEBA_MAX} caracteres.`, [{ campo: 'texto', mensaje: 'Muy largo.' }]);
    const lineaCruda = c['lineaId'];
    let lineaId: number | null = null;
    if (lineaCruda !== undefined && lineaCruda !== null && lineaCruda !== '') {
      if (typeof lineaCruda !== 'number' || !Number.isSafeInteger(lineaCruda) || lineaCruda <= 0) {
        throw new ErrorValidacion('Línea inválida.', [{ campo: 'lineaId', mensaje: 'Un número de bandeja.' }]);
      }
      lineaId = lineaCruda;
    }
    const filas = await this.db.query<FilaDisparador>(`${SELECT_DISPARADOR} WHERE d.cuenta_id = $1 AND d.condicion = 'mensaje' ORDER BY d.creado_en, d.id`, [cuentaId]);
    const disparadores = filas.rows.map(f => vista(f, new Map()));
    const coinciden = disparadores.flatMap(d => {
      if (!miraLinea(d.lineas, lineaId)) return [];
      const palabras = coincideMensaje(textoPrueba, d);
      return palabras ? [{ disparadorId: d.id, nombre: d.nombre, activo: d.activo, palabras, accion: d.accion, conCondiciones: d.condiciones.length > 0 }] : [];
    });
    return { coinciden, probados: disparadores.length };
  }

  /** Lo que disparó, de lo más reciente a lo más antiguo. `?estado=…&limite=n`. */
  async registro(contexto: Contexto, estadoCrudo: unknown, limiteCrudo: unknown): Promise<EjecucionDisparadorVista[]> {
    const cuentaId = await this.exigir(contexto);
    const estado = estadoCrudo === undefined || estadoCrudo === '' ? null : estadoCrudo;
    if (estado !== null && (typeof estado !== 'string' || !(ESTADOS_ACCION_PENDIENTE as readonly string[]).includes(estado))) {
      throw new ErrorValidacion('Estado inválido.', [{ campo: 'estado', mensaje: `Uno de: ${ESTADOS_ACCION_PENDIENTE.join(', ')}.` }]);
    }
    const limite = limiteCrudo === undefined || limiteCrudo === '' ? REGISTRO_POR_DEFECTO : Number(limiteCrudo);
    if (!Number.isInteger(limite) || limite < 1 || limite > REGISTRO_MAXIMO) {
      throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: `Entre 1 y ${REGISTRO_MAXIMO}.` }]);
    }
    const filas = await this.db.query<FilaEjecucion>(
      `SELECT id, disparador_id, nombre, condicion, accion, detalle, chatwoot_conversacion_id, estado, intentos, max_intentos, ultimo_error,
         rama, pasos, proximo_intento_en, creado_en, terminado_en
       FROM disparador_ejecuciones
       WHERE cuenta_id = $1 ${estado ? 'AND estado = $3' : ''}
       ORDER BY creado_en DESC, id
       LIMIT $2`,
      estado ? [cuentaId, limite, estado] : [cuentaId, limite],
    );
    return filas.rows.map(f => ({
      id: f.id,
      disparadorId: f.disparador_id,
      nombre: f.nombre,
      condicion: f.condicion,
      accion: f.accion,
      detalle: f.detalle,
      conversacionId: f.chatwoot_conversacion_id === null ? null : Number(f.chatwoot_conversacion_id),
      estado: f.estado,
      programadaPara: f.estado === 'pendiente' ? new Date(f.proximo_intento_en).toISOString() : null,
      intentos: Number(f.intentos),
      maxIntentos: Number(f.max_intentos),
      ultimoError: f.ultimo_error,
      rama: f.rama,
      pasos: pasosGuardados(f.pasos),
      creadoEn: new Date(f.creado_en).toISOString(),
      terminadoEn: f.terminado_en === null ? null : new Date(f.terminado_en).toISOString(),
    }));
  }

  //****  Apoyo  ****//

  private async uno(cuentaId: string, id: string): Promise<DisparadorVista> {
    const fila = await this.db.query<FilaDisparador>(`${SELECT_DISPARADOR} WHERE d.id = $1 AND d.cuenta_id = $2`, [id, cuentaId]);
    const d = fila.rows[0];
    if (!d) throw new ErrorNoEncontrado('No encontramos ese disparador.');
    return vista(d, await this.nombresEtapas(cuentaId, [d]));
  }

  /** Los nombres de las etapas que usan las listas (mover y «está en la etapa») de estos disparadores. */
  private async nombresEtapas(cuentaId: string, filas: readonly FilaDisparador[]): Promise<NombresEtapas> {
    const ids = new Set<string>();
    for (const f of filas) {
      for (const a of [...accionesGuardadas(f.acciones), ...accionesGuardadas(f.acciones_si_no)]) if (a.etapaId) ids.add(a.etapaId);
      for (const c of condicionesGuardadas(f.condiciones)) if (c.etapaId) ids.add(c.etapaId);
    }
    if (ids.size === 0) return new Map();
    const r = await this.db.query<{ id: string; etapa: string; pipeline: string }>(
      `SELECT e.id, e.nombre AS etapa, p.nombre AS pipeline FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
       WHERE e.id::text = ANY($1::text[]) AND p.cuenta_id = $2`,
      [[...ids], cuentaId],
    );
    return new Map(r.rows.map(f => [String(f.id).toLowerCase(), { etapa: f.etapa, pipeline: f.pipeline }]));
  }

  private async exigir(contexto: Contexto): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, PERMISO_PIPELINE.administrar))) throw new ErrorProhibido();
    return cuentaId;
  }

  private registrar(contexto: Contexto, cuentaId: string, accion: string, recursoId: string, antes: Record<string, unknown> | null, despues: Record<string, unknown> | null): Promise<void> {
    return this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion, recurso: 'disparador', recursoId, solicitudId: contexto.solicitudId, antes, despues });
  }
}

/**
 * Lo que va a la auditoría de un disparador: qué tipo es y a dónde va; sin la nota, las palabras completas ni la clave
 * (de un aviso, solo el dominio: la ruta de una URL puede llevar un secreto).
 */
function resumenAuditoria(datos: DisparadorValidado): Record<string, unknown> {
  const resumen = (a: AccionDisparadorValidada) => ({
    tipo: a.tipo,
    etapaId: a.etapaId,
    etiqueta: a.etiqueta,
    equipoId: a.equipoId,
    ...(a.tipo === 'webhook' ? { dominio: dominioWebhook(a.url), campos: a.campos } : {}),
    ...(a.tipo === 'plantilla' ? { campanaId: a.campanaId } : {}),
    ...(a.tipo === 'asignar' ? { usuarioId: a.usuarioId, equipoCrmId: a.equipoCrmId } : {}),
    ...(a.tipo === 'tarea' ? { dias: a.dias, responsable: a.responsable, usuarioId: a.usuarioId } : {}),
    ...(a.tipo === 'cambiar_dato' ? { campo: a.campo, valor: a.valor } : {}),
  });
  return {
    condicion: datos.condicion,
    accion: datos.accion,
    lineas: datos.lineas,
    palabras: datos.palabras.length,
    horas: datos.horas,
    temperatura: datos.temperatura,
    origen: datos.origen,
    etapaCondicionId: datos.etapaCondicionId,
    salvoEtiqueta: datos.salvoEtiqueta,
    condiciones: datos.condiciones,
    combinar: datos.combinar,
    acciones: datos.acciones.map(resumen),
    accionesSiNo: datos.accionesSiNo.map(resumen),
    programada: datos.programada,
  };
}

/** Si la regla está activa: sí o no. Otra cosa (`"no"`, `1`) se rechaza diciendo qué campo falla y qué espera. */
function activoDeLaRegla(valor: unknown): boolean {
  if (typeof valor !== 'boolean') throw new ErrorValidacion('Revisa si la regla está activa: sí o no.', [{ campo: 'activo', mensaje: 'Sí o no.' }]);
  return valor;
}

function validarEditar(cuerpo: unknown): EditarDisparadorEntrada {
  const c = cuerpoObjeto(cuerpo);
  const salida: EditarDisparadorEntrada = {};
  if (c['nombre'] !== undefined) salida.nombre = texto(c['nombre'], 'nombre', NOMBRE_DISPARADOR_MAX, 'el nombre del disparador');
  if (c['activo'] !== undefined) salida.activo = activoDeLaRegla(c['activo']);
  const fijos = Object.keys(c).filter(k => k !== 'nombre' && k !== 'activo');
  if (fijos.length > 0) {
    throw new ErrorValidacion('Lo que hace un disparador no se cambia: bórralo y crea otro.', [{ campo: fijos[0]!, mensaje: 'No editable.' }]);
  }
  if (Object.keys(salida).length === 0) throw new ErrorValidacion('No hay nada que cambiar.', [{ campo: 'cuerpo', mensaje: 'Sin campos editables.' }]);
  return salida;
}

/** Una acción guardada, para el panel: con los nombres de su etapa y sin la clave del aviso (solo si la tiene). */
function vistaAccion(a: AccionGuardada, nombres: NombresEtapas): AccionDisparadorVista {
  const etapa = a.etapaId ? nombres.get(a.etapaId.toLowerCase()) : undefined;
  return {
    tipo: a.tipo,
    etapaId: a.etapaId ?? null,
    etapaNombre: etapa?.etapa ?? null,
    pipelineNombre: etapa?.pipeline ?? null,
    etiqueta: a.etiqueta ?? null,
    equipoId: a.equipoId === null || a.equipoId === undefined ? null : Number(a.equipoId),
    equipoNombre: a.equipoNombre ?? null,
    nota: a.nota ?? null,
    url: a.url ?? null,
    campos: a.campos ?? [],
    tieneSecreto: Boolean(a.secretoCifrado),
    campanaId: a.campanaId ?? null,
    campanaNombre: a.campanaNombre ?? null,
    usuarioId: a.usuarioId ?? null,
    usuarioNombre: a.usuarioNombre ?? null,
    equipoCrmId: a.equipoCrmId ?? null,
    equipoCrmNombre: a.equipoCrmNombre ?? null,
    titulo: a.titulo ?? null,
    dias: a.dias === null || a.dias === undefined ? null : Number(a.dias),
    responsable: a.responsable ?? null,
    campo: a.campo ?? null,
    valor: a.valor ?? null,
  };
}

function vista(f: FilaDisparador, nombres: NombresEtapas, ahora: number = Date.now()): DisparadorVista {
  const acciones = accionesGuardadas(f.acciones, f).map(a => vistaAccion(a, nombres));
  const programada = f.hora_programada === undefined ? null : programacionDeFila(f);
  // La próxima corrida, desde que está activa (una regla activada hoy a las 9 no corre la de hoy a las 8).
  const proxima = programada ? proximaCorrida(programada, Math.max(ahora, new Date(f.activo_desde).getTime() - 1)) : null;
  // La de las columnas de siempre ya trae sus nombres por el JOIN.
  if (acciones[0] && f.etapa_id && acciones[0].etapaId === f.etapa_id) {
    acciones[0] = { ...acciones[0], etapaNombre: f.etapa_nombre, pipelineNombre: f.pipeline_nombre };
  }
  return {
    id: f.id,
    nombre: f.nombre,
    activo: f.activo,
    condicion: f.condicion,
    palabras: arregloDe(f.palabras),
    modoPalabras: f.modo_palabras,
    lineas: arregloDe(f.lineas).map(Number),
    horas: f.horas === null ? null : Number(f.horas),
    temperatura: f.temperatura,
    origen: f.origen,
    etapaCondicionId: f.etapa_condicion_id,
    etapaCondicionNombre: f.etapa_condicion_nombre,
    pipelineCondicionNombre: f.pipeline_condicion_nombre,
    salvoEtiqueta: f.salvo_etiqueta,
    unaVez: f.una_vez,
    accion: f.accion,
    etapaId: f.etapa_id,
    etapaNombre: f.etapa_nombre,
    pipelineNombre: f.pipeline_nombre,
    etiqueta: f.etiqueta,
    equipoId: f.equipo_chatwoot_id === null ? null : Number(f.equipo_chatwoot_id),
    equipoNombre: f.equipo_nombre,
    nota: f.nota,
    condiciones: condicionesGuardadas(f.condiciones).map(c => {
      const etapa = c.etapaId ? nombres.get(c.etapaId.toLowerCase()) : undefined;
      return { ...c, etapaNombre: etapa?.etapa ?? null, pipelineNombre: etapa?.pipeline ?? null };
    }),
    combinar: f.combinar ?? 'y',
    acciones,
    accionesSiNo: accionesGuardadas(f.acciones_si_no).map(a => vistaAccion(a, nombres)),
    programada,
    ultimaCorrida:
      f.ultima_corrida === null || f.ultima_corrida === undefined
        ? null
        : { en: new Date(f.ultima_corrida).toISOString(), cumplian: Number(f.ultima_corrida_cumplian ?? 0), tocadas: Number(f.ultima_corrida_tocadas ?? 0) },
    proximaCorrida: proxima === null ? null : new Date(proxima).toISOString(),
    activoDesde: new Date(f.activo_desde).toISOString(),
    creadoEn: new Date(f.creado_en).toISOString(),
  };
}
