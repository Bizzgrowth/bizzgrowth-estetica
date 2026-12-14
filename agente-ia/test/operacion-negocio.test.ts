/**
 * («siempre ajustable en el CRM, no fijo así por así»): lo que el agente tenía
 * fijo en su código o en variables del servidor lo lee en caliente de lo PUBLICADO en el CRM (`operacionNegocio`):
 *  · nombre y dirección («Datos del negocio») también en el camino de reglas, la voz y la seudonimización;
 *  · el aviso de tratamiento de datos y el enlace de la política;
 *  · el margen mínimo y la caducidad del cupo apartado («Reglas de la agenda de la IA»);
 * el horario en que el equipo atiende el chat, que desde es el del negocio (con sus festivos), y el de
 *    la IA («Comportamiento › Cuándo responde la IA»; `AGENTE_HORARIO_IA` solo de respaldo);
 *  · el seguimiento (texto, espera, hasta cuándo);
 *  · y, si un servicio se queda sin cupos porque ninguno de sus profesionales tiene horario cargado, la IA no inventa
 *    horarios: traspaso interno con la nota «sin horario cargado para …», sin anunciárselo al cliente.
 * Sin leer nunca el CRM, todo es lo de siempre (desplegar no cambia nada). Puro: sin red ni base. Todo sintético.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IA_POR_DEFECTO, erroresRespuestaFranjasAgendaIa } from '../src/comun/contratos';
import { ejecutarLlamadas, efectosVacios, type ContextoHerramientas } from '../src/cerebro/herramientas';
import { estadoInicial } from '../src/cerebro/estado';
import { taparIdentificadores } from '../src/cerebro/seudonimiza';
import { AVISO_DATOS, avisoDatos, DATOS_NEGOCIO, horarioChatPersonas, HORARIO_CHAT_PERSONAS, textoInformacionNegocio } from '../src/motor/negocio';
import { MARGEN_MINIMO_MIN, margenMinimoMin } from '../src/motor/agenda-tiempo';
import { FLAG_SIN_HORARIO_PROFESIONALES, MOTIVO_SIN_HORARIO_PROFESIONALES } from '../src/motor/agenda-ia';
import { ConfiguracionIaEnCaliente, huellaIaDelContexto, leerConfiguracionIa, type FuenteConfiguracionIa } from '../src/nucleo/config-ia';
import { aplicarOperacionNegocio, horarioIaDelCrm, OPERACION_POR_DEFECTO, operacionNegocio, reiniciarOperacionNegocio } from '../src/nucleo/operacion-negocio';
import { etiquetaDeMotivo } from '../src/turnos/decidir';
import { cuandoEscribeUnaPersona, iaResponde } from '../src/turnos/horario';
import { enHorarioDeSeguimiento, textoDeSeguimiento } from '../src/turnos/seguimiento';
import { textoParaVoz } from '../src/voz/voz';
import { AHORA, CONTEXTO } from './cerebro-herramientas-apoyo';

const PUBLICADA = {
  version: 7,
  negocio: { nombre: 'Negocio Inventada', direccion: 'Carrera 7 # 80-12, Chapinero, la ciudad', comoLlegar: null, telefono: null },
  datosPersonales: { plazoRespuestaDiasHabiles: null, avisoDatos: 'Si nos escribes, aceptas la política de datos:', enlacePolitica: 'https://negocio.example/politica' },
  horarios: {
    // El horario del negocio: lunes a viernes de 9:00 a 17:00.
    laboral: [0, 1, 2, 3, 4, 5, 6].map((dia) => ({ dia, activo: dia >= 1 && dia <= 5, desde: '09:00', hasta: '17:00' })),
    festivos: ['2026-11-24'],
    atencionAgente: { modo: 'franjas', franjas: [{ dia: 1, desde: '07:00', hasta: '19:00' }, { dia: 0, desde: '09:00', hasta: '12:00' }] },
    // Un horario aparte de las personas guardado antes: ya no manda (todos los días, a toda hora, festivos incluidos).
    atencionPersonas: {
      dias: [0, 1, 2, 3, 4, 5, 6].map((dia) => ({ dia, activo: true, desde: '06:00', hasta: '22:00' })),
      atiendeFestivos: true,
    },
    seguimiento: { texto: '¿Seguimos? Te cuento lo que necesites 🌸', esperaMin: 45, hastaHoras: 20 },
  },
  agenda: { margenMin: 60, caducidadHoras: 12 },
};

/** La configuración publicada como la deja `ConfiguracionIaEnCaliente` (leída del CRM). */
const publicada = (cuerpo: unknown = PUBLICADA) => ({ ...leerConfiguracionIa(cuerpo), origen: 'crm' as const });

afterEach(() => reiniciarOperacionNegocio());

