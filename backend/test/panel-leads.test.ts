import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import { PERMISOS, SIN_ASIGNAR, type PanelLeadsVista } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { CasosPanelLeads, leerFiltrosPanel } from '../src/modulos/scoring/casos-panel-leads';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import {
  CONTROLADORES_PANEL_LEADS,
  ControladorPanelLeads,
  PROVEEDORES_PANEL_LEADS,
} from '../src/modulos/scoring/controlador-panel-leads';
import { estadoSla } from '../src/modulos/scoring/motor-scoring';
import { armarPanel, compararFilas, diasBogota, filaDe, grupoDe, ultimoContactoMs, type LeadParaPanel } from '../src/modulos/scoring/panel-leads';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Cifrador } from '../src/nucleo/cifrador';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * E-P3L ·: panel de leads por temperatura, antigüedad y
 * estado de SLA (solo lectura).
 *
 * Una prueba por escenario Gherkin («vista operativa» y «aging»), más los
 * bordes de la antigüedad (el cambio de día en la zona del negocio) y del SLA (justo en el
 * umbral, con `estadoSla` de, sin copia), el alcance por rol, los
 * permisos (401, 403, 404 y 422 por HTTP con la guardia real) y que la vista
 * no cambia ni una fila. PostgreSQL de verdad (PGlite con el migrador real).
 * Nombres y teléfonos sintéticos.
 */

const MIN = 60_000;
/** 10:00 del negocio. */
const AHORA = Date.parse('2026-10-27T15:00:00.000Z');

let pg: PGlite;
/** La primera cuenta: la que tiene Chatwoot conectado (`CasosScoring.cuentaDeChatwoot`). */
let cuentaChatwoot: string;
/** Conversaciones de WhatsApp que «ve» el sincronizador falso. */
let conversaciones: ConversacionDerivada[] = [];

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaChatwoot = await crearCuenta(pg);
});

after(async () => {
  await pg.close();
});

const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

function scoring(): CasosScoring {
  const db = baseConTransaccion(pg);
  const sinc = { todas: () => conversaciones, alCambiar: () => undefined };
  return new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sinc as never, routingFalso as never);
}

function casos(): CasosPanelLeads {
  return new CasosPanelLeads(comoBaseDatos(pg) as never, cifradorTransparente as never, scoring());
}

//*************************************************//
//****  Funciones puras                         ****//
//*************************************************//

function leadPuro(parcial: Partial<LeadParaPanel> & { id: string; minutos: number }): LeadParaPanel {
  return {
    nombre: `Lead ${parcial.id}`,
    canal: 'whatsapp',
    estado: 'nuevo',
    nivel: 'tibio',
    score: 50,
    creadoEn: new Date(AHORA - parcial.minutos * MIN),
    primeraRespuestaEn: null,
    ultimaGestionEn: null,
    ultimaActividadWhatsappMs: null,
    asesora: null,
    esDemo: false,
    ...parcial,
  };
}

