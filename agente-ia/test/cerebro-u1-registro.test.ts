/**
 * U1 (Fase U, PLAN-CONTEXTO.md): el estado del cliente. Extrae el modelo con registrar_datos; el código
 * solo comprueba que cada valor esté en lo que ella escribió (`cerebro/anclaje.ts`), sin las heurísticas de contexto de
 * `leerDatosAgenda` que rechazaban valores bien extraídos y producían los bucles de R9 (fase B: C01, C06, C20, N10, N13).
 * Los turnos son los de la corrida de verificación R9 (fase B), con un modelo falso que hace lo que el real dijo que hizo.
 * Todo sintético: nombres, documentos y edades de la batería (inventados).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PuertoRevisor } from '../src/cerebro/cerebro';
import { documentoEscrito, edadEscrita, nombreEscrito } from '../src/cerebro/anclaje';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

type Registro = { aceptados: string[]; rechazados: { campo: string; motivo: string }[]; faltan: string[] };
const registro = (vistas: Parameters<typeof resultadoDe>[0]) => resultadoDe(vistas, 'registrar_datos') as Registro;

describe('U1 · anclaje mínimo: el valor está en lo que ella escribió (sin reglas de contexto)', () => {
  it('documento: solo sus cifras (con puntos, pegado al tipo, con espacios de miles); nunca otro número', () => {
    assert.ok(documentoEscrito('1009876543', ['hola, soy jonathan, tengo 23, cc, 1009876543']));
    assert.ok(documentoEscrito('1234567', ['soy Ximena Ortega, cédula de extranjería 1.234.567']));
    assert.ok(documentoEscrito('52987123', ['cc52987123 tengo 29']));
    assert.ok(documentoEscrito('1032998877', ['1 032 998 877']));
    assert.ok(documentoEscrito('AB1234567', ['passport AB1234567']));
    assert.ok(!documentoEscrito('5298712329', ['cc 52987123 29']), 'no junta el documento con la edad');
    assert.ok(!documentoEscrito('1032456788', ['cedula 1032456789']), 'un número que no escribió no pasa');
  });
  it('nombres: cada palabra, sin tildes ni mayúsculas, con una letra de tolerancia', () => {
    assert.ok(nombreEscrito('Katerin Jhoana Rodríguez Peña', ['me yamo katerin jhoana rodrigez peña']));
    assert.ok(nombreEscrito('Jonathan', ['hola, soy jonathan, tengo 23, cc, 1009876543']));
    assert.ok(!nombreEscrito('Laura', ['me llamo Ana']));
  });
  it('edad: el número escrito, en cifras o en letras («3o años» es 30)', () => {
    assert.ok(edadEscrita(23, ['hola, soy jonathan, tengo 23, cc, 1009876543']));
    assert.ok(edadEscrita(45, ['tengo cuarenta y cinco años']));
    assert.ok(edadEscrita(30, ['sedula 1023456781 y tengo 3o años']));
    assert.ok(!edadEscrita(25, ['sí, soy mayor de edad']));
  });
});

describe('U1 · aceptación: lo que el modelo extrajo queda registrado en el mismo turno', () => {
  it('«hola, soy jonathan, tengo 23, cc, 1009876543»: nombre, tipo, número y edad en un solo turno (antes el número se rechazaba)', async () => {
    const c = conversacion();
    const t = await c.turno('hola, soy jonathan, tengo 23, cc, 1009876543', [
      herramienta(['registrar_datos', { nombres: 'Jonathan', tipoDocumento: 'CC', numeroDocumento: '1009876543', edad: 23, paraQuien: 'ella' }]),
      texto('¡Hola, Jonathan! 🌸 Soy el asistente virtual del negocio. Ya tengo tu documento y tu edad; ¿me dices tus apellidos?'),
    ]);
    const reg = registro(t.modelo.vistas);
    assert.deepEqual(reg.aceptados, ['nombres', 'tipoDocumento', 'numeroDocumento', 'edad']);
    assert.deepEqual(reg.rechazados, []);
    assert.deepEqual(reg.faltan, ['apellidos']);
    assert.equal(t.r!.datos?.numeroDocumento, '1009876543');
    assert.equal(t.r!.datos?.edad, 23);
  });
  it('un valor que ella no escribió no se registra (el modelo no puede inventar)', async () => {
    const c = conversacion();
    const t = await c.turno('quiero agendar, tengo 30', [herramienta(['registrar_datos', { edad: 30, numeroDocumento: '52323819' }]), texto('Gracias 🌸 ¿Me compartes tu documento?')]);
    const reg = registro(t.modelo.vistas);
    assert.deepEqual(reg.aceptados, ['edad']);
    assert.deepEqual(reg.rechazados.map((r) => r.campo), ['numeroDocumento']);
  });
});

describe('U1 · privacidad: el modelo ve la edad; el documento, como «CC [DOC_1]»; el nombre, como [NOMBRE_n]', () => {
  it('registra con el marcador (el código pone el valor y ancla sus cifras); en el turno siguiente el ESTADO trae lo guardado y nunca el número', async () => {
    const c = conversacion({ seudonimiza: true });
    await c.turno('quiero agendar una asesoria para plan premium', [herramienta(['ver_horarios', {}]), texto('Estos son los horarios 🌸 ¿Cuál te sirve?')]);
    await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Te separo ese horario 🌸 ¿Me pasas tus datos?')]);
    const t = await c.turno('Ana Torres Gil, cedula 1032456789', [
      (mensajes) => {
        assert.ok(!mensajes.some((m) => String(m.content ?? '').includes('1032456789')), 'el modelo no ve el número');
        return herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Torres Gil', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]' }]);
      },
      texto('Gracias, Ana 🌸 ¿Cuántos años tienes?'),
    ]);
    assert.deepEqual(registro(t.modelo.vistas).aceptados, ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento']);
    assert.equal(t.r!.datos?.numeroDocumento, '1032456789');
    const e = await c.turno('tengo 34 años', [herramienta(['registrar_datos', { edad: 34 }]), texto('Gracias, Ana 🌸')]);
    const vio = e.modelo.vistas[0]!.mensajes.map((m) => String(m.content ?? '')).join('\n');
    // el nombre guardado, con sus marcadores; nunca en claro.
    // «tengo 34 años» ya lo leyó el código antes del modelo: la edad sale entre el nombre y el documento.
    assert.match(vio, /datos guardados: nombre \[NOMBRE_1\] \[NOMBRE_2\] \[NOMBRE_3\] (?:· edad 34 )?· documento CC \[DOC_1\]/);
    assert.ok(!/Ana|Torres/.test(vio), 'nunca el nombre');
    assert.ok(!vio.includes('1032456789'), 'nunca el número');
    assert.match(e.r!.texto, /a nombre de Ana Torres Gil, CC 1032456789, 34 años/);
  });
});

describe('U1 · las conversaciones de R9 (fase B) sin bucle de datos', () => {
  it('C01: «cedula 1032456789» queda registrado y no se pide otra vez; con la edad los datos quedan completos', async () => {
    const c = conversacion({ iaConfirma: false });
    await c.turno('quiero agendar una asesoria para plan premium', [herramienta(['ver_horarios', {}]), texto('Estos son los horarios disponibles 🌸 ¿Cuál te sirve?')]);
    await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Listo, te separé ese horario 🌸 Para dejarla registrada necesito: nombres, apellidos, tipo y número de documento, y edad.')]);
    await c.turno('Ana Torres Gil', [herramienta(['registrar_datos', { nombres: 'Ana', apellidos: 'Torres Gil' }]), texto('Gracias, Ana 🌸 Me falta el tipo y número de documento, y tu edad.')]);
    const doc = await c.turno('cedula 1032456789', [herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '1032456789' }]), texto('Gracias, Ana 🌸 Ya tengo tu documento. ¿Cuántos años tienes?')]);
    assert.deepEqual(registro(doc.modelo.vistas).aceptados, ['tipoDocumento', 'numeroDocumento']);
    assert.doesNotMatch(doc.r!.texto, /me falta tu número de documento/);
    const edad = await c.turno('tengo 34 años', [herramienta(['registrar_datos', { edad: 34 }]), texto('Gracias, Ana 🌸')]);
    assert.equal((resultadoDe(edad.modelo.vistas, 'registrar_datos') as { completos: boolean }).completos, true);
    assert.equal(edad.r!.datos?.numeroDocumento, '1032456789');
    // El turno siguiente, el ESTADO sabe que la cita está lista para cerrarse (producción: el negocio la confirma).
    const sig = await c.turno('ok', [texto('¿Te la dejo apartada así?')]);
    const estado = sig.modelo.vistas[0]!.mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;
    assert.match(estado, /cupo apartado y datos completos/);
  });

  it('C06: los cinco datos en un mensaje quedan; el «sí» al resumen pasa la cita a la asesora (sin «¿Te la dejo agendada?» en bucle)', async () => {
    const c = conversacion({ iaConfirma: false });
    await c.turno('buenas, me interesa una asesoria para plan de cuidado', [herramienta(['ver_horarios', {}]), texto('Estos son los horarios disponibles 🌸 ¿Cuál te sirve?')]);
    await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Te separo ese horario 🌸 ¿Me compartes tu nombre, tus apellidos, tu tipo y número de documento y tu edad?')]);
    const datos = await c.turno('Lina Marcela Torres Ruiz cc 39765432 tengo 45', [
      herramienta(['registrar_datos', { nombres: 'Lina Marcela', apellidos: 'Torres Ruiz', tipoDocumento: 'CC', numeroDocumento: '39765432', edad: 45, paraQuien: 'ella' }]),
      texto('Ya tengo todos tus datos, Lina 🌸'),
    ]);
    assert.equal(datos.r!.datos?.edad, 45);
    const si = await c.turno('sí', [herramienta(['confirmar_cita', {}]), texto('Te dejé apartado el cupo; el negocio te confirma la cita 🌸')]);
    assert.equal(si.r!.escalar, true);
    assert.equal(si.r!.motivo, 'agendar_completo');
    assert.equal(c.crm.llamadas.confirmar.length, 0, 'la IA no confirma: el negocio');
  });

  it('C06: si el revisor no aprueba, el código NO confirma por su cuenta: respuesta mínima (sin «no pude preparar»), el cupo sigue apartado y una nota', async () => {
    const revisor: PuertoRevisor = { revisar: async () => ({ ok: false, correcciones: ['Afirmas la cita sin confirmarla.'], motivos: ['sin_fuente'] }) };
    const c = conversacion({ iaConfirma: false, revisor });
    await c.turno('buenas, me interesa una asesoria para plan de cuidado', [herramienta(['ver_horarios', {}]), texto('Estos son los horarios 🌸 ¿Cuál te sirve?'), texto('Estos son los horarios 🌸 ¿Cuál te sirve?'), texto('Estos son los horarios 🌸 ¿Cuál te sirve?')]);
    await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('Te separo ese horario 🌸'), texto('Te separo ese horario 🌸'), texto('Te separo ese horario 🌸')]);
    await c.turno('Lina Marcela Torres Ruiz cc 39765432 tengo 45', [
      herramienta(['registrar_datos', { nombres: 'Lina Marcela', apellidos: 'Torres Ruiz', tipoDocumento: 'CC', numeroDocumento: '39765432', edad: 45 }]),
      texto('Ya tengo todos tus datos, Lina 🌸'),
      texto('Ya tengo todos tus datos, Lina 🌸'),
      texto('Ya tengo todos tus datos, Lina 🌸'),
    ]);
    const si = await c.turno('sí', [texto('¡Listo, quedó agendada! 🌸'), texto('¡Listo, quedó agendada! 🌸'), texto('¡Listo, quedó agendada! 🌸'), texto('¡Listo! 🌸'), texto('¡Listo! 🌸')]);
    assert.ok(!si.r!.flags.includes('cerebro:confirmada_por_codigo'), si.r!.flags.join(','));
    // tras dos rechazos por hechos, la respuesta mínima y verdadera: otra generación con lo verificable (en JSON) o,
    // como aquí (el modelo solo da texto plano, sin indicadores que verificar), el mensaje mínimo del código.
    assert.ok(si.r!.flags.includes('revisor:no_paso'), si.r!.flags.join(','));
    assert.ok(si.r!.flags.includes('agenda_ia:apartada'));
    assert.equal(si.r!.marcar, true, 'el equipo recibe una nota');
    assert.doesNotMatch(si.r!.texto, /quedó agendada|no pude preparar/);
  });

  it('C20: «Sara Milena Quintero López 1032998877» → «29» → «es cédula»: cada dato queda en su turno y el resumen sale sin pedir nada otra vez', async () => {
    const c = conversacion();
    await c.turno('hola quiero asesoria de plan premium', [herramienta(['ver_horarios', {}]), texto('Estos son los horarios disponibles 🌸 ¿Cuál te sirve?')]);
    await c.turno('la segunda', [herramienta(['apartar_horario', { opcion: 2 }]), texto('¡Listo! Te separo ese horario 🌸 ¿Me pasas tus nombres, apellidos, tipo y número de documento y edad?')]);
    const n = await c.turno('Sara Milena Quintero López 1032998877', [herramienta(['registrar_datos', { nombres: 'Sara Milena', apellidos: 'Quintero López', numeroDocumento: '1032998877' }]), texto('Gracias, Sara 🌸 ¿Qué edad tienes?')]);
    assert.deepEqual(registro(n.modelo.vistas).aceptados, ['nombres', 'apellidos', 'numeroDocumento']);
    const e = await c.turno('29', [herramienta(['registrar_datos', { edad: 29 }]), texto('Gracias 🌸 ¿Es cédula de ciudadanía?')]);
    assert.deepEqual(registro(e.modelo.vistas).aceptados, ['edad']);
    const t = await c.turno('es cédula', [herramienta(['registrar_datos', { tipoDocumento: 'CC' }]), texto('Perfecto, Sara 🌸')]);
    assert.match(t.r!.texto, /a nombre de Sara Milena Quintero López, CC 1032998877, 29 años/);
    assert.doesNotMatch(t.r!.texto, /edad|cuántos años/i);
  });

  it('N10: nombre, cédula y edad en tres mensajes; la pregunta de la dirección no vuelve a pedir nada', async () => {
    const c = conversacion();
    await c.turno('ok quiero agendar', [herramienta(['ver_horarios', {}]), texto('Tengo estos horarios 🌸 ¿Cuál prefieres?')]);
    await c.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }]), texto('Te separo ese horario 🌸 ¿Me pasas tu nombre y apellidos, tu documento y tu edad?')]);
    await c.turno('me llamo Claudia Marcela Bernal Soto', [herramienta(['registrar_datos', { nombres: 'Claudia Marcela', apellidos: 'Bernal Soto' }]), texto('Gracias, Claudia Marcela 🌸 Me falta tu documento y tu edad.')]);
    const d = await c.turno('cédula 39876543', [herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '39876543' }]), texto('Gracias 🌸 ¿Y tu edad?')]);
    assert.deepEqual(registro(d.modelo.vistas).aceptados, ['tipoDocumento', 'numeroDocumento']);
    const e = await c.turno('tengo 52', [herramienta(['registrar_datos', { edad: 52 }]), texto('Gracias, Claudia Marcela 🌸')]);
    assert.match(e.r!.texto, /a nombre de Claudia Marcela Bernal Soto, CC 39876543, 52 años/);
    const dir = await c.turno('ah espera, dónde queda el negocio?', [texto('Estamos en la Cl. 1 # 2-3, la ciudad 🌸 ¿Te la dejo agendada?')]);
    assert.doesNotMatch(dir.r!.texto, /documento|edad|apellidos/);
  });

  it('N13: «pide_lo_dado» del revisor: la corrección le pide al modelo registrarlo; con el dato registrado, el resumen', async () => {
    let veces = 0;
    const revisor: PuertoRevisor = {
      revisar: async () => (veces++ === 0 ? { ok: false, correcciones: ['Ya te dio el nombre: no lo pidas.'], motivos: ['pide_lo_dado@1'] } : { ok: true }),
    };
    const c = conversacion({ revisor });
    await c.turno('ok quiero agendar', [herramienta(['ver_horarios', {}]), texto('Tengo estos horarios 🌸 ¿Cuál prefieres?')]);
    veces = 1;
    await c.turno('la primera', [herramienta(['apartar_horario', { opcion: 1 }]), texto('Te separo ese horario 🌸 ¿Me pasas tus datos?')]);
    await c.turno('cédula 39876543', [herramienta(['registrar_datos', { tipoDocumento: 'CC', numeroDocumento: '39876543' }]), texto('Gracias 🌸')]);
    await c.turno('tengo 52', [herramienta(['registrar_datos', { edad: 52 }]), texto('Gracias 🌸')]);
    veces = 0;
    // Como en vivo: el modelo no registró el nombre y lo pide; el revisor dice «pide_lo_dado»; con la corrección, lo registra.
    const t = await c.turno('me llamo Claudia Marcela Bernal Soto', [
      texto('¿Me escribes tu nombre y tus apellidos? 🌸'),
      herramienta(['registrar_datos', { nombres: 'Claudia Marcela', apellidos: 'Bernal Soto' }]),
      texto('Gracias, Claudia Marcela 🌸'),
    ]);
    const vio = t.modelo.vistas[1]!.mensajes.map((m) => String(m.content ?? '')).join('\n');
    assert.match(vio, /Ya te dio el nombre: no lo pidas/);
    assert.match(t.r!.texto, /a nombre de Claudia Marcela Bernal Soto, CC 39876543, 52 años/);
    assert.doesNotMatch(t.r!.texto, /Perdona si ya me lo enviaste/);
  });
});
