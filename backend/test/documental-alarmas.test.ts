import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { decidirAlarmas, textoAviso, type AvisoPrevio } from '../src/modulos/documental/reglas-alarmas';
import { TrabajoAlarmasDocumentales, conversacionDeAvisos, type PuertoNotas } from '../src/modulos/documental/trabajo-alarmas';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, crearUsuario } from './apoyo-casos';
import { aLas, casosDocumentales, escenarioDocumental } from './apoyo-documental';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * K-21 (frente E-P7): motor de alarmas /30/15/7/1 con escalamiento diario
 * en los últimos 15 días, ≥ 2 responsables, check a 48 h, vencido → incidente
 * con fechas simuladas e idempotencia.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const LIMITE = '2027-03-31';

/** AAAA-MM-DD a `dias` días antes de {@link LIMITE}. */
function antes(dias: number): string {
  const fecha = new Date(`${LIMITE}T00:00:00Z`);
  fecha.setUTCDate(fecha.getUTCDate() - dias);
  return fecha.toISOString().slice(0, 10);
}

function aviso(parcial: Partial<AvisoPrevio> & { dia: string }): AvisoPrevio {
  return { id: randomUUID(), tipo: 'hito', emitidoEn: aLas(parcial.dia).toISOString(), confirmadoEn: null, sinAtenderEn: null, ...parcial };
}

describe('E-P7 · decidirAlarmas (reglas puras)', () => {
  it('avisa en cada hito , D-7 y D-1; , D-7 y D-1 con copia al siguiente nivel', () => {
    for (const dias of [60, 30, 15, 7, 1]) {
      const acciones = decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [aviso({ dia: antes(dias + 1), confirmadoEn: aLas(antes(dias + 1)).toISOString() })] }, aLas(antes(dias)));
      assert.deepEqual(acciones, [
        { tipo: 'aviso', clase: 'hito', dia: antes(dias), diasRestantes: dias, copiaSiguienteNivel: dias <= 15 },
      ], `D-${dias}`);
    }
  });

  it('entre hitos, fuera de los 15 días, no avisa si el último hito tuvo aviso; dentro de los 15, avisa cada día (D-0 incluido)', () => {
    const conD30 = [aviso({ dia: antes(30), confirmadoEn: aLas(antes(30)).toISOString() })];
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: conD30 }, aLas(antes(29))), []);
    for (const dias of [14, 8, 2, 0]) {
      const acciones = decidirAlarmas({ fechaLimite: LIMITE, estado: 'en_tramite', avisos: [] }, aLas(antes(dias)));
      assert.equal(acciones.length, 1, `D-${dias}`);
      assert.deepEqual(acciones[0], { tipo: 'aviso', clase: 'diario', dia: antes(dias), diasRestantes: dias, copiaSiguienteNivel: true });
    }
  });

  it('alta tardía: registrado a  sin avisos, avisa hoy; a , todavía no', () => {
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [] }, aLas(antes(45))), [
      { tipo: 'aviso', clase: 'alta_tardia', dia: antes(45), diasRestantes: 45, copiaSiguienteNivel: false },
    ]);
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [] }, aLas(antes(70))), []);
  });

  it('un hito perdido (servidor caído el día) se avisa al día siguiente', () => {
    const conD60 = [aviso({ dia: antes(60), confirmadoEn: aLas(antes(60)).toISOString() })];
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: conD60 }, aLas(antes(29))), [
      { tipo: 'aviso', clase: 'hito', dia: antes(29), diasRestantes: 29, copiaSiguienteNivel: false },
    ]);
  });

  it('un aviso por día como mucho', () => {
    const hoy = antes(10);
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [aviso({ dia: hoy, tipo: 'diario', confirmadoEn: aLas(hoy).toISOString() })] }, aLas(hoy, 18)), []);
  });

  it('check a 48 h: a las 47 h 59 min nada; a las 48 h, sin atender (una vez); confirmado o ya escalado, nada', () => {
    const emitido = new Date('2027-01-10T13:00:00Z');
    const base = aviso({ dia: '2027-01-10', emitidoEn: emitido.toISOString() });
    const antesDe48 = new Date(emitido.getTime() + 48 * 3_600_000 - 60_000);
    const a48 = new Date(emitido.getTime() + 48 * 3_600_000);
    const fuera = (acciones: ReturnType<typeof decidirAlarmas>) => acciones.filter(a => a.tipo === 'sin_atender');
    assert.deepEqual(fuera(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [base] }, antesDe48)), []);
    assert.deepEqual(fuera(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [base] }, a48)).map(a => a.tipo === 'sin_atender' && a.avisoOrigenId), [base.id]);
    assert.deepEqual(fuera(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [{ ...base, confirmadoEn: a48.toISOString() }] }, a48)), []);
    assert.deepEqual(fuera(decidirAlarmas({ fechaLimite: LIMITE, estado: 'pendiente', avisos: [{ ...base, sinAtenderEn: a48.toISOString() }] }, a48)), []);
  });

  it('vencido sin resolver: un incidente, una sola vez; resuelto: nada', () => {
    const despues = aLas('2027-04-01');
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'en_tramite', avisos: [] }, despues), [{ tipo: 'incidente', dia: '2027-04-01', diasRestantes: -1 }]);
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'en_tramite', avisos: [aviso({ dia: '2027-04-01', tipo: 'incidente' })] }, aLas('2027-04-02')), []);
    assert.deepEqual(decidirAlarmas({ fechaLimite: LIMITE, estado: 'resuelto', avisos: [] }, despues), []);
  });

  it('el texto oculta el título de una categoría sensible y cuenta bien los días', () => {
    assert.match(textoAviso({ tipo: 'hito', diasRestantes: 30, titulo: 'Nómina de Ana', categoriaNombre: 'Nómina', ocultarTitulo: true }), /Un documento de «Nómina» vence en 30 días/);
    assert.doesNotMatch(textoAviso({ tipo: 'hito', diasRestantes: 30, titulo: 'Nómina de Ana', categoriaNombre: 'Nómina', ocultarTitulo: true }), /Ana/);
    assert.match(textoAviso({ tipo: 'diario', diasRestantes: 1, titulo: 'Permiso', categoriaNombre: 'Permiso', ocultarTitulo: false }), /vence mañana/);
    assert.match(textoAviso({ tipo: 'incidente', diasRestantes: -2, titulo: 'Permiso', categoriaNombre: 'Permiso', ocultarTitulo: false }), /venció hace 2 días/);
  });
});

