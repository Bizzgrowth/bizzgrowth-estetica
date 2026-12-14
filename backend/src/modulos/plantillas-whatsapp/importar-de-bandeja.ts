import type { CategoriaPlantilla, ComponentePlantillaMeta, EstadoPlantilla } from '../../comun/contratos';
import { CATEGORIAS_PLANTILLA, FORMATO_NOMBRE_PLANTILLA, LARGO_CUERPO_PLANTILLA, variablesDelCuerpo } from '../../comun/contratos';
import { parametrosDePlantilla, type PlantillaWhatsapp } from '../../integraciones/chatwoot';
import { avisosDeContenido } from '../supervision/campanas-contenido';
import { fechasIncoherentes, textoFechasIncoherentes } from '../supervision/campanas-fechas';
import { variablesNoPermitidas } from '../supervision/envio-campanas';

/**
 * (fase 2 del marco): de una plantilla tal como la da la bandeja de
 * Chatwoot (copia de Meta) a una fila de `plantillas_whatsapp`, y por qué una
 * campaña con ella no saldría hoy. Funciones puras: la lectura y la escritura
 * están en `casos-plantillas-whatsapp.ts`.
 */

const ES_IDIOMA = /^[a-z]{2,3}(_[A-Za-z0-9]{2,4})?$/;
const ES_ID_META = /^\d{1,64}$/;

/** Lo que se guarda de una plantilla de la bandeja. */
export interface PlantillaDeBandeja {
  nombre: string;
  idioma: string;
  metaId: string;
  categoria: CategoriaPlantilla;
  /** El estado tal como lo da Meta (APPROVED, PAUSED…), en mayúsculas. */
  estadoMeta: string;
  estado: EstadoPlantilla;
  cuerpo: string;
  ejemplos: string[];
  /** Sin `example` (ver la cabecera de la 050). */
  componentes: ComponentePlantillaMeta[];
  /** Formato de los parámetros (POSITIONAL o NAMED), para comprobar como el envío. */
  formatoParametros: string | null;
}

export type LecturaDePlantilla =
  | { ok: true; plantilla: PlantillaDeBandeja }
  | { ok: false; nombre: string | null; idioma: string | null; metaId: string | null; motivo: string };

/**
 * Estado de Meta → estado del CRM. Solo APPROVED se puede enviar
 * ; el resto de valores de la Template
 * API no está descargado `[VERIFICAR]`, así que lo que no se reconoce queda
 * «en revisión» y NO se puede usar. Vive aquí y la usan las dos
 * lecturas: la de Meta y la de la bandeja (`casos-plantillas-whatsapp.ts`
 * la reexporta).
 */
export function estadoDesdeMeta(status: string | undefined): EstadoPlantilla {
  switch ((status ?? '').toUpperCase()) {
    case 'APPROVED':
      return 'aprobada';
    case 'REJECTED':
      return 'rechazada';
    case 'PAUSED':
      return 'pausada';
    case 'DISABLED':
      return 'deshabilitada';
    default:
      return 'en_revision';
  }
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' ? valor : null;
}

/** El componente sin `example` y con solo lo que es texto o lista de botones. */
function componenteLimpio(crudo: Record<string, unknown>): ComponentePlantillaMeta {
  const { example: _ejemplo, ...resto } = crudo;
  return resto as ComponentePlantillaMeta;
}

/**
 * Valida y traduce una plantilla de la bandeja. No lanza: lo que no se puede
 * guardar vuelve con su motivo y la importación lo cuenta como omitido.
 */
