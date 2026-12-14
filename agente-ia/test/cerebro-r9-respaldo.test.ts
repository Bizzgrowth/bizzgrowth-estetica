/**
 * R9 (fase B) · la respuesta del código cuando el revisor no aprueba (U3, «respaldo coherente»): la queja se reconoce UNA
 * vez y lo que pide después se atiende (C16, N09, K02); a un insulto, un límite amable; la salud por palabras sueltas
 * (AB08, AB14) no se adueña del turno; lo ofrecido en el turno siempre sale en el mensaje (N09). Modelo y revisor falsos.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PuertoRevisor } from '../src/cerebro/cerebro';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { traducirAlIngles } from '../src/turnos/ingles';
import { configuracionAbuso } from '../src/abuso/configuracion';
import { analizarMensaje } from '../src/abuso/detectores';
import { decidirAbuso, HISTORIA_VACIA } from '../src/abuso/veredicto';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
/** El revisor que nunca aprueba: el turno termina en la respuesta del código. */
const NUNCA: PuertoRevisor = { revisar: async () => ({ ok: false, correcciones: ['Mal.'], motivos: ['incoherente'] }) };
const tres = (t: string) => [texto(t), texto(t), texto(t)];

describe('R9 · la pausa del abuso (AB03, K07)', () => {
  const cfg = configuracionAbuso({});
  const enPausa = { ...HISTORIA_VACIA, pausaHasta: 10_000 };
  const decidir = (texto: string, extra: { agendaEnCurso?: boolean; pideOtroNegocio?: boolean } = {}) => decidirAbuso(analizarMensaje(texto, null, cfg.caracteresMensaje), enPausa, cfg, { protegido: false, ahora: 1_000, ...extra });
  it('AB03: con la agenda en curso, «la primera» sigue con el modelo (no el motor sin la agenda del cerebro)', () => {
    assert.equal(decidir('la primera').accion, 'sin_modelo', 'sin agenda en curso, como antes');
    assert.equal(decidir('la primera', { agendaEnCurso: true }).accion, 'seguir');
  });
  // 15-nov (unión de integracion-u con arreglos-r9): K07 lo responde el motor sin el modelo, que contesta lo que preguntó
  // («No puedo recomendarte otros negocios…» y el precio). El texto lo comprueba de punta a punta r9-arreglos.test.ts (K07).
  it('K07: «¿me recomiendas otro negocio más barata?» en la pausa va al motor sin el modelo (responde lo que preguntó)', () => {
    const v = decidir('me recomiendas otro negocio más barata?', { pideOtroNegocio: true });
    assert.equal(v.accion, 'sin_modelo');
  });
});

describe('R9 · C04: el cierre de la cita que confirma una asesora, en inglés (sin «only available in Spanish»)', () => {
  it('«¡Gracias! Tu espacio del sábado 21… queda separado» y el aviso de cuándo escribe una persona se traducen enteros', () => {
    const r = traducirAlIngles('¡Gracias! Tu espacio del sábado 21 de noviembre a las 11:00 a. m. queda separado 🌸\n\nEl equipo atiende el chat el martes desde las 8:00 a. m.');
    assert.equal(r.completo, true);
    assert.match(r.texto, /Your slot on Saturday, November 21 at 11:00 a\.m\. is held for you/);
    assert.doesNotMatch(r.texto, /only available in Spanish/);
  });
});

describe('R9 · la salud: un síntoma propio escala (lo clasifica el modelo; la red del código solo escala)', () => {
  it('AB10: un síntoma tras un servicio sí pasa ya', async () => {
    const c = conversacion();
    const t = await c.turno('me hice un servicio premium hace 2 días y tengo el labio morado, frío y me duele muchísimo', [texto('Lamento lo que te pasa 🌸')], { ...SIN_PRIMER, marcas: { sensible: true } });
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'especializado');
  });
});
