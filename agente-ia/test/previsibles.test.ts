/**
 * la lista de espera de cupos (herramienta de la IA), la bienvenida por anuncio (enfoque en la sección
 * del anuncio) y el texto del aviso. Modelo con guion y CRM falso: nada sale a la red. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PeticionAnotarListaEspera } from '../src/comun/contratos';
import { motivoAlertaDeAgente } from '../src/comun/contratos';
import { HERRAMIENTA_LISTA_ESPERA, HERRAMIENTAS_CEREBRO } from '../src/cerebro/herramientas';
import type { RespuestaModelo } from '../src/llm/cliente';
import { anuncioParaElModelo, seccionAnuncio, type Anuncio } from '../src/turnos/anuncio';
import { textoAvisoListaEspera } from '../src/turnos/seguimiento';
import { conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const json = (t: string): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda' }));

function crmSinCupos(activa: boolean) {
  const base = crmFalso();
  const anotadas: PeticionAnotarListaEspera[] = [];
  return Object.assign(base, {
    anotadas,
    async agendaIaFranjas() {
      return { activa: true, zona: 'America/Bogota' as const, motivo: null, franjas: [] };
    },
    async listaEsperaActiva() {
      return activa;
    },
    async listaEsperaAnotar(p: PeticionAnotarListaEspera) {
      anotadas.push(p);
      return { estado: activa ? ('anotada' as const) : ('apagada' as const) };
    },
  });
}

describe(' B · anotar_lista_espera', () => {
  it('la herramienta existe y exige la aceptación de ella', () => {
    assert.equal(HERRAMIENTA_LISTA_ESPERA.function.name, 'anotar_lista_espera');
    assert.deepEqual((HERRAMIENTA_LISTA_ESPERA.function.parameters as { required?: string[] }).required, ['aceptaElla']);
    // Unión (cerebro-herramientas, notas-equipo, p156 y r17 en rojo): no va en las de siempre, para que con la
    // lista apagada (por defecto) el prompt no crezca; solo se suma en el turno cuando el CRM la tiene encendida.
    assert.ok(!HERRAMIENTAS_CEREBRO.some((x) => x.function.name === 'anotar_lista_espera'));
  });

  it('el modelo solo recibe anotar_lista_espera con la lista encendida en el CRM', async () => {
    const nombres = (v: { herramientas: readonly { function: { name: string } }[] }) => v.herramientas.map((h) => h.function.name);
    const encendida = await conversacion({ crm: crmSinCupos(true) as never }).turno('hola', [json('¡Hola! ¿En qué te ayudo?')]);
    assert.ok(encendida.modelo.vistas.length && encendida.modelo.vistas.every((v) => nombres(v).includes('anotar_lista_espera')));
    const apagada = await conversacion({ crm: crmSinCupos(false) as never }).turno('hola', [json('¡Hola! ¿En qué te ayudo?')]);
    assert.ok(apagada.modelo.vistas.length && apagada.modelo.vistas.every((v) => !nombres(v).includes('anotar_lista_espera')));
    // Un CRM sin la ruta (o caído): apagada.
    const caida = await conversacion({ crm: Object.assign(crmSinCupos(true), { async listaEsperaActiva(): Promise<boolean> { throw new Error('caído'); } }) as never }).turno('hola', [json('¡Hola! ¿En qué te ayudo?')]);
    assert.ok(caida.modelo.vistas.every((v) => !nombres(v).includes('anotar_lista_espera')));
  });

  it('sin cupo y con la lista encendida: la nota ofrece la lista; con su sí, queda anotada (sin datos de ella)', async () => {
    const crm = crmSinCupos(true);
    const conv = conversacion({ crm: crm as never });
    const t = await conv.turno('quiero plan premium el martes', [herramienta(['ver_horarios', {}]), json('No hay cupo ese día. ¿Quieres que te anote en la lista de espera?')]);
    assert.match(String((resultadoDe(t.modelo.vistas, 'ver_horarios') as { nota?: string }).nota), /lista de espera/);
    const u = await conv.turno('sí, anótame', [herramienta(['anotar_lista_espera', { aceptaElla: true, servicio: 'Plan premium', dia: '2026-11-17', franja: 'tarde' }]), json('Listo, quedaste en la lista 🌸')]);
    assert.equal((resultadoDe(u.modelo.vistas, 'anotar_lista_espera') as { ok: boolean }).ok, true);
    assert.deepEqual(crm.anotadas[0], { conversacionId: '4242', servicio: 'Plan premium', profesional: null, dia: '2026-11-17', franja: 'tarde' });
  });

  it('con la lista apagada no se ofrece, y si el modelo la llama igual, la herramienta dice que no está', async () => {
    const crm = crmSinCupos(false);
    const conv = conversacion({ crm: crm as never });
    const t = await conv.turno('quiero plan premium el martes', [herramienta(['ver_horarios', {}]), json('No hay cupo ese día.')]);
    assert.doesNotMatch(String((resultadoDe(t.modelo.vistas, 'ver_horarios') as { nota?: string }).nota), /lista de espera/);
    const u = await conv.turno('anótame', [herramienta(['anotar_lista_espera', { aceptaElla: true }]), json('Lo dejo anotado para el equipo.')]);
    assert.equal((resultadoDe(u.modelo.vistas, 'anotar_lista_espera') as { ok: boolean }).ok, false);
  });

  it('sin su aceptación no anota', async () => {
    const crm = crmSinCupos(true);
    const conv = conversacion({ crm: crm as never });
    const t = await conv.turno('no hay cupo?', [herramienta(['anotar_lista_espera', { aceptaElla: false }]), json('¿Quieres que te anote?')]);
    assert.equal((resultadoDe(t.modelo.vistas, 'anotar_lista_espera') as { ok: boolean }).ok, false);
    assert.equal(crm.anotadas.length, 0);
  });
});

describe(' C · el enfoque del anuncio llega a la sección del modelo', () => {
  const base: Anuncio = { titular: 'Plan de seguimiento Corporal', texto: null, bienvenida: null, id: '1202', url: null, tipo: 'ad', medio: 'image' };

  it('sin enfoque, la sección es la de siempre', () => {
    assert.doesNotMatch(seccionAnuncio(anuncioParaElModelo(base)!), /ENFOQUE del NEGOCIO/);
  });

  it('con enfoque va tal cual, sin promociones salvo que el negocio ligara una', () => {
    const sin = seccionAnuncio(anuncioParaElModelo({ ...base, enfoque: 'Cuéntale primero cómo funciona la asesoría de este mes.' })!);
    assert.match(sin, /ENFOQUE del NEGOCIO PARA ESTE ANUNCIO[^]*asesoría de este mes/);
    assert.match(sin, /No menciones promociones ni descuentos/);
    const con = seccionAnuncio(anuncioParaElModelo({ ...base, enfoque: 'Cuéntale primero cómo funciona la asesoría.', enfoqueConPromocion: true })!);
    assert.match(con, /promoción vigente/);
    assert.doesNotMatch(con, /No menciones promociones/);
  });

  it('un enfoque solo (anuncio sin titular) también se entrega', () => {
    assert.ok(anuncioParaElModelo({ ...base, titular: null, enfoque: 'Habla de la asesoría de este mes.' }));
  });
});

describe('textos y motivos', () => {
  it('el aviso de la lista de espera no promete el cupo ni lleva datos', () => {
    assert.doesNotMatch(textoAvisoListaEspera('Limpieza facial'), /te lo (guardé|reservé)|garantiz|seguro/i);
    assert.match(textoAvisoListaEspera('Limpieza facial'), /Limpieza facial/);
    assert.match(textoAvisoListaEspera(null), /horarios disponibles/);
  });

  it('los motivos de las alertas son los del CRM', () => {
    assert.equal(motivoAlertaDeAgente('urgencia_grave'), 'urgencia');
  });
});
