import 'reflect-metadata';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import ts from 'typescript';
import { FabricaRol, PERMISOS, PERMISO_IA_GESTIONAR, esPermisoDePlataforma, type NombreRol } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { CONTROLADORES_CLAVES_API, PROVEEDORES_CLAVES_API } from '../src/modulos/claves-api';
import {
  CasosClavesApi,
  ENTORNO_CLAVES_API,
  INTENTOS_MFA,
  PRUEBAS_POR_RATO,
  type VistaClavesApi,
} from '../src/modulos/claves-api/casos-claves-api';
import {
  CABECERA_TEXTO_CIFRADO,
  PROVEEDORES_CLAVES,
  enlacePago,
  entornoClavesApiDesde,
  leerLlavePublica,
  proveedoresPermitidos,
  type EntornoClavesApi,
  type ProveedorClave,
} from '../src/modulos/claves-api/claves-api';
import { ClienteAgenteModelo } from '../src/modulos/claves-api/cliente-agente-modelo';
import { ControladorClavesApi } from '../src/modulos/claves-api/controlador-claves-api';
import { ProbadorClaves } from '../src/modulos/claves-api/probar-clave';
import { CasosMfa } from '../src/modulos/identidad/casos-mfa';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PUBLICO, SIN_CUENTA } from '../src/nucleo/decoradores';
import { ErrorProhibido } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { codigoPara, pasoActual } from '../src/nucleo/totp';
import { baseConTransaccion, cifradorTransparente, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, hasta, migracionesDelMigrador } from './apoyo-pglite';

// 2.15 /: estas pruebas usan los cinco proveedores; en producción la lista de la configuración (CRM_PROVEEDORES_PERMITIDOS)
// es por defecto DeepSeek y ElevenLabs (lo prueba proveedores-listaPermitida.test.ts).
process.env['CRM_PROVEEDORES_PERMITIDOS'] = 'deepseek,elevenlabs,anthropic,openai,gemini';

/**
 * Claves de API desde el panel y Chatwoot (revierte),
 * contra PostgreSQL real (PGlite) con las migraciones del migrador, la guardia
 * real, el segundo factor real (`CasosMfa` con un cifrador transparente) y el
 * `openssl` que usa el aplicador del servidor. Ninguna prueba sale a la red.
 *
 * Lo que se fija:
 * - el CRM cifra con la llave PÚBLICA y lo que guarda lo descifra `openssl
 *   pkeyutl` con la privada (lo mismo que hace `aplicar-claves.sh`), atado a su
 *   solicitud y a su proveedor;
 * - la clave nunca aparece en la base (en ninguna tabla), en la auditoría, en
 *   ninguna respuesta HTTP ni en la salida del proceso (logs capturados,
 *   también en un 500);
 * - el CRM no tiene código que descifre ni lee nunca la columna `cifrado`;
 * - sin `ia:gestionar` (el permiso del módulo IA, 074) o sin el segundo factor activo, 403; sin código del
 *   segundo factor, o con uno malo, 403 (y auditado); tras 5 fallos, 403 aunque
 *   el código sea bueno;
 * - sin la llave pública, o si no es la del aplicador, el formulario está
 *   apagado y lo dice; sin aplicador, la pantalla dice que no está instalado;
 * - la 037 solo añade y su restricción no deja cerrar una solicitud sin borrar
 *   el cifrado.
 * Datos inventados (`[EJEMPLO]`, `.invalid`).
 */

const SECRETO_TOTP = 'JBSWY3DPEHPK3PXP';
const codigoBueno = () => codigoPara(SECRETO_TOTP, pasoActual());
const codigoMalo = () => (codigoBueno() === '000000' ? '111111' : '000000');

/** Claves inventadas con forma de clave real (y fáciles de buscar en cualquier salida). */
const CLAVE_A = 'sk-EJEMPLOclaveA0123456789abcdefZZ';
const CLAVE_B = 'sk_EJEMPLOclaveB9876543210fedcbaYY';
const CLAVE_C = 'sk-EJEMPLOclaveC5555555555555555XX';
const TODAS = [CLAVE_A, CLAVE_B, CLAVE_C];

//*****************************************************************//
//****  Llaves de prueba                                        ****//
//*****************************************************************//

const DIR = mkdtempSync(join(tmpdir(), 'claves-api-'));
const par = generateKeyPairSync('rsa', { modulusLength: 3072 });
const PRIVADA_PEM = join(DIR, 'privada.pem');
writeFileSync(PRIVADA_PEM, par.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const PUBLICA_B64 = (par.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');

function descifrarConOpenssl(cifrado: string): string {
  const r = spawnSync(
    'openssl',
    ['pkeyutl', '-decrypt', '-inkey', PRIVADA_PEM, '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256', '-pkeyopt', 'rsa_mgf1_md:sha256'],
    { input: Buffer.from(cifrado, 'base64') },
  );
  assert.equal(r.status, 0, `openssl no descifró: ${r.stderr.toString()}`);
  return r.stdout.toString('utf8');
}

/** La huella como la calcula el aplicador (`openssl pkey -pubout -outform DER | openssl dgst -sha256`). */
function huellaConOpenssl(): string {
  const der = spawnSync('openssl', ['pkey', '-in', PRIVADA_PEM, '-pubout', '-outform', 'DER']);
  assert.equal(der.status, 0, der.stderr.toString());
  const dgst = spawnSync('openssl', ['dgst', '-sha256'], { input: der.stdout });
  return dgst.stdout.toString().trim().split(/\s+/).pop() ?? '';
}

//*****************************************************************//
//****  Base, personas y casos                                  ****//
//*****************************************************************//

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};

/** El entorno que lee el caso: se cambia en cada prueba (mismo objeto). */
const entorno: EntornoClavesApi = entornoClavesApiDesde({ CRM_CLAVES_LLAVE_PUBLICA: PUBLICA_B64, CRM_PROVEEDORES_PERMITIDOS: process.env['CRM_PROVEEDORES_PERMITIDOS'] });
function conLlave(): void {
  Object.assign(entorno, entornoClavesApiDesde({ CRM_CLAVES_LLAVE_PUBLICA: PUBLICA_B64, CRM_PROVEEDORES_PERMITIDOS: process.env['CRM_PROVEEDORES_PERMITIDOS'] }));
}

/** Para provocar un 500 después de recibir la clave (la prueba de los logs). */
let fallarAlInsertar = false;
/** Nombres de columna que el CRM recibió de la base (el CRM nunca lee `cifrado`). */
const columnasLeidas = new Set<string>();

function db() {
  const base = baseConTransaccion(pg);
  const anotar = <R extends { rows: unknown[] }>(r: R): R => {
    for (const fila of r.rows as Record<string, unknown>[]) for (const columna of Object.keys(fila)) columnasLeidas.add(columna);
    return r;
  };
  return {
    query: async (texto: string, params: unknown[] = []) => anotar(await base.query(texto, params)),
    transaccion: <T>(trabajo: (cliente: { query: (t: string, p?: unknown[]) => Promise<{ rows: any[]; rowCount: number }> }) => Promise<T>) =>
      base.transaccion(cliente =>
        trabajo({
          query: async (texto: string, params: unknown[] = []) => {
            if (fallarAlInsertar && /INSERT INTO claves_api_solicitudes/.test(texto)) throw new Error('fallo simulado de la base');
            return anotar(await cliente.query(texto, params));
          },
        }),
      ),
  };
}

function casos(): CasosClavesApi {
  const d = db();
  const auditor = new Auditor(d as never);
  const mfa = new CasosMfa(d as never, cifradorTransparente as never, auditor);
  return new CasosClavesApi(d as never, auditor, mfa, entorno);
}

async function persona(nombre: string, rolNegocio: string | null, opciones: { mfa?: boolean; plataforma?: NombreRol } = {}) {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolNegocio ? [rolNegocio] : []);
  const rol = opciones.plataforma ?? 'user';
  if (rol !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, rol]);
  if (opciones.mfa !== false) {
    await pg.query(
      `INSERT INTO mfa_totp (usuario_id, secreto_cifrado, estado, confirmado_en) VALUES ($1, $2, 'activo', now())`,
      [id, SECRETO_TOTP],
    );
  }
  personas[nombre] = { id, rol };
  return id;
}

async function filas<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pg.query<T>(sql, params)).rows;
}

