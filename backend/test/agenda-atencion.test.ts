import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { MensajeEnviado, ProveedorMensajeria } from '../src/integraciones/puertos';
import { CasosConfirmaciones } from '../src/modulos/agenda/casos-confirmaciones';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorReglaNegocio } from '../src/nucleo/errores-http';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Calendario de Agenda, fase 1: cerrar la atención (migración 067).
 *
 * Estados decididos por el usuario: la llegada deja la cita `asistio` y «En
 * atención»; cerrar la atención la deja «Atendida» sin cambiar el estado. La
 * cierra recepción (`cerrarAtencion`). «Sin llegar» no se guarda. Y la semilla de demo enseña los tres
 * casos de hoy, con bloqueos de agenda que el borrado de demo se lleva.
 *
 * Contra PostgreSQL de verdad (PGlite) con todas las migraciones. Datos
 * inventados, marcados `[EJEMPLO]`.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

/** Ningún aviso sale en estas pruebas: cerrar la atención no escribe a nadie. */
const mensajeria: ProveedorMensajeria = {
  nombre: 'sin-envios',
  disponible: async () => true,
  enviar: async (): Promise<MensajeEnviado> => {
    throw new Error('cerrar la atención no debe enviar mensajes');
  },
};

function casos(): CasosConfirmaciones {
  const db = baseConTransaccion(pg);
  return new CasosConfirmaciones(db as never, cifradorTransparente as never, new Auditor(db as never), mensajeria);
}

/** Cuenta con una recepcionista, un profesional y un cliente. */
async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const recepcion = await crearUsuario(pg, cuentaId, 'Recepción [EJEMPLO]');
  const profesionalId = await crearProfesional(pg, cuentaId, 'Profesional [EJEMPLO]');
  const clienteId = await crearCliente(pg, cuentaId);
  const cita = (estado = 'confirmada_local', deProfesional = profesionalId) =>
    crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: deProfesional, estado, inicio: new Date(Date.now() - 30 * 60_000).toISOString() });
  return { cuentaId, recepcion, profesionalId, ctx: contextoDe(cuentaId, recepcion, 'user', 'Recepción [EJEMPLO]'), cita };
}

