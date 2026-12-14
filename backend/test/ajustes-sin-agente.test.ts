import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { AJUSTE_CUENTA_DEL_AGENTE, ValidadorAjusteCuenta } from '../../contratos/src/index';
import { CasosAjustes } from '../src/modulos/ajustes/casos-ajustes';
import { Auditor } from '../src/nucleo/auditor';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * del plan de duplicación del módulo IA: «Ajustes de la cuenta» deja de escribir datos del agente.
 *
 * - `PATCH /api/ajustes/cuenta` solo escribe `umbralRecurrenteMeses` y `capacidadDia`. Si llegan `tono`,
 *   `costoAsesoriaCop`, `textoIdentificacion` o `botPausado`, responde 422 diciendo dónde se editan, y no escribe
 *   nada (tampoco lo que sí acepta).
 * Cada una de esas columnas tiene **un** escritor en el código (`UPDATE … SET`): el módulo IA o el corte. Si
 * o mueven un escritor, se cambia aquí la tabla `ESCRITORES`, a propósito.
 *
 * Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let usuarioId: string;

function casos(): CasosAjustes {
  const db = baseConTransaccion(pg);
  return new CasosAjustes(db as never, new Auditor(db as never));
}

async function fila() {
  const r = await pg.query<{
    tono: string;
    costo_asesoria_cop: number;
    texto_identificacion: string;
    bot_pausado: boolean;
    umbral_recurrente_meses: number;
    capacidad_dia: number;
  }>(`SELECT tono, costo_asesoria_cop, texto_identificacion, bot_pausado, umbral_recurrente_meses, capacidad_dia FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
  return r.rows[0]!;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300_000);
  usuarioId = await crearUsuario(pg, cuentaId, 'Administración Prueba');
});

after(async () => {
  await pg.close();
});

describe('ValidadorAjusteCuenta (contratos)', () => {
  it('acepta solo los datos de la operación', () => {
    const r = new ValidadorAjusteCuenta().validar({ umbralRecurrenteMeses: 12, capacidadDia: 40 });
    assert.deepEqual(r, { detalles: [], valor: { umbralRecurrenteMeses: 12, capacidadDia: 40 } });
  });

  for (const [campo, mensaje] of Object.entries(AJUSTE_CUENTA_DEL_AGENTE)) {
    it(`rechaza «${campo}» con el lugar donde se edita`, () => {
      const valores: Record<string, unknown> = { tono: 'formal', costoAsesoriaCop: 1, textoIdentificacion: 'x', botPausado: false };
      const r = new ValidadorAjusteCuenta().validar({ umbralRecurrenteMeses: 12, capacidadDia: 40, [campo]: valores[campo] });
      assert.equal(r.valor, null);
      assert.deepEqual(r.detalles, [{ campo, mensaje }]);
    });
  }

  it('los mensajes nombran el módulo o el corte', () => {
    assert.match(AJUSTE_CUENTA_DEL_AGENTE.tono, /Inteligencia artificial › Comportamiento/);
    assert.match(AJUSTE_CUENTA_DEL_AGENTE.costoAsesoriaCop, /Inteligencia artificial › Asesoría/);
    assert.match(AJUSTE_CUENTA_DEL_AGENTE.textoIdentificacion, /Inteligencia artificial/);
    // Nombra el lugar real del apagado: el menú «Supervisión» y su botón «Apagar la IA» (EJECUTIVO.CORTAR).
    assert.match(AJUSTE_CUENTA_DEL_AGENTE.botPausado, /Supervisión › Apagar la IA/);
  });
});

describe('CasosAjustes.guardarCuenta', () => {
  it('guarda umbral y capacidad, deja intactos los datos del agente y audita solo lo que cambió', async () => {
    const antes = await fila();
    const vista = await casos().guardarCuenta(contextoDe(cuentaId, usuarioId, 'admin'), { umbralRecurrenteMeses: 9, capacidadDia: 33 });
    const despues = await fila();
    assert.equal(despues.umbral_recurrente_meses, 9);
    assert.equal(despues.capacidad_dia, 33);
    assert.equal(vista.umbralRecurrenteMeses, 9);
    assert.equal(vista.capacidadDia, 33);
    for (const columna of ['tono', 'costo_asesoria_cop', 'texto_identificacion', 'bot_pausado'] as const) {
      assert.equal(despues[columna], antes[columna], columna);
    }
    const eventos = await auditoriaDe(pg, 'ajuste_cuenta');
    const ultimo = eventos[eventos.length - 1]!;
    assert.deepEqual(ultimo.despues, { umbralRecurrenteMeses: 9, capacidadDia: 33 });
    assert.equal('tono' in (ultimo.despues ?? {}), false);
  });

  it('con «tono» responde 422 (no lo ignora) y no escribe nada, tampoco lo que sí acepta', async () => {
    const antes = await fila();
    await assert.rejects(
      casos().guardarCuenta(contextoDe(cuentaId, usuarioId, 'admin'), { tono: 'formal', umbralRecurrenteMeses: 20, capacidadDia: 50 }),
      (e: unknown) => {
        assert.ok(e instanceof ErrorValidacion);
        assert.equal(e.estadoHttp, 422);
        assert.deepEqual(e.detalles, [{ campo: 'tono', mensaje: AJUSTE_CUENTA_DEL_AGENTE.tono }]);
        return true;
      },
    );
    assert.deepEqual(await fila(), antes);
  });

  it('el cuerpo completo de antes (lo que mandaba levantar.sh) responde 422 con los cuatro campos', async () => {
    const antes = await fila();
    await assert.rejects(
      casos().guardarCuenta(contextoDe(cuentaId, usuarioId, 'admin'), {
        tono: 'calido',
        costoAsesoriaCop: 250_000,
        textoIdentificacion: 'Hola, soy el asistente de inteligencia artificial del negocio.',
        botPausado: true,
        umbralRecurrenteMeses: 12,
        capacidadDia: 40,
      }),
      (e: unknown) => {
        assert.ok(e instanceof ErrorValidacion);
        assert.deepEqual(e.detalles.map(d => d.campo).sort(), ['botPausado', 'costoAsesoriaCop', 'textoIdentificacion', 'tono']);
        return true;
      },
    );
    assert.deepEqual(await fila(), antes);
  });
});

describe('un solo escritor por dato del agente (código fuente)', () => {
  /** Quién escribe cada columna con `UPDATE … SET` (las altas de cuenta y la semilla usan INSERT y no cuentan). */
  const ESCRITORES: Record<string, { tabla: string; archivos: string[] }> = {
    tono: { tabla: 'ajustes_cuenta', archivos: ['modulos/modulo-ia/casos-ia.ts'] },
    costo_asesoria_cop: { tabla: 'ajustes_cuenta', archivos: ['modulos/modulo-ia/precio-asesoria.ts'] },
    texto_identificacion: { tabla: 'ajustes_cuenta', archivos: ['modulos/agente/casos-agente.ts'] },
    bot_pausado: { tabla: 'ajustes_cuenta', archivos: ['modulos/supervision/casos-kill-switch.ts'] },
    bot_pausado_global: { tabla: 'ajustes_plataforma', archivos: ['modulos/supervision/casos-kill-switch.ts'] },
  };

  const SRC = join(__dirname, '..', 'src');
  function archivos(dir: string): string[] {
    return readdirSync(dir).flatMap(nombre => {
      const ruta = join(dir, nombre);
      return statSync(ruta).isDirectory() ? archivos(ruta) : nombre.endsWith('.ts') ? [ruta] : [];
    });
  }
  const fuentes = archivos(SRC).map(ruta => ({ ruta: relative(SRC, ruta).replace(/\\/g, '/'), texto: readFileSync(ruta, 'utf8') }));

  for (const [columna, { tabla, archivos: esperados }] of Object.entries(ESCRITORES)) {
    it(`${tabla}.${columna}: lo escribe solo ${esperados.join(', ')}`, () => {
      const sentencia = new RegExp(`UPDATE\\s+${tabla}\\s+SET\\s+([^\`]*?)\\s+WHERE`, 'g');
      const escritores = fuentes
        .filter(f => [...f.texto.matchAll(sentencia)].some(m => new RegExp(`\\b${columna}\\s*=`).test(m[1]!)))
        .map(f => f.ruta)
        .sort();
      assert.deepEqual(escritores, esperados);
    });
  }
});
