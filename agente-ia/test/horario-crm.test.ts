/**
 * (el horario del negocio no se escribe en el código, se cambia en caliente
 * desde el CRM): en el modo con IA, lo que se dice del horario (H-HORARIO, el material del revisor) y lo que se verifica con
 * él (el calendario del ESTADO, `hoyAtiende`, la corrección de días, los cupos hábiles) sale de `configuracionIa.horarioLaboral`;
 * sin él, de `motor/negocio.ts`. Con dobles: ninguna llamada al modelo real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { IA_POR_DEFECTO } from '../src/comun/contratos';
import { DATOS_NEGOCIO, HORARIO_ATENCION, horarioAtencion, textoInformacionNegocio } from '../src/motor/negocio';
import { aplicarOperacionNegocio, reiniciarOperacionNegocio, ventanasDeDias } from '../src/nucleo/operacion-negocio';
import { CONFIGURACION_IA_POR_DEFECTO, type ConfiguracionIaEfectiva } from '../src/nucleo/config-ia';
import { horarioPublicadoCrm } from '../src/cerebro/instrucciones';
import { horarioDelEquipo } from '../src/turnos/horario';
import { bloqueEstado, calendarioProximo, diaSinAtencion, estadoInicial } from '../src/cerebro/estado';
import { cupoHabil } from '../src/cerebro/herramientas';
import type { MaterialRevisor, PuertoRevisor } from '../src/cerebro/cerebro';
import type { MensajeModelo } from '../src/llm/cliente';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

type Dia = NonNullable<ConfiguracionIaEfectiva['horarioLaboral']>[number];
/** El horario del CRM de la prueba: lunes a viernes de 8 a 6 y el sábado de 8 a 1 (el respaldo dice 8 a 2). */
const laboral = (cambios: Partial<Record<number, Partial<Dia>>> = {}): Dia[] =>
  [0, 1, 2, 3, 4, 5, 6].map((dia) => ({ dia, activo: dia !== 0, desde: '08:00', hasta: dia === 6 ? '13:00' : '18:00', ...cambios[dia] }));
const config = (horarioLaboral: Dia[] | undefined): ConfiguracionIaEfectiva => ({ ...CONFIGURACION_IA_POR_DEFECTO, ...(horarioLaboral ? { horarioLaboral } : {}) });
const TEXTO_CRM = 'lunes a viernes de 8:00 a. m. a 6:00 p. m.; sábado de 8:00 a. m. a 1:00 p. m. Domingos y festivos no atendemos.';
const fin = (t: string, extra: Record<string, unknown> = {}) =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', ...extra }));

/** Un turno que llega al revisor (como en r13-revisor-alineado): devuelve su material y lo que vio el modelo. */
async function turnoConRevisor(cfg: ConfiguracionIaEfectiva | null): Promise<{ material: MaterialRevisor; vista: MensajeModelo[] }> {
  let material: MaterialRevisor | null = null;
  const revisor: PuertoRevisor = {
    revisar: async (m) => {
      material = m;
      return { ok: true };
    },
  };
  let vista: MensajeModelo[] = [];
  const conv = conversacion({ revisor });
  await conv.turno(
    'quiero una asesoría para plan premium; ¿me pasas con una persona?',
    [
      (m) => {
        vista = m;
        return herramienta(['ver_horarios', {}]);
      },
      fin('Tengo estos espacios: …', { tema: 'persona', afirmaciones: [{ tipo: 'horario', valor: 'tres opciones', fuente: 'ver_horarios' }] }),
    ],
    cfg ? { configuracionIa: cfg } : {},
  );
  assert.ok(material, 'el revisor no se llamó');
  return { material: material!, vista };
}

describe('el horario del CRM, convertido una sola vez', () => {
  it('el texto: horarioLegible más domingos y festivos; con el domingo activo, solo festivos', () => {
    assert.equal(horarioPublicadoCrm(laboral()), TEXTO_CRM);
    assert.match(horarioPublicadoCrm(laboral({ 0: { activo: true, desde: '09:00', hasta: '12:00' } }))!, /domingo de 9:00 a\. m\. a 12:00 p\. m\. Festivos no atendemos\.$/);
  });
  it('las ventanas: las del CRM en minutos; sin horario, vacío o sin días activos, el respaldo de motor/negocio.ts', () => {
    const v = horarioDelEquipo(laboral(), HORARIO_ATENCION);
    assert.deepEqual(v[6], [8 * 60, 13 * 60]);
    assert.deepEqual(v[1], [8 * 60, 18 * 60]);
    assert.equal(v[0], undefined);
    for (const sin of [undefined, null, [], laboral({ 1: { activo: false }, 2: { activo: false }, 3: { activo: false }, 4: { activo: false }, 5: { activo: false }, 6: { activo: false } })]) {
      assert.equal(horarioDelEquipo(sin, HORARIO_ATENCION), HORARIO_ATENCION);
      assert.equal(horarioPublicadoCrm(sin), null);
    }
  });
});

