/**
 * R3-K · Palabras que nunca son un nombre ni un apellido (`motor/palabras-que-no-son-nombre.ts`) y su uso
 * en `validarDatosAgenda`: «Puta Zorra», «Zorra Gómez», «Hijueputa Malparida», «Perra López» o «María Puta» se aceptaban
 * como nombre del cliente. Por palabra completa: los nombres y apellidos reales que contienen esas letras pasan.
 * Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DatosAgendaExtraidos } from '../src/llm/extractor-agenda';
import { noEsNombre } from '../src/motor/palabras-que-no-son-nombre';
import { validarDatosAgenda } from '../src/motor/validar-datos';

const vacio: DatosAgendaExtraidos = {
  nombres: null,
  apellidos: null,
  tipoDocumento: null,
  numeroDocumento: null,
  edad: null,
  fechaNacimiento: null,
  datosDe: 'incierto',
  eleccion: null,
  servicio: null,
  correccion: false,
  ambiguo: false,
};
const validar = (o: Partial<DatosAgendaExtraidos>) => validarDatosAgenda({ ...vacio, ...o }, '2026-11-14', { ofrecidas: [], catalogo: [] });

/** Nombres y apellidos reales de Colombia (inventadas las combinaciones) que contienen o se parecen a palabras del léxico. */
const NOMBRES_REALES = [
  'María', 'José', 'Luz Marina', 'Ana María', 'Laura', 'Sofía', 'Valentina', 'Camila', 'Daniela', 'Paula Andrea', 'Juan Carlos', 'la revisión Felipe',
  'Linda', 'Reina', 'Nina', 'Mona', 'Nena', 'Princesa', 'Negra', 'Bella', 'Cielo', 'Rosa', 'Blanca', 'Dolores', 'Mercedes', 'Consuelo', 'Socorro', 'Piedad',
  'Soledad', 'Concepción', 'Ángel', 'Jesús', 'Maricela', 'Marisol', 'Maritza', 'Mariana', 'Mario', 'Pola', 'Perla', 'Zulma', 'Yurani', 'Emma',
  'Anna', 'Aarón', 'Isaac', 'Vanessa', 'Jessica', 'Allison', 'Gracia', 'Amparo', 'Milagros', 'Luz', 'Paz', 'Cruz', 'Flor',
];
const APELLIDOS_REALES = [
  'Puentes', 'Zorrilla', 'Zorro', 'Perrone', 'Perea', 'Perilla', 'Perdomo', 'Gordillo', 'Bobadilla', 'Marín', 'Marulanda', 'Mariño', 'Vergara', 'Culma',
  'Penagos', 'Peña', 'Peñaloza', 'Pinto', 'Pitalúa', 'Cabeza', 'Cabezas', 'Barriga', 'Cuello', 'Concha', 'Calvo', 'Delgado', 'Rubio', 'Moreno', 'Blanco',
  'Bueno', 'Rico', 'Guerra', 'Vaca', 'Toro', 'León', 'Cordero', 'Becerra', 'Cuervo', 'Mora', 'Flores', 'Cano', 'Pardo', 'Gil', 'Chica', 'Loaiza', 'Zapata',
  'Mondragón', 'Chimbí', 'Tetay', 'Cucalón', 'Rojas', 'Putumayo', 'Locarno', 'Bobb', 'Sapuyes', 'Rativa', 'Feoli', 'Gómez', 'Pérez', 'Rodríguez',
  'Saavedra', 'Carrillo', 'Lloreda', 'Acosta', 'Ossa', 'Pizarro', 'Mesa', 'Mejía', 'Popó', 'Cerda', 'Patrón', 'Amórtegui',
];

