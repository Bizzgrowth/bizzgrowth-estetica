import type { TipoDocumento } from './modelo';

/**
 * clientes en el CRM sin digitar.
 *
 * en las reuniones del 18 y (Andrés): unos 500 clientes nuevos al mes y casi
 * 15.400 existentes; llenarlos a mano «no nos funcionaría»; que los capture la IA, sin digitarlos. Tres caminos, una sola regla de deduplicación (documento o celular):
 *
 *  1. **Pasar a cliente** un lead con los datos que ya tiene (los que registró la IA en el chat, «Llenar con IA» o la
 *     asesora en la ficha de Chatwoot): botón en la ficha del lead del CRM y en el panel «Contacto» de Chatwoot, y el
 *     disparador de etapa «Marcar como cliente» (`marcar_cliente` en `TIPOS_ACCION_ETAPA`).
 *  2. **Cargar clientes** desde un Excel o CSV (listado de las asesoras o exportación de otro sistema): revisar (resumen sin
 *     escribir nada), aplicar en segundo plano por lotes y ver el avance.
 *  3. El agente recibe en `contexto` si quien escribe es lead o cliente (`ContextoAgente.persona.tipo`).
 *
 * Contrato entre el backend (`backend/src/modulos/crm/paso-a-cliente.ts`, `backend/src/modulos/carga-clientes/`) y el
 * panel (ficha del lead, «Clientes › Cargar clientes» y el panel de Chatwoot).
 */

//****  1. Pasar a cliente  ****//

/**
 * Qué haría «Pasar a cliente» con un lead:
 *  - `crear`: no hay cliente con su celular ni con su documento; se crea con los datos del lead.
 *  - `enlazar`: ya hay un cliente con su celular o su documento; el lead se une a él (no se duplica).
 *  - `ya_es_cliente`: el lead ya está unido a un cliente.
 *  - `faltan_datos`: para crearlo faltan datos que el lead no tiene (`faltan`).
 */
export const ACCIONES_PASO_CLIENTE = ['crear', 'enlazar', 'ya_es_cliente', 'faltan_datos'] as const;
export type AccionPasoCliente = (typeof ACCIONES_PASO_CLIENTE)[number];

/** Quién pidió el paso: el panel del CRM, el panel de Chatwoot, una etapa del pipeline, la carga, el script de la semilla o «Posibles clientes». */
export const ORIGENES_PASO_CLIENTE = ['panel', 'chatwoot', 'etapa', 'carga', 'script', 'posibles'] as const;
export type OrigenPasoCliente = (typeof ORIGENES_PASO_CLIENTE)[number];

/** Los datos que no pueden faltar para crear un cliente (NOT NULL en `clientes`). */
export const DATOS_PASO_CLIENTE = ['nombres', 'primerApellido', 'celular'] as const;
export type DatoPasoCliente = (typeof DATOS_PASO_CLIENTE)[number];

export const NOMBRE_DATO_PASO_CLIENTE: Readonly<Record<DatoPasoCliente, string>> = {
  nombres: 'nombres',
  primerApellido: 'primer apellido',
  celular: 'celular colombiano',
};

/**
 * el paso a cliente que la acción de etapa «Marcar como cliente» dejó pendiente porque al lead le
 * faltan datos. El CRM lo vuelve a intentar solo mientras siga en esa etapa. `motivo`: qué falta, sin datos de la persona.
 */
export interface PasoClientePendiente {
  motivo: string;
  /** ISO. */
  desde: string;
  /** La etapa de la acción, por su nombre (`null` si ya no existe). */
  etapa: string | null;
}

/** Lo que ve quien va a pasar a cliente, antes de confirmar. Sin el documento completo: sus 4 últimas cifras. */
export interface PasoAClienteVista {
  leadId: string;
  accion: AccionPasoCliente;
  /** El cliente que ya existe (`enlazar`, `ya_es_cliente`); `null` si se crearía. */
  clienteId: string | null;
  /** Por qué se une a ese cliente. */
  enlazaPor: 'celular' | 'documento' | null;
  /** Solo `faltan_datos`. */
  faltan: DatoPasoCliente[];
  /** La explicación para la persona, en una frase. */
  mensaje: string;
  /** Con qué datos quedaría (los del lead; en `enlazar`, los del cliente existente no cambian, solo se completan). */
  datos: {
    nombres: string | null;
    primerApellido: string | null;
    segundoApellido: string | null;
    tipoDocumento: TipoDocumento | null;
    /** «••••1234» o `null`. */
    documento: string | null;
  };
  /** Sale del pipeline de leads (v-07: un lead convertido no queda en ningún pipeline de leads). `null` si no está en ninguno. */
  saleDe: { pipeline: string; etapa: string } | null;
}

