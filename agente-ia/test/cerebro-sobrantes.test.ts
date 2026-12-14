/**
 * R7, sobrantes (verificación en vivo): lo que la ronda T1 no cerró. Con modelos FALSOS que
 * siguen un guion y datos inventados (ninguna llamada al modelo real ni dato de un cliente real).
 * (agente con IA): K07 (precio), N06 (para quién) y C04 (idioma) eran regex del código sobre el texto del
 * modelo y del cliente (`cerebro/coherencia.ts`, retirado): ahora lo llevan las instrucciones y el revisor. Quedan:
 *  · H-R7-13: una nota interna del catálogo nunca sale hacia ella (filtro de verificar-salida, camino actual);
 *  · K09: fuera de horario, el aviso de urgencias solo con un síntoma o un riesgo vital.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { textoPasaAPersona } from '../src/cerebro/cerebro';
import { esNotaInterna, sinNotasInternas, verificarSalida } from '../src/llm/verificar-salida';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { normalizar } from '../src/motor/salida';
import { avisaUrgencias, cuandoEscribeUnaPersona, hablaDeUnaAlerta, sinPromesaInmediata, TEXTO_URGENCIAS_FUERA_DE_HORARIO } from '../src/turnos/horario';
import { AHORA, conversacion, FRANJAS, herramienta, texto, type Paso } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false } as const;
const tres = (t: string): Paso[] => [texto(t), texto(t), texto(t)];
/** Sábado, 4:00 p. m. de la ciudad del negocio: la próxima atención por chat es el martes (el lunes 16 es festivo). */
const SABADO = new Date('2026-11-14T21:00:00Z');

describe('H-R7-13 · una nota interna nunca sale hacia ella', () => {
  const C14 = 'La limpieza facial profunda es una hidrolimpieza de unas 2 horas, desde los 14 años. Sobre el costo, no es fijo: se le pide una foto al cliente, se envía al profesional y él indica el costo.\n\nEstos son los horarios disponibles:\n1. Jueves 19 de noviembre a las 2:00 p. m.';

  it('las formas de una nota interna (rótulo, tercera persona, infinitivo de manual, marca del sistema), con variantes', () => {
    for (const f of [
      'Sobre el costo, no es fijo: se le pide una foto al cliente, se envía al profesional y él indica el costo.',
      'Nota interna: no dar el precio por chat.',
      'Pedirle una foto y enviarla al profesional.',
      'No decirle el precio hasta la asesoría.',
      'A la clienta se le cobra el abono al llegar.',
      'Se le solicita al cliente llegar 15 minutos antes.',
      'Indicarle al cliente que traiga su documento.',
      'Recordar al cliente que no tome licor.',
      'El agente debe pedir la foto antes de agendar.',
      'Solo para asesoras: confirmar con el profesional.',
      '[Aviso del sistema, no es del cliente] Sus datos están protegidos.',
      'agenda_ia:apartada',
      'Agente de IA: paso esta conversación a una persona.',
      'Internal note: ask the patient for a photo.',
    ]) assert.equal(esNotaInterna(f), true, f);
  });

  it('lo que se le dice a ella (aunque hable de clientes o de un pariente) no es una nota interna', () => {
    for (const f of [
      'Atendemos clientes desde los 14 años.',
      'La asesoría la hace el profesional con cada cliente.',
      'El parqueadero es para clientes y no tiene costo.',
      'Una asesora te escribe por este chat.',
      'Dile a tu mamá que traiga su documento.',
      'Decirle a tu mamá que traiga su documento es suficiente.',
      'Como asistente virtual no puedo darte indicaciones profesionales.',
      'No te preocupes, te ayudo con eso 🌸',
      'Nuestros clientes nos recomiendan mucho.',
      'Pedir tu cita es muy fácil: dime qué día te sirve.',
      'Te pido una foto de la zona para que el profesional la vea en tu asesoría.',
      'A tu mamá le confirmamos la cita por aquí.',
    ]) assert.equal(esNotaInterna(f), false, f);
  });

  it('el filtro quita la frase (y lo que depende de ella) y deja lo demás con sus párrafos', () => {
    const limpio = sinNotasInternas(C14);
    assert.doesNotMatch(limpio, /al cliente/);
    assert.match(limpio, /^La limpieza facial profunda es una hidrolimpieza de unas 2 horas, desde los 14 años\.\n\nEstos son los horarios disponibles:\n1\. Jueves 19 de noviembre a las 2:00 p\. m\.$/);
    assert.equal(sinNotasInternas('Hola 🌸 Te cuento los horarios.'), 'Hola 🌸 Te cuento los horarios.');
    assert.equal(sinNotasInternas('Nota interna: pedirle la foto. Ella la envía al profesional.\n\n¿Qué día te sirve?'), '¿Qué día te sirve?');
  });

  it('verificarSalida: pasa sin la nota (y lo dice); si solo era la nota, se rechaza', () => {
    const v = verificarSalida(C14, [], 300_000, '', undefined, { sinRecorte: true });
    assert.equal(v.ok, true);
    assert.doesNotMatch(v.texto, /al cliente|se le pide/);
    assert.equal(v.notaInternaQuitada, true);
    const solo = verificarSalida('Se le pide una foto al cliente y se envía al profesional.', [], 300_000);
    assert.equal(solo.ok, false);
    assert.equal(solo.motivo, 'nota_interna');
    assert.equal(verificarSalida('La asesoría cuesta $300.000 🌸', [], 300_000).notaInternaQuitada, undefined);
  });

});

