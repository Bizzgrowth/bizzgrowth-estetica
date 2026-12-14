import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PALETA_PROFESIONALES,
  TOLERANCIA_SIN_LLEGAR_MIN,
  colorProfesional,
  estadoVisualCita,
} from '../../contratos/src/index';
import { avisoBloqueo, avisoJornada, franjasDelDia, validarAgenda, type BloqueoValidacion, type DatosValidacionAgenda } from '../src/agenda/validador-agenda';

/**
 * AGENDA-CALENDARIO: la regla pura que decide si una cita cabe
 * en la agenda de un profesional, y las funciones puras del contrato
 * (`contratos/src/agenda-calendario.ts`). Sin base de datos: los casos con
 * PostgreSQL están en `agenda-reprogramar.test.ts`.
 *
 * a mano solo se impide agendar a un
 * profesional que ya está ocupado (otra cita que se cruza). Antes estas
 * pruebas fijaban que la jornada, los bloqueos propios del profesional y el
 * rechazaban la cita; ahora fijan lo contrario: la regla
 * ya no recibe esos datos y lo único que rechaza es el cruce (y un tramo
 * imposible).
 *
 * Fechas de 2027 en hora del negocio: el miércoles 3 de marzo es hábil, el
 * sábado 6 de marzo no lo es y el viernes 1 de enero es festivo.
 */

const b = (fecha: string, hora: string) => new Date(`${fecha}T${hora}:00-05:00`);
const MIERCOLES = '2027-03-03';

function datos(cambios: Partial<DatosValidacionAgenda> & { inicio: Date; fin: Date }): DatosValidacionAgenda {
  return { citaId: null, citas: [], ...cambios };
}

const VALIDA = { valida: true, motivo: null, mensaje: null };

