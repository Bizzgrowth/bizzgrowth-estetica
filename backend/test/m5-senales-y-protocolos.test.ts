import { REGLAS_TEMPERATURA_POR_DEFECTO } from '../src/modulos/scoring/temperatura-senales';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosProtocolos, instanciarPorItemEjecutado } from '../src/modulos/protocolos/casos-protocolos';
import { CODIGO_SEGUIMIENTO_GENERAL } from '../src/modulos/protocolos/protocolos-semilla';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import { INTERRUPTOR_P4_AUTOMATICO, TrabajosProtocolos } from '../src/modulos/protocolos/trabajos-protocolos';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { calcular, type Criterio } from '../src/modulos/scoring/motor-scoring';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearProfesional, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * M5 (A-18 y A-19): lo que se construyó para la aceptación, probado pieza por
 * pieza. La demostración de punta a punta está en `m5-demostracion.test.ts`.
 *
 * señales propias del negocio (palabras y peso), sin código.
 * la auditoría de la calificación guarda lo de antes.
 * el recálculo deja en la bitácora del lead cada cambio de temperatura.
 * el negocio edita el protocolo (versión nueva si cambian los pasos)
 *   y el servicio sin protocolo recibe el seguimiento general de los días 1-3,
 *   también por la vuelta de recuperación.
 * - La 083 sobre una cuenta que ya existía.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const sinConversaciones = { todas: () => [], alCambiar: () => {} };
const sinReenrutar = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

function scoring(): CasosScoring {
  const db = baseConTransaccion(pg);
  return new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sinConversaciones as never, sinReenrutar as never);
}

function protocolos(): CasosProtocolos {
  const db = baseConTransaccion(pg);
  return new CasosProtocolos(db as never, cifradorTransparente as never, new Auditor(db as never));
}

async function cuentaConReglas() {
  const cuentaId = await crearCuenta(pg);
  const usuarioId = await crearUsuario(pg, cuentaId, 'Coordinadora [EJEMPLO]', ['ADMIN']);
  await sembrarScoring(baseConTransaccion(pg) as never, cuentaId);
  return { cuentaId, usuarioId, ctx: contextoDe(cuentaId, usuarioId, 'admin') };
}

async function auditoria(cuentaId: string, accion: string) {
  return (
    await pg.query<{ recurso_id: string | null; antes: any; despues: any }>(
      `SELECT recurso_id, antes, despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en`,
      [cuentaId, accion],
    )
  ).rows;
}

