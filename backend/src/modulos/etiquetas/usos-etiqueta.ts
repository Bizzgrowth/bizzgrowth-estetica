import type { UsoEtiqueta } from '../../comun/contratos';
import type { AccionChatwoot, AutomatizacionChatwoot, CarpetaChatwoot, CondicionChatwoot, MacroChatwoot } from '../../integraciones/chatwoot';

/**
 * Dónde usa Chatwoot una etiqueta («antes de eliminar una etiqueta utilizada por una automatización,
 * mostrar dónde se usa y qué reglas quedarían afectadas»). Puro: recibe lo que devolvió la API y el nombre.
 *
 * Formato leído en v4.17.1: una acción es `{ action_name, action_params }` y `add_label`/`remove_label` llevan los
 * nombres en `action_params` (`action_service.rb:37-62`); una condición es `{ attribute_key: 'labels', values }`
 * (`conditions_filter_service.rb:153`; las carpetas guardan lo mismo en `query.payload`).
 */

const ACCIONES_ETIQUETA: Record<string, string> = {
  add_label: 'pone la etiqueta',
  remove_label: 'quita la etiqueta',
};

function nombra(valores: unknown[], titulo: string): boolean {
  return valores.some(v => typeof v === 'string' && v.trim().toLowerCase() === titulo);
}

function accionesQueLaNombran(acciones: AccionChatwoot[], titulo: string): string[] {
  return acciones.filter(a => a.accion in ACCIONES_ETIQUETA && nombra(a.parametros, titulo)).map(a => ACCIONES_ETIQUETA[a.accion]!);
}

function condicionesQueLaNombran(condiciones: CondicionChatwoot[], titulo: string): CondicionChatwoot[] {
  return condiciones.filter(c => c.atributo === 'labels' && nombra(c.valores, titulo));
}

const QUEDA = 'Al eliminarla, sigue nombrándola: hay que editarla o borrarla en Chatwoot.';

export function usosEnChatwoot(
  tituloOriginal: string,
  datos: { macros: MacroChatwoot[]; automatizaciones: AutomatizacionChatwoot[]; carpetas: CarpetaChatwoot[] },
): UsoEtiqueta[] {
  const titulo = tituloOriginal.trim().toLowerCase();
  const usos: UsoEtiqueta[] = [];
  for (const macro of datos.macros) {
    const hace = accionesQueLaNombran(macro.acciones, titulo);
    if (hace.length === 0) continue;
    const visibilidad = macro.visibilidad === 'global' ? 'global' : 'personal de la cuenta técnica';
    usos.push({ lugar: 'macro', nombre: macro.nombre, efecto: `Macro ${visibilidad}: ${unicos(hace).join(' y ')}. ${QUEDA}`, activa: null });
  }
  for (const regla of datos.automatizaciones) {
    const hace = accionesQueLaNombran(regla.acciones, titulo);
    const condiciones = condicionesQueLaNombran(regla.condiciones, titulo);
    if (hace.length === 0 && condiciones.length === 0) continue;
    const partes = [
      ...(condiciones.length > 0 ? [`la usa como condición (${unicos(condiciones.map(c => c.operador)).join(', ')})`] : []),
      ...(hace.length > 0 ? [unicos(hace).join(' y ')] : []),
    ];
    usos.push({ lugar: 'automatizacion', nombre: regla.nombre, efecto: `Al evento «${regla.evento}»: ${partes.join('; ')}. ${QUEDA}`, activa: regla.activa });
  }
  for (const carpeta of datos.carpetas) {
    const condiciones = condicionesQueLaNombran(carpeta.condiciones, titulo);
    if (condiciones.length === 0) continue;
    usos.push({
      lugar: 'carpeta',
      nombre: carpeta.nombre,
      efecto: `Filtra por la etiqueta (${unicos(condiciones.map(c => c.operador)).join(', ')}): sin ella, la carpeta cambia lo que muestra.`,
      activa: null,
    });
  }
  return usos;
}

function unicos(valores: string[]): string[] {
  return [...new Set(valores)];
}

/**
 * Lo que la revisión no puede ver, medido en el código de v4.17.1. Se enseña siempre, para que «no se usa» no se lea
 * como «no se usa en ninguna parte».
 */
export const LIMITES_REVISION: readonly string[] = [
  'Carpetas: Chatwoot solo deja leer por su API las de la cuenta técnica del CRM (custom_filters_controller.rb). Las de cada persona no se pueden revisar desde aquí. Las que crea vistas-guardadas.sh solo usan etiquetas del sistema, que aquí no se eliminan; una carpeta que alguien haya creado a mano con esta etiqueta dejará de mostrar esas conversaciones.',
  'Macros personales: solo se ven las globales y las de la cuenta técnica del CRM (Macro.with_visibility).',
  'Al eliminarla, Chatwoot se la quita a todas las conversaciones y contactos que la tienen (Labels::DestroyService). No se puede deshacer desde Chatwoot.',
];
