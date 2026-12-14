import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { DEFINICION_AGENDADAS, MATRIZ_ROLES, QUIEN_IA, ROLES_NEGOCIO, type CodigoRolNegocio } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { CasosAgendadas, ControladorAgendadas, REGLA_ETIQUETA_CITA, validarFiltrosAgendadas } from '../src/modulos/supervision/agendadas';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { cifradorTransparente, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Agendadas hoy» en Supervisión: qué cuenta como agendada, quién la agendó, la cita, el abono y la línea; los
 * filtros y los totales; y el 403 para los roles sin `panel:ejecutivo`. Contra PostgreSQL real (PGlite) con el migrador
 * real. Datos inventados.
 */

// a las 15:00 del negocio.
const AHORA = Date.parse('2026-11-27T15:00:00-05:00');
const HOY = (hora: string) => new Date(`2026-11-27T${hora}:00-05:00`).toISOString();

describe('Agendadas hoy · filtros', () => {
  it('sin fechas es hoy en la zona del negocio; rechaza el rango al revés, el muy largo y una línea o persona que no son de la lista', () => {
    assert.deepEqual(validarFiltrosAgendadas(undefined, undefined, '', '', AHORA), { desde: '2026-11-27', hasta: '2026-11-27', linea: '', quien: '' });
    assert.throws(() => validarFiltrosAgendadas('2026-11-28', '2026-11-27', '', '', AHORA), /al revés/);
    assert.throws(() => validarFiltrosAgendadas('2026-09-01', '2026-11-27', '', '', AHORA), /muy largo/);
    assert.throws(() => validarFiltrosAgendadas('', '', 'drop table', '', AHORA), /Línea inválida/);
    assert.throws(() => validarFiltrosAgendadas('', '', '', 'alguien', AHORA), /Persona inválida/);
    assert.throws(() => validarFiltrosAgendadas('2026-02-30', '2026-03-01', '', '', AHORA), /Fecha inválida/);
  });
});

describe('Agendadas hoy · lo que cuenta, contra la base', () => {
  let pg: PGlite;
  let cuenta: string;
  let asesora: string;
  let casos: CasosAgendadas;
  let disponible = true;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuenta = await crearCuenta(pg, 80_000);
    asesora = await crearUsuario(pg, cuenta, 'Asesora Uno [EJEMPLO]', ['ASESOR']);
    const supervisora = await crearUsuario(pg, cuenta, 'Supervisora [EJEMPLO]', ['SUPERVISOR']);
    const profesional = await crearProfesional(pg, cuenta, 'Profesional Ejemplo');

    const pipeline = randomUUID();
    const asesoria = randomUUID();
    const general = randomUUID();
    await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,'Contact center [EJEMPLO]','contact_center','lead')`, [pipeline, cuenta]);
    await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$3,'General',0), ($2,$3,'Asesoría',1)`, [general, asesoria, pipeline]);
    const mover = (lead: string, etapa: string, nombre: string, hora: string, origen: string, por: string | null, regla: string | null = null) =>
      pg.query(
        `INSERT INTO pipeline_movimientos (id, cuenta_id, pipeline_id, tipo_persona, lead_id, etapa_destino_id, etapa_destino_nombre, origen, movido_por, movido_en, regla_auto)
         VALUES ($1,$2,$3,'lead',$4,$5,$6,$7,$8,$9,$10)`,
        [randomUUID(), cuenta, pipeline, lead, etapa, nombre, origen, por, HOY(hora), regla],
      );

    // Ana: la asesora crea la cita de asesoría (con abono validado) y mueve su lead a «Asesoría»: una sola fila.
    const ana = await crearCliente(pg, cuenta, { nombres: 'Ana', primerApellido: 'Ejemplo' });
    const leadAna = await crearLead(pg, cuenta, ana);
    const cita = await crearCitaDirecta(pg, { cuentaId: cuenta, clienteId: ana, profesionalId: profesional, inicio: '2026-11-30T09:00:00-05:00', creadoEn: HOY('09:00'), creadaPor: asesora, canal: 'asesor' });
    await pg.query(
      `INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, concepto, monto_cop, estado, validado_por, validado_en) VALUES ($1,$2,$3,$4,'Abono asesoría',50000,'validado_humano',$5,now())`,
      [randomUUID(), cuenta, ana, cita, supervisora],
    );
    await mover(leadAna, asesoria, 'Asesoría', '09:05', 'panel', asesora);

    // Beatriz: la IA aparta y una persona confirma la reserva (conversación 77, bandeja 6).
    const leadBea = await crearLead(pg, cuenta);
    await pg.query(
      `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, lead_id, idempotencia, decidida_por, decidida_en, decidida_por_ia, profesional_id, creado_en)
       VALUES ($1,$2,'2026-12-01T10:00:00-05:00','2026-12-01T10:30:00-05:00','confirmada','77',$3,$4,$5,$6,false,$7,$8)`,
      [randomUUID(), cuenta, leadBea, `prueba-${randomUUID()}`, supervisora, HOY('11:00'), profesional, HOY('10:40')],
    );

    // Carla: la etiqueta «cita-agendada» hizo que el pipeline automático la pasara a «Asesoría».
    const leadCarla = await crearLead(pg, cuenta);
    await mover(leadCarla, asesoria, 'Asesoría', '12:00', 'automatico', null, REGLA_ETIQUETA_CITA);

    // No cuentan: una cita cancelada, una de servicio, una creada ayer, un paso a «General» y un paso automático por
    // otra regla.
    const otra = await crearCliente(pg, cuenta, { nombres: 'Dora', primerApellido: 'Ejemplo' });
    await crearCitaDirecta(pg, { cuentaId: cuenta, clienteId: otra, profesionalId: profesional, inicio: '2026-11-30T11:00:00-05:00', creadoEn: HOY('08:00'), creadaPor: asesora, estado: 'cancelada' });
    await crearCitaDirecta(pg, { cuentaId: cuenta, clienteId: otra, profesionalId: profesional, tipo: 'servicio', inicio: '2026-11-30T12:00:00-05:00', creadoEn: HOY('08:10'), creadaPor: asesora });
    await crearCitaDirecta(pg, { cuentaId: cuenta, clienteId: otra, profesionalId: profesional, inicio: '2026-11-30T13:00:00-05:00', creadoEn: '2026-11-26T16:00:00-05:00', creadaPor: asesora });
    const leadOtro = await crearLead(pg, cuenta);
    await mover(leadOtro, general, 'General', '13:00', 'panel', asesora);
    await mover(leadOtro, asesoria, 'Asesoría', '13:30', 'automatico', null, 'asesoria.reserva_confirmada');

    const hashBea = (await pg.query<{ telefono_hash: string }>(`SELECT telefono_hash FROM leads WHERE id = $1`, [leadBea])).rows[0]!.telefono_hash;
    const hashAna = (await pg.query<{ telefono_hash: string }>(`SELECT telefono_hash FROM clientes WHERE id = $1`, [ana])).rows[0]!.telefono_hash;
    const lectura = {
      estado: () => ({ configurado: true, disponible, ultimaSincronizacion: null, conversaciones: 2 }) as never,
      todas: () =>
        [
          { id: 77, bandejaId: 6, identidadHash: hashBea, ultimaActividad: AHORA },
          { id: 12, bandejaId: 4, identidadHash: hashAna, ultimaActividad: AHORA },
        ] as never,
      nombreBandeja: (id: number) => (id === 4 ? 'Línea A' : 'Línea B'),
    };
    casos = new CasosAgendadas(comoBaseDatos(pg) as never, cifradorTransparente, lectura);
  });

  after(async () => {
    await pg?.close();
  });

  it('una fila por persona y día, con quién agendó, la cita, el profesional, el abono, la línea y de dónde sale', async () => {
    const v = await casos.vista(contextoDe(cuenta, asesora), undefined, undefined, '', '', AHORA);
    assert.equal(v.definicion, DEFINICION_AGENDADAS);
    assert.equal(v.valorAsesoriaCop, 80_000);
    assert.deepEqual(
      v.filas.map(f => [f.cliente, f.quien, f.fuentes.join('+')]),
      [
        ['Lead Prueba', 'Sin dato', 'etiqueta'],
        ['Lead Prueba', 'La IA', 'agenda_ia'],
        ['Ana Ejemplo', 'Asesora Uno [EJEMPLO]', 'cita+pipeline'],
      ],
    );
    const [carla, bea, ana] = v.filas;
    assert.equal(ana!.agendadaEn, HOY('09:00'));
    assert.equal(ana!.citaInicio, new Date('2026-11-30T09:00:00-05:00').toISOString());
    assert.equal(ana!.profesional, 'Profesional Ejemplo');
    assert.equal(ana!.abono, 'validado');
    assert.equal(ana!.abonadoCop, 50_000);
    assert.equal(ana!.lineaNombre, 'Línea A');
    assert.equal(bea!.agendadaEn, HOY('11:00'), 'la reserva cuenta cuando se confirmó');
    assert.equal(bea!.confirmoNombre, 'Supervisora [EJEMPLO]');
    assert.equal(bea!.lineaId, 6);
    assert.equal(bea!.abono, null, 'sin cita ni ficha de cliente no hay dónde mirar el abono');
    assert.equal(carla!.quienId, null);
    assert.equal(carla!.citaInicio, null);
    assert.deepEqual(
      { agendadas: v.totales.agendadas, porIa: v.totales.porIa, porPersonas: v.totales.porPersonas, sinDato: v.totales.sinDato, conAbono: v.totales.conAbono, abonadoCop: v.totales.abonadoCop },
      { agendadas: 3, porIa: 1, porPersonas: 1, sinDato: 1, conAbono: 1, abonadoCop: 50_000 },
    );
  });

  it('filtra por persona y por línea sin vaciar las opciones; el rango suma la cita de ayer; sin Chatwoot, sin línea y lo dice', async () => {
    const porAsesora = await casos.vista(contextoDe(cuenta, asesora), '', '', '', asesora, AHORA);
    assert.deepEqual(porAsesora.filas.map(f => f.cliente), ['Ana Ejemplo']);
    assert.deepEqual(porAsesora.opcionesQuien.map(o => o.valor), [QUIEN_IA, asesora]);
    const porLinea = await casos.vista(contextoDe(cuenta, asesora), '', '', '6', '', AHORA);
    assert.deepEqual(porLinea.filas.map(f => f.quien), ['La IA']);
    assert.equal(porLinea.opcionesLinea.length, 3, 'Línea A, Línea B y sin línea');
    const rango = await casos.vista(contextoDe(cuenta, asesora), '2026-11-26', '2026-11-27', '', '', AHORA);
    assert.equal(rango.totales.agendadas, 4);
    disponible = false;
    const sinChatwoot = await casos.vista(contextoDe(cuenta, asesora), '', '', '', '', AHORA);
    disponible = true;
    assert.equal(sinChatwoot.lineasDisponibles, false);
    assert.ok(sinChatwoot.aviso);
    assert.ok(sinChatwoot.filas.every(f => f.lineaId === null));
  });
});