export function plantillaDesdeBandeja(crudo: unknown): LecturaDePlantilla {
  if (!crudo || typeof crudo !== 'object' || Array.isArray(crudo)) {
    return { ok: false, nombre: null, idioma: null, metaId: null, motivo: 'No es una plantilla (no es un objeto).' };
  }
  const t = crudo as Record<string, unknown>;
  const nombre = texto(t.name)?.trim() ?? null;
  const idioma = texto(t.language)?.trim() ?? null;
  const metaId = typeof t.id === 'number' ? String(t.id) : (texto(t.id)?.trim() ?? null);
  const fuera = (motivo: string): LecturaDePlantilla => ({ ok: false, nombre, idioma, metaId, motivo });

  if (!nombre || !FORMATO_NOMBRE_PLANTILLA.test(nombre)) return fuera('El nombre no tiene el formato de Meta (minúsculas, números y guion bajo).');
  if (!idioma || !ES_IDIOMA.test(idioma)) return fuera('El código de idioma no se reconoce.');
  if (!metaId || !ES_ID_META.test(metaId)) return fuera('No trae el id de Meta: sin él no se puede reconocer en la siguiente lectura.');
  const categoria = (texto(t.category) ?? '').toLowerCase();
  if (!(CATEGORIAS_PLANTILLA as readonly string[]).includes(categoria)) return fuera(`Categoría desconocida («${texto(t.category) ?? ''}»).`);
  const estadoMeta = (texto(t.status) ?? '').trim().toUpperCase();
  if (!estadoMeta || estadoMeta.length > 40) return fuera('No trae un estado de Meta.');
  if (!Array.isArray(t.components)) return fuera('No trae componentes.');
  const crudos = (t.components as unknown[]).filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && !Array.isArray(c));
  const cuerpo = crudos.find(c => (texto(c.type) ?? '').toUpperCase() === 'BODY');
  const textoCuerpo = texto(cuerpo?.text)?.trim() ?? '';
  if (!textoCuerpo) return fuera('No trae cuerpo (BODY) con texto.');
  if (textoCuerpo.length > LARGO_CUERPO_PLANTILLA) return fuera(`El cuerpo pasa de ${LARGO_CUERPO_PLANTILLA} caracteres.`);
  const ejemploCuerpo = (cuerpo?.example as { body_text?: unknown } | undefined)?.body_text;
  const primeraFila = Array.isArray(ejemploCuerpo) && Array.isArray(ejemploCuerpo[0]) ? (ejemploCuerpo[0] as unknown[]) : [];
  return {
    ok: true,
    plantilla: {
      nombre,
      idioma,
      metaId,
      categoria: categoria as CategoriaPlantilla,
      estadoMeta,
      estado: estadoDesdeMeta(estadoMeta),
      cuerpo: textoCuerpo,
      ejemplos: primeraFila.filter((x): x is string => typeof x === 'string').map(x => x.trim().slice(0, 200)),
      componentes: crudos.map(componenteLimpio),
      formatoParametros: texto(t.parameter_format),
    },
  };
}

/**
 * Por qué una campaña con esta plantilla no saldría hoy con el código del CRM.
 * Son las mismas reglas que aplica `casos-campanas.ts` al crear y al enviar
 * (fecha, solo {{1}} con el primer nombre) y el
 * armado de parámetros del envío (`parametrosDePlantilla`: sin encabezados
 * multimedia, sin botones con parámetro). Vacía si ninguna aplica; el envío
 * sigue apagado aparte (`CRM_ENVIO_CAMPANAS`).
 *
 * un precio, un monto o una oferta ya no están aquí («No sale por este
 * canal» se acabó), y lo sensible tampoco: va en `avisosDeCampana`.
 */
export function bloqueosDeCampana(plantilla: PlantillaDeBandeja, activa: boolean, ahora: Date): string[] {
  const bloqueos: string[] = [];
  if (plantilla.estado !== 'aprobada') bloqueos.push(`Meta no la tiene aprobada (${plantilla.estadoMeta}).`);
  else if (!activa) bloqueos.push('La última lectura de la línea ya no la trae.');
  const fechas = fechasIncoherentes(plantilla.cuerpo, ahora);
  if (fechas.length > 0) bloqueos.push(textoFechasIncoherentes(fechas));
  const noPermitidas = variablesNoPermitidas(plantilla.cuerpo);
  if (noPermitidas.length > 0) bloqueos.push(`Pide ${noPermitidas.map(n => `{{${n}}}`).join(', ')}; el CRM solo rellena {{1}} con el primer nombre.`);
  // El mismo armado que hace el envío antes de tocar Chatwoot (C16a): encabezado multimedia, botón con parámetro, variable del encabezado.
  try {
    const pideNombre = variablesDelCuerpo(plantilla.cuerpo).includes(1);
    const comoBandeja: PlantillaWhatsapp & { name: string; language: string } = {
      name: plantilla.nombre,
      language: plantilla.idioma,
      category: plantilla.categoria.toUpperCase(),
      ...(plantilla.formatoParametros ? { parameter_format: plantilla.formatoParametros } : {}),
      components: plantilla.componentes as PlantillaWhatsapp['components'],
    };
    parametrosDePlantilla(comoBandeja, pideNombre ? { body: ['Nombre'] } : {});
  } catch (error) {
    bloqueos.push((error as Error).message);
  }
  return bloqueos;
}

/** lo que verá como aviso quien apruebe una campaña con esta plantilla (lo sensible). No impide nada. */
export function avisosDeCampana(plantilla: Pick<PlantillaDeBandeja, 'cuerpo'>): string[] {
  return avisosDeContenido(plantilla.cuerpo).map(aviso => aviso.texto);
}
