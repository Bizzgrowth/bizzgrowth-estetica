import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { INDICADORES_RENDIMIENTO_IA, MATRIZ_ROLES, ROLES_NEGOCIO, type CodigoRolNegocio } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { CasosRendimientoIa, ControladorRendimientoIa, validarRango } from '../src/modulos/supervision/casos-rendimiento-ia';
import { calcularRendimiento, fueraDeHorario, lunesDe, asesoriaDe, type HorarioNegocio, type SenalesAsesoria } from '../src/modulos/supervision/rendimiento-ia';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Rendimiento de la IA» en Supervisión. Se fija: «atendido solo por la IA» como se puede medir (la IA escribió y nadie
 * del equipo en 72 h, sin exigir un resultado), «asesoría agendada» con la definición única y sus tres grupos, los
 * motivos de traspaso agrupados, el comparativo con la IA como una fila más y las asesoras unidas por su vínculo con el
 * usuario del CRM (no por el nombre), las líneas sin IA aparte, el horario y los festivos, la validación del rango, que
 * la respuesta no lleve texto de conversaciones ni cifras de uso del servicio y, por HTTP con la guardia real, 403
 * exactamente para los roles sin `panel:ejecutivo`. Datos inventados.
 */

const MIN = 60_000;
const H = 3_600_000;
const D = 24 * H;
// Lunes, 10:00 en la zona del negocio (15:00 UTC).
const T0 = Date.parse('2026-11-16T15:00:00Z');
const AHORA = Date.parse('2026-11-30T15:00:00Z');
const NOTA_AGENDA = 'Agente de IA: paso esta conversación a una persona. Por qué: ya dio el día y la hora de su asesoría.';
const NOTA_PRECIO = 'Agente de IA: paso esta conversación a una persona. Por qué: pidió el precio de un servicio.';
const ANA = (primera: number, mensajes = 1, id: number | undefined = 7) => ({ 'Ana [EJEMPLO]': { mensajes, primera, id } });

function conv(id: number, o: Record<string, unknown> = {}) {
  return {
    id, bandejaId: 6, estado: 'open', creadaEn: T0, etiquetas: [], mensajesCliente: 1,
    primerEntrante: T0, primeraAgente: T0 + MIN, primeraAsesora: null, mensajesAgente: 1, asesoras: {}, notas: [],
    // Lo que el sincronizador tiene y NO debe salir.
    ficha: { tipo: 'lead', id: 'lead-ejemplo' }, identidadHash: 'hash-ejemplo',
    ...o,
  } as never;
}
const nota = (texto: string, en: number) => ({ autor: 'Agente de IA', tipo: 'agente', texto, en });

const horario: HorarioNegocio = new Map([1, 2, 3, 4, 5].map(d => [d, { inicio: 8 * 60, fin: 18 * 60 }]));
const VINCULOS = new Map([
  [7, { usuarioId: 'u-ana', nombre: 'Ana María [EJEMPLO]' }],
  [8, { usuarioId: 'u-ana', nombre: 'Ana María [EJEMPLO]' }],
]);
function entrada(conversaciones: unknown[], o: Record<string, unknown> = {}) {
  return {
    conversaciones: conversaciones as never[], linea: 'ambas' as const, desde: '2026-11-16', hasta: '2026-11-22', ahora: AHORA,
    esperaMin: 15, horario, festivos: new Set<string>(), lineasSinIa: new Map<number, string>([[9, 'WhatsApp QR · Sede [EJEMPLO]']]),
    senales: new Map<number, SenalesAsesoria>(), vinculos: VINCULOS, ...o,
  };
}

