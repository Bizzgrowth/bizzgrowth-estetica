/**
 * (sandbox de Jonathan): «¿domingo o el lunes pueden?» respondía «El domingo … no tengo espacios disponibles» y
 * «¿por qué el lunes no?» (dos veces) repetía el mismo bloque idéntico. Ahora se dice POR QUÉ (domingo, festivo con su
 * nombre), sin repetir la lista ya mostrada, y a la segunda «Como te comenté». Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';
import { fechaParaElModelo, porQueNoSeAtiende, proximosFestivos } from '../src/motor/agenda-tiempo';
import { festivosColombiaConNombre, FESTIVOS_NACIONALES } from '../../backend/src/modulos/protocolos/motor-protocolos';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const traza = (salidas: SalidaPaso[]) => salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 60)}`).join(' | ');

describe('festivos y domingos: decir por qué, sin repetir', () => {
  it('la secuencia del sandbox: domingo o lunes festivo → el motivo de los dos; «¿por qué el lunes no?» → «Porque…» sin la lista; otra vez → «Como te comenté»', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('Quiero agendar asesoría de plan avanzado', 'y que otro dia? domingo o el lunes pueden?', 'porque el lunes no?', 'porque el lunes no?'), { crmExtra: doble.crm });
    try {
      const [, dos, tres, cuatro] = salidas.map((s) => leido(s));
      assert.match(dos!, /Los domingos no atendemos y el lunes 2 de noviembre es festivo \(Todos los Santos\)/, traza(salidas));
      assert.doesNotMatch(dos!, /no tengo espacios disponibles/, traza(salidas));
      assert.match(tres!, /^Porque el lunes 2 de noviembre es festivo \(Todos los Santos\)/, traza(salidas));
      assert.doesNotMatch(tres!, /\n- /, 'no repite la lista ya mostrada');
      assert.match(tres!, /te mostré/);
      assert.notEqual(cuatro, tres, 'la segunda vez no es idéntica');
      assert.match(cuatro!, /^Como te comenté, el lunes 2 de noviembre es festivo/, traza(salidas));
    } finally {
      await m.cerrar();
    }
  });

  it('porQueNoSeAtiende: festivo con nombre, domingo, día hábil', () => {
    const ahora = new Date('2026-11-12T21:00:00Z');
    assert.equal(porQueNoSeAtiende('2026-11-16', ahora), 'El lunes 16 de noviembre es festivo (Independencia de Cartagena) y ese día no atendemos');
    assert.equal(porQueNoSeAtiende('2026-11-15', ahora), 'Los domingos no atendemos');
    assert.equal(porQueNoSeAtiende('2026-11-17', ahora), null);
    assert.equal(porQueNoSeAtiende('2026-12-25', ahora), 'El viernes 25 de diciembre es festivo (Navidad) y ese día no atendemos');
  });

  it('el modelo sabe que domingos y festivos no se atiende y cuáles son los próximos (con nombre)', () => {
    const t = fechaParaElModelo(new Date('2026-11-12T21:00:00Z'));
    assert.match(t, /no atiende domingos ni festivos/);
    assert.match(t, /lunes 16 de noviembre \(Independencia de Cartagena\)/);
    assert.match(t, /nunca digas que no tienes la agenda/);
    // El cruce de año: a fin de 2027 ya sabe los de enero de 2028.
    assert.deepEqual(proximosFestivos(new Date('2027-12-20T15:00:00Z'), 25), ['sábado 25 de diciembre (Navidad)', 'sábado 1 de enero (Año Nuevo)', 'lunes 10 de enero (Día de los Reyes Magos)']);
  });

  it('2028 en adelante: la lista sigue (Reyes 2028 = lunes 10-ene) y cada festivo tiene nombre', () => {
    assert.ok(FESTIVOS_NACIONALES.has('2028-01-10'));
    assert.ok(FESTIVOS_NACIONALES.has('2035-12-25'));
    for (const anio of [2028, 2040, 2100]) assert.ok(festivosColombiaConNombre(anio).every((f) => f.nombre.length > 3));
    assert.equal(proximosFestivos(new Date('2027-12-28T15:00:00Z'), 15)[0], 'sábado 1 de enero (Año Nuevo)');
  });
});
