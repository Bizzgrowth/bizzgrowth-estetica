/**
 * con `AGENTE_EXTRACCION=modelo`, el resumen antes de confirmar le lee al cliente su
 * nombre, su documento y su edad. Esos valores viven solo en la memoria volátil de 24 h (C3): ni la base `agente` (ni
 * siquiera de paso, en `turnos.respuesta_pendiente` mientras se envía: la base tiene WAL y copias), ni el historial que
 * ve el modelo que conversa. Se registran todas las sentencias que escriben en la base durante la corrida. Todo
 * sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, PuertoModelo } from '../src/llm/cliente';
import type { DatosAgendaExtraidos } from '../src/llm/extractor-agenda';
import { MemoriaHistorial } from '../src/llm/historial';
import { textoResumenConfirmar } from '../src/motor/agenda-ia';
import { textoResumenConDatos } from '../src/motor/reglas';
import type { DatosValidados } from '../src/motor/validar-datos';
import { respuestaParaLaBase, sinLosDatosDelResumen } from '../src/turnos/casos-turno';
import { redisEnMemoria } from './apoyo';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const QUIERE = 'quiero agendar una asesoría de plan premium';
const TERCERA = '2026-10-27T12:00:00-05:00';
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
const DATOS = 'Isabel Quintero Ospina, cédula 1.000.000.001, tengo 31';
/** Los valores (y sus formas) que no pueden quedar fuera de la memoria volátil. */
const VALORES = /Isabel|Quintero|Ospina|1000000001|1\.020\.304\.050|31 años/i;

function extractor(): PuertoModelo {
  const respuestas: Record<string, Partial<DatosAgendaExtraidos>> = {
    'la tercera': { eleccion: TERCERA },
    [DATOS]: { nombres: 'Isabel', apellidos: 'Quintero Ospina', tipoDocumento: 'CC', numeroDocumento: '1000000001', edad: 31, datosDe: 'ella' },
  };
  return {
    async completar(mensajes: MensajeModelo[]) {
      const ultimo = String(mensajes[1]?.content ?? '').split('\n').at(-1)?.replace(/^- /, '') ?? '';
      return { mensaje: { role: 'assistant', content: JSON.stringify({ ...vacio, ...(respuestas[ultimo] ?? {}) }) }, tokensEntrada: 1, tokensSalida: 1 };
    },
  };
}

describe('el resumen con los datos no deja los valores en la base ni en el historial del modelo', () => {

  it('respuestaParaLaBase (pura): sin la cláusula de los datos; sin valores reconocibles, tal cual; con valores sueltos, nada', () => {
    const datos = { nombres: 'Isabel', apellidos: 'Quintero Ospina', numeroDocumento: '1000000001', edad: 31 };
    const generico = textoResumenConfirmar(TERCERA, AHORA);
    const conDatos = generico.replace(' en la ', ' a nombre de Isabel Quintero Ospina, CC 1000000001, 31 años, en la ');
    assert.notEqual(conDatos, generico);
    assert.equal(respuestaParaLaBase(conDatos, datos), generico, 'el resumen de siempre, sin la cláusula de los datos');
    assert.equal(respuestaParaLaBase('¿Qué día te queda mejor?', datos), '¿Qué día te queda mejor?');
    assert.equal(respuestaParaLaBase('Listo, Isabel, ya casi', datos), 'Listo, Isabel, ya casi', 'el nombre de pila solo, como hoy');
    assert.equal(respuestaParaLaBase('Listo, Isabel Quintero, ya casi', datos), null, 'el nombre completo fuera del resumen: no se guarda');
    assert.equal(respuestaParaLaBase('Con tus 31 años puedes', datos), null);
    assert.equal(respuestaParaLaBase('Tu documento 1000000001 quedó', datos), null);
    assert.equal(respuestaParaLaBase(null, datos), null);
    assert.equal(respuestaParaLaBase('Hola 🌸', null), 'Hola 🌸');
  });
});
