import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { marcadoresDesconocidos, textoFinalRespuesta, type DatosRespuestasRapidas } from '../../contratos/src/index';
import { AdministracionChatwoot } from '../src/integraciones/chatwoot';
import { CasosRespuestasRapidas } from '../src/modulos/respuestas-rapidas/casos-respuestas-rapidas';
import { ControladorRespuestasRapidas } from '../src/modulos/respuestas-rapidas/controlador-respuestas-rapidas';
import { patronDeTexto } from '../src/modulos/respuestas-rapidas/plan-respuestas-rapidas';
import { ARCHIVO_RESPUESTAS_INICIALES, respuestasIniciales } from '../src/modulos/respuestas-rapidas/repositorio-respuestas-rapidas';
import { SincronizadorRespuestasRapidas } from '../src/modulos/respuestas-rapidas/sincronizador-respuestas-rapidas';
import { Auditor } from '../src/nucleo/auditor';
import type { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO } from '../src/nucleo/decoradores';
import { contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Respuestas rápidas de Chatwoot editadas en el CRM (184), contra PostgreSQL real (PGlite, migraciones del migrador) y
 * un Chatwoot simulado por HTTP que guarda las respuestas predefinidas y anota cada llamada. Sin colas: lo que se encola
 * en producción corre aquí en segundo plano. Datos inventados (.invalid).
 */

const RAIZ_BACKEND = join(__dirname, '..');
const TOKEN = 'tokChatwootSimuladoxxxxxx';

interface Predefinida {
  id: number;
  short_code: string;
  content: string;
}

/** Chatwoot simulado: `canned_responses` de la cuenta 1. `caido` responde 503 a todo. */
class ChatwootSimulado {
  respuestas: Predefinida[] = [];
  llamadas: string[] = [];
  caido = false;
  private siguiente = 1;
  private servidor!: Server;
  url = '';

  async arrancar(): Promise<void> {
    this.servidor = createServer((req, res) => void this.atender(req, res));
    await new Promise<void>(r => this.servidor.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.servidor.address() as AddressInfo).port}`;
  }

  parar(): Promise<void> {
    return new Promise(r => this.servidor.close(() => r()));
  }

  reiniciar(): void {
    this.respuestas = [];
    this.llamadas = [];
    this.caido = false;
  }

  /** Una creada a mano en Chatwoot. */
  aMano(codigo: string, texto: string): Predefinida {
    const r = { id: this.siguiente++, short_code: codigo, content: texto };
    this.respuestas.push(r);
    return r;
  }

  escrituras(): string[] {
    return this.llamadas.filter(l => !l.startsWith('GET'));
  }

  private async atender(req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    let cuerpo = '';
    for await (const trozo of req) cuerpo += trozo;
    const responder = (codigo: number, datos?: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(datos === undefined ? '' : JSON.stringify(datos));
    };
    const m = /^\/api\/v1\/accounts\/1\/canned_responses(?:\/(\d+))?$/.exec(req.url ?? '');
    if (this.caido) return responder(503, { error: 'caído' });
    if (req.headers['api_access_token'] !== TOKEN) return responder(401, { error: 'token' });
    if (!m) return responder(404, {});
    const id = m[1] ? Number(m[1]) : null;
    this.llamadas.push(`${req.method} ${id ?? ''}`.trim());
    const datos = cuerpo ? (JSON.parse(cuerpo) as { canned_response: { short_code: string; content: string } }).canned_response : null;
    if (req.method === 'GET' && id === null) return responder(200, this.respuestas);
    if (req.method === 'POST' && datos) {
      if (this.respuestas.some(r => r.short_code === datos.short_code)) return responder(422, { message: 'Short code has already been taken' });
      return responder(200, this.aMano(datos.short_code, datos.content));
    }
    const r = this.respuestas.find(x => x.id === id);
    if (!r) return responder(404, {});
    if (req.method === 'PATCH' && datos) {
      if (this.respuestas.some(x => x.short_code === datos.short_code && x.id !== id)) return responder(422, {});
      Object.assign(r, { short_code: datos.short_code, content: datos.content });
      return responder(200, r);
    }
    if (req.method === 'DELETE') {
      this.respuestas = this.respuestas.filter(x => x.id !== id);
      return responder(200);
    }
    return responder(404, {});
  }
}

let pg: PGlite;
const chatwoot = new ChatwootSimulado();
let sincronizador: SincronizadorRespuestasRapidas;
let casos: CasosRespuestasRapidas;

/** Un negocio con precio, los dos enlaces de la secuencia encendidos y una gerente con el permiso del módulo. */
async function negocio(precio = 150_000) {
  const cuentaId = await crearCuenta(pg, precio);
  const usuario = await crearUsuario(pg, cuentaId, 'Gerente [EJEMPLO]', ['ADMIN']);
  for (const [clave, url, texto] of [
    ['enlace-terminos-web', 'https://negocio.invalid/terminos/', 'Te comparto nuestros términos y condiciones:'],
    ['enlace-politica-compra', 'https://negocio.invalid/politica/', 'Esta es nuestra política de compra:'],
  ] as const) {
    await pg.query(
      `INSERT INTO material_agente (id, cuenta_id, clave, tipo, titulo, cuando_enviar, texto_al_enviar, url, por_confirmar, activo)
       VALUES ($1, $2, $3, 'enlace', $4, 'Cuando pregunte', $5, $6, false, true)`,
      [randomUUID(), cuentaId, clave, `Enlace ${clave}`, texto, url],
    );
  }
  return { cuentaId, contexto: contextoDe(cuentaId, usuario, 'user', 'Gerente') };
}

const enChatwoot = (codigo: string) => chatwoot.respuestas.find(r => r.short_code === codigo);
const fila = async (cuentaId: string, codigo: string) =>
  (await pg.query<{ id: string; estado_chatwoot: string; motivo: string | null; version: number }>(`SELECT id, estado_chatwoot, motivo, version FROM respuestas_rapidas WHERE cuenta_id = $1 AND codigo = $2`, [cuentaId, codigo])).rows[0];
const auditoria = async (cuentaId: string, accion: string) =>
  (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en`, [cuentaId, accion])).rows;

