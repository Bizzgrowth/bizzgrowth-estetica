import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { MATRIZ_ROLES, ROLES_NEGOCIO, SIN_ASIGNAR_MAX, type CodigoRolNegocio } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { CasosSinAsignar, ControladorSinAsignar, motivoSinAsignar, vistaSinAsignar, type LineaReparto } from '../src/modulos/supervision/sin-asignar';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (lista única fila 30, medido en producción en solo lectura: la línea 8 sin miembros y con
 * reparto, el equipo «recepción» vacío, cientos de chats con la IA): Supervisión dice por qué un chat no tiene a una
 * persona. Lo que se fija: el motivo de cada conversación, la vista sin nombres ni mensajes, las cuentas técnicas no
 * cuentan como personas, lo de Chatwoot se relee como mucho cada minuto, si Chatwoot falla se avisa y, por HTTP con la
 * guardia real, 403 exactamente para los roles sin `panel:ejecutivo` (los que no ven Supervisión). Datos inventados.
 */

const AHORA = new Date('2026-11-23T15:00:00Z');
const MIN = 60_000;

function conv(id: number, o: Record<string, unknown> = {}) {
  return {
    id,
    bandejaId: 4,
    estado: 'open',
    asignadaA: null,
    ultimoEntrante: AHORA.getTime() - id * MIN,
    // Lo que el sincronizador tiene y NO debe salir en la vista.
    ficha: { tipo: 'lead', id: 'lead-ejemplo' },
    identidadHash: 'hash-ejemplo',
    notas: [{ texto: 'Dolor fuerte tras el servicio [EJEMPLO]' }],
    ...o,
  } as never;
}

const linea = (o: Partial<LineaReparto> = {}): LineaReparto => ({ repartoAutomatico: true, personas: 2, conectadas: 1, ...o });

describe('por qué un chat no tiene a una persona (reglas)', () => {
  it('cada motivo: con la IA, línea sin personas, no reparte, nadie conectado, por repartir', () => {
    assert.equal(motivoSinAsignar({ estado: 'pending' }, linea()), 'con_ia');
    assert.equal(motivoSinAsignar({ estado: 'open' }, linea({ personas: 0, conectadas: 0 })), 'linea_sin_personas');
    assert.equal(motivoSinAsignar({ estado: 'open' }, linea({ repartoAutomatico: false })), 'linea_no_reparte');
    assert.equal(motivoSinAsignar({ estado: 'open' }, linea({ conectadas: 0 })), 'nadie_conectado');
    assert.equal(motivoSinAsignar({ estado: 'open' }, linea()), 'por_repartir');
    assert.equal(motivoSinAsignar({ estado: 'open' }, undefined), 'por_repartir', 'sin datos de la línea');
  });

  it('la vista: solo abiertas o con la IA, sin persona; la que más espera primero; sin datos del cliente', () => {
    const lineas = new Map<number, LineaReparto>([[4, linea()], [8, linea({ personas: 0, conectadas: 0 })]]);
    const v = vistaSinAsignar(
      [
        conv(1),
        conv(2, { estado: 'pending' }),
        conv(3, { bandejaId: 8 }),
        conv(4, { asignadaA: 15 }),
        conv(5, { estado: 'resolved' }),
        conv(7, { ultimoEntrante: null }),
      ],
      lineas,
      id => (id === 8 ? 'Línea QR_VENTAS [EJEMPLO]' : `Línea ${id}`),
      AHORA,
      null,
    );
    assert.equal(v.total, 4);
    assert.deepEqual(v.conversaciones.map(c => [c.conversacionId, c.motivo]), [[3, 'linea_sin_personas'], [2, 'con_ia'], [1, 'por_repartir'], [7, 'por_repartir']]);
    assert.equal(v.conversaciones[0]!.linea, 'Línea QR_VENTAS [EJEMPLO]');
    assert.deepEqual(v.porMotivo.map(m => [m.motivo, m.cantidad]), [['con_ia', 1], ['linea_sin_personas', 1], ['por_repartir', 2]]);
    const texto = JSON.stringify(v);
    for (const prohibido of ['Dolor', 'lead-ejemplo', 'hash-ejemplo']) assert.ok(!texto.includes(prohibido), prohibido);
    const muchas = vistaSinAsignar(Array.from({ length: 80 }, (_, i) => conv(i + 1)), lineas, () => 'x', AHORA, null);
    assert.equal(muchas.total, 80);
    assert.equal(muchas.conversaciones.length, SIN_ASIGNAR_MAX);
  });
});