describe('«atendido solo por la IA»: lo que se puede medir', () => {
  it('cuenta la que la IA contestó sin que el equipo escribiera en 72 h; no exige un resultado ni cuenta la que el equipo tomó', () => {
    const r = calcularRendimiento(
      entrada([
        conv(1), // solo IA, sin ningún resultado: cuenta
        conv(2, { primeraAsesora: T0 + 2 * H, asesoras: ANA(T0 + 2 * H, 2) }), // el equipo escribió
        conv(3, { primeraAsesora: T0 + 80 * H, asesoras: ANA(T0 + 80 * H) }), // equipo tarde: fuera de las 72 h
        conv(4, { etiquetas: ['datos-minimos'], notas: [nota(NOTA_AGENDA, T0 + 10 * MIN)], primeraAsesora: T0 + 30 * MIN, asesoras: ANA(T0 + 30 * MIN) }), // la tomó el equipo: no cuenta
        conv(6, { primeraAgente: null, mensajesAgente: 0 }), // la IA no respondió
        conv(8, { bandejaId: 4 }),
        conv(9, { bandejaId: 9, primeraAgente: null, mensajesAgente: 0 }), // línea por QR: aparte
      ]),
    );
    assert.equal(r.resumen.conversaciones, 6);
    assert.equal(r.resumen.soloIa, 3, 'las 1, 3 y 8');
    assert.equal(r.resumen.porcentajeSoloIa, 50);
    assert.equal(r.resumen.conversacionesSinIa, 1, 'la de la línea por QR se cuenta aparte');
    const dia = r.porDia.find(d => d.clave === '2026-11-16')!;
    assert.deepEqual([dia.conversaciones, dia.soloIa], [6, 3]);
    assert.equal(r.porDia.length, 7);
    assert.deepEqual(r.porSemana.map(s => s.clave), ['2026-11-16']);
    assert.deepEqual(r.porLinea.map(l => [l.linea, l.conversaciones, l.soloIa, l.conIa]), [['principal', 1, 1, true], ['secundaria', 5, 2, true]]);
    const ayuda = INDICADORES_RENDIMIENTO_IA.find(i => i.codigo === 'solo_ia')!.ayuda;
    assert.doesNotMatch(ayuda, /hasta un resultado/);
    assert.match(ayuda, /72 horas/);
  });

  it('la línea filtra; la ventana de 72 h abierta se marca; el lunes de la semana', () => {
    assert.equal(calcularRendimiento(entrada([conv(1), conv(2, { bandejaId: 4 })], { linea: 'secundaria' })).resumen.conversaciones, 1);
    const reciente = calcularRendimiento(entrada([conv(1, { primerEntrante: AHORA - H })], { desde: '2026-11-30', hasta: '2026-11-30' }));
    assert.equal(reciente.resumen.ventanaAbierta, 1);
    assert.equal(reciente.resumen.ventanaAsesoriaAbierta, 1);
    assert.equal(lunesDe('2026-11-22'), '2026-11-16');
    assert.equal(lunesDe('2026-11-16'), '2026-11-16');
  });

  it('los motivos de traspaso, agrupados y una vez por conversación', () => {
    const r = calcularRendimiento(
      entrada([
        conv(1, { notas: [nota(NOTA_AGENDA, T0 + MIN)] }),
        conv(2, { notas: [nota(NOTA_PRECIO, T0 + MIN), nota(NOTA_AGENDA, T0 + 5 * MIN)] }),
        conv(3, { notas: [nota(NOTA_PRECIO, T0 + MIN)] }),
        conv(4),
      ]),
    );
    assert.equal(r.resumen.traspasadas, 3);
    assert.deepEqual(r.motivos.map(m => [m.codigo, m.cantidad]), [['precio', 2], ['agenda', 1]]);
    assert.equal(r.motivos[0]!.porcentaje, 66.7);
  });
});

