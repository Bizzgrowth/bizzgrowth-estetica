import { CODIGOS, errorMeta, type RespuestaError } from './errores';

/**
 * Plantillas FICTICIAS, «APPROVED». No son plantillas reales (esas pasan
 * por revisión de Meta): el prefijo `sim_` lo deja claro en el
 * selector de plantillas de Chatwoot.
 *
 * Forma de la respuesta de `GET /{waba_id}/message_templates`: la que lee
 * Chatwoot (whatsapp_cloud_service.rb:47-62; búsqueda por name, language y
 * status en template_processor_service.rb:21-27; componentes en mayúsculas,
 * `HEADER`/`format: TEXT`, en :60-61). Campos y categorías como en
 * meta/fuentes/templates_overview.md:136-160 (plantilla posicional) y :197-218 (APPROVED).
 */

export interface Boton {
  type: 'QUICK_REPLY';
  text: string;
}

export type Componente =
  | { type: 'HEADER'; format: 'TEXT'; text: string }
  | { type: 'BODY'; text: string; example?: { body_text: string[][] } }
  | { type: 'FOOTER'; text: string }
  | { type: 'BUTTONS'; buttons: Boton[] };

export interface Plantilla {
  name: string;
  parameter_format: 'POSITIONAL';
  components: Componente[];
  language: string;
  status: 'APPROVED';
  category: 'UTILITY' | 'MARKETING';
  id: string;
}

const PIE = 'Mensaje de prueba (SIMULADOR)';

export const PLANTILLAS: readonly Plantilla[] = [
  {
    name: 'sim_recordatorio_cita',
    parameter_format: 'POSITIONAL',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Recordatorio de cita' },
      {
        type: 'BODY',
        text: 'Hola {{1}}, te recordamos tu cita de {{2}} el {{3}} a las {{4}} en Negocio Ejemplo. ¿Nos confirmas tu asistencia?',
        example: { body_text: [['Ana', 'asesoría', 'lunes 12 de octubre', '10:00 a. m.']] },
      },
      { type: 'FOOTER', text: PIE },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Confirmar' }, { type: 'QUICK_REPLY', text: 'Reagendar' }] },
    ],
    language: 'es',
    status: 'APPROVED',
    category: 'UTILITY',
    id: '990000000000101',
  },
  {
    name: 'sim_confirmacion_cita',
    parameter_format: 'POSITIONAL',
    components: [
      {
        type: 'BODY',
        text: 'Hola {{1}}, tu cita de {{2}} quedó confirmada para el {{3}} a las {{4}}. Te esperamos.',
        example: { body_text: [['Ana', 'asesoría', 'lunes 12 de octubre', '10:00 a. m.']] },
      },
      { type: 'FOOTER', text: PIE },
    ],
    language: 'es',
    status: 'APPROVED',
    category: 'UTILITY',
    id: '990000000000102',
  },
  {
    name: 'sim_novedades_mes',
    parameter_format: 'POSITIONAL',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Novedades del mes' },
      {
        type: 'BODY',
        text: 'Hola {{1}}, este mes tenemos jornadas de asesoría. ¿Quieres que te contemos más?',
        example: { body_text: [['Ana']] },
      },
      { type: 'FOOTER', text: PIE },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Me interesa' }, { type: 'QUICK_REPLY', text: 'No recibir más' }] },
    ],
    language: 'es',
    status: 'APPROVED',
    category: 'MARKETING',
    id: '990000000000103',
  },
];

const cursor = (indice: number) => Buffer.from(`sim:${indice}`).toString('base64');

function leerCursor(valor: string): number | null {
  const m = /^sim:(\d+)$/.exec(Buffer.from(valor, 'base64').toString('utf8'));
  return m ? Number(m[1]) : null;
}

/**
 * Página de plantillas. Pasado el final: `{data: []}` sin `paging`. Chatwoot
 * pide la página siguiente mientras haya `paging.cursors.after`
 * (whatsapp_cloud_service.rb:57-59): si siempre lo hubiera, no terminaría.
 * [VERIFICAR] que Meta responda igual al pasar el final.
 */
