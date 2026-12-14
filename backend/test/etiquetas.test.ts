import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  FabricaRol,
  PERMISOS,
  PERMISO_ETIQUETAS,
  ROLES_ADMINISTRATIVOS,
  esPermisoDePlataforma,
  validarEntradaEtiqueta,
  type NombreRol,
} from '../../contratos/src/index';
import {
  AdministracionChatwoot,
  ErrorChatwootAdministracion,
  type AutomatizacionChatwoot,
  type CarpetaChatwoot,
  type EtiquetaChatwoot,
  type MacroChatwoot,
} from '../src/integraciones/chatwoot';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosEtiquetas } from '../src/modulos/etiquetas/casos-etiquetas';
import { ControladorEtiquetas } from '../src/modulos/etiquetas/controlador-etiquetas';
import { ETIQUETAS_DEL_SISTEMA, motivosDeSistema } from '../src/modulos/etiquetas/etiquetas-del-sistema';
import { usosEnChatwoot } from '../src/modulos/etiquetas/usos-etiqueta';
import { ControladorLeads } from '../src/modulos/http/controladores';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { Configuracion } from '../src/nucleo/configuracion';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Requerimientos 15 y 02 del negocio.
 *
 * 15: «Todos los usuarios deben poder crear leads manualmente […]. La administración y eliminación de registros queda
 * reservada al administrador». Comprobación: «Una asesora crea y atiende un lead, pero no puede eliminarlo; un
 * administrador sí dispone de esa acción».
 *
 * 02: «Se requiere un permiso específico de Gestionar etiquetas, asignable por el administrador […]. Antes de eliminar
 * una etiqueta utilizada por una automatización, mostrar dónde se usa». Comprobación: «Una cuenta autorizada gestiona
 * etiquetas; una cuenta sin el permiso no accede a esa función».
 *
 * Contra PostgreSQL real (PGlite) con las migraciones del migrador y la guardia real, por HTTP. Chatwoot es un doble
 * en memoria que anota cada llamada: sin el permiso, la petición no llega ni a Chatwoot. Datos [EJEMPLO].
 */

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};

async function persona(nombre: string, rolesNegocio: string[], plataforma: NombreRol = 'user') {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolesNegocio);
  if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
  personas[nombre] = { id, rol: plataforma };
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  await persona('asesora', ['ASESOR']);
  await persona('sinRol', []);
  await persona('supervisora', ['SUPERVISOR']);
  await persona('recepcion', ['RECEPCION']);
  await persona('auditoria', ['AUDITORIA']);
  await persona('admin', ['ADMIN']);
  // Una cuenta, un rol: ETIQUETAS ya no se suma a otro rol. Antes era ASESOR + ETIQUETAS.
  await persona('gestoraEtiquetas', ['ETIQUETAS']);
  await persona('plataformaAdmin', [], 'admin');
  await persona('plataformaOwner', [], 'owner');
});

after(async () => {
  await pg.close();
});

const roles = async (permiso: string) =>
  (
    await pg.query<{ codigo: string }>(
      `SELECT r.codigo FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = $1 ORDER BY 1`,
      [permiso],
    )
  ).rows.map(f => f.codigo);

describe('permisos de leads en el catálogo y en la base', () => {
  it('`user` (todo el personal) ya no trae leads: llegan por su rol (079); eliminar, solo admin y owner', () => {
    const user = FabricaRol.desde('user');
    for (const p of ['lead:leer', 'lead:eliminar'] as const) assert.equal(user.puede(p), false, p);
    for (const p of ['lead:leer', 'lead:eliminar'] as const) {
      assert.equal(FabricaRol.desde('admin').puede(p), true, p);
      assert.equal(FabricaRol.desde('owner').puede(p), true, p);
    }
    assert.equal(esPermisoDePlataforma('lead:eliminar'), false, 'un rol de negocio (ADMIN) también puede darlo');
  });

  it('en la base, solo el rol de negocio ADMIN da lead:eliminar; crear leads va con Leads (080), que abre quien los trabaja', async () => {
    assert.deepEqual(await roles('lead:eliminar'), ['ADMIN']);
    // Requerimiento 15: quien trabaja leads los crea. Desde la 080 crear es parte del módulo Leads (`lead:leer`).
    assert.deepEqual(await roles('lead:leer'), ['ADMIN', 'ASESOR', 'AUDITORIA', 'SISTEMA', 'SUPERVISOR']);
  });

  it('eliminar clientes y citas, solo admin/owner; crear y editar, por el módulo', async () => {
    const usuario = FabricaRol.desde('user');
    for (const p of ['cliente:eliminar', 'cita:eliminar', 'cliente:leer', 'cita:leer'] as const) assert.equal(usuario.puede(p), false, p);
    assert.equal(FabricaRol.desde('admin').puede('cliente:eliminar'), true);
    assert.equal(FabricaRol.desde('admin').puede('cita:eliminar'), true);
    assert.deepEqual(await roles('cliente:eliminar'), ['ADMIN']);
    assert.deepEqual(await roles('cita:eliminar'), ['ADMIN']);
    assert.ok((await roles('cliente:leer')).includes('ASESOR'));
    assert.ok((await roles('cita:leer')).includes('RECEPCION'));
  });
});