describe('«asesoría agendada»: la definición única y sus tres grupos', () => {
  it('reserva confirmada (la IA sola o con una persona), etiqueta o pipeline, dentro de los 7 días', () => {
    const senales = new Map<number, SenalesAsesoria>([
      [1, { reservaConfirmadaEn: T0 + H, pipelineEn: null }], // la IA sola
      [2, { reservaConfirmadaEn: T0 + 3 * H, pipelineEn: null }], // la asesora escribió antes: la IA con una persona
      [4, { reservaConfirmadaEn: null, pipelineEn: T0 + 2 * D }], // una persona, por el pipeline
      [5, { reservaConfirmadaEn: T0 + 8 * D, pipelineEn: T0 + 9 * D }], // fuera de los 7 días: no cuenta
    ]);
    assert.equal(asesoriaDe(conv(1) as never, senales.get(1)), 'ia_sola');
    const r = calcularRendimiento(
      entrada(
        [
          conv(1),
          conv(2, { primeraAsesora: T0 + 2 * H, asesoras: ANA(T0 + 2 * H) }),
          conv(3, { etiquetas: ['cita-agendada'], primeraAsesora: T0 + H, asesoras: ANA(T0 + H) }), // una persona, por la etiqueta
          conv(4, { primeraAsesora: T0 + H, asesoras: ANA(T0 + H) }),
          conv(5),
          conv(6),
        ],
        { senales },
      ),
    );
    assert.deepEqual(
      [r.resumen.asesoriaAgendada, r.resumen.agendadaIaSola, r.resumen.agendadaIaConPersona, r.resumen.agendadaPersona],
      [4, 1, 1, 2],
    );
    assert.equal(r.resumen.porcentajeAgendada, 66.7);
    const [ia, ana] = r.filas;
    assert.deepEqual([ia!.conversaciones, ia!.asesoriasAgendadas, ia!.conversionPorcentaje], [6, 4, 66.7]);
    assert.deepEqual([ana!.conversaciones, ana!.asesoriasAgendadas, ana!.conversionPorcentaje], [3, 3, 100]);
    assert.equal(r.porLinea[1]!.asesoriaAgendada, 4);
  });
});

