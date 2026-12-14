import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { CriticidadVencimiento, EstadoVencimiento, PapelDestinatario, ResultadoAlarmasDocumentales } from '../../comun/contratos';
import { estadoDelInterruptor, interruptorDelPanelEncendido, modoDelInterruptor } from '../interruptores/estado';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { NotasPrivadasChatwoot } from '../vigilancia-traspasos/notas-privadas';
import { decidirAlarmas, textoAviso, type AccionAlarma, type AvisoPrevio } from './reglas-alarmas';
import { horaBogota } from './reglas-documental';

/** Interruptor del trabajo programado. Vacío o `apagado` (por defecto): no corre solo. */
export const INTERRUPTOR_ALARMAS_DOCUMENTALES = 'CRM_ALARMAS_DOCUMENTALES';
/**
 * Conversación de Chatwoot donde se deja cada aviso como nota interna mientras
 * no haya correo (SMTP, acceso 18 sin entregar). Vacía (por defecto): sin nota;
 * el aviso queda solo en el panel.
 */
export const VARIABLE_CONVERSACION_AVISOS = 'CRM_DOCUMENTAL_CHATWOOT_CONVERSACION';
/** Cada cuánto mira el trabajo. Los avisos son diarios: la unicidad de la base evita duplicarlos. */
export const CADA_MS = 15 * 60_000;
/** Hora del negocio desde la que se emiten los avisos del día («cuando comienza el día»). */
export const HORA_INICIO = 7;
/** Intentos de la nota en Chatwoot antes de rendirse. Nunca en bucle. */
export const INTENTOS_CHATWOOT = 5;
/** Notas por vuelta, como mucho. */
export const NOTAS_POR_VUELTA = 50;

type Consultable = Pick<BaseDatos, 'query' | 'transaccion'>;
export type PuertoNotas = Pick<NotasPrivadasChatwoot, 'configurada' | 'notaPrivada'>;

export function conversacionDeAvisos(entorno: NodeJS.ProcessEnv = process.env): number | null {
  const valor = (entorno[VARIABLE_CONVERSACION_AVISOS] ?? '').trim();
  return /^[1-9]\d{0,9}$/.test(valor) ? Number(valor) : null;
}

interface FilaAbierto {
  id: string;
  cuenta_id: string;
  titulo: string;
  categoria_nombre: string;
  ocultar_titulo: boolean;
  fecha_limite: string;
  criticidad: CriticidadVencimiento;
  estado: EstadoVencimiento;
  escalamiento_usuario_id: string | null;
}

/**
 * Motor de alarmas de vencimiento, programado.
 *
 * Cada {@link CADA_MS}, en el worker (o en `todo`), si
 * `CRM_ALARMAS_DOCUMENTALES=encendido` y ya son las {@link HORA_INICIO} en
 * zona del negocio, evalúa cada vencimiento abierto con `decidirAlarmas` y escribe los
 * avisos con sus destinatarios. **Idempotente:** la 043 tiene un índice único
 * por (vencimiento, día), por aviso escalado y por incidente; un `INSERT … ON
 * CONFLICT DO NOTHING` que no inserta no crea destinatarios ni nota.
 *
 * Canales: el registro en el panel siempre (cada destinatario lo ve en
 * «Documentos y vencimientos»); la nota interna en una conversación de Chatwoot
 * si `CRM_DOCUMENTAL_CHATWOOT_CONVERSACION` tiene un id; correo y WhatsApp a
 * responsables, no (sin SMTP y sin plantilla aprobada: [PENDIENTE CLIENTE]).
 *
 * `evaluar` también lo llama `POST /api/documentos/alarmas/ejecutar` (prueba de
 * aceptación de M6), sin mirar el interruptor ni la hora; la nota de Chatwoot la
 * entrega solo el trabajo programado, para que nunca haya dos procesos
 * enviándola.
 */