async function registrar(pg: PGlite, fechaLimite: string, extra: Record<string, unknown> = {}) {
  const e = await escenarioDocumental(pg);
  const c = casosDocumentales(pg);
  const jefa = await crearUsuario(pg, e.cuentaId, 'Jefa Administrativa', ['SUPERVISOR']);
  const vista = await c.vencimientos.registrar(e.ctx.admin, {
    categoria: 'permiso',
    titulo: 'Renovación del permiso',
    fechaLimite,
    responsables: [e.ids.auxiliar, e.ids.supervisor],
    escalamientoUsuarioId: jefa,
    ...extra,
  });
  return { ...e, ...c, jefa, vencimientoId: vista.id };
}

async function avisosDe(vencimientoId: string) {
  return (await pg.query<{ id: string; tipo: string; dias_restantes: number; papeles: string[] }>(
    `SELECT a.id, a.tipo, a.dias_restantes,
            coalesce(array_agg(d.papel ORDER BY d.papel) FILTER (WHERE d.papel IS NOT NULL), '{}') AS papeles
       FROM documental_avisos a LEFT JOIN documental_avisos_destinatarios d ON d.aviso_id = a.id
      WHERE a.vencimiento_id = $1 GROUP BY a.id ORDER BY a.emitido_en, a.tipo`,
    [vencimientoId],
  )).rows;
}

describe('E-P7 · vencimientos con ≥ 2 responsables', () => {
  it('con un responsable, el caso de uso lo rechaza; por SQL directo sin responsables, la base lo rechaza al confirmar', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    await assert.rejects(
      c.vencimientos.registrar(e.ctx.admin, { categoria: 'licencia', titulo: 'Licencia rayos X', fechaLimite: '2027-05-01', responsables: [e.ids.auxiliar] }),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'responsables'),
    );
    await assert.rejects(
      pg.query(
        `INSERT INTO documental_vencimientos (id, cuenta_id, categoria, titulo, fecha_limite, criticidad) VALUES ($1,$2,'licencia','Licencia','2027-05-01','critico')`,
        [randomUUID(), e.cuentaId],
      ),
      /vencimiento_sin_dos_responsables/,
    );
  });

  it('un responsable sin acceso a documentos (la cuenta de IA) no vale; la criticidad por defecto sale de la categoría', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    // Desde la 091 ASESOR tiene Documentos; IA sigue sin ellos.
    const ia = await crearUsuario(pg, e.cuentaId, 'Cuenta de IA', ['IA']);
    await assert.rejects(
      c.vencimientos.registrar(e.ctx.admin, { categoria: 'licencia', titulo: 'Licencia', fechaLimite: '2027-05-01', responsables: [e.ids.auxiliar, ia] }),
      ErrorValidacion,
    );
    const vista = await c.vencimientos.registrar(e.ctx.admin, { categoria: 'licencia', titulo: 'Licencia', fechaLimite: '2027-05-01', responsables: [e.ids.auxiliar, e.ids.recepcion] });
    assert.equal(vista.criticidad, 'critico');
    assert.equal(vista.responsables.length, 2);
  });

  it('un documento cargado con vencimiento crea los dos en una transacción y hereda título y fecha', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const { pdf } = await import('./apoyo-documental');
    const doc = await c.documentos.cargar(
      e.ctx.admin,
      { categoria: 'camara_comercio', titulo: 'Cámara de comercio 2027', fechaVencimiento: '2027-03-31', vencimiento: JSON.stringify({ responsables: [e.ids.auxiliar, e.ids.supervisor] }) },
      pdf(),
    );
    const lista = await c.vencimientos.listar(e.ctx.admin, {});
    const v = lista.items.find(i => i.documentoId === doc.id);
    assert.equal(v?.titulo, 'Cámara de comercio 2027');
    assert.equal(v?.fechaLimite, '2027-03-31');
    assert.equal(v?.criticidad, 'alto');
  });
});