describe('E-P3L · funciones puras', () => {
  it('SLA justo en el umbral, con estadoSla de : 49,9 % a tiempo, 50 % por vencer, 99,9 % por vencer, 100 % vencido, 150 % crítico', () => {
    const casosUmbral: [number, string, string][] = [
      [0.499 * 30, 'a_tiempo', 'a_tiempo'],
      [15, 'por_vencer', 'por_vencer'],
      [0.999 * 30, 'por_vencer', 'por_vencer'],
      [30, 'vencido', 'vencido'],
      [0.1499 * 300, 'vencido', 'vencido'],
      [45, 'critico', 'vencido'],
    ];
    for (const [minutos, sla, grupo] of casosUmbral) {
      const fila = filaDe(leadPuro({ id: `m${minutos}`, minutos }), 30, AHORA);
      assert.equal(fila.sla, sla, `${minutos} min de 30`);
      assert.equal(fila.grupo, grupo, `${minutos} min de 30`);
      // El panel no tiene umbrales propios: dice lo mismo que el motor.
      assert.equal(fila.sla, estadoSla(minutos, 30));
    }
    const justo = filaDe(leadPuro({ id: 'justo', minutos: 30 }), 30, AHORA);
    assert.equal(justo.porcentajeSla, 100);
    assert.equal(justo.slaVenceEn, new Date(AHORA).toISOString(), 'vence exactamente ahora');
    assert.equal(grupoDe('critico'), 'vencido');
    assert.equal(grupoDe('vencido'), 'vencido');
  });

  it('con primera respuesta el reloj se detiene: a tiempo, sin porcentaje ni hora de vencimiento', () => {
    const fila = filaDe(leadPuro({ id: 'r', minutos: 600, primeraRespuestaEn: new Date(AHORA - 500 * MIN) }), 30, AHORA);
    assert.equal(fila.sla, 'a_tiempo');
    assert.equal(fila.grupo, 'a_tiempo');
    assert.equal(fila.porcentajeSla, null);
    assert.equal(fila.slaVenceEn, null);
  });

  it('antigüedad en días del negocio: 23:59 → 00:01 ya es un día; 00:00 → 23:59 sigue siendo hoy; la medianoche UTC no cuenta', () => {
    // 23:59 → 00:01 (zona del negocio, UTC−5).
    assert.equal(diasBogota(Date.parse('2026-10-26T04:59:00Z'), Date.parse('2026-10-26T05:01:00Z')), 1);
    // 00:00 → 23:59: casi 24 h, el mismo día.
    assert.equal(diasBogota(Date.parse('2026-10-26T05:00:00Z'), Date.parse('2026-10-27T04:59:00Z')), 0);
    // 18:30 → 20:00 en la zona del negocio, aunque en UTC ya cambió la fecha.
    assert.equal(diasBogota(Date.parse('2026-10-26T23:30:00Z'), Date.parse('2026-10-27T01:00:00Z')), 0);
    // Un reloj adelantado no da días negativos.
    assert.equal(diasBogota(AHORA + 3 * 86_400_000, AHORA), 0);

    const ahora = Date.parse('2026-10-26T05:01:00Z');
    const fila = filaDe(
      leadPuro({ id: 'b', minutos: 0, creadoEn: new Date('2026-10-26T04:59:00Z'), ultimaGestionEn: new Date('2026-10-26T05:00:30Z') }),
      30,
      ahora,
    );
    assert.equal(fila.diasDesdeCreacion, 1);
    assert.equal(fila.minutosDesdeCreacion, 2);
    assert.equal(fila.diasDesdeUltimoContacto, 0);
  });

  it('último contacto: lo más reciente de primera respuesta, última gestión y WhatsApp; sin nada es null', () => {
    const base = { primeraRespuestaEn: new Date(AHORA - 300 * MIN), ultimaGestionEn: new Date(AHORA - 200 * MIN), ultimaActividadWhatsappMs: AHORA - 100 * MIN };
    assert.equal(ultimoContactoMs(base), AHORA - 100 * MIN);
    assert.equal(ultimoContactoMs({ ...base, ultimaActividadWhatsappMs: null }), AHORA - 200 * MIN);
    assert.equal(ultimoContactoMs({ ...base, ultimaGestionEn: new Date(AHORA - 10 * MIN) }), AHORA - 10 * MIN);
    assert.equal(ultimoContactoMs({ primeraRespuestaEn: null, ultimaGestionEn: null, ultimaActividadWhatsappMs: null }), null);
    const fila = filaDe(leadPuro({ id: 'sin', minutos: 5000 }), 30, AHORA);
    assert.equal(fila.ultimoContactoEn, null);
    assert.equal(fila.diasDesdeUltimoContacto, null);
  });

  it('orden: lo vencido primero; dentro, caliente antes; luego el que más SLA consumió; luego el más antiguo', () => {
    const filas = [
      leadPuro({ id: 'a', minutos: 2, nivel: 'caliente' }),
      leadPuro({ id: 'b', minutos: 50, nivel: 'frio' }),
      leadPuro({ id: 'c', minutos: 35, nivel: 'caliente' }),
      leadPuro({ id: 'd', minutos: 20, nivel: 'tibio' }),
      leadPuro({ id: 'e', minutos: 40, nivel: 'caliente' }),
    ].map(lead => filaDe(lead, 30, AHORA));
    assert.deepEqual([...filas].sort(compararFilas).map(f => f.leadId), ['e', 'c', 'b', 'd', 'a']);
  });

  it('sin puntuar entra como frío (nunca se esconde) y los conteos cuadran con las filas', () => {
    const panel = armarPanel(
      [leadPuro({ id: 'x', minutos: 40, nivel: null, score: null }), leadPuro({ id: 'y', minutos: 1, nivel: 'caliente' })],
      30,
      AHORA,
    );
    assert.equal(panel.items.find(f => f.leadId === 'x')?.nivel, 'frio');
    assert.equal(panel.items.find(f => f.leadId === 'x')?.score, 0);
    assert.equal(panel.matriz.frio.vencido, 1);
    assert.equal(panel.matriz.caliente.a_tiempo, 1);
    const sumaMatriz = Object.values(panel.matriz).reduce((s, fila) => s + fila.vencido + fila.por_vencer + fila.a_tiempo, 0);
    assert.equal(sumaMatriz, panel.items.length);
  });

  it('filtros: vacío es sin filtro; «sin-asignar» y uuids valen; lo demás es 422', () => {
    assert.deepEqual(leerFiltrosPanel(undefined, ''), { asesora: null, equipo: null });
    const id = randomUUID();
    assert.deepEqual(leerFiltrosPanel(SIN_ASIGNAR, id.toUpperCase()), { asesora: SIN_ASIGNAR, equipo: id });
    assert.throws(() => leerFiltrosPanel('todas', undefined), ErrorValidacion);
    assert.throws(() => leerFiltrosPanel(undefined, 'equipo-1'), ErrorValidacion);
    assert.throws(() => leerFiltrosPanel([id, id], undefined), ErrorValidacion);
  });
});