describe('los casos, con dobles de Chatwoot', () => {
  const lectura = (disponible = true) => ({
    estado: () => ({ disponible }) as never,
    todas: () => [conv(1), conv(2, { bandejaId: 8 }), conv(3, { bandejaId: 6 })],
    nombreBandeja: (id: number) => `Línea ${id}`,
  });
  function chatwoot(o: { falla?: boolean } = {}) {
    const llamadas: string[] = [];
    return {
      llamadas,
      configurada: () => true,
      async bandejasConReparto() {
        llamadas.push('bandejas');
        if (o.falla) throw new Error('Chatwoot no respondió');
        return [
          { id: 4, nombre: 'Línea 4', repartoAutomatico: true },
          { id: 6, nombre: 'Línea 6', repartoAutomatico: false },
          { id: 8, nombre: 'Línea 8', repartoAutomatico: true },
        ];
      },
      async miembrosBandeja(id: number) {
        llamadas.push(`miembros ${id}`);
        // La 8 solo tiene la cuenta técnica (11): para el negocio, nadie.
        return id === 4 ? [11, 20, 21] : id === 6 ? [20] : [11];
      },
      async agentes() {
        llamadas.push('agentes');
        return [
          { id: 11, nombre: 'Sistema', rol: 'agent', disponibilidad: 'online', autoOffline: null, tecnico: true },
          { id: 20, nombre: 'Asesora A', rol: 'agent', disponibilidad: 'offline', autoOffline: null, tecnico: false },
          { id: 21, nombre: 'Asesora B', rol: 'agent', disponibilidad: 'offline', autoOffline: null, tecnico: false },
        ];
      },
    };
  }
  const ctx = contextoDe('00000000-0000-4000-8000-0000000000aa', '00000000-0000-4000-8000-0000000000bb');

  it('motivos con lo que dice Chatwoot; las cuentas técnicas no cuentan; lo de Chatwoot se relee como mucho cada minuto', async () => {
    const cw = chatwoot();
    const casos = new CasosSinAsignar(lectura() as never, cw as never);
    const v = await casos.vista(ctx, AHORA);
    const motivo = Object.fromEntries(v.conversaciones.map(c => [c.conversacionId, c.motivo]));
    assert.deepEqual(motivo, { 1: 'nadie_conectado', 2: 'linea_sin_personas', 3: 'linea_no_reparte' });
    assert.equal(v.aviso, null);
    const antes = cw.llamadas.length;
    await casos.vista(ctx, new Date(AHORA.getTime() + 30_000));
    assert.equal(cw.llamadas.length, antes, 'dentro del minuto, sin llamar otra vez');
    await casos.vista(ctx, new Date(AHORA.getTime() + 61_000));
    assert.ok(cw.llamadas.length > antes);
  });

  it('si Chatwoot falla, avisa y sigue con lo que sabe; si el CRM no lee Chatwoot, lo dice', async () => {
    const v = await new CasosSinAsignar(lectura() as never, chatwoot({ falla: true }) as never).vista(ctx, AHORA);
    assert.match(v.aviso ?? '', /No pudimos leer quién está en cada línea/);
    assert.ok(v.conversaciones.every(c => c.motivo === 'por_repartir'));
    const sin = await new CasosSinAsignar(lectura(false) as never, chatwoot() as never).vista(ctx, AHORA);
    assert.equal(sin.disponible, false);
    assert.equal(sin.total, 0);
  });
});

describe('permisos: 403 por rol exactamente donde el panel no enseña Supervisión', () => {
  let pg: PGlite;
  let cuenta: string;
  let app: INestApplication;
  let base = '';
  const personas = new Map<CodigoRolNegocio, string>();
  let llamadas = 0;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuenta = await crearCuenta(pg);
    for (const rol of ROLES_NEGOCIO) personas.set(rol, await crearUsuario(pg, cuenta, `${rol} [EJEMPLO]`, [rol]));
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: [ControladorSinAsignar],
      providers: [
        { provide: CasosSinAsignar, useValue: { vista: async () => { llamadas += 1; return { ok: true }; } } },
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
    await pg?.close();
  });

  it('la ruta pide panel:ejecutivo, como la página de Supervisión; AppModule la monta; el panel la enseña ahí', () => {
    assert.equal(Reflect.getMetadata(PERMISO, ControladorSinAsignar.prototype.vista), 'panel:ejecutivo');
    assert.ok(((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[]).includes(ControladorSinAsignar));
    assert.ok(((Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[]).includes(CasosSinAsignar));
    const panel = (ruta: string) => readFileSync(join(__dirname, '..', '..', 'frontend-crm', 'src', 'app', ruta), 'utf8');
    assert.match(panel('app.routes.ts'), /path: 'ejecutivo'[\s\S]{0,300}panel:ejecutivo/);
    assert.match(panel('paginas/panel/ejecutivo/ejecutivo.component.html'), /<app-sin-asignar/);
  });

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: pasa si y solo si tiene panel:ejecutivo`, async () => {
      llamadas = 0;
      const r = await fetch(`${base}/api/ejecutivo/sin-asignar`, { headers: { Authorization: `Bearer ${personas.get(rol)!}:user`, 'X-Cuenta-Id': cuenta } });
      await r.text();
      if (MATRIZ_ROLES[rol]['panel:ejecutivo'] !== undefined) {
        assert.equal(r.status, 200, rol);
        assert.equal(llamadas, 1);
      } else {
        assert.equal(r.status, 403, rol);
        assert.equal(llamadas, 0, `${rol}: no llega al caso`);
      }
    });
  }
});
