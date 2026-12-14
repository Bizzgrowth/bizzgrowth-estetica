/**
 * Plantillas de WhatsApp creadas desde el CRM (opción por defecto).
 *
 * Contrato de `/api/plantillas-whatsapp/**` entre el backend
 * (`backend/src/modulos/plantillas-whatsapp/`) y el panel
 * (`frontend-crm/src/app/paginas/panel/campanas/`). Tabla en
 * `backend/sql/033_campanas_segmentos_plantillas.sql`.
 *
 * Reglas de Meta, de la documentación de plantillas de la API de WhatsApp
 * («Templates overview»):
 * nombre en minúsculas, dígitos y guion bajo, hasta 512 caracteres (l.37);
 * categoría authentication, marketing o utility (l.41); parámetros
 * posicionales {{1}}, {{2}}… con un ejemplo cada uno (l.61, l.132); solo una
 * plantilla APPROVED se envía (l.197, l.203). La tarifa por categoría NO está
 * aquí: «template categories also factor into pricing» (l.43) y el precio se
 * toma de la tarifa descargada de Meta.
 */

export const CATEGORIAS_PLANTILLA = ['marketing', 'utility', 'authentication'] as const;
export type CategoriaPlantilla = (typeof CATEGORIAS_PLANTILLA)[number];

/** Lo que ve la persona. La de marketing cuesta más que la de utilidad [ENT l.793] (cifra exacta: tarifa de Meta). */
export const NOMBRE_CATEGORIA_PLANTILLA: Readonly<Record<CategoriaPlantilla, string>> = {
  marketing: 'Marketing',
  utility: 'Utilidad',
  authentication: 'Autenticación',
};

export const ESTADOS_PLANTILLA = ['borrador', 'en_revision', 'aprobada', 'rechazada', 'pausada', 'deshabilitada'] as const;
export type EstadoPlantilla = (typeof ESTADOS_PLANTILLA)[number];

export const NOMBRE_ESTADO_PLANTILLA: Readonly<Record<EstadoPlantilla, string>> = {
  borrador: 'Borrador',
  en_revision: 'En revisión en Meta',
  aprobada: 'Aprobada por Meta',
  rechazada: 'Rechazada por Meta',
  pausada: 'Pausada por Meta',
  deshabilitada: 'Deshabilitada por Meta',
};

/**
 * Idiomas que se ofrecen. Son los que ya prefiere el conector de Chatwoot
 * (`integraciones/chatwoot.ts`, `IDIOMAS_PREFERIDOS`); la lista completa de
 * códigos es la de Meta, `[VERIFICAR]` con la página «supported languages».
 */
export const IDIOMAS_PLANTILLA = ['es', 'es_CO', 'es_419', 'es_MX', 'es_ES'] as const;

/** Formato del nombre en Meta . */
export const FORMATO_NOMBRE_PLANTILLA = /^[a-z0-9_]{1,512}$/;

/** Largo máximo del cuerpo que acepta el CRM (columna de la 033). El de Meta, `[VERIFICAR]`. */
export const LARGO_CUERPO_PLANTILLA = 1024;

// ni el panel ni Chatwoot dicen lo que cuesta un mensaje (antes, «Según la tarifa de Meta»).

/**
 * («Permitir con aviso»): lo que una persona tiene que
 * mirar en el texto de una campaña o de una plantilla antes de aprobarlo. Solo
 * lo sensible (una promesa de resultado, un diagnóstico, una indicación de dosis o medicamentos);
 * los precios y las ofertas no dan aviso: en una campaña son lo normal. No
 * frena nada por sí mismo: quien aprueba lo lee y marca
 * `TEXTO_AVISO_REVISADO`; sin esa marca no se aprueba.
 */
export const TIPOS_AVISO_CONTENIDO = ['promesa_negocio', 'diagnostico', 'indicacion_dosis'] as const;
export type TipoAvisoContenido = (typeof TIPOS_AVISO_CONTENIDO)[number];