describe('Agendadas hoy · permisos: 403 por rol exactamente donde el panel no enseña Supervisión', () => {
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
      controllers: [ControladorAgendadas],
      providers: [
        { provide: CasosAgendadas, useValue: { vista: async () => { llamadas += 1; return { ok: true }; } } },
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
    assert.equal(Reflect.getMetadata(PERMISO, ControladorAgendadas.prototype.vista), 'panel:ejecutivo');
    assert.ok(((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[]).includes(ControladorAgendadas));
    assert.ok(((Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[]).includes(CasosAgendadas));
    const panel = (ruta: string) => readFileSync(join(__dirname, '..', '..', 'frontend-crm', 'src', 'app', ruta), 'utf8');
    assert.match(panel('paginas/panel/ejecutivo/ejecutivo.component.html'), /<app-agendadas/);
    // El rol que agenda (Asesor comercial) no la ve: es el caso de 403 que importa.
    assert.equal(MATRIZ_ROLES.ASESOR['panel:ejecutivo'], undefined);
  });

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: pasa si y solo si tiene panel:ejecutivo`, async () => {
      llamadas = 0;
      const r = await fetch(`${base}/api/ejecutivo/agendadas`, { headers: { Authorization: `Bearer ${personas.get(rol)!}:user`, 'X-Cuenta-Id': cuenta } });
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
