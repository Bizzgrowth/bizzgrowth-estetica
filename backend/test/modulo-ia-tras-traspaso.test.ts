import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAgente, leerOperacion } from '../src/modulos/agente/casos-agente';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * MODULO-IA : la continuidad tras el traspaso desde el CRM. Solo la cambia el
 * perfil de plataforma; las señales se validan (desconocidas o repetidas, 422); `contexto` la entrega siempre como
 * objeto, con `senales` vacío como null; queda en la auditoría y en el historial. Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let supervisorId: string;
let plataformaId: string;
let casos: CasosAgente;
let interno: CasosAgenteInterno;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  supervisorId = await crearUsuario(pg, cuentaId, 'Supervisora inventada', ['SUPERVISOR']);
  plataformaId = await crearUsuario(pg, cuentaId, 'Plataforma inventada');
  const db = baseConTransaccion(pg);
  casos = new CasosAgente(db as never, new Auditor(db as never));
  interno = new CasosAgenteInterno(db as never, cifradorTransparente as never, { hash: (t: string) => `h-${t}` } as never, new Auditor(db as never));
});

after(async () => {
  await pg?.close();
});

describe('operacion.trasTraspaso', () => {
  it('sin configurar: objeto con los dos campos en null, en el panel y en el contexto', async () => {
    const vista = await casos.obtener(contextoDe(cuentaId, supervisorId));
    assert.deepEqual(vista.operacion.trasTraspaso, { responde: null, senales: null });
    const contexto = await interno.contexto({ telefono: '+573001119901', chatwootConversacionId: '9901' });
    assert.deepEqual(contexto.operacion.trasTraspaso, { responde: null, senales: null });
  });

  it('un rol de negocio no la cambia (403); la plataforma sí, y llega al agente', async () => {
    await assert.rejects(casos.guardar(contextoDe(cuentaId, supervisorId), { operacion: { trasTraspaso: { responde: true } } }), ErrorProhibido);
    const vista = await casos.guardar(contextoDe(cuentaId, plataformaId, 'admin'), { operacion: { trasTraspaso: { responde: true, senales: ['escribe', 'nota'] } } });
    assert.deepEqual(vista.operacion.trasTraspaso, { responde: true, senales: ['escribe', 'nota'] });
    const contexto = await interno.contexto({ telefono: '+573001119902', chatwootConversacionId: '9902' });
    assert.deepEqual(contexto.operacion.trasTraspaso, { responde: true, senales: ['escribe', 'nota'] });
    const auditoria = (await auditoriaDe(pg, 'agente_configurado')).at(-1)!;
    assert.deepEqual(auditoria.despues.campos['operacion.trasTraspaso.senales'], ['escribe', 'nota']);
    assert.equal(auditoria.antes.campos['operacion.trasTraspaso.responde'], null);
  });

  it('senales vacía vuelve a null; una señal desconocida o repetida es un error de validación', async () => {
    const actual = (await casos.obtener(contextoDe(cuentaId, supervisorId))).operacion;
    assert.deepEqual(leerOperacion({ trasTraspaso: { senales: [] } }, actual).trasTraspaso, { responde: true, senales: null });
    assert.throws(() => leerOperacion({ trasTraspaso: { senales: ['grita'] } }, actual), ErrorValidacion);
    assert.throws(() => leerOperacion({ trasTraspaso: { senales: ['asigna', 'asigna'] } }, actual), ErrorValidacion);
    assert.throws(() => leerOperacion({ trasTraspaso: { responde: 'sí' } }, actual), ErrorValidacion);
    assert.deepEqual(leerOperacion({ trasTraspaso: null }, actual).trasTraspaso, { responde: null, senales: null });
  });
});
