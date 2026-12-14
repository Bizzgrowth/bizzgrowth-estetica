/**
 * (el equipo: «que la IA sepa qué datos ya tiene y no los vuelva a pedir»). Una asesora tomó el chat,
 * llenó la ficha (en el panel de Chatwoot o en el CRM) y devolvió la conversación a la IA («Que siga la IA»). El CRM manda esos
 * datos en la ficha con fuente `crm` (las columnas del lead; el servicio de interés con el nombre del catálogo). La IA:
 *  (a) los tiene por sabidos: el ESTADO dice que ya están en su ficha, que no los pida ni le pida confirmarlos, y lo que falta
 *      para agendar no incluye ninguno (tampoco el servicio);
 *  (b) con un dato que falta (el número de documento, en el `faltan` del CRM), pide solo ese;
 *  (c) en el turno de la vuelta de una persona, igual, y la línea de la vuelta dice que no repregunte.
 * Lo que ella dio en otra conversación (fuente `cliente`) se sigue confirmando como antes. Con un CRM falso con la forma del
 * contrato y un modelo con guion; todo sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { leerFicha, lineaDeAntes, servicioDelEquipo, unirFicha } from '../src/cerebro/ficha';
import { faltanDatosParaAgendar } from '../src/cerebro/politica-datos';
import { estadoInicial } from '../src/cerebro/estado';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, crmFalso, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SERVICIO = 'Plan premium (tercio superior)';
const DE_LA_ASESORA = { nombres: 'Ana María', apellidos: 'Pérez Gómez', tipoDocumento: 'CC', numeroDocumento: '1032454567', edad: '34', servicioInteres: SERVICIO };

const fin = (t: string) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno' }));
const estadoDe = (m: { role: string; content?: unknown }[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');

/** El CRM con la ficha que llenó la asesora (fuente `crm`) y el `faltan` que calcula el CRM. */
function crmConFichaDeLaAsesora(campos: Record<string, string>, faltan: string[] = [], fuente = 'crm') {
  const ficha = Object.fromEntries(Object.entries(campos).map(([k, v]) => [k, { valor: v, fuente }]));
  const faltantes = faltan.map((campo) => ({ campo, motivo: 'falta', mensaje: null }));
  return Object.assign(crmFalso(), {
    async fichaIa(persona: { tipo: string; id: string }) {
      return { persona, campos: ficha, faltan: { apartar: faltantes, traspaso: faltantes }, datosParaAgendarVersion: 1 };
    },
    async actualizarFichaIa(p: { persona: unknown }) {
      return { persona: p.persona, campos: ficha, faltan: { apartar: faltantes, traspaso: faltantes }, datosParaAgendarVersion: 1, rechazados: [] };
    },
  });
}

const FALTAN_LOCALES = /faltan|falta/i;