describe('el modo con IA dice y verifica el horario del CRM', () => {
  it('H-HORARIO lo dice con el sábado de 8 a 1, y el revisor recibe ese mismo texto', async () => {
    const { material, vista } = await turnoConRevisor(config(laboral()));
    const hechos = vista.filter((m) => m.role === 'system').map((m) => m.content ?? '').join('\n');
    assert.ok(hechos.includes(`[H-HORARIO] Horario de atención: ${TEXTO_CRM}`), hechos);
    assert.ok(!hechos.includes(DATOS_NEGOCIO.horario), 'quedó el horario del código en los HECHOS');
    assert.equal(material.hechosDelSistema!.horarioLaboral, TEXTO_CRM);
    assert.ok(material.informacionNegocio!.includes(`Horario: ${TEXTO_CRM}`), material.informacionNegocio!.join('\n'));
    assert.ok(material.informacionNegocio!.includes(`[H-HORARIO] Horario de atención: ${TEXTO_CRM}`));
  });

  it('hoyAtiende y el calendario usan las ventanas del CRM (jueves 12 cerrado en el CRM)', async () => {
    const { material, vista } = await turnoConRevisor(config(laboral({ 4: { activo: false } })));
    const h = material.hechosDelSistema!;
    assert.equal(h.hoyAtiende, false);
    assert.match(h.calendario!, /^hoy jueves 12: no atiende \(cerrado\)/);
    assert.match(h.calendario!, /sábado 14 de noviembre: atiende/);
    assert.ok(h.diasSinAtencion.includes('hoy (cerrado)') && h.diasSinAtencion.some((d) => /jueves 19 de noviembre \(cerrado\)/.test(d)), h.diasSinAtencion.join(' · '));
    const estado = vista.map((m) => m.content ?? '').find((c) => c.startsWith('ESTADO DEL TURNO')) ?? '';
    assert.match(estado, /el negocio hoy: no atiende \(cerrado\)/);
  });

  it('las mismas ventanas en las funciones puras: calendario, día sin atención y cupo hábil (sábado 1:30 p. m.)', () => {
    const v = horarioDelEquipo(laboral({ 6: { activo: false } }), HORARIO_ATENCION);
    assert.match(calendarioProximo(AHORA, 7, v), /sábado 14 de noviembre: no atiende \(cerrado\)/);
    assert.equal(diaSinAtencion('2026-11-15', AHORA, v), 'domingo');
    assert.equal(diaSinAtencion('2026-11-16', AHORA, v), 'festivo');
    assert.match(bloqueEstado(estadoInicial(), null, { ahora: AHORA, ventanas: v }), /calendario: [^\n]*sábado 14 de noviembre: no atiende \(cerrado\)/);
    const sabado = '2026-11-14T13:30:00-05:00';
    assert.equal(cupoHabil(sabado, AHORA, horarioDelEquipo(laboral(), HORARIO_ATENCION)), false, 'con el sábado de 8 a 1 del CRM, 1:30 p. m. no es hábil');
    assert.equal(cupoHabil(sabado, AHORA), true, 'con el respaldo (sábado de 8 a 2), sí');
  });

  it('sin configuración del CRM (o con el horario vacío), el respaldo de motor/negocio.ts', async () => {
    for (const cfg of [null, config(undefined), config([])]) {
      const { material, vista } = await turnoConRevisor(cfg);
      const hechos = vista.filter((m) => m.role === 'system').map((m) => m.content ?? '').join('\n');
      assert.ok(hechos.includes(`[H-HORARIO] Horario de atención: ${DATOS_NEGOCIO.horario}`), hechos);
      assert.equal(material.hechosDelSistema!.horarioLaboral, DATOS_NEGOCIO.horario);
      assert.ok(material.informacionNegocio!.includes(`Horario: ${DATOS_NEGOCIO.horario}`));
      assert.equal(material.hechosDelSistema!.hoyAtiende, true);
      assert.equal(material.hechosDelSistema!.calendario, calendarioProximo(AHORA));
    }
  });
});

/**
 * («repites hasta el horario»): el horario del negocio ya no está escrito en `motor/negocio.ts`. El camino de reglas,
 * la voz y las fechas lo leen del CRM (lo publicado, en `operacionNegocio()`); sin leerlo nunca, el por defecto del contrato.
 */
describe('el horario del negocio tiene un solo dueño (el CRM); el respaldo es el del contrato', () => {
  after(() => reiniciarOperacionNegocio());

  it('sin leer el CRM: el respaldo es IA_POR_DEFECTO.horarioLaboral, en palabras como siempre', () => {
    reiniciarOperacionNegocio();
    assert.deepEqual(HORARIO_ATENCION, ventanasDeDias(IA_POR_DEFECTO.horarioLaboral));
    assert.equal(DATOS_NEGOCIO.horario, 'de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de 8:00 a. m. a 2:00 p. m. Domingos y festivos no atendemos.');
    assert.deepEqual(horarioAtencion(), HORARIO_ATENCION);
  });

  it('con lo publicado en el CRM cambian solos el texto de las reglas y la voz y las ventanas de las fechas', () => {
    aplicarOperacionNegocio({ origen: 'crm', horarioLaboral: laboral() });
    assert.equal(DATOS_NEGOCIO.horario, 'de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de 8:00 a. m. a 1:00 p. m. Domingos y festivos no atendemos.');
    assert.equal(DATOS_NEGOCIO.horarioDias, 'de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de 8:00 a. m. a 1:00 p. m.');
    assert.ok(textoInformacionNegocio().includes('1:00 p. m.'));
    assert.deepEqual(horarioAtencion()[6], [8 * 60, 13 * 60]);
    reiniciarOperacionNegocio();
    assert.ok(DATOS_NEGOCIO.horario.includes('2:00 p. m.'));
  });
});
