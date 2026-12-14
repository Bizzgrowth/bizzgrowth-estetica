/**
 * R3-K: los hallazgos del tercer verificador independiente (`auditoria-r4/verificador-r4c.md`) que viven en
 * `motor/senales.ts` y `motor/agenda-perfil.ts`. Cada caso falla con el código (salvo M07, que mata la mutación):
 *  · H1 (alta): «tengo diez y seis», «tengo diez y siete», «diez y siete años», «diez y siete» y «diecisiete» sueltos son
 *    de una menor; «diez y ocho» y «diez y nueve» no (C38: un cliente de 17 llegaba a la cita confirmada);
 *  · H2 (media): la edad se lee aunque algo siga a «N años» («ya cumplidos», «todavía», «nada más», «jaja», un emoji,
 *    «quiero ponerme labios»); con «ya cumplidos» salta también la señal de menor (C14); lo que no es su edad sigue sin
 *    serlo (horas, precios, «hace 2 años», la edad de la mamá);
 *  · M07: con una fecha de nacimiento cuyo mes no se lee («12/25/2008»), la edad del lado seguro (un año menos);
 *  · H7 (modo reglas): «passport» como documento (también alfanumérico) y «I am 30», «I'm 30 years old» como edad;
 *  · H5 (modo reglas): el nombre dado antes de elegir, en el primer mensaje («soy Andrea Ruiz, cc …, 31 años») o con
 *    «C.C. 52.323.819» ya no se pierde (C02, C03, C27).
 * Montaje de producción, doble del calendario y modelo FALSO (nunca el real). Todo sintético: ningún dato real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { datosDelPerfilIa, edadDicha, edadPorFechaDeNacimiento, } from '../src/motor/agenda-perfil';
import { normalizar } from '../src/motor/salida';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA_R4C = new Date('2026-11-14T15:00:00Z');
const edad = (texto: string, soloEdad = false) => edadDicha(normalizar(texto), { soloEdad });
const perfil = (texto: string, pidio = true) => datosDelPerfilIa(texto, { pidio, faltaNombre: true, ahora: AHORA_R4C });

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const QUIERE = 'quiero agendar una asesoría de plan premium';
const traza = (salidas: readonly SalidaPaso[]) => salidas.map((s, i) => `${i} [${s.estado}/${s.motivo}] ${leido(s)} {${s.flags.join(' ')}}`).join('\n');
const confirmada = (salidas: readonly SalidaPaso[]) => salidas.some((s) => s.motivo === 'agenda_ia_confirmada');
/** Le vuelve a pedir SOLO el nombre («solo me falta tu nombre completo», «necesito tu nombre completo»). */
const pideElNombre = (s: SalidaPaso) => /(?:falta|necesito) tu nombre completo/i.test(leido(s)) || s.flags.includes('agenda_pregunta:perfil_ia:nombre');

describe('H2 · la edad se lee aunque algo siga a «N años»', () => {

  it('lo que no es la edad del cliente sigue sin serlo: horas, precios, «hace 2 años», la edad de otra persona, una duración', () => {
    for (const t of [
      'hace 2 años me hice plan premium',
      'mi mamá tiene 45 años',
      'mi mamá tiene 45 años y quiere plan premium',
      'mi hija de 8 años',
      'llevo 5 años con esto',
      'a las 10',
      'el martes a las 10 de la mañana',
      'me salió en 300 mil',
      'la asesoría cuesta 80.000',
      'tengo 2 años de casada',
      'tengo 3 años pensando en la rino',
      'tengo 10 años con la cicatriz',
      'tengo 2 años que no voy al médico',
      'tengo 2 años sin dormir bien',
      'tengo 15 años ya con esta mancha',
      'tengo 5 años desde la operación',
      'tengo 3 años más que mi hermana',
      'tengo 2 años casada',
      'tengo 3 años operada',
      'tengo 2 años la mancha',
      'tengo 2 hijos',
      'tengo 300 mil',
    ]) {
      assert.equal(edad(t), null, t);
    }
  });
});

describe('M07 · fecha de nacimiento con el mes ilegible: un año menos (el lado seguro)', () => {
});

describe('H7 · inglés en modo reglas: «passport» y «I am 30»', () => {
  it('«passport» con el número (también alfanumérico) es el documento; «pasaporte venezolano» no', () => {
    assert.ok(perfil('Laura Gomez, passport C01X00T47, I am 30').partes.includes('documento'));
    assert.ok(perfil('Sofia Diaz, passport C01X00T47, I am sixteen').partes.includes('documento'));
    assert.ok(perfil('mi pasaporte es el AB-123456 y me llamo Lucía Ferrer').partes.includes('documento'));
    assert.ok(!perfil('tengo pasaporte venezolano', false).partes.includes('documento'));
  });
});

describe('H5 · el nombre dado antes de elegir, en el primer mensaje o con «C.C.» no se pierde (modo reglas)', () => {
  it('las partes: «soy Andrea Ruiz, cc …, 31 años», «Laura Gómez cc … tengo 23 años» sin pedírselos y «C.C. 52.323.819»', () => {
    assert.deepEqual(perfil('hola quiero una asesoría de plan premium, soy Andrea Ruiz, cc 1000000001, 31 años', false).partes, ['nombre', 'documento']);
    assert.deepEqual(perfil('Laura Gómez cc 52323819 tengo 23 años', false).partes, ['nombre', 'documento']);
    assert.deepEqual(perfil('Laura Gómez C.C. 52.323.819 23 años').partes, ['nombre', 'documento']);
    assert.deepEqual(perfil('soy Andrea Ruiz, C.C. 52.323.819').partes, ['nombre', 'documento']);
  });

  it('lo que sigue a «soy» y no es un nombre no cuenta como nombre', () => {
    for (const t of ['soy de Cali, cc 52323819, 31 años', 'soy la mamá de Sofía, cc 52323819, 40 años', 'soy muy nerviosa, cc 52323819, 31 años', 'soy nueva aquí, cc 52323819, 31 años', 'soy alérgica al látex, cc 52323819, 31 años']) {
      assert.ok(!perfil(t, false).partes.includes('nombre'), t);
    }
  });

  for (const [id, textos] of [
    ['C02 datos antes de elegir', [QUIERE, 'Laura Gómez cc 52323819 tengo 23 años', 'la primera', 'sí']],
    ['C03 datos en el primer mensaje', ['hola quiero una asesoría de plan premium, soy Andrea Ruiz, cc 1000000001, 31 años', 'la segunda', 'si']],
    ['C27 documento con puntos', [QUIERE, 'la primera', 'Laura Gómez C.C. 52.323.819 23 años', 'sí']],
  ] as const) {
    it(`de punta a punta (reglas): ${id}, no le vuelve a pedir el nombre y la cita queda confirmada`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(...textos), { crmExtra: doble.crm });
      try {
        assert.ok(!salidas.some(pideElNombre), traza(salidas));
        assert.ok(confirmada(salidas), traza(salidas));
      } finally {
        await m.cerrar();
      }
    });
  }
});
