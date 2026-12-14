/**
 * (caso dorado en vivo sobre producción): N12 «quiero asesoría para plan personalizado» → con los datos
 * dados, «antes de apartar, ¿la asesoría es para plan personalizado, ¿cierto?»; N13 «servicios para los surcos nasogenianos»
 * → «¿qué te gustaría valorar?» hasta el final, sin apartar. Si ELLA escribió el nombre del servicio del catálogo del
 * CRM, ya lo eligió (sin sinónimos de conocimiento/: H09). Modelo falso; datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { palabrasDelNombre } from '../src/cerebro/herramientas';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));
const HORARIOS = { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] };

describe('el servicio que ella nombró es su elección', () => {

  it('si no lo nombró (lo dedujo el modelo de «garantÃ­a»), sigue la regla: ella lo elige o lo confirma', async () => {
    const conv = conversacion({ exigirDatos: true });
    await conv.turno('soy Marta Rojas, cc 52323819, 40 años, quiero extender la garantÃ­a', [
      herramienta(['registrar_datos', { nombres: 'Marta', apellidos: 'Rojas', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 40 }], ['buscar_servicio', { consulta: 'garantÃ­a' }], ['ver_horarios', {}]),
      fin('Gracias, Marta 🌸 Estos son los espacios…', HORARIOS),
    ]);
    const { r } = await conv.turno('la primera', [herramienta(['apartar_horario', { opcion: 1, servicio: 'Plan personalizado', eligioElla: false }]), fin('¿La asesoría sería para plan personalizado?')]);
    assert.equal(conv.crm.llamadas.apartar.length, 0);
    assert.ok(!r!.flags.includes('agenda:servicio_nombrado_por_ella'));
  });
});
