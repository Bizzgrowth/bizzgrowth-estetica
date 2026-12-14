import { Inject, Injectable } from '@nestjs/common';
import { SIN_ASIGNAR, type AsesoraPanel, type FiltrosPanelLeads, type PanelLeadsVista } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { ambitoEfectivo } from '../../nucleo/guardia';
import { sqlPropio } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import { CasosScoring } from './casos-scoring';
import { sqlLeadActivo } from '../crm/lead-activo';
import type { NivelLead } from './motor-scoring';
import { armarPanel, type LeadParaPanel } from './panel-leads';

/**
 * Tope de leads activos que lee el panel. Los primeros son los que todavía
 * esperan primera respuesta, del más antiguo al más nuevo: si se pasa del
 * tope, lo que queda fuera es lo ya respondido más reciente, nunca lo vencido.
 * ESTIMACIÓN, sin medir el volumen de producción (el pipeline lee 300 y los
 * avisos del SLA 500 por pasada); la vista avisa (`truncado`) si no alcanza.
 */
export const TOPE_PANEL_LEADS = 2000;

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Consultable = Pick<BaseDatos, 'query'>;

interface FilaLeadPanel {
  id: string;
  nombre_cifrado: string;
  canal: string;
  estado: string;
  telefono_hash: string | null;
  creado_en: Date;
  primera_respuesta_en: Date | null;
  es_demo: boolean;
  asignado_a: string | null;
  asesora_nombre: string | null;
  score: number | null;
  nivel: NivelLead | null;
  ultima_gestion_en: Date | null;
}

/** `?asesora=<uuid|sin-asignar>&equipo=<uuid>`; vacío = sin filtro. Lo demás es 422. */
export function leerFiltrosPanel(asesoraCruda: unknown, equipoCrudo: unknown): FiltrosPanelLeads {
  const texto = (valor: unknown): string | null =>
    typeof valor === 'string' && valor.trim() !== '' ? valor.trim().toLowerCase() : null;
  const asesora = texto(asesoraCruda);
  const equipo = texto(equipoCrudo);
  const detalles: { campo: string; mensaje: string }[] = [];
  if (asesoraCruda !== undefined && typeof asesoraCruda !== 'string') detalles.push({ campo: 'asesora', mensaje: 'Una sola asesora.' });
  else if (asesora !== null && asesora !== SIN_ASIGNAR && !ES_UUID.test(asesora)) {
    detalles.push({ campo: 'asesora', mensaje: `El id de una asesora o «${SIN_ASIGNAR}».` });
  }
  if (equipoCrudo !== undefined && typeof equipoCrudo !== 'string') detalles.push({ campo: 'equipo', mensaje: 'Un solo equipo.' });
  else if (equipo !== null && !ES_UUID.test(equipo)) detalles.push({ campo: 'equipo', mensaje: 'El id de un equipo.' });
  if (detalles.length > 0) throw new ErrorValidacion('Revisa los filtros del panel.', detalles);
  return { asesora, equipo };
}

/** tope de filas que pide el Dashboard (`?limite=`, 1 a 100); sin él, todas (hasta {@link TOPE_PANEL_LEADS}). */
export function leerLimitePanel(crudo: unknown): number | null {
  if (crudo === undefined || crudo === '') return null;
  const n = Number(crudo);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new ErrorValidacion('Revisa los filtros del panel.', [{ campo: 'limite', mensaje: 'Entero entre 1 y 100.' }]);
  return n;
}

