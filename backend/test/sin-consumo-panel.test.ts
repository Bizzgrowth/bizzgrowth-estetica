import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAjustes } from '../src/modulos/ajustes/casos-ajustes';
import { vistaDesdeAgente } from '../src/modulos/prompt-agente/vista-prompt-agente';
import { resumenModelo } from '../src/modulos/supervision/sondas-integraciones';
import { Auditor } from '../src/nucleo/auditor';
import { sinCamposDeConsumo, trazaSinConsumo } from '../src/nucleo/sin-consumo';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Lo que el CRM filtra de lo que llega del agente y de la auditoría: los tokens del modelo en las trazas, los
 * interruptores de topes en el prompt visible y los campos de consumo de la auditoría. El saldo y el consumo de cada
 * proveedor de pago SÍ se muestran, cada uno en su sitio («Proveedores y claves» y Conexiones › Voz; ver
 * `claves-api.test.ts` y `conectores-servicios.test.ts`); por eso aquí ya no se vigila que no exista una ruta de consumo.
 * Datos inventados.
 */

/** Lo que no puede aparecer en ninguna respuesta al panel. */
const PROHIBIDO = /saldo|tokens|consumo|consumid|gast[oa]|USD|recarg|minutosFacturados|cuota/i;

describe('Supervisión › Conexiones › Modelo de IA', () => {
  it('con proveedores sin saldo y topes de tokens en el /salud del agente, el resumen no dice nada de eso', () => {
    const r = resumenModelo({
      estado: 'ok',
      modelo: {
        enUso: 'anthropic',
        modo: 'orden',
        lista: ['deepseek', 'anthropic'],
        ultimo: { proveedor: 'anthropic', en: '2026-11-22T15:00:00.000Z' },
        enPausa: [{ proveedor: 'deepseek', motivo: 'saldo', hasta: '2026-11-22T15:05:00.000Z' }],
        ultimas24h: { respaldos: 1, fallos: { saldo: 4 }, saldoAgotado: ['deepseek'], claveRechazada: [] },
      },
      saldo: { proveedor: 'deepseek', usd: 1.2, bajo: true },
      topes: { tokensDia: 20_000_000, tokensHoy: 18_000_000, tokensPct: 90, vozCaracteresDia: 50_000, vozCaracteresHoy: 100, vozPct: 0 },
    })!;
    assert.deepEqual(r.fallaron, ['DeepSeek']);
    assert.match(r.aviso ?? '', /DeepSeek dejó de responder en las últimas 24 horas\. Ya se avisó para revisarlo\./);
    assert.doesNotMatch(JSON.stringify(r), PROHIBIDO);
  });
});

describe('prompt visible del agente (CRM y Chatwoot)', () => {
  const crudo = {
    generadoEn: '2026-11-22T15:00:00.000Z',
    sha: 'd840329',
    shaMotivo: null,
    modelo: { modo: 'produccion', nombre: 'deepseek', nota: 'Alias del proveedor [EJEMPLO].' },
    cerebro: { cargado: false, version: null, huella: null, motivo: 'Sin cerebro [EJEMPLO].', conteo: null },
    prompt: {
      texto: 'Prompt [EJEMPLO]',
      secciones: [],
      ajustes: { tono: 'calido', costoAsesoriaCop: 300000 },
      marcadores: [],
      variantes: [],
      despues: [],
    },
    reglas: [
      { titulo: 'Riesgo vital [EJEMPLO]', detalle: 'Pasa a una persona.', fuente: 'agente-ia/src/motor/reglas.ts', texto: null },
      // El saldo de una orden del cliente no es consumo: se queda.
      { titulo: 'Pagos [EJEMPLO]', detalle: 'Si pregunta por su saldo pendiente, pasa a una persona.', fuente: 'x', texto: null },
      { titulo: 'Topes y plazo del modelo', detalle: 'Como mucho 2.000.000 tokens al día, 40 turnos por conversación.', fuente: 'agente-ia/src/llm/agente-llm.ts', texto: null },
    ],
    cadenaMotor: [],
    interruptores: [
      { variable: 'AGENTE_CEREBRO', valor: 'herramientas', porDefecto: false, efecto: 'El cerebro del negocio.' },
      { variable: 'LLM_TOKENS_DIA', valor: 'sin_tope', porDefecto: true, efecto: 'Tope diario de tokens del modelo.' },
      { variable: 'LLM_SALDO_UMBRAL_USD', valor: '5', porDefecto: true, efecto: 'Umbral del saldo del proveedor (USD).' },
      { variable: 'LLM_SALDO_CADA_MIN', valor: '60', porDefecto: true, efecto: 'Cada cuántos minutos se consulta el saldo del proveedor.' },
      { variable: 'ELEVENLABS_TTS_CARACTERES_DIA', valor: '50000', porDefecto: true, efecto: 'Tope diario de caracteres enviados a voz.' },
      { variable: 'ELEVENLABS_STT_MINUTOS_DIA', valor: '120', porDefecto: true, efecto: 'Tope diario de minutos de audio enviados a transcribir.' },
    ],
    interruptoresOmitidos: 0,
  };

  it('quita los topes de consumo y la regla de tokens; deja lo demás y el saldo del cliente', () => {
    const vista = vistaDesdeAgente(crudo, { tono: 'calido', costoAsesoriaCop: 300000 }, new Date('2026-11-22T15:00:00.000Z'));
    assert.deepEqual(vista.interruptores.map((i) => i.variable), ['AGENTE_CEREBRO']);
    assert.equal(vista.interruptoresOmitidos, 0, 'no se cuentan como «parece un secreto»');
    assert.deepEqual(vista.reglas.map((r) => r.titulo), ['Riesgo vital [EJEMPLO]', 'Pagos [EJEMPLO]']);
    // Fuera de la regla del cliente («saldo pendiente»), nada de consumo.
    const sinCliente = JSON.stringify({ ...vista, reglas: vista.reglas.filter((r) => r.titulo !== 'Pagos [EJEMPLO]') });
    assert.doesNotMatch(sinCliente, PROHIBIDO);
  });
});

