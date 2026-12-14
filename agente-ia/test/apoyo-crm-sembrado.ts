/**
 * el conocimiento de un CRM FALSO, sembrado como la carga real del catálogo del agente
 *
 * El agente con IA ya no lee esos JSON: lo lee del CRM. Las pruebas de conducta del cerebro (servicios, «no se hace»,
 * datos del negocio, reglas) siguen usando ese contenido, pero AHORA LLEGA POR EL CRM FALSO, con la forma del contrato
 * (`src/cerebro/contrato-catalogo.ts`). Esta es la única pieza que toca los JSON en el camino de las pruebas del cerebro, y
 * vive en `test/`: el código del cerebro (`src/cerebro/`) no los lee (prueba de arquitectura en
 * `test/conocimiento-del-crm.test.ts`). Son las mismas funciones que antes eran el respaldo local del cerebro.
 */
import type { ContextoAgente } from '../src/comun/contratos';
import { base, bloqueBase, buscarEnBase, indiceDeServicios, paraElModelo } from '../src/conocimiento/base-negocio';
import { catalogo, fueraDeCatalogoEn, noSeRealizaEn } from '../src/conocimiento/catalogo';
import { serviciosEnTexto } from '../src/conocimiento/nombres-servicios';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatoNegocio, ServicioCatalogo, ReglaNegocio } from '../src/cerebro/contrato-catalogo';
import { ASESORA_COMERCIAL, instrucciones } from '../src/llm/agente-llm';
import { DATOS_NEGOCIO } from '../src/motor/negocio';
import { normalizar } from '../src/motor/salida';

const MAX_CARACTERES_CONSULTA = 1_800;
const ASESORIA = 300_000;

/** `catalogo/buscar` sembrado: las fichas de la base y, como `siPreguntanPor` `no_se_hace`, la lista «no se realiza». */
export function buscarLocal(consulta: string, asesoriaCop: number | null): ServicioCatalogo[] {
  const nombres = serviciosEnTexto(consulta);
  const fichas = buscarEnBase(consulta, asesoriaCop).trim();
  const bloque = bloqueBase(consulta, [], [], asesoriaCop, { modular: { necesidad: !nombres.length, cuerpo: false } });
  const resto = (bloque?.texto ?? '')
    .split(/\n\n/)
    .filter((s) => !s.startsWith('Datos del negocio:') && !s.startsWith('Si hablan de un servicio'))
    .join('\n\n')
    .trim();
  const texto = [fichas, nombres.length ? '' : resto].filter(Boolean).join('\n\n').slice(0, MAX_CARACTERES_CONSULTA);
  if (!texto) return [];
  return [{ nombre: nombres.join(', ') || 'Opciones del negocio', resumen: texto, precioDecible: null }];
}

/** Lo que se ofrece en lugar de algo que no se hace («si preguntan por…, ofrecer…» de la base). */
function loQueSeOfreceEnLugarDe(nombre: string): string | null {
  const b = base() as { si_preguntan_por_ofrecer?: { pregunta: string; ofrecer: string }[] } | null;
  const n = normalizar(nombre);
  const x = (b?.si_preguntan_por_ofrecer ?? []).find((y) => n.includes(normalizar(y.pregunta)) || normalizar(y.pregunta).includes(n));
  return x ? x.ofrecer : null;
}

/** Las entradas `no_se_hace` de `siPreguntanPor` para la consulta, como las devuelve el CRM. */
export function siPreguntanSembrado(consulta: string): { pregunta: string; tipo: 'no_se_hace'; respuesta: string; servicio: string | null; porConfirmar: boolean }[] {
  const no = noSeRealizaEn(consulta);
  if (no) {
    const ofrecer = loQueSeOfreceEnLugarDe(no.nombre);
    return [{ pregunta: no.nombre, tipo: 'no_se_hace', respuesta: no.alternativa ?? (ofrecer ? `En su lugar se ofrece: ${ofrecer}.` : 'No se hace en el negocio.'), servicio: ofrecer, porConfirmar: false }];
  }
  const fuera = fueraDeCatalogoEn(consulta);
  if (fuera) {
    const ofrecer = loQueSeOfreceEnLugarDe(fuera.id);
    return [{ pregunta: fuera.id.replace(/-/g, ' '), tipo: 'no_se_hace', respuesta: ofrecer ? `En su lugar se ofrece: ${ofrecer}.` : 'No se hace en el negocio.', servicio: ofrecer, porConfirmar: false }];
  }
  return [];
}