describe('etiqueta:administrar en el catálogo, la base y las rutas', () => {
  it('existe, no es de plataforma, lo tiene la plataforma admin/owner y no `user`', () => {
    assert.equal(PERMISO_ETIQUETAS, 'etiqueta:administrar');
    assert.ok((PERMISOS as readonly string[]).includes(PERMISO_ETIQUETAS));
    assert.equal(esPermisoDePlataforma(PERMISO_ETIQUETAS), false);
    assert.equal(FabricaRol.desde('admin').puede(PERMISO_ETIQUETAS), true);
    assert.equal(FabricaRol.desde('owner').puede(PERMISO_ETIQUETAS), true);
    assert.equal(FabricaRol.desde('user').puede(PERMISO_ETIQUETAS), false);
  });

  it('en la base: lo dan ADMIN y el rol nuevo ETIQUETAS, que solo da ese permiso, no exige MFA y no es administrativo', async () => {
    assert.deepEqual(await roles(PERMISO_ETIQUETAS), ['ADMIN', 'ETIQUETAS']);
    const rol = (await pg.query<{ nombre: string; exige_mfa: boolean; del_sistema: boolean }>(`SELECT nombre, exige_mfa, del_sistema FROM roles WHERE codigo = 'ETIQUETAS'`)).rows[0];
    assert.deepEqual(rol, { nombre: 'Gestión de etiquetas', exige_mfa: false, del_sistema: true });
    const suyos = (
      await pg.query<{ permiso_codigo: string }>(`SELECT rp.permiso_codigo FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE r.codigo = 'ETIQUETAS'`)
    ).rows.map(f => f.permiso_codigo);
    assert.deepEqual(suyos, [PERMISO_ETIQUETAS]);
    // No es administrativo; desde la 091 tampoco se ofrece: es técnico y no se suma a otro rol.
    assert.equal(ROLES_ADMINISTRATIVOS.includes('ETIQUETAS'), false);
  });



  it('las cuatro rutas de /etiquetas piden etiqueta:administrar y ninguna es pública', () => {
    for (const metodo of ['listar', 'crear', 'usos', 'eliminar']) {
      const manejador = (ControladorEtiquetas.prototype as unknown as Record<string, object>)[metodo]!;
      assert.equal(Reflect.getMetadata(PERMISO, manejador), PERMISO_ETIQUETAS, metodo);
      assert.equal(Reflect.getMetadata(PUBLICO, manejador), undefined, metodo);
    }
  });
});

describe('etiquetas del sistema', () => {
  it('incluyen todas las del agente (lee su código) y la de «IA apagada»', () => {
    const decidir = readFileSync(join(__dirname, '..', '..', 'agente-ia', 'src', 'turnos', 'decidir.ts'), 'utf8');
    const bloque = /export const ETIQUETAS_DEL_AGENTE = \[([\s\S]*?)\] as const/.exec(decidir);
    assert.ok(bloque, 'no se encontró ETIQUETAS_DEL_AGENTE en el agente');
    const delAgente = [...bloque[1]!.matchAll(/'([a-z0-9_-]+)'/g)].map(m => m[1]!);
    assert.ok(delAgente.length >= 10, `solo ${delAgente.length}: la lectura falló`);
    const apagada = /export const ETIQUETA_IA_APAGADA = '([a-z0-9_-]+)'/.exec(decidir)?.[1];
    assert.equal(apagada, 'ia-apagada');
    for (const e of [...delAgente, apagada!]) assert.ok(motivosDeSistema(e), `«${e}» la usa el agente y no está en etiquetas-del-sistema.ts`);
  });


  it('las del CRM por su nombre: temperatura, sin-respuesta, datos-minimos, cita-agendada, capi_*, recordatorio-cita y campana', () => {
    for (const e of ['frio', 'tibio', 'caliente', 'sin-respuesta', 'datos-minimos', 'cita-agendada', 'capi_ok', 'capi_duplicado', 'capi_error', 'recordatorio-cita', 'campana']) {
      assert.ok(motivosDeSistema(e), e);
    }
    assert.equal(motivosDeSistema('promo-noviembre'), null);
    assert.equal(motivosDeSistema('seguimiento'), null, 'la usan dos macros, pero ni el CRM ni el agente');
    assert.ok(motivosDeSistema('IA-Apagada'), 'compara en minúsculas, como guarda Chatwoot');
    assert.equal(new Set(ETIQUETAS_DEL_SISTEMA).size, ETIQUETAS_DEL_SISTEMA.length);
    // agendar-asesoria: la pone el agente al pasar a una persona, la lee el pipeline automático y, es la
    // etiqueta de la cita confirmada por la IA; los tres motivos.
    assert.equal(motivosDeSistema('agendar-asesoria')!.length, 3);
    // las dos etiquetas nuevas de la agenda de la IA son del sistema.
    for (const e of ['ia-agendando', 'agenda-asesora']) assert.ok(motivosDeSistema(e), e);
  });
});

