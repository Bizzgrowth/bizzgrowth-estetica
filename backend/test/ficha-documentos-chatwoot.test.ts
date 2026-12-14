import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { TEXTO_ENVIO_DEFECTO } from '../../contratos/src/index';
import { AVISO_DOCUMENTOS_SIN_USUARIO, AVISO_DOCUMENTOS_SOLO_LECTURA, AVISO_SIN_DOCUMENTOS } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import type { PuertoChatwootDocumental } from '../src/modulos/documental/chatwoot-envio-documental';
import { CasosEnvioDocumental } from '../src/modulos/documental/envio-documental';
import { ENVIO_DOCUMENTAL_FICHA } from '../src/modulos/documental/puerto-envio-ficha';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { auditoriaDe, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { CONFIGURACION_PRUEBA, casosDocumentales, pdf } from './apoyo-documental';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, SESION_AGENTE, type ChatwootFalso } from './apoyo-panel-chatwoot';

/**
 * «Enviar documento» desde la ficha del panel «Contacto» de Chatwoot, con un Chatwoot falso en 127.0.0.1: la ficha solo
 * ofrece el botón a quien está vinculado a un usuario del CRM con Documentos; la lista son los mismos documentos que
 * «Enviar por chat» (categoría que se envía, con archivo, sin anular y visible para su rol) y el envío sale a ESTA
 * conversación a nombre de ese usuario. El envío a Chatwoot del documento es un doble. Datos inventados.
 */

const CHATWOOT_ASESORA = 9;
const CONVERSACION = 4401;

let pg: PGlite;
let chatwoot: ChatwootFalso;
let app: INestApplication;
let base = '';
let cuentaId = '';
const ids = { cuidados: '', consentimiento: '', otro: '', anulado: '' };
const salidos: { conversacion: number; texto: string }[] = [];

const dobleEnvio: PuertoChatwootDocumental = {
  configurado: () => true,
  enviar: async (conversacion, texto) => {
    salidos.push({ conversacion, texto });
    return 7000 + salidos.length;
  },
  nota: async () => undefined,
};

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  const gerencia = await crearUsuario(pg, cuentaId, 'Gerencia [EJEMPLO]', ['ADMIN']);
  const c = casosDocumentales(pg);
  const ctx = contextoDe(cuentaId, gerencia, 'user', 'Gerencia [EJEMPLO]');
  ids.cuidados = (await c.documentos.cargar(ctx, { categoria: 'para_clientes', titulo: 'Cuidados después de la plan [EJEMPLO]' }, pdf())).id;
  ids.consentimiento = (await c.documentos.cargar(ctx, { categoria: 'consentimiento_plantilla', titulo: 'Consentimiento [EJEMPLO]' }, pdf())).id;
  ids.otro = (await c.documentos.cargar(ctx, { categoria: 'otro', titulo: 'Lista interna [EJEMPLO]' }, pdf())).id;
  ids.anulado = (await c.documentos.cargar(ctx, { categoria: 'para_clientes', titulo: 'Cuidados viejos [EJEMPLO]' }, pdf())).id;
  await pg.query(`UPDATE documental_documentos SET anulado_en = now() WHERE id = $1`, [ids.anulado]);
  // La asesora ve solo la categoría «para clientes» (la plantilla de consentimiento no es de su rol).
  await pg.query(
    `INSERT INTO documental_rol_categorias (cuenta_id, rol_id, categoria) SELECT $1, id, 'para_clientes' FROM roles WHERE codigo = 'ASESOR'`,
    [cuentaId],
  );
  chatwoot = await chatwootFalso();
  chatwoot.convs.push({ id: CONVERSACION, inbox_id: 4, status: 'open', telefono: '+573000009901' });
  ({ app, base } = await levantarPanel(pg, chatwoot, null, {}, {
    proveedores: [
      {
        provide: CasosEnvioDocumental,
        inject: [BaseDatos, Auditor],
        useFactory: (d: never, a: never) => new CasosEnvioDocumental(d, a, CONFIGURACION_PRUEBA as never, dobleEnvio, { CRM_PANEL_URL: 'https://crm.ejemplo.invalid' }),
      },
      { provide: ENVIO_DOCUMENTAL_FICHA, useExisting: CasosEnvioDocumental },
    ],
  }));
});

after(async () => {
  await app.close();
  await chatwoot.cerrar();
  await pg.close();
});

beforeEach(async () => {
  olvidarSesionesChatwoot();
  salidos.length = 0;
  await pg.query(`DELETE FROM usuarios_chatwoot`);
});

