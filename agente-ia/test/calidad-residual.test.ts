/**
 * calidad residual del agente con IA ( «afirma acciones que no hizo» «cambiar una
 * cita» «te separo sin cupo»). Cada arreglo con su prueba dirigida; modelo FALSO, datos sintéticos.
 *  1. Con un cupo ya apartado, «te dejé apartado el nuevo cupo» no sale si apartar_horario falló en ese turno.
 *  2. Si todo el texto era el anuncio de un traspaso que no se hizo, lo que queda no dice «quedó anotado».
 *  3. La oferta para otra persona no dice «quedan anotados sus datos» (todavía no los dio).
 *  4. Un texto que da por hecho un cupo sin reserva va al revisor aunque el modelo no marque afirmaCupoApartado.
 *  5. «Vigente hoy» de las promociones con el reloj del turno (el mismo día que ve el resto del turno).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { MOTIVO_CUPO_NUEVO_SIN_APARTAR, type MaterialRevisor, type PuertoRevisor } from '../src/cerebro/cerebro';
import type { PuertoConocimiento } from '../src/cerebro/catalogo';
import { hechosDelTurno } from '../src/cerebro/hechos';
import { textoOfrecer } from '../src/motor/agenda-ia';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { anunciaTraspaso, sinAnunciarTraspaso, TEXTO_SIN_EL_ANUNCIO, TEXTO_SIN_EL_ANUNCIO_SIN_NOTA } from '../src/turnos/sin-anunciar';
import { AHORA, conversacion, FRANJAS, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const PLAN_PREMIUM = 'Plan premium (tercio superior)';
const correcciones = (m: readonly { role: string; content?: unknown }[]) => m.filter((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema')).map((x) => String(x.content));

describe('1. el cupo nuevo que no se apartó no se da por apartado', () => {
  it('con el cupo de antes apartado y apartar_horario fallido: se corrige y no sale «te dejé apartado el nuevo cupo»', async () => {
    const conv = conversacion({ exigirDatos: true, iaConfirma: false });
    await conv.turno('quiero plan premium; soy Paula Gómez, cc 1099000101, 34 años', [
      herramienta(['registrar_datos', { nombres: 'Paula', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '1099000101', edad: 34 }], ['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
      fin('Tengo estos horarios: 1) … 2) … 3) …'),
    ]);
    const ap = await conv.turno('mañana a las 9, la 2', [herramienta(['apartar_horario', { opcion: 2, servicio: PLAN_PREMIUM, eligioElla: true }]), fin('Te dejé apartado el cupo; queda pendiente de confirmación del negocio.', { afirmaCupoApartado: true })]);
    assert.equal(ap.r!.escalar, true, 'la cita pasó al equipo');
    let vista: { role: string; content?: unknown }[] = [];
    // «la 7» no existe entre las que vio: apartar_horario responde ok: false y el cupo de antes sigue apartado.
    const t = await conv.turno('mejor la 7', [
      herramienta(['apartar_horario', { opcion: 7, servicio: PLAN_PREMIUM, eligioElla: true }]),
      fin('Te dejé apartado el nuevo cupo; queda pendiente de confirmación del negocio.', { afirmaCupoApartado: true }),
      (m) => {
        vista = m as typeof vista;
        return fin('Esa opción no está entre los horarios que te mostré; tu cupo de mañana a las 9:00 a. m. sigue apartado. ¿Quieres que te muestre otros?');
      },
    ]);
    assert.ok(correcciones(vista).some((c) => /apartar_horario no lo apartó en este turno/.test(c)), correcciones(vista).join('\n'));
    assert.ok(t.r!.flags.includes(`cerebro:verificacion=${MOTIVO_CUPO_NUEVO_SIN_APARTAR}`), t.r!.flags.join(' '));
    assert.doesNotMatch(t.r!.texto, /apartado el nuevo cupo/);
    assert.equal(conv.crm.llamadas.apartar.length, 1, 'no se apartó otro');
  });

  it('si apartar_horario sí aparta el nuevo, decirlo es correcto (sin corrección)', async () => {
    const conv = conversacion({ exigirDatos: true, iaConfirma: false });
    await conv.turno('quiero plan premium; soy Paula Gómez, cc 1099000101, 34 años', [
      herramienta(['registrar_datos', { nombres: 'Paula', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '1099000101', edad: 34 }], ['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
      fin('Tengo estos horarios: 1) … 2) … 3) …'),
    ]);
    const t = await conv.turno('la 1', [herramienta(['apartar_horario', { opcion: 1, servicio: PLAN_PREMIUM, eligioElla: true }]), fin('Te dejé apartado el cupo; queda pendiente de confirmación del negocio.', { afirmaCupoApartado: true })]);
    assert.ok(!t.r!.flags.some((f) => f.includes(MOTIVO_CUPO_NUEVO_SIN_APARTAR)), t.r!.flags.join(' '));
    assert.match(t.r!.texto, /apartado el cupo/);
  });
});

describe('2. sin nota ni traspaso, el anuncio quitado no deja «quedó anotado»', () => {
  it('sinAnunciarTraspaso: con lo que se le pasa si queda vacío; por defecto, el de siempre', () => {
    assert.equal(sinAnunciarTraspaso('Listo, ya te paso con una asesora.'), TEXTO_SIN_EL_ANUNCIO);
    assert.equal(sinAnunciarTraspaso('Listo, ya te paso con una asesora.', TEXTO_SIN_EL_ANUNCIO_SIN_NOTA), TEXTO_SIN_EL_ANUNCIO_SIN_NOTA);
    assert.ok(!anunciaTraspaso(TEXTO_SIN_EL_ANUNCIO_SIN_NOTA));
    assert.doesNotMatch(TEXTO_SIN_EL_ANUNCIO_SIN_NOTA, /anotad|equipo|asesora/);
  });

  it('en un turno: el modelo anuncia un traspaso sin hacerlo (dos veces) → sale la pregunta, nunca «quedó anotado»', async () => {
    const conv = conversacion();
    const t = await conv.turno('¿dónde quedan?', [fin('Ya te paso con una asesora.', { tema: 'otro' }), fin('Ya te paso con una asesora.', { tema: 'otro' }), fin('Ya te paso con una asesora.', { tema: 'otro' })]);
    assert.ok(!t.r!.escalar);
    assert.ok(!anunciaTraspaso(t.r!.texto), t.r!.texto);
    assert.doesNotMatch(t.r!.texto, /quedó anotado/, t.r!.texto);
  });
});

describe('3. la oferta para otra persona no afirma datos que no dio', () => {
  it('«Con el que elijas, queda anotado…», sin «quedan anotados sus datos» ni anunciar el traspaso', () => {
    const t = textoOfrecer(FRANJAS.slice(1, 4), AHORA, '¡Con gusto!', true);
    assert.match(t, /su asesoría/);
    assert.match(t, /Con el que elijas, queda anotado para terminar de agendarla con sus datos 🌸$/);
    assert.doesNotMatch(t, /quedan anotados sus datos/);
    assert.ok(!anunciaTraspaso(t), t);
    assert.doesNotMatch(textoOfrecer(FRANJAS.slice(1, 4), AHORA), /anotad/);
  });
});

describe('4. «te separo» sin reserva va al revisor aunque el modelo no lo marque', () => {
  function revisorQueCuenta() {
    const vistos: MaterialRevisor[] = [];
    const revisor: PuertoRevisor = {
      revisar: async (m: MaterialRevisor) => {
        vistos.push(m);
        return { ok: true };
      },
    };
    return { revisor, vistos };
  }

  it('«¡Listo! Te separo el viernes a las 9:00 a. m.» sin reserva y con afirmaCupoApartado false: el revisor lo juzga', async () => {
    const { revisor, vistos } = revisorQueCuenta();
    const conv = conversacion({ revisor });
    const t = await conv.turno('quiero una asesoría para plan premium', [fin('¡Listo! Te separo el viernes 13 de noviembre a las 9:00 a. m. para tu asesoría.')]);
    assert.equal(vistos.length, 1, t.r!.flags.join(' '));
    assert.ok(!t.r!.flags.includes('revisor:sin_riesgo'), t.r!.flags.join(' '));
  });

  it('una pregunta («¿te lo separo?») o un texto sin cupo no lo llevan al revisor', async () => {
    const { revisor, vistos } = revisorQueCuenta();
    const conv = conversacion({ revisor });
    const t = await conv.turno('¿dónde quedan?', [fin('Estamos en Centro, la ciudad. ¿Te muestro los horarios y te lo separo?', { tema: 'otro' })]);
    assert.equal(vistos.length, 0, t.r!.flags.join(' '));
    assert.ok(t.r!.flags.includes('revisor:sin_riesgo'), t.r!.flags.join(' '));
  });
});

describe('5. las promociones vigentes con el reloj del turno', () => {
  it('hechosDelTurno pasa su `ahora` a promociones() y a promocionesDe()', async () => {
    const vistos: (Date | undefined)[] = [];
    const conocimiento = {
      indice: async () => ({ fuente: 'crm', valor: [] }),
      datosNegocio: async () => ({ fuente: 'crm', valor: [] }),
      reglas: async () => ({ fuente: 'crm', valor: [] }),
      buscar: async () => ({ fuente: 'crm', valor: [] }),
      promociones: async (ahora?: Date) => {
        vistos.push(ahora);
        return { fuente: 'crm', valor: [] };
      },
      promocionesDe: async (_p: unknown, ahora?: Date) => {
        vistos.push(ahora);
        return [];
      },
    } as unknown as PuertoConocimiento;
    await hechosDelTurno({ mensajes: [], servicioActual: null, costoAsesoriaCop: 0, conocimiento, persona: { persona: { tipo: 'lead', id: 'x' } }, ahora: AHORA });
    assert.deepEqual(vistos, [AHORA, AHORA]);
  });
});