describe('validar el nombre como Chatwoot (y como las reglas del CRM)', () => {
  it('acepta minúsculas, dígitos, guiones; pasa a minúsculas; rechaza espacios, tildes, 1 carácter y colores mal escritos', () => {
    assert.deepEqual(validarEntradaEtiqueta({ titulo: ' Promo-Dic_2026 ', color: '#1f93ff', descripcion: ' x ' }).valor, {
      titulo: 'promo-dic_2026',
      color: '#1F93FF',
      descripcion: 'x',
    });
    for (const titulo of ['cita confirmada', 'asesoría', 'ñandú', 'x', '-empieza', '', 'a'.repeat(51)]) {
      const r = validarEntradaEtiqueta({ titulo, color: '#000000' });
      assert.equal(r.valor, null, titulo);
      assert.equal(r.detalles[0]?.campo, 'titulo', titulo);
    }
    assert.equal(validarEntradaEtiqueta({ titulo: 'ok', color: 'rojo' }).detalles[0]?.campo, 'color');
    assert.equal(validarEntradaEtiqueta({ titulo: 'ok', color: '#000000', descripcion: 'd'.repeat(301) }).detalles[0]?.campo, 'descripcion');
    assert.equal(validarEntradaEtiqueta(null).valor, null);
  });
});

describe('usos en Chatwoot (puro)', () => {
  it('encuentra macros, automatizaciones (acción y condición) y carpetas que la nombran, sin mayúsculas, y nada más', () => {
    const usos = usosEnChatwoot('promo', {
      macros: [
        { id: 1, nombre: 'Marcar promo', visibilidad: 'global', acciones: [{ accion: 'add_label', parametros: ['Promo'] }] },
        { id: 2, nombre: 'Otra', visibilidad: 'global', acciones: [{ accion: 'add_label', parametros: ['promo-2'] }, { accion: 'send_message', parametros: ['promo'] }] },
      ],
      automatizaciones: [
        {
          id: 3,
          nombre: 'Si promo, asignar',
          activa: false,
          evento: 'conversation_updated',
          condiciones: [{ atributo: 'labels', operador: 'equal_to', valores: ['promo'] }],
          acciones: [{ accion: 'remove_label', parametros: ['promo'] }],
        },
      ],
      carpetas: [{ id: 4, nombre: 'Promos', condiciones: [{ atributo: 'labels', operador: 'equal_to', valores: ['promo'] }] }],
    });
    assert.deepEqual(usos.map(u => [u.lugar, u.nombre, u.activa]), [
      ['macro', 'Marcar promo', null],
      ['automatizacion', 'Si promo, asignar', false],
      ['carpeta', 'Promos', null],
    ]);
    assert.match(usos[0]!.efecto, /pone la etiqueta/);
    assert.match(usos[1]!.efecto, /condición \(equal_to\).*quita la etiqueta/);
  });
});

