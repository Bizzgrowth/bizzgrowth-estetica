import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * b: conectar-chatwoot.sh y prueba-punta-a-punta.sh eligen la bandeja
 * por id o por nombre exacto (por defecto «WhatsApp CRM»). hay más
 * de una («WhatsApp SIMULADOR»): antes uno exigía que hubiera una sola y el
 * otro tomaba la primera. Se corren los scripts de verdad con un `docker`
 * falso que ejecuta el `node` de dentro aquí mismo, contra un Chatwoot falso.
 */

const DIR = join(__dirname, '..', 'despliegue');
type Pedido = { metodo: string; ruta: string; cuerpo: string };

let servidor: Server;
let url = '';
let pedidos: Pedido[] = [];
let bandejas: { id: number; name: string }[] = [];
/** Qué bot atiende cada bandeja (id de bandeja → bot). */
let atendidas = new Map<number, { id: number; name: string }>();

before(async () => {
  servidor = createServer((req, res) => {
    let cuerpo = '';
    req.on('data', (c) => (cuerpo += c));
    req.on('end', () => {
      const ruta = (req.url ?? '').replace('/api/v1/accounts/1', '');
      pedidos.push({ metodo: req.method ?? '', ruta, cuerpo });
      const enviar = (estado: number, datos: unknown) => {
        res.writeHead(estado, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(datos));
      };
      const conectar = /^\/inboxes\/(\d+)\/set_agent_bot$/.exec(ruta);
      const bot = /^\/inboxes\/(\d+)\/agent_bot$/.exec(ruta);
      if (req.method === 'GET' && ruta === '/agent_bots') return enviar(200, [{ id: 5, name: 'Agente IA' }]);
      if (req.method === 'PATCH' && ruta === '/agent_bots/5') return enviar(200, {});
      if (req.method === 'GET' && ruta === '/inboxes') return enviar(200, { payload: bandejas });
      if (req.method === 'POST' && conectar) {
        atendidas.set(Number(conectar[1]), { id: 5, name: 'Agente IA' });
        return enviar(200, {});
      }
      if (req.method === 'GET' && bot) return enviar(200, atendidas.get(Number(bot[1])) ?? {});
      if (req.method === 'GET' && ruta === '/webhooks') return enviar(200, { payload: { webhooks: [] } });
      return enviar(404, { error: `no esperado: ${req.method} ${ruta}` });
    });
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', () => r()));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
after(() => servidor.close());

/** Un `docker exec [-i] (-e K=V)* contenedor cmd…` falso: ejecuta cmd aquí, con esas variables. */
function dockerFalso(): string {
  const dir = mkdtempSync(join(tmpdir(), 'docker-falso-'));
  const docker = join(dir, 'docker');
  writeFileSync(
    docker,
    `#!/usr/bin/env node
const a = process.argv.slice(2); let i = 1; const env = { ...process.env };
while (i < a.length) { if (a[i] === '-i') { i++; continue; } if (a[i] === '-e') { const [k, ...v] = a[i + 1].split('='); env[k] = v.join('='); i += 2; continue; } break; }
const cmd = a.slice(i + 1);
const r = require('child_process').spawnSync(cmd[0], cmd.slice(1), { env, stdio: 'inherit' });
process.exit(r.status ?? 1);
`,
  );
  chmodSync(docker, 0o755);
  return dir;
}

function correr(script: string, args: string[], entorno: Record<string, string> = {}): Promise<{ codigo: number; salida: string; error: string }> {
  const dir = dockerFalso();
  return new Promise((resolver) => {
    const hijo = spawn('bash', [join(DIR, script), ...args], {
      // MSYS2_ARG_CONV_EXCL: Git Bash (Windows) reescribe como ruta de archivo el argumento `-e RUTA=/inboxes` de
      // `docker exec` al pasarlo a un programa nativo (el `docker` falso es node: llegaba RUTA=C:/…/Git/inboxes); bash en
      // Linux, como en el servidor, no lo toca. Solo se excluyen los argumentos que empiezan por «RUTA=»; en Linux la
      // variable no existe para nadie.
      // PYTHONUTF8: el python3 de Windows escribe en una tubería con cp1252 («Otra» salía con bytes sueltos); en Linux
      // (UTF-8 o locale C, PEP 538/540) escribe UTF-8. Es el modo UTF-8 de Python, el que ya tiene en el servidor.
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CHATWOOT_URL: url, CHATWOOT_CUENTA_ID: '1', CHATWOOT_TOKEN: 't', RETIRADOS: join(dir, 'retirados.json'), MSYS2_ARG_CONV_EXCL: 'RUTA=', PYTHONUTF8: '1', ...entorno },
    });
    let salida = '';
    let error = '';
    hijo.stdout.on('data', (c) => (salida += c));
    hijo.stderr.on('data', (c) => (error += c));
    hijo.on('close', (codigo) => resolver({ codigo: codigo ?? 1, salida, error }));
  });
}

const reiniciar = (b: { id: number; name: string }[], conBot: number[] = []) => {
  pedidos = [];
  bandejas = b;
  atendidas = new Map(conBot.map((id) => [id, { id: 5, name: 'Agente IA' }]));
};
const DOS = [
  { id: 1, name: 'WhatsApp CRM' },
  { id: 2, name: 'WhatsApp SIMULADOR' },
];
const conectadas = () => pedidos.filter((p) => p.ruta.endsWith('/set_agent_bot')).map((p) => p.ruta);

describe('conectar-chatwoot.sh: conecta el bot a una bandeja concreta', () => {
  it('por defecto «WhatsApp CRM», aunque haya otras, y no toca las demás', async () => {
    reiniciar(DOS);
    const r = await correr('conectar-chatwoot.sh', ['https://agente.ejemplo/webhooks/chatwoot']);
    assert.equal(r.codigo, 0, r.error);
    assert.deepEqual(conectadas(), ['/inboxes/1/set_agent_bot']);
    assert.match(r.salida, /bandeja 1 «WhatsApp CRM» atendida por: Agente IA; otras bandejas sin tocar: 1/);
  });

  it('por nombre (argumento) o por id (variable BANDEJA)', async () => {
    reiniciar(DOS);
    assert.equal((await correr('conectar-chatwoot.sh', ['https://a/w', 'WhatsApp SIMULADOR'])).codigo, 0);
    assert.deepEqual(conectadas(), ['/inboxes/2/set_agent_bot']);
    reiniciar(DOS);
    assert.equal((await correr('conectar-chatwoot.sh', ['https://a/w'], { BANDEJA: '2' })).codigo, 0);
    assert.deepEqual(conectadas(), ['/inboxes/2/set_agent_bot']);
  });

  it('si no existe o el nombre lo tienen dos, falla sin conectar nada y dice cuáles hay', async () => {
    reiniciar(DOS);
    const r = await correr('conectar-chatwoot.sh', ['https://a/w', 'WhatsApp']);
    assert.notEqual(r.codigo, 0);
    assert.match(r.error, /bandeja «WhatsApp»: 0 coincidencias \(hay: 1 «WhatsApp CRM», 2 «WhatsApp SIMULADOR»\)/);
    assert.deepEqual(conectadas(), []);
    reiniciar([...DOS, { id: 3, name: 'WhatsApp CRM' }]);
    const doble = await correr('conectar-chatwoot.sh', ['https://a/w']);
    assert.notEqual(doble.codigo, 0);
    assert.match(doble.error, /2 coincidencias/);
    assert.deepEqual(conectadas(), []);
  });

  it('guarda los webhooks de cuenta retirados donde diga RETIRADOS', async () => {
    reiniciar(DOS);
    const dir = mkdtempSync(join(tmpdir(), 'retirados-'));
    const archivo = join(dir, 'r.json');
    assert.equal((await correr('conectar-chatwoot.sh', ['https://a/w'], { RETIRADOS: archivo })).codigo, 0);
    assert.equal(readFileSync(archivo, 'utf8').trim(), '[]');
    // Una segunda vez (otra bandeja) no pisa lo que se retiró la primera.
    writeFileSync(archivo, '[{"id":9,"url":"http://crm/webhook"}]\n');
    assert.equal((await correr('conectar-chatwoot.sh', ['https://a/w', '2'], { RETIRADOS: archivo })).codigo, 0);
    assert.match(readFileSync(archivo, 'utf8'), /"id":9/);
  });
});

describe('prueba-punta-a-punta.sh: prueba en la bandeja pedida, no en la primera', () => {
  it('por defecto «WhatsApp CRM» y comprueba que la atiende el bot (SOLO_BANDEJA=1 no crea nada)', async () => {
    reiniciar([{ id: 2, name: 'WhatsApp SIMULADOR' }, { id: 1, name: 'WhatsApp CRM' }], [1]);
    const r = await correr('prueba-punta-a-punta.sh', ['https://a/w'], { SOLO_BANDEJA: '1' });
    assert.equal(r.codigo, 0, r.error);
    assert.match(r.salida, /== bandeja 1 «WhatsApp CRM», atendida por «Agente IA»/);
    assert.ok(pedidos.every((p) => p.metodo === 'GET'), 'no crea contactos ni conversaciones');
  });

  it('una bandeja que no atiende el bot, una que no existe o un nombre repetido: falla antes de crear nada', async () => {
    reiniciar(DOS, [1]);
    const sinBot = await correr('prueba-punta-a-punta.sh', ['https://a/w', '2'], { SOLO_BANDEJA: '1' });
    assert.equal(sinBot.codigo, 1);
    assert.match(sinBot.error, /no la atiende el agent bot/);
    const noExiste = await correr('prueba-punta-a-punta.sh', ['https://a/w'], { SOLO_BANDEJA: '1', BANDEJA: 'Otra' });
    assert.equal(noExiste.codigo, 1);
    assert.match(noExiste.error, /bandeja «Otra»: 0 coincidencias/);
    reiniciar([...DOS, { id: 3, name: 'WhatsApp CRM' }], [1, 3]);
    const repetido = await correr('prueba-punta-a-punta.sh', ['https://a/w']);
    assert.equal(repetido.codigo, 1);
    assert.match(repetido.error, /2 coincidencias/);
    assert.ok(pedidos.every((p) => p.metodo === 'GET'));
  });
});
