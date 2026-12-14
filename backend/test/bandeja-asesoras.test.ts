import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { validarEntradaBandeja, type EstadoBandeja, type NombreRol } from '../../contratos/src/index';
import { CasosBandeja } from '../src/modulos/bandeja-asesoras/casos-bandeja';
import {
  aplicarEntrada,
  ajustesPorDefecto,
  atajosParaChatwoot,
  claveDeEtapa,
  etapasConEtiqueta,
  modoCarpetas,
  resolverAjustes,
} from '../src/modulos/bandeja-asesoras/catalogo-vistas';
import { ControladorBandeja } from '../src/modulos/bandeja-asesoras/controlador-bandeja';
import { Auditor } from '../src/nucleo/auditor';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (lista única filas 23, 24, 25 y 27): la bandeja de las asesoras de Chatwoot configurada desde el
 * CRM. Contra PostgreSQL real (PGlite, con la 123 del migrador) y la guardia real, por HTTP: quien no tiene «Etiquetas
 * de Chatwoot» (`etiqueta:administrar`) recibe 403 en las dos rutas y no llega al caso de uso; quien lo tiene lee lo
 * propuesto, guarda, y Chatwoot recibe lo elegido. Datos [EJEMPLO].
 */

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};

async function persona(nombre: string, rolesNegocio: string[], plataforma: NombreRol = 'user') {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolesNegocio);
  if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
  personas[nombre] = { id, rol: plataforma };
}

const SIN_PERMISO = ['asesora', 'sinRol', 'supervisora', 'recepcion', 'auditoria', 'profesional', 'auxiliar'];
const CON_PERMISO = ['admin', 'gestoraEtiquetas', 'plataformaAdmin', 'plataformaOwner'];

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  await persona('asesora', ['ASESOR']);
  await persona('sinRol', []);
  await persona('supervisora', ['SUPERVISOR']);
  await persona('recepcion', ['RECEPCION']);
  await persona('auditoria', ['AUDITORIA']);
  await persona('profesional', ['PROFESIONAL']);
  await persona('auxiliar', ['AUXILIAR']);
  await persona('admin', ['ADMIN']);
  await persona('gestoraEtiquetas', ['ETIQUETAS']);
  await persona('plataformaAdmin', [], 'admin');
  await persona('plataformaOwner', [], 'owner');
});

after(async () => {
  await pg.close();
});

/** Lo propuesto, como lo manda el panel (todas, en su orden). */
function entradaPropuesta(): { vistas: { clave: string; nombre: string; ayuda: string; visible: boolean; minutos?: number | null }[]; orden: string; fichaAbierta: boolean } {
  const a = ajustesPorDefecto();
  return { vistas: a.vistas.map((v) => ({ clave: v.clave, nombre: v.nombre, ayuda: v.ayuda, visible: v.visible, minutos: v.minutos })), orden: a.orden, fichaAbierta: a.fichaAbierta };
}