describe('la IA no vuelve a pedir lo que la asesora dejó en la ficha', () => {
  it('(a) unidad: con todo lo de la asesora, la línea dice que no lo pida ni lo confirme y no falta nada para agendar', () => {
    const ficha = leerFicha({ campos: Object.fromEntries(Object.entries(DE_LA_ASESORA).map(([k, v]) => [k, { valor: v, fuente: 'crm' }])), faltan: { apartar: [], traspaso: [] } });
    const { datos, deAntes } = unirFicha(null, ficha);
    assert.deepEqual(new Set(deAntes.delEquipo), new Set(['nombres', 'apellidos', 'tipoDocumento', 'documento', 'edad', 'servicio']));
    const linea = lineaDeAntes(deAntes)!;
    assert.match(linea, /^ya están en su ficha \(los registró el equipo del negocio\): nombre Ana María Pérez Gómez · documento CC terminado en 4567 · edad 34 · servicio de interés Plan premium \(tercio superior\)\. No se los vuelvas a pedir ni le pidas confirmarlos; pide solo lo que falte\./);
    assert.doesNotMatch(linea, /confírmaselo|1032454567/);
    // El servicio lo pone cerebro.ts en el estado (como del catálogo y elegido por ella).
    const estado = estadoInicial();
    const p = servicioDelEquipo(ficha);
    assert.equal(p, SERVICIO);
    Object.assign(estado, { servicio: p, servicioCatalogo: p, servicioElegido: p });
    assert.deepEqual(faltanDatosParaAgendar(datos, estado, { catalogo: true }), []);
  });

  it('(b) unidad: sin el número de documento, se pide solo ese', () => {
    const { numeroDocumento: _sin, ...resto } = DE_LA_ASESORA;
    const ficha = leerFicha({
      campos: Object.fromEntries(Object.entries(resto).map(([k, v]) => [k, { valor: v, fuente: 'crm' }])),
      faltan: { apartar: [{ campo: 'numeroDocumento', motivo: 'falta', mensaje: null }], traspaso: [] },
    });
    const { datos, deAntes } = unirFicha(null, ficha);
    const linea = lineaDeAntes(deAntes)!;
    assert.match(linea, /pide solo lo que falta: número de documento\./);
    assert.doesNotMatch(linea, /documento CC terminado/);
    const estado = estadoInicial();
    Object.assign(estado, { servicio: SERVICIO, servicioCatalogo: SERVICIO, servicioElegido: SERVICIO });
    assert.deepEqual(faltanDatosParaAgendar(datos, estado, { catalogo: true }), [{ campo: 'numeroDocumento', motivo: 'falta' }]);
  });

  it('lo que ella dio en otra conversación (fuente cliente) se sigue confirmando, y el servicio no se toma', () => {
    const ficha = leerFicha({ campos: Object.fromEntries(Object.entries(DE_LA_ASESORA).map(([k, v]) => [k, { valor: v, fuente: 'cliente' }])), faltan: { apartar: [], traspaso: [] } });
    const { deAntes } = unirFicha(null, ficha);
    assert.equal(deAntes.delEquipo, undefined);
    assert.equal(servicioDelEquipo(ficha), null);
    assert.match(lineaDeAntes(deAntes)!, /^ya la conocemos \(de antes, confírmaselo/);
  });

  it('(a) de punta a punta: el ESTADO del turno lo dice, con el servicio del catálogo, y no hay «faltan» de esos datos', async () => {
    const crm = crmConFichaDeLaAsesora(DE_LA_ASESORA);
    const conv = conversacion({ crm, seudonimiza: true, exigirDatos: true });
    let estado = '';
    let vista = '';
    const { r } = await conv.turno('hola, ¿qué días tienen para la asesoría?', [
      (m) => {
        estado = estadoDe(m);
        vista = JSON.stringify(m);
        return fin('Con gusto 🌸 ¿Qué día te queda mejor?');
      },
    ]);
    assert.match(estado, /ya están en su ficha \(los registró el equipo del negocio\):.*documento CC terminado en 4567.*servicio de interés Plan premium \(tercio superior\)\. No se los vuelvas a pedir ni le pidas confirmarlos/);
    assert.match(estado, /servicio: Plan premium \(tercio superior\)/);
    assert.doesNotMatch(estado, /ya la conocemos/);
    assert.ok(!vista.includes('1032454567'), 'el documento completo llegó al modelo');
    assert.ok(r, 'el cerebro respondió');
    // Nada de lo que dejó la asesora sale como «falta» en el ESTADO.
    for (const linea of estado.split('\n').filter((l) => FALTAN_LOCALES.test(l) && !l.startsWith('ya están en su ficha'))) {
      assert.doesNotMatch(linea, /nombre|apellido|documento|edad|servicio/i, linea);
    }
  });

  it('(b) de punta a punta: falta el documento; el ESTADO pide solo ese', async () => {
    const { numeroDocumento: _sin, ...resto } = DE_LA_ASESORA;
    const crm = crmConFichaDeLaAsesora(resto, ['numeroDocumento']);
    const conv = conversacion({ crm, exigirDatos: true });
    let estado = '';
    await conv.turno('quiero agendar', [
      (m) => {
        estado = estadoDe(m);
        return fin('Con gusto 🌸 Solo me falta tu número de documento.');
      },
    ]);
    assert.match(estado, /No se los vuelvas a pedir ni le pidas confirmarlos; pide solo lo que falta: número de documento\./);
  });

  it('(c) en el turno de la vuelta de una persona: lo mismo, y la línea de la vuelta dice que no repregunte', async () => {
    const crm = crmConFichaDeLaAsesora(DE_LA_ASESORA);
    const conv = conversacion({ crm, exigirDatos: true });
    let estado = '';
    await conv.turno(
      'listo, ¿entonces qué sigue?',
      [
        (m) => {
          estado = estadoDe(m);
          return fin('Te cuento 🌸 ¿Te sirve el jueves en la mañana?');
        },
      ],
      { vueltaDePersona: true },
    );
    assert.match(estado, /vuelta de una persona: .*no se los vuelvas a pedir ni a confirmar: pide solo lo que falte y sigue con naturalidad\./);
    assert.match(estado, /ya están en su ficha \(los registró el equipo del negocio\):.*No se los vuelvas a pedir ni le pidas confirmarlos/);
    assert.match(estado, /servicio: Plan premium \(tercio superior\)/);
  });

  it('el servicio de la ficha queda en el estado de la conversación (solo si no tenía uno)', async () => {
    const crm = crmConFichaDeLaAsesora({ ...DE_LA_ASESORA, servicioInteres: 'Servicios' });
    const conv = conversacion({ crm, exigirDatos: true });
    // Primer turno: el de la ficha entra al estado.
    await conv.turno('hola', [fin('Hola 🌸')]);
    assert.match(conv.guardado(), /\\"servicio\\":\\"Servicios\\"/);
    // Segundo turno con otro en la ficha: el que ya tiene la conversación se queda.
    let estado = '';
    const otra = crmConFichaDeLaAsesora(DE_LA_ASESORA);
    Object.assign(crm, { fichaIa: otra.fichaIa });
    await conv.turno('¿y los horarios?', [
      (m) => {
        estado = estadoDe(m);
        return fin('Te cuento 🌸');
      },
    ]);
    assert.match(estado, /servicio: Servicios/);
  });
});