//*************************************************//
//****  Escenarios con PostgreSQL (PGlite)      ****//
//*************************************************//

interface Escenario {
  cuentaId: string;
  admin: string;
  coordinadora: string;
  asesoraA: string;
  asesoraB: string;
  auditora: string;
  recepcion: string;
  equipoA: string;
  equipoInactivo: string;
}

async function escenario(cuentaId?: string): Promise<Escenario> {
  const id = cuentaId ?? (await crearCuenta(pg));
  const e = {
    cuentaId: id,
    admin: await crearUsuario(pg, id, '[EJEMPLO] Administradora', ['ADMIN']),
    coordinadora: await crearUsuario(pg, id, '[EJEMPLO] Coordinadora', ['SUPERVISOR']),
    asesoraA: await crearUsuario(pg, id, '[EJEMPLO] Asesora Ana', ['ASESOR']),
    asesoraB: await crearUsuario(pg, id, '[EJEMPLO] Asesora Bea', ['ASESOR']),
    auditora: await crearUsuario(pg, id, '[EJEMPLO] Auditoría', ['AUDITORIA']),
    recepcion: await crearUsuario(pg, id, '[EJEMPLO] Recepción', ['RECEPCION']),
    equipoA: randomUUID(),
    equipoInactivo: randomUUID(),
  };
  await pg.query(`INSERT INTO equipos (id, cuenta_id, nombre, area) VALUES ($1, $2, 'Contact center [EJEMPLO]', 'contact_center')`, [e.equipoA, id]);
  await pg.query(`INSERT INTO equipos (id, cuenta_id, nombre, area, activo) VALUES ($1, $2, 'Equipo viejo [EJEMPLO]', 'contact_center', false)`, [e.equipoInactivo, id]);
  await pg.query(`INSERT INTO equipo_miembros (equipo_id, usuario_id, cuenta_id) VALUES ($1, $2, $3)`, [e.equipoA, e.asesoraA, id]);
  await pg.query(`INSERT INTO equipo_miembros (equipo_id, usuario_id, cuenta_id) VALUES ($1, $2, $3)`, [e.equipoInactivo, e.asesoraB, id]);
  return e;
}

interface DatosLead {
  nombre?: string;
  minutos: number;
  nivel?: 'frio' | 'tibio' | 'caliente' | null;
  score?: number;
  asignadoA?: string | null;
  primeraRespuestaMinutos?: number | null;
  estado?: string;
  telefonoHash?: string;
  /** Instante de referencia; por defecto `AHORA`. */
  ahora?: number;
}

async function lead(cuentaId: string, datos: DatosLead): Promise<string> {
  const id = randomUUID();
  const ahora = datos.ahora ?? AHORA;
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, creado_en, primera_respuesta_en, asignado_a)
     VALUES ($1, $2, $3, '+573000000000', $4, 'whatsapp', $5, $6::timestamptz, $7::timestamptz, $8)`,
    [
      id,
      cuentaId,
      datos.nombre ?? `Lead sintético ${id.slice(0, 4)}`,
      datos.telefonoHash ?? `hash-${id}`,
      datos.estado ?? 'nuevo',
      new Date(ahora - datos.minutos * MIN).toISOString(),
      datos.primeraRespuestaMinutos == null ? null : new Date(ahora - datos.primeraRespuestaMinutos * MIN).toISOString(),
      datos.asignadoA ?? null,
    ],
  );
  if (datos.nivel) {
    await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel) VALUES ($1, $2, $3, $4)`, [id, cuentaId, datos.score ?? 50, datos.nivel]);
  }
  return id;
}

async function gestion(cuentaId: string, leadId: string, minutos: number, usuario: string): Promise<void> {
  await pg.query(
    `INSERT INTO interacciones (id, cuenta_id, lead_id, tipo, resultado, creada_por, creado_en)
     VALUES ($1, $2, $3, 'llamada_saliente', 'no_contesto', $4, $5::timestamptz)`,
    [randomUUID(), cuentaId, leadId, usuario, new Date(AHORA - minutos * MIN).toISOString()],
  );
}