describe('validarAgenda · solo impide el cruce', () => {
  it('a cualquier hora y cualquier día, sin otra cita, es válida (de madrugada, un sábado, un festivo, 45 minutos)', () => {
    assert.deepEqual(validarAgenda(datos({ inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30') })), VALIDA);
    assert.deepEqual(validarAgenda(datos({ inicio: b(MIERCOLES, '05:00'), fin: b(MIERCOLES, '05:30') })), VALIDA);
    assert.deepEqual(validarAgenda(datos({ inicio: b('2027-03-06', '21:00'), fin: b('2027-03-06', '21:45') })), VALIDA);
    assert.deepEqual(validarAgenda(datos({ inicio: b('2027-01-01', '12:15'), fin: b('2027-01-01', '13:00') })), VALIDA);
  });

  it('la regla no recibe jornada, bloqueos, festivos ni bloqueos de la IA', () => {
    const campos = Object.keys(datos({ inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30') })).sort();
    assert.deepEqual(campos, ['citaId', 'citas', 'fin', 'inicio']);
  });

  it('cruce con otra cita viva: «ya está ocupado»; la propia cita no cuenta al reprogramarla; tocarse en el borde no es cruzarse', () => {
    const citas = [{ id: 'c-1', inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30') }];
    const r = validarAgenda(datos({ citas, inicio: b(MIERCOLES, '09:15'), fin: b(MIERCOLES, '09:45') }));
    assert.deepEqual(r, { valida: false, motivo: 'cruce_cita', mensaje: 'El profesional ya está ocupado en ese horario.' });
    assert.deepEqual(validarAgenda(datos({ citas, citaId: 'c-1', inicio: b(MIERCOLES, '09:15'), fin: b(MIERCOLES, '09:45') })), VALIDA);
    assert.deepEqual(validarAgenda(datos({ citas, inicio: b(MIERCOLES, '09:30'), fin: b(MIERCOLES, '10:00') })), VALIDA);
    assert.deepEqual(validarAgenda(datos({ citas, inicio: b(MIERCOLES, '08:30'), fin: b(MIERCOLES, '09:00') })), VALIDA);
  });

  it('una cita no pasa de un día a otro; el fin tiene que ir después del inicio', () => {
    assert.equal(validarAgenda(datos({ inicio: b(MIERCOLES, '23:30'), fin: b('2027-03-04', '00:30') })).motivo, 'fuera_de_horario');
    assert.deepEqual(validarAgenda(datos({ inicio: b(MIERCOLES, '23:30'), fin: b('2027-03-04', '00:00') })), VALIDA);
    assert.equal(validarAgenda(datos({ inicio: b(MIERCOLES, '09:30'), fin: b(MIERCOLES, '09:30') })).motivo, 'fuera_de_horario');
  });

  it('los mensajes no nombran a ningún cliente ni dan detalles del motivo (almuerzo, jornada…)', () => {
    const citas = [{ id: 'c-1', inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30') }];
    const mensaje = validarAgenda(datos({ citas, inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30') })).mensaje ?? '';
    assert.doesNotMatch(mensaje, /c-1|cliente|almuerzo|jornada/i);
    assert.match(mensaje, /ocupado/);
  });
});

describe('contrato · estadoVisualCita', () => {
  const inicio = '2027-03-03T14:00:00.000Z';
  const ahora = (minutosDespues: number) => new Date(Date.parse(inicio) + minutosDespues * 60_000);
  const cita = (estado: string, extra: { llegadaEn?: string | null; atencionCerradaEn?: string | null } = {}) =>
    ({ estado, inicio, llegadaEn: null, atencionCerradaEn: null, ...extra }) as Parameters<typeof estadoVisualCita>[0];

  it('mapea los estados guardados a los que nombra el usuario', () => {
    assert.equal(estadoVisualCita(cita('propuesta'), ahora(-60)), 'por_confirmar');
    assert.equal(estadoVisualCita(cita('confirmada_local'), ahora(-60)), 'confirmada');
    assert.equal(estadoVisualCita(cita('asistio', { llegadaEn: inicio }), ahora(5)), 'en_atencion');
    assert.equal(estadoVisualCita(cita('asistio', { llegadaEn: inicio, atencionCerradaEn: inicio }), ahora(40)), 'atendida');
    assert.equal(estadoVisualCita(cita('no_asistio'), ahora(40)), 'no_asistio');
  });

  it('`asistio` sin cierre: en atención todo ese día (en la zona del negocio); atendida desde el día siguiente', () => {
    const enCurso = cita('asistio', { llegadaEn: inicio });
    // 21:00 y 23:59 del negocio del mismo miércoles: en UTC ya es jueves, en la zona del negocio no.
    assert.equal(estadoVisualCita(enCurso, new Date('2027-03-04T02:00:00.000Z')), 'en_atencion');
    assert.equal(estadoVisualCita(enCurso, new Date('2027-03-04T04:59:00.000Z')), 'en_atencion');
    // Medianoche del negocio: el día de la cita ya pasó y nadie la cerró.
    assert.equal(estadoVisualCita(enCurso, new Date('2027-03-04T05:00:00.000Z')), 'atendida');
    assert.equal(estadoVisualCita(enCurso, new Date('2027-04-15T15:00:00.000Z')), 'atendida', 'una cita vieja de antes del calendario');
    // Con cierre, atendida aunque sea el mismo día; un inicio ilegible no se da por pasado.
    assert.equal(estadoVisualCita(cita('asistio', { atencionCerradaEn: inicio }), ahora(40)), 'atendida');
    assert.equal(estadoVisualCita({ ...enCurso, inicio: 'no-es-fecha' }, ahora(60 * 48)), 'en_atencion');
  });

  it('«sin llegar» se calcula: más de la tolerancia desde el inicio y sin check-in', () => {
    assert.equal(TOLERANCIA_SIN_LLEGAR_MIN, 10);
    assert.equal(estadoVisualCita(cita('confirmada_local'), ahora(10)), 'confirmada', 'justo en la tolerancia aún no');
    assert.equal(estadoVisualCita(cita('confirmada_local'), ahora(11)), 'sin_llegar');
    assert.equal(estadoVisualCita(cita('propuesta'), ahora(11)), 'sin_llegar');
    assert.equal(estadoVisualCita(cita('confirmada_local', { llegadaEn: inicio }), ahora(30)), 'confirmada');
    assert.equal(estadoVisualCita(cita('confirmada_local'), ahora(3), 2), 'sin_llegar', 'tolerancia propia');
  });
});

describe('contrato · colorProfesional', () => {
  it('es determinista y siempre de la paleta', () => {
    const ids = ['00000000-0000-4000-8000-000000000001', 'e-1', '', 'otro-id-de-ejemplo'];
    for (const id of ids) {
      assert.equal(colorProfesional(id), colorProfesional(id));
      assert.ok((PALETA_PROFESIONALES as readonly string[]).includes(colorProfesional(id)));
    }
  });

  it('reparte: varios ids no caen todos en el mismo color', () => {
    const colores = new Set(Array.from({ length: 40 }, (_, i) => colorProfesional(`profesional-${i}`)));
    assert.ok(colores.size >= 4, `solo ${colores.size} colores para 40 ids`);
  });
});

describe('avisoBloqueo · el bloqueo del profesional se avisa, no se impide', () => {
  const semanal = (dia: number, desde: string, hasta: string, tipo = 'almuerzo'): BloqueoValidacion => ({
    clase: 'semanal', inicio: null, fin: null, diaSemana: dia, horaInicio: desde, horaFin: hasta, tipo,
  });
  const puntual = (desde: Date, hasta: Date, tipo = 'vacaciones'): BloqueoValidacion => ({
    clase: 'puntual', inicio: desde, fin: hasta, diaSemana: null, horaInicio: null, horaFin: null, tipo,
  });

  it('semanal: avisa el día de la semana que toca (en la zona del negocio) y no el borde ni otro día', () => {
    const almuerzo = [semanal(3, '12:00', '13:00')];
    assert.match(avisoBloqueo(b(MIERCOLES, '12:30'), b(MIERCOLES, '13:00'), almuerzo) ?? '', /\(almuerzo\)/u);
    assert.equal(avisoBloqueo(b(MIERCOLES, '13:00'), b(MIERCOLES, '13:30'), almuerzo), null);
    assert.equal(avisoBloqueo(b('2027-03-04', '12:30'), b('2027-03-04', '13:00'), almuerzo), null);
    // 19:30 del negocio ya es jueves en UTC: cuenta el día del negocio.
    assert.match(avisoBloqueo(b(MIERCOLES, '19:30'), b(MIERCOLES, '20:00'), [semanal(3, '19:00', '21:00', 'otro')]) ?? '', /\(ausencia\)/u);
  });

  it('puntual: avisa si el tramo pisa el rango y nombra el tipo, nunca el motivo', () => {
    const vacaciones = [puntual(b(MIERCOLES, '00:00'), b('2027-03-06', '00:00'))];
    const aviso = avisoBloqueo(b('2027-03-05', '09:00'), b('2027-03-05', '09:30'), vacaciones);
    assert.equal(aviso, 'Ese horario está bloqueado en la agenda del profesional (vacaciones). Se puede agendar igual: confírmalo con el profesional.');
    assert.equal(avisoBloqueo(b('2027-03-06', '09:00'), b('2027-03-06', '09:30'), vacaciones), null);
  });
});

describe('avisoJornada · fuera del horario del profesional se avisa (amarillo), no se impide', () => {
  // Lunes a viernes 8:00–9:00, 9:00–13:00 y 14:00–18:00 (las dos primeras se tocan: son 8:00–13:00); sábado 8:00–12:00.
  const franjas = [1, 2, 3, 4, 5].flatMap(d => [
    { diaSemana: d, horaInicio: '08:00', horaFin: '09:00' },
    { diaSemana: d, horaInicio: '09:00', horaFin: '13:00' },
    { diaSemana: d, horaInicio: '14:00', horaFin: '18:00' },
  ]).concat([{ diaSemana: 6, horaInicio: '08:00', horaFin: '12:00' }]);
  const b = (dia: string, hora: string) => new Date(`${dia}T${hora}:00-05:00`);

  it('dentro de una franja (o cruzando el borde de dos que se tocan) no avisa', () => {
    assert.equal(avisoJornada(b('2026-11-30', '10:00'), b('2026-11-30', '10:30'), franjas, 'Profesional Uno'), null);
    assert.equal(avisoJornada(b('2026-11-30', '08:45'), b('2026-11-30', '09:15'), franjas, 'Profesional Uno'), null);
    assert.deepEqual(franjasDelDia(franjas, 1), [{ desde: 480, hasta: 780 }, { desde: 840, hasta: 1080 }]);
  });

  it('en el almuerzo o después de la jornada avisa con el horario de ese día', () => {
    assert.equal(
      avisoJornada(b('2026-11-30', '13:15'), b('2026-11-30', '13:45'), franjas, 'Profesional Uno'),
      'Fuera del horario de Profesional Uno: ese día atiende de 8:00 a 13:00 y de 14:00 a 18:00. Se puede agendar igual: confírmalo con el profesional.',
    );
    assert.match(avisoJornada(b('2026-11-28', '12:30'), b('2026-11-28', '13:00'), franjas, 'Profesional Uno') ?? '', /ese día atiende de 8:00 a 12:00/);
  });

  it('un día en que no atiende lo dice; sin horario cargado no hay con qué comparar', () => {
    assert.match(avisoJornada(b('2026-11-29', '10:00'), b('2026-11-29', '10:30'), franjas, 'Profesional Uno') ?? '', /los domingos no atiende/);
    assert.equal(avisoJornada(b('2026-11-29', '10:00'), b('2026-11-29', '10:30'), [], 'Profesional Uno'), null);
    // Y nunca impide agendar: `validarAgenda` sigue diciendo que cabe.
    assert.equal(validarAgenda({ inicio: b('2026-11-29', '10:00'), fin: b('2026-11-29', '10:30'), citas: [] }).valida, true);
  });
});