export function paginarPlantillas(
  lista: readonly Plantilla[],
  opciones: { limit?: string; after?: string },
): { status: 200; cuerpo: { data: Plantilla[]; paging?: { cursors: { before: string; after: string } } } } | RespuestaError {
  const limite = opciones.limit === undefined ? 25 : Number(opciones.limit);
  if (!Number.isInteger(limite) || limite < 1 || limite > 1000) {
    return errorMeta(CODIGOS.PARAMETRO_INVALIDO, 'limit debe ser un entero entre 1 y 1000');
  }
  const inicio = opciones.after === undefined ? 0 : leerCursor(opciones.after);
  if (inicio === null) return errorMeta(CODIGOS.PARAMETRO_INVALIDO, 'cursor after no válido');
  const data = lista.slice(inicio, inicio + limite);
  if (data.length === 0) return { status: 200, cuerpo: { data: [] } };
  return { status: 200, cuerpo: { data, paging: { cursors: { before: cursor(inicio), after: cursor(inicio + data.length) } } } };
}

export interface PlantillaRenderizada {
  nombre: string;
  idioma: string;
  encabezado?: string;
  texto: string;
  pie?: string;
  botones: string[];
}

/** Cuenta los marcadores {{n}} distintos del texto. */
function marcadores(texto: string): number[] {
  return [...new Set([...texto.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

/**
 * Valida un envío de plantilla como la Cloud API (132001 si no existe en ese
 * idioma o no está aprobada; 132000 si no cuadran los parámetros) y la
 * renderiza para la página.
 */
export function renderizarPlantilla(
  lista: readonly Plantilla[],
  plantilla: { name?: unknown; language?: { code?: unknown } | unknown; components?: unknown },
): { ok: true; plantilla: PlantillaRenderizada } | { ok: false; error: RespuestaError } {
  const nombre = typeof plantilla.name === 'string' ? plantilla.name : '';
  const idioma = typeof (plantilla.language as { code?: unknown })?.code === 'string' ? ((plantilla.language as { code: string }).code) : '';
  if (!nombre || !idioma) return { ok: false, error: errorMeta(CODIGOS.FALTA_PARAMETRO, 'template.name y template.language.code son obligatorios') };
  const encontrada = lista.find((p) => p.name === nombre && p.language.toLowerCase() === idioma.toLowerCase() && p.status === 'APPROVED');
  if (!encontrada) {
    return { ok: false, error: errorMeta(CODIGOS.PLANTILLA_NO_EXISTE, `template name (${nombre}) does not exist in ${idioma}`, 404) };
  }

  const componentes = Array.isArray(plantilla.components) ? (plantilla.components as Record<string, unknown>[]) : [];
  const parametrosDe = (tipo: string): string[] => {
    const c = componentes.find((x) => typeof x?.type === 'string' && x.type.toLowerCase() === tipo);
    const ps = Array.isArray(c?.parameters) ? (c!.parameters as Record<string, unknown>[]) : [];
    return ps.map((p) => (typeof p?.text === 'string' ? p.text : ''));
  };

  const cuerpo = encontrada.components.find((c): c is Extract<Componente, { type: 'BODY' }> => c.type === 'BODY');
  const enCuerpo = cuerpo ? marcadores(cuerpo.text) : [];
  const valores = parametrosDe('body');
  if (valores.length !== enCuerpo.length || valores.some((v) => v === '')) {
    return {
      ok: false,
      error: errorMeta(CODIGOS.PARAMETROS_PLANTILLA, `body: se esperaban ${enCuerpo.length} parámetros de texto y llegaron ${valores.length}`),
    };
  }
  const sustituir = (texto: string, vals: string[]) => texto.replace(/\{\{(\d+)\}\}/g, (_, n: string) => vals[Number(n) - 1] ?? `{{${n}}}`);

  const encabezado = encontrada.components.find((c): c is Extract<Componente, { type: 'HEADER' }> => c.type === 'HEADER');
  const pie = encontrada.components.find((c): c is Extract<Componente, { type: 'FOOTER' }> => c.type === 'FOOTER');
  const botones = encontrada.components.find((c): c is Extract<Componente, { type: 'BUTTONS' }> => c.type === 'BUTTONS');
  return {
    ok: true,
    plantilla: {
      nombre: encontrada.name,
      idioma: encontrada.language,
      encabezado: encabezado ? sustituir(encabezado.text, parametrosDe('header')) : undefined,
      texto: cuerpo ? sustituir(cuerpo.text, valores) : '',
      pie: pie?.text,
      botones: botones ? botones.buttons.map((b) => b.text) : [],
    },
  };
}