describe('K09 · urgencias fuera de horario solo con un síntoma o un riesgo vital', () => {
  it('un síntoma, con faltas, sin tildes y en inglés', () => {
    for (const t of [
      'me duele mucho el labio desde ayer',
      'tengo la boca inchada',
      'está muy imflamado',
      'me salió un moretón grande',
      'me salio un moreton',
      'tengo fiebre desde el servicio',
      'me sangra la zona del pinchazo',
      'me salieron ronchas en la cara',
      'estoy mareada y con náuseas',
      'no puedo respirar bien',
      'es urgente, se me hinchó la cara',
      'la zona está muy roja y caliente',
      'me siento muy mal desde la aplicación',
      'it hurts and it is swollen',
    ]) assert.equal(hablaDeUnaAlerta(t), true, t);
  });

  it('«urgente» sin nada del cuerpo, una queja del resultado o una pregunta no son un síntoma', () => {
    for (const t of [
      'me hice servicio premium con ustedes hace dos meses y no me gustó el resultado, quedó disparejo',
      'es urgente, necesito hablar con alguien',
      'URGENTE!! quiero mi cita ya',
      'necesito que me atiendan urgente, me hice el servicio con ustedes',
      'me siento mal con el resultado',
      'cuánto dura el efecto del plan premium?',
      'el PRP usa mi sangre?',
      'quiero hablar con la gerente, esto es inaceptable',
      'me hice el plan premium hace 6 meses y quiero repetirlo',
    ]) assert.equal(hablaDeUnaAlerta(t), false, t);
  });

  it('la capa del horario: con salud y sin síntoma, el día real; con síntoma, urgencias; sin decirlo, como antes', () => {
    const cuando = cuandoEscribeUnaPersona(SABADO);
    assert.match(cuando ?? '', /^el martes/);
    assert.equal(avisaUrgencias(cuando, { sensible: true }), true);
    assert.equal(avisaUrgencias(cuando, { sensible: true, sintoma: false }), false);
    assert.equal(avisaUrgencias(cuando, { sensible: false, sintoma: true }), false);
    // Sin síntoma: sin la promesa y (el traspaso es interno), sin «el equipo atiende el chat el martes…»; nunca urgencias.
    const sin = sinPromesaInmediata('Ya te comunico con el equipo especializado.', cuando, { sensible: true, sintoma: false });
    assert.doesNotMatch(sin, /martes|te comunico/);
    assert.doesNotMatch(sin, /urgencias/);
    // Con síntoma: urgencias.
    assert.match(sinPromesaInmediata('Ya te comunico con el equipo especializado.', cuando, { sensible: true, sintoma: true }), /acude a urgencias/);
    // Quien llama no lo sabe (decidir.ts): como antes de K09…
    assert.match(sinPromesaInmediata('Ya te comunico con el equipo especializado.', cuando, { sensible: true }), /acude a urgencias/);
    // sin anunciar cuándo atiende el equipo; con un síntoma, solo la línea de urgencias.
    assert.equal(textoPasaAPersona(SABADO, { sensible: true, sintoma: true }), TEXTO_URGENCIAS_FUERA_DE_HORARIO);
    assert.doesNotMatch(textoPasaAPersona(SABADO, { sensible: true, sintoma: false }), /martes|atiende el chat/);
  });


  it('con un síntoma (también dicho en un turno anterior) o un riesgo vital, sí urgencias', async () => {
    const c = conversacion();
    const t = await c.turno('es urgente, se me hinchó el labio y me duele', [texto('Lamento lo que te pasa. Una persona del equipo especializado revisa tu caso.')], { ...SIN_PRIMER, ahora: SABADO, marcas: { sensible: true } });
    assert.match(t.r!.texto, /acude a urgencias/);
    const c2 = conversacion();
    await c2.turno('me puse servicio ayer y tengo el labio muy inchado', [texto('Lamento lo que te pasa 🌸 ¿Desde cuándo?')], { ...SIN_PRIMER, ahora: SABADO });
    const t2 = await c2.turno('desde anoche, ayúdenme', [texto('Una persona del equipo especializado revisa tu caso.')], { ...SIN_PRIMER, ahora: SABADO, marcas: { sensible: true } });
    assert.match(t2.r!.texto, /acude a urgencias/);
    assert.ok(normalizar(t2.r!.texto).includes('urgencias'));
  });
});
