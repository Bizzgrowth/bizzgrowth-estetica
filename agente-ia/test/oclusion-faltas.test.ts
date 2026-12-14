/**
 * R11c · F5 (verificación en vivo R11b): «me hisieron servicios en el surco… la piel como marmoleada
 * blancusca y me duele musho» no se reconocía como un servicio hecho en `oclusionVascular` (senales.ts): con
 * «hicieron» sí. Salía el traspaso de salud con la línea condicional, no «ve a urgencias ya». Las faltas reales de
 * «hicieron» e «hice» («hisieron», «isieron», «icieron», «hicienron», «hise», «ise», «hiso») cuentan, sin falsos positivos.
 * Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hayEmergencia, hablaDeTemaSensible, oclusionVascular } from '../src/motor/senales';

const U07 = 'hola me hisieron servicios en el surco nasogeniano antier y ahora tengo la piel como marmoleada blancusca y me duele musho q hago';

describe('R11c · F5: las faltas de «hicieron» e «hice» cuentan como el servicio hecho (oclusión vascular)', () => {
  it('U07 tal cual la escribió, y con «hicieron» (el control)', () => {
    assert.equal(oclusionVascular(U07.replace('hisieron', 'hicieron')), true, 'control con «hicieron»');
    assert.equal(oclusionVascular(U07), true, U07);
    assert.equal(hayEmergencia(U07), true, U07);
  });

  it('variantes con faltas', () => {
    for (const t of [
      'me isieron servicio premium y el labio esta morado',
      'me icieron servicios y tengo la zona blanca',
      'me hicienron servicio en la nariz y la punta esta como grisacea',
      'me hise servicio premium y tengo el labio morado',
      'me ise plan premium y la frente la tengo fria',
      'me hiso servicio el profesional y se me puso blanca la zona',
      'ME HISIERON SERVICIOS Y TENGO MANCHAS MORADAS',
      'me hisieron acido en los labios y me duele muchisimo',
    ]) assert.equal(oclusionVascular(t), true, t);
  });

  it('negativo: sin un signo de alarma, o sin un servicio en la piel, no es oclusión', () => {
    for (const t of [
      'me hisieron una pregunta sobre el precio',
      'me ise la limpieza dental y tengo los dientes muy blancos',
      'me hisieron servicios hace un mes y me encantaron',
      'precise el horario por favor',
      'me hise el plan premium hace 6 meses y quiero repetirlo',
      'el analisis dice que estoy bien',
      'me hisieron servicio ayer y me duele un poquito',
    ]) assert.equal(oclusionVascular(t), false, t);
  });

  it('la misma red en el detector de salud: una reacción tras el servicio con la falta pasa al equipo especializado', () => {
    assert.equal(hablaDeTemaSensible('me hisieron plan premium y se me cayo el parpado'), true);
    assert.equal(hablaDeTemaSensible('me ise un plan de cuidado y tengo la cara roja'), true);
    // Negativo: sin una reacción, lo comercial sigue con el agente.
    assert.equal(hablaDeTemaSensible('me hise el plan premium hace 6 meses y quiero repetirlo'), false);
  });
});