export interface AvisoContenido {
  tipo: TipoAvisoContenido;
  /** Qué regla saltó (estable, para pruebas y auditoría). */
  regla: string;
  /** El trozo del texto, tal como está escrito. Es texto de la campaña o de la plantilla, no de una persona. */
  fragmento: string;
  /** La línea que se enseña, en castellano llano: «Este texto menciona «dosis». Revísalo antes de aprobar: …». */
  texto: string;
}

/** La casilla que marca quien aprueba un texto con aviso. */
export const TEXTO_AVISO_REVISADO = 'Lo revisé, apruebo el texto así';

/** Variable de entorno del interruptor del envío y la sincronización con Meta. */
export const INTERRUPTOR_PLANTILLAS_META = 'MEJORAS_PLANTILLAS_META';

/**
 * Los números de las variables posicionales del cuerpo, en el orden en que
 * aparecen y sin repetir (`Hola {{1}}, tu cita {{2}}` → `[1, 2]`). Un `{{x}}`
 * que no es un número se devuelve como `NaN` para que la validación lo rechace.
 */
export function variablesDelCuerpo(cuerpo: string): number[] {
  const vistas: number[] = [];
  for (const coincidencia of cuerpo.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
    const crudo = coincidencia[1] ?? '';
    const numero = /^\d+$/.test(crudo) ? Number(crudo) : Number.NaN;
    if (Number.isNaN(numero) || !vistas.includes(numero)) vistas.push(numero);
  }
  return vistas;
}

/**
 * ¿Las variables son 1, 2, …, n sin huecos? Meta las pide «ordered array
 * index numbers, starting from 1» .
 */
export function variablesEnOrden(variables: readonly number[]): boolean {
  return variables.every((numero, indice) => numero === indice + 1);
}

export interface PlantillaWhatsappVista {
  id: string;
  nombre: string;
  categoria: CategoriaPlantilla;
  /** La que dio Meta al sincronizar si es distinta de la pedida; `null` si no la dio. */
  categoriaMeta: CategoriaPlantilla | null;
  idioma: string;
  cuerpo: string;
  /** Un ejemplo por variable, en orden. */
  ejemplos: string[];
  descripcion: string | null;
  estado: EstadoPlantilla;
  /** El estado tal como lo dio Meta (APPROVED, REJECTED…). */
  estadoMeta: string | null;
  motivoMeta: string | null;
  metaId: string | null;
  enviadaEn: string | null;
  sincronizadaEn: string | null;
  creadaPor: string | null;
  creadaEn: string;
  /** Dato inventado y marcado (`[EJEMPLO]`): nunca se envía a Meta ni a una campaña. */
  esEjemplo: boolean;
  /**
   * (migración 050). El backend los da siempre; son opcionales en el tipo
   * para no romper a quien ya construye vistas (las pruebas del panel).
   * `crm`: creada en el CRM. `meta`: creada en WhatsApp Manager y leída
   * de la bandeja de Chatwoot; nunca se manda a Meta.
   */
  origen?: OrigenPlantilla;
  /** `false` si la última lectura de la bandeja ya no la trae aprobada: una campaña no la usa. */
  activa?: boolean;
  /** Componentes de Meta (encabezado, cuerpo, pie, botones), sin ejemplos; `null` en las del CRM. */
  componentes?: ComponentePlantillaMeta[] | null;  /**
   * la bandeja de Chatwoot (y con ella la WABA) de la que se leyó; `null` en las del CRM que nunca se leyeron
   * de una. Una plantilla sale siempre por su bandeja: Meta aprueba las plantillas por WABA.
   */
  bandejaOrigen?: string | null;
  /**
   * QA: el nombre de esa línea tal como se llama en Chatwoot («WhatsApp 304…»), para no enseñar
   * «bandeja 4». `null` si no hay bandeja o el CRM no conoce su nombre.
   */
  lineaNombre?: string | null;
  /** lo sensible del cuerpo y de los ejemplos, para mirarlo antes de mandarla a Meta. Vacío si nada. */
  avisos?: AvisoContenido[];
}

/** de dónde salió la plantilla. */
export const ORIGENES_PLANTILLA = ['crm', 'meta'] as const;
export type OrigenPlantilla = (typeof ORIGENES_PLANTILLA)[number];

