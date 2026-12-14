/**
 *: el agente no solo registra, también actualiza.
 * Corrección, contradicción, cliente que vuelve (documento a medias), cita para otra persona (no pisa) y validación del CRM
 * (su mensaje va al modelo). Con un CRM falso con la forma del contrato; sin el modelo real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { documentoAMedias, unirFicha, leerFicha } from '../src/cerebro/ficha';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));

type Persona = { tipo: string; id: string };
/**
 * El CRM con la forma del módulo IA: una ficha por persona (quien escribe o el beneficiario), que
 * guarda campo por campo y puede rechazar un campo con su mensaje, y `POST beneficiarios` (la misma para la misma relación).
 */
function crmConFicha(opciones: { inicial?: Record<string, string>; rechaza?: Record<string, string> } = {}) {
  const fichas = new Map<string, Record<string, { valor: string; fuente: string }>>();
  const deQuien = (p: Persona) => {
    const k = `${p.tipo}:${p.id}`;
    if (!fichas.has(k)) fichas.set(k, {});
    return fichas.get(k)!;
  };
  const LEAD = { tipo: 'lead', id: '00000000-0000-4000-8000-000000000001' };
  // lo que ella dio en otra conversación lo guarda el agente con fuente `cliente` (se le confirma); `crm` es lo que
  // registró el equipo (no se le pide ni se le hace confirmar: test/datos-de-la-asesora.test.ts).
  Object.assign(deQuien(LEAD), Object.fromEntries(Object.entries(opciones.inicial ?? {}).map(([k, v]) => [k, { valor: v, fuente: 'cliente' }])));
  const pedidos: { persona: Persona; campos: { campo: string; valor: string; fuente: string; chatwootConversacionId?: string; chatwootMensajeId?: string | null }[] }[] = [];
  const beneficiarios: { solicitante: Persona; relacion: string; chatwootConversacionId: string; id: string }[] = [];
  const crm = Object.assign(crmFalso(), {
    pedidos,
    beneficiarios,
    fichas,
    campos: deQuien(LEAD),
    async fichaIa(persona: Persona) {
      return { persona, campos: deQuien(persona), faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1 };
    },
    async actualizarFichaIa(p: (typeof pedidos)[number]) {
      pedidos.push(p);
      const rechazados: { campo: string; mensaje: string }[] = [];
      for (const c of p.campos) {
        const m = opciones.rechaza?.[c.campo];
        if (m) rechazados.push({ campo: c.campo, mensaje: m });
        else deQuien(p.persona)[c.campo] = { valor: c.valor, fuente: c.fuente };
      }
      return { persona: p.persona, campos: deQuien(p.persona), faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1, rechazados };
    },
    async crearBeneficiario(p: Omit<(typeof beneficiarios)[number], 'id'>) {
      const ya = beneficiarios.find((b) => b.chatwootConversacionId === p.chatwootConversacionId && b.relacion.toLowerCase() === p.relacion.toLowerCase());
      if (ya) return { id: ya.id, solicitante: { ...ya.solicitante, nombre: null }, relacion: ya.relacion, chatwootConversacionId: ya.chatwootConversacionId, creadaEn: 'ISO', nueva: false };
      const nueva = { ...p, id: `0000000${beneficiarios.length + 1}-0000-4000-8000-0000000000bb` };
      beneficiarios.push(nueva);
      return { id: nueva.id, solicitante: { ...p.solicitante, nombre: null }, relacion: p.relacion, chatwootConversacionId: p.chatwootConversacionId, creadaEn: 'ISO', nueva: true };
    },
  });
  return crm;
}
const registrar = (args: Record<string, unknown>) => herramienta(['registrar_datos', args]);

describe('ficha del cliente', () => {
  it('lee y une sin pisar lo de esta conversación; el documento solo a medias', () => {
    const f = leerFicha({ campos: { nombres: { valor: 'Ana María', fuente: 'crm' }, numeroDocumento: { valor: '1032454567', fuente: 'crm' }, edad: { valor: '34', fuente: 'cliente' } }, faltan: { apartar: [], traspaso: [] } });
    const { datos, deAntes } = unirFicha(null, f);
    assert.equal(datos?.nombres, 'Ana María');
    assert.equal(deAntes.edad, 34);
    assert.equal(documentoAMedias('1.032.454.567'), 'terminado en 4567');
  });

  it('corrección: «no, tengo 35» reemplaza al 34 en la ficha, con la conversación y el mensaje de origen', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm });
    await conv.turno('soy Laura Gómez, tengo 34', [registrar({ nombres: 'Laura', apellidos: 'Gómez', edad: 34 }), fin('Gracias, Laura.')], { mensajeId: '501' });
    await conv.turno('no, perdón, tengo 35', [registrar({ edad: 35, corrige: true }), fin('Listo, corregí tu edad.')], { mensajeId: '502' });
    const edades = crm.pedidos.flatMap((p) => p.campos.filter((c) => c.campo === 'edad'));
    assert.deepEqual(edades.map((c) => c.valor), ['34', '35']);
    assert.equal(edades[1]!.fuente, 'cliente');
    assert.equal(edades[1]!.chatwootMensajeId, '502');
    assert.equal(crm.campos['edad']!.valor, '35');
  });

  it('contradicción: un dato que choca sin que diga que corrige no se reemplaza; el modelo debe preguntar', async () => {
    const crm = crmConFicha();
    const conv = conversacion({ crm });
    await conv.turno('soy Laura Gómez, tengo 34', [registrar({ nombres: 'Laura', apellidos: 'Gómez', edad: 34 }), fin('Gracias, Laura.')]);
    let resultado = '';
    const { r } = await conv.turno('tengo 43 años', [
      registrar({ edad: 43 }),
      (m) => {
        resultado = String(m.at(-1)?.content);
        return fin('Antes me dijiste 34 y ahora 43: ¿cuál es tu edad?');
      },
    ]);
    assert.match(resultado, /pregúntale cuál es el correcto/);
    assert.equal(r!.datos?.edad, 34);
    assert.ok(!crm.pedidos.some((p) => p.campos.some((c) => c.campo === 'edad' && c.valor === '43')));
  });

  it('validación del CRM: el campo rechazado no queda y su mensaje le llega al modelo para explicárselo', async () => {
    const crm = crmConFicha({ rechaza: { numeroDocumento: 'Solo dígitos, entre 6 y 10, sin puntos ni espacios.' } });
    const conv = conversacion({ crm });
    let resultado = '';
    const { r } = await conv.turno('soy Laura Gómez, cc 52323819', [
      registrar({ nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819' }),
      (m) => {
        resultado = String(m.at(-1)?.content);
        return fin('Ese número no parece válido: ¿me lo confirmas, solo con dígitos?');
      },
    ]);
    assert.match(resultado, /Solo dígitos, entre 6 y 10/);
    assert.equal(r!.datos?.numeroDocumento ?? null, null);
    assert.equal(r!.datos?.nombres, 'Laura');
  });
});
