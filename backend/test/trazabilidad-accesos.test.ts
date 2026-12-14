import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { ACCIONES_DELICADAS, ACCIONES_RESERVADAS, AJUSTES_ACCESOS_101, MATRIZ_ROLES, RolAdmin, RolOwner, ROLES_NEGOCIO } from '../../contratos/src/index';
import { CONTROLADORES_BOTONES_IA } from '../src/modulos/chatwoot-botones';
import { OPCIONES_BOTONES_IA, type OpcionesBotonesIa } from '../src/modulos/chatwoot-botones/controlador-botones-ia';
import { corsConBotonesIa } from '../src/modulos/chatwoot-botones/cors';
import { leerInterruptores } from '../src/modulos/chatwoot-botones/interruptores';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosMfa } from '../src/modulos/identidad/casos-mfa';
import { CasosAccesos } from '../src/modulos/trazabilidad/casos-accesos';
import { ControladorTrazaChatwoot } from '../src/modulos/trazabilidad/controladores-accesos';
import { RegistroAccesos } from '../src/modulos/trazabilidad/registro-accesos';
import { TrabajosAccesos, type UsuarioChatwootLeido } from '../src/modulos/trazabilidad/trabajos-accesos';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Configuracion } from '../src/nucleo/configuracion';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { conTraza, ipDelCliente, leerAgente, marcaDispositivo, trazaDePeticion } from '../src/nucleo/traza';
import { cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * TRAZABILIDAD: historial de accesos y contexto de las acciones delicadas. Datos inventados
 * ([EJEMPLO], .invalid, direcciones IP de documentación 203.0.113.0/24 y 198.51.100.0/24); ninguna prueba sale a la red.
 */

const CHROME_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1';
const DISPOSITIVO = '3f2b8c1e-0a4d-4b6f-9e21-5c7d8e9f0a1b';

const traza = (ua = CHROME_WINDOWS, xff = '203.0.113.7, 172.18.0.5', dispositivo = DISPOSITIVO) =>
  trazaDePeticion({ 'x-forwarded-for': xff, 'user-agent': ua, 'x-dispositivo': dispositivo }, '172.19.0.3');

describe('traza: IP pública tras los proxies, navegador y marca del dispositivo', () => {
  it('la IP es la primera pública de derecha a izquierda; la cadena entera se guarda aparte', () => {
    // Caddy pone al cliente y el nginx del panel añade a Caddy (red Docker): gana el cliente.
    assert.deepEqual(ipDelCliente('203.0.113.7, 172.18.0.5', '172.19.0.3'), { ip: '203.0.113.7', cadena: '203.0.113.7, 172.18.0.5' });
    // Un valor inventado por el navegador queda a la izquierda del que añade Caddy: no se elige.
    assert.equal(ipDelCliente('198.51.100.66, 203.0.113.7, 172.18.0.5', '172.19.0.3').ip, '203.0.113.7');
    // Sin proxy (desarrollo): la del socket; todo privado: la primera de la izquierda.
    assert.equal(ipDelCliente('', '::ffff:203.0.113.9').ip, '203.0.113.9');
    assert.equal(ipDelCliente('192.168.1.20, 10.0.0.2', '127.0.0.1').ip, '192.168.1.20');
    // Basura en la cabecera: se ignora.
    assert.equal(ipDelCliente('no-es-ip, 203.0.113.7', '172.19.0.3').ip, '203.0.113.7');
    assert.equal(ipDelCliente('', undefined).ip, null);
  });

  it('el user-agent se lee a navegador, sistema y tipo de equipo', () => {
    assert.deepEqual(leerAgente(CHROME_WINDOWS), { navegador: 'Chrome 131', sistema: 'Windows 10/11', equipo: 'computador' });
    assert.deepEqual(leerAgente(SAFARI_IPHONE), { navegador: 'Safari 17', sistema: 'iOS 17', equipo: 'celular' });
    assert.deepEqual(leerAgente('Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36').equipo, 'tableta');
    assert.equal(leerAgente('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0').navegador, 'Edge 131');
    assert.deepEqual(leerAgente(null), { navegador: null, sistema: null, equipo: 'desconocido' });
  });

  it('.env.example trae la lectura de la base de Chatwoot, apagada', () => {
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(texto, /^CRM_CHATWOOT_BD_ACCESOS=$/m);
  });

  it('la marca del dispositivo: letras, números y guiones (8 a 64); otra cosa, nula', () => {
    assert.equal(marcaDispositivo(DISPOSITIVO), DISPOSITIVO);
    assert.equal(marcaDispositivo('corta'), null);
    assert.equal(marcaDispositivo('<script>alert(1)</script>'), null);
    assert.equal(marcaDispositivo(''), null);
  });
});

describe('permisos: «Accesos» es de Dirección, Administración y Auditoría', () => {
  it('acción reservada de Auditoría; de los roles de negocio solo AUDITORÍA; la plataforma por código', () => {
    assert.equal(ACCIONES_RESERVADAS['auditoria:accesos'], 'auditoria:leer');
    assert.deepEqual(ROLES_NEGOCIO.filter((rol) => 'auditoria:accesos' in MATRIZ_ROLES[rol]), ['AUDITORIA']);
    assert.ok(new RolAdmin().puede('auditoria:accesos'));
    assert.ok(new RolOwner().puede('auditoria:accesos'));
    assert.ok(!('auditoria:accesos' in MATRIZ_ROLES.SUPERVISOR), 'Supervisión ve Auditoría, no los accesos');
    assert.deepEqual(AJUSTES_ACCESOS_101.map((a) => `${a.rol} ${a.permiso} ${a.ambito}`), ['AUDITORIA auditoria:accesos todos']);
    for (const accion of ['ia_linea_apagada', 'ia_linea_encendida', 'ia_chat_apagada', 'kill_switch_activado', 'lead_eliminado', 'pipeline_eliminado', 'usuario_actualizado', 'roles_asignados', 'meta_capi_panel', 'promocion_apagada', 'ia_publicada']) {
      assert.ok(ACCIONES_DELICADAS.includes(accion), accion);
    }
  });
});

describe('101 en la base: auditoría con contexto, historial de accesos y retención', () => {
  let pg: PGlite;
  let db: BaseDatos;
  let cuentaId: string;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    db = comoBaseDatos(pg) as unknown as BaseDatos;
    cuentaId = await crearCuenta(pg);
  });
  after(async () => {
    await pg?.close();
  });

  it('el permiso y su fila de AUDITORÍA están en la base, como `AJUSTES_ACCESOS_101`', async () => {
    const r = await pg.query<{ f: string }>(
      `SELECT r.codigo || ' ' || rp.permiso_codigo || ' ' || rp.ambito AS f FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = 'auditoria:accesos'`,
    );
    assert.deepEqual(r.rows.map((f) => f.f), AJUSTES_ACCESOS_101.map((a) => `${a.rol} ${a.permiso} ${a.ambito}`));
  });

  it('un evento de auditoría dentro de una petición lleva su contexto; fuera (worker), no; `auditoria` no cambia', async () => {
    const auditor = new Auditor(db);
    const recurso = randomUUID();
    await conTraza(traza(), () =>
      auditor.registrar({ cuentaId, actorId: null, accion: 'lead_eliminado', recurso: 'lead', recursoId: recurso, solicitudId: randomUUID(), despues: { email: 'x@y.co', motivo: 'prueba' } }),
    );
    await auditor.registrar({ cuentaId, actorId: null, accion: 'lead_eliminado', recurso: 'lead', recursoId: randomUUID(), solicitudId: randomUUID() });
    const filas = (
      await pg.query<{ recurso_id: string; despues: Record<string, unknown> | null; ip: string | null; navegador: string | null; equipo: string | null; dispositivo: string | null; origen: string | null }>(
        `SELECT a.recurso_id, a.despues, c.ip, c.navegador, c.equipo, c.dispositivo, c.origen FROM auditoria a LEFT JOIN auditoria_contexto c ON c.auditoria_id = a.id WHERE a.accion = 'lead_eliminado' ORDER BY a.ocurrido_en`,
      )
    ).rows;
    assert.equal(filas.length, 2);
    const conContexto = filas.find((f) => f.recurso_id === recurso)!;
    assert.deepEqual({ ip: conContexto.ip, navegador: conContexto.navegador, equipo: conContexto.equipo, dispositivo: conContexto.dispositivo, origen: conContexto.origen }, {
      ip: '203.0.113.7',
      navegador: 'Chrome 131',
      equipo: 'computador',
      dispositivo: DISPOSITIVO,
      origen: 'panel',
    });
    assert.deepEqual(conContexto.despues, { motivo: 'prueba' }, 'la limpieza de siempre sigue (sin correo)');
    assert.equal(filas.find((f) => f.recurso_id !== recurso)!.ip, null, 'sin petición no hay contexto');
    await assert.rejects(pg.query(`UPDATE auditoria SET accion = 'x' WHERE recurso_id = $1`, [recurso]), /auditoria_inmutable/);
  });

  it('login del CRM: fallido con correo desconocido, contraseña mala, segundo factor, éxito, refresco y cierre', async () => {
    const usuario = await crearUsuario(pg, cuentaId, 'Asesora Uno [EJEMPLO]', ['ASESOR']);
    await pg.query(`UPDATE usuarios SET password_hash = 'hash:buena-clave-1' WHERE id = $1`, [usuario]);
    const auditor = new Auditor(db);
    const accesos = new RegistroAccesos(db);
    const hasher = { coincide: async (h: string, p: string) => h === `hash:${p}` };
    const tokens = { firmarAcceso: () => ({ token: 'acceso-de-prueba', expiraEn: 900 }) };
    const mfa = new CasosMfa(db as never, cifradorTransparente as never, auditor);
    const identidad = new CasosIdentidad(db as never, hasher as never, tokens as never, auditor, mfa, accesos);
    const correo = `${usuario}@prueba.co`;
    await pg.query(`DELETE FROM accesos`);

    await conTraza(traza(), async () => {
      await assert.rejects(identidad.entrar({ email: 'nadie@ejemplo.invalid', contrasena: 'algo-largo-1' }, randomUUID()));
      await assert.rejects(identidad.entrar({ email: correo, contrasena: 'mala-clave-1' }, randomUUID()));
    });
    const sesion = await conTraza(traza(SAFARI_IPHONE, '198.51.100.20, 172.18.0.5', '11111111-2222-3333-4444-555555555555'), () =>
      identidad.entrar({ email: correo, contrasena: 'buena-clave-1' }, randomUUID()),
    );
    assert.ok('refreshToken' in sesion);
    const refrescada = await conTraza(traza(SAFARI_IPHONE, '198.51.100.20'), () => identidad.refrescar({ refreshToken: (sesion as { refreshToken: string }).refreshToken }));
    await conTraza(traza(SAFARI_IPHONE, '198.51.100.20'), () => identidad.cerrar({ refreshToken: refrescada.refreshToken }, randomUUID()));

    const filas = (
      await pg.query<{ evento: string; resultado: string | null; usuario_id: string | null; usuario_correo: string | null; ip: string; equipo: string; dispositivo: string | null }>(
        `SELECT evento, resultado, usuario_id, usuario_correo, ip, equipo, dispositivo FROM accesos ORDER BY ocurrido_en, evento`,
      )
    ).rows;
    assert.deepEqual(
      filas.map((f) => [f.evento, f.resultado, f.usuario_id === usuario, f.ip, f.equipo]),
      [
        ['inicio_fallido', 'usuario_desconocido', false, '203.0.113.7', 'computador'],
        ['inicio_fallido', 'contrasena_incorrecta', true, '203.0.113.7', 'computador'],
        ['inicio_sesion', null, true, '198.51.100.20', 'celular'],
        ['refresco', null, true, '198.51.100.20', 'celular'],
        ['cierre_sesion', null, true, '198.51.100.20', 'celular'],
      ],
    );
    assert.equal(filas[0]!.usuario_correo, 'nadie@ejemplo.invalid', 'el correo intentado queda');
    assert.equal(filas[2]!.dispositivo, '11111111-2222-3333-4444-555555555555');

    // La pestaña: sin refrescos salvo que se pidan; por IP; por persona; por tipo.
    const casos = new CasosAccesos(db);
    const owner = contextoDe(cuentaId, randomUUID(), 'owner');
    const todo = await casos.listar(owner, { tipo: 'acceso' });
    assert.ok(!todo.items.some((i) => i.evento === 'refresco'));
    assert.equal((await casos.listar(owner, { evento: 'refresco' })).items.length, 1);
    assert.deepEqual((await casos.listar(owner, { ip: '203.0.113.', tipo: 'acceso' })).items.map((i) => i.resultado).sort(), ['contrasena_incorrecta', 'usuario_desconocido']);
    const deLaAsesora = await casos.listar(owner, { persona: 'Asesora Uno', tipo: 'acceso' });
    assert.ok(deLaAsesora.items.length >= 3 && deLaAsesora.items.every((i) => i.persona.id === usuario));
    assert.equal(deLaAsesora.items[0]!.equipo.navegador, 'Safari 17');
    // Las acciones delicadas salen con su contexto (el borrado del lead de la prueba anterior).
    const acciones = await casos.listar(owner, { tipo: 'accion', ip: '203.0.113.7' });
    assert.ok(acciones.items.some((i) => i.evento === 'lead_eliminado' && i.equipo.dispositivo === DISPOSITIVO));
    // Una persona del equipo con AUDITORÍA solo ve lo de su cuenta.
    const otra = await crearCuenta(pg);
    assert.equal((await casos.listar(contextoDe(otra, randomUUID()), {})).items.length, 0);
    await assert.rejects(casos.listar(owner, { desde: '2026-02-30' }), /Revisa el rango/);
    await assert.rejects(casos.listar(owner, { tipo: 'otro' }), /Revisa el tipo/);
  });

  it('retención: lo de más de 12 meses se borra de `accesos` y de `auditoria_contexto`; `auditoria` se queda', async () => {
    const auditor = new Auditor(db);
    const recurso = randomUUID();
    await conTraza(traza(), () => auditor.registrar({ cuentaId, actorId: null, accion: 'promocion_apagada', recurso: 'promocion', recursoId: recurso, solicitudId: randomUUID() }));
    await pg.query(`UPDATE auditoria_contexto SET ocurrido_en = now() - interval '13 months' WHERE auditoria_id = (SELECT id FROM auditoria WHERE recurso_id = $1)`, [recurso]);
    await pg.query(`INSERT INTO accesos (id, ocurrido_en, origen, evento) VALUES ($1, now() - interval '13 months', 'crm', 'inicio_sesion'), ($2, now() - interval '11 months', 'crm', 'inicio_sesion')`, [randomUUID(), randomUUID()]);
    const viejos = Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM accesos WHERE ocurrido_en < now() - interval '12 months'`)).rows[0]!.n);
    const hecho = await new TrabajosAccesos(db).retencion();
    assert.deepEqual(hecho, { accesos: viejos, contexto: 1 });
    assert.equal((await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1`, [recurso])).rows.length, 1, 'el evento sigue');
    assert.equal((await pg.query(`SELECT 1 FROM accesos WHERE ocurrido_en < now() - interval '12 months'`)).rows.length, 0);
    assert.ok((await pg.query(`SELECT 1 FROM accesos WHERE ocurrido_en > now() - interval '12 months'`)).rows.length > 0);
  });

  it('inicios de sesión de Chatwoot leídos de su base: cada cambio una vez, con su IP; leer dos veces no duplica', async () => {
    const t0 = new Date('2026-11-18T23:43:00Z');
    let usuarios: UsuarioChatwootLeido[] = [
      { id: 7, nombre: 'Cuenta de prueba [EJEMPLO]', rol: 1, sign_in_count: 4, actual_en: t0, actual_ip: '203.0.113.50', anterior_en: new Date('2026-11-17T14:00:00Z'), anterior_ip: '198.51.100.9' },
    ];
    const trabajos = new TrabajosAccesos(db, undefined, { chatwoot: { cuentaId: '1' } } as unknown as Configuracion, async () => usuarios);
    await pg.query(`DELETE FROM accesos WHERE origen = 'chatwoot'`);
    assert.deepEqual(await trabajos.leerChatwoot(), { nuevos: 2 }, 'primera lectura: el último y el anterior');
    assert.deepEqual(await trabajos.leerChatwoot(), { nuevos: 0 }, 'sin cambios, nada');
    usuarios = [{ ...usuarios[0]!, sign_in_count: 7, anterior_en: new Date('2026-11-19T01:00:00Z'), anterior_ip: '203.0.113.51', actual_en: new Date('2026-11-19T02:00:00Z'), actual_ip: '203.0.113.52' }];
    assert.deepEqual(await trabajos.leerChatwoot(), { nuevos: 2 });
    const filas = (
      await pg.query<{ ip: string; chatwoot_rol: string; detalle: Record<string, unknown> }>(
        `SELECT ip, chatwoot_rol, detalle FROM accesos WHERE origen = 'chatwoot' AND chatwoot_usuario_id = 7 ORDER BY ocurrido_en`,
      )
    ).rows;
    assert.deepEqual(filas.map((f) => f.ip), ['198.51.100.9', '203.0.113.50', '203.0.113.51', '203.0.113.52']);
    assert.equal(filas[0]!.chatwoot_rol, 'administrator');
    assert.equal(filas[3]!.detalle['inicios_sin_detalle'], 1, 'tres inicios entre lecturas: uno sin hora ni IP, y se dice');
    // Sin base de Chatwoot configurada, la vuelta no hace nada.
    assert.deepEqual(await new TrabajosAccesos(db).leerChatwoot(), { nuevos: 0 });
  });
});

