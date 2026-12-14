/**
 * P2 (verificación en vivo , NG4 y NG4B, conv. 627 y 633): «El equipo atiende el chat el
 * martes desde las 8:00 a. m.. Si es una urgencia, llama al 123.». El texto de Q5 ponía un punto detrás de `cuando`,
 * que ya termina en «a. m.». Ahora usa `textoCuandoEscribe` (que no lo duplica), y los demás textos que ponen un punto
 * detrás de una hora («a las 9:00 a. m.») usan `conPuntoFinal`. Todo sintético.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { conPuntoFinal } from '../src/motor/agenda-tiempo';
import { notaAgendaLista } from '../src/motor/agenda-perfil';
import { notaReservaIa, resumenDeAgenda } from '../src/motor/reglas';
import { textoUrgenteTrasTraspaso } from '../src/turnos/acuse-traspaso';
import { formatearMensaje } from '../src/turnos/formato';
import { textoCuandoEscribe } from '../src/turnos/horario';

/** Un punto doble tras «a. m.» o «p. m.» (con o sin espacio dentro). */
const PUNTO_DOBLE = /[ap]\. ?m\.\./;

describe('P2: nunca «a. m..»', () => {
  it('Q5: «es urgente» tras el traspaso (el texto de NG4 y NG4B)', () => {
    for (const cuando of ['el martes desde las 8:00 a. m.', 'mañana desde las 8:00 a. m.', 'hoy desde la 1:00 p. m.']) {
      const t = textoUrgenteTrasTraspaso(cuando);
      assert.doesNotMatch(t, PUNTO_DOBLE, t);
      // el traspaso es interno: sin cuándo atiende el equipo, solo «¿Me cuentas qué pasa?» (opción C).
      assert.ok(t.startsWith('¿Me cuentas qué pasa?'), t);
      assert.ok(!t.includes(textoCuandoEscribe(cuando)), t);
    }
    assert.match(textoUrgenteTrasTraspaso('en el siguiente horario de atención'), /^¿Me cuentas qué pasa\?/);
  });

  it('conPuntoFinal: lo mismo que textoCuandoEscribe (no duplica el punto de «a. m.»)', () => {
    assert.equal(conPuntoFinal('a las 9:00 a. m.'), 'a las 9:00 a. m.');
    assert.equal(conPuntoFinal('el martes'), 'el martes.');
    assert.equal(textoCuandoEscribe('el martes desde las 8:00 a. m.'), 'El equipo atiende el chat el martes desde las 8:00 a. m.');
  });

  it('las notas al equipo con una hora («a las 9:00 a. m.»)', () => {
    const d = { servicio: 'plan premium', dia: 'el martes 17 de noviembre', hora: 'a las 9:00 a. m.', nombre: true };
    for (const t of [notaAgendaLista(d), resumenDeAgenda(d), resumenDeAgenda(d, true), notaReservaIa(d, 'r-1'), notaReservaIa(d, 'r-1', ['agenda_ia:confirmar=plazo'])]) {
      assert.doesNotMatch(t, PUNTO_DOBLE, t);
      assert.match(t, /a las 9:00 a\. m\./, t);
    }
    // Sin hora, el punto sigue.
    assert.match(resumenDeAgenda({ ...d, hora: null }), /Hora: sin decir\. /);
  });

  it('lo que escriba el modelo tampoco sale con «p. m..» (formatearMensaje); los puntos suspensivos se respetan', () => {
    assert.equal(
      formatearMensaje('El negocio atiende sábados de 8:00 a. m. a 2:00 p. m.. Hoy domingo no hay atención.'),
      'El negocio atiende sábados de 8:00 a. m. a 2:00 p. m. Hoy domingo no hay atención.',
    );
    assert.equal(formatearMensaje('Te escribimos a las 9:00 a.m.. Gracias'), 'Te escribimos a las 9:00 a.m. Gracias');
    assert.equal(formatearMensaje('Nos vemos a las 3:00 p. m...'), 'Nos vemos a las 3:00 p. m...');
  });

  it('ningún texto del código pone un punto literal detrás de una hora o de «cuando» interpolados', () => {
    // `${cuando}.`, `${d.hora ?? …}.`, `${conTildes(d.hora) ?? …}.`, `${[d.dia, d.hora]…}.`: el valor puede terminar en «a. m.».
    const SOSPECHOSO = /\$\{\s*(?:cuando|conTildes\(d\.hora\)[^}]*|d\.hora[^}]*|\[d\.dia, d\.hora\][^}]*)\}\.(?=[\s`])/;
    const archivos = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? archivos(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    const malos = archivos(join(__dirname, '..', 'src')).flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .map((l, i) => [l, i + 1] as const)
        .filter(([l]) => SOSPECHOSO.test(l))
        .map(([, i]) => `${f}:${i}`),
    );
    assert.deepEqual(malos, []);
  });
});
