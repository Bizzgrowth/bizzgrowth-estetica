import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { ACCIONES_RESERVADAS, MATRIZ_ROLES, RolAdmin, RolOwner, ROLES_NEGOCIO } from '../../contratos/src/index';
import { CasosAnonimizarCliente, DATO_RETIRADO, quitarIdentificadores } from '../src/modulos/crm/anonimizar-cliente';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Anonimizar cliente» (183, `cliente:anonimizar`): quien pide que se borren sus datos y tiene pagos u órdenes queda sin
 * datos personales; sus pagos, órdenes y citas se conservan sin ellos; lo comercial se borra; en Chatwoot se borran sus
 * contactos; la auditoría guarda quién, cuándo y el motivo, sin sus datos. Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let ctx: ReturnType<typeof contextoDe>;
let profesionalId: string;

/** Chatwoot de mentira: lo que se busca, lo que se borra y lo que falla. */
function chatwootFalso(opciones: { contactos?: Record<string, number[]>; fallaBorrar?: number[]; fallaBuscar?: boolean } = {}) {
  const registro = { buscados: [] as string[], borrados: [] as number[], vaciados: [] as number[] };
  return {
    registro,
    configurada: () => true,
    buscarContactos: async (q: string) => {
      registro.buscados.push(q);
      if (opciones.fallaBuscar) throw new Error('Chatwoot no respondió');
      return (opciones.contactos?.[q] ?? []).map(id => ({ id, telefono: q.startsWith('+') ? q : null, correo: q.includes('@') ? q : null }));
    },
    borrarContacto: async (id: number) => {
      if (opciones.fallaBorrar?.includes(id)) throw new Error('Chatwoot respondió 500');
      registro.borrados.push(id);
    },
    vaciarContacto: async (id: number) => {
      registro.vaciados.push(id);
    },
  };
}

const casos = (chatwoot: ReturnType<typeof chatwootFalso> | null = null, conversaciones: unknown[] = []) => {
  const db = baseConTransaccion(pg);
  return new CasosAnonimizarCliente(db as never, cifradorTransparente as never, new Auditor(db as never), chatwoot as never, { todas: () => conversaciones } as never);
};
const crm = () => {
  const db = baseConTransaccion(pg);
  return new CasosCrm(db as never, cifradorTransparente as never, { hash: (t: string) => t } as never, new Auditor(db as never));
};
const EN_DIAS = (dias: number) => new Date(Date.now() + dias * 86_400_000).toISOString();
const uno = async <F = Record<string, any>>(sql: string, valores: unknown[] = []) => (await pg.query<F>(sql, valores)).rows[0]!;
const cuantos = async (sql: string, valores: unknown[]) => (await pg.query<{ n: number }>(sql, valores)).rows[0]!.n;

/** Un cliente con sus datos buscables por teléfono y documento (el sellador de la prueba no cifra). */
async function clienteConDatos(telefono: string, documento: string): Promise<string> {
  const id = await crearCliente(pg, cuentaId, {
    nombres: 'María José',
    primerApellido: 'Pérez',
    segundoApellido: 'Gómez',
    documento,
    telefono,
    email: 'mariajose.inventada@ejemplo.invalid',
    direccion: 'Calle 00 # 00-00 [EJEMPLO]',
    fechaNacimiento: '1990-01-01',
    sexoGenero: 'femenino',
  });
  await pg.query(`UPDATE clientes SET telefono_hash = $2, documento_hash = $3, notas_comerciales = 'Prefiere la tarde', celular_contacto_cifrado = '+573110000001' WHERE id = $1`, [id, telefono, documento]);
  return id;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión inventada', ['ADMIN']));
  profesionalId = await crearProfesional(pg, cuentaId);
});

after(async () => {
  await pg?.close();
});

describe('183 · permiso', () => {
  it('es una acción reservada de Clientes: Gestión del negocio y Dirección, no Administración ni otro rol', async () => {
    assert.equal(ACCIONES_RESERVADAS['cliente:anonimizar'], 'cliente:leer');
    assert.deepEqual(ROLES_NEGOCIO.filter(rol => MATRIZ_ROLES[rol]['cliente:anonimizar']), ['ADMIN']);
    assert.equal(new RolOwner().puede('cliente:anonimizar'), true);
    assert.equal(new RolAdmin().puede('cliente:anonimizar'), false);
    const enBase = await pg.query<{ codigo: string }>(
      `SELECT r.codigo FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = 'cliente:anonimizar' ORDER BY 1`,
    );
    assert.deepEqual(enBase.rows.map(f => f.codigo), ['ADMIN']);
  });
});