/**
 * Un componente tal como lo da Meta y lo copia Chatwoot en `message_templates`
 * (medido el en la bandeja 4: `type`, `format`, `text`, `buttons`).
 * Lo que no se reconoce se conserva sin interpretar.
 */
export interface ComponentePlantillaMeta {
  type?: string;
  format?: string;
  text?: string;
  buttons?: { type?: string; text?: string; url?: string; phone_number?: string }[];
  [otro: string]: unknown;
}

/** qué hizo la lectura de la bandeja con cada plantilla. */
export type AccionImportacionPlantilla = 'creada' | 'actualizada' | 'sin_cambios' | 'inactivada' | 'conflicto' | 'omitida';

export interface PlantillaImportada {
  nombre: string | null;
  idioma: string | null;
  metaId: string | null;
  accion: AccionImportacionPlantilla;
  estado: EstadoPlantilla | null;
  activa: boolean | null;
  /** Por qué no se tocó (conflicto u omitida); `null` en el resto. */
  motivo: string | null;
  /**
   * Por qué una campaña con esta plantilla no saldría hoy con el código del
   * CRM (fecha, encabezado multimedia, variables…). los montos y el
   * contenido sensible ya no están aquí: lo sensible va en `avisosCampana`.
   * Vacía: ninguna barrera de contenido o forma; el envío sigue apagado aparte.
   */
  bloqueosCampana: string[];
  /**
   * lo que quien apruebe la campaña verá como aviso (contenido sensible).
   * No impide nada; los precios y las ofertas no dan aviso.
   */
  avisosCampana?: string[];
}

/** Resultado de `POST /api/plantillas-whatsapp/importar-de-bandeja`. */
export interface ResultadoImportacionPlantillas {
  bandeja: string;
  /** Plantillas que devolvió la bandeja. */
  leidas: number;
  creadas: number;
  actualizadas: number;
  sinCambios: number;
  inactivadas: number;
  conflictos: number;
  omitidas: number;
  /** Último intento de Chatwoot de leerlas de Meta (`last_sync_attempt_at`); no garantiza que saliera bien. */
  intentoSincronizacionChatwoot: string | null;
  detalle: PlantillaImportada[];
}

/** Resultado de `POST /api/plantillas-whatsapp/retirar-importadas` (vuelta atrás). */
export interface ResultadoRetiroPlantillas {
  retiradas: number;
  /** Las que una campaña usa: no se borran. */
  enUso: number;
}

/** Resultado de `DELETE /api/plantillas-whatsapp/:id`. */
export interface PlantillaEliminada {
  eliminada: true;
  /** Ya estaba en Meta: solo sale de la lista del CRM; en Meta sigue y vuelve si se lee otra vez la bandeja. */
  seguiaEnMeta: boolean;
}

/** Lo que acepta crear y, en un borrador, editar (`PATCH /api/plantillas-whatsapp/:id`). */
export interface CrearPlantillaEntrada {
  nombre: string;
  categoria: CategoriaPlantilla;
  idioma: string;
  cuerpo: string;
  ejemplos: string[];
  descripcion?: string | null;
}

/** Si el CRM puede hablar con Meta ahora, y si no, por qué (el panel lo muestra en el botón). */
export interface EstadoMetaPlantillas {
  encendido: boolean;
  configurado: boolean;
  /** `null` cuando se puede; si no, la razón en una frase. */
  motivo: string | null;
  variable: typeof INTERRUPTOR_PLANTILLAS_META;
}

export interface ListaPlantillasWhatsapp {
  items: PlantillaWhatsappVista[];
  meta: EstadoMetaPlantillas;
  /**
   * la bandeja por la que salen las campañas (`CRM_ENVIO_CAMPANAS_BANDEJA`, `null` sin ella) y las que lee el CRM
   * (esa y las de `CRM_PLANTILLAS_BANDEJAS`). Opcional en el tipo para no romper a quien ya construye listas.
   */
  bandejas?: { campanas: string | null; lectura: string[] };
}

export interface ResultadoSincronizacionPlantillas {
  revisadas: number;
  cambiadas: number;
  fallidas: number;
}