describe('sin leer el CRM, lo de siempre (desplegar no cambia nada)', () => {
  it('los valores por defecto son literalmente los que tenía el código', () => {
    assert.equal(avisoDatos(), AVISO_DATOS);
    assert.equal(AVISO_DATOS, 'Al escribir por este chat se acepta la política de datos de Negocio Ejemplo: https://ejemplo.com/politica-de-datos');
    assert.equal(DATOS_NEGOCIO.nombre, 'Negocio Ejemplo');
    assert.equal(DATOS_NEGOCIO.direccion, IA_POR_DEFECTO.negocio.direccion);
    assert.deepEqual(horarioChatPersonas(), HORARIO_CHAT_PERSONAS);
    assert.equal(margenMinimoMin(), MARGEN_MINIMO_MIN);
    assert.equal(operacionNegocio().caducidadHoras, 24);
    assert.equal(operacionNegocio().horarioIa, null);
    // Una configuración que nunca se leyó (origen por_defecto) no cambia nada.
    aplicarOperacionNegocio({ ...leerConfiguracionIa(PUBLICADA), origen: 'por_defecto' });
    assert.equal(operacionNegocio(), OPERACION_POR_DEFECTO);
    // Un CRM que publica todo vacío: lo de siempre, y la IA a cualquier hora.
    aplicarOperacionNegocio(publicada({ version: 2 }));
    assert.equal(avisoDatos(), AVISO_DATOS);
    assert.deepEqual(horarioChatPersonas(), HORARIO_CHAT_PERSONAS);
    assert.deepEqual(operacionNegocio().horarioIa, { modo: '24-7', ventana: [] });
  });
});

describe('lo publicado en el CRM, en caliente', () => {
  it('nombre, dirección, aviso, margen, caducidad y seguimiento', () => {
    aplicarOperacionNegocio(publicada());
    assert.equal(DATOS_NEGOCIO.nombre, 'Negocio Inventada');
    assert.equal(textoInformacionNegocio().startsWith('Estamos en la Carrera 7 # 80-12, Chapinero, la ciudad.'), true);
    assert.equal(avisoDatos(), 'Si nos escribes, aceptas la política de datos: https://negocio.example/politica');
    assert.equal(DATOS_NEGOCIO.politicaDatos, 'https://negocio.example/politica');
    assert.equal(margenMinimoMin(), 60);
    assert.equal(operacionNegocio().caducidadHoras, 12);
    assert.equal(textoDeSeguimiento([], []), '¿Seguimos? Te cuento lo que necesites 🌸');
    assert.deepEqual(operacionNegocio().seguimiento, { texto: '¿Seguimos? Te cuento lo que necesites 🌸', esperaMin: 45, hastaHoras: 20 });
  });

  it('la seudonimización y la voz protegen la dirección PUBLICADA (otra dirección sigue siendo personal)', () => {
    aplicarOperacionNegocio(publicada());
    const t = taparIdentificadores('Estamos en la Carrera 7 # 80-12. Yo vivo en la Calle 9 # 1-2.').texto;
    assert.ok(t.includes('Carrera 7 # 80-12'), t);
    assert.ok(!t.includes('Calle 9 # 1-2'), t);
    assert.ok(!textoParaVoz(avisoDatos(), []).includes('negocio.example'));
  });

  it('el equipo atiende el chat en el horario del negocio y no sus festivos; el horario aparte de las personas ya no cuenta', () => {
    aplicarOperacionNegocio(publicada());
    // Lunes a las 08:00 de la ciudad del negocio: antes de las 9:00, todavía no atienden.
    const lunes8 = new Date('2026-11-23T13:00:00Z');
    assert.equal(enHorarioDeSeguimiento(lunes8), false);
    assert.equal(cuandoEscribeUnaPersona(lunes8), 'hoy desde las 9:00 a. m.');
    assert.equal(enHorarioDeSeguimiento(new Date('2026-11-23T15:00:00Z')), true);
    // El martes 24 es festivo del negocio: no atienden (aunque el horario viejo de las personas dijera que sí).
    assert.equal(enHorarioDeSeguimiento(new Date('2026-11-24T15:00:00Z')), false);
    // Domingo: el negocio cierra.
    assert.equal(enHorarioDeSeguimiento(new Date('2026-11-22T15:00:00Z')), false);
    // Sin horario del negocio cargado, el de siempre.
    aplicarOperacionNegocio(publicada({ ...PUBLICADA, horarios: { ...PUBLICADA.horarios, laboral: [] } }));
    assert.deepEqual(horarioChatPersonas(), HORARIO_CHAT_PERSONAS);
  });

  it('el horario de la IA sale del CRM; AGENTE_HORARIO_IA solo cuenta si nunca se leyó (respaldo)', () => {
    const entorno = { modo: '24-7' as const, ventana: [] };
    aplicarOperacionNegocio(publicada());
    const ia = operacionNegocio().horarioIa ?? entorno;
    assert.equal(ia.modo, 'en-horario');
    assert.equal(iaResponde(ia, new Date('2026-11-23T13:00:00Z')), true); // lunes 8:00
    assert.equal(iaResponde(ia, new Date('2026-11-24T13:00:00Z')), false); // martes 8:00
    assert.equal(iaResponde(ia, new Date('2026-11-22T15:00:00Z')), true); // domingo 10:00 (día 0 del CRM = 7)
    reiniciarOperacionNegocio();
    assert.equal(operacionNegocio().horarioIa ?? entorno, entorno);
    assert.deepEqual(horarioIaDelCrm({ modo: '24x7' }), { modo: '24-7', ventana: [] });
  });

  it('se renueva al leer una versión nueva o una huella nueva de /contexto (lo de la agenda cambia sin publicar)', async () => {
    let lecturas = 0;
    let margen = 60;
    const fuente: FuenteConfiguracionIa = {
      configuracionIa: async () => {
        lecturas += 1;
        return { estado: 200, cuerpo: { ...PUBLICADA, agenda: { margenMin: margen, caducidadHoras: 12 } }, etag: `"e${lecturas}"` };
      },
    };
    const caliente = new ConfiguracionIaEnCaliente(fuente);
    await caliente.paraLaVersion(7, 'h1');
    assert.equal(margenMinimoMin(), 60);
    await caliente.paraLaVersion(7, 'h1');
    assert.equal(lecturas, 1);
    margen = 30;
    await caliente.paraLaVersion(7, 'h2');
    assert.equal(lecturas, 2);
    assert.equal(margenMinimoMin(), 30);
    assert.equal(huellaIaDelContexto({ ia: { version: 7, huella: 'abc' } }), 'abc');
    assert.equal(huellaIaDelContexto({ ia: { version: 7 } }), null);
  });
});