/** Toda la base pública como texto, tabla por tabla. */
async function volcado(): Promise<string> {
  const tablas = await filas<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`);
  const partes: string[] = [];
  for (const { t } of tablas) {
    const r = await filas<{ f: string | null }>(`SELECT string_agg(to_jsonb(x)::text, E'\\n') AS f FROM "${t}" x`);
    partes.push(`${t}: ${r[0]?.f ?? ''}`);
  }
  return partes.join('\n');
}

function sinClaves(texto: string, donde: string): void {
  for (const clave of TODAS) {
    assert.ok(!texto.includes(clave), `la clave aparece en ${donde}`);
    assert.ok(!texto.includes(Buffer.from(clave).toString('base64')), `la clave en base64 aparece en ${donde}`);
  }
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  await persona('admin', 'ADMIN');
  await persona('adminSinMfa', 'ADMIN', { mfa: false });
  await persona('supervisora', 'SUPERVISOR');
  await persona('ia', 'IA');
  await persona('asesora', 'ASESOR');
  await persona('auditoria', 'AUDITORIA');
  await persona('profesional', 'PROFESIONAL');
  await persona('recepcion', 'RECEPCION');
  await persona('sinRol', null);
  await persona('plataformaAdmin', null, { plataforma: 'admin' });
  await persona('plataformaOwner', null, { plataforma: 'owner' });
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  conLlave();
  fallarAlInsertar = false;
  await pg.query(`DELETE FROM claves_api_solicitudes`);
  await pg.query(`DELETE FROM claves_api_aplicador`);
  await pg.query(`DELETE FROM claves_api_proveedores`);
  await pg.query(`DELETE FROM saldos_umbrales`);
});

const contexto = (nombre: string) => {
  const p = personas[nombre];
  assert.ok(p, nombre);
  return {
    solicitudId: randomUUID(),
    cuentaId: cuenta,
    actor: { id: p.id, rol: p.rol, cuentaId: cuenta, email: `${nombre}@ejemplo.invalid`, nombreCompleto: nombre, estado: 'activo' },
    rol: FabricaRol.desde(p.rol),
  };
};

//*****************************************************************//
//****  Cifrado y llave pública                                 ****//
//*****************************************************************//

describe('claves de API · cifrado de un solo sentido', () => {
  it('lo que guarda el CRM lo descifra openssl con la llave privada, atado a la solicitud y al proveedor', async () => {
    const { solicitud } = await casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() });
    const [fila] = await filas<{ cifrado: string; huella: string; estado: string; llave_huella: string }>(
      `SELECT cifrado, huella, estado, llave_huella FROM claves_api_solicitudes WHERE id = $1`,
      [solicitud.id],
    );
    assert.ok(fila);
    assert.equal(fila.estado, 'pendiente');
    assert.equal(fila.huella, CLAVE_A.slice(-4));
    assert.ok(!fila.cifrado.includes(CLAVE_A));
    assert.equal(descifrarConOpenssl(fila.cifrado), `${CABECERA_TEXTO_CIFRADO}\ndeepseek\n${solicitud.id}\n${CLAVE_A}`);
    assert.equal(fila.llave_huella.trim(), huellaConOpenssl(), 'la huella del CRM es la que calcula el aplicador');
  });

  it('dos cifrados de la misma clave son distintos (OAEP con relleno aleatorio)', async () => {
    const llave = leerLlavePublica(PUBLICA_B64);
    assert.equal(llave.estado, 'lista');
    const uno = await casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() });
    const dos = await casos().solicitar(contexto('admin'), { proveedor: 'elevenlabs', clave: CLAVE_A, codigo: codigoBueno() });
    const cifrados = await filas<{ cifrado: string }>(
      `SELECT cifrado FROM claves_api_solicitudes WHERE id = ANY($1::uuid[])`,
      [[uno.solicitud.id, dos.solicitud.id]],
    );
    assert.equal(cifrados.length, 2);
    assert.notEqual(cifrados[0]?.cifrado, cifrados[1]?.cifrado);
  });

  it('la llave pública: vacía, basura, RSA corta o no RSA → formulario apagado; RSA ≥ 3072 → lista', () => {
    assert.equal(leerLlavePublica(undefined).estado, 'sin_configurar');
    assert.equal(leerLlavePublica('  ').estado, 'sin_configurar');
    assert.equal(leerLlavePublica('no es base64 !').estado, 'invalida');
    assert.equal(leerLlavePublica(Buffer.from('hola').toString('base64')).estado, 'invalida');
    const corta = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    assert.equal(leerLlavePublica(corta.toString('base64')).estado, 'invalida');
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    assert.equal(leerLlavePublica(ec.toString('base64')).estado, 'invalida');
    const lista = leerLlavePublica(PUBLICA_B64);
    assert.equal(lista.estado, 'lista');
    if (lista.estado === 'lista') assert.equal(lista.llave.huella, huellaConOpenssl());
  });

  it('el enlace de pago sale del entorno, https y del dominio del proveedor; sin él, [VERIFICAR]', () => {
    assert.equal(enlacePago('deepseek', {}).url, null);
    assert.match(enlacePago('deepseek', {}).aviso ?? '', /^Falta el enlace oficial de pago de este proveedor/);
    assert.equal(enlacePago('deepseek', { CRM_CLAVES_PAGO_URL_DEEPSEEK: 'http://platform.deepseek.com/x' }).url, null);
    assert.equal(enlacePago('deepseek', { CRM_CLAVES_PAGO_URL_DEEPSEEK: 'https://deepseek.com.ejemplo.invalid/pagar' }).url, null);
    assert.equal(enlacePago('deepseek', { CRM_CLAVES_PAGO_URL_DEEPSEEK: 'https://user:pw@pago.deepseek.com/x' }).url, null);
    assert.equal(enlacePago('elevenlabs', { CRM_CLAVES_PAGO_URL_ELEVENLABS: 'https://pago.deepseek.com/x' }).url, null);
    assert.equal(enlacePago('elevenlabs', { CRM_CLAVES_PAGO_URL_ELEVENLABS: 'https://ejemplo.elevenlabs.io/pagar' }).url, 'https://ejemplo.elevenlabs.io/pagar');
    // Los tres nuevos: cada uno con su variable y su dominio, y uno no vale por otro.
    for (const [p, variable, buena, ajena] of [
      ['anthropic', 'CRM_CLAVES_PAGO_URL_ANTHROPIC', 'https://platform.claude.com/ejemplo', 'https://ejemplo.openai.com/x'],
      ['openai', 'CRM_CLAVES_PAGO_URL_OPENAI', 'https://platform.openai.com/ejemplo', 'https://ejemplo.claude.com/x'],
      ['gemini', 'CRM_CLAVES_PAGO_URL_GEMINI', 'https://aistudio.google.com/ejemplo', 'https://google.com.ejemplo.invalid/x'],
    ] as const) {
      assert.match(enlacePago(p, {}).aviso ?? '', /^Falta el enlace oficial de pago de este proveedor/, `${p} ${variable}`);
      assert.equal(enlacePago(p, { [variable]: buena }).url, buena, p);
      assert.equal(enlacePago(p, { [variable]: ajena }).url, null, p);
      assert.equal(enlacePago(p, { [variable]: buena.replace('https:', 'http:') }).url, null, p);
    }
    // El entorno trae un enlace (o su aviso) para cada proveedor de la lista, sin olvidar ninguno.
    assert.deepEqual(Object.keys(entornoClavesApiDesde({}).pagos), [...PROVEEDORES_CLAVES]);
  });

  it('Anthropic, OpenAI y Gemini: la solicitud se cifra atada a su proveedor, y la pantalla los lista detrás de los de antes', async () => {
    const pedidas: [ProveedorClave, string][] = [['anthropic', CLAVE_A], ['openai', CLAVE_B], ['gemini', CLAVE_C]];
    for (const [proveedor, clave] of pedidas) {
      const { solicitud } = await casos().solicitar(contexto('admin'), { proveedor, clave, codigo: codigoBueno() });
      assert.equal(solicitud.proveedor, proveedor);
      assert.equal(solicitud.huella, clave.slice(-4));
      const [fila] = await filas<{ cifrado: string; estado: string }>(`SELECT cifrado, estado FROM claves_api_solicitudes WHERE id = $1`, [solicitud.id]);
      assert.equal(fila?.estado, 'pendiente');
      assert.equal(descifrarConOpenssl(fila?.cifrado ?? ''), `${CABECERA_TEXTO_CIFRADO}\n${proveedor}\n${solicitud.id}\n${clave}`);
    }
    const vista = await casos().vista(contexto('admin'));
    assert.deepEqual(vista.proveedores.map(p => p.id), ['deepseek', 'elevenlabs', 'anthropic', 'openai', 'gemini']);
    for (const [proveedor, clave] of pedidas) {
      const p = vista.proveedores.find(x => x.id === proveedor);
      assert.equal(p?.servicio, 'llm-gateway', proveedor);
      assert.equal(p?.enCurso?.huella, clave.slice(-4), proveedor);
      assert.equal(p?.clavePresente, null, `${proveedor}: sin latido del aplicador no se sabe`);
    }
    // Lo que la pantalla devuelve no lleva ninguna clave ni su cifrado.
    sinClaves(JSON.stringify(vista), 'la vista');
    assert.ok(!JSON.stringify(vista).includes('"cifrado"'));
  });

  it('2.15 /: con la lista de la configuración por defecto, Anthropic, OpenAI y Gemini no se pueden cargar y lo dice claro', async () => {
    Object.assign(entorno, entornoClavesApiDesde({ CRM_CLAVES_LLAVE_PUBLICA: PUBLICA_B64 }));
    try {
      const antes = (await filas(`SELECT 1 FROM claves_api_solicitudes`)).length;
      for (const proveedor of ['anthropic', 'openai', 'gemini'] as const) {
        await assert.rejects(
          casos().solicitar(contexto('admin'), { proveedor, clave: CLAVE_A, codigo: codigoBueno() }),
          (e: { estadoHttp?: number; message?: string }) =>
            e.estadoHttp === 403 && /no está entre los servicios que el negocio autorizó.*la Dirección debe autorizarlo por escrito/u.test(e.message ?? ''),
        );
      }
      assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, antes, 'no guarda nada');
      const vista = await casos().vista(contexto('admin'));
      const porId = Object.fromEntries(vista.proveedores.map(p => [p.id, p]));
      assert.equal(porId['deepseek']!.permitidoPorLista, true);
      assert.equal(porId['elevenlabs']!.permitidoPorLista, true);
      assert.equal(porId['anthropic']!.permitidoPorLista, false);
      assert.match(porId['anthropic']!.avisoListaPermitida ?? '', /^Anthropic \(Claude\) no está entre los servicios que el negocio autorizó para recibir datos de clientes\./u);
      assert.doesNotMatch(porId['anthropic']!.avisoListaPermitida ?? '', /anexo|contrato/iu, 'el negocio no ve citas de documentos internos');
      // DeepSeek sí se puede pedir.
      const { solicitud } = await casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_B, codigo: codigoBueno() });
      assert.equal(solicitud.estado, 'pendiente');
    } finally {
      conLlave();
    }
  });

  it('2.15 /: la lista de la configuración sale de CRM_PROVEEDORES_PERMITIDOS (vacía o sin ella, la de por defecto)', () => {
    assert.deepEqual([...proveedoresPermitidos({})], ['deepseek', 'elevenlabs']);
    assert.deepEqual([...proveedoresPermitidos({ CRM_PROVEEDORES_PERMITIDOS: '  ' })], ['deepseek', 'elevenlabs']);
    assert.deepEqual([...proveedoresPermitidos({ CRM_PROVEEDORES_PERMITIDOS: 'DeepSeek, anthropic, mistral' })], ['deepseek', 'anthropic']);
    assert.deepEqual([...proveedoresPermitidos({ CRM_PROVEEDORES_PERMITIDOS: 'ninguno' })], []);
  });
});

//*****************************************************************//
//****  Casos: formulario, aplicador, sustitución               ****//
//*****************************************************************//

describe('claves de API · estado y solicitudes', () => {
  it('sin llave pública: el formulario está apagado y lo dice; pedir da 409 y no guarda nada', async () => {
    Object.assign(entorno, entornoClavesApiDesde({ CRM_PROVEEDORES_PERMITIDOS: process.env['CRM_PROVEEDORES_PERMITIDOS'] }));
    const vista = await casos().vista(contexto('admin'));
    assert.equal(vista.llavePublica.estado, 'sin_configurar');
    assert.equal(vista.formulario.habilitado, false);
    assert.match(vista.formulario.motivo ?? '', /falta activar la protección de claves en el servidor/);
    await assert.rejects(
      casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() }),
      (e: { estadoHttp?: number }) => e.estadoHttp === 409,
    );
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);
  });

  it('sin aplicador: la pantalla dice que no está instalado, el saldo «todavía no se ha leído» y la solicitud queda pendiente', async () => {
    const vista = await casos().vista(contexto('admin'));
    assert.equal(vista.aplicador.instalado, false);
    assert.match(vista.aplicador.aviso ?? '', /Falta instalar en el servidor la tarea que pone las claves nuevas: las que guardes quedan en espera/);
    assert.equal(vista.formulario.habilitado, true);
    for (const p of vista.proveedores) {
      assert.equal(p.saldo.valor, null, `${p.id}: sin lectura del servidor no hay cifra`);
      assert.equal(p.bajoUmbral, false);
      assert.equal(p.umbralAviso.valor, null);
      assert.equal(p.clavePresente, null);
      assert.equal('pago' in p, false, 'sin «Ir a pagar» (los proveedores los paga quien administra)');
    }
    assert.match(vista.proveedores[0]?.saldo.motivo ?? '', /Todavía no se ha leído/);
    assert.match(vista.fueraDeAlcance, /token de Meta.*se cambia en Chatwoot/);
    await casos().solicitar(contexto('admin'), { proveedor: 'elevenlabs', clave: CLAVE_B, codigo: codigoBueno() });
    const otra = await casos().vista(contexto('admin'));
    assert.equal(otra.proveedores.find(p => p.id === 'elevenlabs')?.enCurso?.estado, 'pendiente');
    assert.equal(otra.historial[0]?.huella, CLAVE_B.slice(-4));
    assert.equal(otra.historial[0]?.solicitadaPor, 'admin [EJEMPLO]');
  });

  it('con el latido del aplicador: huella actual y el saldo que leyó, con su hora; avisa si se retrasa', async () => {
    const llave = leerLlavePublica(PUBLICA_B64);
    assert.equal(llave.estado, 'lista');
    if (llave.estado !== 'lista') return;
    await pg.query(
      `INSERT INTO claves_api_aplicador (id, ultima_corrida, version, llave_huella, resultado) VALUES (1, now(), 'r3-claves-1', $1, 'ok')`,
      [llave.llave.huella],
    );
    await pg.query(
      `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda) VALUES
        ('deepseek', true, 'ZZ12', 'ok', 12.5, 'USD'),
        ('elevenlabs', true, 'YY34', 'sin_api', NULL, NULL)`,
    );
    const vista = await casos().vista(contexto('admin'));
    assert.equal(vista.aplicador.instalado, true);
    assert.equal(vista.aplicador.llaveCoincide, true);
    assert.equal(vista.aplicador.retrasado, false);
    const [deepseek, elevenlabs] = vista.proveedores;
    assert.equal(deepseek?.huellaActual, 'ZZ12');
    assert.equal(elevenlabs?.huellaActual, 'YY34');
    // El saldo que leyó el servidor, con su moneda y su hora; la voz, sin consumo leído, sin cifra.
    assert.equal(deepseek?.saldo.disponible, true);
    assert.equal(deepseek?.saldo.valor, 12.5);
    assert.equal(deepseek?.saldo.moneda, 'USD');
    assert.ok(deepseek?.saldo.leidoEn);
    assert.equal(deepseek?.saldo.paginaFacturacion, 'https://platform.deepseek.com/');
    assert.equal(elevenlabs?.saldo.valor, null);
    // Ninguna clave en la vista.
    sinClaves(JSON.stringify(vista), 'la vista con saldo');
    await pg.query(`UPDATE claves_api_aplicador SET ultima_corrida = now() - interval '1 hour'`);
    const tarde = await casos().vista(contexto('admin'));
    assert.equal(tarde.aplicador.retrasado, true);
    assert.match(tarde.aplicador.aviso ?? '', /no revisa las claves desde hace más de 15 minutos/);
  });

  it('saldo: el que no lo publica, el que no se pudo leer y el plan de la voz (usado, límite y lo que queda)', async () => {
    await pg.query(
      `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda, saldo_motivo, consumo, limite, renueva_en) VALUES
        ('deepseek', true, 'ZZ12', 'error', NULL, NULL, 'No se pudo leer el saldo (HTTP 503).', NULL, NULL, NULL),
        ('elevenlabs', true, 'YY34', 'ok', 18000, 'creditos', NULL, 12000, 30000, '2026-12-01T00:00:00Z'),
        ('anthropic', true, 'AA56', 'sin_api', NULL, NULL, '[VERIFICAR] el proveedor no publica saldo por API', NULL, NULL, NULL)`,
    );
    const vista = await casos().vista(contexto('admin'));
    const porId = Object.fromEntries(vista.proveedores.map(p => [p.id, p]));
    assert.equal(porId['deepseek']!.saldo.valor, null);
    assert.match(porId['deepseek']!.saldo.motivo ?? '', /No se pudo leer el saldo en la última revisión/);
    assert.doesNotMatch(porId['deepseek']!.saldo.motivo ?? '', /HTTP|VERIFICAR/, 'sin jerga ni marcadores en pantalla');
    for (const [id, pagina] of [
      ['anthropic', 'https://platform.claude.com/settings/billing'],
      ['openai', 'https://platform.openai.com/settings/organization/billing'],
      ['gemini', 'https://aistudio.google.com/billing'],
    ] as const) {
      assert.equal(porId[id]!.saldo.disponible, false, `${id}: el proveedor no informa el saldo`);
      assert.equal(porId[id]!.saldo.paginaFacturacion, pagina);
      assert.equal(porId[id]!.saldo.valor, null);
    }
    assert.deepEqual(porId['elevenlabs']!.saldo.consumo, { usado: 12000, limite: 30000, unidad: 'créditos', renuevaEn: '2026-12-01T00:00:00.000Z' });
    assert.equal(porId['elevenlabs']!.saldo.valor, 18000);
    assert.equal(porId['elevenlabs']!.saldo.moneda, 'créditos');
    // La clave de la voz no deja leer la cuenta (el servidor lo deja como `sin_api`): no es una falla, se ve en su página.
    await pg.query(
      `UPDATE claves_api_proveedores SET saldo_estado = 'sin_api', saldo = NULL, moneda = NULL, consumo = NULL, limite = NULL,
         saldo_motivo = 'La clave no tiene permiso para leer el saldo: se ve en la página del proveedor' WHERE proveedor = 'elevenlabs'`,
    );
    const sinPermiso = (await casos().vista(contexto('admin'))).proveedores.find(p => p.id === 'elevenlabs')!.saldo;
    assert.equal(sinPermiso.disponible, false);
    assert.equal(sinPermiso.valor, null);
    assert.equal(sinPermiso.motivo, null);
    assert.equal(sinPermiso.paginaFacturacion, 'https://elevenlabs.io/app/subscription');
    assert.ok(sinPermiso.leidoEn);
  });

  it('umbral «Avisarme cuando baje de X»: se guarda, cruza, se recupera al recargar y se quita; la voz se cambia en Conexiones', async () => {
    await pg.query(
      `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda) VALUES ('deepseek', true, 'ZZ12', 'ok', 12.5, 'USD')`,
    );
    const p1 = await casos().guardarUmbral(contexto('admin'), 'deepseek', { valor: 5 });
    assert.deepEqual([p1.umbralAviso.valor, p1.umbralAviso.moneda, p1.bajoUmbral], [5, 'USD', false]);
    assert.equal(p1.umbralAviso.actualizadoPor, 'admin [EJEMPLO]');
    // Cruza el umbral.
    await pg.query(`UPDATE claves_api_proveedores SET saldo = 3.2, leido_en = now() WHERE proveedor = 'deepseek'`);
    const bajo = (await casos().vista(contexto('admin'))).proveedores.find(p => p.id === 'deepseek')!;
    assert.equal(bajo.bajoUmbral, true);
    // Se recarga: vuelve por encima.
    await pg.query(`UPDATE claves_api_proveedores SET saldo = 40, leido_en = now() WHERE proveedor = 'deepseek'`);
    const recuperado = (await casos().vista(contexto('admin'))).proveedores.find(p => p.id === 'deepseek')!;
    assert.equal(recuperado.bajoUmbral, false);
    // Quitar el aviso.
    const sin = await casos().guardarUmbral(contexto('admin'), 'deepseek', { valor: null });
    assert.equal(sin.umbralAviso.valor, null);
    // Valores que no sirven: 422 y no cambia nada.
    for (const valor of [-1, 'mucho', 1e12]) {
      await assert.rejects(casos().guardarUmbral(contexto('admin'), 'deepseek', { valor }), (e: { estadoHttp?: number }) => e.estadoHttp === 422);
    }
    // La voz no se cambia aquí.
    await assert.rejects(
      casos().guardarUmbral(contexto('admin'), 'elevenlabs', { valor: 1000 }),
      (e: { estadoHttp?: number; message?: string }) => e.estadoHttp === 409 && /Conexiones/.test(e.message ?? ''),
    );
    // Queda en la auditoría, sin claves.
    const audit = await filas<{ despues: { proveedor: string; valor: number | null } }>(
      `SELECT despues FROM auditoria WHERE accion = 'saldo_umbral_cambiado' ORDER BY ocurrido_en`,
    );
    assert.deepEqual(audit.map(a => a.despues), [{ proveedor: 'deepseek', valor: 5 }, { proveedor: 'deepseek', valor: null }]);
  });

  it('si la llave del aplicador no es la del CRM: formulario apagado y pedir da 409', async () => {
    await pg.query(
      `INSERT INTO claves_api_aplicador (id, ultima_corrida, version, llave_huella, resultado) VALUES (1, now(), 'r3-claves-1', $1, 'ok')`,
      ['0'.repeat(64)],
    );
    const vista = await casos().vista(contexto('admin'));
    assert.equal(vista.aplicador.llaveCoincide, false);
    assert.equal(vista.formulario.habilitado, false);
    assert.match(vista.formulario.motivo ?? '', /no corresponde a la del servidor/);
    await assert.rejects(
      casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() }),
      (e: { estadoHttp?: number }) => e.estadoHttp === 409,
    );
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);
  });

  it('una nueva del mismo proveedor sustituye a la pendiente y borra su cifrado; con una aplicándose, 409', async () => {
    const uno = await casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() });
    const dos = await casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_C, codigo: codigoBueno() });
    const [primera] = await filas<{ estado: string; cifrado: string | null; motivo: string }>(
      `SELECT estado, cifrado, motivo FROM claves_api_solicitudes WHERE id = $1`,
      [uno.solicitud.id],
    );
    assert.equal(primera?.estado, 'sustituida');
    assert.equal(primera?.cifrado, null);
    const audit = await filas<{ despues: { sustituidas: string[] } }>(
      `SELECT despues FROM auditoria WHERE accion = 'claves_api_solicitada' AND recurso_id = $1`,
      [dos.solicitud.id],
    );
    assert.deepEqual(audit[0]?.despues.sustituidas, [uno.solicitud.id]);
    await pg.query(`UPDATE claves_api_solicitudes SET estado = 'aplicando' WHERE id = $1`, [dos.solicitud.id]);
    await assert.rejects(
      casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_B, codigo: codigoBueno() }),
      (e: { estadoHttp?: number; message: string }) => e.estadoHttp === 409 && /aplicando ahora otra clave de DeepSeek/.test(e.message),
    );
    // El otro proveedor sigue libre.
    await casos().solicitar(contexto('admin'), { proveedor: 'elevenlabs', clave: CLAVE_B, codigo: codigoBueno() });
  });

  it('formato de clave inválido: 422 sin repetir lo recibido; proveedor desconocido: 422', async () => {
    for (const mala of ['corta', `${CLAVE_A} con espacio`, `${CLAVE_A}"`, `${CLAVE_A}$HOME`, `${CLAVE_A}#x`, 'x'.repeat(201), 12345]) {
      await assert.rejects(
        casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: mala, codigo: codigoBueno() }),
        (e: { estadoHttp?: number; message: string; detalles: unknown[] }) =>
          e.estadoHttp === 422 && !JSON.stringify([e.message, e.detalles]).includes(String(mala).slice(0, 10)),
      );
    }
    await assert.rejects(
      casos().solicitar(contexto('admin'), { proveedor: 'meta', clave: CLAVE_A, codigo: codigoBueno() }),
      (e: { estadoHttp?: number }) => e.estadoHttp === 422,
    );
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);
  });

  it('lo pendiente más de 7 días caduca al abrir la pantalla: se borra el cifrado y queda auditado', async () => {
    const { solicitud } = await casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() });
    await pg.query(`UPDATE claves_api_solicitudes SET solicitada_en = now() - interval '8 days' WHERE id = $1`, [solicitud.id]);
    await casos().vista(contexto('admin'));
    const [fila] = await filas<{ estado: string; cifrado: string | null }>(`SELECT estado, cifrado FROM claves_api_solicitudes WHERE id = $1`, [solicitud.id]);
    assert.equal(fila?.estado, 'caducada');
    assert.equal(fila?.cifrado, null);
    assert.equal((await filas(`SELECT 1 FROM auditoria WHERE accion = 'claves_api_caducada' AND recurso_id = $1`, [solicitud.id])).length, 1);
  });

  it('el CRM nunca recibe la columna `cifrado` de la base (ni en la vista ni al pedir)', async () => {
    columnasLeidas.clear();
    await casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() });
    await casos().vista(contexto('admin'));
    assert.ok(columnasLeidas.size > 5, 'no se registraron columnas: la prueba no prueba nada');
    assert.equal(columnasLeidas.has('cifrado'), false);
  });
});

