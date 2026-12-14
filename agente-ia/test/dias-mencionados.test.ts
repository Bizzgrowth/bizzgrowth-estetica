/**
 * H-R8-1 (verificador R; casos y): «la que sea en la mañana» o «¿tienes algo el sábado en la mañana?»
 * un sábado (o la víspera de un festivo) recibían «Mañana es domingo y los domingos no atendemos». `diasMencionados`
 * recorría el texto con el «mañana» suelto de DIA_AGENDA sin quitar antes las horas y las partes del día, y «en la mañana»
 * contaba como el día siguiente. Ahora las quita primero (como `datosDeAgenda`). Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diasMencionados, pasoDeAgenda, type EstadoAgenda } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { franjasDeLaSemana } from './apoyo-agenda';

/** Sábado, 18:00 de la ciudad del negocio (el lunes 16 es festivo). */
const SABADO = new Date('2026-11-14T23:00:00Z');
/** Domingo, 10:00 de la ciudad del negocio: víspera del festivo del lunes 16. */
const VISPERA = new Date('2026-11-15T15:00:00Z');
/** Martes, 10:00 de la ciudad del negocio (día hábil normal). */
const MARTES = new Date('2026-11-17T15:00:00Z');
const dias = (t: string, ahora: Date) => diasMencionados(normalizar(t), ahora);

describe('H-R8-1 · diasMencionados: «en la mañana» no es «mañana»', () => {
  it('la parte del día no es un día (sábado, víspera de festivo y día hábil)', () => {
    for (const ahora of [SABADO, VISPERA, MARTES]) {
      for (const t of ['la que sea en la mañana', 'en la mañana', 'por la mañana', 'en la mañanita', 'prefiero en la mañana', 'mejor por la mañanita', 'cualquiera en las mañanas', 'a las 10 de la mañana']) {
        assert.deepEqual(dias(t, ahora), [], `${t} (${ahora.toISOString()})`);
      }
    }
  });

  it('«mañana», «pasado mañana», «mañana en la tarde» y «mañana en la mañana» sí son días', () => {
    assert.deepEqual(dias('mañana', SABADO), ['2026-11-15']);
    assert.deepEqual(dias('pasado mañana', SABADO), ['2026-11-16']);
    assert.deepEqual(dias('mañana en la tarde', SABADO), ['2026-11-15']);
    assert.deepEqual(dias('mañana en la mañana', SABADO), ['2026-11-15']);
    assert.deepEqual(dias('mañana a las 10 de la mañana', MARTES), ['2026-11-18']);
    assert.deepEqual(dias('¿puede ser mañana por la mañana?', VISPERA), ['2026-11-16']);
  });

  it('el día nombrado sigue contando con su franja («el sábado en la mañana», «el martes por la mañana o el miércoles»)', () => {
    assert.deepEqual(dias('¿tienes algo el sábado en la mañana?', MARTES), ['2026-11-21']);
    assert.deepEqual(dias('el martes por la mañana o el miércoles', SABADO), ['2026-11-17', '2026-11-18']);
  });
});

describe('H-R8-1 · la oferta no empieza con «Mañana es domingo…» si pidió «en la mañana»', () => {
  const franjas = franjasDeLaSemana('2026-11-17', 10).map((f) => ({ inicio: f.inicio, fin: f.fin, cupoLibre: f.capacidad - f.ocupacion }));
  const antes: EstadoAgenda = {
    servicio: 'plan premium',
    dia: null,
    hora: null,
    nombre: false,
    enCurso: true,
    ofrecida: true,
    ultimaPregunta: 'franja',
    repeticiones: 1,
    ofrecidasIa: franjas.slice(0, 3).map((f) => f.inicio),
  };
  for (const [nombre, ahora] of [
    ['sábado', SABADO],
    ['víspera de festivo', VISPERA],
  ] as const) {
    it(`${nombre}: «la que sea en la mañana» → horarios de la mañana, sin «Mañana es…»`, () => {
      const s = pasoDeAgenda(antes, 'la que sea en la mañana', [], { agendaIa: { franjas, pedida: null }, perfilIa: true, ahora });
      assert.ok(s.texto, 'responde la agenda');
      assert.doesNotMatch(s.texto!, /Mañana es (?:domingo|festivo|el lunes)|domingos no atendemos|es festivo/, s.texto!);
      assert.match(s.texto!, /a\. m\./, s.texto!);
    });
  }
  it('sábado: «mañana» a secas sí dice que mañana es domingo', () => {
    const s = pasoDeAgenda(antes, 'mañana', [], { agendaIa: { franjas, pedida: null }, perfilIa: true, ahora: SABADO });
    assert.match(s.texto ?? '', /Mañana es domingo y los domingos no atendemos/, s.texto ?? '');
  });
});
