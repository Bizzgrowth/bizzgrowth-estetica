import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { sondaChatwoot, type DependenciasSondas } from '../src/modulos/supervision/sondas-integraciones';

/**
 * lista única fila 18 (medido en producción en solo lectura): el CRM lee Chatwoot con un token
 * de agente que solo ve las bandejas de las que es miembro; una línea por QR conectada después (la 8) no entraba al CRM
 * y nadie lo veía. La sonda de Chatwoot de Supervisión › Conexiones compara lo que ve ese token con lo que ve el de
 * administración y lo dice, sin cambiar el color. Sin red: `fetch` es un doble. Datos inventados.
 */

const ADMIN = 'token-admin-de-prueba';
const LECTURA = 'token-lectura-de-prueba';
const bandeja = (id: number, name: string, channel_type = 'Channel::Api') => ({ id, name, channel_type });

function dep(o: { lectura?: string; bandejasCrm?: string; conAdmin?: unknown[]; conLectura?: unknown[]; fallaAdmin?: boolean } = {}): DependenciasSondas & { llamadas: string[] } {
  const llamadas: string[] = [];
  return {
    llamadas,
    entorno: { CHATWOOT_TOKEN_LECTURA: o.lectura ?? LECTURA, CHATWOOT_BANDEJAS_CRM: o.bandejasCrm ?? '' },
    configuracion: { chatwoot: { url: 'http://chatwoot.invalid', token: ADMIN, cuentaId: '1' } as never, agenteTokenServicio: null as never },
    consultarBase: async () => undefined,
    tiempoMs: 1_000,
    fetch: async (url, init) => {
      const token = (init.headers as Record<string, string>)['api_access_token'];
      llamadas.push(`${new URL(url).pathname} ${token === ADMIN ? 'admin' : 'lectura'}`);
      if (url.endsWith('/profile')) return new Response(JSON.stringify({ id: 11 }), { status: 200 });
      if (token === ADMIN && o.fallaAdmin) return new Response('{}', { status: 500 });
      const payload = token === ADMIN ? (o.conAdmin ?? []) : (o.conLectura ?? []);
      return new Response(JSON.stringify({ payload }), { status: 200 });
    },
  };
}

describe('fila 18: Supervisión dice qué línea no lee el CRM', () => {
  it('una línea que solo ve el administrador: aviso en palabras simples, el color sigue en verde', async () => {
    const d = dep({
      conAdmin: [bandeja(4, 'WhatsApp B', 'Channel::Whatsapp'), bandeja(6, 'WhatsApp 304 B', 'Channel::Whatsapp'), bandeja(8, 'Línea QR_VENTAS [EJEMPLO]')],
      conLectura: [bandeja(4, 'WhatsApp B', 'Channel::Whatsapp'), bandeja(6, 'WhatsApp 304 B', 'Channel::Whatsapp')],
    });
    const item = await sondaChatwoot(d);
    assert.equal(item.estado, 'ok');
    assert.equal(item.aviso, 'El CRM no lee la línea 8 «Línea QR_VENTAS [EJEMPLO]»: sus conversaciones no entran al CRM ni al pipeline. Se registra en Conexiones, con «Registrar en el CRM».');
    assert.ok(!JSON.stringify(item).includes(ADMIN), 'nunca el token');
  });

  it('si lee todas, o no hay token de lectura propio, o una lectura falla: sin aviso', async () => {
    const todas = [bandeja(4, 'WhatsApp B', 'Channel::Whatsapp')];
    assert.equal((await sondaChatwoot(dep({ conAdmin: todas, conLectura: todas }))).aviso, undefined);
    const sinPropio = dep({ lectura: ADMIN, conAdmin: [...todas, bandeja(8, 'QR_VENTAS')], conLectura: todas });
    assert.equal((await sondaChatwoot(sinPropio)).aviso, undefined);
    assert.deepEqual(sinPropio.llamadas, ['/api/v1/profile admin'], 'con un solo token no se piden las bandejas');
    assert.equal((await sondaChatwoot(dep({ fallaAdmin: true, conLectura: todas }))).aviso, undefined);
  });

  it('una bandeja de WhatsApp dejada fuera a propósito (CHATWOOT_BANDEJAS_CRM) no se avisa; una por QR, sí', async () => {
    const d = dep({ bandejasCrm: '4', conAdmin: [bandeja(4, 'A', 'Channel::Whatsapp'), bandeja(9, 'Otra', 'Channel::Whatsapp'), bandeja(8, 'QR_VENTAS')], conLectura: [bandeja(4, 'A', 'Channel::Whatsapp')] });
    assert.match((await sondaChatwoot(d)).aviso ?? '', /^El CRM no lee la línea 8 «QR_VENTAS»/);
  });

  it('el panel enseña el aviso de cualquier conexión (no solo el del modelo)', () => {
    // El estado de cada conexión vive en «Conexiones» (su fila de servicios); «Supervisión» solo avisa de las fallas.
    const panel = readFileSync(join(__dirname, '..', '..', 'frontend-crm', 'src', 'app', 'paginas', 'panel', 'conexiones', 'servicios', 'estado-servicios.component.ts'), 'utf8');
    assert.match(panel, /item\.aviso \? \{ \.\.\.fila, aviso: item\.aviso \} : fila/);
  });
});