//*****************************************************************//
//****  «Probar» y el estado de cada proveedor                   ****//
//*****************************************************************//

describe('claves de API · «Probar» antes de guardar y la clave puesta (la cifra del saldo va en la vista, no en «Probar»)', () => {
  /** Un proveedor falso: responde según la URL; guarda qué cabeceras recibió (para ver que la clave fue y no volvió). */
  function probadorFalso(respuestas: Record<string, () => Response | Error>): { probador: ProbadorClaves; urls: string[] } {
    const probador = new ProbadorClaves();
    const urls: string[] = [];
    probador.pedir = (async (url: string | URL | Request) => {
      urls.push(String(url));
      const r = (Object.entries(respuestas).find(([u]) => String(url).startsWith(u))?.[1] ?? (() => new Response('{}', { status: 200 })))();
      if (r instanceof Error) throw r;
      return r;
    }) as typeof fetch;
    return { probador, urls };
  }

  /** La IA falsa de «Probar la clave puesta». */
  function agenteFalso(respuesta: Record<string, unknown> | number): { agente: ClienteAgenteModelo; cuerpos: unknown[] } {
    const agente = new ClienteAgenteModelo({ agenteTokenServicio: 'token-de-servicio-inventado' });
    const cuerpos: unknown[] = [];
    agente.entorno = {};
    agente.pedir = (async (_url: string | URL | Request, init?: RequestInit) => {
      cuerpos.push(JSON.parse(String(init?.body)));
      return typeof respuesta === 'number' ? new Response('', { status: respuesta }) : new Response(JSON.stringify(respuesta), { status: 200 });
    }) as typeof fetch;
    return { agente, cuerpos };
  }

  function casosCon(probador?: ProbadorClaves, agente?: ClienteAgenteModelo): CasosClavesApi {
    const d = db();
    const auditor = new Auditor(d as never);
    return new CasosClavesApi(d as never, auditor, new CasosMfa(d as never, cifradorTransparente as never, auditor), entorno, probador, agente);
  }

  const balance = (total: string, disponible = true) =>
    new Response(JSON.stringify({ is_available: disponible, balance_infos: [{ currency: 'USD', total_balance: total }] }), { status: 200 });

  it('la clave pegada: sirve, no sirve o sin crédito, en palabras; nunca la cifra, nunca la clave, y queda auditada con sus 4 últimos', async () => {
    const { probador, urls } = probadorFalso({
      'https://api.deepseek.com/': () => balance('0.00', false),
      'https://api.openai.com/': () => new Response('{"error":"invalid_api_key"}', { status: 401 }),
      'https://api.anthropic.com/': () => new Response('{"data":[]}', { status: 200 }),
      'https://generativelanguage.googleapis.com/': () => new TypeError('fetch failed'),
    });
    const c = casosCon(probador);
    const sinCredito = await c.probar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A });
    assert.equal(sinCredito.resultado, 'sin_credito');
    assert.match(sinCredito.mensaje, /sin saldo\. Recarga en la página del proveedor/);
    const mala = await c.probar(contexto('admin'), { proveedor: 'openai', clave: CLAVE_B });
    assert.equal(mala.resultado, 'rechazada');
    assert.match(mala.mensaje, /^La clave no sirve: OpenAI no la aceptó/);
    const buena = await c.probar(contexto('ia'), { proveedor: 'anthropic', clave: CLAVE_C });
    assert.equal(buena.resultado, 'sirve');
    assert.match(buena.mensaje, /^Funciona/);
    assert.equal((await c.probar(contexto('admin'), { proveedor: 'gemini', clave: CLAVE_A })).resultado, 'sin_respuesta');
    assert.deepEqual(urls, [
      'https://api.deepseek.com/user/balance',
      'https://api.openai.com/v1/models',
      'https://api.anthropic.com/v1/models',
      'https://generativelanguage.googleapis.com/v1beta/models',
    ]);
    const json = JSON.stringify([sinCredito, mala, buena]);
    sinClaves(json, 'la respuesta de «Probar»');
    assert.doesNotMatch(json, /0\.00|USD|moneda|total_balance/i, '«Probar» dice si sirve; la cifra del saldo sale en la vista');
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0, 'probar no guarda nada');
    const auditoria = await filas<{ despues: Record<string, unknown> }>(`SELECT despues FROM auditoria WHERE accion = 'claves_api_probada' ORDER BY ocurrido_en`);
    assert.deepEqual(auditoria.slice(-4).map(f => [f.despues['proveedor'], f.despues['resultado'], f.despues['huella']]), [
      ['deepseek', 'sin_credito', CLAVE_A.slice(-4)],
      ['openai', 'rechazada', CLAVE_B.slice(-4)],
      ['anthropic', 'sirve', CLAVE_C.slice(-4)],
      ['gemini', 'sin_respuesta', CLAVE_A.slice(-4)],
    ]);
    sinClaves(JSON.stringify(auditoria), 'la auditoría de «Probar»');
  });

  it('«pegar y listo»: si el proveedor rechaza la clave, guardar da 422 en el momento y no queda nada; si sirve o no responde, se guarda', async () => {
    const { probador } = probadorFalso({
      'https://api.openai.com/': () => new Response('{}', { status: 401 }),
      'https://api.elevenlabs.io/': () => new TypeError('fetch failed'),
    });
    const c = casosCon(probador);
    await assert.rejects(
      c.solicitar(contexto('admin'), { proveedor: 'openai', clave: CLAVE_B, codigo: codigoBueno() }),
      (e: { estadoHttp?: number; message: string }) => e.estadoHttp === 422 && /no la aceptó/.test(e.message),
    );
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);
    const { solicitud } = await c.solicitar(contexto('admin'), { proveedor: 'elevenlabs', clave: CLAVE_C, codigo: codigoBueno() });
    assert.equal(solicitud.estado, 'pendiente', 'sin respuesta del proveedor: se guarda y el servidor la vuelve a probar');
    const { solicitud: otra } = await c.solicitar(contexto('admin'), { proveedor: 'anthropic', clave: CLAVE_A, codigo: codigoBueno() });
    assert.equal(otra.estado, 'pendiente');
  });

  it('la clave puesta: la IA hace la prueba de punta a punta (sin saldo, clave, funciona) y la voz dice lo del servidor', async () => {
    await pg.query(
      `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda) VALUES
        ('deepseek', true, 'ZZ12', 'ok', 12.5, 'USD'), ('elevenlabs', true, 'YY34', 'sin_api', NULL, NULL),
        ('openai', false, NULL, 'sin_clave', NULL, NULL)`,
    );
    const sin = agenteFalso({ ok: false, motivo: 'saldo', ms: 900 });
    const r1 = await casosCon(undefined, sin.agente).probar(contexto('admin'), { proveedor: 'deepseek' });
    assert.equal(r1.resultado, 'sin_credito');
    assert.match(r1.mensaje, /DeepSeek: sin saldo\. Recarga en la página del proveedor; mientras tanto la IA sigue con el siguiente/);
    assert.deepEqual(sin.cuerpos, [{ proveedor: 'deepseek' }]);
    const bien = await casosCon(undefined, agenteFalso({ ok: true, ms: 1234 }).agente).probar(contexto('admin'), { proveedor: 'deepseek' });
    assert.equal(bien.resultado, 'sirve');
    assert.match(bien.mensaje, /^Funciona: DeepSeek respondió en 1,2 segundos\.$/);
    const clave = await casosCon(undefined, agenteFalso({ ok: false, motivo: 'clave', ms: 10 }).agente).probar(contexto('admin'), { proveedor: 'deepseek' });
    assert.equal(clave.resultado, 'rechazada');
    const caida = await casosCon(undefined, agenteFalso(502).agente).probar(contexto('admin'), { proveedor: 'deepseek' });
    assert.equal(caida.resultado, 'falla');
    const voz = await casosCon(undefined, agenteFalso({ ok: true, ms: 1 }).agente).probar(contexto('admin'), { proveedor: 'elevenlabs' });
    assert.match(voz.mensaje, /El servidor encontró la clave de ElevenLabs/);
    const falta = await casosCon(undefined, agenteFalso({ ok: true, ms: 1 }).agente).probar(contexto('admin'), { proveedor: 'openai' });
    assert.equal(falta.resultado, 'falla');
    assert.match(falta.mensaje, /No hay clave de OpenAI/);
    assert.doesNotMatch(JSON.stringify([r1, bien, clave, caida, voz, falta]), /12\.5|USD|moneda/i);
  });

  it('el estado de cada uno en la pantalla: conectado, sin crédito, falta la clave, en espera; con dónde conseguirla', async () => {
    await pg.query(
      `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda) VALUES
        ('deepseek', true, 'ZZ12', 'ok', 0, 'USD'), ('elevenlabs', true, 'YY34', 'sin_api', NULL, NULL),
        ('anthropic', true, 'AA11', 'sin_api', NULL, NULL), ('openai', false, NULL, 'sin_clave', NULL, NULL)`,
    );
    await casos().solicitar(contexto('admin'), { proveedor: 'gemini', clave: CLAVE_B, codigo: codigoBueno() });
    const vista = await casos().vista(contexto('admin'));
    const estado = Object.fromEntries(vista.proveedores.map(p => [p.id, p.estado]));
    assert.deepEqual(estado, { deepseek: 'sin_credito', elevenlabs: 'conectado', anthropic: 'conectado', openai: 'falta_clave', gemini: 'en_espera' });
    assert.equal(vista.minutosAplicar, 5, 'la pantalla dice cuánto tarda en quedar puesta');
    const deepseek = vista.proveedores.find(p => p.id === 'deepseek')!;
    assert.equal(deepseek.paginaClaves, 'https://platform.deepseek.com/api_keys');
    assert.ok(deepseek.pasos.length >= 2);
    assert.equal(vista.proveedores.find(p => p.id === 'elevenlabs')?.esModelo, false);
    // Sin crédito: la cifra que leyó el servidor está en la vista del proveedor.
    assert.deepEqual([deepseek.saldo.valor, deepseek.saldo.moneda], [0, 'USD']);
    // Ni jerga del servidor en los textos de la pantalla.
    assert.doesNotMatch(JSON.stringify([vista.aplicador.aviso, vista.formulario.motivo, vista.proveedores.map(p => [p.uso, p.pasos])]), /aplicador|cron|\/var\/log|\.env|llave pública/i);
  });

  it(`como mucho ${PRUEBAS_POR_RATO} pruebas por persona en 15 minutos: la siguiente da 403 sin llamar al proveedor`, async () => {
    const { probador, urls } = probadorFalso({});
    const c = casosCon(probador);
    for (let i = 0; i < PRUEBAS_POR_RATO; i += 1) await c.probar(contexto('supervisora'), { proveedor: 'anthropic', clave: CLAVE_A });
    await assert.rejects(c.probar(contexto('supervisora'), { proveedor: 'anthropic', clave: CLAVE_A }), /muchas pruebas seguidas/);
    assert.equal(urls.length, PRUEBAS_POR_RATO);
  });

  it('sin el segundo factor activo, «Probar» da 403 y no llama a nadie', async () => {
    const { probador, urls } = probadorFalso({});
    await assert.rejects(casosCon(probador).probar(contexto('adminSinMfa'), { proveedor: 'deepseek', clave: CLAVE_A }), ErrorProhibido);
    assert.deepEqual(urls, []);
  });
});


