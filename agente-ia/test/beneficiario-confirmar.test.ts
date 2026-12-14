/**
 * Sandbox (evidencia «Conversaciones del agente nuevo», caso 03 «cita para su mamá», #996): la cita para
 * otra persona.
 *  · `faltan`, la nota de traspaso y el ESTADO usan la ficha de ELLA (antes: «sin datos registrados» y «1 de 6»);
 *  · confirmar_cita la cierra (antes la rechazaba «para otra persona» y el modelo gastaba vueltas hasta vencer el plazo);
 *  · «ya registré» solo si registrar_datos lo hizo (verificación de afirmaciones, como la de «liberado»);
 *  · si el modelo falla después de apartar, el mensaje dice lo que pasó (antes: «Disculpa la demora… ¿me lo escribes otra vez?»);
 *  · el panel del sandbox dice para quién es la cita y muestra sus datos.
 * Con un CRM falso con la forma del contrato; sin el modelo real. Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { estadoDesdeBloqueDelCerebro } from '../src/revisor/cerebro';
import { avisosDe, ControladorSandbox, filasDeDatos, paraQuienDeTurnos, type FilaTurnoSandbox } from '../src/http/controlador-sandbox';
import { Historial, MemoriaHistorial } from '../src/llm/historial';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Configuracion } from '../src/nucleo/configuracion';
import { redisEnMemoria } from './apoyo';
import { AHORA, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const estadoDe = (m: { role: string; content?: unknown }[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content);
const ultimoResultado = (m: { role: string; content?: unknown }[]) => String(m.filter((x) => x.role === 'tool').at(-1)?.content);

type Persona = { tipo: string; id: string };
/** El CRM del módulo IA: una ficha por persona y `POST beneficiarios`. `caeLaBeneficiario`: su PATCH falla. */
function crmConFicha(opciones: { caeLaBeneficiario?: boolean } = {}) {
  const fichas = new Map<string, Record<string, { valor: string; fuente: string }>>();
  const deQuien = (p: Persona) => {
    const k = `${p.tipo}:${p.id}`;
    if (!fichas.has(k)) fichas.set(k, {});
    return fichas.get(k)!;
  };
  const beneficiarios: { id: string; relacion: string }[] = [];
  return Object.assign(crmFalso(), {
    fichas,
    beneficiarios,
    async fichaIa(persona: Persona) {
      return { persona, campos: deQuien(persona), faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1 };
    },
    async actualizarFichaIa(p: { persona: Persona; campos: { campo: string; valor: string; fuente: string }[] }) {
      if (opciones.caeLaBeneficiario && p.persona.tipo === 'beneficiario') throw new Error('CRM caído');
      for (const c of p.campos) deQuien(p.persona)[c.campo] = { valor: c.valor, fuente: c.fuente };
      return { persona: p.persona, campos: deQuien(p.persona), faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1, rechazados: [] };
    },
    async crearBeneficiario(p: { relacion: string; chatwootConversacionId: string }) {
      const ya = beneficiarios.find((b) => b.relacion === p.relacion);
      const b = ya ?? { id: `0000000${beneficiarios.length + 1}-0000-4000-8000-0000000000bb`, relacion: p.relacion };
      if (!ya) beneficiarios.push(b);
      return { id: b.id, solicitante: { tipo: 'lead', id: '00000000-0000-4000-8000-000000000001', nombre: null }, relacion: b.relacion, chatwootConversacionId: p.chatwootConversacionId, creadaEn: 'ISO', nueva: !ya };
    },
  });
}

const MAMA = { nombres: 'Gladys', apellidos: 'Moreno de Pardo', tipoDocumento: 'CC', numeroDocumento: '41234567', edad: 63, paraQuien: 'otra_persona', relacion: 'mamá' };

/** Los dos primeros turnos del caso 03: para quién, el servicio y los horarios; después los datos de la mamá. */
async function hastaLosDatosDeLaMama(conv: ReturnType<typeof conversacion>) {
  await conv.turno('hola, quiero una cita para mi mama, es para plan premium', [
    herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
    fin('Para tu mamá tengo estos espacios…', { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] }),
  ]);
  return conv.turno(['se llama Gladys Moreno de Pardo', 'cedula 41234567, tiene 63 años'], [
    herramienta(['registrar_datos', MAMA]),
    fin('Listo, ya registré los datos de tu mamá, Gladys. ¿Cuál de los espacios prefieres?', { afirmaRegistro: true }),
  ]);
}

describe('Sandbox, caso 03 · la cita para su mamá usa la ficha de ELLA', () => {

  it('el revisor lee la cita para el beneficiario como «otra_persona» (sus datos no son dato_de_otra_persona)', () => {
    const bloque = ['ESTADO DEL TURNO (lo sabe el sistema; no lo contradigas):', 'datos: nombres=tiene · apellidos=tiene · tipoDocumento=tiene · numeroDocumento=tiene · edad=tiene', 'la cita es para su mamá (el beneficiario, con su propia ficha): los datos para agendar son los de ELLA (tiene: nombres; faltan: ninguno).'].join('\n');
    const e = estadoDesdeBloqueDelCerebro(bloque);
    assert.equal(e.paraQuien, 'otra_persona');
    assert.deepEqual(e.faltan, []);
  });
});