describe('comparativo: la IA es una fila más y las asesoras se unen por su vínculo', () => {
  const conversaciones = [
    conv(1, { primeraAgente: T0 + MIN }),
    // El equipo escribe a las 10:30 con traspaso a las 10:20: espera de 10 min desde el traspaso.
    conv(2, { primeraAgente: T0 + 2 * MIN, notas: [nota(NOTA_AGENDA, T0 + 20 * MIN)], primeraAsesora: T0 + 30 * MIN, asesoras: ANA(T0 + 30 * MIN, 3) }),
    // Escribió a las 22:00 (fuera de horario), 12 h después del primer mensaje: recuperada. Con otro nombre y otra cuenta
    // de Chatwoot vinculada al mismo usuario del CRM: es la misma asesora.
    conv(3, { primerEntrante: T0 + 11 * H, primeraAgente: T0 + 11 * H + MIN, primeraAsesora: T0 + 12 * H, asesoras: { 'ANA M [EJEMPLO]': { mensajes: 1, primera: T0 + 12 * H, id: 8 } } }),
    // Nadie respondió.
    conv(4, { primeraAgente: null, mensajesAgente: 0 }),
    // Alguien sin vínculo con el CRM que en Chatwoot se llama igual que la asesora en el CRM: es otra persona.
    conv(5, { primeraAsesora: T0 + 5 * MIN, asesoras: { 'Ana María [EJEMPLO]': { mensajes: 1, primera: T0 + 5 * MIN, id: 99 } } }),
  ];

  it('conversaciones, primera respuesta, fuera de horario y recuperadas; una fila por usuario del CRM', () => {
    const r = calcularRendimiento(entrada(conversaciones));
    const [ia, ana, otra] = r.filas;
    assert.deepEqual([ia!.codigo, ia!.nombre, ia!.vinculada], ['ia', 'La IA', true]);
    assert.deepEqual([ana!.nombre, ana!.vinculada], ['Ana María [EJEMPLO]', true], 'el nombre del CRM, no el de Chatwoot');
    assert.equal(ia!.conversaciones, 4);
    assert.equal(ia!.primeraRespuestaMin, 1);
    assert.equal(ia!.fueraDeHorario, 1, 'la IA contestó a las 21:01');
    assert.equal(ana!.conversaciones, 2, 'sus dos cuentas de Chatwoot, una sola fila');
    assert.equal(ana!.casosPrimeraRespuesta, 2);
    assert.equal(ana!.primeraRespuestaMin, 10, 'desde el traspaso (10 min) y desde el primer mensaje (60 min): la mediana por rango más cercano');
    assert.equal(ana!.fueraDeHorario, 1);
    assert.equal(ana!.recuperadas, 1);
    assert.deepEqual([otra!.nombre, otra!.vinculada, otra!.conversaciones], ['Ana María [EJEMPLO]', false, 1], 'mismo nombre sin vínculo: otra fila');
    assert.equal(ia!.recuperadas, 0);
    assert.equal(r.resumen.sinRespuestaAun, 1);
    assert.match(r.notas.join(' '), /no está vinculada.*Pipeline › Equipos/);
  });

  it('una conversación sin el usuario de Chatwoot se agrupa por el nombre, como último recurso', () => {
    const r = calcularRendimiento(entrada([conv(1, { primeraAsesora: T0 + H, asesoras: { 'Luz [EJEMPLO]': { mensajes: 1, primera: T0 + H } } })]));
    assert.deepEqual([r.filas[1]!.nombre, r.filas[1]!.vinculada], ['Luz [EJEMPLO]', false]);
  });

  it('las líneas sin IA: aparte, sin fila de la IA y sin «solo IA»', () => {
    const r = calcularRendimiento(
      entrada([conv(1), conv(9, { bandejaId: 9, primeraAgente: null, mensajesAgente: 0, primeraAsesora: T0 + H, asesoras: ANA(T0 + H) })], { linea: 'sin_ia' }),
    );
    assert.equal(r.resumen.conversaciones, 1);
    assert.equal(r.resumen.soloIa, null);
    assert.equal(r.resumen.porcentajeSoloIa, null);
    assert.deepEqual(r.porLinea.map(l => [l.nombre, l.conversaciones, l.soloIa, l.conIa]), [['WhatsApp QR · Sede [EJEMPLO]', 1, null, false]]);
    assert.deepEqual(r.filas.map(f => f.codigo), ['asesora']);
    assert.match(r.notas.join(' '), /la IA no atiende/);
  });

  it('sin horario configurado, fuera de horario es «sin dato» y lo dice', () => {
    const r = calcularRendimiento(entrada(conversaciones, { horario: null }));
    assert.equal(r.filas[0]!.fueraDeHorario, null);
    assert.match(r.notas.join(' '), /horario de atención/);
  });

  it('horario: noche, domingo y festivo cuentan como fuera', () => {
    const s = new Set(['2026-11-16']);
    assert.equal(fueraDeHorario(T0, horario, new Set()), false);
    assert.equal(fueraDeHorario(T0, horario, s), true, 'festivo');
    assert.equal(fueraDeHorario(Date.parse('2026-11-16T02:00:00Z'), horario, new Set()), true, 'domingo 21:00 en la zona del negocio');
    assert.equal(fueraDeHorario(Date.parse('2026-11-17T01:30:00Z'), horario, new Set()), true, 'lunes 20:30');
    assert.equal(fueraDeHorario(T0, null, new Set()), null);
  });

  it('la salida no lleva texto de conversaciones, ni saldo, tokens ni consumo', () => {
    const r = calcularRendimiento(entrada(conversaciones));
    const texto = JSON.stringify(r);
    for (const prohibido of ['lead-ejemplo', 'hash-ejemplo', 'ya dio el día', 'pidió el precio', 'u-ana']) assert.ok(!texto.includes(prohibido), prohibido);
    assert.doesNotMatch(texto, /\bsaldos?\b|\btokens\b|\bconsumos?\b|\bgast/i);
    assert.equal(INDICADORES_RENDIMIENTO_IA.length, 9);
    assert.ok(INDICADORES_RENDIMIENTO_IA.every(i => i.ayuda.length > 20 && i.ayuda.split('. ').length <= 2));
  });
});

describe('el rango y la línea', () => {
  it('por defecto, los últimos 14 días del negocio; valida fechas, orden, largo y línea', () => {
    assert.deepEqual(validarRango(undefined, undefined, undefined, AHORA), { desde: '2026-11-17', hasta: '2026-11-30', linea: 'ambas' });
    assert.deepEqual(validarRango('2026-11-01', '2026-11-07', 'sin_ia', AHORA), { desde: '2026-11-01', hasta: '2026-11-07', linea: 'sin_ia' });
    for (const malo of [['2026-13-01', '2026-11-07', 'ambas'], ['2026-11-08', '2026-11-07', 'ambas'], ['2026-01-01', '2026-11-07', 'ambas'], ['2026-11-01', '2026-11-07', '999']] as const) {
      assert.throws(() => validarRango(malo[0], malo[1], malo[2], AHORA), /inválid|revés|largo/i, malo.join());
    }
  });
});