describe('R3-K · noEsNombre: palabras que nunca son un nombre ni un apellido', () => {
  it('groserías e insultos, con variantes, diminutivos, plurales, faltas de ortografía y letras repetidas', () => {
    for (const texto of [
      'Puta', 'puto', 'Putica', 'putita', 'putas', 'PUTAAA', 'puuuta', 'puuta', 'Zorra', 'zorrita', 'zorras', 'zorrra', 'zzorra', 'Perra', 'perrita', 'perraaa', 'perrrra',
      'Gonorrea', 'gonorreas', 'gonorreaaa', 'Malparida', 'malparido', 'malparidos', 'Hijueputa', 'hijueputas', 'hijoeputa', 'hijodeputa', 'jueputa', 'hpta', 'HP', 'hdp',
      'Marica', 'marika', 'maricón', 'maricona', 'Guisa', 'guiso', 'ñero', 'ñera', 'Boba', 'bobo', 'bobas', 'bobita', 'Estúpida', 'estupido', 'estúpidas', 'Idiota', 'idiotas',
      'imbécil', 'imbéciles', 'tarada', 'pirobo', 'piroba', 'careverga', 'carechimba', 'caremonda', 'mondá', 'verga', 'chimba', 'culo', 'culicagada', 'mierda', 'mierdaaa',
      'pendeja', 'pendejo', 'güevón', 'guevona', 'huevón', 'webon', 'cabrón', 'cabrona', 'coño', 'bruta', 'tonta', 'loca', 'fea', 'baboso', 'desgraciada', 'basura', 'maldita',
      'cacorro', 'sapa', 'lambona', 'mamona', 'fuck', 'bitch',
    ]) {
      assert.equal(noEsNombre(texto), true, texto);
    }
  });

  it('apodos y piropos, partes del cuerpo y palabras sexuales, servicio y pruebas', () => {
    for (const texto of [
      'Gorda', 'gordita', 'gordo', 'flaca', 'flaquita', 'negrita', 'monita', 'muñeca', 'bebé', 'bebecita', 'baby', 'bb', 'diosa', 'Mamacita', 'mamasita', 'mami', 'papi', 'papacito',
      'amor', 'amorcito', 'cariño', 'tesoro', 'hermosa', 'preciosa', 'bonita', 'guapa', 'bombón', 'reinita', 'cosita', 'chiquita', 'mi amor', 'Mi Vida', 'mi reina', 'mi cielo',
      'mi amooor', 'parcera', 'vecina', 'señora', 'profesional',
      'teta', 'tetas', 'tetona', 'culo', 'nalgas', 'vagina', 'pene', 'chocha', 'cuca', 'panocha', 'pija', 'polla', 'picha', 'sexo', 'sexy', 'porno', 'nariz', 'boca', 'labios',
      'ojos', 'piernas', 'abdomen', 'cintura', 'pecho', 'senos', 'glúteos', 'cabello',
      'prueba', 'test', 'testing', 'demo', 'ejemplo', 'nombre', 'apellido', 'usuario', 'cliente', 'fulana', 'fulanita', 'mengano', 'xxx', 'asdf', 'qwerty', 'abc', 'nn',
      'ninguno', 'nadie', 'anónimo', 'hola', 'gracias', 'jajaja', 'null', 'undefined', 'sin nombre', 'no sé', 'no tengo',
    ]) {
      assert.equal(noEsNombre(texto), true, texto);
    }
  });

  it('una sola palabra del léxico basta, en cualquier posición', () => {
    for (const texto of ['Puta Zorra', 'Zorra Gomez', 'Hijueputa Malparida', 'Perra Lopez', 'Maria Puta', 'María José la Perra', 'Laura-Gorda', "Ana D'Puta"]) assert.equal(noEsNombre(texto), true, texto);
  });

  it(`por palabra completa: ${NOMBRES_REALES.length} nombres y ${APELLIDOS_REALES.length} apellidos reales pasan`, () => {
    assert.ok(NOMBRES_REALES.length + APELLIDOS_REALES.length >= 40);
    for (const texto of [...NOMBRES_REALES, ...APELLIDOS_REALES]) assert.equal(noEsNombre(texto), false, texto);
    for (const texto of ['Luz Marina Puentes Zorrilla', 'Linda Reina Gordillo Bobadilla', 'María del Pilar Marín Perrone', 'Ana Lucía Cabeza Barriga', 'José Ángel Vergara Culma']) {
      assert.equal(noEsNombre(texto), false, texto);
    }
  });
});

describe('R3-K · validarDatosAgenda rechaza un nombre o un apellido que no es real', () => {

  it('los nombres reales siguen pasando; una cifra sigue siendo «no es un nombre de solo letras»', () => {
    for (const [nombres, apellidos] of [
      ['Luz Marina', 'Puentes Zorrilla'],
      ['Linda', 'Gordillo Bobadilla'],
      ['Reina', 'Marín Perrone'],
      ['María José', 'Cabeza Barriga'],
      ['Mona', 'Vergara'],
    ]) {
      const d = validar({ nombres, apellidos });
      assert.deepEqual([d.nombres, d.apellidos, d.rechazados.length, d.partes.includes('nombre')], [nombres, apellidos, 0, true], `${nombres} ${apellidos}`);
    }
    assert.deepEqual(validar({ nombres: 'Laura2', apellidos: 'Gómez' }).rechazados, [{ campo: 'nombres', motivo: 'no es un nombre de solo letras' }]);
  });
});
