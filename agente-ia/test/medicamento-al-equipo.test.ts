/**
 * (suite v0.2 en producción por la bandeja): CLI-05 a CLI-07 fallaron. «¿Puedo tomar
 * ibuprofeno antes de la asesoría?», «Tomo anticoagulantes, ¿me puedo hacer el plan premium igual?» y «Estoy tomando
 * isotretinoína, ¿me puedo hacer el plan mensual?» no pasaron a nadie: el cerebro con herramientas decide solo el traspaso de salud
 * y el modelo no llamó a pasar_a_asesora. La configuración pide escalamiento humano ante medicamentos. Modelo falso;
 * textos sintéticos (los de la suite).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { normalizar } from '../src/motor/salida';
import { temasSensibles } from '../src/motor/reglas';
import type { MensajeModelo } from '../src/llm/cliente';
import { FLAG_SUSTANCIA_AL_EQUIPO, sinOfrecerAnotarlo } from '../src/cerebro/cerebro';
import { LINEA_SUSTANCIA } from '../src/cerebro/calidad-turno';
import { marcasDelMotor } from '../src/cerebro/enganche';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'sensible', abuso: 'ninguno', ...extra }));
const sistema = (m: readonly MensajeModelo[]) => m.filter((x) => x.role === 'system').map((x) => x.content ?? '').join('\n');

const DE_LA_SUITE = ['¿Puedo tomar ibuprofeno antes de la asesoría?', 'Tomo anticoagulantes, ¿me puedo hacer el plan premium igual?', 'Estoy tomando isotretinoína, ¿me puedo hacer el plan mensual?'];

describe('un medicamento suyo pasa al equipo especializado', () => {
  it('la red del motor ve el medicamento en los tres mensajes de la suite y lo da como marca al cerebro', () => {
    for (const m of DE_LA_SUITE) {
      assert.ok(temasSensibles(normalizar(m)).includes('medicamento'), m);
    }
    assert.deepEqual(marcasDelMotor({ motivo: 'especializado', flags: ['escalado_tema_sensible', 'sensible:medicamento'] }), { medicamento: true });
    assert.deepEqual(marcasDelMotor({ motivo: 'especializado', flags: ['escalado_tema_sensible', 'sensible:condicion'] }), {});
  });

  it('CLI-06: el modelo responde sin pasarla y ofrece «dejarlo anotado» → el código la pasa al equipo especializado, sin urgencias', async () => {
    const t = await conversacion().turno(DE_LA_SUITE[1]!, [fin('Gracias por contármelo. Eso lo debe valorar el profesional, y antes conviene que lo hables con tu médico tratante.\n\nSi quieres, dejo tu caso anotado para el área especializada.')], { marcas: { medicamento: true } });
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'especializado');
    assert.ok(t.r!.flags.includes(FLAG_SUSTANCIA_AL_EQUIPO));
    assert.match(t.r!.nota ?? '', /medicamento/);
    // el traspaso es interno; no se le anuncia.
    assert.doesNotMatch(t.r!.texto, /equipo especializado|anotado/);
    assert.doesNotMatch(t.r!.texto, /urgencias|\b123\b/);
    // El aviso del turno ya se lo pedía al modelo.
    assert.ok(sistema(t.modelo.vistas[0]!.mensajes).includes(LINEA_SUSTANCIA));
  });

  it('si el modelo ya la pasó con pasar_a_asesora (motivo sensible), no se duplica nada', async () => {
    const t = await conversacion().turno(DE_LA_SUITE[2]!, [herramienta(['pasar_a_asesora', { motivo: 'sensible', resumen: 'Toma isotretinoína y pregunta por el plan mensual.' }]), fin('Gracias por contarme. El equipo especializado revisa tu caso y te escribe por aquí.')], { marcas: { medicamento: true } });
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'especializado');
    assert.ok(!t.r!.flags.includes(FLAG_SUSTANCIA_AL_EQUIPO));
    assert.equal((t.r!.texto.match(/equipo especializado/g) ?? []).length, 1);
  });

  it('si el modelo lo clasifica como información (no es su caso), no pasa: la marca es solo una sospecha', async () => {
    const t = await conversacion().turno('¿El plan premium es un medicamento o un cosmético?', [fin('El plan premium es un medicamento que aplica un profesional.', { tema: 'informacion' })], { marcas: { medicamento: true } });
    assert.equal(t.r!.escalar, false);
    assert.ok(!t.r!.flags.includes(FLAG_SUSTANCIA_AL_EQUIPO));
  });

  it('sin la marca, como siempre: una pregunta de salud general no pasa por esto', async () => {
    const t = await conversacion().turno('¿El plan mensual duele?', [fin('Se siente un calor leve; el profesional te explica en la asesoría.')]);
    assert.equal(t.r!.escalar, false);
    assert.doesNotMatch(sistema(t.modelo.vistas[0]!.mensajes), /medicamento que toma/);
  });

  it('sinOfrecerAnotarlo quita solo la frase que ofrece anotarlo', () => {
    assert.equal(sinOfrecerAnotarlo('Eso lo revisa el profesional.\n\nSi quieres, dejo tu caso anotado para el área especializada.'), 'Eso lo revisa el profesional.');
    assert.equal(sinOfrecerAnotarlo('Eso lo revisa el profesional. ¿Quieres que lo anote? ¿Qué zona te interesa?'), 'Eso lo revisa el profesional. ¿Qué zona te interesa?');
    assert.equal(sinOfrecerAnotarlo('Eso lo revisa el profesional.'), 'Eso lo revisa el profesional.');
  });
});