describe('el caso, con dobles', () => {
  const ctx = contextoDe('00000000-0000-4000-8000-0000000000aa', '00000000-0000-4000-8000-0000000000bb');
  const consultas: string[] = [];
  const db = {
    async query(sql: string) {
      consultas.push(sql);
      if (/agenda_ia_horario/.test(sql)) return { rows: [{ dia_semana: 1, hora_inicio: '08:00:00', hora_fin: '18:00:00' }] };
      if (/agenda_ia_reservas/.test(sql)) return { rows: [{ conversacion: '1', apartada: new Date(T0 + H) }] };
      if (/usuarios_chatwoot/.test(sql)) return { rows: [{ chatwoot_user_id: 7, usuario_id: 'u-ana', nombre: 'Ana María [EJEMPLO]' }] };
      // Las personas de la cohorte: ni leads ni clientes.
      return { rows: [] };
    },
  };
  const lectura = (disponible = true) => ({
    estado: () => ({ disponible, conectando: false }) as never,
    todas: () => [conv(1), conv(2, { primeraAsesora: T0 + H, asesoras: ANA(T0 + H) }), conv(3, { bandejaId: 9 })],
    bandejasQr: () => new Set([9]),
    bandejasOficiales: () => new Set<number>(),
    lineaSinIa: (id: number) => (id === 9 ? 'WhatsApp QR · Sede [EJEMPLO]' : null),
  });

  it('junta Chatwoot, horario, reservas y vínculos; vale un minuto; sin Chatwoot no inventa ceros', async () => {
    const casos = new CasosRendimientoIa(db as never, lectura() as never);
    const v = await casos.vista(ctx, '2026-11-16', '2026-11-22', 'ambas', AHORA);
    assert.equal(v.disponible, true);
    assert.equal(v.resumen.conversaciones, 2);
    assert.equal(v.resumen.conversacionesSinIa, 1);
    assert.equal(v.resumen.agendadaIaSola, 1);
    assert.deepEqual([v.filas[1]!.nombre, v.filas[1]!.vinculada], ['Ana María [EJEMPLO]', true]);
    const qr = await casos.vista(ctx, '2026-11-16', '2026-11-22', 'sin_ia', AHORA);
    assert.deepEqual(qr.porLinea.map(l => l.nombre), ['WhatsApp QR · Sede [EJEMPLO]']);
    const n = consultas.length;
    await casos.vista(ctx, '2026-11-16', '2026-11-22', 'ambas', AHORA + 30_000);
    assert.equal(consultas.length, n);
    await casos.vista(ctx, '2026-11-16', '2026-11-22', 'ambas', AHORA + 61_000);
    assert.ok(consultas.length > n);
    const sin = await new CasosRendimientoIa(db as never, lectura(false) as never).vista(ctx, undefined, undefined, undefined, AHORA);
    assert.equal(sin.disponible, false);
    assert.equal(sin.resumen.porcentajeSoloIa, null);
    assert.ok(sin.aviso);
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
      controllers: [ControladorRendimientoIa],
      providers: [
        { provide: CasosRendimientoIa, useValue: { vista: async () => { llamadas += 1; return { ok: true }; } } },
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

  it('la ruta pide panel:ejecutivo; AppModule la monta; el panel la enseña en Supervisión con el mismo permiso', () => {
    assert.equal(Reflect.getMetadata(PERMISO, ControladorRendimientoIa.prototype.vista), 'panel:ejecutivo');
    assert.ok(((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[]).includes(ControladorRendimientoIa));
    assert.ok(((Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[]).includes(CasosRendimientoIa));
    const panel = (ruta: string) => readFileSync(join(__dirname, '..', '..', 'frontend-crm', 'src', 'app', ruta), 'utf8');
    assert.match(panel('app.routes.ts'), /path: 'ejecutivo'[\s\S]{0,300}panel:ejecutivo/);
    assert.match(panel('paginas/panel/ejecutivo/ejecutivo.component.html'), /<app-rendimiento-ia/);
  });

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: pasa si y solo si tiene panel:ejecutivo`, async () => {
      llamadas = 0;
      const r = await fetch(`${base}/api/ejecutivo/rendimiento-ia?linea=304`, { headers: { Authorization: `Bearer ${personas.get(rol)!}:user`, 'X-Cuenta-Id': cuenta } });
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