//*****************************************************************//
//****  Segundo factor                                          ****//
//*****************************************************************//

describe('claves de API · segundo factor', () => {
  it('sin el segundo factor activo: ve el estado y el saldo (y que le falta el código), guarda el aviso de saldo, pero 403 al pedir', async () => {
    const vista = await casos().vista(contexto('adminSinMfa'));
    assert.equal(vista.segundoFactorActivo, false);
    assert.equal((await casos().vista(contexto('admin'))).segundoFactorActivo, true);
    assert.ok(vista.proveedores.length > 0);
    const conAviso = await casos().guardarUmbral(contexto('adminSinMfa'), 'deepseek', { valor: 3 });
    assert.equal(conAviso.umbralAviso.valor, 3);
    await casos().guardarUmbral(contexto('adminSinMfa'), 'deepseek', { valor: null });
    await assert.rejects(
      casos().solicitar(contexto('adminSinMfa'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() }),
      ErrorProhibido,
    );
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);
  });

  it('sin código o con uno malo: 403, sin guardar nada, y queda auditado (sin la clave)', async () => {
    const antes = (await filas(`SELECT 1 FROM auditoria WHERE accion = 'claves_api_mfa_fallido'`)).length;
    await assert.rejects(casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A }), ErrorProhibido);
    await assert.rejects(casos().solicitar(contexto('admin'), { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoMalo() }), ErrorProhibido);
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);
    assert.equal((await filas(`SELECT 1 FROM auditoria WHERE accion = 'claves_api_mfa_fallido'`)).length, antes + 2);
    sinClaves(await volcado(), 'la base tras un código malo');
  });

  it(`tras ${INTENTOS_MFA} códigos malos en 15 minutos, 403 aunque el código sea bueno`, async () => {
    const ctx = contexto('plataformaOwner');
    for (let i = 0; i < INTENTOS_MFA; i += 1) {
      await assert.rejects(casos().solicitar(ctx, { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoMalo() }), ErrorProhibido);
    }
    await assert.rejects(
      casos().solicitar(ctx, { proveedor: 'deepseek', clave: CLAVE_A, codigo: codigoBueno() }),
      (e: Error) => e instanceof ErrorProhibido && /Demasiados códigos/.test(e.message),
    );
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);
  });
});