function ids(panel: PanelLeadsVista): string[] {
  return panel.items.map(fila => fila.leadId);
}

/** Huella de las tablas que el panel lee o podría tocar: si algo cambia, cambia la huella. */
async function huella(cuentaId: string): Promise<string> {
  const tablas = ['leads', 'lead_scores', 'interacciones', 'avisos_sla', 'notificaciones_escalamiento', 'reclasificaciones_lead', 'auditoria', 'umbrales_scoring', 'equipos', 'equipo_miembros'];
  const partes: string[] = [];
  for (const tabla of tablas) {
    const r = await pg.query<{ h: string | null; n: number }>(
      `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h, count(*)::int AS n FROM ${tabla} t WHERE t.cuenta_id = $1`,
      [cuentaId],
    );
    partes.push(`${tabla}:${r.rows[0]?.n}:${r.rows[0]?.h}`);
  }
  return partes.join('\n');
}

describe('E-P3L · escenarios Gherkin (PGlite)', () => {
  let e: Escenario;
  const l: Record<string, string> = {};

  before(async () => {
    e = await escenario();
    // SLA de la cuenta: 60 minutos (`umbrales_scoring`), no los 30 por defecto.
    await pg.query(`INSERT INTO umbrales_scoring (cuenta_id, sla_primera_respuesta_min) VALUES ($1, 60)`, [e.cuentaId]);
    l.calienteVencidoA = await lead(e.cuentaId, { nombre: 'Caliente vencida', minutos: 70, nivel: 'caliente', score: 90, asignadoA: e.asesoraA });
    l.calienteCriticoB = await lead(e.cuentaId, { nombre: 'Caliente crítica', minutos: 95, nivel: 'caliente', score: 80, asignadoA: e.asesoraB });
    l.tibioPorVencer = await lead(e.cuentaId, { nombre: 'Tibia por vencer', minutos: 35, nivel: 'tibio', score: 55 });
    l.frioATiempo = await lead(e.cuentaId, { nombre: 'Fría a tiempo', minutos: 10, nivel: 'frio', score: 10, asignadoA: e.asesoraA });
    l.respondidoViejo = await lead(e.cuentaId, { nombre: 'Respondida hace días', minutos: 3 * 1440, nivel: 'tibio', score: 60, asignadoA: e.asesoraB, primeraRespuestaMinutos: 3 * 1440 - 20 });
    l.sinPuntuar = await lead(e.cuentaId, { nombre: 'Sin puntuar', minutos: 61, nivel: null });
    l.convertido = await lead(e.cuentaId, { nombre: 'Convertida', minutos: 500, nivel: 'caliente', estado: 'convertido', asignadoA: e.asesoraA });
    await gestion(e.cuentaId, l.respondidoViejo, 120, e.asesoraB);
  });

  it('Escenario «vista operativa»: volumen y antigüedad por temperatura, vencidos y por vencer, carga por asesora y conteos por celda', async () => {
    const panel = await casos().panel(contextoDe(e.cuentaId, e.coordinadora, 'user', '[EJEMPLO] Coordinadora'), undefined, undefined, AHORA);
    assert.equal(panel.alcance, 'todo');
    assert.equal(panel.slaMinutos, 60, 'los minutos del SLA son los de la cuenta');
    assert.equal(panel.total, 6, 'activos: todo menos el convertido');
    assert.ok(!ids(panel).includes(l.convertido));

    // Conteos por celda (temperatura × sección del SLA).
    assert.deepEqual(panel.matriz, {
      caliente: { vencido: 2, por_vencer: 0, a_tiempo: 0 },
      tibio: { vencido: 0, por_vencer: 1, a_tiempo: 1 },
      frio: { vencido: 1, por_vencer: 0, a_tiempo: 1 },
    });

    // Volumen y antigüedad por temperatura (días de calendario del negocio).
    const tibio = panel.porTemperatura.find(t => t.nivel === 'tibio')!;
    assert.deepEqual(tibio, { nivel: 'tibio', total: 2, diasPromedio: 1.5, diasMaximo: 3, sinContacto: 1 });
    assert.deepEqual(panel.porTemperatura.map(t => t.nivel), ['caliente', 'tibio', 'frio']);
    assert.equal(panel.porTemperatura.find(t => t.nivel === 'caliente')!.total, 2);

    // Carga por asesora: quien más vencidos tiene va primero; «sin asignar» es una fila más.
    const carga = panel.carga.map(c => [c.asesora?.nombre ?? 'sin asignar', c.total, c.vencidos, c.porVencer, c.calientes]);
    assert.deepEqual(carga, [
      ['sin asignar', 2, 1, 1, 0],
      ['[EJEMPLO] Asesora Ana', 2, 1, 0, 1],
      ['[EJEMPLO] Asesora Bea', 2, 1, 0, 1],
    ]);

    // La lista empieza por lo vencido y sigue con lo que está por vencer.
    const grupos = panel.items.map(f => f.grupo);
    assert.deepEqual(grupos, ['vencido', 'vencido', 'vencido', 'por_vencer', 'a_tiempo', 'a_tiempo']);

    // Antigüedad desde el último contacto: la respondida tuvo una llamada hace 2 h.
    const respondida = panel.items.find(f => f.leadId === l.respondidoViejo)!;
    assert.equal(respondida.diasDesdeCreacion, 3);
    assert.equal(respondida.ultimoContactoEn, new Date(AHORA - 120 * MIN).toISOString());
    assert.equal(respondida.diasDesdeUltimoContacto, 0);
    assert.equal(respondida.sla, 'a_tiempo');

    // Filtros que ofrece a la coordinación: las asesoras y solo los equipos activos.
    assert.deepEqual(panel.opciones.equipos.map(eq => eq.id), [e.equipoA]);
    const asesoras = panel.opciones.asesoras.map(a => a.id);
    assert.ok(asesoras.includes(e.asesoraA) && asesoras.includes(e.asesoraB));
    assert.ok(!asesoras.includes(e.recepcion));
  });

  it('Escenario «aging»: un caliente sin gestión más allá de su SLA aparece primero, en «SLA vencido», con su asesora', async () => {
    const panel = await casos().panel(contextoDe(e.cuentaId, e.coordinadora), undefined, undefined, AHORA);
    const [primero, segundo] = panel.items;
    // Los dos calientes vencidos encabezan; el que más SLA consumió (158 %, crítico) primero.
    assert.equal(primero!.leadId, l.calienteCriticoB);
    assert.equal(primero!.sla, 'critico');
    assert.equal(primero!.grupo, 'vencido');
    assert.deepEqual(primero!.asesora, { id: e.asesoraB, nombre: '[EJEMPLO] Asesora Bea' });
    assert.equal(segundo!.leadId, l.calienteVencidoA);
    assert.equal(segundo!.nivel, 'caliente');
    assert.equal(segundo!.sla, 'vencido');
    assert.equal(segundo!.grupo, 'vencido');
    assert.equal(segundo!.porcentajeSla, 116.7);
    assert.deepEqual(segundo!.asesora, { id: e.asesoraA, nombre: '[EJEMPLO] Asesora Ana' });
    assert.equal(segundo!.slaVenceEn, new Date(AHORA - 10 * MIN).toISOString());
    // Un lead sin puntuar entra como frío y, vencido, también aparece en la sección.
    const sinPuntuar = panel.items.find(f => f.leadId === l.sinPuntuar)!;
    assert.equal(sinPuntuar.nivel, 'frio');
    assert.equal(sinPuntuar.grupo, 'vencido');
    assert.equal(sinPuntuar.asesora, null);
  });

  // el Dashboard enseña los 5 más urgentes y pedía las 2.000 filas (942 kB con 20.000 leads sembrados).
  it('con `limite` solo van las primeras filas, en el mismo orden y con su nombre; los conteos son los de todas', async () => {
    let descifrados = 0;
    const contando = { descifrar: (t: string) => { descifrados += 1; return t; } };
    const ctx = contextoDe(e.cuentaId, e.coordinadora);
    const entero = await casos().panel(ctx, undefined, undefined, AHORA);
    const corto = await new CasosPanelLeads(comoBaseDatos(pg) as never, contando as never, scoring()).panel(ctx, undefined, undefined, AHORA, '2');
    assert.deepEqual(corto.items, entero.items.slice(0, 2));
    assert.equal(descifrados, 2, 'solo los nombres que salen');
    assert.deepEqual([corto.matriz, corto.porTemperatura, corto.carga, corto.total], [entero.matriz, entero.porTemperatura, entero.carga, entero.total]);
    await assert.rejects(casos().panel(ctx, undefined, undefined, AHORA, '0'), ErrorValidacion);
    await assert.rejects(casos().panel(ctx, undefined, undefined, AHORA, '101'), ErrorValidacion);
  });

  it('el pipeline y el panel dicen lo mismo del SLA y la temperatura de cada lead: una sola regla', async () => {
    // El pipeline usa el reloj real: leads relativos a ahora, lejos de los umbrales (30 min por defecto).
    const otra = await escenario();
    const ahora = Date.now();
    for (const [minutos, nivel, respondido] of [[60, 'caliente', false], [20, 'tibio', false], [5, 'frio', false], [300, 'tibio', true], [35, null, false]] as const) {
      await lead(otra.cuentaId, { minutos, nivel, ahora, primeraRespuestaMinutos: respondido ? minutos - 1 : null });
    }
    const ctx = contextoDe(otra.cuentaId, otra.coordinadora);
    const kanban = await scoring().kanban(ctx);
    const panel = await casos().panel(ctx);
    const tarjetas = [...kanban.caliente, ...kanban.tibio, ...kanban.frio];
    assert.equal(tarjetas.length, 5);
    assert.equal(panel.items.length, 5);
    for (const fila of panel.items) {
      const tarjeta = tarjetas.find(t => t.leadId === fila.leadId)!;
      assert.equal(fila.sla, tarjeta.sla, fila.nombre);
      assert.equal(fila.nivel, tarjeta.nivel, fila.nombre);
    }
    assert.deepEqual(panel.items.map(f => f.sla).sort(), ['a_tiempo', 'a_tiempo', 'critico', 'por_vencer', 'vencido']);
    assert.equal(kanban.slaMinutos, panel.slaMinutos);
  });

  it('alcance según el ámbito de Leads: la coordinación («todos») ve todo; la asesora («propios») lo suyo y lo sin asignar', async () => {
    const coordinacion = await casos().panel(contextoDe(e.cuentaId, e.coordinadora), undefined, undefined, AHORA);
    assert.equal(coordinacion.alcance, 'todo');
    assert.equal(coordinacion.total, 6);
    // AUDITORÍA lee todos los leads, sin poder cambiarlos.
    assert.equal((await casos().panel(contextoDe(e.cuentaId, e.auditora), undefined, undefined, AHORA)).alcance, 'todo');

    const ana = await casos().panel(contextoDe(e.cuentaId, e.asesoraA, 'user', '[EJEMPLO] Asesora Ana'), undefined, undefined, AHORA);
    assert.equal(ana.alcance, 'propio');
    assert.deepEqual(new Set(ids(ana)), new Set([l.calienteVencidoA, l.frioATiempo, l.tibioPorVencer, l.sinPuntuar]));
    assert.ok(!ids(ana).includes(l.calienteCriticoB), 'no ve los de otra asesora');
    assert.deepEqual(ana.opciones.asesoras, [{ id: e.asesoraA, nombre: '[EJEMPLO] Asesora Ana' }]);
    assert.deepEqual(ana.opciones.equipos.map(eq => eq.id), [e.equipoA], 'solo su equipo activo');

    // Recepción (sin Leads con ámbito «todos») tampoco ve la carga de nadie: solo lo sin asignar.
    const recepcion = await casos().panel(contextoDe(e.cuentaId, e.recepcion), undefined, undefined, AHORA);
    assert.deepEqual(new Set(ids(recepcion)), new Set([l.tibioPorVencer, l.sinPuntuar]));
  });

  it('filtros: por asesora, por «sin asignar» y por equipo activo; la asesora solo por sí misma o su equipo (403 si no)', async () => {
    const coord = contextoDe(e.cuentaId, e.coordinadora);
    assert.deepEqual(new Set(ids(await casos().panel(coord, e.asesoraB, undefined, AHORA))), new Set([l.calienteCriticoB, l.respondidoViejo]));
    assert.deepEqual(new Set(ids(await casos().panel(coord, SIN_ASIGNAR, undefined, AHORA))), new Set([l.tibioPorVencer, l.sinPuntuar]));
    assert.deepEqual(new Set(ids(await casos().panel(coord, undefined, e.equipoA, AHORA))), new Set([l.calienteVencidoA, l.frioATiempo]));
    await assert.rejects(casos().panel(coord, undefined, e.equipoInactivo, AHORA), ErrorNoEncontrado);
    await assert.rejects(casos().panel(coord, undefined, randomUUID(), AHORA), ErrorNoEncontrado);

    const ana = contextoDe(e.cuentaId, e.asesoraA);
    assert.deepEqual(new Set(ids(await casos().panel(ana, e.asesoraA.toUpperCase(), undefined, AHORA))), new Set([l.calienteVencidoA, l.frioATiempo]));
    assert.deepEqual(new Set(ids(await casos().panel(ana, undefined, e.equipoA, AHORA))), new Set([l.calienteVencidoA, l.frioATiempo]));
    await assert.rejects(casos().panel(ana, e.asesoraB, undefined, AHORA), ErrorProhibido);
    const bea = contextoDe(e.cuentaId, e.asesoraB);
    await assert.rejects(casos().panel(bea, undefined, e.equipoA, AHORA), ErrorProhibido, 'un equipo del que no es miembro');
    await assert.rejects(casos().panel(bea, undefined, e.equipoInactivo, AHORA), ErrorProhibido, 'su equipo, pero desactivado');
  });

  it('no cruza cuentas: la coordinación de otra cuenta no ve estos leads ni filtrando por sus asesoras', async () => {
    const otra = await escenario();
    const panel = await casos().panel(contextoDe(otra.cuentaId, otra.coordinadora), e.asesoraA, undefined, AHORA);
    assert.equal(panel.total, 0);
    await assert.rejects(casos().panel(contextoDe(otra.cuentaId, otra.coordinadora), undefined, e.equipoA, AHORA), ErrorNoEncontrado);
  });

  it('solo lectura: abrir el panel (con y sin filtros, y con un 403) no cambia ni una fila', async () => {
    const antes = await huella(e.cuentaId);
    await casos().panel(contextoDe(e.cuentaId, e.coordinadora), undefined, undefined, AHORA);
    await casos().panel(contextoDe(e.cuentaId, e.coordinadora), SIN_ASIGNAR, e.equipoA, AHORA);
    await casos().panel(contextoDe(e.cuentaId, e.asesoraA), undefined, undefined, AHORA);
    await assert.rejects(casos().panel(contextoDe(e.cuentaId, e.asesoraA), e.asesoraB, undefined, AHORA), ErrorProhibido);
    assert.equal(await huella(e.cuentaId), antes);
  });
});

