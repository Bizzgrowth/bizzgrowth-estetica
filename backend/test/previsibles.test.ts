import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { franjaDeTurno, motivoAlertaDeAgente, type NombreRol } from '../../contratos/src/index';
import { ControladorBienvenidaAnuncioPanel, CasosBienvenidaAnuncio } from '../src/modulos/promociones/bienvenida-anuncio';
import { CasosAlertasTurno, ControladorAlertasTurnoPanel, mencionChatwoot, relojBogota } from '../src/modulos/previsibles/alertas-turno';
import { CasosListaEspera, ControladorListaEsperaPanel } from '../src/modulos/previsibles/lista-espera';
import { Auditor } from '../src/nucleo/auditor';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * alertas al turno, lista de espera de cupos y bienvenida por anuncio. PostgreSQL de verdad (PGlite), puertos de
 * Chatwoot y de la agenda simulados, datos inventados. Todo nace apagado; los permisos se prueban por HTTP con la guardia real.
 */

let pg: PGlite;
let cuentaId: string;
let adminId: string;
let turnoId: string;
let db: ReturnType<typeof baseConTransaccion>;
let auditor: Auditor;
const reloj = { ahora: new Date('2026-11-24T15:00:00Z') }; // martes 10:00 en la zona del negocio
const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');

const notas: { conv: number; texto: string }[] = [];
const asignadas: { conv: number; usuario: number | null }[] = [];
const enviosWa: { destinatario: string; plantilla?: string; variables?: unknown }[] = [];
let falla = false;
const chatwoot = {
  configurada: () => true,
  asignarConversacion: async (conv: number, usuario: number | null) => {
    asignadas.push({ conv, usuario });
  },
  agentes: async () => [],
  bandejasConReparto: async () => [{ id: 4, nombre: 'Línea principal', repartoAutomatico: false }],
};
const notasPrivadas = {
  notaPrivada: async (conv: number, texto: string) => {
    if (falla) throw new Error('Chatwoot no respondió');
    notas.push({ conv, texto });
    return 1;
  },
};
const mensajeria = {
  enviar: async (m: { destinatario: string; plantilla?: string; variables?: unknown }) => {
    enviosWa.push(m);
    return { idExterno: 'wamid', estado: 'enviado' as const };
  },
};
const configuracion = { chatwoot: { url: 'https://chat.ejemplo.test', cuentaId: 1 } };

let alertas: CasosAlertasTurno;
let franjasAgenda: { inicio: string; fin: string; cupoLibre: number }[] = [];
const agenda = { franjas: async () => ({ activa: true, zona: 'America/Bogota' as const, motivo: null, franjas: franjasAgenda }) };
let lista: CasosListaEspera;
let bienvenidas: CasosBienvenidaAnuncio;
let conv = 5000;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 338000);
  adminId = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
  turnoId = await crearUsuario(pg, cuentaId, 'Laura Turno [EJEMPLO]', ['ASESOR']);
  await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE estado = 'activa' AND id <> $1`, [cuentaId]);
  await pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1, $2, 77)`, [cuentaId, turnoId]);
  db = baseConTransaccion(pg);
  auditor = new Auditor(db as never);
  const relojFn = () => reloj.ahora;
  alertas = new CasosAlertasTurno(db as never, auditor, relojFn, chatwoot as never, notasPrivadas as never, mensajeria as never, configuracion as never);
  lista = new CasosListaEspera(db as never, auditor, relojFn, agenda as never, null);
  bienvenidas = new CasosBienvenidaAnuncio(db as never, auditor);
});

after(async () => {
  await pg?.close();
});