//*****************************************************************//
//****  Permisos y rutas                                        ****//
//*****************************************************************//

describe('claves de API · permiso ia:gestionar (el del módulo IA, migración 074)', () => {
  it('existe en el catálogo, no es de plataforma, lo tiene la plataforma admin/owner y no `user`', () => {
    assert.ok((PERMISOS as readonly string[]).includes(PERMISO_IA_GESTIONAR));
    assert.equal(esPermisoDePlataforma(PERMISO_IA_GESTIONAR), false);
    assert.equal(FabricaRol.desde('admin').puede(PERMISO_IA_GESTIONAR), true);
    assert.equal(FabricaRol.desde('owner').puede(PERMISO_IA_GESTIONAR), true);
    assert.equal(FabricaRol.desde('user').puede(PERMISO_IA_GESTIONAR), false);
  });

  it('en la matriz de negocio lo tienen ADMIN, IA y SUPERVISOR; el permiso viejo ya no existe', async () => {
    const roles = await filas<{ codigo: string }>(
      `SELECT r.codigo FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = 'ia:gestionar' ORDER BY 1`,
    );
    assert.deepEqual(roles.map(r => r.codigo), ['ADMIN', 'IA', 'SUPERVISOR']);
    assert.equal((await filas(`SELECT 1 FROM permisos WHERE codigo = 'claves:administrar'`)).length, 0);
  });

  it('cada ruta exige el permiso, ninguna es pública, no piden cuenta y AppModule las registra', () => {
    for (const manejador of ['vista', 'solicitar'] as const) {
      const fn = ControladorClavesApi.prototype[manejador];
      assert.equal(Reflect.getMetadata(PERMISO, fn), PERMISO_IA_GESTIONAR, manejador);
      assert.equal(Reflect.getMetadata(PUBLICO, fn), undefined, manejador);
      assert.equal(Reflect.getMetadata(SIN_CUENTA, fn), true, manejador);
    }
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorClavesApi), undefined);
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[];
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    assert.ok(controladores.includes(ControladorClavesApi));
    for (const p of PROVEEDORES_CLAVES_API) assert.ok(proveedores.includes(p));
    assert.deepEqual(CONTROLADORES_CLAVES_API, [ControladorClavesApi]);
  });

  it('la guardia real: ADMIN, IA y SUPERVISOR de negocio y la plataforma admin/owner pasan', async () => {
    const pasa = async (nombre: string, manejador: 'vista' | 'solicitar'): Promise<boolean> => {
      const p = personas[nombre];
      assert.ok(p);
      const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: () => ({ sub: p.id, rol: p.rol }) } as never, comoBaseDatos(pg) as never);
      const peticion = {
        getHandler: () => ControladorClavesApi.prototype[manejador],
        getClass: () => ControladorClavesApi,
        switchToHttp: () => ({
          getRequest: () => ({ method: manejador === 'vista' ? 'GET' : 'POST', header: (n: string) => (n === 'authorization' ? 'Bearer x' : undefined) }),
        }),
      } as never;
      try {
        return await guardia.canActivate(peticion);
      } catch (error) {
        if (error instanceof ErrorProhibido) return false;
        throw error;
      }
    };
    const esperado: Record<string, boolean> = {
      admin: true,
      adminSinMfa: true, // pasa la guardia; el caso le da 403 por el segundo factor
      plataformaAdmin: true,
      plataformaOwner: true,
      supervisora: true,
      ia: true,
      asesora: false,
      auditoria: false,
      profesional: false,
      recepcion: false,
      sinRol: false,
    };
    for (const [nombre, puede] of Object.entries(esperado)) {
      assert.equal(await pasa(nombre, 'vista'), puede, `${nombre} vista`);
      assert.equal(await pasa(nombre, 'solicitar'), puede, `${nombre} solicitar`);
    }
  });
});