describe('quitar sus datos de un texto que se conserva', () => {
  it('quita nombres sin importar tildes ni mayúsculas, teléfonos con o sin indicativo y separadores, documento y correo', () => {
    const ids = ['María José', 'Pérez', '+573001234567', '1000000001', 'ana@ejemplo.invalid'];
    assert.equal(
      quitarIdentificadores('Anticipo de MARIA jose perez, cel 300 123 4567, CC 1.000.000.001, ana@ejemplo.invalid', ids),
      `Anticipo de ${DATO_RETIRADO} ${DATO_RETIRADO} ${DATO_RETIRADO}, cel ${DATO_RETIRADO}, CC ${DATO_RETIRADO}, ${DATO_RETIRADO}`,
    );
    assert.equal(quitarIdentificadores('Servicio de ejemplo, tercio superior', ids), 'Servicio de ejemplo, tercio superior', 'lo que no es de ella queda igual');
    assert.equal(quitarIdentificadores('Mariana', ['María']), 'Mariana', 'solo palabras enteras');
    assert.equal(quitarIdentificadores(null, ids), null);
  });
});

describe('anonimizar un cliente con pagos y órdenes', () => {
  it('deja la ficha sin datos, conserva pagos, órdenes y citas sin ellos, borra lo comercial y sus contactos de Chatwoot', async () => {
    const id = await clienteConDatos('+573001234567', '1000000001');
    // Su lead convertido, con otro celular y una identidad de Chatwoot.
    const leadId = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id, email_cifrado)
       VALUES ($1, $2, 'María José Pérez', 'chatwoot:77', 'hash-lead-inventado', 'whatsapp', 'convertido', $3, 'otro.inventado@ejemplo.invalid')`,
      [leadId, cuentaId, id],
    );
    await pg.query(`INSERT INTO leads_identidades (cuenta_id, identidad_hash, lead_id, origen) VALUES ($1, 'hash-ig-inventado', $2, 'chatwoot')`, [cuentaId, leadId]);
    const pagoId = randomUUID();
    await pg.query(`INSERT INTO pagos (id, cuenta_id, cliente_id, concepto, monto_cop) VALUES ($1, $2, $3, 'Anticipo de María Pérez', 150000)`, [pagoId, cuentaId, id]);
    await pg.query(
      `INSERT INTO comprobantes (id, pago_id, nombre_archivo, tipo_mime, hash_contenido, ruta_almacenamiento) VALUES ($1, $2, 'transferencia maria perez.JPG', 'image/jpeg', 'abc', '')`,
      [randomUUID(), pagoId],
    );
    const ordenId = randomUUID();
    await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, estado, notas) VALUES ($1, $2, $3, 'borrador', 'Llamar a María al 3001234567')`, [ordenId, cuentaId, id]);
    await pg.query(`INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, cantidad) VALUES ($1, $2, $3, 'Plan para María José', 1)`, [
      randomUUID(),
      ordenId,
      await crearServicio(pg, cuentaId, 'Plan inventada'),
    ]);
    const citaId = await crearCitaDirecta(pg, { cuentaId, clienteId: id, profesionalId, inicio: EN_DIAS(-10), estado: 'asistio' });
    await pg.query(`UPDATE citas SET motivo = 'Asesoría de María' WHERE id = $1`, [citaId]);
    await pg.query(`INSERT INTO tareas_contacto (id, cuenta_id, cliente_id, titulo, fecha, origen, estado) VALUES ($1, $2, $3, 'Llamar', current_date, 'manual', 'pendiente')`, [randomUUID(), cuentaId, id]);
    await pg.query(`INSERT INTO interacciones (id, cuenta_id, cliente_id, tipo, resultado, nota) VALUES ($1, $2, $3, 'llamada_saliente', 'contesto', 'Habló María')`, [randomUUID(), cuentaId, id]);
    await pg.query(`INSERT INTO ficha_ia_campos (cuenta_id, persona_tipo, persona_id, campo, valor_cifrado, fuente) VALUES ($1, 'cliente', $2, 'ocupacion', 'Docente', 'agente')`, [cuentaId, id]);

    const chatwoot = chatwootFalso({ contactos: { '+573001234567': [11], '+573110000001': [12], 'mariajose.inventada@ejemplo.invalid': [11] }, fallaBorrar: [12] });
    const conversacionPorFicha = { contactoId: 55, identidadHash: null, ficha: { tipo: 'lead', id: leadId.toUpperCase() } };
    const conversacionPorIdentidad = { contactoId: 56, identidadHash: 'hash-ig-inventado', ficha: null };
    const ajena = { contactoId: 99, identidadHash: 'otro', ficha: null };

    const previa = await casos(chatwoot).vistaPrevia(ctx, id);
    assert.equal(previa.bloqueo, null);
    assert.deepEqual(previa.conserva, { pagos: 1, comprobantes: 1, ordenes: 1, citas: 1, documentosReservados: 0 });
    assert.deepEqual(previa.borra, { leads: 1, documentos: 0, cotizaciones: 0, seguimientos: 2 });

    const r = await casos(chatwoot, [conversacionPorFicha, conversacionPorIdentidad, ajena]).anonimizar(ctx, id, {
      motivo: 'María José Pérez lo pidió por WhatsApp desde el 3001234567',
      confirmacion: ' anonimizar ',
    });

    // Chatwoot: los de su teléfono, su correo, su identidad «chatwoot:77» y sus conversaciones; el ajeno no.
    assert.deepEqual(chatwoot.registro.borrados.sort((a, b) => a - b), [11, 55, 56, 77]);
    assert.deepEqual(chatwoot.registro.vaciados, [12], 'el que no se pudo borrar, al menos sin nombre, teléfono ni correo');
    assert.deepEqual(r.chatwoot, { conectado: true, borrados: 4, pendientes: [12] });
    assert.deepEqual(r.anonimizacion.chatwootPendientes, [12]);

    const ficha = await uno(`SELECT * FROM clientes WHERE id = $1`, [id]);
    assert.equal(ficha.nombres_cifrado, 'Cliente');
    assert.equal(ficha.primer_apellido_cifrado, 'anonimizada');
    for (const columna of ['segundo_apellido_cifrado', 'tipo_documento', 'documento_cifrado', 'documento_hash', 'email_cifrado', 'fecha_nacimiento', 'sexo_genero', 'direccion_cifrado', 'notas_comerciales', 'celular_contacto_cifrado']) {
      assert.equal(ficha[columna], null, columna);
    }
    assert.equal(ficha.telefono_cifrado, '');
    assert.match(ficha.telefono_hash, /^anon:[0-9a-f]{32}$/);
    assert.equal(ficha.estado, 'no_contactar');
    assert.ok(ficha.anonimizada_en);
    assert.deepEqual(ficha.anonimizada_chatwoot_pendiente.map(Number), [12]);

    // Lo que se conserva, sin sus datos.
    const pago = await uno(`SELECT concepto, monto_cop, cliente_id FROM pagos WHERE id = $1`, [pagoId]);
    assert.deepEqual(pago, { concepto: `Anticipo de ${DATO_RETIRADO} ${DATO_RETIRADO}`, monto_cop: 150000, cliente_id: id });
    assert.equal((await uno(`SELECT nombre_archivo FROM comprobantes WHERE pago_id = $1`, [pagoId])).nombre_archivo, 'comprobante.JPG');
    assert.equal((await uno(`SELECT notas FROM ordenes_servicio WHERE id = $1`, [ordenId])).notas, null);
    assert.equal((await uno(`SELECT descripcion FROM items_orden WHERE orden_id = $1`, [ordenId])).descripcion, `Plan para ${DATO_RETIRADO} ${DATO_RETIRADO}`);
    assert.deepEqual(await uno(`SELECT motivo, estado FROM citas WHERE id = $1`, [citaId]), {
      motivo: `Asesoría de ${DATO_RETIRADO}`,
      estado: 'asistio',
    });

    // Lo comercial, borrado.
    assert.equal(await cuantos(`SELECT count(*)::int AS n FROM leads WHERE id = $1`, [leadId]), 0);
    assert.equal(await cuantos(`SELECT count(*)::int AS n FROM leads_identidades WHERE lead_id = $1`, [leadId]), 0);
    assert.equal(await cuantos(`SELECT count(*)::int AS n FROM tareas_contacto WHERE cliente_id = $1`, [id]), 0);
    assert.equal(await cuantos(`SELECT count(*)::int AS n FROM interacciones WHERE cliente_id = $1`, [id]), 0);
    assert.equal(await cuantos(`SELECT count(*)::int AS n FROM ficha_ia_campos WHERE persona_id = $1`, [id]), 0);

    // La auditoría: quién, cuándo y por qué, sin sus datos.
    const [registro] = await auditoriaDe(pg, 'cliente_anonimizado');
    assert.equal(registro!.recurso_id, id);
    assert.equal(registro!.actor_id, ctx.actor.id);
    assert.equal(registro!.despues.motivo, `${DATO_RETIRADO} ${DATO_RETIRADO} ${DATO_RETIRADO} lo pidió por WhatsApp desde el ${DATO_RETIRADO}`);
    const texto = JSON.stringify(registro);
    for (const dato of ['María', 'Pérez', '3001234567', '1000000001', 'ejemplo.invalid']) assert.ok(!texto.includes(dato), `la auditoría no guarda «${dato}»`);

    // Ya no la encuentra nadie por sus datos, y la ficha no se edita.
    assert.deepEqual((await crm().listarClientes(ctx, '3001234567', undefined)).items, []);
    assert.deepEqual((await crm().listarClientes(ctx, '1000000001', undefined)).items, []);
    assert.deepEqual((await crm().listarClientes(ctx, 'maria jose', undefined)).items, []);
    const vista = await crm().obtenerCliente(ctx, id);
    assert.equal(`${vista.nombres} ${vista.primerApellido}`, 'Cliente anonimizada');
    assert.deepEqual(vista.anonimizacion?.chatwootPendientes, [12]);
    await assert.rejects(crm().actualizarCliente(ctx, id, { nombres: 'Otra' }), (e: unknown) => e instanceof ErrorConflicto && /anonimizada/.test(e.message));
    await assert.rejects(casos(chatwoot).anonimizar(ctx, id, { motivo: 'Otra vez, por error', confirmacion: 'ANONIMIZAR' }), ErrorConflicto);

    // Reintentar en Chatwoot: el pendiente ya se puede borrar.
    const reintento = await casos(chatwootFalso()).reintentarChatwoot(ctx, id);
    assert.deepEqual(reintento.chatwoot, { conectado: true, borrados: 1, pendientes: [] });
    assert.deepEqual((await uno(`SELECT anonimizada_chatwoot_pendiente FROM clientes WHERE id = $1`, [id])).anonimizada_chatwoot_pendiente, []);
  });
});