/** El resultado de «Pasar a cliente». */
export interface ResultadoPasoACliente {
  leadId: string;
  clienteId: string;
  resultado: 'creado' | 'enlazado' | 'ya_era_cliente';
  enlazaPor: 'celular' | 'documento' | null;
  salioDelPipeline: boolean;
}

/** El texto que explica cada caso (un hecho, un sitio: el panel y el de Chatwoot dicen lo mismo). */
export function mensajePasoCliente(accion: AccionPasoCliente, faltan: readonly DatoPasoCliente[] = [], enlazaPor: 'celular' | 'documento' | null = null): string {
  if (accion === 'ya_es_cliente') return 'Ya es cliente.';
  if (accion === 'enlazar') return `Ya hay un cliente con ese ${enlazaPor === 'documento' ? 'documento' : 'celular'}: se une a él, sin duplicarlo.`;
  if (accion === 'crear') return 'Se crea el cliente con los datos que ya tiene.';
  const lista = faltan.map(f => NOMBRE_DATO_PASO_CLIENTE[f]);
  const texto = lista.length > 1 ? `${lista.slice(0, -1).join(', ')} y ${lista[lista.length - 1]}` : (lista[0] ?? 'datos');
  return `Falta ${texto}. La IA los pide en el chat; también puedes usar «Llenar con IA» en Chatwoot o completarlos en la ficha.`;
}

/** Las 4 últimas cifras de un documento («••••1234»), o `null`. */
export function documentoEnmascarado(documento: string | null): string | null {
  if (!documento) return null;
  return `••••${documento.slice(-4)}`;
}

/**
 * La acción de etapa «Marcar como cliente» (`marcar_cliente`), en lenguaje simple. Sale del pipeline: lo dice aquí para
 * que el negocio elija la etapa sabiéndolo.
 */
export const AYUDA_ACCION_MARCAR_CLIENTE =
  'Pasa a esta persona a «Clientes» con los datos que ya tiene (sin duplicar: si ya existe por celular o documento, la une). Al pasar a cliente sale de este pipeline. Si le faltan nombres, apellido o celular, no la pasa y lo dice en el historial de acciones.';

//****  2. Cargar clientes (Excel o CSV)  ****//

/** Filas de datos como máximo en un archivo (la base del negocio son ~15.400; con margen). */
export const MAXIMO_FILAS_CARGA_CLIENTES = 20_000;
/** Caracteres como máximo del archivo (≈ 20.000 filas de ~150 caracteres). Cabe en el tope de su ruta (8 MB). */
export const MAXIMO_CARACTERES_CARGA_CLIENTES = 3_500_000;
/** Filas que se procesan por vuelta del trabajo en segundo plano. */
export const LOTE_CARGA_CLIENTES = 250;

/** Las columnas que se reconocen por su encabezado (sin tildes ni mayúsculas). */
export const COLUMNAS_CARGA_CLIENTES = [
  'nombres',
  'apellidos',
  'primerApellido',
  'segundoApellido',
  'tipoDocumento',
  'documento',
  'celular',
  'correo',
  'fechaNacimiento',
  'sexo',
  'direccion',
] as const;
export type ColumnaCargaClientes = (typeof COLUMNAS_CARGA_CLIENTES)[number];

export const NOMBRE_COLUMNA_CARGA_CLIENTES: Readonly<Record<ColumnaCargaClientes, string>> = {
  nombres: 'Nombres',
  apellidos: 'Apellidos',
  primerApellido: 'Primer apellido',
  segundoApellido: 'Segundo apellido',
  tipoDocumento: 'Tipo de documento',
  documento: 'Documento',
  celular: 'Celular',
  correo: 'Correo',
  fechaNacimiento: 'Fecha de nacimiento',
  sexo: 'Sexo',
  direccion: 'Dirección',
};