@Injectable()
export class TrabajoAlarmasDocumentales implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AlarmasDocumentales');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoAlarmasDocumentales> | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(NotasPrivadasChatwoot) private readonly notas: PuertoNotas,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'api') return;
    // Sin freno del servidor se programa siempre: el negocio las enciende en Documentos › Configuración y cada vuelta mira.
    if (modoDelInterruptor('alarmas_documentos') === 'desconocido') {
      this.log.warn(`${INTERRUPTOR_ALARMAS_DOCUMENTALES} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
    }
    if (estadoDelInterruptor('alarmas_documentos').origen === 'freno') return;
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.vuelta().finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta del trabajo programado. Nunca dos a la vez y nunca lanza. */
  vuelta(ahora: Date = new Date(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoAlarmasDocumentales> {
    if (this.enCurso) return Promise.resolve(vacio('en_curso'));
    this.enCurso = this.vueltaInterna(ahora, entorno)
      .catch(error => {
        this.log.error(`La vuelta de alarmas documentales falló: ${(error as Error).message}`);
        return vacio('hecha');
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vueltaInterna(ahora: Date, entorno: NodeJS.ProcessEnv): Promise<ResultadoAlarmasDocumentales> {
    if (!interruptorDelPanelEncendido('alarmas_documentos', entorno)) return vacio('apagado');
    if (horaBogota(ahora) < HORA_INICIO) return vacio('fuera_de_horario');
    const total = vacio('hecha');
    const cuentas = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado <> 'archivada' ORDER BY id`);
    for (const cuenta of cuentas.rows) {
      const parcial = await this.evaluar(cuenta.id, ahora, entorno);
      total.vencimientos += parcial.vencimientos;
      total.avisos += parcial.avisos;
      total.escalamientos += parcial.escalamientos;
      total.incidentes += parcial.incidentes;
    }
    total.chatwoot = await this.entregarChatwoot(entorno);
    return total;
  }

  /**
   * Evalúa los vencimientos abiertos de una cuenta y escribe los avisos que
   * tocan. Idempotente: llamarla dos veces el mismo día no duplica nada.
   */
  async evaluar(cuentaId: string, ahora: Date = new Date(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoAlarmasDocumentales> {
    const resultado = vacio('hecha');
    const conChatwoot = conversacionDeAvisos(entorno) !== null;
    const abiertos = await this.db.query<FilaAbierto>(
      `SELECT v.id, v.cuenta_id, v.titulo, c.nombre AS categoria_nombre, (c.negocio OR c.sensible) AS ocultar_titulo,
              to_char(v.fecha_limite, 'YYYY-MM-DD') AS fecha_limite, v.criticidad, v.estado, v.escalamiento_usuario_id
         FROM documental_vencimientos v JOIN documental_categorias c ON c.codigo = v.categoria
        WHERE v.cuenta_id = $1 AND v.estado <> 'resuelto'
        ORDER BY v.fecha_limite, v.id`,
      [cuentaId],
    );
    const direccion = (await this.db.query<{ id: string }>(
      `SELECT DISTINCT u.id FROM usuarios u JOIN usuario_roles ur ON ur.usuario_id = u.id JOIN roles r ON r.id = ur.rol_id
        WHERE u.cuenta_id = $1 AND u.estado = 'activo' AND r.codigo = 'ADMIN'`,
      [cuentaId],
    )).rows.map(f => f.id);

    for (const vencimiento of abiertos.rows) {
      resultado.vencimientos += 1;
      const avisos = await this.db.query<{
        id: string; tipo: AvisoPrevio['tipo']; dia: string; emitido_en: Date | string; confirmado_en: Date | string | null; sin_atender_en: Date | string | null;
      }>(
        `SELECT id, tipo, to_char(dia, 'YYYY-MM-DD') AS dia, emitido_en, confirmado_en, sin_atender_en
           FROM documental_avisos WHERE vencimiento_id = $1`,
        [vencimiento.id],
      );
      const previos: AvisoPrevio[] = avisos.rows.map(a => ({
        id: a.id,
        tipo: a.tipo,
        dia: a.dia,
        emitidoEn: new Date(a.emitido_en).toISOString(),
        confirmadoEn: a.confirmado_en === null ? null : new Date(a.confirmado_en).toISOString(),
        sinAtenderEn: a.sin_atender_en === null ? null : new Date(a.sin_atender_en).toISOString(),
      }));
      const acciones = decidirAlarmas({ fechaLimite: vencimiento.fecha_limite, estado: vencimiento.estado, avisos: previos }, ahora);
      if (acciones.length === 0) continue;
      const responsables = (await this.db.query<{ id: string }>(
        `SELECT u.id FROM documental_responsables r JOIN usuarios u ON u.id = r.usuario_id
          WHERE r.vencimiento_id = $1 AND u.estado = 'activo'`,
        [vencimiento.id],
      )).rows.map(f => f.id);
      for (const accion of acciones) {
        const destinatarios = this.destinatarios(accion, vencimiento, responsables, direccion);
        const insertado = await this.escribir(vencimiento, accion, destinatarios, ahora, conChatwoot);
        if (!insertado) continue;
        if (accion.tipo === 'aviso') resultado.avisos += 1;
        else if (accion.tipo === 'sin_atender') resultado.escalamientos += 1;
        else resultado.incidentes += 1;
      }
    }
    return resultado;
  }

  /**
   * A quién va cada aviso:
   * - hito, diario o alta tardía → responsables; en los últimos 15 días, copia
   *   al siguiente nivel (o a dirección si no hay), y si es «crítico», también a
   * dirección (tratamiento reforzado);
   * - sin atender → siguiente nivel (o dirección si no hay) y los responsables;
   * - incidente → dirección, siguiente nivel y responsables.
   * Dirección = usuarios activos con el rol de negocio ADMIN en la cuenta.
   */
  private destinatarios(
    accion: AccionAlarma,
    vencimiento: FilaAbierto,
    responsables: string[],
    direccion: string[],
  ): Map<string, PapelDestinatario> {
    const mapa = new Map<string, PapelDestinatario>();
    const poner = (ids: string[], papel: PapelDestinatario) => {
      for (const id of ids) if (!mapa.has(id)) mapa.set(id, papel);
    };
    const siguiente = vencimiento.escalamiento_usuario_id ? [vencimiento.escalamiento_usuario_id] : [];
    poner(responsables, 'responsable');
    if (accion.tipo === 'aviso') {
      if (accion.copiaSiguienteNivel) {
        poner(siguiente.length > 0 ? siguiente : direccion, siguiente.length > 0 ? 'siguiente_nivel' : 'direccion');
        if (vencimiento.criticidad === 'critico') poner(direccion, 'direccion');
      }
    } else if (accion.tipo === 'sin_atender') {
      poner(siguiente.length > 0 ? siguiente : direccion, siguiente.length > 0 ? 'siguiente_nivel' : 'direccion');
    } else {
      poner(direccion, 'direccion');
      poner(siguiente, 'siguiente_nivel');
    }
    return mapa;
  }

  /** Inserta el aviso y, solo si entró, sus destinatarios y la marca «sin atender» del aviso de origen. */
  private async escribir(
    vencimiento: FilaAbierto,
    accion: AccionAlarma,
    destinatarios: Map<string, PapelDestinatario>,
    ahora: Date,
    conChatwoot: boolean,
  ): Promise<boolean> {
    const id = randomUUID();
    const tipo = accion.tipo === 'aviso' ? accion.clase : accion.tipo;
    const origen = accion.tipo === 'sin_atender' ? accion.avisoOrigenId : null;
    const insertado = await this.db.transaccion(async cliente => {
      const fila = await cliente.query(
        `INSERT INTO documental_avisos (id, cuenta_id, vencimiento_id, tipo, dia, dias_restantes, aviso_origen_id, emitido_en, chatwoot_estado)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
        [id, vencimiento.cuenta_id, vencimiento.id, tipo, accion.dia, accion.diasRestantes, origen, ahora.toISOString(), conChatwoot ? 'pendiente' : 'no_aplica'],
      );
      if ((fila.rowCount ?? 0) === 0) return false;
      for (const [usuarioId, papel] of destinatarios) {
        await cliente.query(
          `INSERT INTO documental_avisos_destinatarios (aviso_id, usuario_id, papel) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
          [id, usuarioId, papel],
        );
      }
      if (origen) {
        await cliente.query(`UPDATE documental_avisos SET sin_atender_en = $2 WHERE id = $1 AND sin_atender_en IS NULL`, [origen, ahora.toISOString()]);
      }
      return true;
    });
    if (insertado) {
      await this.auditor.registrar({
        cuentaId: vencimiento.cuenta_id,
        actorId: null,
        accion: 'documental_aviso_emitido',
        recurso: 'documental_vencimiento',
        recursoId: vencimiento.id,
        despues: { tipo, diasRestantes: accion.diasRestantes, destinatarios: destinatarios.size },
        solicitudId: randomUUID(),
      });
    }
    return insertado;
  }

  /** Notas internas pendientes en Chatwoot, con intentos acotados. Solo la llama el trabajo programado. */
  async entregarChatwoot(entorno: NodeJS.ProcessEnv = process.env): Promise<{ enviadas: number; fallidas: number }> {
    const conversacion = conversacionDeAvisos(entorno);
    const cuenta = { enviadas: 0, fallidas: 0 };
    if (conversacion === null || !this.notas.configurada()) return cuenta;
    const pendientes = await this.db.query<{
      id: string; tipo: AvisoPrevio['tipo']; dias_restantes: number; titulo: string; categoria_nombre: string; ocultar_titulo: boolean; intentos: number;
      destinatarios: string | null;
    }>(
      `SELECT a.id, a.tipo, a.dias_restantes, v.titulo, c.nombre AS categoria_nombre, (c.negocio OR c.sensible) AS ocultar_titulo,
              a.chatwoot_intentos AS intentos,
              (SELECT string_agg(u.nombre_completo, ', ' ORDER BY u.nombre_completo)
                 FROM documental_avisos_destinatarios d JOIN usuarios u ON u.id = d.usuario_id WHERE d.aviso_id = a.id) AS destinatarios
         FROM documental_avisos a
         JOIN documental_vencimientos v ON v.id = a.vencimiento_id
         JOIN documental_categorias c ON c.codigo = v.categoria
        WHERE a.chatwoot_estado IN ('pendiente', 'fallida') AND a.chatwoot_intentos < $1
        ORDER BY a.emitido_en, a.id LIMIT $2`,
      [INTENTOS_CHATWOOT, NOTAS_POR_VUELTA],
    );
    for (const aviso of pendientes.rows) {
      const texto = `${textoAviso({
        tipo: aviso.tipo,
        diasRestantes: Number(aviso.dias_restantes),
        titulo: aviso.titulo,
        categoriaNombre: aviso.categoria_nombre,
        ocultarTitulo: aviso.ocultar_titulo,
      })}${aviso.destinatarios ? ` Para: ${aviso.destinatarios}.` : ''}`;
      try {
        await this.notas.notaPrivada(conversacion, texto);
        await this.db.query(
          `UPDATE documental_avisos SET chatwoot_estado = 'enviada', chatwoot_intentos = chatwoot_intentos + 1, chatwoot_error = NULL WHERE id = $1`,
          [aviso.id],
        );
        cuenta.enviadas += 1;
      } catch (error) {
        await this.db.query(
          `UPDATE documental_avisos SET chatwoot_estado = 'fallida', chatwoot_intentos = chatwoot_intentos + 1, chatwoot_error = $2 WHERE id = $1`,
          [aviso.id, (error as Error).message.slice(0, 200)],
        );
        cuenta.fallidas += 1;
        if (Number(aviso.intentos) + 1 >= INTENTOS_CHATWOOT) {
          this.log.warn(`Aviso documental ${aviso.id}: la nota en Chatwoot falló ${INTENTOS_CHATWOOT} veces; queda solo en el panel.`);
        }
      }
    }
    return cuenta;
  }
}

function vacio(estado: ResultadoAlarmasDocumentales['estado']): ResultadoAlarmasDocumentales {
  return { estado, vencimientos: 0, avisos: 0, escalamientos: 0, incidentes: 0, chatwoot: { enviadas: 0, fallidas: 0 } };
}