describe('E-P3L · último contacto con WhatsApp (cuenta de Chatwoot)', () => {
  it('la última actividad de WhatsApp cuenta como contacto; sin conversación, la gestión o la primera respuesta', async () => {
    const e = await escenario(cuentaChatwoot);
    const conWhatsapp = await lead(cuentaChatwoot, { minutos: 3 * 1440, nivel: 'tibio', telefonoHash: 'hash-wa-1', primeraRespuestaMinutos: 3 * 1440 - 5 });
    const sinWhatsapp = await lead(cuentaChatwoot, { minutos: 2 * 1440, nivel: 'frio', telefonoHash: 'hash-wa-2', primeraRespuestaMinutos: 2 * 1440 - 5 });
    conversaciones = [
      { id: 1, identidadHash: 'hash-wa-1', ultimaActividad: AHORA - 30 * MIN } as ConversacionDerivada,
      { id: 2, identidadHash: 'hash-wa-1', ultimaActividad: AHORA - 2 * 1440 * MIN } as ConversacionDerivada,
      { id: 3, identidadHash: 'hash-de-otra', ultimaActividad: AHORA - MIN } as ConversacionDerivada,
    ];
    try {
      const panel = await casos().panel(contextoDe(cuentaChatwoot, e.coordinadora), undefined, undefined, AHORA);
      const a = panel.items.find(f => f.leadId === conWhatsapp)!;
      assert.equal(a.ultimoContactoEn, new Date(AHORA - 30 * MIN).toISOString());
      assert.equal(a.diasDesdeUltimoContacto, 0);
      assert.equal(a.diasDesdeCreacion, 3);
      const b = panel.items.find(f => f.leadId === sinWhatsapp)!;
      assert.equal(b.ultimoContactoEn, new Date(AHORA - (2 * 1440 - 5) * MIN).toISOString());
      assert.equal(b.diasDesdeUltimoContacto, 2);
    } finally {
      conversaciones = [];
    }
  });
});

