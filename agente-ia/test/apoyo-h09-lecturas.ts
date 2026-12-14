/**
 * prueba de arquitectura dinámica (la corre `test/conocimiento-del-crm.test.ts` en un proceso aparte): después de
 * cargar los módulos, vigila TODAS las lecturas de archivos y corre tres turnos del cerebro con IA (con el revisor): uno con
 * las herramientas de conocimiento, uno de agenda y uno con el CRM caído. El CRM falso trae su conocimiento escrito aquí
 * (no el sembrado desde los JSON). Imprime en la última línea un JSON con las lecturas de `conocimiento/*.json` vistas y
 * su pila (quién leyó).
 * No es un archivo `.test.ts`: el runner no lo corre solo.
 */
import fs from 'node:fs';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { revisorParaElCerebro } from '../src/revisor/cerebro';
import { AHORA, conocimientoCaido, conversacion, crmFalso, herramienta, modeloRevisorRealista, texto } from './cerebro-herramientas-apoyo';

const DE_CONOCIMIENTO = /[\\/]conocimiento[\\/](?:[^\\/]+[\\/])*[^\\/]+\.json$/i;
const lecturas: { archivo: string; pila: string[] }[] = [];
const vigilar = <F extends (...a: never[]) => unknown>(nombre: string, f: F): F =>
  ((...a: Parameters<F>) => {
    const ruta = String(a[0] ?? '');
    if (DE_CONOCIMIENTO.test(ruta)) {
      // La pila (normalizada a `src/...`), para saber quién lee y si es una excepción listada.
      const pila = (new Error().stack ?? '').split('\n').slice(2, 12).map((l) => l.trim().replace(/^.*[\\/]src[\\/]/, 'src/').replace(/\\/g, '/'));
      lecturas.push({ archivo: ruta.replace(/^.*[\\/]conocimiento[\\/]/i, 'conocimiento/').replace(/\\/g, '/'), pila });
    }
    return f(...a);
  }) as F;

const crmConocimiento = {
  agenteCatalogoBuscar: async () => ({ resultados: [{ nombre: 'Plan premium de prueba', resumen: 'Qué es: ficha de prueba del CRM.', precioDecible: null }], siPreguntanPor: [] }),
  agenteCatalogoIndice: async () => ({ servicios: ['Plan premium de prueba'], noSeHace: [{ pregunta: 'Algo de prueba', servicio: null }] }),
  agenteNegocio: async () => ({ datos: [{ tema: 'Parqueadero', valor: 'Dato de prueba del CRM.' }] }),
  agenteNegocioCategoria: async (categoria: string) => ({ temas: [{ clave: categoria === 'datos_negocio' ? 'negocio-parqueadero' : 'regla-dolor', categoria, tema: 'Tema', valor: 'Dato de prueba del CRM.', porConfirmar: false }] }),
  agenteReglas: async () => ({ reglas: [{ tema: 'precio', texto: 'Regla de prueba del CRM.' }] }),
};

async function main(): Promise<void> {
  relojAgenda.ahora = () => AHORA;
  // Desde aquí, cualquier lectura de un JSON de conocimiento/ cuenta (los módulos ya están cargados).
  fs.readFileSync = vigilar('readFileSync', fs.readFileSync);
  fs.existsSync = vigilar('existsSync', fs.existsSync);
  fs.promises.readFile = vigilar('promises.readFile', fs.promises.readFile);
  let turnos = 0;
  const sinPrimer = { primerMensaje: false } as const;
  const c = conversacion({ crm: Object.assign(crmFalso(), crmConocimiento), revisor: revisorParaElCerebro(modeloRevisorRealista(), { ligero: true }) });
  const a = await c.turno('hola, cuánto dura el plan premium? tienen parqueadero? y la regla de precios?', [
    herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['datos_negocio', { tema: 'parqueadero' }], ['consultar_reglas', { tema: 'precio' }]),
    texto('El plan premium de prueba dura lo que dice su ficha 🌸 Hay parqueadero.'),
  ], sinPrimer);
  if (a.r) turnos += 1;
  const b = await c.turno('quiero agendar, soy Laura Gómez, cc 52323819, 30 años', [
    herramienta(['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 30 }], ['ver_horarios', {}]),
    texto('Tengo hoy a las 2:00 p. m. 🌸 ¿Te sirve?'),
  ], sinPrimer);
  if (b.r) turnos += 1;
  const caido = conversacion({ crm: Object.assign(crmFalso(), conocimientoCaido()) });
  const d = await caido.turno('qué servicios tienen?', [herramienta(['buscar_servicio', { consulta: 'servicios' }], ['datos_negocio', { tema: 'servicios' }]), texto('Una asesora te lo confirma 🌸 ¿Te muestro horarios para la asesoría?')], sinPrimer);
  if (d.r) turnos += 1;
  process.stdout.write(`\n${JSON.stringify({ lecturas, turnos, texto: d.r?.texto ?? '' })}\n`);
}

main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write(String(error?.stack ?? error));
    process.exit(1);
  },
);