/** Espera a que la sincronización pedida en segundo plano termine. */
async function esperarSincronizada(cuentaId: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const r = await pg.query<{ listo: boolean }>(
      `SELECT (en_curso_hasta IS NULL AND ultimo_intento_en IS NOT NULL AND ultimo_intento_en >= solicitada_en) AS listo FROM respuestas_rapidas_sincronizacion WHERE cuenta_id = $1`,
      [cuentaId],
    );
    if (r.rows[0]?.listo) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('la sincronización no terminó');
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await chatwoot.arrancar();
  const db = comoBaseDatos(pg) as any;
  const configuracion = { chatwoot: { url: chatwoot.url, token: TOKEN, cuentaId: '1' } } as unknown as Configuracion;
  sincronizador = new SincronizadorRespuestasRapidas(db, new Auditor(db), new AdministracionChatwoot(configuracion), null);
  sincronizador.raiz = RAIZ_BACKEND;
  casos = new CasosRespuestasRapidas(db, new Auditor(db), sincronizador);
});

after(async () => {
  await chatwoot.parar();
  await pg.close();
});

beforeEach(() => chatwoot.reiniciar());

describe('la lista inicial y los marcadores', () => {
  it('las respuestas iniciales pasan a marcadores del CRM y no llevan precios escritos', () => {
    const iniciales = respuestasIniciales(readFileSync(join(RAIZ_BACKEND, ARCHIVO_RESPUESTAS_INICIALES), 'utf8'));
    assert.deepEqual(iniciales.map(r => r.codigo).sort(), ['asesoria', 'despedida', 'gracias', 'pago-comprobante']);
    for (const r of iniciales) {
      assert.deepEqual(marcadoresDesconocidos(r.texto), [], `/${r.codigo}`);
      assert.doesNotMatch(r.texto, /\[\[|\{\{|\d{2,3}\.000|\$\s?\d/, `/${r.codigo} lleva un precio escrito o un marcador viejo`);
    }
    assert.deepEqual(iniciales.filter(r => r.texto.includes('{precio_asesoria}')).map(r => r.codigo), ['asesoria']);
  });

  it('rellena precio, nombre y enlaces; sin el dato dice qué falta; reconoce como nuestra la publicada con otro precio', () => {
    const datos: DatosRespuestasRapidas = {
      precioAsesoriaCop: 180_000,
      politicaDatos: 'https://negocio.invalid/datos',
      enlaces: [{ clave: 'enlace-x', titulo: 'Términos', url: 'https://negocio.invalid/t', texto: 'Mira:', encendido: true }],
      servicios: [{ id: '11111111-1111-4111-8111-111111111111', nombre: 'Labios', activo: false }],
    };
    assert.deepEqual(textoFinalRespuesta('Hola {nombre_cliente}, cuesta {precio_asesoria}. {texto_enlace:enlace-x} {enlace:enlace-x}', datos, null), {
      ok: true,
      texto: 'Hola {{contact.first_name}}, cuesta 180.000. Mira: https://negocio.invalid/t',
    });
    assert.deepEqual(textoFinalRespuesta('{{contact.name}} y {{agent_name}}', datos, null), { ok: true, texto: '{{contact.name}} y {{agent_name}}' });
    assert.equal(textoFinalRespuesta('{precio_asesoria}', { ...datos, precioAsesoriaCop: null }, null).ok, false);
    assert.match((textoFinalRespuesta('{enlace:enlace-x}', { ...datos, enlaces: [{ ...datos.enlaces[0]!, encendido: false }] }, null) as { motivo: string }).motivo, /apagado/);
    assert.match((textoFinalRespuesta('{servicio}', datos, '11111111-1111-4111-8111-111111111111') as { motivo: string }).motivo, /inactivo/);
    assert.deepEqual(marcadoresDesconocidos('{precio} {enlace} {servicio:x}'), ['{precio}', '{enlace}', '{servicio:x}']);
    assert.ok(patronDeTexto('Cuesta {precio_asesoria} pesos {enlace:a}').test('Cuesta 150.000 pesos https://negocio.invalid/x'));
    assert.ok(!patronDeTexto('Cuesta {precio_asesoria} pesos').test('Cuesta 150.000 pesos con descuento'));
  });

  it('las rutas piden el permiso del módulo de Inteligencia artificial', () => {
    for (const metodo of ['listar', 'plan', 'interruptor', 'ahora', 'crear', 'editar', 'reemplazar', 'eliminar'] as const) {
      assert.equal(Reflect.getMetadata(PERMISO, ControladorRespuestasRapidas.prototype[metodo]), 'ia:gestionar', metodo);
    }
  });
});

describe('sincronización con Chatwoot', () => {
  it('apagada al nacer: carga la lista, no escribe nada en Chatwoot; el plan dice qué haría y encender lo hace, sin tocar las hechas a mano', async () => {
    const { cuentaId, contexto } = await negocio();
    const propia = chatwoot.aMano('promo-navidad', 'Texto del negocio [EJEMPLO]');
    chatwoot.aMano('gracias', 'Gracias con otro texto, hecho a mano [EJEMPLO]');
    const lista = await casos.listar(contexto);
    assert.equal(lista.items.length, 4);
    assert.equal(lista.sincronizacion.activa, false);
    assert.equal(await sincronizador.solicitar(cuentaId, 'prueba'), false);
    assert.equal((await sincronizador.sincronizar(cuentaId, 'manual')).estado, 'apagada');

    const plan = await casos.plan(contexto);
    assert.equal(plan.crear.length, 3);
    assert.deepEqual(plan.ajenas, ['gracias']);
    assert.deepEqual(chatwoot.escrituras(), [], 'ni el plan ni lo apagado escriben');

    const estado = await casos.interruptor(contexto, { activa: true });
    assert.equal(estado.activa, true);
    assert.equal(estado.estado, 'ok');
    assert.equal(chatwoot.respuestas.length, 5);
    assert.equal(enChatwoot('asesoria')?.content.includes('150.000 pesos'), true);
    assert.deepEqual(enChatwoot('promo-navidad'), propia, 'la hecha a mano sigue igual');
    assert.equal(enChatwoot('gracias')?.content, 'Gracias con otro texto, hecho a mano [EJEMPLO]');
    assert.equal((await fila(cuentaId, 'gracias'))?.estado_chatwoot, 'ajena');
    const [audit] = await auditoria(cuentaId, 'respuestas_rapidas_sincronizadas');
    assert.equal(audit.despues.origen, 'encendido');
    assert.equal(audit.despues.creadas, 3);
    assert.equal(audit.despues.ajenas, 1);
  });

  it('cambiar el precio en el CRM actualiza solo la que lo usa; la que cargó otro script antes se adopta, no se duplica', async () => {
    const { cuentaId, contexto } = await negocio();
    const previa = chatwoot.aMano('asesoria', 'La cita inicial tiene un costo de 120.000 pesos.');
    await casos.interruptor(contexto, { activa: true });
    assert.equal(enChatwoot('asesoria')?.id, previa.id);
    assert.match(enChatwoot('asesoria')!.content, /150\.000/);
    chatwoot.llamadas = [];

    await pg.query(`UPDATE ajustes_cuenta SET costo_asesoria_cop = 200000 WHERE cuenta_id = $1`, [cuentaId]);
    assert.equal(await sincronizador.solicitar(cuentaId, 'precio de la asesoría'), true);
    await esperarSincronizada(cuentaId);
    assert.equal(chatwoot.escrituras().length, 1);
    assert.ok(chatwoot.escrituras().every(l => l.startsWith('PATCH')));
    assert.match(enChatwoot('asesoria')!.content, /200\.000/);

    // Sin precio: no se deja un precio viejo en Chatwoot; vuelve sola cuando hay precio.
    await pg.query(`UPDATE ajustes_cuenta SET costo_asesoria_cop = 0 WHERE cuenta_id = $1`, [cuentaId]);
    await sincronizador.sincronizar(cuentaId, 'manual');
    assert.equal(enChatwoot('asesoria'), undefined);
    assert.equal((await fila(cuentaId, 'asesoria'))?.estado_chatwoot, 'pendiente');
    assert.match((await fila(cuentaId, 'asesoria'))!.motivo!, /precio/);
  });

  it('editar texto y código, apagar y borrar: Chatwoot sigue al CRM; la cambiada a mano no se pisa salvo que se pida', async () => {
    const { cuentaId, contexto } = await negocio();
    await casos.listar(contexto);
    await casos.interruptor(contexto, { activa: true });

    // Nueva, con marcadores.
    const nueva = await casos.crear(contexto, { codigo: '/Spa-Cierre', titulo: 'Cierre del spa', grupo: 'Spa', texto: 'Hola {nombre_cliente}, la asesoría cuesta {precio_asesoria}.' });
    assert.equal(nueva.codigo, 'spa-cierre');
    await assert.rejects(casos.crear(contexto, { codigo: 'x1', titulo: 'Mal', grupo: 'Spa', texto: 'Con {precio}' }), /Revisa/);
    await assert.rejects(casos.crear(contexto, { codigo: 'spa-cierre', titulo: 'Otra', grupo: 'Spa', texto: 'Texto' }), /Ya hay una respuesta/);
    await esperarSincronizada(cuentaId);
    assert.equal(enChatwoot('spa-cierre')?.content, 'Hola {{contact.first_name}}, la asesoría cuesta 150.000.');

    // Cambiar el código: la misma respuesta de Chatwoot cambia de código (no queda la vieja).
    const id = enChatwoot('spa-cierre')!.id;
    await casos.editar(contexto, nueva.id, { codigo: 'cierre-spa', version: nueva.version });
    await esperarSincronizada(cuentaId);
    assert.equal(enChatwoot('spa-cierre'), undefined);
    assert.equal(enChatwoot('cierre-spa')?.id, id);
    await assert.rejects(casos.editar(contexto, nueva.id, { titulo: 'Viejo', version: nueva.version }), /Otra persona/);

    // Alguien cambia a mano una nuestra: no se pisa; «reemplazar» sí la pisa.
    enChatwoot('gracias')!.content = 'Cambiada a mano [EJEMPLO]';
    await casos.editar(contexto, (await fila(cuentaId, 'gracias'))!.id, { titulo: 'Gracias (nuevo título)' });
    await esperarSincronizada(cuentaId);
    assert.equal(enChatwoot('gracias')?.content, 'Cambiada a mano [EJEMPLO]');
    assert.equal((await fila(cuentaId, 'gracias'))?.estado_chatwoot, 'ajena');
    await casos.reemplazarAjena(contexto, (await fila(cuentaId, 'gracias'))!.id);
    await esperarSincronizada(cuentaId);
    assert.notEqual(enChatwoot('gracias')?.content, 'Cambiada a mano [EJEMPLO]');
    assert.equal((await fila(cuentaId, 'gracias'))?.estado_chatwoot, 'en_chatwoot');

    // Apagar la quita; borrar la quita y la fila desaparece.
    const despedida = (await fila(cuentaId, 'despedida'))!;
    await casos.editar(contexto, despedida.id, { activa: false });
    await esperarSincronizada(cuentaId);
    assert.equal(enChatwoot('despedida'), undefined);
    await casos.eliminar(contexto, nueva.id);
    await esperarSincronizada(cuentaId);
    assert.equal(enChatwoot('cierre-spa'), undefined);
    assert.equal(await fila(cuentaId, 'cierre-spa'), undefined);
    assert.equal((await auditoria(cuentaId, 'respuesta_rapida_eliminada')).length, 1);
  });

  it('Chatwoot caído: queda el error, la cola reintenta y en el último intento sale un correo a «Avisos de la plataforma» (uno solo); al volver, otro', async () => {
    const { cuentaId, contexto } = await negocio();
    await pg.query(`INSERT INTO avisos_plataforma (id, destinatarios) VALUES (1, ARRAY['gerencia@negocio.invalid']) ON CONFLICT (id) DO UPDATE SET destinatarios = EXCLUDED.destinatarios`);
    await casos.interruptor(contexto, { activa: true });
    chatwoot.caido = true;
    await pg.query(`UPDATE ajustes_cuenta SET costo_asesoria_cop = 210000 WHERE cuenta_id = $1`, [cuentaId]);
    const correos = async () =>
      (await pg.query<{ destinatarios: string[]; correo: any }>(`SELECT destinatarios, correo FROM avisos_marketing_envios WHERE cuenta_id = $1 ORDER BY creado_en`, [cuentaId])).rows;

    await assert.rejects(sincronizador.trabajo({ cuentaId }, { attemptsMade: 0, opts: { attempts: 5 } }));
    assert.equal((await correos()).length, 0, 'en un intento intermedio todavía no se avisa');
    const lista = await casos.listar(contexto);
    assert.equal(lista.sincronizacion.estado, 'error');
    assert.equal(lista.sincronizacion.error, 'Chatwoot respondió con un error (código 503).');
    await assert.rejects(sincronizador.trabajo({ cuentaId }, { attemptsMade: 4, opts: { attempts: 5 } }));
    await assert.rejects(sincronizador.trabajo({ cuentaId }, { attemptsMade: 4, opts: { attempts: 5 } }));
    const [fallo, ...otros] = await correos();
    assert.equal(otros.length, 0, 'un correo por caída');
    assert.deepEqual(fallo!.destinatarios, ['gerencia@negocio.invalid']);
    assert.equal(fallo!.correo.tipo, 'reporte');
    assert.match(fallo!.correo.nota, /Actualizar ahora/);
    assert.equal((await auditoria(cuentaId, 'respuestas_rapidas_sincronizacion_fallida')).length, 3);

    chatwoot.caido = false;
    assert.deepEqual(await sincronizador.vuelta().then(r => r.cuentas >= 1), true);
    const todos = await correos();
    assert.equal(todos.length, 2);
    assert.match(todos[1]!.correo.asunto, /al día/);
    assert.match(enChatwoot('asesoria')!.content, /210\.000/);
    assert.equal((await casos.listar(contexto)).sincronizacion.estado, 'ok');
  });
});