const TEMAS_NEGOCIO: readonly [string, RegExp][] = [
  ['Cómo llegar', /\b(?:direccion|ubica\w*|donde|llegar|queda|quedan|sede|sedes)\b/],
  ['Horario', /\b(?:horario\w*|hora|horas|abren|cierran|atienden|sabados?|domingos?|festivos?|fin de semana|fines de semana)\b/],
  ['Parqueadero', /\b(?:parque\w*|carro|estacion\w*)\b/],
  ['Asesoría', /\b(?:asesoria|consulta|primera cita)\b/],
  ['Asesoría virtual', /\b(?:virtual|videollamada|online|otra ciudad)\b/],
  ['Financiación', /\b(?:financ\w*|cuotas|credito|tarjeta|pago|pagar|medios)\b/],
  ['Profesionales', /\b(?:profesional\w*|medico\w*|profesional\w*|quien atiende)\b/],
  ['Productos', /\b(?:producto\w*|marca\w*)\b/],
  ['Devoluciones', /\b(?:devoluc\w*|reembols\w*|garantia)\b/],
  ['Menores de edad', /\b(?:menor\w*|edad minima)\b/],
  ['Prueba de alergia', /\balergi\w*/],
  ['Agenda', /\b(?:agenda\w*|cita\w*|mismo dia|anticipacion)\b/],
  ['Citas de dermatología', /\bdermatolog\w*/],
  ['Qué hace el negocio', /\b(?:que hacen|servicios|negocio)\b/],
];
/** Lo que la carga deja solo para el equipo (`visible_agente=false`). */
const NO_VAN: ReadonlySet<string> = new Set(['Confirmación de citas', 'Pago de la asesoría', 'Costos', 'Enlaces', 'Promoción permanente de spa', 'Promociones', 'Clientes antiguas', 'Seguimiento', 'Quejas']);

/** `negocio?tema=` sembrado: los datos de la base y las preguntas frecuentes que casan con el tema. */
export function negocioLocal(tema: string, asesoriaCop: number | null): DatoNegocio[] {
  const t = normalizar(tema);
  const temas = new Set(TEMAS_NEGOCIO.filter(([, r]) => r.test(t)).map(([n]) => n));
  const b = base();
  buscarEnBase('', asesoriaCop);
  const datos: DatoNegocio[] = [];
  if (temas.has('Cómo llegar') || temas.has('Horario')) datos.push({ tema: 'Dirección y horario', valor: `${DATOS_NEGOCIO.direccion}. ${DATOS_NEGOCIO.horario}` });
  if (temas.has('Asesoría') && asesoriaCop && asesoriaCop > 0) datos.push({ tema: 'Valor de la asesoría', valor: `$${asesoriaCop.toLocaleString('es-CO')}` });
  for (const d of b?.datos_negocio ?? []) {
    if (NO_VAN.has(d.tema) || !temas.has(d.tema)) continue;
    const valor = paraElModelo(d.valor);
    if (valor) datos.push({ tema: d.tema, valor: valor.slice(0, 600) });
  }
  return [...preguntasFrecuentesDelNegocio(t), ...datos].slice(0, 6);
}