describe('servicio sin cupos porque ninguno de sus profesionales tiene horario cargado', () => {
  function contexto(respuesta: unknown): ContextoHerramientas {
    return {
      conversacionId: '34401',
      contexto: CONTEXTO,
      crm: { agendaIaFranjas: async () => respuesta } as never,
      conocimiento: { buscarServicio: async () => ({ fuente: 'crm', valor: [] }), indice: async () => ({ fuente: 'crm', valor: [] }), datosNegocio: async () => ({ fuente: 'crm', valor: [] }), reglas: async () => ({ fuente: 'crm', valor: [] }) } as never,
      estado: { ...estadoInicial(), servicio: 'Plan de cuidado inventado' },
      datos: null,
      mensajesEnClaro: ['quiero agendar el plan de cuidado'],
      preguntaPendiente: null,
      ahora: AHORA,
      iaConfirma: false,
      efectos: efectosVacios(),
    };
  }

  it('la IA no inventa horarios: traspaso interno con la nota «sin horario cargado para …», sin anunciarlo', async () => {
    const respuesta = { activa: true, zona: 'America/Bogota', motivo: null, franjas: [], sinHorarioProfesionales: { servicio: 'Plan de cuidado inventado', profesionales: ['Prof. Inventada'] } };
    assert.deepEqual(erroresRespuestaFranjasAgendaIa(respuesta), []);
    const c = contexto(respuesta);
    const [r] = await ejecutarLlamadas([{ nombre: 'ver_horarios', argumentos: '{}' }], c, () => true, 'tope');
    const dicho = JSON.parse(r ?? '{}') as { disponible?: boolean; opciones?: unknown; nota?: string };
    assert.equal(dicho.disponible, false);
    assert.equal(dicho.opciones, undefined);
    assert.match(dicho.nota ?? '', /No inventes días ni horas/);
    assert.equal(c.efectos.traspaso?.motivo, MOTIVO_SIN_HORARIO_PROFESIONALES);
    assert.match(c.efectos.traspaso?.nota ?? '', /^Sin horario cargado para Plan de cuidado inventado \(profesionales sin horario en «Agenda»: Prof\. Inventada\)/);
    assert.ok(c.efectos.marcas.includes(FLAG_SIN_HORARIO_PROFESIONALES));
    assert.equal(etiquetaDeMotivo(MOTIVO_SIN_HORARIO_PROFESIONALES), 'agenda-asesora');
  });

  it('con cupos (o sin la marca) es lo de siempre: ofrece horarios y no pasa a nadie', async () => {
    const c = contexto({ activa: true, zona: 'America/Bogota', motivo: null, franjas: [{ inicio: '2026-11-25T09:00:00-05:00', fin: '2026-11-25T10:00:00-05:00', cupoLibre: 3 }] });
    await ejecutarLlamadas([{ nombre: 'ver_horarios', argumentos: '{}' }], c, () => true, 'tope');
    assert.equal(c.efectos.traspaso, null);
    // El contrato no deja la marca junto con cupos.
    assert.deepEqual(erroresRespuestaFranjasAgendaIa({ activa: true, zona: 'America/Bogota', motivo: null, franjas: [{ inicio: '2026-11-25T09:00:00-05:00', fin: '2026-11-25T10:00:00-05:00', cupoLibre: 3 }], sinHorarioProfesionales: { servicio: 'X', profesionales: [] } }), ['sinHorarioProfesionales con franjas']);
  });
});
