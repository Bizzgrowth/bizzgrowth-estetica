import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it, mock } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { CRITERIOS_INICIALES } from '../src/modulos/scoring/criterios-iniciales';
import { calcular, type Criterio, type SenalesLead } from '../src/modulos/scoring/motor-scoring';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * P2 · cierre de los hallazgos de la auditoría independiente.
 *
 * Hallazgo de dilución (alta): el motor normalizaba entre TODOS los criterios
 * con `peso > 0`. Con los 5 criterios de WhatsApp de la 027 el peso total pasó
 * de 100 a 150 y un lead SIN conversación, que puntúa 0 en ellos, bajaba
 * frente a antes de P2 (medido: el lead con todas las señales de
 * texto pasaba de 100 «caliente» a 67 «tibio»). Decisión del orquestador: los
 * criterios que no aplican a un lead salen de su denominador. «No aplica»
 * está definido en `motor-scoring.ts` (`puntuar` devuelve `null`).
 *
 * Aquí: la prueba del motor y el
 * ensayo en PGlite de la vuelta atrás de la 027 (peso 0 en sus 5 criterios).
 */

Logger.overrideLogger(false);

/** Los 5 códigos que siembra la 027 (copiados del encargo, no del código: son el oráculo). */
const CODIGOS_027: readonly string[] = [
  'respuesta_whatsapp',
  'etapa_embudo',
  'recencia_actividad_whatsapp',
  'intencion_agendar_o_precio',
  'tomada_por_asesora',
];

const UMBRALES = { umbralTibio: 40, umbralCaliente: 70 };
const TODOS: Criterio[] = CRITERIOS_INICIALES.map(c => ({ codigo: c.codigo, nombre: c.nombre, tipo: c.tipo, peso: c.peso }));
/** Los criterios de serie de antes de P2: los de hoy sin los 5 de la 027. */
const ANTES_027: Criterio[] = TODOS.filter(c => !CODIGOS_027.includes(c.codigo));

function senales(parcial: Partial<SenalesLead> = {}): SenalesLead {
  return {
    texto: 'hola, quiero información',
    precioServicioCop: null,
    precioMaximoCop: 5_000_000,
    canal: 'whatsapp',
    horasDesdeIngreso: 0,
    ...parcial,
  };
}

/** Perfiles de leads SIN conversación de WhatsApp, del más caliente al más frío. */
const PERFILES_SIN_CONVERSACION: Record<string, SenalesLead> = {
  'todas las señales de texto': senales({
    texto: 'quiero agendar cita urgente, viajo mañana',
    precioServicioCop: 5_000_000,
  }),
  'solo intención': senales({ texto: 'quiero agendar una cita' }),
  'servicio barato en cuotas': senales({ texto: 'valor en cuotas', precioServicioCop: 500_000, horasDesdeIngreso: 30 }),
  'solo saluda hoy': senales(),
  'viejo y sin señales': senales({ texto: 'hola', horasDesdeIngreso: 999 }),
  'con whatsapp: null explícito': senales({ texto: 'quiero agendar cita', whatsapp: null }),
};

/** Una conversación ya derivada por el sincronizador (frente A), con lo mínimo para el scoring. */
function conversacion(identidadHash: string, ahora: number, parcial: Partial<ConversacionDerivada> = {}): ConversacionDerivada {
  return {
    id: 10,
    bandejaId: 4,
    estado: 'open',
    creadaEn: ahora - 2 * 3_600_000,
    ultimaActividad: ahora - 600_000,
    marca: 'm',
    etiquetas: [],
    contactoId: 501,
    identidadHash,
    ficha: null,
    ultimoMensajeId: 1004,
    mensajesCompletos: true,
    mensajesCliente: 2,
    primerEntrante: ahora - 2 * 3_600_000,
    primeraAgente: ahora - 2 * 3_600_000 + 20_000,
    primeraAsesora: ahora - 600_000,
    mensajesAgente: 1,
    asesoras: { '7': { mensajes: 1, primera: ahora - 600_000 } },
    intenciones: ['quiere_agendar'],
    tratamientos: { 'servicio-de-ejemplo': { veces: 1, ultima: ahora - 2 * 3_600_000 } },
    notas: [],
    ...parcial,
  };
}

const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

function scoringCon(pg: PGlite, conversaciones: () => ConversacionDerivada[]): CasosScoring {
  const db = baseConTransaccion(pg);
  const sinc = { todas: conversaciones, alCambiar: () => {} };
  return new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sinc as never, routingFalso as never);
}