/**
 * Qué pasa con cada fila del archivo:
 *  - `nuevo`: no está en el CRM; se crea el cliente.
 *  - `existente`: ya es cliente (por documento o celular); se completa solo lo que le falta, nunca se pisa.
 *  - `lead`: hoy es un lead con ese celular; pasa a cliente (sale del pipeline de leads) o, si se eligió, se deja.
 *  - `repetida`: el mismo documento o celular ya salió antes en el archivo; se ignora.
 *  - `error`: no se puede cargar (`motivo`).
 */
export const CLASES_FILA_CARGA_CLIENTES = ['nuevo', 'existente', 'lead', 'repetida', 'error'] as const;
export type ClaseFilaCargaClientes = (typeof CLASES_FILA_CARGA_CLIENTES)[number];

/** Por qué una fila no se puede cargar. Textos sin datos de la persona. */
export const MOTIVOS_ERROR_CARGA_CLIENTES = {
  sin_nombres: 'Sin nombres.',
  sin_apellido: 'Sin primer apellido.',
  nombre_invalido: 'Nombres o apellidos con caracteres que no son letras.',
  sin_celular: 'Sin celular.',
  celular_invalido: 'El celular no es un celular colombiano (10 cifras que empiezan por 3).',
  celular_de_otra_persona: 'Ese celular ya es de otro cliente con otro documento.',
  documento_de_otra_persona: 'Ese documento ya es de otro cliente.',
} as const;
export type MotivoErrorCargaClientes = keyof typeof MOTIVOS_ERROR_CARGA_CLIENTES;

/** Qué hacer con quien hoy es lead: pasarlo a cliente (sale del pipeline de leads) o dejarlo como lead (la fila no se carga). */
export const OPCIONES_LEADS_CARGA_CLIENTES = ['pasar', 'dejar'] as const;
export type OpcionLeadsCargaClientes = (typeof OPCIONES_LEADS_CARGA_CLIENTES)[number];

/** `POST /api/clientes/carga/revisar` `{ contenido }`: el resumen, sin nombres, documentos ni celulares. No escribe nada. */
export interface ResumenCargaClientes {
  filas: number;
  columnas: ColumnaCargaClientes[];
  separador: ';' | ',' | '\t' | null;
  nuevos: number;
  existentes: number;
  leads: number;
  repetidas: number;
  conError: number;
  /** Cuántas por cada motivo de error. */
  porMotivo: Partial<Record<MotivoErrorCargaClientes, number>>;
  /** Las primeras líneas con error, para buscarlas en el archivo (línea y motivo; nunca el dato). */
  errores: { linea: number; motivo: MotivoErrorCargaClientes }[];
  /** Filas con documento y sin tipo: se toman como cédula (CC). */
  sinTipoDocumento: number;
  /**
   * Filas que se cargan SIN documento porque el que traen no vale para el CRM (un tipo que no maneja, como RC o PPT, o
   * un número con letras en una cédula). Se cargan igual (por el celular) y el documento se completa después.
   */
  documentoDescartado: number;
  avisos: string[];
}

export const ESTADOS_CARGA_CLIENTES = ['en_curso', 'terminada', 'cancelada'] as const;
export type EstadoCargaClientes = (typeof ESTADOS_CARGA_CLIENTES)[number];

/** Una carga, con su avance. */
export interface CargaClientesVista {
  id: string;
  nombre: string;
  estado: EstadoCargaClientes;
  leads: OpcionLeadsCargaClientes;
  total: number;
  procesadas: number;
  creados: number;
  completados: number;
  sinCambios: number;
  leadsPasados: number;
  omitidas: number;
  conError: number;
  /** 0 a 100. */
  avance: number;
  creadaPor: string | null;
  creadaEn: string;
  terminadaEn: string | null;
}

/** `POST /api/clientes/carga` `{ nombre, contenido, leads }`. */
export interface IniciarCargaClientesEntrada {
  nombre: string;
  contenido: string;
  leads?: OpcionLeadsCargaClientes;
}