//*****************************************************************//
//****  Desde Chatwoot: interruptor, «IA en este chat», panel  ****//
//*****************************************************************//

describe('desde Chatwoot: quién, IP, navegador y dispositivo en la auditoría y en los accesos', () => {
  const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
  const CHAT = 'https://chat.ejemplo.invalid';
  const ADMIN = { 'X-Cw-Access-Token': 'tok-admin', 'X-Cw-Client': 'cli-a', 'X-Cw-Uid': 'prueba@ejemplo.invalid' };
  const AGENTE = { 'X-Cw-Access-Token': 'tok-agente', 'X-Cw-Client': 'cli-b', 'X-Cw-Uid': 'asesora@ejemplo.invalid' };
  let chatwoot: Server;
  let urlChatwoot = '';
  let bots: Record<string, number | null>;
  let etiquetas: string[];
  let pg: PGlite;
  let app: INestApplication;
  let base = '';

  before(async () => {
    chatwoot = createServer((req, res) => {
      let crudo = '';
      req.on('data', (c: Buffer) => (crudo += c.toString()));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://x');
        const metodo = req.method ?? 'GET';
        const cuerpo = (crudo ? JSON.parse(crudo) : {}) as Record<string, unknown>;
        const json = (d: unknown, c = 200) => {
          res.writeHead(c, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(d));
        };
        const t = req.headers['access-token'];
        if (url.pathname === '/api/v1/profile') {
          if (t === 'tok-admin') return json({ id: 5, available_name: 'Cuenta de prueba [EJEMPLO]', accounts: [{ id: 1, role: 'administrator' }] });
          if (t === 'tok-agente') return json({ id: 9, available_name: 'Asesora [EJEMPLO]', accounts: [{ id: 1, role: 'agent' }] });
          return json({ errors: ['Invalid'] }, 401);
        }
        if (url.pathname === '/api/v1/accounts/1/conversations/42' && (t === 'tok-admin' || t === 'tok-agente')) {
          return json({ id: 42, inbox_id: 4, status: 'open', labels: etiquetas });
        }
        if (req.headers['api-access-token'] !== TOKEN_CRM) return json({ error: 'no' }, 401);
        const r = url.pathname.replace('/api/v1/accounts/1', '');
        let m = /^\/inboxes\/(\d+)\/agent_bot$/.exec(r);
        if (m) return json({ agent_bot: bots[m[1]!] ? { id: bots[m[1]!] } : {} });
        m = /^\/inboxes\/(\d+)\/set_agent_bot$/.exec(r);
        if (m && metodo === 'POST') {
          bots[m[1]!] = (cuerpo.agent_bot as number | null) ?? null;
          return json({});
        }
        if (r === '/conversations') return json({ data: { meta: {}, payload: [] } });
        return json({ error: 'no existe' }, 404);
      });
    });
    await new Promise<void>((listo) => chatwoot.listen(0, '127.0.0.1', () => listo()));
    urlChatwoot = `http://127.0.0.1:${(chatwoot.address() as AddressInfo).port}`;

    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    await crearCuenta(pg);
    const db = comoBaseDatos(pg);
    const opciones = (): OpcionesBotonesIa => ({ cuenta: { baseUrl: urlChatwoot, accountId: '1', token: TOKEN_CRM }, lineas: leerInterruptores('4:1:WhatsApp 304 [EJEMPLO]:1') });
    @Module({
      controllers: [...CONTROLADORES_BOTONES_IA, ControladorTrazaChatwoot],
      providers: [
        { provide: OPCIONES_BOTONES_IA, useFactory: opciones },
        { provide: BaseDatos, useValue: db },
        { provide: Configuracion, useValue: { chatwoot: { url: urlChatwoot, cuentaId: '1', token: TOKEN_CRM } } },
        { provide: Auditor, useValue: new Auditor(db as unknown as BaseDatos) },
        RegistroAccesos,
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    app.enableCors(corsConBotonesIa({ origin: ['https://crm.ejemplo.invalid'] }, CHAT));
    // El mismo envoltorio que el middleware de `app.module.ts`.
    app.use((req: { headers: Record<string, string>; socket: { remoteAddress?: string } }, _res: unknown, siguiente: () => void) =>
      conTraza(trazaDePeticion(req.headers, req.socket.remoteAddress), siguiente),
    );
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
    await pg?.close();
    await new Promise<void>((listo) => chatwoot.close(() => listo()));
  });

  beforeEach(() => {
    olvidarSesionesChatwoot();
    bots = { '4': 1 };
    etiquetas = [];
  });

  const pedir = (metodo: string, ruta: string, sesion: Record<string, string>, cuerpo?: unknown) =>
    fetch(`${base}/api/chatwoot-botones${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.30', 'User-Agent': CHROME_WINDOWS, 'X-Dispositivo': DISPOSITIVO, ...sesion },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });

  it('apagar la IA de una línea queda con la persona de Chatwoot, su IP, su navegador, su dispositivo y qué cambió', async () => {
    const r = await pedir('POST', '/interruptores/4', ADMIN, { encendido: false });
    assert.equal(r.status, 200);
    const fila = (
      await pg.query<{ despues: Record<string, unknown>; ip: string; navegador: string; dispositivo: string; chatwoot_usuario_id: number; chatwoot_nombre: string; chatwoot_rol: string; origen: string; sesion_ref: string }>(
        `SELECT a.despues, c.ip, c.navegador, c.dispositivo, c.chatwoot_usuario_id, c.chatwoot_nombre, c.chatwoot_rol, c.origen, c.sesion_ref
           FROM auditoria a JOIN auditoria_contexto c ON c.auditoria_id = a.id WHERE a.accion = 'ia_linea_apagada'`,
      )
    ).rows;
    assert.equal(fila.length, 1);
    assert.deepEqual(
      { ip: fila[0]!.ip, navegador: fila[0]!.navegador, dispositivo: fila[0]!.dispositivo, id: fila[0]!.chatwoot_usuario_id, nombre: fila[0]!.chatwoot_nombre, rol: fila[0]!.chatwoot_rol, origen: fila[0]!.origen },
      { ip: '203.0.113.30', navegador: 'Chrome 131', dispositivo: DISPOSITIVO, id: 5, nombre: 'Cuenta de prueba [EJEMPLO]', rol: 'administrator', origen: 'chatwoot' },
    );
    assert.match(fila[0]!.sesion_ref, /^[0-9a-f]{16}$/, 'el resumen de la sesión, nunca la sesión');
    assert.deepEqual(
      { bandeja: fila[0]!.despues.bandeja, antes: fila[0]!.despues.encendidoAntes, despues: fila[0]!.despues.encendidoDespues, quien: fila[0]!.despues.chatwootUsuarioId },
      { bandeja: '4', antes: true, despues: false, quien: 5 },
    );
    const texto = JSON.stringify(fila);
    assert.ok(!texto.includes('tok-admin') && !texto.includes('cli-a'), 'ni el token ni el client de la sesión se guardan');
  });

  it('una asesora que intenta cambiarla: 403 y queda «denegada» con su nombre', async () => {
    assert.equal((await pedir('POST', '/interruptores/4', AGENTE, { encendido: false })).status, 403);
    const r = await pg.query<{ chatwoot_nombre: string }>(
      `SELECT c.chatwoot_nombre FROM auditoria a JOIN auditoria_contexto c ON c.auditoria_id = a.id WHERE a.accion = 'ia_linea_denegada'`,
    );
    assert.deepEqual(r.rows.map((f) => f.chatwoot_nombre), ['Asesora [EJEMPLO]']);
    assert.equal(bots['4'], 1, 'la línea no se tocó');
  });

  it('«IA en este chat»: el aviso se coteja con la conversación leída con la sesión de quien pulsó', async () => {
    etiquetas = ['ia-apagada'];
    const r = await pedir('POST', '/traza/ia-chat', AGENTE, { conversacion: 42, encendida: false });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { registrado: true, estado: 'coincide' });
    const fila = (await pg.query<{ despues: Record<string, unknown> }>(`SELECT despues FROM auditoria WHERE accion = 'ia_chat_apagada'`)).rows;
    assert.equal(fila[0]!.despues.chatwootConversacionId, 42);
    assert.equal(fila[0]!.despues.chatwootUsuarioId, 9);
    // Sin sesión válida, nada.
    assert.equal((await pedir('POST', '/traza/ia-chat', { 'X-Cw-Access-Token': 'x', 'X-Cw-Client': 'y', 'X-Cw-Uid': 'z' }, { conversacion: 42, encendida: true })).status, 401);
  });

  it('«se abrió el panel»: un acceso de Chatwoot verificado; el mismo equipo en 10 minutos no se repite', async () => {
    await pg.query(`DELETE FROM accesos WHERE evento = 'panel_abierto'`);
    assert.deepEqual(await (await pedir('POST', '/traza/panel', ADMIN)).json(), { registrado: true });
    assert.deepEqual(await (await pedir('POST', '/traza/panel', ADMIN)).json(), { registrado: false });
    assert.equal((await pedir('POST', '/traza/panel', { 'X-Cw-Access-Token': 'x', 'X-Cw-Client': 'y', 'X-Cw-Uid': 'z' })).status, 401);
    const filas = (await pg.query<{ chatwoot_usuario_id: number; ip: string; dispositivo: string; equipo: string; cuenta_id: string | null }>(`SELECT chatwoot_usuario_id, ip, dispositivo, equipo, cuenta_id FROM accesos WHERE evento = 'panel_abierto'`)).rows;
    assert.equal(filas.length, 1);
    assert.deepEqual({ ...filas[0], cuenta_id: filas[0]!.cuenta_id !== null }, { chatwoot_usuario_id: 5, ip: '203.0.113.30', dispositivo: DISPOSITIVO, equipo: 'computador', cuenta_id: true });
  });

  it('CORS: el script de Chatwoot puede mandar la marca del dispositivo', async () => {
    const pre = await fetch(`${base}/api/chatwoot-botones/traza/panel`, {
      method: 'OPTIONS',
      headers: { Origin: CHAT, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-dispositivo' },
    });
    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /X-Dispositivo/);
  });
});