describe('AdministracionChatwoot habla con la API de Chatwoot 4.17.1 como dice su código', () => {
  const MINIMAS: Record<string, string> = {
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/d',
    JWT_SECRETO: 'secreto-de-prueba-largo',
    CIFRADO_CLAVE: 'a'.repeat(64),
    HMAC_CLAVE: 'b'.repeat(64),
    CHATWOOT_URL: 'http://chatwoot.prueba',
    CHATWOOT_TOKEN: 'token-administracion-de-prueba',
    CHATWOOT_CUENTA_ID: '1',
  };
  let previo: NodeJS.ProcessEnv;
  let fetchPrevio: typeof fetch;
  const vistas: { metodo: string; url: string; token: string | null; cuerpo: unknown }[] = [];

  beforeEach(() => {
    previo = { ...process.env };
    fetchPrevio = globalThis.fetch;
    Object.assign(process.env, MINIMAS);
    vistas.length = 0;
    globalThis.fetch = (async (entrada: string | URL, init?: RequestInit) => {
      const url = String(entrada);
      const metodo = init?.method ?? 'GET';
      const cabeceras = (init?.headers ?? {}) as Record<string, string>;
      vistas.push({ metodo, url, token: cabeceras['api_access_token'] ?? null, cuerpo: init?.body ? JSON.parse(String(init.body)) : undefined });
      const ruta = url.replace('http://chatwoot.prueba/api/v1/accounts/1', '');
      if (metodo === 'GET' && ruta === '/labels') return Response.json({ payload: [{ id: 2, title: 'promo', description: null, color: '#1f93ff', show_on_sidebar: true }, { id: 'x' }] });
      if (metodo === 'POST' && ruta === '/labels') return Response.json({ id: 5, title: 'nueva', description: 'd', color: '#000000', show_on_sidebar: true });
      if (metodo === 'DELETE' && ruta === '/labels/2') return new Response(null, { status: 200 });
      if (metodo === 'DELETE' && ruta === '/labels/9') return new Response('{"error":"x"}', { status: 403 });
      if (ruta === '/macros') {
        return Response.json({ payload: [{ id: 1, name: 'M', visibility: 'global', created_by: { id: 3, email: 'persona@negocio.co' }, actions: [{ action_name: 'add_label', action_params: ['promo'] }] }] });
      }
      if (ruta === '/automation_rules') return Response.json({ payload: [{ id: 4, name: 'A', active: true, event_name: 'message_created', conditions: [{ attribute_key: 'labels', filter_operator: 'equal_to', values: ['promo'] }], actions: [] }] });
      if (ruta === '/custom_filters?filter_type=conversation') return Response.json([{ id: 6, name: 'C', query: { payload: [{ attribute_key: 'labels', filter_operator: 'equal_to', values: ['promo'] }] } }]);
      if (ruta.startsWith('/conversations/meta?')) return Response.json({ meta: { mine_count: 0, assigned_count: 3, unassigned_count: 1, all_count: 4 } });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
  });
  afterEach(() => {
    process.env = previo;
    globalThis.fetch = fetchPrevio;
  });

  it('lee, crea, cuenta y elimina por las rutas de v4.17.1 con el token de administración, y no guarda correos', async () => {
    const cw = new AdministracionChatwoot(new Configuracion());
    assert.deepEqual(await cw.etiquetas(), [{ id: 2, titulo: 'promo', descripcion: '', color: '#1f93ff' }]);
    assert.deepEqual(await cw.crearEtiqueta({ titulo: 'nueva', color: '#000000', descripcion: 'd' }), { id: 5, titulo: 'nueva', descripcion: 'd', color: '#000000' });
    await cw.eliminarEtiqueta(2);
    const macros = await cw.macros();
    assert.doesNotMatch(JSON.stringify(macros), /@|created_by/);
    assert.deepEqual(macros, [{ id: 1, nombre: 'M', visibilidad: 'global', acciones: [{ accion: 'add_label', parametros: ['promo'] }] }]);
    assert.equal((await cw.automatizaciones())[0]!.condiciones[0]!.valores[0], 'promo');
    assert.equal((await cw.carpetas())[0]!.condiciones[0]!.atributo, 'labels');
    assert.equal(await cw.contarConversacionesConEtiqueta('promo-dic'), 4);
    assert.deepEqual(
      vistas.map(v => `${v.metodo} ${v.url.replace('http://chatwoot.prueba/api/v1/accounts/1', '')}`),
      [
        'GET /labels',
        'POST /labels',
        'DELETE /labels/2',
        'GET /macros',
        'GET /automation_rules',
        'GET /custom_filters?filter_type=conversation',
        'GET /conversations/meta?status=all&labels[]=promo-dic',
      ],
    );
    assert.ok(vistas.every(v => v.token === 'token-administracion-de-prueba'));
    // Sin raíz, como configurar-chatwoot.sh: Rails lo envuelve en `label`.
    assert.deepEqual(vistas[1]!.cuerpo, { title: 'nueva', description: 'd', color: '#000000', show_on_sidebar: true });
  });

  it('un error de Chatwoot sale con su código y sin repetir ids ni nombres en el mensaje', async () => {
    const cw = new AdministracionChatwoot(new Configuracion());
    await assert.rejects(cw.eliminarEtiqueta(9), (e: unknown) => e instanceof ErrorChatwootAdministracion && e.estado === 403 && /DELETE \/labels\/:id$/.test(e.message));
  });
});

//****  Por HTTP, con la guardia real  ****//

/** Chatwoot en memoria: el catálogo, macros, automatizaciones y carpetas; anota cada llamada. */
class ChatwootDoble {
  llamadas: string[] = [];
  etiquetasCatalogo: EtiquetaChatwoot[] = [];
  macrosLista: MacroChatwoot[] = [];
  automatizacionesLista: AutomatizacionChatwoot[] = [];
  carpetasLista: CarpetaChatwoot[] = [];
  conteo: number | Error = 0;
  fallarMacros = false;
  private siguiente = 100;

  configurada() {
    return true;
  }
  async etiquetas() {
    this.llamadas.push('etiquetas');
    return this.etiquetasCatalogo.map(e => ({ ...e }));
  }
  async crearEtiqueta(d: { titulo: string; color: string; descripcion: string }) {
    this.llamadas.push(`crear:${d.titulo}`);
    const e = { id: this.siguiente++, titulo: d.titulo, color: d.color, descripcion: d.descripcion };
    this.etiquetasCatalogo.push(e);
    return e;
  }
  async actualizarEtiqueta(id: number, d: { color: string; descripcion: string }) {
    this.llamadas.push(`actualizar:${id}`);
    const e = this.etiquetasCatalogo.find(x => x.id === id)!;
    e.color = d.color;
    e.descripcion = d.descripcion;
    return { ...e };
  }
  async eliminarEtiqueta(id: number) {
    this.llamadas.push(`eliminar:${id}`);
    this.etiquetasCatalogo = this.etiquetasCatalogo.filter(e => e.id !== id);
  }
  async macros() {
    this.llamadas.push('macros');
    if (this.fallarMacros) throw new ErrorChatwootAdministracion(500, 'Chatwoot respondió 500 a GET /macros');
    return this.macrosLista;
  }
  async automatizaciones() {
    this.llamadas.push('automatizaciones');
    return this.automatizacionesLista;
  }
  async carpetas() {
    this.llamadas.push('carpetas');
    return this.carpetasLista;
  }
  async contarConversacionesConEtiqueta(titulo: string) {
    this.llamadas.push(`contar:${titulo}`);
    if (this.conteo instanceof Error) throw this.conteo;
    return this.conteo;
  }
}

describe('por HTTP con la guardia real: leads (req. 15) y etiquetas (req. 02)', () => {
  let app: INestApplication;
  let base = '';
  const chatwoot = new ChatwootDoble();
  const crm: string[] = [];
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const LEAD = '00000000-0000-4000-8000-0000000000aa';

  before(async () => {
    // tsx no emite `design:paramtypes`: ControladorLeads no lleva @Inject (como en permiso-enviar-campanas.test.ts).
    Reflect.defineMetadata('design:paramtypes', [CasosCrm], ControladorLeads);
    const db = comoBaseDatos(pg);
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      db as never,
    );
    const casosEtiquetas = new CasosEtiquetas(db as never, new Auditor(db as never), chatwoot as never);
    @Module({
      controllers: [ControladorLeads, ControladorEtiquetas],
      providers: [
        {
          provide: CasosCrm,
          useValue: {
            crearLead: async () => (crm.push('crear'), { id: LEAD }),
            eliminarLead: async () => (crm.push('eliminar'), { eliminado: true }),
          },
        },
        { provide: CasosEtiquetas, useValue: casosEtiquetas },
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

  beforeEach(() => {
    chatwoot.llamadas = [];
    crm.length = 0;
  });

  async function pedir(metodo: string, ruta: string, nombre: string, cuerpo?: unknown): Promise<{ estado: number; json: any }> {
    const p = personas[nombre];
    assert.ok(p, nombre);
    const r = await fetch(`${base}/api/${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuenta },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, json: texto ? JSON.parse(texto) : null };
  }

  describe('«una asesora crea y atiende un lead, pero no puede eliminarlo; un administrador sí»', () => {
    it('quien tiene Leads crea leads; sin el módulo, 403 (080)', async () => {
      for (const nombre of ['asesora', 'supervisora', 'admin', 'plataformaAdmin']) {
        crm.length = 0;
        assert.equal((await pedir('POST', 'leads', nombre, {})).estado, 201, nombre);
        assert.deepEqual(crm, ['crear'], nombre);
      }
      for (const nombre of ['sinRol', 'recepcion', 'auditoria', 'gestoraEtiquetas']) {
        crm.length = 0;
        assert.equal((await pedir('POST', 'leads', nombre, {})).estado, 403, nombre);
        assert.deepEqual(crm, [], nombre);
      }
    });

    it('la asesora y el resto del personal: 403 al eliminar, y la petición no llega al caso de uso', async () => {
      for (const nombre of ['asesora', 'sinRol', 'supervisora', 'recepcion', 'auditoria', 'gestoraEtiquetas']) {
        const r = await pedir('DELETE', `leads/${LEAD}`, nombre);
        assert.equal(r.estado, 403, nombre);
        assert.equal(r.json.codigo, 'prohibido', nombre);
      }
      assert.deepEqual(crm, []);
    });

    it('el ADMIN de negocio y la plataforma admin/owner sí eliminan', async () => {
      for (const nombre of ['admin', 'plataformaAdmin', 'plataformaOwner']) {
        crm.length = 0;
        assert.equal((await pedir('DELETE', `leads/${LEAD}`, nombre)).estado, 200, nombre);
        assert.deepEqual(crm, ['eliminar'], nombre);
      }
    });
  });

  describe('«una cuenta autorizada gestiona etiquetas; una cuenta sin el permiso no accede»', () => {
    let pipeline = '';
    let etapa = '';

    before(async () => {
      chatwoot.etiquetasCatalogo = [
        { id: 1, titulo: 'ia-apagada', color: '#6B7280', descripcion: 'La IA no responde en este chat.' },
        { id: 2, titulo: 'promo-noviembre', color: '#B7791F', descripcion: 'Campaña de noviembre [EJEMPLO].' },
        { id: 3, titulo: 'sin-uso', color: '#000000', descripcion: '' },
      ];
      chatwoot.macrosLista = [
        { id: 7, nombre: 'Promo: marcar [EJEMPLO]', visibilidad: 'global', acciones: [{ accion: 'add_label', parametros: ['promo-noviembre'] }] },
      ];
      chatwoot.automatizacionesLista = [
        {
          id: 8,
          nombre: 'Promo: a marketing [EJEMPLO]',
          activa: true,
          evento: 'conversation_updated',
          condiciones: [{ atributo: 'labels', operador: 'equal_to', valores: ['promo-noviembre'] }],
          acciones: [{ accion: 'assign_team', parametros: [3] }],
        },
      ];
      chatwoot.carpetasLista = [{ id: 9, nombre: 'Promos [EJEMPLO]', condiciones: [{ atributo: 'labels', operador: 'equal_to', valores: ['promo-noviembre'] }] }];
      chatwoot.conteo = 12;
      // Una acción de etapa y una regla por etiqueta del CRM que la nombran (032 y 035).
      pipeline = randomUUID();
      etapa = randomUUID();
      await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,'Contact center [EJEMPLO]','contact_center','lead')`, [pipeline, cuenta]);
      await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$2,'Interesada',0)`, [etapa, pipeline]);
      await pg.query(
        `INSERT INTO pipeline_etapa_acciones (id, cuenta_id, pipeline_id, etapa_id, tipo, nombre, etiqueta) VALUES ($1,$2,$3,$4,'etiqueta_chatwoot','Marcar promo [EJEMPLO]','promo-noviembre')`,
        [randomUUID(), cuenta, pipeline, etapa],
      );
      await pg.query(
        `INSERT INTO etiqueta_reglas (id, cuenta_id, etiqueta, tipo, nombre, pipeline_id, etapa_id, activa) VALUES ($1,$2,'promo-noviembre','mover_etapa','Promo a Interesada [EJEMPLO]',$3,$4,false)`,
        [randomUUID(), cuenta, pipeline, etapa],
      );
    });

    it('sin el permiso: 403 en las cuatro rutas, y Chatwoot no recibe ninguna llamada', async () => {
      for (const nombre of ['asesora', 'sinRol', 'supervisora', 'recepcion', 'auditoria']) {
        assert.equal((await pedir('GET', 'etiquetas', nombre)).estado, 403, nombre);
        assert.equal((await pedir('POST', 'etiquetas', nombre, { titulo: 'nueva', color: '#000000' })).estado, 403, nombre);
        assert.equal((await pedir('GET', 'etiquetas/2/usos', nombre)).estado, 403, nombre);
        assert.equal((await pedir('DELETE', 'etiquetas/3?confirmar=sin-uso', nombre)).estado, 403, nombre);
      }
      assert.deepEqual(chatwoot.llamadas, []);
    });

    it('con el permiso (ETIQUETAS, ADMIN, plataforma admin/owner) lista, con las del sistema marcadas y su motivo', async () => {
      for (const nombre of ['gestoraEtiquetas', 'admin', 'plataformaAdmin', 'plataformaOwner']) {
        const r = await pedir('GET', 'etiquetas', nombre);
        assert.equal(r.estado, 200, nombre);
        const porTitulo = Object.fromEntries((r.json.items as { titulo: string; sistema: { motivos: string[] } | null }[]).map(e => [e.titulo, e]));
        assert.match(porTitulo['ia-apagada']!.sistema!.motivos.join(' '), /Apaga la IA en ese chat/);
        assert.equal(porTitulo['promo-noviembre']!.sistema, null);
      }
    });

    it('editar qué significa (y el color), también de una del sistema; sin el permiso, 403 sin llamar a Chatwoot', async () => {
      for (const nombre of ['asesora', 'sinRol', 'supervisora', 'recepcion', 'auditoria']) {
        assert.equal((await pedir('PATCH', 'etiquetas/1', nombre, { color: '#000000', descripcion: 'x' })).estado, 403, nombre);
      }
      assert.deepEqual(chatwoot.llamadas, []);
      const r = await pedir('PATCH', 'etiquetas/1', 'gestoraEtiquetas', { color: '#6b7280', descripcion: '  La IA no responde en esta conversación.  ', titulo: 'otro-nombre' });
      assert.equal(r.estado, 200);
      assert.deepEqual([r.json.titulo, r.json.color, r.json.descripcion], ['ia-apagada', '#6B7280', 'La IA no responde en esta conversación.'], 'el nombre no cambia');
      assert.equal(r.json.significadoPropuesto, 'La IA no responde en esta conversación: la atiende una persona.');
      const [registro] = await auditoriaDe(pg, 'etiqueta_actualizada');
      assert.equal(registro!.actor_id, personas['gestoraEtiquetas']!.id);
      assert.equal(registro!.antes.descripcion, 'La IA no responde en este chat.');
      const mala = await pedir('PATCH', 'etiquetas/1', 'admin', { color: 'rojo', descripcion: '' });
      assert.equal(mala.estado, 422);
      assert.deepEqual(mala.json.detalles.map((d: { campo: string }) => d.campo), ['color']);
      assert.equal((await pedir('PATCH', 'etiquetas/999', 'admin', { color: '#000000', descripcion: '' })).estado, 404);
    });

    it('crea con el nombre normalizado y deja auditoría (quién y qué etiqueta); repetida, 409; mal escrita, 422 sin llamar a Chatwoot', async () => {
      const r = await pedir('POST', 'etiquetas', 'gestoraEtiquetas', { titulo: 'Asesoria-Gratis', color: '#059669', descripcion: 'Promo [EJEMPLO]' });
      assert.equal(r.estado, 201);
      assert.equal(r.json.titulo, 'asesoria-gratis');
      assert.equal(r.json.sistema, null);
      assert.ok(chatwoot.llamadas.includes('crear:asesoria-gratis'));
      const [registro] = (await auditoriaDe(pg, 'etiqueta_creada')).filter(f => f.despues.titulo === 'asesoria-gratis');
      assert.ok(registro);
      assert.equal(registro.actor_id, personas['gestoraEtiquetas']!.id);
      assert.deepEqual(Object.keys(registro.despues).sort(), ['chatwootId', 'color', 'titulo']);

      chatwoot.llamadas = [];
      assert.equal((await pedir('POST', 'etiquetas', 'admin', { titulo: 'asesoria-gratis', color: '#059669' })).estado, 409);
      const mala = await pedir('POST', 'etiquetas', 'admin', { titulo: 'cita confirmada', color: '#059669' });
      assert.equal(mala.estado, 422);
      assert.equal(mala.json.detalles[0].campo, 'titulo');
      assert.ok(!chatwoot.llamadas.some(l => l.startsWith('crear:')));
    });

    it('enseña dónde se usa: CRM (acción de etapa y regla), macro, automatización y carpeta de Chatwoot, y las conversaciones', async () => {
      const r = await pedir('GET', 'etiquetas/2/usos', 'gestoraEtiquetas');
      assert.equal(r.estado, 200);
      assert.deepEqual(
        (r.json.usos as { lugar: string; nombre: string; activa: boolean | null }[]).map(u => [u.lugar, u.nombre, u.activa]),
        [
          ['accion_etapa', 'Marcar promo [EJEMPLO]', true],
          ['regla_etiqueta', 'Promo a Interesada [EJEMPLO]', false],
          ['macro', 'Promo: marcar [EJEMPLO]', null],
          ['automatizacion', 'Promo: a marketing [EJEMPLO]', true],
          ['carpeta', 'Promos [EJEMPLO]', null],
        ],
      );
      assert.match(r.json.usos[0].efecto, /«Interesada» del pipeline «Contact center \[EJEMPLO\]»/);
      assert.equal(r.json.conversaciones, 12);
      assert.equal(r.json.confirmacion, 'promo-noviembre');
      assert.ok(r.json.limites.some((l: string) => /Carpetas/.test(l)));
    });

    it('eliminar sin confirmar (o con otro nombre) responde 409 con los usos y no borra nada', async () => {
      for (const ruta of ['etiquetas/2', 'etiquetas/2?confirmar=promo', 'etiquetas/2?confirmar=PROMO-NOVIEMBRE']) {
        const r = await pedir('DELETE', ruta, 'gestoraEtiquetas');
        assert.equal(r.estado, 409, ruta);
        assert.equal(r.json.codigo, 'conflicto');
        assert.match(r.json.mensaje, /Se usa en 5 sitios\. La llevan 12 conversaciones/);
        assert.deepEqual([...new Set((r.json.detalles as { campo: string }[]).map(d => d.campo))], ['accion_etapa', 'regla_etiqueta', 'macro', 'automatizacion', 'carpeta']);
      }
      assert.ok(!chatwoot.llamadas.some(l => l.startsWith('eliminar:')));
      assert.ok(chatwoot.etiquetasCatalogo.some(e => e.id === 2));
    });

    it('con la confirmación, la elimina en Chatwoot y deja auditoría con lo que se revisó (sin datos de clientes)', async () => {
      const r = await pedir('DELETE', 'etiquetas/2?confirmar=promo-noviembre', 'gestoraEtiquetas');
      assert.equal(r.estado, 200);
      assert.deepEqual(r.json, { eliminada: true, titulo: 'promo-noviembre', usos: 5 });
      assert.ok(chatwoot.llamadas.includes('eliminar:2'));
      const [registro] = (await auditoriaDe(pg, 'etiqueta_eliminada')).filter(f => f.antes.titulo === 'promo-noviembre');
      assert.ok(registro);
      assert.equal(registro.actor_id, personas['gestoraEtiquetas']!.id);
      assert.deepEqual(registro.despues, { usos: 5, lugares: ['accion_etapa', 'regla_etiqueta', 'macro', 'automatizacion', 'carpeta'], conversaciones: 12 });
      // Las reglas del CRM no se tocan: la persona decide qué hacer con ellas.
      const filas = await pg.query(`SELECT 1 FROM pipeline_etapa_acciones WHERE etiqueta = 'promo-noviembre'`);
      assert.equal(filas.rows.length, 1);
    });

    it('una del sistema no se elimina ni confirmándola: 422 con el motivo, sin llamar a Chatwoot para borrar', async () => {
      const r = await pedir('DELETE', 'etiquetas/1?confirmar=ia-apagada', 'admin');
      assert.equal(r.estado, 422);
      assert.equal(r.json.codigo, 'regla_negocio');
      assert.match(r.json.mensaje, /etiqueta del sistema/);
      assert.equal(r.json.detalles[0].campo, 'sistema');
      assert.ok(!chatwoot.llamadas.some(l => l.startsWith('eliminar:')));
    });

    it('si Chatwoot no deja revisar las macros, no se elimina (502) aunque venga confirmada', async () => {
      chatwoot.fallarMacros = true;
      try {
        const r = await pedir('DELETE', 'etiquetas/3?confirmar=sin-uso', 'admin');
        assert.equal(r.estado, 502);
        assert.match(r.json.mensaje, /Sin esa revisión no se elimina/);
        assert.ok(!chatwoot.llamadas.some(l => l.startsWith('eliminar:')));
      } finally {
        chatwoot.fallarMacros = false;
      }
    });

    it('sin usos y sin poder contar conversaciones también pide confirmar; confirmada, se elimina', async () => {
      chatwoot.conteo = new Error('sin conteo');
      try {
        const sin = await pedir('DELETE', 'etiquetas/3', 'plataformaAdmin');
        assert.equal(sin.estado, 409);
        assert.match(sin.json.mensaje, /No se encontró en ninguna regla.*No se pudo contar/);
        assert.equal((await pedir('DELETE', 'etiquetas/3?confirmar=sin-uso', 'plataformaAdmin')).estado, 200);
        assert.equal((await pedir('GET', 'etiquetas/3/usos', 'plataformaAdmin')).estado, 404);
        assert.equal((await pedir('GET', 'etiquetas/abc/usos', 'plataformaAdmin')).estado, 422);
      } finally {
        chatwoot.conteo = 0;
      }
    });
  });
});