describe('funciones puras', () => {
  it('los motivos del agente se agrupan; lo desconocido es «otro»', () => {
    assert.equal(motivoAlertaDeAgente('riesgo_vital'), 'urgencia');
    assert.equal(motivoAlertaDeAgente('incidencia_tras_servicio'), 'especializado');
    assert.equal(motivoAlertaDeAgente('queja'), 'queja');
    assert.equal(motivoAlertaDeAgente('algo_nuevo'), 'otro');
    assert.equal(motivoAlertaDeAgente(null), 'otro');
  });

  it('la franja de turno respeta días, horas y la medianoche', () => {
    const dia = { dias: [1, 2, 3, 4, 5], desde: '08:00', hasta: '18:00' };
    assert.equal(franjaDeTurno(dia, 2, 600), true);
    assert.equal(franjaDeTurno(dia, 2, 18 * 60), false);
    assert.equal(franjaDeTurno(dia, 0, 600), false);
    const noche = { dias: [5], desde: '20:00', hasta: '06:00' };
    assert.equal(franjaDeTurno(noche, 5, 21 * 60), true);
    assert.equal(franjaDeTurno(noche, 6, 5 * 60), true, 'sigue el sábado de madrugada');
    assert.equal(franjaDeTurno(noche, 5, 5 * 60), false);
  });

  it('la hora del negocio y la mención de Chatwoot', () => {
    assert.deepEqual(relojBogota(new Date('2026-11-24T15:00:00Z')), { dia: 2, minutos: 600 });
    assert.equal(mencionChatwoot(77, 'Ana (Turno)'), '[@Ana Turno](mention://user/77/Ana%20Turno)');
  });
});