const PREGUNTAS_GENERALES: readonly { palabras: RegExp; tema: string; pregunta: RegExp }[] = [
  { palabras: /\b(?:pag\w*|medios?|efectivo|tarjetas?|transferencia\w*|nequi|daviplata|consignaci\w*)\b/, tema: 'pagos', pregunta: /como puedo pagar/ },
  { palabras: /\b(?:financ\w*|cuotas|credito\w*|addi|sistecredito|eps|prepagada|convenio\w*)\b/, tema: 'financiacion', pregunta: /financiacion/ },
  { palabras: /\b(?:hombres?|masculin\w*|caballeros?|esposo|novio)\b/, tema: 'hombres', pregunta: /hombres/ },
  { palabras: /\b(?:sedes?|sucursal\w*|otras? ciudad\w*)\b/, tema: 'ubicacion', pregunta: /sedes/ },
  { palabras: /\b(?:parque\w*|carro|estacion\w*|moto)\b/, tema: 'ubicacion', pregunta: /parqueadero/ },
  { palabras: /\b(?:dura\w*|demora\w*|minutos|tiempo|mismo dia)\b.*\b(?:asesoria|consulta|cita)\b|\b(?:asesoria|consulta|cita)\b.*\b(?:dura\w*|demora\w*|minutos|tiempo|mismo dia)\b/, tema: 'asesoria', pregunta: /cuanto dura/ },
  { palabras: /\b(?:fin de semana|fines de semana|sabados?|domingos?|festivos?)\b/, tema: 'horario', pregunta: /sabados/ },
  { palabras: /\b(?:quien(?:es)? (?:atiende\w*|hace\w*)|medicos?|profesionales?|son medicos)\b/, tema: 'quien-atiende', pregunta: /quien hace/ },
  { palabras: /\b(?:fuera de la ciudad|exterior|de viaje|otro pais)\b/, tema: 'fuera-ciudad', pregunta: /fuera de la ciudad/ },
  { palabras: /\b(?:reprogram\w*|cancel\w*|cambiar (?:la|mi) cita)\b/, tema: 'reprogramar', pregunta: /cambiar o cancelar/ },
];
const FRASE_QUE_NO_VA = /\?|\basesora\b|\bte comunico\b|\bagend\w*\b|\bdime\b|\bcuentame\b/;
type TemaFrecuente = { id: string; preguntas: { pregunta: string; respuesta?: string; confianza?: string }[] };
let frecuentes: TemaFrecuente[] | null = null;
function temasFrecuentes(): TemaFrecuente[] {
  if (frecuentes) return frecuentes;
  const ruta = [join(process.cwd(), 'conocimiento', 'preguntas-frecuentes.json'), join(__dirname, '..', 'conocimiento', 'preguntas-frecuentes.json')].find((r) => existsSync(r));
  const datos = ruta ? (JSON.parse(readFileSync(ruta, 'utf8')) as { temas?: unknown }) : null;
  frecuentes = Array.isArray(datos?.temas) ? (datos.temas as TemaFrecuente[]) : [];
  return frecuentes;
}
/** Las preguntas frecuentes sembradas (categoría `pregunta_frecuente`) que responden al tema. */
export function preguntasFrecuentesDelNegocio(temaNormalizado: string): DatoNegocio[] {
  const salida: DatoNegocio[] = [];
  for (const g of PREGUNTAS_GENERALES) {
    if (!g.palabras.test(temaNormalizado)) continue;
    const p = temasFrecuentes().find((x) => x.id === g.tema)?.preguntas.find((x) => g.pregunta.test(normalizar(x.pregunta)));
    if (!p?.respuesta || p.confianza === 'baja') continue;
    const valor = (paraElModelo(p.respuesta) ?? '')
      .split(/(?<=[.!])\s+/)
      .filter((f) => !FRASE_QUE_NO_VA.test(normalizar(f)))
      .join(' ')
      .trim();
    if (valor && !salida.some((d) => d.valor === valor)) salida.push({ tema: p.pregunta, valor: valor.slice(0, 600) });
  }
  return salida.slice(0, 3);
}

/** `negocio?categoria=` sembrado: la ficha del negocio (datos y reglas generales), con clave y categoría como la carga. */
export function temasSembrados(categoria: string): { clave: string; categoria: string; tema: string; valor: string; porConfirmar: boolean }[] {
  const b = base() as { datos_negocio?: { tema: string; valor: string }[]; reglas_generales_servicios?: { tema: string; valor: string }[] } | null;
  buscarEnBase('', ASESORIA);
  const slug = (t: string) => normalizar(t).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const filas =
    categoria === 'datos_negocio'
      ? (b?.datos_negocio ?? []).filter((d) => !NO_VAN.has(d.tema)).map((d) => ({ clave: `negocio-${slug(d.tema)}`, d }))
      : categoria === 'reglas_servicios'
        ? (b?.reglas_generales_servicios ?? []).filter((d) => d.tema !== 'Anticoagulantes').map((d) => ({ clave: `regla-${slug(d.tema)}`, d }))
        : [];
  return filas.flatMap(({ clave, d }) => {
    const valor = paraElModelo(d.valor);
    return valor ? [{ clave, categoria, tema: d.tema, valor: valor.slice(0, 600), porConfirmar: false }] : [];
  });
}