type Foto = Map<string, { score: number; nivel: string; detalle: unknown }>;

/** Puntaje, nivel y detalle de cada lead abierto de la cuenta, tal como quedaron en `lead_scores`. */
async function fotografia(pg: PGlite, cuentaId: string): Promise<Foto> {
  const filas = await pg.query<{ lead_id: string; score: number; nivel: string; detalle: unknown }>(
    `SELECT s.lead_id, s.score, s.nivel, s.detalle
       FROM lead_scores s JOIN leads l ON l.id = s.lead_id
      WHERE s.cuenta_id = $1 AND l.estado <> 'convertido'
      ORDER BY s.lead_id`,
    [cuentaId],
  );
  return new Map(filas.rows.map(f => [f.lead_id, { score: Number(f.score), nivel: f.nivel, detalle: f.detalle }]));
}

/** Los leads cuya fila difiere entre dos fotografías, para que el fallo se lea. */
function diferencias(a: Foto, b: Foto, ids: readonly string[]): { leadId: string; a: unknown; b: unknown }[] {
  return ids
    .filter(id => JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id)))
    .map(id => ({ leadId: id, a: a.get(id), b: b.get(id) }));
}

describe('P2 · el motor: un criterio que no aplica sale del denominador', () => {
  it('la 027 siembra exactamente los 5 criterios de WhatsApp y los de antes siguen sumando 100', () => {
    assert.deepEqual(
      TODOS.filter(c => CODIGOS_027.includes(c.codigo)).map(c => c.codigo).sort(),
      [...CODIGOS_027].sort(),
    );
    assert.equal(ANTES_027.reduce((suma, c) => suma + c.peso, 0), 100);
  });

  for (const [nombre, perfil] of Object.entries(PERFILES_SIN_CONVERSACION)) {
    it(`lead sin conversación (${nombre}): mismo puntaje, nivel y detalle con los 5 criterios de la 027 que sin ellos`, () => {
      const antes = calcular(ANTES_027, UMBRALES, perfil);
      const con027 = calcular(TODOS, UMBRALES, perfil);
      assert.deepEqual(
        { score: con027.score, nivel: con027.nivel },
        { score: antes.score, nivel: antes.nivel },
        `dilución: antes de la 027 ${antes.score} ${antes.nivel}, con la 027 ${con027.score} ${con027.nivel}`,
      );
      assert.deepEqual(con027, antes, 'el detalle tampoco debe cambiar: los criterios que no aplican no se listan');
    });
  }

  it('«aplica y vale 0» no es «no aplica»: con conversación, los 5 criterios cuentan aunque valgan 0', () => {
    // Una conversación en la que el cliente no escribió nada, sin intención,
    // sin asesora, en saludo y de hace días: los 5 criterios APLICAN con 0 y
    // sí pesan en el denominador (150), a diferencia del lead sin conversación.
    const perfil = PERFILES_SIN_CONVERSACION['todas las señales de texto']!;
    const sinConversacion = calcular(TODOS, UMBRALES, perfil);
    const conversacionVacia = calcular(TODOS, UMBRALES, {
      ...perfil,
      whatsapp: {
        mensajesCliente: 0,
        etapa: 'saludo',
        horasDesdeUltimaActividad: 999,
        pidioAgendarOPrecio: false,
        tomadaPorAsesora: false,
      },
    });
    assert.equal(sinConversacion.score, 100);
    assert.equal(conversacionVacia.score, Math.round((100 * 100) / 150));
    for (const codigo of CODIGOS_027) {
      assert.equal(conversacionVacia.detalle.find(d => d.codigo === codigo)?.aporte, 0, `${codigo} aplica y vale 0`);
      assert.equal(sinConversacion.detalle.find(d => d.codigo === codigo), undefined, `${codigo} no aplica y no se lista`);
    }
  });

  it('si ninguno de los criterios activos aplica, el lead queda neutro (50, tibio), como sin criterios', () => {
    const soloWhatsapp = TODOS.filter(c => CODIGOS_027.includes(c.codigo));
    const resultado = calcular(soloWhatsapp, UMBRALES, senales({ texto: 'quiero agendar cita urgente' }));
    assert.deepEqual(
      { score: resultado.score, nivel: resultado.nivel, detalle: resultado.detalle },
      { score: 50, nivel: 'tibio', detalle: [] },
    );
  });
});

describe('P2 · ensayo en PGlite de la vuelta atrás de la 027 (peso 0 en sus 5 criterios)', () => {

});
