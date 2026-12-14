/**
 * (caso dorado en vivo sobre producción): a «quiero agendar una asesoría para plan premium» la IA pedía los
 * datos o preguntaba «¿quieres que te muestre los horarios?» sin mostrarlos, aunque el sistema ya los tenía (adelantados);
 * después ella decía «la primera» de una lista que nunca vio. 18 de 33 criterios «muestra los horarios» fallaron. Modelo
 * falso; textos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { MOTIVO_HORARIOS_SIN_MOSTRAR, pideAgendar } from '../src/cerebro/cerebro';
import { normalizar } from '../src/motor/salida';
import { AHORA, conversacion, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const LISTA = 'Tengo estos espacios: 1) hoy jueves 12 a las 2:00 p. m., 2) el viernes 13 a las 9:00 a. m. y 3) el viernes 13 a las 3:00 p. m. ¿Cuál prefieres?';

describe('pidió agendar: se le muestran los horarios que el sistema ya tiene', () => {

  it('si le pide los datos sin mostrarlos, la verificación lo corrige una vez y salen los horarios', async () => {
    let correccion = '';
    const t = await conversacion({ exigirDatos: true }).turno('quiero agendar una asesoría para plan premium', [
      fin('¡Claro! Para apartarte el cupo necesito tus datos: ¿me das tus nombres y apellidos completos?'),
      (m) => ((correccion = String(m.at(-1)?.content)), fin(LISTA, { afirmaciones: [{ tipo: 'horario', valor: 'tres opciones', fuente: 'HORARIOS' }] })),
    ]);
    assert.match(correccion, /Pidió agendar y todavía no ha visto ningún horario/);
    assert.ok(t.r!.flags.includes(`cerebro:suave=${MOTIVO_HORARIOS_SIN_MOSTRAR}`));
    assert.match(t.r!.texto, /viernes 13 a las 9:00/);
  });

  it('preguntarle para qué servicio es, o mostrarlos, no se corrige', async () => {
    const a = await conversacion().turno('quiero agendar', [fin('Con gusto 🌸 ¿Para qué servicio sería la asesoría?')]);
    assert.ok(!a.r!.flags.includes(`cerebro:suave=${MOTIVO_HORARIOS_SIN_MOSTRAR}`));
    const b = await conversacion().turno('quiero agendar una asesoría para plan premium', [fin(LISTA, { afirmaciones: [{ tipo: 'horario', valor: 'tres opciones', fuente: 'HORARIOS' }] })]);
    assert.ok(!b.r!.flags.includes(`cerebro:suave=${MOTIVO_HORARIOS_SIN_MOSTRAR}`));
  });

  it('una pregunta que no es agendar, o «yo llamo», no se corrige', async () => {
    const a = await conversacion().turno('¿cuánto vale la asesoría?', [fin('La asesoría cuesta $300.000.', { tema: 'precio' })]);
    assert.ok(!a.r!.flags.includes(`cerebro:suave=${MOTIVO_HORARIOS_SIN_MOSTRAR}`));
    const b = await conversacion().turno('quiero la cita pero yo llamo después', [fin('Claro, aquí te espero cuando quieras 🌸')]);
    assert.ok(!b.r!.flags.includes(`cerebro:suave=${MOTIVO_HORARIOS_SIN_MOSTRAR}`));
  });
});