describe('catálogo y validación (sin base)', () => {
  it('lo propuesto: 15 listas del CRM; «Sin responder» con 10 min; ficha abierta y el orden de Chatwoot', () => {
    const a = ajustesPorDefecto();
    assert.equal(a.vistas.length, 15);
    assert.equal(a.vistas[0]!.clave, 'sin-responder');
    assert.equal(a.vistas[0]!.minutos, 10);
    assert.equal(a.fichaAbierta, true);
    assert.equal(a.orden, 'last_activity_at_desc');
    assert.deepEqual(a.vistas.filter((v) => !v.visible).map((v) => v.clave), ['ia-agendando', 'aviso-sin-respuesta']);
    for (const v of a.vistas) assert.ok(v.ayuda.length > 10 && v.queFiltra.length > 10, v.clave);
  });

  it('las carpetas llevan el formato de Chatwoot: la última condición sin query_operator', () => {
    for (const a of atajosParaChatwoot(ajustesPorDefecto(), { CRM_ETIQUETAS_TEMPERATURA: 'encendido' })) {
      if (a.tipo === 'espera') {
        assert.equal(a.consulta, undefined);
        continue;
      }
      const p = a.consulta!.payload;
      assert.ok(p.length >= 1, a.clave);
      assert.equal(p[p.length - 1]!.query_operator, undefined, a.clave);
      for (const c of p.slice(0, -1)) assert.equal(c.query_operator, 'and', a.clave);
    }
    const calientes = atajosParaChatwoot(ajustesPorDefecto(), { CRM_ETIQUETAS_TEMPERATURA: 'encendido' }).find((a) => a.clave === 'calientes-sin-agendar')!;
    assert.deepEqual(calientes.consulta!.payload[1], { attribute_key: 'labels', filter_operator: 'not_equal_to', values: ['agendar-asesoria', 'cita-agendada'], query_operator: 'and' });
    assert.deepEqual(calientes.requiere, ['caliente']);
  });

  it('valida: orden de la lista, minutos de 1 a 1440, nombres vacíos o repetidos entre las visibles, claves dobles', () => {
    const bien = entradaPropuesta();
    assert.ok(validarEntradaBandeja(bien).valor);
    const campos = (c: unknown) => validarEntradaBandeja(c).detalles.map((d) => d.campo);
    assert.deepEqual(campos({ ...bien, orden: 'unread' }), ['orden']);
    assert.deepEqual(campos({ ...bien, fichaAbierta: 'si' }), ['fichaAbierta']);
    const conMinutos = (m: unknown) => ({ ...bien, vistas: bien.vistas.map((v, i) => (i === 0 ? { ...v, minutos: m } : v)) });
    assert.deepEqual(campos(conMinutos(0)), ['vistas.0.minutos']);
    assert.deepEqual(campos(conMinutos(1441)), ['vistas.0.minutos']);
    assert.deepEqual(campos(conMinutos(2.5)), ['vistas.0.minutos']);
    assert.ok(validarEntradaBandeja(conMinutos(30)).valor);
    const repetido = { ...bien, vistas: bien.vistas.map((v, i) => (i === 1 ? { ...v, nombre: 'sin RESPONDER' } : v)) };
    assert.deepEqual(campos(repetido), ['vistas.1.nombre']);
    const ocultoRepetido = { ...bien, vistas: bien.vistas.map((v, i) => (i === 1 ? { ...v, nombre: 'Sin responder', visible: false } : v)) };
    assert.ok(validarEntradaBandeja(ocultoRepetido).valor, 'una oculta puede llamarse igual');
    assert.deepEqual(campos({ ...bien, vistas: [...bien.vistas, bien.vistas[0]] }), ['vistas.15.clave']);
    assert.deepEqual(campos({ ...bien, vistas: bien.vistas.map((v, i) => (i === 2 ? { ...v, nombre: '   ' } : v)) }), ['vistas.2.nombre']);
    assert.deepEqual(campos({ ...bien, vistas: [...bien.vistas, { clave: 'etiqueta:Con Tilde', nombre: 'x', ayuda: '', visible: true }] }), ['vistas.15.clave']);
  });

  it('contra el catálogo: una clave que el CRM no conoce, minutos donde no van y dos visibles con la misma etiqueta', () => {
    const bien = validarEntradaBandeja(entradaPropuesta()).valor!;
    const desconocida = { ...bien, vistas: [...bien.vistas, { clave: 'inventada', nombre: 'Inventada', ayuda: '', visible: true, minutos: null }] };
    assert.deepEqual(aplicarEntrada(desconocida).detalles.map((d) => d.campo), ['vistas.15.clave']);
    const minutos = { ...bien, vistas: bien.vistas.map((v, i) => (i === 2 ? { ...v, minutos: 5 } : v)) };
    assert.deepEqual(aplicarEntrada(minutos).detalles.map((d) => d.campo), ['vistas.2.minutos']);
    const doble = { ...bien, vistas: [...bien.vistas, { clave: 'etiqueta:caliente', nombre: 'Muy calientes', ayuda: '', visible: true, minutos: null }] };
    assert.match(aplicarEntrada(doble).detalles[0]!.mensaje, /etiqueta «caliente»/);
    const propia = { ...bien, vistas: [{ clave: 'etiqueta:promo-noviembre', nombre: 'Promo de noviembre', ayuda: 'Respondieron a la promo [EJEMPLO].', visible: true, minutos: null }] };
    const r = aplicarEntrada(propia);
    assert.equal(r.guardar!.vistas.length, 16, 'las del CRM que no vinieron se añaden con lo propuesto');
    assert.equal(r.guardar!.vistas[0]!.clave, 'etiqueta:promo-noviembre');
  });

  it('lo guardado sobre el catálogo de hoy: respeta el orden, se cae lo que el CRM retiró y lo nuevo del CRM va al final', () => {
    const r = resolverAjustes({
      version: 1,
      vistas: [
        { clave: 'frio', nombre: 'Frías', ayuda: 'x', visible: false },
        { clave: 'retirada', nombre: 'Ya no existe', ayuda: '', visible: true },
        { clave: 'sin-responder', nombre: 'Esperando', ayuda: 'y', visible: true, minutos: 25 },
        { clave: 'etiqueta:promo-noviembre', nombre: 'Promo', ayuda: '', visible: true },
      ],
      orden: 'created_at_asc',
      fichaAbierta: false,
    });
    assert.deepEqual(r.vistas.slice(0, 3).map((v) => [v.clave, v.nombre, v.visible]), [
      ['frio', 'Frías', false],
      ['sin-responder', 'Esperando', true],
      ['etiqueta:promo-noviembre', 'Promo', true],
    ]);
    assert.equal(r.vistas[1]!.minutos, 25);
    assert.equal(r.vistas.length, 16);
    assert.equal(r.orden, 'created_at_asc');
    assert.equal(r.fichaAbierta, false);
    const chatwoot = atajosParaChatwoot(r, { CRM_ETIQUETAS_TEMPERATURA: 'encendido' });
    assert.equal(chatwoot[0]!.clave, 'sin-responder');
    assert.equal(chatwoot[0]!.minutos, 25);
    assert.match(chatwoot[0]!.titulo, /Más de 25 min/);
    assert.equal(chatwoot.find((a) => a.clave === 'frio'), undefined, 'la oculta no va');
    assert.equal(chatwoot[1]!.etiqueta, 'promo-noviembre');
  });

  it('«Pagos por validar»: la etiqueta que pone la IA con un comprobante, abiertas o con la IA', () => {
    const pagos = atajosParaChatwoot(ajustesPorDefecto(), {}).find((a) => a.clave === 'pagos-por-validar')!;
    assert.equal(pagos.etiqueta, 'pago-por-verificar');
    assert.deepEqual(pagos.consulta!.payload, [
      { attribute_key: 'labels', filter_operator: 'equal_to', values: ['pago-por-verificar'], query_operator: 'and' },
      { attribute_key: 'status', filter_operator: 'equal_to', values: ['open', 'pending'] },
    ]);
  });

  it('«Abiertas» y «Resueltas»: solo el estado; las etapas, una lista por etapa con etiqueta y sin las de las otras etapas', () => {
    const atajos = atajosParaChatwoot(ajustesPorDefecto(), {});
    assert.deepEqual(atajos.find((a) => a.clave === 'abiertas')!.consulta!.payload, [{ attribute_key: 'status', filter_operator: 'equal_to', values: ['open'] }]);
    assert.deepEqual(atajos.find((a) => a.clave === 'resueltas')!.consulta!.payload, [{ attribute_key: 'status', filter_operator: 'equal_to', values: ['resolved'] }]);

    const etapas = etapasConEtiqueta([
      { pipeline_id: 'p1', pipeline: 'Contact center', etapa_id: '0a1b2c3d-0000-4000-8000-000000000001', etapa: 'Potencial', etiqueta: 'etapa-potencial' },
      { pipeline_id: 'p1', pipeline: 'Contact center', etapa_id: '0a1b2c3d-0000-4000-8000-000000000001', etapa: 'Potencial', etiqueta: 'segunda-accion' },
      { pipeline_id: 'p1', pipeline: 'Contact center', etapa_id: '0a1b2c3d-0000-4000-8000-000000000002', etapa: 'Asesoría', etiqueta: 'etapa-asesoria' },
      { pipeline_id: 'p2', pipeline: 'Recepción', etapa_id: '0a1b2c3d-0000-4000-8000-000000000003', etapa: 'Llegó', etiqueta: 'llego' },
    ]);
    // Cada etapa excluye las etiquetas de las que van después en su pipeline: se ve en la más avanzada a la que llegó.
    assert.deepEqual(etapas.map((e) => [e.etapa, e.etiqueta, e.otras]), [
      ['Potencial', 'etapa-potencial', ['etapa-asesoria']],
      ['Asesoría', 'etapa-asesoria', []],
      ['Llegó', 'llego', []],
    ]);
    const clave = claveDeEtapa(etapas[0]!.etapaId);
    assert.match(clave, /^[a-z][a-z0-9-]{1,39}$/);
    const propuestas = ajustesPorDefecto(etapas);
    assert.equal(propuestas.vistas.length, 18);
    const potencial = propuestas.vistas.find((v) => v.clave === clave)!;
    assert.deepEqual([potencial.nombre, potencial.tipo, potencial.visible], ['Etapa: Potencial', 'carpeta', false]);

    // El negocio la hace visible: va a Chatwoot solo con las acciones de etapa encendidas.
    const entrada = validarEntradaBandeja({ vistas: propuestas.vistas.map((v) => ({ clave: v.clave, nombre: v.nombre, ayuda: v.ayuda, visible: v.clave === clave || v.visible, minutos: v.minutos })), orden: 'last_activity_at_desc', fichaAbierta: true }).valor!;
    assert.deepEqual(aplicarEntrada(entrada).detalles.map((d) => d.mensaje), ['Lista desconocida.', 'Lista desconocida.', 'Lista desconocida.'], 'sin las etapas, sus claves no existen');
    const { guardar } = aplicarEntrada(entrada, etapas);
    const ajustes = resolverAjustes(guardar, etapas);
    assert.equal(atajosParaChatwoot(ajustes, {}, etapas).find((a) => a.clave === clave), undefined, 'sin CRM_PIPELINE_ACCIONES nadie pone la etiqueta');
    const enChatwoot = atajosParaChatwoot(ajustes, { CRM_PIPELINE_ACCIONES: 'encendido' }, etapas).find((a) => a.clave === clave)!;
    assert.equal(enChatwoot.tipo, 'carpeta');
    assert.deepEqual(enChatwoot.consulta!.payload, [
      { attribute_key: 'labels', filter_operator: 'equal_to', values: ['etapa-potencial'], query_operator: 'and' },
      { attribute_key: 'labels', filter_operator: 'not_equal_to', values: ['etapa-asesoria'] },
    ]);
    // Si la acción se borra, su lista se cae sola de lo guardado.
    assert.equal(resolverAjustes(guardar, []).vistas.some((v) => v.clave === clave), false);
  });

  it('CRM_BANDEJA_CARPETAS: apagado por defecto; solo «encendido» y «simular» cambian algo', () => {
    assert.equal(modoCarpetas({}), 'apagado');
    assert.equal(modoCarpetas({ CRM_BANDEJA_CARPETAS: 'Encendido' }), 'encendido');
    assert.equal(modoCarpetas({ CRM_BANDEJA_CARPETAS: 'simular' }), 'simular');
    assert.equal(modoCarpetas({ CRM_BANDEJA_CARPETAS: 'si' }), 'apagado');
  });
});