//*************************************************//
//****  Registro, permisos y HTTP               ****//
//*************************************************//

describe('E-P3L · registro y permisos', () => {
  it('AppModule monta el controlador y el proveedor; la ruta pide lead:leer, el permiso del módulo Leads (080)', () => {
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[];
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    for (const c of CONTROLADORES_PANEL_LEADS) assert.ok(controladores.includes(c));
    for (const p of PROVEEDORES_PANEL_LEADS) assert.ok(proveedores.includes(p));
    assert.ok(proveedores.includes(CasosScoring), 'usa el CasosScoring que ya registra el módulo');
    const permisos = Object.fromEntries(
      Object.getOwnPropertyNames(ControladorPanelLeads.prototype)
        .filter(n => n !== 'constructor')
        .map(n => [n, Reflect.getMetadata(PERMISO, (ControladorPanelLeads.prototype as any)[n])]),
    );
    assert.deepEqual(permisos, { panel: 'lead:leer' });
    assert.ok(!(PERMISOS as readonly string[]).includes('scoring:leer'), 'la 080 lo retiró');
  });
});

describe('E-P3L · por HTTP con la guardia de permisos', () => {
  let app: INestApplication;
  let base: string;
  let e: Escenario;
  let vencido: string;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

  before(async () => {
    e = await escenario();
    const ahora = Date.now();
    vencido = await lead(e.cuentaId, { minutos: 45, nivel: 'caliente', asignadoA: e.asesoraA, ahora });
    await lead(e.cuentaId, { minutos: 5, nivel: 'tibio', asignadoA: e.asesoraB, ahora });
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: CONTROLADORES_PANEL_LEADS,
      providers: [
        CasosPanelLeads,
        { provide: BaseDatos, useValue: comoBaseDatos(pg) },
        { provide: Cifrador, useValue: cifradorTransparente },
        { provide: CasosScoring, useValue: scoring() },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  async function pedir(ruta: string, usuario: string | null, metodo = 'GET') {
    const cabeceras: Record<string, string> = {};
    if (usuario) cabeceras['Authorization'] = `Bearer ${usuario}`;
    const r = await fetch(`${base}/api/scoring/panel-leads${ruta}`, { method: metodo, headers: cabeceras });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
  }

  it('401 sin sesión; 403 si la asesora pide otra asesora o un equipo ajeno; 422 filtro malformado; 404 equipo que no existe', async () => {
    assert.equal((await pedir('', null)).estado, 401);
    assert.equal((await pedir(`?asesora=${e.asesoraB}`, e.asesoraA)).estado, 403);
    assert.equal((await pedir(`?equipo=${e.equipoInactivo}`, e.asesoraB)).estado, 403);
    assert.equal((await pedir(`?asesora=${e.asesoraA}`, e.recepcion)).estado, 403);
    assert.equal((await pedir('?asesora=todas', e.coordinadora)).estado, 422);
    assert.equal((await pedir(`?equipo=${randomUUID()}`, e.coordinadora)).estado, 404);
  });

  it('200: la coordinadora ve lo vencido primero con su asesora; la asesora, su equipo; nadie puede escribir por esta ruta', async () => {
    const antes = await huella(e.cuentaId);
    const coord = await pedir('', e.coordinadora);
    assert.equal(coord.estado, 200);
    assert.equal(coord.json.alcance, 'todo');
    assert.equal(coord.json.items[0].leadId, vencido);
    assert.equal(coord.json.items[0].grupo, 'vencido');
    assert.equal(coord.json.items[0].asesora.id, e.asesoraA);
    assert.equal(coord.json.matriz.caliente.vencido, 1);
    const ana = await pedir(`?equipo=${e.equipoA}`, e.asesoraA);
    assert.equal(ana.estado, 200);
    assert.deepEqual(ana.json.items.map((f: any) => f.leadId), [vencido]);
    for (const metodo of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      assert.equal((await pedir('', e.coordinadora, metodo)).estado, 404, `${metodo} no existe`);
    }
    assert.equal(await huella(e.cuentaId), antes, 'el panel no escribe nada');
  });
});

describe('E-P3L · lead activo: ni convertidos ni perdidos (decisión 3)', () => {
  it('un lead perdido no sale en el panel ni cuenta en la matriz ni en la carga; el pipeline dice lo mismo sin «Mostrar perdidos»', async () => {
    const otra = await escenario();
    const ctx = contextoDe(otra.cuentaId, otra.coordinadora);
    // El pipeline usa el reloj real: leads relativos a ahora.
    const ahora = Date.now();
    const abierto = await lead(otra.cuentaId, { minutos: 60, nivel: 'caliente', score: 80, ahora });
    const perdido = await lead(otra.cuentaId, { minutos: 60, nivel: 'caliente', score: 90, estado: 'perdido', asignadoA: otra.asesoraA, ahora });
    await lead(otra.cuentaId, { minutos: 60, nivel: 'caliente', score: 95, estado: 'convertido', asignadoA: otra.asesoraA, ahora });

    const panel = await casos().panel(ctx, undefined, undefined, ahora);
    assert.deepEqual(ids(panel), [abierto]);
    assert.equal(panel.total, 1);
    assert.equal(panel.matriz.caliente.vencido, 1, 'el perdido vencido no suma');
    assert.ok(!panel.carga.some(c => c.asesora?.id === otra.asesoraA), 'la asesora solo tenía un perdido y un convertido: sin carga');
    // Filtrando por esa asesora tampoco aparece.
    assert.deepEqual(ids(await casos().panel(ctx, otra.asesoraA, undefined, ahora)), []);

    const kanban = await scoring().kanban(ctx);
    assert.deepEqual(kanban.caliente.map(t => t.leadId), [abierto]);
    const conPerdidos = await scoring().kanban(ctx, { incluirPerdidos: 'true' });
    assert.deepEqual(conPerdidos.caliente.map(t => t.leadId), [perdido, abierto], '«Mostrar perdidos» sigue funcionando; el convertido nunca');
  });
});