/** Usuario del profesional con solo el rol PROFESIONAL (ámbito «propios», 004_rbac.sql). */
async function soloProfesional(profesionalId: string): Promise<string> {
  const usuario = (await pg.query<{ usuario_id: string }>(`SELECT usuario_id::text FROM profesionales WHERE id = $1`, [profesionalId])).rows[0]!.usuario_id;
  await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'PROFESIONAL'`, [usuario]);
  return usuario;
}

async function atencionDe(citaId: string) {
  const r = await pg.query<{ estado: string; llegada_en: Date | null; atencion_cerrada_en: Date | null; atencion_cerrada_por: string | null }>(
    `SELECT estado, llegada_en, atencion_cerrada_en, atencion_cerrada_por::text FROM citas WHERE id = $1`,
    [citaId],
  );
  return r.rows[0]!;
}

const cierresDe = async (citaId: string) => (await auditoriaDe(pg, 'cita_atencion_cerrada')).filter(a => a.recurso_id === citaId);

describe('agenda · cerrar la atención (recepción)', () => {
  it('un cliente en atención queda atendida: guarda la hora y quién, no cambia el estado y audita', async () => {
    const e = await escenario();
    const citaId = await e.cita();
    await casos().registrarLlegada(e.ctx, citaId, true);
    assert.equal((await atencionDe(citaId)).atencion_cerrada_en, null, 'tras la llegada queda «En atención»');

    const r = await casos().cerrarAtencion(e.ctx, citaId);

    const fila = await atencionDe(citaId);
    assert.equal(fila.estado, 'asistio', 'cerrar la atención no cambia el estado');
    assert.ok(fila.llegada_en);
    assert.ok(fila.atencion_cerrada_en);
    assert.equal(fila.atencion_cerrada_por, e.recepcion);
    assert.deepEqual(r, { citaId, atencionCerradaEn: fila.atencion_cerrada_en.toISOString() });

    const auditoria = await cierresDe(citaId);
    assert.equal(auditoria.length, 1);
    assert.equal(auditoria[0]?.actor_id, e.recepcion);
    assert.equal(auditoria[0]?.despues.origen, 'recepcion');
    assert.equal(auditoria[0]?.despues.atencionCerradaEn, r.atencionCerradaEn);
    assert.equal(auditoria[0]?.despues.estado, 'asistio');
  });

  it('rechaza (422) si la cita no está en asistio o no tiene llegada, y no escribe ni audita nada', async () => {
    const e = await escenario();
    const sinLlegar = await e.cita('confirmada_local');
    const propuesta = await e.cita('propuesta');
    const noAsistio = await e.cita('confirmada_local');
    await casos().registrarLlegada(e.ctx, noAsistio, false);
    // `asistio` sin hora de llegada: así quedaba una cita pasada a mano antes del check-in.
    const asistioSinLlegada = await e.cita('asistio');

    for (const [citaId, mensaje] of [
      // El estado se nombra en palabras del negocio (NOMBRE_ESTADO_CITA), no con el código interno.
      [sinLlegar, /está confirmada\. Registra primero su llegada/],
      [propuesta, /está por confirmar\./],
      [noAsistio, /está marcada como «no asistió»\./],
      [asistioSinLlegada, /no tiene registrada la hora de llegada/],
    ] as const) {
      await assert.rejects(casos().cerrarAtencion(e.ctx, citaId), (error: Error) => {
        assert.ok(error instanceof ErrorReglaNegocio, String(error));
        assert.equal(error.estadoHttp, 422);
        assert.match(error.message, mensaje);
        return true;
      });
      assert.equal((await atencionDe(citaId)).atencion_cerrada_en, null);
      assert.equal((await cierresDe(citaId)).length, 0);
    }
  });

  it('una cita que no existe o es de otra cuenta: 404, sin tocarla', async () => {
    const e = await escenario();
    const otra = await escenario();
    const ajena = await otra.cita();
    await casos().registrarLlegada(otra.ctx, ajena, true);

    await assert.rejects(casos().cerrarAtencion(e.ctx, randomUUID()), ErrorNoEncontrado);
    await assert.rejects(casos().cerrarAtencion(e.ctx, ajena), ErrorNoEncontrado);
    assert.equal((await atencionDe(ajena)).atencion_cerrada_en, null);
  });

  it('un profesional (solo rol PROFESIONAL) cierra sus citas y no las de otra: 404 sin escribir ni auditar', async () => {
    const e = await escenario();
    const otroProfesional = await crearProfesional(pg, e.cuentaId, 'Profesional 2 [EJEMPLO]');
    const usuaria = await soloProfesional(e.profesionalId);
    const ctxProfesional = contextoDe(e.cuentaId, usuaria, 'user', 'Profesional [EJEMPLO]');

    const deOtra = await e.cita('confirmada_local', otroProfesional);
    await casos().registrarLlegada(e.ctx, deOtra, true);
    await assert.rejects(casos().cerrarAtencion(ctxProfesional, deOtra), (error: Error) => {
      // Ámbito «propios»: la cita de otra agenda no existe para ella (404, no se confirma que existe).
      assert.ok(error instanceof ErrorNoEncontrado, String(error));
      assert.equal(error.estadoHttp, 404);
      return true;
    });
    assert.equal((await atencionDe(deOtra)).atencion_cerrada_en, null);
    assert.equal((await cierresDe(deOtra)).length, 0);

    const suya = await e.cita('confirmada_local');
    await casos().registrarLlegada(e.ctx, suya, true);
    const r = await casos().cerrarAtencion(ctxProfesional, suya);
    const fila = await atencionDe(suya);
    assert.equal(fila.atencion_cerrada_por, usuaria);
    assert.equal(r.atencionCerradaEn, fila.atencion_cerrada_en?.toISOString());
    assert.equal((await cierresDe(suya)).length, 1);
  });

  it('es idempotente: cerrar otra vez (o que cierre otra persona) devuelve la misma hora y no vuelve a auditar', async () => {
    const e = await escenario();
    const otraRecepcionista = await crearUsuario(pg, e.cuentaId, 'Recepción 2 [EJEMPLO]');
    const citaId = await e.cita();
    await casos().registrarLlegada(e.ctx, citaId, true);

    const primera = await casos().cerrarAtencion(e.ctx, citaId);
    const segunda = await casos().cerrarAtencion(e.ctx, citaId);
    const deOtra = await casos().cerrarAtencion(contextoDe(e.cuentaId, otraRecepcionista), citaId);

    assert.deepEqual(segunda, primera);
    assert.deepEqual(deOtra, primera);
    assert.equal((await atencionDe(citaId)).atencion_cerrada_por, e.recepcion, 'queda quien cerró primero');
    assert.equal((await cierresDe(citaId)).length, 1);
  });
});
