/**
 * Pidió una promoción que no le aplica: la conversación pasa a una persona con su propio motivo y una nota que dice cuál
 * pidió y por qué no le aplica. Cuál y por qué lo dice el CRM (ruta `promociones/no-aplica`); el texto de la nota es la
 * plantilla del negocio («Nota si pide una promoción que no le aplica», en Comportamiento). Si el CRM no la encuentra,
 * le aplica o no responde, el traspaso sigue como siempre. Nada de esto llega al modelo. Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fechaBogota, IA_POR_DEFECTO, type PeticionPromocionNoAplica, type PeticionPromocionesPersona, type PromocionParaAgente } from '../src/comun/contratos';
import { NOTA_PROMOCION_AL_EQUIPO } from '../src/cerebro/cerebro';
import { leerPromocionNoAplica, RUTAS_CATALOGO_AGENTE } from '../src/cerebro/contrato-catalogo';
import { pedidaSinDatos } from '../src/cerebro/herramientas';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { MOTIVO_PROMOCION_NO_APLICA } from '../src/motor/reglas';
import { reiniciarTextosDelAgente, aplicarTextosDelAgente, textosDelAgenteDe, TEXTOS_AGENTE_POR_DEFECTO } from '../src/nucleo/textos-agente';
import { etiquetaDeMotivo, TRASPASO } from '../src/turnos/decidir';
import { AHORA, CONTEXTO, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
  reiniciarTextosDelAgente();
});

const SIN_PRIMER = { primerMensaje: false } as const;
const dia = (dias: number) => fechaBogota(new Date(AHORA.getTime() + dias * 86_400_000));
const NO_APLICA = {
  resultado: 'no_aplica',
  promocion: '«Servicio mensual al 30 % en noviembre» (Servicio mensual)',
  motivo: 'publico',
  porque: 'es solo para clientes y ella no está registrada en Clientes',
} as const;
const PARA_TODAS: PromocionParaAgente = { servicio: 'Plan premium', inicio: dia(-3), fin: dia(10), descripcion: 'Plan premium al 10 %.', ref: 'p-todas' };

/** Un CRM que responde la ruta de la nota (y, con `vigente`, una promoción para todas, para que el modelo tenga H-PROMO). */
function crmConNota(respuesta: unknown, opciones: { vigente?: boolean; cae?: boolean } = {}) {
  const pedidas: PeticionPromocionNoAplica[] = [];
  return Object.assign(crmFalso(), {
    pedidas,
    ...(opciones.vigente
      ? {
          agentePromociones: async () => ({ hoy: dia(0), promociones: [PARA_TODAS] }),
          agentePromocionesPersona: async (_p: PeticionPromocionesPersona) => ({ hoy: dia(0), promociones: [PARA_TODAS] }),
        }
      : {}),
    agentePromocionNoAplica: async (p: PeticionPromocionNoAplica) => {
      pedidas.push(p);
      if (opciones.cae) throw Object.assign(new Error('crm 500'), { estado: 500 });
      return respuesta;
    },
  });
}

describe('la nota de una promoción que no le aplica · piezas', () => {
  it('la ruta, la lectura de la respuesta y lo que se le manda al CRM (sin celular, documento ni correo)', () => {
    assert.equal(RUTAS_CATALOGO_AGENTE.promocionNoAplica, 'promociones/no-aplica');
    assert.deepEqual(leerPromocionNoAplica(NO_APLICA), NO_APLICA);
    assert.deepEqual(leerPromocionNoAplica({ resultado: 'ninguna' }), { resultado: 'ninguna' });
    assert.deepEqual(leerPromocionNoAplica({ resultado: 'le_aplica' }), { resultado: 'le_aplica' });
    assert.equal(leerPromocionNoAplica({ ...NO_APLICA, motivo: 'raro' }), null);
    assert.equal(leerPromocionNoAplica({ ...NO_APLICA, porque: '' }), null);
    assert.equal(leerPromocionNoAplica('hola'), null);
    const p = pedidaSinDatos('la promo de servicio mensual, mi cel 300 123 4567, cédula 1.000.000.001 y correo ana@correo.co');
    assert.doesNotMatch(p, /300|1\.020|@/);
    assert.match(p, /promo de servicio mensual/);
  });

  it('la plantilla es del negocio: sin publicar, la de siempre; publicada con sus dos marcadores, esa; sin ellos, la de siempre y un aviso', () => {
    assert.equal(TEXTOS_AGENTE_POR_DEFECTO.notaPromocionNoAplica, IA_POR_DEFECTO.comportamiento.notaPromocionNoAplica);
    assert.match(TEXTOS_AGENTE_POR_DEFECTO.notaPromocionNoAplica, /\{promocion\}.*\{porque\}/);
    const propia = 'Ojo: pidió {promocion} y no le sirve porque {porque}.';
    assert.equal(textosDelAgenteDe({ origen: 'crm', comportamiento: { notaPromocionNoAplica: propia } }).notaPromocionNoAplica, propia);
    const avisos: string[] = [];
    const sin = textosDelAgenteDe({ origen: 'crm', comportamiento: { notaPromocionNoAplica: 'Pidió una promoción que no le aplica: revisarla.' } }, (a) => avisos.push(a));
    assert.equal(sin.notaPromocionNoAplica, TEXTOS_AGENTE_POR_DEFECTO.notaPromocionNoAplica);
    assert.ok(avisos.some((a) => /notaPromocionNoAplica/.test(a)), avisos.join(' | '));
  });

  it('su motivo propio pasa a una persona con la etiqueta de siempre (nada nuevo que crear en Chatwoot)', () => {
    assert.equal(etiquetaDeMotivo(MOTIVO_PROMOCION_NO_APLICA), 'escalado-agente');
    assert.equal(TRASPASO.has(MOTIVO_PROMOCION_NO_APLICA), false, 'como «duda_sin_respuesta»: lo pasa el traspaso del cerebro, no la lista del motor');
  });
});