describe('por HTTP con la guardia real', () => {
  let app: INestApplication;
  let base = '';
  let casos: CasosBandeja;
  let llamadasCaso = 0;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const entorno = { ...process.env };

  before(async () => {
    const db = comoBaseDatos(pg);
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      db as never,
    );
    casos = new CasosBandeja(db as never, new Auditor(db as never));
    const contador = new Proxy(casos, {
      get(objetivo, prop, receptor) {
        const v = Reflect.get(objetivo, prop, receptor);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => {
          llamadasCaso += 1;
          return (v as (...a: unknown[]) => unknown).apply(objetivo, args);
        };
      },
    });
    @Module({ controllers: [ControladorBandeja], providers: [{ provide: CasosBandeja, useValue: contador }, { provide: APP_GUARD, useValue: guardia }] })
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
    llamadasCaso = 0;
  });

  afterEach(() => {
    process.env = { ...entorno };
  });

  async function pedir(metodo: string, nombre: string, cuerpo?: unknown): Promise<{ estado: number; json: any }> {
    const p = personas[nombre];
    assert.ok(p, nombre);
    const r = await fetch(`${base}/api/bandeja-asesoras`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuenta },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, json: texto ? JSON.parse(texto) : null };
  }

  it('sin «Etiquetas de Chatwoot»: 403 al leer y al guardar, y la petición no llega al caso de uso', async () => {
    for (const nombre of SIN_PERMISO) {
      const leer = await pedir('GET', nombre);
      assert.equal(leer.estado, 403, nombre);
      assert.equal(leer.json.codigo, 'prohibido', nombre);
      assert.equal((await pedir('PUT', nombre, entradaPropuesta())).estado, 403, nombre);
    }
    assert.equal(llamadasCaso, 0);
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM bandeja_asesoras`)).rows[0]!.n, 0);
  });

  it('con el permiso (ADMIN, ETIQUETAS y la plataforma) lee lo propuesto, con lo que depende del equipo técnico', async () => {
    process.env.CRM_ETIQUETAS_TEMPERATURA = 'encendido';
    process.env.CRM_VIGILANCIA_TRASPASOS = 'encendido';
    process.env.CRM_VIGILANCIA_TRASPASOS_MINUTOS = '5';
    delete process.env.CRM_BANDEJA_CARPETAS;
    for (const nombre of CON_PERMISO) {
      const r = await pedir('GET', nombre);
      assert.equal(r.estado, 200, nombre);
      const e = r.json as EstadoBandeja;
      assert.equal(e.vistas.length, 15, nombre);
      assert.equal(e.actualizado, null);
      assert.deepEqual([e.temperatura, e.carpetas, e.avisoMinutos], [true, 'apagado', 5]);
    }
  });

  it('guarda lo que elige el negocio, queda en la auditoría y Chatwoot lo recibe (sin esperar la caché)', async () => {
    process.env.CRM_ETIQUETAS_TEMPERATURA = 'encendido';
    process.env.CRM_BANDEJA_CARPETAS = 'encendido';
    const antes = await casos.paraChatwoot();
    assert.equal(antes.atajos[0]!.clave, 'sin-responder');
    const entrada = entradaPropuesta();
    entrada.vistas = entrada.vistas.map((v) => (v.clave === 'sin-responder' ? { ...v, nombre: 'Esperando respuesta', minutos: 15 } : v.clave === 'frio' ? { ...v, visible: false } : v));
    entrada.vistas.unshift({ clave: 'etiqueta:promo-noviembre', nombre: 'Promo de noviembre', ayuda: 'Respondieron a la promo [EJEMPLO].', visible: true, minutos: null });
    entrada.orden = 'created_at_asc';
    entrada.fichaAbierta = false;
    const r = await pedir('PUT', 'admin', entrada);
    assert.equal(r.estado, 200, JSON.stringify(r.json));
    const e = r.json as EstadoBandeja;
    assert.equal(e.vistas[0]!.clave, 'etiqueta:promo-noviembre');
    assert.equal(e.vistas[1]!.nombre, 'Esperando respuesta');
    assert.equal(e.orden, 'created_at_asc');
    assert.equal(e.fichaAbierta, false);
    assert.match(e.actualizado!.por!, /admin \[EJEMPLO\]/);
    const auditoria = await pg.query<{ accion: string; actor_id: string }>(`SELECT accion, actor_id FROM auditoria WHERE recurso = 'bandeja_asesoras'`);
    assert.deepEqual(auditoria.rows.map((f) => [f.accion, f.actor_id]), [['bandeja_asesoras_guardada', personas['admin']!.id]]);
    const chatwoot = await casos.paraChatwoot();
    assert.deepEqual(chatwoot.atajos.slice(0, 2).map((a) => [a.clave, a.nombre]), [['etiqueta:promo-noviembre', 'Promo de noviembre'], ['sin-responder', 'Esperando respuesta']]);
    assert.equal(chatwoot.atajos[1]!.minutos, 15);
    assert.equal(chatwoot.atajos.some((a) => a.clave === 'frio'), false);
    assert.deepEqual(chatwoot.bandeja, { orden: 'created_at_asc', fichaAbierta: false, carpetas: 'encendido' });
    // La ETIQUETAS también guarda; un error de validación es 422 con el campo y no cambia nada.
    const mal = await pedir('PUT', 'gestoraEtiquetas', { ...entrada, orden: 'unread' });
    assert.equal(mal.estado, 422);
    assert.deepEqual(mal.json.detalles.map((d: { campo: string }) => d.campo), ['orden']);
    assert.equal(((await pedir('GET', 'gestoraEtiquetas')).json as EstadoBandeja).orden, 'created_at_asc');
  });
});