//*****************************************************************//
//****  Por HTTP, con la salida del proceso capturada           ****//
//*****************************************************************//

describe('claves de API · por HTTP: la clave no vuelve, no se registra y no se guarda', () => {
  let app: INestApplication;
  let base: string;
  const respuestas: string[] = [];
  const registro: string[] = [];
  const capturador: LoggerService = {
    log: (...m: unknown[]) => void registro.push(m.map(String).join(' ')),
    error: (...m: unknown[]) => void registro.push(m.map(String).join(' ')),
    warn: (...m: unknown[]) => void registro.push(m.map(String).join(' ')),
    debug: (...m: unknown[]) => void registro.push(m.map(String).join(' ')),
    verbose: (...m: unknown[]) => void registro.push(m.map(String).join(' ')),
  };
  // Toda la salida del proceso mientras corre este bloque (se sigue escribiendo: solo se copia).
  const escribirOut = process.stdout.write.bind(process.stdout);
  const escribirErr = process.stderr.write.bind(process.stderr);

  before(async () => {
    process.stdout.write = ((trozo: unknown, ...resto: unknown[]) => {
      registro.push(String(trozo));
      return (escribirOut as (...a: unknown[]) => boolean)(trozo, ...resto);
    }) as typeof process.stdout.write;
    process.stderr.write = ((trozo: unknown, ...resto: unknown[]) => {
      registro.push(String(trozo));
      return (escribirErr as (...a: unknown[]) => boolean)(trozo, ...resto);
    }) as typeof process.stderr.write;
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      comoBaseDatos(pg) as never,
    );
    @Module({
      controllers: CONTROLADORES_CLAVES_API,
      providers: [
        { provide: CasosClavesApi, useFactory: () => casos() },
        { provide: ENTORNO_CLAVES_API, useValue: entorno },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: capturador, rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    process.stdout.write = escribirOut as typeof process.stdout.write;
    process.stderr.write = escribirErr as typeof process.stderr.write;
    await app?.close();
  });

  async function pedir(metodo: 'GET' | 'POST', ruta: string, nombre: string | null, cuerpo?: unknown) {
    const cabeceras: Record<string, string> = { 'Content-Type': 'application/json' };
    if (nombre) cabeceras['Authorization'] = `Bearer ${personas[nombre]?.id}:${personas[nombre]?.rol}`;
    const r = await fetch(`${base}/api/${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await r.text();
    respuestas.push(`${r.status} ${[...r.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('; ')} ${texto}`);
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as Record<string, any>, cabeceras: r.headers };
  }

  it('401 sin sesión, 403 sin permiso, 403 sin segundo factor, 403 con código malo, 201 con el bueno', async () => {
    const cuerpo = (clave: string, codigo?: string) => ({ proveedor: 'deepseek', clave, ...(codigo === undefined ? {} : { codigo }) });
    assert.equal((await pedir('GET', 'claves-api', null)).estado, 401);
    assert.equal((await pedir('POST', 'claves-api/solicitudes', null, cuerpo(CLAVE_A, codigoBueno()))).estado, 401);
    for (const nombre of ['asesora', 'auditoria', 'sinRol']) {
      assert.equal((await pedir('GET', 'claves-api', nombre)).estado, 403, nombre);
      assert.equal((await pedir('POST', 'claves-api/solicitudes', nombre, cuerpo(CLAVE_A, codigoBueno()))).estado, 403, nombre);
    }
    // Con ia:gestionar (074) y el segundo factor activo, IA y SUPERVISOR ven la pantalla; pedir un cambio sigue
    // exigiendo el código del segundo factor en ese momento.
    for (const nombre of ['ia', 'supervisora']) {
      assert.equal((await pedir('GET', 'claves-api', nombre)).estado, 200, nombre);
      assert.equal((await pedir('POST', 'claves-api/solicitudes', nombre, cuerpo(CLAVE_A))).estado, 403, `${nombre} sin código`);
    }
    const sinMfa = await pedir('POST', 'claves-api/solicitudes', 'adminSinMfa', cuerpo(CLAVE_A, codigoBueno()));
    assert.equal(sinMfa.estado, 403);
    assert.match(sinMfa.json['mensaje'], /código de seguridad activo/);
    // Sin el código activo, ver sí (con `segundoFactorActivo: false`); pedir un cambio, no.
    const verSinMfa = await pedir('GET', 'claves-api', 'adminSinMfa');
    assert.equal(verSinMfa.estado, 200);
    assert.equal(verSinMfa.json['segundoFactorActivo'], false);
    assert.equal((await pedir('POST', 'claves-api/solicitudes', 'admin', cuerpo(CLAVE_B))).estado, 403);
    assert.equal((await pedir('POST', 'claves-api/solicitudes', 'admin', cuerpo(CLAVE_B, codigoMalo()))).estado, 403);
    assert.equal((await filas(`SELECT 1 FROM claves_api_solicitudes`)).length, 0);

    const bien = await pedir('POST', 'claves-api/solicitudes', 'admin', cuerpo(CLAVE_C, codigoBueno()));
    assert.equal(bien.estado, 201, JSON.stringify(bien.json));
    assert.equal(bien.json['solicitud']['estado'], 'pendiente');
    assert.equal(bien.json['solicitud']['huella'], CLAVE_C.slice(-4));
    assert.equal(bien.cabeceras.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(bien.json['solicitud']).sort(), ['estado', 'huella', 'id', 'motivo', 'procesadaEn', 'proveedor', 'solicitadaEn', 'solicitadaPor']);

    const vista = await pedir('GET', 'claves-api', 'admin');
    assert.equal(vista.estado, 200);
    assert.equal(vista.cabeceras.get('cache-control'), 'no-store');
    const v = vista.json as VistaClavesApi;
    assert.equal(v.proveedores.find(p => p.id === 'deepseek')?.enCurso?.huella, CLAVE_C.slice(-4));
    assert.ok(!JSON.stringify(v).includes('"cifrado"'), 'la vista no lleva el cifrado');
  });

  it('los proveedores nuevos por HTTP: 201 con la clave de Anthropic, OpenAI o Gemini, y la respuesta solo lleva sus 4 últimos', async () => {
    for (const [proveedor, clave] of [['anthropic', CLAVE_A], ['openai', CLAVE_B], ['gemini', CLAVE_C]] as const) {
      const r = await pedir('POST', 'claves-api/solicitudes', 'admin', { proveedor, clave, codigo: codigoBueno() });
      assert.equal(r.estado, 201, `${proveedor}: ${JSON.stringify(r.json)}`);
      assert.equal(r.json['solicitud']['proveedor'], proveedor);
      assert.equal(r.json['solicitud']['huella'], clave.slice(-4));
    }
    const vista = await pedir('GET', 'claves-api', 'admin');
    assert.deepEqual((vista.json as VistaClavesApi).proveedores.map(p => p.id), [...PROVEEDORES_CLAVES]);
  });

  it('un 500 después de recibir la clave tampoco la deja en el log ni en la respuesta', async () => {
    fallarAlInsertar = true;
    const r = await pedir('POST', 'claves-api/solicitudes', 'plataformaAdmin', { proveedor: 'elevenlabs', clave: CLAVE_A, codigo: codigoBueno() });
    assert.equal(r.estado, 500);
    assert.ok(registro.some(l => l.includes('fallo simulado de la base')), 'el error sí quedó en el log (si no, la prueba no prueba nada)');
    const formatoMalo = await pedir('POST', 'claves-api/solicitudes', 'admin', { proveedor: 'deepseek', clave: `${CLAVE_B} x`, codigo: codigoBueno() });
    assert.equal(formatoMalo.estado, 422);
  });

  it('al final: la clave no está en ninguna respuesta, en ninguna línea de la salida, en ninguna tabla ni en la auditoría', async () => {
    assert.ok(respuestas.length >= 15, `solo ${respuestas.length} respuestas`);
    sinClaves(respuestas.join('\n'), 'una respuesta HTTP');
    sinClaves(registro.join('\n'), 'la salida del proceso (log)');
    sinClaves(await volcado(), 'la base');
    const auditoria = await filas<{ f: string }>(`SELECT coalesce(string_agg(to_jsonb(a)::text, E'\\n'), '') AS f FROM auditoria a WHERE recurso = 'claves_api'`);
    assert.ok((auditoria[0]?.f ?? '').includes('claves_api_solicitada'), 'la solicitud quedó auditada');
    sinClaves(auditoria[0]?.f ?? '', 'la auditoría');
  });
});

//*****************************************************************//
//****  El CRM no puede descifrar                               ****//
//*****************************************************************//

function archivosTs(directorio: string): string[] {
  return readdirSync(directorio).flatMap(nombre => {
    const ruta = join(directorio, nombre);
    if (statSync(ruta).isDirectory()) return archivosTs(ruta);
    return nombre.endsWith('.ts') ? [ruta] : [];
  });
}

/** Identificadores y textos (no comentarios) de un archivo TypeScript; con `soloTextos`, sin identificadores. */
function piezas(archivo: string, soloTextos = false): string[] {
  const fuente = ts.createSourceFile(archivo, readFileSync(archivo, 'utf8'), ts.ScriptTarget.ES2022, true);
  const salida: string[] = [];
  const visitar = (nodo: ts.Node): void => {
    if (ts.isStringLiteralLike(nodo)) salida.push(nodo.text);
    if (!soloTextos && (ts.isIdentifier(nodo) || ts.isPrivateIdentifier(nodo))) salida.push(nodo.text);
    if (ts.isTemplateExpression(nodo)) {
      salida.push(nodo.head.text);
      for (const span of nodo.templateSpans) salida.push(span.literal.text);
    }
    ts.forEachChild(nodo, visitar);
  };
  visitar(fuente);
  return salida;
}

describe('claves de API · el CRM no tiene con qué descifrar', () => {
  it('ningún archivo del CRM (backend y panel) descifra con una llave privada ni la nombra', () => {
    const raices = [join(process.cwd(), 'src'), join(process.cwd(), '..', 'frontend-crm', 'src'), join(process.cwd(), '..', 'contratos', 'src')];
    const prohibido = /^(privateDecrypt|publicDecrypt|createPrivateKey|unwrapKey|decrypt|subtle)$|pkeyutl|pkcs8|PRIVATE KEY|privada\.pem|negocio-claves\/privada/;
    const hallazgos: string[] = [];
    let revisados = 0;
    for (const raiz of raices) {
      for (const archivo of archivosTs(raiz)) {
        revisados += 1;
        for (const pieza of piezas(archivo)) if (prohibido.test(pieza)) hallazgos.push(`${relative(process.cwd(), archivo)}: ${pieza}`);
      }
    }
    assert.ok(revisados > 100, `solo ${revisados} archivos: el recorrido falló`);
    assert.deepEqual(hallazgos, []);
  });

  it('el módulo de claves solo cifra: no usa descifrar, ni el cifrador del CRM, ni lee `cifrado`', () => {
    const dir = join(process.cwd(), 'src', 'modulos', 'claves-api');
    const hallazgos: string[] = [];
    let conCifrado = 0;
    for (const archivo of archivosTs(dir)) {
      const texto = readFileSync(archivo, 'utf8');
      for (const pieza of piezas(archivo)) {
        if (/descifrar|Decipher|decrypt|Cifrador/i.test(pieza)) hallazgos.push(`${relative(dir, archivo)}: ${pieza}`);
      }
      for (const pieza of piezas(archivo, true)) {
        // Cualquier texto del código (SQL incluido) que nombre la columna `cifrado` solo puede
        // escribirla (INSERT) o borrarla (`cifrado = NULL`): nunca leerla.
        if (/\bcifrado\b/.test(pieza)) {
          conCifrado += 1;
          const escribe = /INSERT INTO claves_api_solicitudes/.test(pieza) || /cifrado = NULL/.test(pieza);
          const lee = /\bRETURNING\b[\s\S]*\bcifrado\b/i.test(pieza) || /\bSELECT\b[\s\S]*\bcifrado\b/i.test(pieza);
          if (!escribe || lee) hallazgos.push(`${relative(dir, archivo)}: «${pieza.replace(/\s+/g, ' ').slice(0, 80)}»`);
        }
      }
      if (/import[^;]*nucleo\/cifrador/.test(texto)) hallazgos.push(`${relative(dir, archivo)}: importa el cifrador`);
    }
    assert.ok(conCifrado >= 2, 'no se encontró el INSERT ni el borrado del cifrado: la prueba no prueba nada');
    assert.deepEqual(hallazgos, []);
    const fuente = readFileSync(join(dir, 'claves-api.ts'), 'utf8');
    assert.match(fuente, /publicEncrypt\(/);
  });
});

//*****************************************************************//
//****  Migración 037 y nginx                                   ****//
//*****************************************************************//

describe('migración 037', () => {


  it('las tres tablas tienen exactamente estas columnas: ninguna para la clave en claro (y  solo las exceptúa a ellas)', async () => {
    const columnas = (await esquema(pg)).columnas.filter(c => c.startsWith('claves_api_')).map(c => c.split(' ').slice(0, 2).join(' '));
    assert.deepEqual(columnas, [
      'claves_api_aplicador.id smallint',
      'claves_api_aplicador.llave_huella character(64)',
      'claves_api_aplicador.resultado character',
      'claves_api_aplicador.ultima_corrida timestamp',
      'claves_api_aplicador.version character',
      'claves_api_proveedores.clave_presente boolean',
      'claves_api_proveedores.consumo numeric(18,4)',
      'claves_api_proveedores.huella_actual character',
      'claves_api_proveedores.leido_en timestamp',
      'claves_api_proveedores.limite numeric(18,4)',
      'claves_api_proveedores.moneda character',
      'claves_api_proveedores.proveedor character',
      'claves_api_proveedores.renueva_en timestamp',
      'claves_api_proveedores.saldo numeric(18,4)',
      'claves_api_proveedores.saldo_estado character',
      'claves_api_proveedores.saldo_motivo character',
      'claves_api_solicitudes.cifrado text',
      'claves_api_solicitudes.estado character',
      'claves_api_solicitudes.formato character',
      'claves_api_solicitudes.huella character',
      'claves_api_solicitudes.id uuid',
      'claves_api_solicitudes.intentos smallint',
      'claves_api_solicitudes.llave_huella character(64)',
      'claves_api_solicitudes.motivo character',
      'claves_api_solicitudes.procesada_en timestamp',
      'claves_api_solicitudes.proveedor character',
      'claves_api_solicitudes.solicitada_en timestamp',
      'claves_api_solicitudes.solicitada_por uuid',
    ]);
    const huellas = (await esquema(pg)).columnas.filter(c => /^claves_api_\w+\.huella(_actual)? /.test(c));
    for (const h of huellas) assert.match(h, /character varying\(4\)/, `${h}: solo los 4 últimos caracteres`);
  });

  it('la base no deja cerrar una solicitud sin borrar el cifrado, ni dejar una en curso sin él, ni dos en curso', async () => {
    const llave = 'a'.repeat(64);
    const insertar = (estado: string, cifrado: string | null, proveedor = 'deepseek') =>
      pg.query(
        `INSERT INTO claves_api_solicitudes (id, proveedor, estado, cifrado, llave_huella, huella, procesada_en)
         VALUES ($1, $2, $3, $4, $5, 'ab12', $6)`,
        [randomUUID(), proveedor, estado, cifrado, llave, ['pendiente', 'aplicando'].includes(estado) ? null : new Date()],
      );
    await assert.rejects(insertar('aplicada', 'QUJD'), /claves_api_cifrado_solo_en_curso/);
    await assert.rejects(insertar('pendiente', null), /claves_api_cifrado_solo_en_curso/);
    await insertar('pendiente', 'QUJD');
    await assert.rejects(insertar('aplicando', 'QUJD'), /claves_api_una_en_curso/);
    await insertar('pendiente', 'QUJD', 'elevenlabs');
    await assert.rejects(
      pg.query(`UPDATE claves_api_solicitudes SET estado = 'aplicada', procesada_en = now() WHERE proveedor = 'deepseek'`),
      /claves_api_cifrado_solo_en_curso/,
    );
    await pg.query(`UPDATE claves_api_solicitudes SET estado = 'aplicada', cifrado = NULL, procesada_en = now() WHERE proveedor = 'deepseek'`);
  });
});

describe('nginx del panel: /chatwoot-claves y /panel/claves', () => {
  const conf = readFileSync(join(process.cwd(), '..', 'frontend-crm', 'nginx.conf'), 'utf8');
  const bloque = (cabecera: string): string | null => {
    const inicio = conf.indexOf(`location ${cabecera} {`);
    if (inicio < 0) return null;
    const fin = conf.indexOf('}', inicio);
    return fin < 0 ? null : conf.slice(inicio, fin + 1);
  };

  it('/chatwoot-claves solo se deja enmarcar por la bandeja de Chatwoot del mismo dominio, sin caché', () => {
    const b = bloque('~ "^/chatwoot-claves(/|;|$)"');
    assert.ok(b, 'falta el bloque location ~ "^/chatwoot-claves(/|;|$)"');
    assert.deepEqual(b.match(/add_header\s+Content-Security-Policy\s+"[^"]*"\s+always;/g), [
      'add_header Content-Security-Policy "$csp_panel; frame-ancestors $origen_chatwoot" always;',
    ]);
    assert.match(b, /add_header Cache-Control "no-store" always;/);
    assert.match(b, /try_files \/index\.html =404;/);
  });

  it('/panel/claves no la enmarca nadie y no va a caché', () => {
    const b = bloque('~ "^/panel/claves(/|;|$)"');
    assert.ok(b, 'falta el bloque location ~ "^/panel/claves(/|;|$)"');
    assert.match(b, /add_header X-Frame-Options "DENY" always;/);
    assert.match(b, /add_header Cache-Control "no-store" always;/);
    assert.match(b, /frame-ancestors 'none'/);
    assert.doesNotMatch(b, /\$origen_chatwoot/);
  });

  it('/panel/ia/proveedores-y-claves («Proveedores y claves», ; y /panel/ia/claves) tampoco la enmarca nadie ni va a caché', () => {
    const b = bloque('~ "^/panel/ia/(proveedores-y-claves|claves)(/|;|$)"');
    assert.ok(b, 'falta el bloque location ~ "^/panel/ia/(proveedores-y-claves|claves)(/|;|$)"');
    assert.match('/panel/ia/proveedores-y-claves', /^\/panel\/ia\/(proveedores-y-claves|claves)(\/|;|$)/);
    assert.match(b, /add_header X-Frame-Options "DENY" always;/);
    assert.match(b, /add_header Cache-Control "no-store" always;/);
    assert.match(b, /frame-ancestors 'none'/);
    assert.doesNotMatch(b, /\$origen_chatwoot/);
  });

  it('una expresión de location con «;» va entre comillas (sin ellas nginx no arranca: caída del panel)', () => {
    const sinComillas = conf.split('\n').filter((l) => /^\s*location\s+~\*?\s+[^"\s][^{]*;[^{]*\{/.test(l));
    assert.deepEqual(sinComillas, []);
  });
});