async function vincular(roles: string[]): Promise<string> {
  const usuario = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', roles);
  await pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1,$2,$3)`, [cuentaId, usuario, CHATWOOT_ASESORA]);
  return usuario;
}

const ficha = async () => {
  const r = await fetch(`${base}/api/chatwoot-botones/ficha?conversacion=${CONVERSACION}`, { headers: SESION_AGENTE });
  assert.equal(r.status, 200);
  return (await r.json()) as any;
};
const lista = () => fetch(`${base}/api/chatwoot-botones/ficha/documentos?conversacion=${CONVERSACION}`, { headers: SESION_AGENTE });
const enviar = (id: string, cuerpo: unknown) =>
  fetch(`${base}/api/chatwoot-botones/ficha/documentos/${id}/enviar`, {
    method: 'POST',
    headers: { ...SESION_AGENTE, 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });

describe('«Enviar documento» desde la ficha de Chatwoot', () => {
  it('sin vínculo con un usuario del CRM: sin botón; la lista y el envío dicen por qué y no sale nada', async () => {
    assert.equal((await ficha()).enviarDocumentos, false);
    const r = await lista();
    assert.equal(r.status, 422);
    assert.equal(((await r.json()) as any).errores.general, AVISO_DOCUMENTOS_SIN_USUARIO);
    const e = await enviar(ids.cuidados, { conversacion: CONVERSACION });
    assert.equal(e.status, 422);
    assert.equal(salidos.length, 0);
  });

  it('con un usuario del CRM sin Documentos: sin botón y sin lista', async () => {
    await vincular(['ETIQUETAS']);
    assert.equal((await ficha()).enviarDocumentos, false);
    const r = await lista();
    assert.equal(r.status, 422);
    assert.equal(((await r.json()) as any).errores.general, AVISO_SIN_DOCUMENTOS);
  });

  it('con un rol que solo consulta (Auditoría): sin botón y no envía, aunque vea Documentos', async () => {
    await vincular(['AUDITORIA']);
    assert.equal((await ficha()).enviarDocumentos, false);
    const e = await enviar(ids.cuidados, { conversacion: CONVERSACION });
    assert.equal(e.status, 422);
    assert.equal(((await e.json()) as any).errores.general, AVISO_DOCUMENTOS_SOLO_LECTURA);
    assert.equal(salidos.length, 0);
  });

  it('con Documentos: la lista es la de «Enviar por chat» de su rol y el envío sale a esta conversación a su nombre', async () => {
    const usuario = await vincular(['ASESOR']);
    assert.equal((await ficha()).enviarDocumentos, true);

    const r = await lista();
    assert.equal(r.status, 200);
    const datos = (await r.json()) as any;
    // Ni la de otra categoría que no se envía, ni la anulada, ni la que su rol no ve.
    assert.deepEqual(datos.documentos.map((d: any) => d.id), [ids.cuidados]);
    assert.equal(datos.documentos[0].titulo, 'Cuidados después de la plan [EJEMPLO]');
    assert.equal(typeof datos.documentos[0].categoria, 'string');
    assert.equal(datos.texto, TEXTO_ENVIO_DEFECTO);
    assert.deepEqual([datos.horasVigencia, datos.aperturas], [24, 3]);

    const e = await enviar(ids.cuidados, { conversacion: CONVERSACION, texto: 'Hola, aquí tienes {documento}: {enlace}' });
    assert.equal(e.status, 200);
    const enviado = (await e.json()) as any;
    assert.equal(enviado.conversacionId, CONVERSACION);
    assert.equal(enviado.estado, 'vigente');
    assert.equal(salidos.length, 1);
    assert.equal(salidos[0]!.conversacion, CONVERSACION);
    assert.match(salidos[0]!.texto, /^Hola, aquí tienes Cuidados después de la plan \[EJEMPLO\]: https:\/\/crm\.ejemplo\.invalid\/api\/d\/[A-Za-z0-9_-]{43}$/);
    const evento = (await auditoriaDe(pg, 'documental_documento_enviado')).find((a) => a.recurso_id === ids.cuidados)!;
    assert.equal(evento.actor_id, usuario);

    // Lo que no está en su lista no sale, aunque se pida por su id.
    for (const otro of [ids.consentimiento, ids.anulado]) {
      const no = await enviar(otro, { conversacion: CONVERSACION });
      assert.ok([404, 409].includes(no.status), `no sale: ${no.status}`);
    }
    // Un texto demasiado corto vuelve como 422 de la ficha, con su motivo.
    const corto = await enviar(ids.cuidados, { conversacion: CONVERSACION, texto: 'Ok' });
    assert.equal(corto.status, 422);
    assert.match(((await corto.json()) as any).errores.general, /Entre 5 y 600 caracteres/);
    assert.equal(salidos.length, 1);
  });
});