describe('cuándo no se anonimiza (y no se cambia nada)', () => {
  it('sin motivo o sin la palabra: 422 con cada campo', async () => {
    const id = await clienteConDatos('+573002223344', '5566778899');
    await assert.rejects(casos(chatwootFalso()).anonimizar(ctx, id, { motivo: 'corto', confirmacion: 'borrar' }), (e: unknown) => {
      assert.ok(e instanceof ErrorValidacion);
      assert.deepEqual(e.detalles.map(d => d.campo), ['motivo', 'confirmacion']);
      return true;
    });
    assert.equal((await uno(`SELECT nombres_cifrado FROM clientes WHERE id = $1`, [id])).nombres_cifrado, 'María José');
  });

  it('con una cita por venir: lo dice y pide cancelarla primero', async () => {
    const id = await clienteConDatos('+573003334455', '6677889900');
    await crearCitaDirecta(pg, { cuentaId, clienteId: id, profesionalId, inicio: EN_DIAS(5), estado: 'confirmada_local' });
    const previa = await casos(chatwootFalso()).vistaPrevia(ctx, id);
    assert.match(previa.bloqueo ?? '', /^Tiene 1 cita por venir\. Cancélala en la Agenda/);
    await assert.rejects(casos(chatwootFalso()).anonimizar(ctx, id, { motivo: 'Lo pidió por correo', confirmacion: 'ANONIMIZAR' }), ErrorReglaNegocio);
    assert.equal((await uno(`SELECT anonimizada_en FROM clientes WHERE id = $1`, [id])).anonimizada_en, null);
  });

  it('si Chatwoot está conectado y no responde: no cambia nada, porque después ya no se la podría buscar', async () => {
    const id = await clienteConDatos('+573004445566', '7788990011');
    await assert.rejects(
      casos(chatwootFalso({ fallaBuscar: true })).anonimizar(ctx, id, { motivo: 'Lo pidió por correo', confirmacion: 'ANONIMIZAR' }),
      (e: unknown) => e instanceof ErrorConflicto && /No se cambió nada/.test(e.message),
    );
    assert.equal((await uno(`SELECT documento_cifrado FROM clientes WHERE id = $1`, [id])).documento_cifrado, '7788990011');
  });
});