describe('E-P7 · el trabajo de alarmas con fechas simuladas', () => {
  it('un aviso a los dos responsables; repetir la vuelta el mismo día no duplica nada', async () => {
    const r = await registrar(pg, LIMITE);
    const primera = await r.alarmas.evaluar(r.cuentaId, aLas(antes(30)));
    assert.equal(primera.avisos, 1);
    const segunda = await r.alarmas.evaluar(r.cuentaId, aLas(antes(30), 17));
    assert.equal(segunda.avisos, 0, 'idempotente en el día');
    const avisos = await avisosDe(r.vencimientoId);
    assert.equal(avisos.length, 1);
    assert.deepEqual(avisos[0]?.papeles, ['responsable', 'responsable']);
    assert.equal(avisos[0]?.dias_restantes, 30);
  });

  it(' y siguientes: un aviso diario con copia al siguiente nivel; y a dirección por ser crítico', async () => {
    const r = await registrar(pg, LIMITE);
    for (const dias of [15, 14, 13]) await r.alarmas.evaluar(r.cuentaId, aLas(antes(dias)));
    // El de cumple 48 h sin check el día y escala: aquí se miran los avisos con check.
    const avisos = (await avisosDe(r.vencimientoId)).filter(a => a.tipo !== 'sin_atender');
    assert.deepEqual(avisos.map(a => a.dias_restantes), [15, 14, 13]);
    assert.deepEqual(avisos.map(a => a.tipo), ['hito', 'diario', 'diario']);
    for (const a of avisos) assert.deepEqual(a.papeles, ['direccion', 'responsable', 'responsable', 'siguiente_nivel']);
  });

  it('sin check en 48 h: escala al siguiente nivel y marca «sin atender»; con check a tiempo, no escala', async () => {
    const r = await registrar(pg, LIMITE);
    await r.alarmas.evaluar(r.cuentaId, aLas(antes(30)));
    const resultado = await r.alarmas.evaluar(r.cuentaId, aLas(antes(28)));
    assert.equal(resultado.escalamientos, 1);
    const avisos = await avisosDe(r.vencimientoId);
    const escalado = avisos.find(a => a.tipo === 'sin_atender');
    assert.deepEqual(escalado?.papeles, ['responsable', 'responsable', 'siguiente_nivel']);
    const lista = await r.vencimientos.listar(r.ctx.admin, {});
    const v = lista.items.find(i => i.id === r.vencimientoId)!;
    assert.equal(v.sinAtender, true);
    assert.equal(v.semaforo, 'rojo');
    assert.equal((await r.alarmas.evaluar(r.cuentaId, aLas(antes(27)))).escalamientos, 0, 'una vez por aviso');

    const otro = await registrar(pg, LIMITE);
    await otro.alarmas.evaluar(otro.cuentaId, aLas(antes(30)));
    await otro.vencimientos.confirmar(otro.ctx.auxiliar, otro.vencimientoId, { estado: 'en_tramite', nota: 'Radicado en la secretaría' });
    assert.equal((await otro.alarmas.evaluar(otro.cuentaId, aLas(antes(28)))).escalamientos, 0);
  });

  it('vencido sin resolver: un incidente a dirección; resuelto, ya nada; el historial queda auditable', async () => {
    const r = await registrar(pg, LIMITE);
    const res = await r.alarmas.evaluar(r.cuentaId, aLas('2027-04-01'));
    assert.equal(res.incidentes, 1);
    assert.equal((await r.alarmas.evaluar(r.cuentaId, aLas('2027-04-02'))).incidentes, 0);
    const incidente = (await avisosDe(r.vencimientoId)).find(a => a.tipo === 'incidente');
    assert.ok(incidente?.papeles.includes('direccion'));
    const detalle = await r.vencimientos.confirmar(r.ctx.supervisor, r.vencimientoId, { estado: 'resuelto' });
    assert.equal(detalle.estado, 'resuelto');
    assert.equal(detalle.confirmaciones[0]?.usuarioNombre, 'Supervisión');
    assert.equal((await r.alarmas.evaluar(r.cuentaId, aLas('2027-04-03'))).vencimientos, 0, 'resuelto: no se evalúa');
    await assert.rejects(pg.query(`UPDATE documental_confirmaciones SET estado = 'en_tramite' WHERE vencimiento_id = $1`, [r.vencimientoId]), /documental_registro_inmutable/);
    await assert.rejects(r.vencimientos.confirmar(r.ctx.admin, r.vencimientoId, { estado: 'en_tramite' }), ErrorReglaNegocio);
  });

  it('confirmar: solo un responsable o quien administra', async () => {
    const r = await registrar(pg, LIMITE);
    // Recepción no es responsable y no ve esa categoría (ámbito «propios» de Documentos): 404, no se confirma que existe.
    await assert.rejects(r.vencimientos.confirmar(r.ctx.recepcion, r.vencimientoId, { estado: 'en_tramite' }), ErrorNoEncontrado);
    await r.vencimientos.confirmar(r.ctx.admin, r.vencimientoId, { estado: 'en_tramite' });
  });

  it('«Faltan responsables» se arregla en el CRM: un responsable o quien administra los cambia (mínimo 2), con auditoría', async () => {
    const r = await registrar(pg, LIMITE);
    // Un responsable sale del equipo: queda uno solo y el tablero marca «faltan responsables».
    await pg.query(`UPDATE usuarios SET estado = 'suspendido' WHERE id = $1`, [r.ids.supervisor]);
    let lista = await r.vencimientos.listar(r.ctx.admin, {});
    assert.equal(lista.items.find(v => v.id === r.vencimientoId)?.faltanResponsables, true);
    await assert.rejects(
      r.vencimientos.asignarResponsables(r.ctx.admin, r.vencimientoId, { responsables: [r.ids.auxiliar] }),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'responsables'),
    );
    // Quien no es responsable ni ve esa categoría: 404, como si no existiera.
    await assert.rejects(r.vencimientos.asignarResponsables(r.ctx.recepcion, r.vencimientoId, { responsables: [r.ids.auxiliar, r.ids.admin] }), ErrorNoEncontrado);
    // El equipo que queda pone a otra persona y quita el siguiente nivel.
    const vista = await r.vencimientos.asignarResponsables(r.ctx.auxiliar, r.vencimientoId, { responsables: [r.ids.auxiliar, r.ids.admin], escalamientoUsuarioId: null });
    assert.deepEqual(vista.responsables.map(p => p.usuarioId).sort(), [r.ids.auxiliar, r.ids.admin].sort());
    assert.equal(vista.faltanResponsables, false);
    assert.equal(vista.escalamiento, null);
    lista = await r.vencimientos.listar(r.ctx.admin, {});
    assert.equal(lista.items.find(v => v.id === r.vencimientoId)?.faltanResponsables, false);
    const auditoria = await pg.query<{ antes: { responsables: string[] }; despues: { responsables: string[] } }>(
      `SELECT antes, despues FROM auditoria WHERE accion = 'documental_responsables_cambiados' AND recurso_id = $1`,
      [r.vencimientoId],
    );
    assert.equal(auditoria.rows.length, 1);
    assert.deepEqual(auditoria.rows[0]!.antes.responsables, [r.ids.auxiliar]);
    // Resuelto, ya no se cambia.
    await r.vencimientos.confirmar(r.ctx.admin, r.vencimientoId, { estado: 'resuelto' });
    await assert.rejects(r.vencimientos.asignarResponsables(r.ctx.admin, r.vencimientoId, { responsables: [r.ids.auxiliar, r.ids.admin] }), ErrorReglaNegocio);
  });

  it('la base no admite dos avisos con check del mismo vencimiento el mismo día, ni dos incidentes, ni dos escalamientos del mismo aviso (dos procesos a la vez)', async () => {
    const r = await registrar(pg, LIMITE);
    const aviso = (tipo: string, dia: string, origen: string | null = null) =>
      pg.query(
        `INSERT INTO documental_avisos (id, cuenta_id, vencimiento_id, tipo, dia, dias_restantes, aviso_origen_id) VALUES ($1,$2,$3,$4,$5,0,$6)`,
        [randomUUID(), r.cuentaId, r.vencimientoId, tipo, dia, origen],
      );
    await aviso('hito', '2027-03-01');
    await assert.rejects(aviso('diario', '2027-03-01'), /documental_avisos_uno_por_dia/);
    await aviso('incidente', '2027-04-01');
    await assert.rejects(aviso('incidente', '2027-04-02'), /documental_avisos_un_incidente/);
    const origen = (await pg.query<{ id: string }>(`SELECT id FROM documental_avisos WHERE vencimiento_id = $1 AND tipo = 'hito'`, [r.vencimientoId])).rows[0]!.id;
    await aviso('sin_atender', '2027-03-03', origen);
    await assert.rejects(aviso('sin_atender', '2027-03-04', origen), /documental_avisos_un_escalamiento/);
  });

  it('el trabajo programado: apagado no escribe; antes de las 7 del negocio no emite; encendido emite', async () => {
    const r = await registrar(pg, LIMITE);
    const apagado = await r.alarmas.vuelta(aLas(antes(30)), {});
    assert.equal(apagado.estado, 'apagado');
    const madrugada = await r.alarmas.vuelta(aLas(antes(30), 5), { CRM_ALARMAS_DOCUMENTALES: 'encendido' });
    assert.equal(madrugada.estado, 'fuera_de_horario');
    assert.equal((await avisosDe(r.vencimientoId)).length, 0);
    const encendido = await r.alarmas.vuelta(aLas(antes(30)), { CRM_ALARMAS_DOCUMENTALES: 'encendido' });
    assert.equal(encendido.estado, 'hecha');
    assert.ok(encendido.avisos >= 1);
  });

  it('nota interna en Chatwoot: una por aviso; si falla, reintenta hasta 5 veces y para', async () => {
    const r = await registrar(pg, LIMITE, { categoria: 'nomina', titulo: 'Planilla de Ana Pérez' });
    const enviadas: { conversacion: number; texto: string }[] = [];
    let falla = true;
    const notas: PuertoNotas = {
      configurada: () => true,
      notaPrivada: async (conversacion, texto) => {
        if (falla) throw new Error('Chatwoot respondió 502');
        enviadas.push({ conversacion, texto });
        return 1;
      },
    };
    const db = baseConTransaccion(pg);
    const trabajo = new TrabajoAlarmasDocumentales(db as never, { modoProceso: 'todo' } as never, notas, new Auditor(db as never));
    const entorno = { CRM_ALARMAS_DOCUMENTALES: 'encendido', CRM_DOCUMENTAL_CHATWOOT_CONVERSACION: '77' };
    assert.equal(conversacionDeAvisos(entorno), 77);
    assert.equal(conversacionDeAvisos({ CRM_DOCUMENTAL_CHATWOOT_CONVERSACION: 'abc' }), null);
    await trabajo.evaluar(r.cuentaId, aLas(antes(30)), entorno);
    // Otras cuentas de esta base también pueden tener avisos pendientes: se mira solo el de esta.
    const delAviso = async () =>
      (await pg.query<{ chatwoot_estado: string; chatwoot_intentos: number }>(
        `SELECT chatwoot_estado, chatwoot_intentos FROM documental_avisos WHERE vencimiento_id = $1`,
        [r.vencimientoId],
      )).rows[0]!;
    for (let i = 0; i < 7; i++) await trabajo.entregarChatwoot(entorno);
    assert.deepEqual(await delAviso(), { chatwoot_estado: 'fallida', chatwoot_intentos: 5 });

    const r2 = await registrar(pg, LIMITE, { categoria: 'nomina', titulo: 'Planilla de Ana Pérez' });
    falla = false;
    await trabajo.evaluar(r2.cuentaId, aLas(antes(30)), entorno);
    await trabajo.entregarChatwoot(entorno);
    await trabajo.entregarChatwoot(entorno);
    const propias = enviadas.filter(e => e.texto.includes('Nómina'));
    assert.equal(propias.length, 1, 'una nota, aunque se entregue dos veces');
    assert.equal(propias[0]?.conversacion, 77);
    assert.doesNotMatch(propias[0]!.texto, /Ana Pérez/, 'categoría sensible: sin título');
    assert.match(propias[0]!.texto, /Para: /);
  });
});