describe(' A · alertas al turno', () => {
  it('apagadas por defecto: no hace nada', async () => {
    assert.deepEqual(await alertas.alertar({ conversacionId: '5001', motivo: 'queja' }), { estado: 'apagada' });
    assert.equal(notas.length, 0);
  });

  it('encendidas sin nadie de turno ni respaldo: lo anota y no envía', async () => {
    await alertas.cambiarAjustes(ctx(), { activo: true });
    assert.deepEqual(await alertas.alertar({ conversacionId: '5002', motivo: 'queja' }), { estado: 'sin_turno' });
    assert.equal(notas.length, 0);
  });

  it('con turno: solo los motivos elegidos, una mención sin texto sensible y sin asignar', async () => {
    await alertas.crearFranja(ctx(), { usuarioId: turnoId, dias: [1, 2, 3, 4, 5], desde: '08:00', hasta: '18:00' });
    assert.deepEqual(await alertas.alertar({ conversacionId: '5003', motivo: 'precio' }), { estado: 'no_aplica' });
    const r = await alertas.alertar({ conversacionId: '5003', motivo: 'riesgo_vital', bandejaId: '4' });
    assert.deepEqual(r, { estado: 'enviada' });
    assert.equal(notas.length, 1);
    assert.match(notas[0]!.texto, /^\[@Laura Turno \[EJEMPLO\]|^\[@Laura Turno EJEMPLO\]\(mention:\/\/user\/77\//);
    assert.match(notas[0]!.texto, /Urgencia o riesgo/);
    assert.match(notas[0]!.texto, /Línea: Línea principal/);
    assert.match(notas[0]!.texto, /https:\/\/chat\.ejemplo\.test\/app\/accounts\/1\/conversations\/5003/);
    assert.equal(asignadas.length, 0, 'no asigna si no se pidió');
  });

  it('no repite el mismo aviso dentro del tiempo y sí con otro motivo', async () => {
    assert.deepEqual(await alertas.alertar({ conversacionId: '5003', motivo: 'urgencia_grave' }), { estado: 'repetida' });
    assert.deepEqual(await alertas.alertar({ conversacionId: '5003', motivo: 'queja' }), { estado: 'enviada' });
    reloj.ahora = new Date('2026-11-24T16:00:00Z');
    assert.deepEqual(await alertas.alertar({ conversacionId: '5003', motivo: 'urgencia_grave' }), { estado: 'enviada' });
  });

  it('fuera de franja usa a la persona de respaldo; asignar solo si se enciende', async () => {
    reloj.ahora = new Date('2026-11-29T15:00:00Z'); // domingo
    assert.deepEqual(await alertas.alertar({ conversacionId: '5010', motivo: 'queja' }), { estado: 'sin_turno' });
    await alertas.cambiarAjustes(ctx(), { respaldoUsuarioId: turnoId, asignar: true });
    assert.deepEqual(await alertas.alertar({ conversacionId: '5011', motivo: 'queja' }), { estado: 'enviada' });
    assert.deepEqual(asignadas.at(-1), { conv: 5011, usuario: 77 });
  });

  it('si Chatwoot falla, queda «fallida» y no lanza', async () => {
    falla = true;
    await alertas.cambiarAjustes(ctx(), { asignar: false });
    assert.deepEqual(await alertas.alertar({ conversacionId: '5012', motivo: 'queja' }), { estado: 'fallida' });
    falla = false;
  });

  it('WhatsApp: apagado por defecto, pide la plantilla y sale con motivo, línea y enlace', async () => {
    await assert.rejects(() => alertas.cambiarAjustes(ctx(), { whatsappActivo: true }), /Revisa los ajustes/);
    await pg.query(`DELETE FROM alertas_turno_franjas`);
    await alertas.crearFranja(ctx(), { usuarioId: turnoId, dias: [0, 1, 2, 3, 4, 5, 6], desde: '00:00', hasta: '23:59', whatsappNumero: '+573001112233' });
    await alertas.cambiarAjustes(ctx(), { whatsappActivo: true, whatsappPlantilla: 'alerta_turno', mencionar: false });
    assert.deepEqual(await alertas.alertar({ conversacionId: '5013', motivo: 'queja', bandejaId: '4' }), { estado: 'enviada' });
    assert.equal(enviosWa.length, 1);
    assert.equal(enviosWa[0]!.plantilla, 'alerta_turno');
    assert.deepEqual((enviosWa[0]!.variables as { body: string[] }).body, ['queja', 'Línea principal', 'https://chat.ejemplo.test/app/accounts/1/conversations/5013']);
  });

  it('valida lo que se guarda', async () => {
    await assert.rejects(() => alertas.cambiarAjustes(ctx(), { motivos: ['inventado'] }), /ajustes/);
    await assert.rejects(() => alertas.crearFranja(ctx(), { usuarioId: turnoId, dias: [], desde: '08:00', hasta: '08:00' }), /turno/);
  });
});

describe(' B · lista de espera de cupos', () => {
  it('apagada: no anota; encendida: anota una vez y no duplica', async () => {
    reloj.ahora = new Date('2026-11-24T15:00:00Z');
    assert.deepEqual(await lista.anotar({ conversacionId: '6001', servicio: 'Limpieza general', dia: '2026-12-02' }), { estado: 'apagada' });
    await lista.cambiarAjustes(ctx(), { activa: true });
    assert.deepEqual(await lista.anotar({ conversacionId: '6001', servicio: 'Limpieza general', dia: '2026-12-02', franja: 'tarde' }), { estado: 'anotada' });
    assert.deepEqual(await lista.anotar({ conversacionId: '6001', servicio: 'Limpieza general', dia: '2026-12-02', franja: 'tarde' }), { estado: 'ya_estaba' });
  });

  it('sin cupo no marca; al liberarse uno que encaja, lo marca; si se ocupa, vuelve a esperar', async () => {
    franjasAgenda = [];
    assert.equal(await lista.revisar(), 0);
    franjasAgenda = [{ inicio: '2026-12-02T09:00:00-05:00', fin: '2026-12-02T10:00:00-05:00', cupoLibre: 1 }];
    assert.equal(await lista.revisar(), 0, 'es de la mañana y ella pidió la tarde');
    franjasAgenda = [{ inicio: '2026-12-02T15:00:00-05:00', fin: '2026-12-02T16:00:00-05:00', cupoLibre: 1 }];
    assert.equal(await lista.revisar(), 1);
    let v = await lista.vista(ctx());
    assert.equal(v.entradas.find(e => e.conversacionId === '6001')?.estado, 'cupo_liberado');
    franjasAgenda = [];
    await lista.revisar();
    v = await lista.vista(ctx());
    assert.equal(v.entradas.find(e => e.conversacionId === '6001')?.estado, 'esperando');
  });

  it('un cupo para dos que esperan: marca solo a la primera', async () => {
    reloj.ahora = new Date('2026-11-24T15:01:00Z');
    await lista.anotar({ conversacionId: '6002', servicio: 'Limpieza general', dia: '2026-12-02', franja: 'tarde' });
    franjasAgenda = [{ inicio: '2026-12-02T15:00:00-05:00', fin: '2026-12-02T16:00:00-05:00', cupoLibre: 1 }];
    assert.equal(await lista.revisar(), 1);
    const v = await lista.vista(ctx());
    assert.equal(v.entradas.find(e => e.conversacionId === '6001')?.estado, 'cupo_liberado');
    assert.equal(v.entradas.find(e => e.conversacionId === '6002')?.estado, 'esperando');
  });

  it('la IA solo avisa si se enciende; el aviso se registra y un fallo queda para la asesora', async () => {
    assert.deepEqual(await lista.porAvisar(), []);
    await lista.cambiarAjustes(ctx(), { iaAvisa: true });
    const [una] = await lista.porAvisar();
    assert.equal(una?.conversacionId, '6001');
    await lista.avisadaPorIa({ id: una!.id, resultado: 'fallo', motivo: 'fuera_de_ventana' });
    assert.deepEqual(await lista.porAvisar(), []);
    const v = await lista.vista(ctx());
    assert.equal(v.entradas.find(e => e.id === una!.id)?.avisoIaFallo, 'fuera_de_ventana');
  });

  it('una persona resuelve: avisó, agendó, descartó o devolvió a la espera', async () => {
    const v = await lista.vista(ctx());
    const id = v.entradas.find(e => e.conversacionId === '6001')!.id;
    const a = await lista.accion(ctx(), id, { accion: 'avisada' });
    assert.equal(a.entradas.find(e => e.id === id)?.estado, 'avisada');
    assert.equal(a.entradas.find(e => e.id === id)?.avisadaPor, 'Administradora inventada');
    const b = await lista.accion(ctx(), id, { accion: 'descartada' });
    assert.equal(b.entradas.find(e => e.id === id)?.estado, 'descartada');
    await assert.rejects(() => lista.accion(ctx(), id, { accion: 'otra' }), /acción/);
  });

  it('lo viejo vence', async () => {
    reloj.ahora = new Date('2027-02-01T15:00:00Z');
    await lista.revisar();
    const v = await lista.vista(ctx());
    assert.equal(v.entradas.find(e => e.conversacionId === '6002')?.estado, 'vencida');
    reloj.ahora = new Date('2026-11-24T15:00:00Z');
  });
});

describe(' C · bienvenida por anuncio', () => {
  const entrada = { tipo: 'anuncio', referencia: '120210000001', nombre: 'Promo servicio c', enfoque: 'Cuéntale primero cómo funciona la asesoría de este mes.', promocionId: null, habilitada: true };

  it('sin nada configurado o apagada, el agente no recibe enfoque', async () => {
    assert.deepEqual(await bienvenidas.paraElAgente({ anuncioId: '120210000001', titular: 'Servicio C' }), { enfoque: null, promocionId: null });
    await bienvenidas.guardar(ctx(), null, { ...entrada, habilitada: false });
    assert.equal((await bienvenidas.paraElAgente({ anuncioId: '120210000001', titular: null })).enfoque, null);
  });

  it('por id de anuncio y por palabra de campaña; el anuncio concreto gana', async () => {
    const [b] = await bienvenidas.listar(ctx());
    await bienvenidas.guardar(ctx(), b!.id, entrada);
    await bienvenidas.guardar(ctx(), null, { tipo: 'campana', referencia: 'servicio c', nombre: 'Campaña', enfoque: 'Habla de la asesoría de la campaña de noviembre.', promocionId: null, habilitada: true });
    assert.match((await bienvenidas.paraElAgente({ anuncioId: '120210000001', titular: 'Servicio C Corporal' })).enfoque ?? '', /asesoría de este mes/);
    assert.match((await bienvenidas.paraElAgente({ anuncioId: '999', titular: 'SERVICIO C corporal' })).enfoque ?? '', /campaña de noviembre/);
    assert.equal((await bienvenidas.paraElAgente({ anuncioId: '999', titular: 'Otro anuncio' })).enfoque, null);
    await assert.rejects(() => bienvenidas.guardar(ctx(), null, entrada), /Ya hay una bienvenida/);
  });

  it('la promoción ligada solo va si está vigente hoy', async () => {
    const proc = randomUUID();
    await pg.query(`INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica) VALUES ($1,$2,'P-D338','Servicio C','Corporal','Descripción inventada')`, [proc, cuentaId]);
    const promo = randomUUID();
    await pg.query(`INSERT INTO promociones (id, cuenta_id, servicio_id, descripcion, inicio, fin, habilitada) VALUES ($1,$2,$3,'Descripción inventada de la promoción', current_date - 1, current_date + 5, true)`, [promo, cuentaId, proc]);
    const [b] = (await bienvenidas.listar(ctx())).filter(x => x.tipo === 'anuncio');
    await bienvenidas.guardar(ctx(), b!.id, { ...entrada, promocionId: promo });
    assert.equal((await bienvenidas.paraElAgente({ anuncioId: '120210000001', titular: null })).promocionId, promo);
    await pg.query(`UPDATE promociones SET habilitada = false WHERE id = $1`, [promo]);
    assert.equal((await bienvenidas.paraElAgente({ anuncioId: '120210000001', titular: null })).promocionId, null);
    assert.equal((await bienvenidas.listar(ctx())).find(x => x.id === b!.id)?.promocionDescripcion, 'Descripción inventada de la promoción');
  });

  it('valida lo que se guarda', async () => {
    await assert.rejects(() => bienvenidas.guardar(ctx(), null, { ...entrada, referencia: 'a b!', enfoque: 'corto' }), /bienvenida/);
  });
});

describe('por HTTP con la guardia real: un permiso por módulo', () => {
  let app: INestApplication;
  let base = '';
  const personas: Record<string, { id: string; rol: NombreRol }> = {};
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const ROLES: Record<string, string[]> = { admin: ['ADMIN'], gestoraIa: ['IA'], asesora: ['ASESOR'], auditoria: ['AUDITORIA'], profesional: ['PROFESIONAL'], sinRol: [] };

  before(async () => {
    for (const [nombre, roles] of Object.entries(ROLES)) personas[nombre] = { id: await crearUsuario(pg, cuentaId, `${nombre} [EJEMPLO]`, roles), rol: 'user' };
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, db as never);
    @Module({
      controllers: [ControladorAlertasTurnoPanel, ControladorListaEsperaPanel, ControladorBienvenidaAnuncioPanel],
      providers: [
        { provide: CasosAlertasTurno, useValue: alertas },
        { provide: CasosListaEspera, useValue: lista },
        { provide: CasosBienvenidaAnuncio, useValue: bienvenidas },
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

  async function pedir(metodo: string, nombre: string, ruta: string, cuerpo?: unknown): Promise<number> {
    const p = personas[nombre]!;
    const r = await fetch(`${base}/api${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuentaId },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    return r.status;
  }

  it('alertas al turno: solo «Inteligencia artificial» (403 a los demás, también a quien solo ve)', async () => {
    for (const nombre of ['asesora', 'auditoria', 'profesional', 'sinRol']) {
      assert.equal(await pedir('GET', nombre, '/ia/alertas-turno'), 403, nombre);
      assert.equal(await pedir('PATCH', nombre, '/ia/alertas-turno', { activo: true }), 403, nombre);
      assert.equal(await pedir('POST', nombre, '/ia/alertas-turno/franjas', {}), 403, nombre);
      assert.equal(await pedir('DELETE', nombre, `/ia/alertas-turno/franjas/${randomUUID()}`), 403, nombre);
    }
    for (const nombre of ['admin', 'gestoraIa']) assert.equal(await pedir('GET', nombre, '/ia/alertas-turno'), 200, nombre);
    assert.equal(await pedir('PATCH', 'gestoraIa', '/ia/alertas-turno', { motivos: ['queja'] }), 200);
    assert.equal(await pedir('PATCH', 'gestoraIa', '/ia/alertas-turno', { motivos: ['nada'] }), 422);
  });

  it('lista de espera: ver y resolver con «Agenda de la IA»; las reglas, solo con «Reglas de la agenda»; Auditoría no escribe', async () => {
    for (const nombre of ['profesional', 'sinRol', 'gestoraIa']) {
      assert.equal(await pedir('GET', nombre, '/agenda-ia/lista-espera'), 403, nombre);
      assert.equal(await pedir('POST', nombre, `/agenda-ia/lista-espera/${randomUUID()}/accion`, { accion: 'avisada' }), 403, nombre);
    }
    for (const nombre of ['admin', 'asesora', 'auditoria']) assert.equal(await pedir('GET', nombre, '/agenda-ia/lista-espera'), 200, nombre);
    assert.equal(await pedir('POST', 'auditoria', `/agenda-ia/lista-espera/${randomUUID()}/accion`, { accion: 'avisada' }), 403);
    assert.equal(await pedir('POST', 'asesora', `/agenda-ia/lista-espera/${randomUUID()}/accion`, { accion: 'avisada' }), 404);
    assert.equal(await pedir('PATCH', 'asesora', '/agenda-ia/lista-espera/ajustes', { iaAvisa: false }), 403);
    assert.equal(await pedir('PATCH', 'admin', '/agenda-ia/lista-espera/ajustes', { vigenciaDias: 45 }), 200);
    assert.equal(await pedir('PATCH', 'admin', '/agenda-ia/lista-espera/ajustes', { vigenciaDias: 0 }), 422);
  });

  it('bienvenida por anuncio: ver con «Promociones»; crear, editar y borrar solo con administrar', async () => {
    const nueva = { tipo: 'campana', referencia: 'paquete', nombre: 'Paquete', enfoque: 'Habla de la asesoría de paquete.', promocionId: null, habilitada: false };
    for (const nombre of ['profesional', 'sinRol', 'gestoraIa']) assert.equal(await pedir('GET', nombre, '/promociones/bienvenidas'), 403, nombre);
    for (const nombre of ['asesora', 'auditoria']) {
      assert.equal(await pedir('GET', nombre, '/promociones/bienvenidas'), 200, nombre);
      assert.equal(await pedir('POST', nombre, '/promociones/bienvenidas', nueva), 403, nombre);
      assert.equal(await pedir('PUT', nombre, `/promociones/bienvenidas/${randomUUID()}`, nueva), 403, nombre);
      assert.equal(await pedir('DELETE', nombre, `/promociones/bienvenidas/${randomUUID()}`), 403, nombre);
    }
    assert.equal(await pedir('POST', 'admin', '/promociones/bienvenidas', nueva), 200);
    assert.equal(await pedir('POST', 'admin', '/promociones/bienvenidas', { ...nueva, referencia: 'x' }), 422);
    assert.equal(await pedir('DELETE', 'admin', `/promociones/bienvenidas/${randomUUID()}`), 404);
  });
});