const TEMAS_REGLAS: readonly { tema: string; claves: readonly string[]; palabras: RegExp }[] = [
  { tema: 'precio', claves: ['2.', 'E.'], palabras: /\b(?:precio\w*|cuesta|vale|valor|costo\w*|cotiza\w*|pago|abono)\b/ },
  { tema: 'sensible', claves: ['3.'], palabras: /\b(?:salud|medic\w*|sintoma\w*|embaraz\w*|lactancia|alergi\w*|apta|apto)\b/ },
  { tema: 'asesoría', claves: ['4.'], palabras: /\b(?:asesoria|profesional\w*|profesional|abona\w*)\b/ },
  { tema: 'quejas', claves: ['7.'], palabras: /\b(?:queja\w*|reclamo\w*|molest\w*|mal servicio)\b/ },
  { tema: 'objeciones', claves: ['F.'], palabras: /\b(?:objecion\w*|caro|pensar|cotizando|duda\w*)\b/ },
  { tema: 'estilo', claves: ['9.', '12.', 'I.'], palabras: /\b(?:estilo|tono|largo|emoji\w*|formato|saludo)\b/ },
  { tema: 'asesoría', claves: ['A.', 'B.', 'C.', 'D.'], palabras: /\b(?:asesor\w*|necesidad\w*|recomend\w*|opcion\w*|ofrecer)\b/ },
  { tema: 'nombre', claves: ['H.'], palabras: /\b(?:nombre|llama\w*)\b/ },
  { tema: 'situación', claves: ['17.'], palabras: /\b(?:viaje|evento|boda|fecha|situacion)\b/ },
];
/** `reglas?tema=` sembrado: las reglas del prompt del camino de siempre, por tema. */
export function reglasLocales(tema: string, contexto: ContextoAgente | null): ReglaNegocio[] {
  const t = normalizar(tema);
  const elegidos = TEMAS_REGLAS.filter((x) => x.palabras.test(t) || normalizar(x.tema) === t);
  if (!elegidos.length) return [{ tema: 'temas', texto: `Temas con reglas: ${TEMAS_REGLAS.map((x) => x.tema).join(', ')}.` }];
  const ctx: ContextoAgente = contexto ?? {
    cuentaId: '',
    persona: { tipo: 'lead', id: '', nombre: null, nueva: true },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
  const costo = ctx.ajustes.costoAsesoriaCop;
  const valor = costo > 0 ? `$${costo.toLocaleString('es-CO')}` : 'un valor que te confirma el equipo';
  const lineas = [...instrucciones(ctx, [], false, 'base', { base: true, agendaIa: true }).split('\n'), ...ASESORA_COMERCIAL.map((l) => l.split('{ASESORIA}').join(valor))];
  const reglas: ReglaNegocio[] = [];
  for (const x of elegidos) {
    for (const clave of x.claves) {
      const linea = lineas.find((l) => l.startsWith(`${clave} `));
      if (linea) reglas.push({ tema: x.tema, texto: linea.replace(/\s*(?:y )?usa (?:anotar_para_equipo|pasar_a_persona)[^.]*\./g, '.').replace(/\.\./g, '.').slice(0, 900) });
    }
  }
  return reglas;
}

/** Las rutas de conocimiento de un CRM falso sembrado (forma del contrato). */
export function conocimientoSembrado() {
  return {
    agenteCatalogoBuscar: async (q: string) => ({ resultados: buscarLocal(q, ASESORIA), siPreguntanPor: siPreguntanSembrado(q) }),
    agenteCatalogoIndice: async () => {
      const b = base();
      return { servicios: b ? indiceDeServicios(b) : [], noSeHace: catalogo().no_se_realiza.map((x) => ({ pregunta: x.nombre, servicio: null, porConfirmar: false })) };
    },
    agenteNegocio: async (tema: string) => ({ datos: negocioLocal(tema, ASESORIA) }),
    agenteNegocioCategoria: async (categoria: string) => ({ temas: temasSembrados(categoria) }),
    agenteReglas: async (tema: string) => ({ reglas: reglasLocales(tema, null) }),
  };
}
