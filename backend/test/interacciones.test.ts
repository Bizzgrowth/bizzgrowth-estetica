import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol } from '../../contratos/src/index';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosConfirmaciones } from '../src/modulos/agenda/casos-confirmaciones';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorValidacion } from '../src/nucleo/errores-http';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearLead,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (opción por defecto, decidida, con el ajuste de la
 * auditoría independiente): las gestiones manuales del contact center
 * se registran en `interacciones`, se ven en la ficha 360, cuentan para el SLA
 * de primera respuesta y, si se ligan a una cita, se ven en esa
 * cita; NUNCA tocan el contador que libera el cupo. Las
 * citas guardan quién las creó y por qué canal. Con PostgreSQL real (PGlite)
 * y las migraciones del migrador.
 */

let pg: PGlite;

function crm(): CasosCrm {
  const db = baseConTransaccion(pg);
  return new CasosCrm(db as never, cifradorTransparente as never, { hash: (t: string) => t } as never, new Auditor(db as never));
}

function agenda(): CasosAgenda {
  const db = baseConTransaccion(pg);
  return new CasosAgenda(db as never, new Auditor(db as never), cifradorTransparente as never);
}

/** Recordatorios con una mensajería falsa que solo anota a quién escribió. */
const enviados: string[] = [];
function confirmaciones(): CasosConfirmaciones {
  const db = baseConTransaccion(pg);
  const mensajeria = {
    enviar: async (mensaje: { referencia: string }) => {
      enviados.push(mensaje.referencia);
      return { idExterno: randomUUID() };
    },
  };
  return new CasosConfirmaciones(db as never, cifradorTransparente as never, new Auditor(db as never), mensajeria as never);
}

async function filaCita(id: string) {
  const resultado = await pg.query<{ estado: string; intentos_confirmacion: number }>(
    `SELECT estado, intentos_confirmacion FROM citas WHERE id = $1`,
    [id],
  );
  return resultado.rows[0];
}