async function lead(cuentaId: string, notas: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, notas)
     VALUES ($1,$2,'Lead [EJEMPLO]','+573000000000',$3,'whatsapp','nuevo',$4)`,
    [id, cuentaId, randomUUID(), notas],
  );
  return id;
}

describe('señal del negocio en el motor', () => {
  const base: Criterio[] = [{ codigo: 'intencion', nombre: 'Intención', tipo: 'intencion', peso: 20 }];
  const senales = { precioServicioCop: null, precioMaximoCop: 0, canal: 'whatsapp', horasDesdeIngreso: 0 };
  const boda: Criterio = { codigo: 'senal_x', nombre: 'Fecha especial', tipo: 'palabras_clave', peso: 20, terminos: ['boda', 'quince años'] };

  it('suma su peso si el texto tiene una de sus palabras, como palabra completa', () => {
    assert.equal(calcular([...base, boda], { umbralTibio: 40, umbralCaliente: 70 }, { ...senales, texto: 'es para mi Boda' }).score, 50);
    assert.equal(calcular([...base, boda], { umbralTibio: 40, umbralCaliente: 70 }, { ...senales, texto: 'mis quince años' }).score, 50);
    // «bodas» no es «boda», y «sabotaje» no contiene la palabra «boda».
    assert.equal(calcular([...base, boda], { umbralTibio: 40, umbralCaliente: 70 }, { ...senales, texto: 'sabotaje' }).score, 0);
  });

  it('sin palabras no suma nada: las señales que el negocio no define no alteran el puntaje', () => {
    const vacia: Criterio = { ...boda, terminos: [] };
    assert.equal(calcular([...base, vacia], { umbralTibio: 40, umbralCaliente: 70 }, { ...senales, texto: 'boda' }).score, 0);
  });
});

describe('el negocio crea, edita y quita señales sin código', () => {
  it('crear: entra al cálculo de inmediato y queda auditada; el lead cambia de temperatura y queda en su bitácora', async () => {
    const { cuentaId, ctx } = await cuentaConReglas();
    // aquí se prueba el puntaje; con la temperatura por señales el puntaje queda dentro del tramo de su temperatura.
    await pg.query(`UPDATE umbrales_scoring SET temperatura_por_senales = false WHERE cuenta_id = $1`, [cuentaId]);
    const id = await lead(cuentaId, 'quiero agendar para mi boda');
    const casos = scoring();
    await casos.recalcular(ctx);
    const antes = await pg.query<{ score: number; nivel: string }>(`SELECT score, nivel FROM lead_scores WHERE lead_id = $1`, [id]);

    const config = await casos.crearSenal(ctx, { nombre: '  Fecha   especial ', terminos: ['Boda', 'boda', ' grado '], peso: 40 });
    const senal = config.items.find(c => c.tipo === 'palabras_clave')!;
    assert.equal(senal.nombre, 'Fecha especial');
    assert.deepEqual(senal.terminos, ['boda', 'grado'], 'minúsculas, sin repetir');
    assert.match(senal.codigo, /^senal_[0-9a-f]{8}$/);

    const despues = await pg.query<{ score: number; nivel: string; detalle: { codigo: string; aporte: number }[] }>(
      `SELECT score, nivel, detalle FROM lead_scores WHERE lead_id = $1`,
      [id],
    );
    assert.ok(despues.rows[0]!.score > antes.rows[0]!.score, 'recalcula al crear');
    assert.ok(despues.rows[0]!.detalle.some(a => a.codigo === senal.codigo && a.aporte > 0), 'la explicación nombra la señal');

    const creada = await auditoria(cuentaId, 'scoring_senal_creada');
    assert.deepEqual(creada[0]!.despues, { codigo: senal.codigo, senal: 'Fecha especial', terminos: ['boda', 'grado'], peso: 40 });
    assert.equal(creada[0]!.antes, null);

    if (antes.rows[0]!.nivel !== despues.rows[0]!.nivel) {
      const bitacora = await auditoria(cuentaId, 'lead_temperatura_recalculada');
      assert.equal(bitacora.at(-1)!.recurso_id, id);
      assert.equal(bitacora.at(-1)!.antes.nivel, antes.rows[0]!.nivel);
      assert.equal(bitacora.at(-1)!.despues.nivel, despues.rows[0]!.nivel);
      assert.ok(!('valorEstimadoCop' in bitacora.at(-1)!.despues), 'la bitácora no lleva el valor estimado');
    }
  });

  it('editar y quitar: con lo de antes en la auditoría; los criterios de fábrica no se tocan por aquí', async () => {
    const { cuentaId, ctx } = await cuentaConReglas();
    const casos = scoring();
    const codigo = (await casos.crearSenal(ctx, { nombre: 'Viaje', terminos: 'viajo, vuelo', peso: 10 })).items.find(c => c.tipo === 'palabras_clave')!.codigo;

    const editada = await casos.editarSenal(ctx, codigo, { nombre: 'Viaje próximo', terminos: ['viajo'], peso: 0 });
    const fila = editada.items.find(c => c.codigo === codigo)!;
    assert.equal(fila.activo, false, 'peso 0 la apaga sin borrarla');
    assert.deepEqual((await auditoria(cuentaId, 'scoring_senal_editada'))[0]!.antes, { codigo, senal: 'Viaje', terminos: ['viajo', 'vuelo'], peso: 10 });

    await assert.rejects(casos.editarSenal(ctx, 'intencion', { nombre: 'Intención', terminos: ['x1'], peso: 5 }), ErrorNoEncontrado);
    await assert.rejects(casos.eliminarSenal(ctx, 'urgencia'), ErrorNoEncontrado);

    const sinElla = await casos.eliminarSenal(ctx, codigo);
    assert.ok(!sinElla.items.some(c => c.codigo === codigo));
    assert.equal((await auditoria(cuentaId, 'scoring_senal_eliminada'))[0]!.despues, null);
  });

  it('valida nombre, palabras y peso', async () => {
    const { ctx } = await cuentaConReglas();
    const casos = scoring();
    for (const cuerpo of [
      { nombre: 'ab', terminos: 'boda', peso: 10 },
      { nombre: 'Fecha', terminos: '', peso: 10 },
      { nombre: 'Fecha', terminos: ['b'], peso: 10 },
      { nombre: 'Fecha', terminos: Array.from({ length: 31 }, (_, i) => `palabra${i}`), peso: 10 },
      { nombre: 'Fecha', terminos: 'boda', peso: 101 },
      { nombre: 'Fecha', terminos: 'boda', peso: 2.5 },
    ]) {
      await assert.rejects(casos.crearSenal(ctx, cuerpo), ErrorValidacion, JSON.stringify(cuerpo));
    }
  });

  it('la base no admite una señal de palabras sin palabras (083)', async () => {
    const { cuentaId } = await cuentaConReglas();
    await assert.rejects(
      pg.query(
        `INSERT INTO criterios_scoring (id, cuenta_id, codigo, nombre, descripcion, tipo, peso) VALUES ($1,$2,'senal_vacia','Vacía','x','palabras_clave',10)`,
        [randomUUID(), cuentaId],
      ),
      /criterios_scoring_palabras_con_terminos/,
    );
  });
});

describe('la auditoría de la calificación lleva el valor anterior', () => {
  it('pesos y cortes: antes y después', async () => {
    const { cuentaId, ctx } = await cuentaConReglas();
    await scoring().configurar(ctx, {
      pesos: [{ codigo: 'ticket', peso: 5 }],
      umbrales: { umbralTibio: 30, umbralCaliente: 80, slaMinutos: 20 },
    });
    const [registro] = await auditoria(cuentaId, 'scoring_configurado');
    assert.deepEqual(registro!.antes, {
      pesos: [{ codigo: 'ticket', peso: 25, activo: true }],
      umbrales: { umbralTibio: 40, umbralCaliente: 70, slaMinutos: 30, temperatura: REGLAS_TEMPERATURA_POR_DEFECTO },
    });
    // sin decir nada de la temperatura por señales, se queda con lo que tenía (los valores de arranque).
    assert.deepEqual(registro!.despues.umbrales, { umbralTibio: 30, umbralCaliente: 80, slaMinutos: 20, temperatura: REGLAS_TEMPERATURA_POR_DEFECTO });
  });
});

//******************************************************//
//**** el negocio edita sus protocolos ****//
//******************************************************//

async function cuentaConProtocolos() {
  const cuentaId = await crearCuenta(pg);
  const usuarioId = await crearUsuario(pg, cuentaId, 'Coordinadora [EJEMPLO]', ['ADMIN']);
  const servicios = new Map<string, string>();
  for (const nombre of ['Servicio con mantenimiento', 'Servicio con dos controles [EJEMPLO]', 'Servicio con seis controles [EJEMPLO]']) {
    const id = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop)
       VALUES ($1,$2,$3,$4,'general','x',100)`,
      [id, cuentaId, `P-${id.slice(0, 8)}`, nombre],
    );
    servicios.set(nombre, id);
  }
  await sembrarProtocolos(baseConTransaccion(pg) as never, cuentaId);
  return { cuentaId, usuarioId, servicios, ctx: contextoDe(cuentaId, usuarioId, 'admin') };
}

