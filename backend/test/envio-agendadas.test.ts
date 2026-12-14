import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { resumenEnvioAgendadas, type AgendadasVista } from '../../contratos/src/index';
import { AvisosMarketing } from '../src/modulos/conectores-servicios/avisos-marketing';
import {
  CasosEnvioAgendadas,
  ControladorEnvioAgendadas,
  horaBogota,
  redactarReporteAgendadas,
  tocaEnviar,
} from '../src/modulos/supervision/envio-agendadas';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Agendadas hoy» por correo (182): la configuración, cuándo toca, el correo sin nombres de clientes y la cola de los
 * avisos que toma el monitoreo del servidor. Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let gestionId: string;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  gestionId = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
});
after(async () => {
  await pg?.close();
});

/** Un reporte con una fila; el cliente lleva un nombre que el correo no debe llevar. */
const VISTA = {
  desde: '2026-12-01',
  hasta: '2026-12-01',
  linea: '',
  quien: '',
  definicion: '',
  lineasDisponibles: true,
  aviso: null,
  recortada: false,
  valorAsesoriaCop: 300000,
  totales: { agendadas: 1, porIa: 1, porPersonas: 0, sinDato: 0, conAbono: 0, abonadoCop: 0, porQuien: [{ valor: 'ia', nombre: 'La IA', total: 1 }], porLinea: [{ valor: '3', nombre: 'Línea B', total: 1 }] },
  opcionesLinea: [],
  opcionesQuien: [],
  filas: [
    {
      clave: 'p:1|2026-12-01', cliente: 'Cliente Inventada [EJEMPLO]', quienId: 'ia', quien: 'La IA', confirmoNombre: null, agendadaEn: '2026-12-01T14:10:00.000Z',
      citaInicio: '2026-12-03T15:00:00.000Z', profesional: 'Profesional Ejemplo', abono: 'sin_pago', abonadoCop: 0, lineaId: 3, lineaNombre: 'Línea B', fuentes: ['agenda_ia'],
    },
  ],
  calculadoEn: '2026-12-01T20:05:00.000Z',
} as unknown as AgendadasVista;

const casos = () =>
  new CasosEnvioAgendadas(comoBaseDatos(pg) as never, new Auditor(baseConTransaccion(pg) as never), { vista: async () => VISTA } as never, null);