describe('la nota de una promoción que no le aplica · en la conversación', () => {
  it('sin ninguna promoción suya: el CRM la encuentra y no le aplica → motivo propio y la nota dice cuál y por qué', async () => {
    const crm = crmConNota(NO_APLICA);
    const c = conversacion({ crm });
    const t = await c.turno('hola, quiero la promo de servicio mensual que vi, mi cel es 300 123 4567', [texto('Lo estoy revisando 🌸 Mientras tanto, ¿qué zona te gustaría depilar?')], SIN_PRIMER);
    assert.ok(t.r);
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, MOTIVO_PROMOCION_NO_APLICA);
    assert.match(t.r.nota ?? '', /Pidió la promoción «Servicio mensual al 30 % en noviembre» \(Servicio mensual\), que no le aplica porque es solo para clientes y ella no está registrada en Clientes\./);
    assert.ok(t.r.flags.includes('promocion:no_aplica:publico'), t.r.flags.join(','));
    // Al CRM: quién escribe y lo que pidió, sin su celular.
    assert.deepEqual(crm.pedidas[0]!.persona, { tipo: 'lead', id: CONTEXTO.persona!.id });
    assert.match(crm.pedidas[0]!.pedida, /servicio mensual/);
    assert.doesNotMatch(crm.pedidas[0]!.pedida, /300 123/);
    // Nada de esto llega al modelo.
    assert.doesNotMatch(JSON.stringify(t.modelo.vistas.flatMap((v) => v.mensajes)), /solo para clientes|30 % en noviembre/);
  });

  it('con la plantilla publicada por el negocio, la nota sale con sus palabras', async () => {
    aplicarTextosDelAgente({ origen: 'crm', comportamiento: { notaPromocionNoAplica: 'Revisar: pidió {promocion}; no le aplica porque {porque}.' } });
    try {
      const c = conversacion({ crm: crmConNota(NO_APLICA) });
      const t = await c.turno('quiero la promo de servicio mensual', [texto('Lo estoy revisando 🌸 ¿Qué zona te gustaría depilar?')], SIN_PRIMER);
      assert.match(t.r!.nota ?? '', /Revisar: pidió «Servicio mensual al 30 % en noviembre» \(Servicio mensual\); no le aplica porque es solo para clientes/);
    } finally {
      reiniciarTextosDelAgente();
    }
  });

  it('si el CRM no la encuentra, le aplica o no responde: el traspaso de siempre (no está publicada en Promociones)', async () => {
    for (const [nombre, crm] of [
      ['ninguna', crmConNota({ resultado: 'ninguna' })],
      ['le_aplica', crmConNota({ resultado: 'le_aplica' })],
      ['caído', crmConNota(NO_APLICA, { cae: true })],
      ['forma rara', crmConNota({ resultado: 'no_aplica' })],
    ] as const) {
      const c = conversacion({ crm });
      const t = await c.turno('quiero la promo aniversario', [texto('Lo estoy revisando 🌸 ¿Qué te gustaría mejorar?')], SIN_PRIMER);
      assert.equal(t.r!.escalar, true, nombre);
      assert.equal(t.r!.motivo, 'duda_sin_respuesta', nombre);
      assert.ok((t.r!.nota ?? '').includes(NOTA_PROMOCION_AL_EQUIPO), nombre);
    }
  });

  it('con promociones suyas, el modelo la pasa con motivo promocion: el código pregunta al CRM y la nota lleva cuál y por qué, más su resumen', async () => {
    const crm = crmConNota({ ...NO_APLICA, motivo: 'terminada', porque: 'ya terminó (su fecha de fin ya pasó)', promocion: '«Promo Aniversario: plan premium al 40 %» (Plan premium)' }, { vigente: true });
    const c = conversacion({ crm });
    const t = await c.turno('y la de plan premium al 40 % de la promo aniversario?', [
      herramienta(['pasar_a_asesora', { motivo: 'promocion', resumen: 'Pregunta por la promoción de plan premium del Promo Aniversario.' }]),
      texto('Lo estoy revisando 🌸 Mientras tanto, ¿qué zona te gustaría tratar?'),
    ], SIN_PRIMER);
    assert.ok(t.r);
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, MOTIVO_PROMOCION_NO_APLICA);
    assert.match(t.r.nota ?? '', /Pidió la promoción «Promo Aniversario: plan premium al 40 %» \(Plan premium\), que no le aplica porque ya terminó \(su fecha de fin ya pasó\)\./);
    assert.match(t.r.nota ?? '', /Pregunta por la promoción de plan premium del Promo Aniversario\./);
    assert.match(crm.pedidas.at(-1)!.pedida, /Promo Aniversario/);
  });
});