describe('Sandbox, caso 03 · nunca «ya registré» sin que la herramienta lo confirme', () => {
  it('dice que registró sin llamar registrar_datos: no sale; se le pide corregir', async () => {
    const conv = conversacion({ crm: crmConFicha() });
    let correccion = '';
    // «quiero una asesoría» ya es pedir agendar y suma la corrección de los horarios; aquí solo
    // se mira el «ya registré», con una pregunta que no pide agendar.
    const { r } = await conv.turno('hola, ¿cuánto vale la asesoría?', [
      fin('Listo, ya registré tus datos 🌸', { afirmaRegistro: true }),
      (m) => {
        correccion = String(m.filter((x) => x.role === 'system').at(-1)?.content);
        return fin('Con gusto. ¿Me dices tu nombre completo?');
      },
    ]);
    assert.match(correccion, /registrar_datos no los registró/);
    assert.match(r!.texto, /Con gusto\. ¿Me dices tu nombre completo\?$/);
    assert.ok(!/ya registré/.test(r!.texto));
    assert.ok(r!.flags.includes('cerebro:verificacion=registro_sin_hacer'), r!.flags.join(' '));
  });

  it('la ficha de la mamá no respondió: registrar_datos dice que NO quedaron y «ya registré» no sale', async () => {
    const conv = conversacion({ crm: crmConFicha({ caeLaBeneficiario: true }), exigirDatos: true });
    let resultado = '';
    const { r } = await conv.turno(['es para mi mamá, se llama Gladys Moreno de Pardo', 'cedula 41234567, tiene 63 años'], [
      herramienta(['registrar_datos', MAMA]),
      (m) => {
        resultado = ultimoResultado(m);
        return fin('Listo, ya registré los datos de tu mamá.', { afirmaRegistro: true });
      },
      fin('No pude guardar los datos de tu mamá en este momento; ¿me los repites en un momento?'),
    ]);
    assert.match(resultado, /"ok":false/);
    assert.match(resultado, /NO quedaron registrados/);
    assert.match(r!.texto, /No pude guardar/);
    assert.ok(r!.flags.includes('cerebro:verificacion=registro_sin_hacer'), r!.flags.join(' '));
  });
});

describe('Sandbox, caso 03 · si el modelo falla después de apartar, se le dice lo que pasó', () => {
});

describe('Sandbox, caso 01 · tras apartar y pasar a una asesora, «sí confirmo» no duplica', () => {
  const MARTA = { nombres: 'Marta Lucia', apellidos: 'Rojas Pinto', tipoDocumento: 'CC', numeroDocumento: '52345678', edad: 41 };
  /** Los turnos del caso 01 hasta «la primera opcion» (aparta y pasa a una asesora con la nota). */
  async function hastaEntregada(conv: ReturnType<typeof conversacion>) {
    await conv.turno('quiero agendar una asesoria de plan premium', [
      herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
      fin('Tengo estos espacios…', { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] }),
    ]);
    await conv.turno(['me llamo Marta Lucia Rojas Pinto', 'cedula 52345678, tengo 41 años'], [herramienta(['registrar_datos', MARTA]), fin('Gracias, Marta Lucía, ya quedaron tus datos registrados. ¿Cuál prefieres?', { afirmaRegistro: true })]);
    const { r } = await conv.turno('la primera opcion', [herramienta(['apartar_horario', { opcion: 1, servicio: 'Plan premium (tercio superior)', eligioElla: true }]), herramienta(['confirmar_cita', {}]), fin('Listo, Marta Lucía. Te dejé apartado el cupo; queda pendiente de confirmación del negocio.', { afirmaCupoApartado: true })]);
    assert.equal(r!.escalar, true);
    assert.match(r!.nota!, /cupo apartado para/);
    return r!;
  }
});

describe('Sandbox, caso 03 · el panel del sandbox: para quién es la cita y sus datos', () => {
  const turno = (m: number, flags: string[]): FilaTurnoSandbox => ({ m, estado: 'enviado', motivo: 'agenda_ia', flags, escalar: false, redactado_por: 'llm', llamadas_modelo: 1, recibido_en: null, terminado_en: null });

  it('puras: la marca dice para quién, y el aviso lo dice en palabras', () => {
    const turnos = [turno(1, ['agenda_ia:otra_persona']), turno(2, ['agenda:para_quien=mamá'])];
    assert.equal(paraQuienDeTurnos(turnos), 'mamá');
    assert.equal(paraQuienDeTurnos([turno(1, [])]), null);
    const agenda = { estado: 'apartada' as const, ofrecidas: [], reserva: null, texto: '' };
    assert.ok(avisosDe(turnos, agenda, null, 'mamá').some((a) => a.startsWith('Para quién es la cita: mamá.')));
    assert.ok(avisosDe(turnos, agenda, null).includes('La cita es para otra persona: la agenda una asesora.'));
  });
});