describe('182 · «Agendadas hoy» por correo', () => {
  it('nace apagado; encenderlo pide al menos un correo; las horas se validan; queda en la auditoría sin los correos', async () => {
    const ctx = contextoDe(cuentaId, gestionId);
    const inicial = await casos().vista(ctx);
    assert.deepEqual([inicial.activo, inicial.frecuencia, inicial.horaDesde, inicial.destinatarios], [false, 'dia', 19, []]);
    await assert.rejects(casos().guardar(ctx, { activo: true, frecuencia: 'dia', horaDesde: 19, horaHasta: 19, destinatarios: [] }), ErrorValidacion);
    await assert.rejects(casos().guardar(ctx, { activo: true, frecuencia: 'hora', horaDesde: 18, horaHasta: 8, destinatarios: ['a@ejemplo.test'] }), ErrorValidacion);
    await assert.rejects(casos().guardar(ctx, { activo: true, frecuencia: 'semana', horaDesde: 8, horaHasta: 8, destinatarios: ['a@ejemplo.test'] }), ErrorValidacion);
    const guardado = await casos().guardar(ctx, { activo: true, frecuencia: 'hora', horaDesde: 8, horaHasta: 18, destinatarios: ['Jefa@Ejemplo.test'] });
    assert.deepEqual([guardado.activo, guardado.frecuencia, guardado.horaDesde, guardado.horaHasta, guardado.destinatarios, guardado.actualizadoPor], [true, 'hora', 8, 18, ['jefa@ejemplo.test'], 'Gestión']);
    const registro = (await auditoriaDe(pg, 'agendadas_envio_cambiado')).at(-1)!;
    assert.equal(JSON.stringify(registro.despues).includes('jefa@'), false);
    assert.deepEqual([registro.despues.correos, registro.despues.dominios], [1, ['ejemplo.test']]);
  });

  it('cuándo toca y la frase de lo que va a pasar', () => {
    const cadaHora = { activo: true, frecuencia: 'hora' as const, horaDesde: 8, horaHasta: 18, destinatarios: ['a@ejemplo.test'] };
    assert.deepEqual([7, 8, 13, 18, 19].map(h => tocaEnviar(cadaHora, h)), [false, true, true, true, false]);
    assert.equal(tocaEnviar({ ...cadaHora, frecuencia: 'dia', horaDesde: 19 }, 19), true);
    assert.equal(tocaEnviar({ ...cadaHora, activo: false }, 9), false);
    assert.equal(horaBogota(new Date('2026-12-01T20:05:00Z')), 15);
    assert.equal(resumenEnvioAgendadas(cadaHora), 'Cada hora en punto, de 8:00 a. m. a 6:00 p. m., sale el reporte de lo agendado en el día a 1 correo.');
    assert.equal(resumenEnvioAgendadas({ ...cadaHora, activo: false }), 'Apagado: el reporte no se envía por correo.');
  });

  it('el correo no lleva el nombre del cliente y dice dónde está el detalle', () => {
    const correo = redactarReporteAgendadas(VISTA, { activo: true, frecuencia: 'dia', horaDesde: 19, horaHasta: 19, destinatarios: [] }, new Date('2026-12-02T00:05:00Z'));
    const todo = JSON.stringify(correo);
    assert.equal(todo.includes('Cliente Inventada'), false);
    assert.equal(correo.tipo, 'reporte');
    assert.match(correo.asunto, /^Agendadas hoy: 1 /);
    assert.ok(correo.filas.some(([, t]) => /Agendó: La IA · cita: .* · con Profesional Ejemplo · línea Línea B · sin abono/.test(t)));
    assert.match(correo.nota, /Supervisión › Agendadas hoy/);
    assert.match(correo.pie ?? '', /cada día a las 7:00 p\. m\./);
  });

  it('a la hora que toca deja un correo en la cola de los avisos, una sola vez por hora; el monitoreo lo recibe redactado', async () => {
    const ahora = new Date('2026-12-01T20:05:00Z'); // 3:05 p. m. en la zona del negocio: entre las 8 y las 18.
    assert.deepEqual(await casos().enviarLosQueTocan(ahora), { encolados: 1 });
    assert.deepEqual(await casos().enviarLosQueTocan(new Date('2026-12-01T20:40:00Z')), { encolados: 0 }, 'misma hora: no se repite');
    assert.deepEqual(await casos().enviarLosQueTocan(new Date('2026-12-02T03:05:00Z')), { encolados: 0 }, '10:05 p. m.: fuera de las horas');
    const marketing = new AvisosMarketing(comoBaseDatos(pg) as never, new Auditor(baseConTransaccion(pg) as never));
    const { avisos } = await marketing.pendientes();
    const reporte = avisos.find(a => a.tipo === 'reporte')!;
    assert.deepEqual(reporte.destinatarios, ['jefa@ejemplo.test']);
    assert.match(reporte.asunto, /^Agendadas hoy: 1/);
    assert.equal(JSON.stringify(reporte).includes('Cliente Inventada'), false);
    assert.equal((await marketing.resultado(reporte.id, { enviado: true })).estado, 'enviado');
    assert.equal((await auditoriaDe(pg, 'agendadas_reporte_encolado')).length, 1);
  });

  it('la cola sigue exigiendo el motivo a los avisos de marketing; las rutas piden el permiso de Supervisión', async () => {
    await assert.rejects(
      pg.query(`INSERT INTO avisos_marketing_envios (id, cuenta_id, alcance, motivo) VALUES (gen_random_uuid(), $1, 'cuenta', NULL)`, [cuentaId]),
      /avisos_marketing_envios_motivo_182/,
    );
    await assert.rejects(
      pg.query(`INSERT INTO avisos_marketing_envios (id, cuenta_id, alcance, motivo) VALUES (gen_random_uuid(), $1, 'reporte', NULL)`, [cuentaId]),
      /avisos_marketing_envios_motivo_182/,
    );
    const reflector = new Reflector();
    for (const m of ['vista', 'guardar'] as const) {
      assert.equal(reflector.get(PERMISO, ControladorEnvioAgendadas.prototype[m]), 'panel:ejecutivo');
    }
  });
});