/** La cita como la ve el panel (CitaVista), con sus contadores de llamadas. */
async function citaVista(ctx: ReturnType<typeof contextoDe>, id: string) {
  const lista = await agenda().listarCitas(ctx, new Date(Date.now() - 30 * 86_400_000).toISOString(), new Date(Date.now() + 60 * 86_400_000).toISOString());
  const cita = lista.items.find(c => c.id === id);
  if (!cita) throw new Error('la cita no está en la agenda');
  return cita;
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const asesoraId = await crearUsuario(pg, cuentaId, 'Paola Asesora', ['ASESOR']);
  const profesionalId = await crearProfesional(pg, cuentaId);
  const clienteId = await crearCliente(pg, cuentaId);
  // La asesora tiene Clientes y Agenda con «lo suyo»: el cliente es suya porque ella la creó.
  await pg.query(`UPDATE clientes SET creado_por = $1 WHERE id = $2`, [asesoraId, clienteId]);
  return { cuentaId, asesoraId, profesionalId, clienteId, ctx: contextoDe(cuentaId, asesoraId, 'user', 'Paola Asesora') };
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('registrar una gestión manual en la ficha', () => {
  it('guarda tipo, resultado, nota, quién y cuándo, y la ficha 360 la muestra con el nombre de quien la registró', async () => {
    const { ctx, clienteId, asesoraId } = await escenario();

    const creada = await crm().registrarInteraccion(ctx, 'cliente', clienteId, {
      tipo: 'llamada_entrante',
      resultado: 'contesto',
      nota: '  Pregunta por la asesoría del jueves  ',
    });

    assert.equal(creada.tipo, 'llamada_entrante');
    assert.equal(creada.resultado, 'contesto');
    assert.equal(creada.nota, 'Pregunta por la asesoría del jueves');
    assert.equal(creada.creadaPor, asesoraId);
    assert.equal(creada.creadaPorNombre, 'Paola Asesora');
    assert.equal(creada.clienteId, clienteId);
    assert.equal(creada.leadId, null);
    assert.ok(Math.abs(Date.parse(creada.creadoEn) - Date.now()) < 60_000);

    const ficha = await crm().listarInteracciones(ctx, 'cliente', clienteId);
    assert.deepEqual(ficha.items.map(i => i.id), [creada.id]);
  });

  it('queda en auditoría como el resto de escrituras, sin la nota (puede llevar datos de la persona)', async () => {
    const { ctx, clienteId, asesoraId } = await escenario();

    const creada = await crm().registrarInteraccion(ctx, 'cliente', clienteId, {
      tipo: 'llamada_saliente',
      resultado: 'agendo',
      nota: 'Cédula 1000000001',
    });

    const eventos = (await auditoriaDe(pg, 'interaccion_registrada')).filter(e => e.recurso_id === clienteId);
    assert.equal(eventos.length, 1);
    assert.equal(eventos[0]?.actor_id, asesoraId);
    assert.equal(eventos[0]?.despues.interaccionId, creada.id);
    assert.equal(eventos[0]?.despues.resultado, 'agendo');
    assert.equal(eventos[0]?.despues.conNota, true);
    assert.ok(!JSON.stringify(eventos[0]).includes('1000000001'), 'la nota no puede ir a auditoría');
  });

  it('rechaza tipo o resultado fuera de  y notas largas', async () => {
    const { ctx, clienteId } = await escenario();
    for (const cuerpo of [
      { tipo: 'whatsapp', resultado: 'contesto' },
      { tipo: 'llamada_saliente', resultado: 'buzon' },
      { tipo: 'llamada_saliente' },
      { tipo: 'llamada_saliente', resultado: 'contesto', nota: 'x'.repeat(301) },
    ]) {
      await assert.rejects(crm().registrarInteraccion(ctx, 'cliente', clienteId, cuerpo), ErrorValidacion, JSON.stringify(cuerpo));
    }
    const ficha = await crm().listarInteracciones(ctx, 'cliente', clienteId);
    assert.equal(ficha.items.length, 0);
  });

  it('no deja registrar ni leer gestiones de una persona de otra cuenta, y no escribe nada', async () => {
    const { ctx } = await escenario();
    const otra = await crearCuenta(pg);
    const ajeno = await crearCliente(pg, otra);
    const leadAjeno = await crearLead(pg, otra);
    const gestionesAjenas = async () =>
      (await pg.query(`SELECT id FROM interacciones WHERE cliente_id = $1 OR lead_id = $2`, [ajeno, leadAjeno])).rows.length;

    await assert.rejects(
      crm().registrarInteraccion(ctx, 'cliente', ajeno, { tipo: 'llamada_saliente', resultado: 'contesto' }),
      ErrorNoEncontrado,
    );
    await assert.rejects(
      crm().registrarInteraccion(ctx, 'lead', leadAjeno, { tipo: 'llamada_saliente', resultado: 'contesto' }),
      ErrorNoEncontrado,
    );
    await assert.rejects(crm().listarInteracciones(ctx, 'cliente', ajeno), ErrorNoEncontrado);
    await assert.rejects(crm().listarInteracciones(ctx, 'lead', 'no-es-un-uuid'), ErrorNoEncontrado);
    assert.equal(await gestionesAjenas(), 0, 'no puede quedar una gestión colgada de una persona de otra cuenta');
  });

  it('una persona, un historial: la ficha del cliente trae las llamadas que se le hicieron como lead', async () => {
    const { ctx, cuentaId, clienteId } = await escenario();
    const leadId = await crearLead(pg, cuentaId, clienteId);

    const comoLead = await crm().registrarInteraccion(ctx, 'lead', leadId, { tipo: 'llamada_saliente', resultado: 'no_contesto' });
    const comoCliente = await crm().registrarInteraccion(ctx, 'cliente', clienteId, { tipo: 'llamada_entrante', resultado: 'contesto' });

    const fichaCliente = await crm().listarInteracciones(ctx, 'cliente', clienteId);
    assert.deepEqual(new Set(fichaCliente.items.map(i => i.id)), new Set([comoLead.id, comoCliente.id]));
    const fichaLead = await crm().listarInteracciones(ctx, 'lead', leadId);
    assert.deepEqual(new Set(fichaLead.items.map(i => i.id)), new Set([comoLead.id, comoCliente.id]));
  });

  it('las gestiones se van con la persona (supresión) y sobreviven a que se elimine quien las registró', async () => {
    const { ctx, cuentaId, clienteId } = await escenario();
    await crm().registrarInteraccion(ctx, 'cliente', clienteId, { tipo: 'llamada_saliente', resultado: 'contesto' });

    const otraAsesora = await crearUsuario(pg, cuentaId, 'Temporal', ['ASESOR']);
    const otroCliente = await crearCliente(pg, cuentaId, { telefono: '+573005556677' });
    await pg.query(`UPDATE clientes SET creado_por = $1 WHERE id = $2`, [otraAsesora, otroCliente]);
    await crm().registrarInteraccion(contextoDe(cuentaId, otraAsesora), 'cliente', otroCliente, {
      tipo: 'llamada_entrante',
      resultado: 'contesto',
    });
    await pg.query(`DELETE FROM usuarios WHERE id = $1`, [otraAsesora]);
    // El cliente ya no es de nadie: la lee quien tiene Clientes de todos.
    const recepcion = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Recepción', ['RECEPCION']));
    const sinAutora = await crm().listarInteracciones(recepcion, 'cliente', otroCliente);
    assert.equal(sinAutora.items.length, 1);
    assert.equal(sinAutora.items[0]?.creadaPor, null);

    await crm().eliminarCliente(ctx, clienteId);
    const restantes = await pg.query(`SELECT id FROM interacciones WHERE cliente_id = $1`, [clienteId]);
    assert.equal(restantes.rows.length, 0);
  });
});

describe('las gestiones cuentan en el SLA y en la cita, sin liberar cupos', () => {
  it('SLA: hablar con el lead detiene el reloj; una llamada sin respuesta no', async () => {
    const { ctx, cuentaId, asesoraId } = await escenario();
    const leadId = await crearLead(pg, cuentaId);
    const primera = async () =>
      (await pg.query<{ primera_respuesta_en: Date | null; asignado_a: string | null }>(
        `SELECT primera_respuesta_en, asignado_a FROM leads WHERE id = $1`,
        [leadId],
      )).rows[0];

    await crm().registrarInteraccion(ctx, 'lead', leadId, { tipo: 'llamada_saliente', resultado: 'no_contesto' });
    assert.equal((await primera())?.primera_respuesta_en, null, 'una llamada que nadie contestó no es una respuesta');

    await crm().registrarInteraccion(ctx, 'lead', leadId, { tipo: 'llamada_saliente', resultado: 'contesto' });
    const tras = await primera();
    assert.ok(tras?.primera_respuesta_en, 'contestar es la primera respuesta humana');
    assert.equal(tras?.asignado_a, asesoraId);

    await crm().registrarInteraccion(ctx, 'lead', leadId, { tipo: 'llamada_entrante', resultado: 'agendo' });
    assert.equal(
      (await primera())?.primera_respuesta_en?.getTime(),
      tras?.primera_respuesta_en?.getTime(),
      'la primera respuesta no se mueve con las siguientes',
    );
    const eventos = (await auditoriaDe(pg, 'interaccion_registrada')).filter(e => e.recurso_id === leadId);
    assert.deepEqual(eventos.map(e => e.despues.slaDetenido), [false, true, false]);
  });

  it('SLA: «agendó» también es primera respuesta', async () => {
    const { ctx, cuentaId } = await escenario();
    const leadId = await crearLead(pg, cuentaId);
    await crm().registrarInteraccion(ctx, 'lead', leadId, { tipo: 'llamada_entrante', resultado: 'agendo' });
    const fila = await pg.query<{ primera_respuesta_en: Date | null }>(`SELECT primera_respuesta_en FROM leads WHERE id = $1`, [leadId]);
    assert.ok(fila.rows[0]?.primera_respuesta_en);
  });

  it('tres llamadas sin respuesta NO liberan una cita con anticipo pagado ni tocan el contador de recordatorios', async () => {
    const { ctx, cuentaId, asesoraId, clienteId, profesionalId } = await escenario();
    const citaId = await crearCitaDirecta(pg, {
      cuentaId,
      clienteId,
      profesionalId,
      inicio: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      creadaPor: asesoraId,
    });
    await pg.query(
      `INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, concepto, monto_cop, estado, validado_por, validado_en)
       VALUES ($1, $2, $3, $4, 'Anticipo', 80000, 'validado_humano', $5, now())`,
      [randomUUID(), cuentaId, clienteId, citaId, asesoraId],
    );
    for (let i = 0; i < 3; i += 1) {
      await crm().registrarInteraccion(ctx, 'cliente', clienteId, { tipo: 'llamada_saliente', resultado: 'no_contesto', citaId });
    }
    await confirmaciones().procesarPendientes(cuentaId);

    const fila = await filaCita(citaId);
    assert.equal(fila?.estado, 'propuesta', 'una cita pagada no se libera por llamadas (sigue abierta)');
    assert.equal(fila?.intentos_confirmacion, 0, 'las llamadas no suman en el contador que libera el cupo');
    const vista = await citaVista(ctx, citaId);
    assert.equal(vista.llamadasSinRespuesta, 3, 'la cita sí muestra las tres llamadas sin respuesta');
    assert.equal(vista.intentosConfirmacion, 0);
  });

  it('contestar una llamada ligada a la cita se anota en la cita y no reinicia el contador de recordatorios', async () => {
    const { ctx, cuentaId, asesoraId, clienteId, profesionalId } = await escenario();
    const citaId = await crearCitaDirecta(pg, {
      cuentaId,
      clienteId,
      profesionalId,
      inicio: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      creadaPor: asesoraId,
    });
    await pg.query(`UPDATE citas SET intentos_confirmacion = 2 WHERE id = $1`, [citaId]);

    const creada = await crm().registrarInteraccion(ctx, 'cliente', clienteId, {
      tipo: 'llamada_saliente',
      resultado: 'contesto',
      citaId,
    });

    assert.equal(creada.citaId, citaId);
    assert.equal((await filaCita(citaId))?.intentos_confirmacion, 2, 'el reinicio de  queda fuera de ');
    const vista = await citaVista(ctx, citaId);
    assert.equal(vista.llamadasSinRespuesta, 0);
    assert.equal(vista.ultimaLlamadaContestadaEn, creada.creadoEn);
    const eventos = (await auditoriaDe(pg, 'interaccion_registrada')).filter(e => e.recurso_id === clienteId);
    assert.equal(eventos.at(-1)?.despues.citaId, citaId);
  });

  it('una llamada sin cita no cuenta en ninguna cita (p. ej. una encuesta)', async () => {
    const { ctx, cuentaId, asesoraId, clienteId, profesionalId } = await escenario();
    const a = await crearCitaDirecta(pg, {
      cuentaId,
      clienteId,
      profesionalId,
      inicio: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      creadaPor: asesoraId,
    });
    const b = await crearCitaDirecta(pg, {
      cuentaId,
      clienteId,
      profesionalId,
      inicio: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      tipo: 'control',
      creadaPor: asesoraId,
    });
    await crm().registrarInteraccion(ctx, 'cliente', clienteId, { tipo: 'llamada_saliente', resultado: 'no_contesto', nota: 'Encuesta' });
    for (const id of [a, b]) {
      assert.equal((await filaCita(id))?.intentos_confirmacion, 0);
      assert.equal((await citaVista(ctx, id)).llamadasSinRespuesta, 0);
    }
  });

  it('solo se liga a una cita de la misma persona y cuenta; si no, no se guarda nada', async () => {
    const { ctx, cuentaId, clienteId, profesionalId } = await escenario();
    const otroCliente = await crearCliente(pg, cuentaId, { telefono: '+573004445566' });
    const citaDeOtro = await crearCitaDirecta(pg, {
      cuentaId,
      clienteId: otroCliente,
      profesionalId,
      inicio: new Date(Date.now() + 5 * 86_400_000).toISOString(),
    });
    const ajena = await escenario();
    const citaAjena = await crearCitaDirecta(pg, {
      cuentaId: ajena.cuentaId,
      clienteId: ajena.clienteId,
      profesionalId: ajena.profesionalId,
      inicio: new Date(Date.now() + 5 * 86_400_000).toISOString(),
    });
    const leadSinCliente = await crearLead(pg, cuentaId);

    for (const [sujeto, id, citaId] of [
      ['cliente', clienteId, citaDeOtro],
      ['cliente', clienteId, citaAjena],
      ['cliente', clienteId, 'no-es-uuid'],
      ['lead', leadSinCliente, citaDeOtro],
    ] as const) {
      await assert.rejects(
        crm().registrarInteraccion(ctx, sujeto, id, { tipo: 'llamada_saliente', resultado: 'no_contesto', citaId }),
        ErrorValidacion,
        `${sujeto} ${citaId}`,
      );
    }
    const guardadas = await pg.query(`SELECT id FROM interacciones WHERE cliente_id = $1 OR lead_id = $2`, [clienteId, leadSinCliente]);
    assert.equal(guardadas.rows.length, 0);
  });

  it('la llamada al lead convertido se puede ligar a una cita de su cliente', async () => {
    const { ctx, cuentaId, asesoraId, clienteId, profesionalId } = await escenario();
    const leadId = await crearLead(pg, cuentaId, clienteId);
    // El lead es de la asesora: la cita del cliente en que se convirtió es suya en la Agenda.
    await pg.query(`UPDATE leads SET asignado_a = $1 WHERE id = $2`, [asesoraId, leadId]);
    const cita = await crearCitaDirecta(pg, {
      cuentaId,
      clienteId,
      profesionalId,
      inicio: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    });
    await crm().registrarInteraccion(ctx, 'lead', leadId, { tipo: 'llamada_saliente', resultado: 'no_contesto', citaId: cita });
    assert.equal((await citaVista(ctx, cita)).llamadasSinRespuesta, 1);
    assert.equal((await filaCita(cita))?.intentos_confirmacion, 0);
  });
});

describe('la cita guarda quién la creó y por qué canal', () => {
  async function crearDesdePanel(ctx: ReturnType<typeof contextoDe>, clienteId: string, profesionalId: string) {
    const inicio = new Date(Date.now() + 72 * 3_600_000);
    inicio.setUTCMinutes(0, 0, 0);
    return agenda().crearCita(ctx, {
      clienteId,
      profesionalId,
      tipo: 'asesoria',
      motivo: 'Asesoría general',
      inicio: inicio.toISOString(),
      fin: new Date(inicio.getTime() + 30 * 60_000).toISOString(),
    });
  }

  it('una asesora crea la cita: creada_por es ella y el canal es «asesor»', async () => {
    const { ctx, clienteId, profesionalId, asesoraId } = await escenario();
    const cita = await crearDesdePanel(ctx, clienteId, profesionalId);
    assert.equal(cita.creadaPor, asesoraId);
    assert.equal(cita.canalCreacion, 'asesor');
  });

  it('recepción crea la cita: el canal es «recepcion»', async () => {
    const { cuentaId, clienteId, profesionalId } = await escenario();
    const recepcion = await crearUsuario(pg, cuentaId, 'Recepción', ['RECEPCION']);
    const cita = await crearDesdePanel(contextoDe(cuentaId, recepcion), clienteId, profesionalId);
    assert.equal(cita.creadaPor, recepcion);
    assert.equal(cita.canalCreacion, 'recepcion');
  });

  it('supervisión agenda como contact center; quien no tiene rol de negocio deja el canal en nulo', async () => {
    const { cuentaId, clienteId, profesionalId } = await escenario();
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const sinRol = await crearUsuario(pg, cuentaId, 'Dirección');
    const otroProfesional = await crearProfesional(pg, cuentaId, 'Profesional Otra');
    const deSupervision = await crearDesdePanel(contextoDe(cuentaId, supervisora), clienteId, profesionalId);
    const sinCanal = await crearDesdePanel(contextoDe(cuentaId, sinRol, 'admin'), clienteId, otroProfesional);
    assert.equal(deSupervision.canalCreacion, 'asesor');
    assert.equal(sinCanal.canalCreacion, null, 'no se inventa un canal');
    assert.equal(sinCanal.creadaPor, sinRol);
  });

  it('el canal no se puede elegir desde el cuerpo', async () => {
    const { ctx, clienteId, profesionalId } = await escenario();
    const inicio = new Date(Date.now() + 96 * 3_600_000);
    inicio.setUTCMinutes(0, 0, 0);
    const cita = await agenda().crearCita(ctx, {
      clienteId,
      profesionalId,
      tipo: 'asesoria',
      motivo: 'Asesoría',
      inicio: inicio.toISOString(),
      fin: new Date(inicio.getTime() + 30 * 60_000).toISOString(),
      canalCreacion: 'agente_ia',
      creadaPor: randomUUID(),
    });
    assert.equal(cita.canalCreacion, 'asesor');
  });

  it('la base no acepta canales fuera de la lista de ', async () => {
    const { cuentaId, clienteId, profesionalId } = await escenario();
    await assert.rejects(
      crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, inicio: new Date().toISOString(), canal: 'canal_externo' }),
      /check constraint/i,
    );
  });
});

describe('permisos de las gestiones', () => {
  it('el rol de plataforma user NO trae estos permisos (anularía la matriz de roles); admin sí', () => {
    const usuario = FabricaRol.desde('user');
    const admin = FabricaRol.desde('admin');
    // Las gestiones son de la ficha: van con Leads y con Clientes desde la 080.
    for (const permiso of ['lead:leer', 'cliente:leer', 'cita:leer'] as const) {
      assert.equal(usuario.puede(permiso), false, permiso);
      assert.equal(admin.puede(permiso), true, permiso);
    }
  });

  it('080: las gestiones van con la ficha; la base ya no tiene permisos propios para ellas', async () => {
    const matriz = await pg.query(`SELECT 1 FROM rol_permisos WHERE permiso_codigo LIKE 'interaccion:%'`);
    assert.equal(matriz.rows.length, 0);
    const catalogo = await pg.query(`SELECT 1 FROM permisos WHERE codigo LIKE 'interaccion:%'`);
    assert.equal(catalogo.rows.length, 0);
  });
});