function edicion(protocolo: Awaited<ReturnType<CasosProtocolos['listar']>>['items'][number], cambios: Record<string, unknown> = {}) {
  return {
    nombre: protocolo.nombre,
    descripcion: protocolo.descripcion,
    servicioId: protocolo.servicioId,
    confirmadoPorNegocio: protocolo.confirmadoPorNegocio,
    hitos: protocolo.hitos.map(({ nombre, tipo, diasDesdeServicio, ventanaDias, pideFoto, guiaMensaje }) => ({
      nombre,
      tipo,
      diasDesdeServicio,
      ventanaDias,
      pideFoto,
      guiaMensaje,
    })),
    ...cambios,
  };
}

describe('protocolos editables sin código', () => {
  it('el listado trae el servicio que abre cada uno, la guía de cada paso y el catálogo para enlazar', async () => {
    const { ctx, servicios } = await cuentaConProtocolos();
    const lista = await protocolos().listar(ctx);
    assert.deepEqual(
      lista.items.map(p => p.codigo).sort(),
      ['calendario_largo', 'controles', 'dos_controles', 'mantenimiento', 'renovacion', CODIGO_SEGUIMIENTO_GENERAL],
    );
    const plan = lista.items.find(p => p.codigo === 'mantenimiento')!;
    assert.equal(plan.servicioId, servicios.get('Servicio con mantenimiento'));
    assert.ok(plan.hitos.every(h => typeof h.guiaMensaje === 'string'));
    assert.equal(lista.servicios.length, 3);
  });

  it('enlazar el avanzado a un servicio y confirmarlo no crea versión; las marcas siguientes lo abren', async () => {
    const { cuentaId, usuarioId, ctx, servicios } = await cuentaConProtocolos();
    const casos = protocolos();
    const avanzado = (await casos.listar(ctx)).items.find(p => p.codigo === 'dos_controles')!;
    const guardado = await casos.guardar(ctx, avanzado.id, edicion(avanzado, { servicioId: servicios.get('Servicio con dos controles [EJEMPLO]'), confirmadoPorNegocio: true }));
    assert.equal(guardado.id, avanzado.id);
    assert.equal(guardado.version, 1);
    assert.equal(guardado.confirmadoPorNegocio, true);
    assert.equal(guardado.servicioNombre, 'Servicio con dos controles [EJEMPLO]');
    const [registro] = await auditoria(cuentaId, 'protocolo_editado');
    assert.equal(registro!.antes.servicioId, null);
    assert.equal(registro!.despues.versionNueva, false);

    // Una marca de ese servicio ya abre el protocolo de avanzado.
    const clienteId = await crearCliente(pg, cuentaId);
    const profesionalId = await crearProfesional(pg, cuentaId);
    const ordenId = randomUUID();
    const itemId = randomUUID();
    await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en) VALUES ($1,$2,$3,$4,'emitida',now())`, [
      ordenId,
      cuentaId,
      clienteId,
      profesionalId,
    ]);
    await pg.query(
      `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop, ejecutado, ejecutado_en, ejecutado_por)
       VALUES ($1,$2,$3,'Sesión',100,true,now(),$4)`,
      [itemId, ordenId, servicios.get('Servicio con dos controles [EJEMPLO]'), usuarioId],
    );
    const db = baseConTransaccion(pg);
    const resultado = await instanciarPorItemEjecutado(db as never, new Auditor(db as never), {
      cuentaId,
      itemId,
      actorId: usuarioId,
      solicitudId: randomUUID(),
      origen: 'item_ejecutado',
    });
    assert.deepEqual(resultado.protocolos.map(p => [p.codigo, p.resultado]), [['dos_controles', 'creada']]);
  });

  it('cambiar los pasos crea la versión 2; la 1 queda inactiva y lo ya iniciado no se mueve', async () => {
    const { cuentaId, ctx } = await cuentaConProtocolos();
    const casos = protocolos();
    const plan = (await casos.listar(ctx)).items.find(p => p.codigo === 'mantenimiento')!;
    const clienteId = await crearCliente(pg, cuentaId);
    const enCurso = await casos.instanciar(ctx, { protocoloId: plan.id, clienteId, ejecutadoEn: new Date().toISOString() });
    const fechasAntes = (await pg.query<{ objetivo_en: Date }>(`SELECT objetivo_en FROM tareas_protocolo WHERE instancia_id = $1 ORDER BY objetivo_en`, [enCurso.instanciaId])).rows;

    const cuerpo = edicion(plan);
    cuerpo.hitos = cuerpo.hitos.filter(h => h.tipo !== 'reactivacion');
    // Un paso nuevo, escrito al final pero anterior en el calendario: se guarda en su orden.
    cuerpo.hitos.push({ nombre: 'Revisión de la foto', tipo: 'seguimiento', diasDesdeServicio: 5, ventanaDias: 0, pideFoto: true, guiaMensaje: '' });
    const v2 = await casos.guardar(ctx, plan.id, cuerpo);
    assert.notEqual(v2.id, plan.id);
    assert.equal(v2.version, 2);
    assert.deepEqual(v2.hitos.map(h => h.diasDesdeServicio), [1, 2, 3, 5, 21]);
    assert.match(v2.fuente, /Editado por el negocio/);
    const v1 = await pg.query<{ activo: boolean }>(`SELECT activo FROM protocolos WHERE id = $1`, [plan.id]);
    assert.equal(v1.rows[0]!.activo, false);
    const fechasDespues = (await pg.query<{ objetivo_en: Date }>(`SELECT objetivo_en FROM tareas_protocolo WHERE instancia_id = $1 ORDER BY objetivo_en`, [enCurso.instanciaId])).rows;
    assert.deepEqual(fechasDespues, fechasAntes, 'el flujo en curso sigue con su versión');

    // Guardar otra vez sobre la versión 1 (otra pestaña abierta): no se pisa la 2.
    await assert.rejects(casos.guardar(ctx, plan.id, edicion(plan)), ErrorNoEncontrado);
    const [registro] = await auditoria(cuentaId, 'protocolo_editado');
    assert.equal(registro!.antes.version, 1);
    assert.equal(registro!.despues.version, 2);
    assert.equal(registro!.despues.versionNueva, true);
    // Plan: días 1-3, control a los 21 días y avisos en los meses 4, 8, 12 y 16.
    assert.equal(registro!.antes.hitos.length, 8);
  });

  it('valida lo que se guarda y no enlaza un servicio de otra cuenta', async () => {
    const { ctx } = await cuentaConProtocolos();
    const otra = await cuentaConProtocolos();
    const casos = protocolos();
    const plan = (await casos.listar(ctx)).items.find(p => p.codigo === 'mantenimiento')!;
    const malo = (cambios: Record<string, unknown>) => casos.guardar(ctx, plan.id, edicion(plan, cambios));
    await assert.rejects(malo({ nombre: 'x' }), ErrorValidacion);
    await assert.rejects(malo({ confirmadoPorNegocio: 'si' }), ErrorValidacion);
    await assert.rejects(malo({ hitos: [] }), ErrorValidacion);
    await assert.rejects(malo({ hitos: [{ nombre: 'Paso', tipo: 'venta', diasDesdeServicio: 1, ventanaDias: 0, pideFoto: false }] }), ErrorValidacion);
    await assert.rejects(malo({ hitos: [{ nombre: 'Paso', tipo: 'control', diasDesdeServicio: -1, ventanaDias: 0, pideFoto: false }] }), ErrorValidacion);
    await assert.rejects(malo({ servicioId: otra.servicios.get('Servicio con seis controles [EJEMPLO]') }), ErrorValidacion);
    await assert.rejects(casos.guardar(otra.ctx, plan.id, edicion(plan)), ErrorNoEncontrado, 'el protocolo de otra cuenta no existe para ella');
    await assert.rejects(casos.guardar(ctx, 'no-es-un-id', edicion(plan)), ErrorNoEncontrado);
  });

  it('dos ediciones a la vez de los pasos: la segunda no crea otra versión sobre la misma', async () => {
    const { ctx } = await cuentaConProtocolos();
    const casos = protocolos();
    const acido = (await casos.listar(ctx)).items.find(p => p.codigo === 'renovacion')!;
    const a = edicion(acido);
    a.hitos[a.hitos.length - 1]!.diasDesdeServicio = 310;
    const b = edicion(acido);
    b.hitos[b.hitos.length - 1]!.diasDesdeServicio = 320;
    const resultados = await Promise.allSettled([casos.guardar(ctx, acido.id, a), casos.guardar(ctx, acido.id, b)]);
    assert.equal(resultados.filter(r => r.status === 'fulfilled').length, 1);
    const fallo = resultados.find(r => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(fallo.reason instanceof ErrorReglaNegocio || fallo.reason instanceof ErrorNoEncontrado);
  });
});

describe('servicio sin protocolo: la vuelta de recuperación abre el seguimiento general', () => {
  it('un ítem sin protocolo propio que no se abrió al marcar lo recupera la vuelta, una sola vez', async () => {
    const antes = process.env[INTERRUPTOR_P4_AUTOMATICO];
    process.env[INTERRUPTOR_P4_AUTOMATICO] = 'encendido';
    try {
      const { cuentaId, usuarioId, servicios } = await cuentaConProtocolos();
      const clienteId = await crearCliente(pg, cuentaId);
      const profesionalId = await crearProfesional(pg, cuentaId);
      const ordenId = randomUUID();
      await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en) VALUES ($1,$2,$3,$4,'emitida',now())`, [
        ordenId,
        cuentaId,
        clienteId,
        profesionalId,
      ]);
      // Dos ítems sin protocolo, marcados hoy con el interruptor apagado (sin instancia).
      for (let i = 0; i < 2; i += 1) {
        await pg.query(
          `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop, ejecutado, ejecutado_en, ejecutado_por)
           VALUES ($1,$2,$3,'Sesión',100,true,now(),$4)`,
          [randomUUID(), ordenId, servicios.get('Servicio con seis controles [EJEMPLO]'), usuarioId],
        );
      }
      const db = baseConTransaccion(pg);
      const auditor = new Auditor(db as never);
      const vuelta = new TrabajosProtocolos(db as never, auditor, entrada => instanciarPorItemEjecutado(db as never, auditor, entrada));
      const primera = await vuelta.vuelta(new Date());
      assert.equal(primera.recuperadas, 1, 'un solo seguimiento general para el cliente ese día');
      const segunda = await vuelta.vuelta(new Date());
      assert.equal(segunda.recuperadas, 0, 'repetir la vuelta no abre otro');
      const abiertas = await pg.query<{ codigo: string }>(
        `SELECT p.codigo FROM instancias_protocolo i JOIN protocolos p ON p.id = i.protocolo_id WHERE i.cliente_id = $1`,
        [clienteId],
      );
      assert.deepEqual(abiertas.rows.map(f => f.codigo), [CODIGO_SEGUIMIENTO_GENERAL]);
    } finally {
      if (antes === undefined) delete process.env[INTERRUPTOR_P4_AUTOMATICO];
      else process.env[INTERRUPTOR_P4_AUTOMATICO] = antes;
    }
  });
});

describe('083 · sobre una cuenta que ya existía', () => {

});