describe('trazas del agente («Qué hizo el agente», «Probar»)', () => {
  it('sin tokens: se queda el proveedor y cuántas consultas hizo', () => {
    const traza = { turnoId: 't-1', modelo: { proveedor: 'deepseek', llamadas: 2, tokensEntrada: 5100, tokensSalida: 180, usados: [] } };
    const limpia = trazaSinConsumo(traza);
    assert.deepEqual(limpia.modelo, { proveedor: 'deepseek', llamadas: 2, usados: [] });
    assert.doesNotMatch(JSON.stringify(limpia), PROHIBIDO);
    assert.equal(trazaSinConsumo({ turnoId: 't-2', modelo: null }).modelo, null);
  });
});

describe('auditoría', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });
  after(async () => {
    await pg.close();
  });

  async function evento(cuentaId: string, accion: string, recurso: string, despues: Record<string, unknown>): Promise<string> {
    const id = randomUUID();
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, despues, ocurrido_en) VALUES ($1, $2, NULL, $3, $4, NULL, $5, now())`,
      [id, cuentaId, accion, recurso, JSON.stringify(despues)],
    );
    return id;
  }

  it('los eventos del contador de voz no salen y de los demás se quitan tokens y minutos facturados', async () => {
    const cuentaId = await crearCuenta(pg);
    const usuario = await crearUsuario(pg, cuentaId, 'Auditora Prueba');
    const alerta = await evento(cuentaId, 'voz_alerta_consumo', 'consumo_voz', { umbral: 70, minutos: 700, cuota: 1000 });
    const llenado = await evento(cuentaId, 'ficha_contacto_chatwoot_llenada_ia', 'lead', { claves: ['correo'], tokens: 812 });
    const llamada = await evento(cuentaId, 'voz_llamada_finalizada', 'llamada', { segundos: 95, minutosFacturados: 2 });
    const rechazo = await evento(cuentaId, 'voz_llamada_rechazada', 'llamada', { motivo: 'cuota_agotada', porcentaje: 100 });
    const db = baseConTransaccion(pg);
    const { items } = await new CasosAjustes(db as never, new Auditor(db as never)).auditoria(contextoDe(cuentaId, usuario), cuentaId);
    const ids = items.map((i) => i['id']);
    assert.ok(!ids.includes(alerta), 'la alerta de consumo no sale');
    assert.ok(ids.includes(llenado) && ids.includes(llamada) && ids.includes(rechazo), 'los demás eventos sí salen');
    assert.deepEqual(items.find((i) => i['id'] === llenado)?.['despues'], { claves: ['correo'] });
    assert.deepEqual(items.find((i) => i['id'] === llamada)?.['despues'], { segundos: 95 });
    assert.deepEqual(items.find((i) => i['id'] === rechazo)?.['despues'], { motivo: 'cuota_agotada' });
    // En la tabla sigue todo (es el registro interno).
    const guardado = await pg.query<{ despues: Record<string, unknown> }>(`SELECT despues FROM auditoria WHERE id = $1`, [llenado]);
    assert.equal(guardado.rows[0]?.despues['tokens'], 812);
  });

  it('sinCamposDeConsumo también limpia lo anidado y respeta lo que no es consumo', () => {
    assert.deepEqual(sinCamposDeConsumo({ campos: { turnos: 3, tokens: 10 }, porcentaje: 5 }, 'otra_accion'), { campos: { turnos: 3 }, porcentaje: 5 });
    assert.equal(sinCamposDeConsumo(null), null);
  });
});
