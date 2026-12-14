/**
 * (reuniones con el negocio del 18 y; lista única de pedidos, filas 29, 41, 43 y 50). Casos inventados;
 * modelo falso y datos sintéticos:
 * 1. Protocolos de riesgo: la crisis (también dicha a medias) y la amenaza de demanda pasan a una persona con nota
 * URGENTE y, por defecto, la IA sigue atendiendo (cambio de: «la IA no se calla…
 *     notifica, pero continúa»). Con «Después, sigue atendiendo» en No en el protocolo (lo cambia el negocio en el panel y
 *     publica, sin código), la IA deja de responder en esa conversación (`ia-apagada` al pasarla; «Que siga la IA» la devuelve).
 *  2. El nombre propio de la asistente («Clara»), desde Comportamiento, sin dejar de decir que es la asistente virtual.
 *     Y «tu representante legal o tutor legal».
 *  3. El resumen del caso en la ficha del CRM al cerrar cada tramo, sin datos personales.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { IA_POR_DEFECTO, validarSeccionIa } from '../src/comun/contratos';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { CONFIGURACION_IA_POR_DEFECTO, leerConfiguracionIa, protocoloDetieneIa, type ConfiguracionIaEfectiva } from '../src/nucleo/config-ia';
import { armarPrompt, lineaDeIdentidad } from '../src/cerebro/instrucciones';
import { guardarResumenCaso, huellaResumenCaso, resumenCasoLimpio } from '../src/cerebro/resumen-caso';
import { leerRespuestaEstructurada } from '../src/cerebro/afirmaciones';
import { conIaDetenida } from '../src/turnos/casos-turno';
import { decidir, ETIQUETA_IA_APAGADA, etiquetasDelPaso, FLAG_IA_DETENIDA, notaDeEscalado, type EstadoConversacion } from '../src/turnos/decidir';
import { conIdentificacion, conIdentificacionDelPrimero, seIdentifica } from '../src/turnos/identificacion';
import { suplantaHumano } from '../src/llm/verificar-salida';
import { serviciosPorDefecto } from '../src/cerebro/servicios';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const json = (x: object) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, tema: 'otro', riesgo: 'ninguno', ...x }));
const conNombre = (nombre: string | null): ConfiguracionIaEfectiva => ({ ...CONFIGURACION_IA_POR_DEFECTO, version: 7, comportamiento: { ...CONFIGURACION_IA_POR_DEFECTO.comportamiento, nombreAsistente: nombre } });

describe('1. protocolos de riesgo: avisan a una persona y la IA sigue (salvo que el negocio diga que no)', () => {

  it('lo que dice el CRM manda: `detieneIa` por protocolo; un CRM anterior (sin el campo) deja el valor por defecto', () => {
    const conCampo = leerConfiguracionIa({ herramientas: { servicios: [{ clave: 'crisis', nombre: 'Crisis', detieneIa: false }, { clave: 'amenaza-legal', nombre: 'Demanda', detieneIa: true }] } });
    assert.deepEqual(conCampo.protocolosQueDetienen, ['amenaza-legal']);
    assert.equal(protocoloDetieneIa(conCampo, 'crisis'), false);
    const anterior = leerConfiguracionIa({ herramientas: { servicios: [{ clave: 'crisis', nombre: 'Crisis' }] } });
    assert.equal(anterior.protocolosQueDetienen, undefined);
    assert.equal(protocoloDetieneIa(anterior, 'crisis'), false, 'sin el campo, IA_POR_DEFECTO: sigue atendiendo');
  });

  it('el riesgo vital (red del motor o modelo) pasa sin `ia-apagada` por defecto; con la crisis en «No», con ella y la nota dice cómo devolverla', () => {
    // Por defecto (y con un CRM que no detiene ninguno): pasa a una persona con su etiqueta y la IA sigue.
    for (const config of [null, { protocolosQueDetienen: [] }]) {
      const sigue = conIaDetenida('riesgo_vital', ['riesgo_vital'], config);
      assert.ok(!sigue.includes(FLAG_IA_DETENIDA));
      assert.ok(!etiquetasDelPaso('riesgo_vital', sigue).includes(ETIQUETA_IA_APAGADA));
      assert.ok(etiquetasDelPaso('riesgo_vital', sigue).includes('riesgo-vital'));
    }
    // El negocio puso «Después, sigue atendiendo» en No en «Crisis o riesgo vital» (`detieneIa` del CRM).
    const f = conIaDetenida('riesgo_vital', ['riesgo_vital'], { protocolosQueDetienen: ['crisis'] });
    assert.ok(f.includes(FLAG_IA_DETENIDA));
    assert.ok(etiquetasDelPaso('riesgo_vital', f).includes(ETIQUETA_IA_APAGADA));
    assert.ok(etiquetasDelPaso('riesgo_vital', f).includes('riesgo-vital'));
    assert.match(notaDeEscalado('riesgo_vital', null, f), /la IA dejó de responder en esta conversación.*«La IA continúa»/);
    // Otro motivo no se toca aquí (lo pone su protocolo al aplicarse).
    assert.ok(!conIaDetenida('especializado', [], null).includes(FLAG_IA_DETENIDA));
  });

  it('con `ia-apagada`, el mensaje siguiente no recibe respuesta; un nuevo riesgo vital sigue llegando al equipo, sin texto', () => {
    const escalada: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
    const d = decidir('gracias, ¿y cuánto vale la asesoría?', 'pending', escalada, null, [], { iaApagada: true });
    assert.equal(d.respuesta, null);
    assert.equal(d.escalar, false);
    const vital = decidir('me quiero morir', 'pending', escalada, null, [], { iaApagada: true });
    assert.equal(vital.respuesta, null);
    assert.equal(vital.escalar, true);
    assert.equal(vital.motivo, 'riesgo_vital');
  });

  it('el prompt pide leer la crisis dicha a medias, con la conversación, y ante la duda tratarla como crisis', () => {
    const p = armarPrompt({ costoAsesoriaCop: 300_000 }).texto;
    assert.match(p, /también a medias: «ya ni sé para qué sigo»/);
    assert.match(p, /léelo con la conversación y, ante la duda, es crisis/);
    // el traspaso es interno; ya no se le dice que se avisó a una persona.
    assert.doesNotMatch(p, /dile que ya le avisaste a una persona del equipo/);
  });

  it('crisis dicha a medias que el modelo clasifica: 123 y Línea 106, traspaso URGENTE y, por defecto, la IA la sigue acompañando', async () => {
    const c = conversacion();
    const t = await c.turno('ya ni sé para qué sigo, la verdad', [json({ texto: 'Siento mucho que estés pasando por esto 🤍', riesgo: 'crisis' })], { primerMensaje: false });
    assert.ok(t.r);
    assert.match(t.r.texto, /\b123\b/);
    assert.match(t.r.texto, /Línea 106/);
    // la línea de ayuda sí; el traspaso (interno) no se le anuncia.
    assert.doesNotMatch(t.r.texto, /persona del equipo/);
    assert.doesNotMatch(t.r.texto, /sigue esta conversación/, 'no le dice que la IA se va');
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, 'riesgo_vital');
    assert.match(t.r.nota!, /URGENTE.*la IA la sigue acompañando/);
    assert.doesNotMatch(t.r.nota!, /la IA deja de responder/);
    // Lo que hace casos-turno al pasarla: sin ia-apagada.
    assert.ok(!etiquetasDelPaso(t.r.motivo, conIaDetenida(t.r.motivo, t.r.flags, null)).includes(ETIQUETA_IA_APAGADA));
  });

  // el código ya no le suma «una persona del equipo te acompaña»: el traspaso es interno.
  it('si el modelo ya dio el 123, el código no le suma ningún aviso de traspaso, tampoco con la IA detenida', async () => {
    const respuesta = json({ texto: 'Gracias por contármelo 🤍 Si estás en peligro ahora, llama al 123 o a la Línea 106.', riesgo: 'crisis' });
    const t = await conversacion().turno('quisiera desaparecer', [respuesta], { primerMensaje: false });
    assert.match(t.r!.texto, /Línea 106\.$/);
    assert.doesNotMatch(t.r!.texto, /persona del equipo/);
    assert.equal(t.r!.escalar, true);
    // Con la crisis en «No» (la IA calla), el aviso es otro: la conversación sigue con una persona.
    const config: ConfiguracionIaEfectiva = { ...CONFIGURACION_IA_POR_DEFECTO, version: 4, protocolosQueDetienen: ['crisis'] };
    const t2 = await conversacion().turno('quisiera desaparecer', [respuesta], { primerMensaje: false, configuracionIa: config });
    assert.doesNotMatch(t2.r!.texto, /persona del equipo/);
    assert.equal(t2.r!.escalar, true);
  });

  it('con la crisis en «Sigue atendiendo: No» (configuración del CRM, sin código), la nota dice que la IA deja de responder y va `ia-apagada`', async () => {
    const config: ConfiguracionIaEfectiva = { ...CONFIGURACION_IA_POR_DEFECTO, version: 4, protocolosQueDetienen: ['crisis'] };
    const t = await conversacion().turno('ya ni sé para qué sigo, la verdad', [json({ texto: 'Siento mucho que estés pasando por esto 🤍', riesgo: 'crisis' })], { primerMensaje: false, configuracionIa: config });
    assert.match(t.r!.nota!, /URGENTE.*la IA deja de responder en esta conversación/);
    assert.ok(etiquetasDelPaso(t.r!.motivo, conIaDetenida(t.r!.motivo, t.r!.flags, config)).includes(ETIQUETA_IA_APAGADA));
  });

  it('amenaza de demanda: el modelo aplica el protocolo, pasa a una persona sin pedir datos y, por defecto, la IA sigue', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('si no me devuelven la plata los voy a demandar, ya hablé con mi abogado', [
      herramienta(['aplicar_servicio', { clave: 'amenaza-legal', resumen: 'Dice que demandará si no le devuelven el dinero.' }]),
      json({ texto: 'Entiendo la molestia. Ya le avisé a una persona del equipo del negocio para que revise tu caso.', tema: 'queja' }),
    ], { primerMensaje: false });
    const r = resultadoDe(t.modelo.vistas, 'aplicar_servicio') as { ok: boolean; hecho: string; nota: string; queHace: string };
    assert.equal(r.ok, true);
    assert.doesNotMatch(r.hecho, /ya no respondes/);
    assert.match(r.nota, /La conversación sigue contigo/);
    assert.doesNotMatch(r.nota, /último mensaje|por pagado/);
    assert.match(r.queHace, /no admitas ni niegues responsabilidad y no le ofrezcas nada/);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'servicio:amenaza-legal');
    assert.ok(!t.r!.flags.includes(FLAG_IA_DETENIDA));
    const etiquetas = etiquetasDelPaso(t.r!.motivo, t.r!.flags);
    assert.ok(!etiquetas.includes(ETIQUETA_IA_APAGADA));
    assert.ok(etiquetas.includes('riesgo-legal'));
  });

  it('amenaza de demanda con «Sigue atendiendo: No» en el CRM (el negocio lo cambió): la IA queda detenida, sin código', async () => {
    const legal = serviciosPorDefecto().find((p) => p.clave === 'amenaza-legal')!;
    const crm = Object.assign(crmFalso(), {
      async iaServicio(clave: string) {
        return clave === 'amenaza-legal' ? { ...legal, sigueAtendiendo: false, editado: true } : null;
      },
    });
    const c = conversacion({ crm, exigirDatos: true });
    const t = await c.turno('si no me devuelven la plata los voy a demandar, ya hablé con mi abogado', [
      herramienta(['aplicar_servicio', { clave: 'amenaza-legal', resumen: 'Dice que demandará si no le devuelven el dinero.' }]),
      json({ texto: 'Entiendo la molestia. Tu caso lo revisa una persona del equipo del negocio.', tema: 'queja' }),
    ], { primerMensaje: false });
    const r = resultadoDe(t.modelo.vistas, 'aplicar_servicio') as { ok: boolean; hecho: string; nota: string };
    assert.equal(r.ok, true);
    assert.match(r.hecho, /ya no respondes en esta conversación/);
    assert.match(r.nota, /último mensaje/);
    assert.equal(t.r!.motivo, 'servicio:amenaza-legal');
    assert.ok(t.r!.flags.includes(FLAG_IA_DETENIDA));
    const etiquetas = etiquetasDelPaso(t.r!.motivo, t.r!.flags);
    assert.ok(etiquetas.includes(ETIQUETA_IA_APAGADA));
    assert.ok(etiquetas.includes('riesgo-legal'));
    assert.match(notaDeEscalado(t.r!.motivo, null, t.r!.flags), /«La IA continúa»/);
  });

  it('un protocolo que pasa a una persona y sigue atendiendo (el comprobante) no detiene a la IA', () => {
    const pago = IA_POR_DEFECTO.elementos.servicio.find((p) => p.clave === 'comprobante-pago')!.datos;
    assert.equal(pago.pasaAPersona && !pago.sigueAtendiendo, false);
    assert.equal(protocoloDetieneIa(null, 'comprobante-pago'), false);
  });
});

describe('2. el nombre de la asistente y «tu representante legal»', () => {
  it('el CRM valida el nombre: letras, de 2 a 30, sin cargos', () => {
    assert.deepEqual(validarSeccionIa('comportamiento', { nombreAsistente: '  Clara ' }), { detalles: [], valor: { ...validarSeccionIa('comportamiento', {}).valor, nombreAsistente: 'Clara' } });
    assert.equal(validarSeccionIa('comportamiento', { nombreAsistente: 'María José' }).detalles.length, 0);
    for (const malo of ['Profesional Clara', 'Clara la asesora', 'Clara2', 'L', 'Persona real']) {
      assert.ok(validarSeccionIa('comportamiento', { nombreAsistente: malo }).detalles.some((d) => d.campo === 'nombreAsistente'), malo);
    }
    assert.equal(validarSeccionIa('comportamiento', { nombreAsistente: null }).valor!.nombreAsistente, undefined, 'sin nombre, el campo no va');
    assert.equal(IA_POR_DEFECTO.comportamiento.nombreAsistente, undefined, 'sin nombre fijo en el código');
  });

  it('sin nombre, la identidad de siempre; con nombre, se presenta con él y sigue siendo la asistente virtual', () => {
    assert.match(lineaDeIdentidad(null), /^Eres un asistente virtual de .*no lo niegues ni uses nombre de persona\.$/);
    const l = lineaDeIdentidad('Clara');
    assert.match(l, /^Te llamas Clara y eres la asistente virtual de /);
    assert.match(l, /nunca lo niegues/);
    assert.match(armarPrompt({ costoAsesoriaCop: 300_000, config: conNombre('Clara') }).texto, /Te llamas Clara/);
    assert.doesNotMatch(armarPrompt({ costoAsesoriaCop: 300_000, config: conNombre(null) }).texto, /Te llamas/);
  });

  it('la identificación del primer mensaje lleva el nombre y sigue diciendo «asistente virtual»', () => {
    const conSaludo = conIdentificacion('¡Hola! 🌸 ¿En qué te ayudo?', { nombre: 'Clara' });
    assert.equal(conSaludo, '¡Hola! Soy Clara, asistente virtual de Negocio Ejemplo. 🌸 ¿En qué te ayudo?');
    assert.ok(seIdentifica(conSaludo));
    const sinSaludo = conIdentificacion('La asesoría cuesta $300.000.', { nombre: 'Clara' });
    assert.match(sinSaludo, /^Este chat lo atiende Clara, asistente virtual de /);
    assert.match(conIdentificacion('Hello! How can I help?', { nombre: 'Clara', idioma: 'en' }), /I'm Clara, the virtual assistant of Negocio Ejemplo\./);
    // Sin nombre, la de siempre; el texto propio del CRM manda sobre el nombre.
    assert.match(conIdentificacion('¡Hola! ¿En qué te ayudo?'), /Soy el asistente virtual de Negocio Ejemplo\./);
    assert.match(conIdentificacion('¡Hola! ¿En qué te ayudo?', { nombre: 'Clara', delCrm: 'Te atiende la inteligencia artificial del negocio.' }), /inteligencia artificial/);
  });

  it('la identificación dice el nombre del negocio y, tras «Hola,», va pegada al saludo (no a mitad del párrafo)', () => {
    assert.equal(conIdentificacion('¡Hola! ¿En qué te ayudo?', { nombre: 'Alma', negocio: 'Serena Spa' }), '¡Hola! Soy Alma, asistente virtual de Serena Spa. ¿En qué te ayudo?');
    assert.equal(
      conIdentificacion('Hola, el masaje relajante vale $150.000 y dura 60 minutos. También hay paquete de 4 sesiones.', { nombre: 'Alma', negocio: 'Serena Spa' }),
      'Hola, soy Alma, asistente virtual de Serena Spa. El masaje relajante vale $150.000 y dura 60 minutos. También hay paquete de 4 sesiones.',
    );
    assert.equal(conIdentificacion('Buenas tardes, ¿en qué le ayudo?', { negocio: 'Restrepo Contadores' }), 'Buenas tardes, soy el asistente virtual de Restrepo Contadores. ¿En qué le ayudo?');
    assert.equal(conIdentificacion('Hello, how can I help?', { nombre: 'Lina', negocio: 'Calzado Rivera', idioma: 'en' }), "Hello, I'm Lina, the virtual assistant of Calzado Rivera. How can I help?");
    // El texto propio del CRM no se parte: va detrás, como siempre.
    assert.equal(conIdentificacion('Hola, ¿en qué te ayudo?', { delCrm: 'Te atiende la IA de Serena Spa.' }), 'Hola, ¿en qué te ayudo? Te atiende la IA de Serena Spa.');
    assert.match(lineaDeIdentidad('Lina', 'Calzado Rivera'), /preséntate como Lina, asistente virtual de Calzado Rivera;/);
    const d = conIdentificacionDelPrimero({ respuesta: '¡Hola! ¿Qué buscas?', motivo: null, flags: [] as string[] }, true, 'es', null, 'Lina', 'Calzado Rivera');
    assert.equal(d.respuesta, '¡Hola! Soy Lina, asistente virtual de Calzado Rivera. ¿Qué buscas?');
  });

  it('en el cerebro: el primer mensaje con el nombre publicado se presenta como Clara, asistente virtual', async () => {
    const c = conversacion();
    const t = await c.turno('hola', [(m) => {
      assert.match(m.find((x) => x.role === 'system')!.content!, /Te llamas Clara/);
      return json({ texto: '¡Hola! 🌸 ¿En qué te puedo ayudar?', tema: 'informacion' });
    }], { configuracionIa: conNombre('Clara') });
    assert.match(t.r!.texto, /Soy Clara, asistente virtual de Negocio Ejemplo\./);
  });

  it('la verificación del camino anterior sigue rechazando hacerse pasar por una persona (no cambia)', () => {
    assert.equal(suplantaHumano('Soy Laura, asesora del negocio'), true);
    assert.equal(suplantaHumano('Soy el asistente virtual del negocio'), false);
  });
});

describe('3. el resumen del caso en la ficha, al cerrar cada tramo', () => {
  it('se limpia: sin marcadores ni datos que parezcan un documento, un teléfono o un correo; con tope', () => {
    assert.equal(resumenCasoLimpio('[NOMBRE_1] busca asesoría de plan personalizado; se le ofrecieron cupos del martes.'), 'busca asesoría de plan personalizado; se le ofrecieron cupos del martes.');
    assert.equal(resumenCasoLimpio('Busca plan premium; su cédula es 52323819.'), null);
    assert.equal(resumenCasoLimpio('Escribir a ana@correo.com por el plan premium.'), null);
    assert.equal(resumenCasoLimpio('corto'), null);
    assert.equal(resumenCasoLimpio(42), null);
    assert.equal(resumenCasoLimpio('a'.repeat(900))!.length, 600);
  });

  it('el modelo lo deja en su JSON y se lee; la petición le dice qué va y qué no', () => {
    const r = leerRespuestaEstructurada(JSON.stringify({ texto: 'Hola', afirmaciones: [], resumenCaso: 'Busca servicio mensual; se le explicó la asesoría.' }));
    assert.equal(r!.resumenCaso, 'Busca servicio mensual; se le explicó la asesoría.');
    assert.equal(leerRespuestaEstructurada(JSON.stringify({ texto: 'Hola', afirmaciones: [] }))!.resumenCaso, undefined);
  });

  it('en el cerebro: se escribe en la ficha (campo resumenCaso, fuente agente) solo si cambió; con un mensaje pide el formato', async () => {
    const escritos: { persona: unknown; campos: { campo: string; valor: string; fuente: string }[] }[] = [];
    const crm = { ...crmFalso(), async actualizarFichaIa(p: unknown) {
      escritos.push(p as (typeof escritos)[number]);
      return { campos: {}, faltan: { apartar: [], traspaso: [] }, rechazados: [] };
    } };
    const c = conversacion({ crm });
    const resumen = 'Busca asesoría para servicio mensual en axilas; se le explicó el valor de la asesoría y quedó pensándolo.';
    const t1 = await c.turno('hola, ¿cuánto cuesta la asesoría para plan mensual?', [(m) => {
      assert.match(m.filter((x) => x.role === 'system').map((x) => x.content).join('\n'), /"resumenCaso": el caso vigente para el equipo/);
      return json({ texto: '¡Hola! La asesoría cuesta $300.000 🌸', tema: 'precio', resumenCaso: `[NOMBRE_1] ${resumen}` });
    }]);
    assert.ok(t1.r!.flags.includes('cerebro:resumen_caso'));
    assert.equal(escritos.length, 1);
    assert.deepEqual(escritos[0]!.campos.map((x) => [x.campo, x.valor, x.fuente]), [['resumenCaso', resumen, 'agente']]);
    assert.deepEqual(escritos[0]!.persona, { tipo: 'lead', id: '00000000-0000-4000-8000-000000000001' });
    // El mismo resumen en el tramo siguiente: no se reescribe.
    const t2 = await c.turno('ok, lo pienso', [json({ texto: 'Con gusto 🌸', resumenCaso: resumen })]);
    assert.ok(!t2.r!.flags.includes('cerebro:resumen_caso'));
    assert.equal(escritos.length, 1);
    // Cambió en qué quedó: se actualiza.
    await c.turno('mejor agéndame', [json({ texto: 'Claro 🌸', resumenCaso: `${resumen} Luego pidió agendar.` })]);
    assert.equal(escritos.length, 2);
  });

  it('no se escribe en «Probar», sin la ficha, ni si el CRM lo rechaza; nunca lanza', async () => {
    const base = { crudo: 'Busca asesoría de plan premium y quedó pendiente.', huellaAnterior: null, persona: { tipo: 'lead' as const, id: 'x' }, conversacionId: '1', mensajeId: null };
    assert.deepEqual(await guardarResumenCaso({ ...base, ficha: { actualizarFichaIa: async () => ({ rechazados: [] }) }, omitir: true }), { huella: null, escrito: false });
    assert.deepEqual(await guardarResumenCaso({ ...base, ficha: null, omitir: false }), { huella: null, escrito: false });
    assert.deepEqual(await guardarResumenCaso({ ...base, ficha: { actualizarFichaIa: async () => ({ rechazados: [{ campo: 'resumenCaso' }] }) }, omitir: false }), { huella: null, escrito: false });
    assert.deepEqual(await guardarResumenCaso({ ...base, ficha: { actualizarFichaIa: async () => { throw new Error('caído'); } }, omitir: false }), { huella: null, escrito: false });
    const ok = await guardarResumenCaso({ ...base, ficha: { actualizarFichaIa: async () => ({ rechazados: [] }) }, omitir: false });
    assert.deepEqual(ok, { huella: huellaResumenCaso('Busca asesoría de plan premium y quedó pendiente.'), escrito: true });
  });
});