/**
 * E-P3L ·: panel de leads por temperatura, antigüedad y
 * estado de SLA para la coordinación. **Solo lectura**: no escribe en la
 * base, no audita, no envía nada y no cambia ningún lead.
 *
 * Construye encima de lo que ya existe: la temperatura es `lead_scores.nivel`
 * el SLA y sus minutos son los de `CasosScoring.umbralesDe`
 * con la regla `slaDeLead`, «activos» es la definición única de
 * `sqlLeadActivo` (ni convertidos ni perdidos, decisión 3;
 * la misma del pipeline y de los avisos del SLA), y la última actividad de
 * WhatsApp sale del índice que ya usa el recálculo
 * (`CasosScoring.indicePorHashDeLaCuenta`).
 *
 * Alcance según el rol:
 * - con `panel:ejecutivo` (la jefatura: ADMIN, SUPERVISOR y AUDITORÍA de
 *   negocio y la plataforma admin/owner) se ve todo y se filtra por
 *   cualquier asesora o equipo activo;
 * - sin él se ven los leads propios (`leads.asignado_a`) y los que nadie
 *   tiene asignados, y solo se filtra por sí misma, por «sin asignar» o por
 *   un equipo activo del que se es miembro. Otra asesora u otro equipo: 403.
 */
@Injectable()
export class CasosPanelLeads {
  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'descifrar'>,
    @Inject(CasosScoring) private readonly scoring: Pick<CasosScoring, 'umbralesDe' | 'indicePorHashDeLaCuenta'>,
  ) {}

  async panel(contexto: Contexto, asesoraCruda?: unknown, equipoCrudo?: unknown, ahora: number = Date.now(), limiteCrudo?: unknown): Promise<PanelLeadsVista> {
    const cuentaId = exigirCuenta(contexto);
    const filtros = leerFiltrosPanel(asesoraCruda, equipoCrudo);
    const limite = leerLimitePanel(limiteCrudo);
    const yo = contexto.actor.id;
    // Jefatura: ve Leads con ámbito «todos» (ADMIN, SUPERVISOR); la asesora, con «propios», ve lo suyo (080).
    const jefatura = (await ambitoEfectivo(this.db, contexto, 'lead:leer')) === 'todos';

    // Equipos que puede usar como filtro: todos los activos para la jefatura;
    // para el resto, los activos de los que es miembro.
    const equipos = await this.db.query<{ id: string; nombre: string }>(
      `SELECT e.id, e.nombre FROM equipos e
       WHERE e.cuenta_id = $1 AND e.activo
         AND ($2::boolean OR EXISTS (SELECT 1 FROM equipo_miembros m WHERE m.equipo_id = e.id AND m.usuario_id = $3))
       ORDER BY lower(e.nombre), e.id`,
      [cuentaId, jefatura, yo],
    );

    if (!jefatura && filtros.asesora !== null && filtros.asesora !== SIN_ASIGNAR && filtros.asesora !== yo.toLowerCase()) {
      throw new ErrorProhibido('Solo la coordinación ve la carga de otra asesora.');
    }
    if (filtros.equipo !== null && !equipos.rows.some(equipo => equipo.id.toLowerCase() === filtros.equipo)) {
      if (!jefatura) throw new ErrorProhibido('Solo ves los equipos de los que haces parte.');
      throw new ErrorNoEncontrado('No encontramos ese equipo, o está desactivado.');
    }

    const [umbrales, filas, indice] = await Promise.all([
      this.scoring.umbralesDe(cuentaId),
      this.db.query<FilaLeadPanel>(
        `SELECT l.id, l.nombre_cifrado, l.canal, l.estado, l.telefono_hash, l.creado_en, l.primera_respuesta_en,
                l.es_demo, l.asignado_a, u.nombre_completo AS asesora_nombre, s.score, s.nivel,
                (SELECT max(i.creado_en) FROM interacciones i WHERE i.lead_id = l.id AND i.cuenta_id = l.cuenta_id) AS ultima_gestion_en
         FROM leads l
         LEFT JOIN lead_scores s ON s.lead_id = l.id
         LEFT JOIN usuarios u ON u.id = l.asignado_a
         WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l')}
           AND ($2::text IS NULL
                OR ($2::text = '${SIN_ASIGNAR}' AND l.asignado_a IS NULL)
                OR l.asignado_a::text = $2::text)
           AND ($3::uuid IS NULL OR l.asignado_a IN (
                 SELECT m.usuario_id FROM equipo_miembros m JOIN equipos e ON e.id = m.equipo_id AND e.activo
                 WHERE m.equipo_id = $3::uuid AND e.cuenta_id = $1))
           AND ($4::boolean OR ${sqlPropio('lead', 'l', '$1', '$5::uuid')})
         ORDER BY (l.primera_respuesta_en IS NULL) DESC, l.creado_en ASC, l.id
         LIMIT ${TOPE_PANEL_LEADS + 1}`,
        [cuentaId, filtros.asesora, filtros.equipo, jefatura, yo],
      ),
      this.scoring.indicePorHashDeLaCuenta(cuentaId),
    ]);

    const truncado = filas.rows.length > TOPE_PANEL_LEADS;
    const leads: LeadParaPanel[] = filas.rows.slice(0, TOPE_PANEL_LEADS).map(fila => {
      const conversaciones = fila.telefono_hash ? indice.get(fila.telefono_hash) ?? [] : [];
      return {
        id: fila.id,
        // el nombre se descifra solo para las filas que salen (abajo); ordenar y contar no lo usan.
        nombre: '',
        canal: fila.canal,
        estado: fila.estado,
        nivel: fila.nivel,
        score: fila.score,
        creadoEn: new Date(fila.creado_en),
        primeraRespuestaEn: fila.primera_respuesta_en ? new Date(fila.primera_respuesta_en) : null,
        ultimaGestionEn: fila.ultima_gestion_en ? new Date(fila.ultima_gestion_en) : null,
        ultimaActividadWhatsappMs: conversaciones.length > 0 ? Math.max(...conversaciones.map(c => c.ultimaActividad)) : null,
        asesora: fila.asignado_a ? { id: fila.asignado_a, nombre: fila.asesora_nombre ?? 'Usuario retirado' } : null,
        esDemo: fila.es_demo === true,
      };
    });

    const calculado = armarPanel(leads, umbrales.slaMinutos, ahora);
    const cifrados = new Map(filas.rows.map(fila => [fila.id, fila.nombre_cifrado]));
    // con `limite` solo van las primeras filas (el Dashboard enseña 5); los conteos son los de todas.
    const items = (limite === null ? calculado.items : calculado.items.slice(0, limite)).map(fila => ({
      ...fila,
      nombre: this.cifrador.descifrar(cifrados.get(fila.leadId) ?? ''),
    }));
    return {
      generadoEn: new Date(ahora).toISOString(),
      slaMinutos: umbrales.slaMinutos,
      alcance: jefatura ? 'todo' : 'propio',
      filtros,
      ...calculado,
      items,
      total: calculado.items.length,
      truncado,
      opciones: {
        asesoras: jefatura ? await this.asesorasDeLaCuenta(cuentaId) : [{ id: yo, nombre: contexto.actor.nombreCompleto }],
        equipos: equipos.rows.map(equipo => ({ id: equipo.id, nombre: equipo.nombre })),
      },
    };
  }

  /**
   * Personas por las que la jefatura puede filtrar: quien tiene leads activos
   * asignados, quien está en un equipo activo y quien tiene el rol ASESOR.
   */
  private async asesorasDeLaCuenta(cuentaId: string): Promise<AsesoraPanel[]> {
    const consulta = await this.db.query<{ id: string; nombre_completo: string }>(
      `SELECT u.id, u.nombre_completo FROM usuarios u
       WHERE u.cuenta_id = $1 AND u.estado = 'activo'
         AND (EXISTS (SELECT 1 FROM leads l WHERE l.cuenta_id = $1 AND l.asignado_a = u.id AND ${sqlLeadActivo('l')})
              OR EXISTS (SELECT 1 FROM equipo_miembros m JOIN equipos e ON e.id = m.equipo_id AND e.activo WHERE m.usuario_id = u.id)
              OR EXISTS (SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = u.id AND r.codigo = 'ASESOR'))
       ORDER BY lower(u.nombre_completo), u.id`,
      [cuentaId],
    );
    return consulta.rows.map(fila => ({ id: fila.id, nombre: fila.nombre_completo }));
  }
}
