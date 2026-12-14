/**
 * prueba del equipo en el sandbox: ofrecidas viernes 11:00 a. m., viernes 1:00 p. m. y sábado 9:00 a. m.;
 * el cliente escribió «la de la 1 de la tarde» y la IA apartó y CONFIRMÓ las 11:00, porque «la 1» casaba con «la
 * primera». Una hora dicha manda sobre el orden; una hora con contexto nunca es el número de una opción; «la 1» suelto con
 * una ofrecida a la 1 en otra posición es ambiguo y no se adivina. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { eleccionEntreOfrecidas } from '../src/motor/agenda-ia';
import { resolverHora } from '../src/motor/agenda-tiempo';
import { normalizar } from '../src/motor/salida';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const OFRECIDAS = ['2026-11-13T11:00:00-05:00', '2026-11-13T13:00:00-05:00', '2026-11-14T09:00:00-05:00'];
/**
 * Como en el motor: el texto normalizado y la hora que el motor extrae del mensaje. El motor solo saca una hora cuando
 * viene con contexto («a la 1», «1 de la tarde», «1 pm»); un número suelto («1», «opción 1», «la 1») no es una hora.
 */
const CON_CONTEXTO = /\b(?:a|de) las? |\d ?(?:a\.? ?m|p\.? ?m)\b|de la (?:manana|mañana|tarde|noche)/i;
const elegir = (texto: string, ofrecidas = OFRECIDAS, fecha: string | null = null) =>
  eleccionEntreOfrecidas(normalizar(texto), ofrecidas, fecha, CON_CONTEXTO.test(texto) ? resolverHora(texto) : null);

describe('elegir entre las ofrecidas: la hora dicha manda sobre el orden', () => {
  it('el caso del sandbox: «la de la 1 de la tarde» es la 1:00 p. m., no la primera', () => {
    assert.equal(elegir('la de la 1 de la tarde'), OFRECIDAS[1]);
  });

  it('otras formas de decir la hora', () => {
    for (const texto of ['a la 1', 'a la 1 pm', 'la de la 1 p. m.', 'la de la una de la tarde', 'a la una', 'quiero la de la 1', 'la 1 de la tarde por favor']) {
      assert.equal(elegir(texto), OFRECIDAS[1], texto);
    }
    assert.equal(elegir('la de las 11'), OFRECIDAS[0]);
    assert.equal(elegir('la de las 9 del sábado', OFRECIDAS, '2026-11-14'), OFRECIDAS[2]);
  });

  it('el orden sigue funcionando', () => {
    assert.equal(elegir('la primera'), OFRECIDAS[0]);
    assert.equal(elegir('la segunda'), OFRECIDAS[1]);
    assert.equal(elegir('la tercera'), OFRECIDAS[2]);
    assert.equal(elegir('la última'), OFRECIDAS[2]);
    assert.equal(elegir('opción 1'), OFRECIDAS[0]);
  });

  it('«la 1» o «1» suelto con una ofrecida a la 1 en otra posición: ambiguo, no adivina', () => {
    assert.equal(elegir('la 1'), null);
    assert.equal(elegir('1'), null);
  });

  it('«la 2» suelto sin ninguna ofrecida a las 2: es la segunda', () => {
    assert.equal(elegir('la 2'), OFRECIDAS[1]);
    assert.equal(elegir('2'), OFRECIDAS[1]);
  });

  it('una hora con contexto que no se ofreció no se toma por un orden', () => {
    const sinLaUna = ['2026-11-13T09:00:00-05:00', '2026-11-13T10:00:00-05:00', '2026-11-13T11:00:00-05:00'];
    assert.equal(elegir('la de la 1 de la tarde', sinLaUna), null);
    assert.equal(elegir('a las 2', sinLaUna), null);
  });
});

describe('el motor completo aparta la hora que dijo, no la primera', () => {
  it('«la de la X de la tarde» aparta la franja de esa hora', async () => {
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 14), ahora: () => new Date(INICIO_MS) });
    const { salidas, m } = await correr([{ texto: 'Hola, quiero agendar una asesoría de plan premium para mañana en la tarde' }], { crmExtra: doble.crm });
    try {
      const ofrecidas = salidas[0]!.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
      assert.ok(ofrecidas.length >= 2, leido(salidas[0]!));
      // La que NO es la primera, dicha por su hora («la de las 3 de la tarde»).
      const objetivo = ofrecidas[1]!;
      const hora = Number(objetivo.slice(11, 13));
      const texto = `la de las ${hora > 12 ? hora - 12 : hora} de la ${hora >= 12 ? 'tarde' : 'mañana'}`;
      const t = m.trabajo({ conversacion: '9281', texto, enS: 600 } as never, '79950');
      await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      await m.casos.procesar(t);
      const apartar = doble.llamadas.filter((l) => l.ruta === 'apartar');
      assert.equal(apartar.length, 1, texto);
      assert.equal(Date.parse((apartar[0]!.cuerpo as { inicio: string }).inicio), Date.parse(objetivo), `${texto} → ${JSON.stringify(apartar[0]!.cuerpo)}`);
    } finally {
      await m.cerrar();
    }
  });
});
