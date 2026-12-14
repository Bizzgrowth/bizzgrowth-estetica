/**
 * CATALOGO-AGENTE: lo que el agente de IA sabe de servicios y de la
 * negocio vive en el CRM y lo edita el equipo desde el panel (`backend/sql/064_catalogo_agente.sql`).
 *
 * Aquí está el contrato de:
 *  - la API del agente (`GET /api/interno/agente/catalogo/buscar`, `…/catalogo/indice`, `GET /api/interno/agente/negocio`),
 *    con el token de servicio (ADR-018);
 *  - la edición desde el panel (`/api/catalogo-agente/*`, con sesión y permiso);
 *  - la carga con credencial propia (`/api/interno/catalogo-agente/carga/*`, `CRM_TOKEN_CARGA_CATALOGO`).
 *
 * Regla de lectura para el agente: lo que llega en `porConfirmar` NO lo ha confirmado el negocio y no se afirma.
 * Un precio solo llega si el negocio marcó el servicio con `precioDecible` y hay una regla vigente hoy.
 */
import type { DetalleCampo } from './errores';

//*************************************//
//****  Campos de la ficha         ****//
//*************************************//

/** Campos de texto de la ficha del agente, en el orden en que se muestran. */
export const CAMPOS_FICHA_AGENTE = [
  'paraQuien',
  'sesiones',
  'duracionServicio',
  'recuperacionCuidados',
  'resultados',
  'duracionEfecto',
  'contraindicaciones',
  'ademas',
] as const;
export type CampoFichaAgente = (typeof CAMPOS_FICHA_AGENTE)[number];

/** Lo que puede ir «por confirmar»: los campos de texto y la descripción pública del servicio. */
export const CAMPOS_POR_CONFIRMAR = ['descripcion', ...CAMPOS_FICHA_AGENTE] as const;
export type CampoPorConfirmar = (typeof CAMPOS_POR_CONFIRMAR)[number];

/** Etiqueta en español de cada campo (panel y archivo de revisión). */
export const ETIQUETAS_CAMPO_AGENTE: Readonly<Record<CampoPorConfirmar, string>> = {
  descripcion: 'Descripción para clientes',
  paraQuien: 'Para quién',
  sesiones: 'Sesiones',
  duracionServicio: 'Tiempo del servicio',
  recuperacionCuidados: 'Recuperación y cuidados',
  resultados: 'Cuándo se ven los resultados',
  duracionEfecto: 'Cuánto dura el efecto',
  contraindicaciones: 'Cuándo no se hace o se pospone',
  ademas: 'Además',
};

/** Columna SQL de cada campo de la ficha. */
export const COLUMNA_CAMPO_AGENTE: Readonly<Record<CampoPorConfirmar, string>> = {
  descripcion: 'descripcion',
  paraQuien: 'para_quien',
  sesiones: 'sesiones',
  duracionServicio: 'duracion_servicio',
  recuperacionCuidados: 'recuperacion_cuidados',
  resultados: 'resultados',
  duracionEfecto: 'duracion_efecto',
  contraindicaciones: 'contraindicaciones',
  ademas: 'ademas',
};

export const CATEGORIAS_TEMA_NEGOCIO = ['datos_negocio', 'reglas_servicios', 'pregunta_frecuente', 'criterio_negocio', 'contradiccion'] as const;
export type CategoriaTemaNegocio = (typeof CATEGORIAS_TEMA_NEGOCIO)[number];

export const TIPOS_SI_PREGUNTAN = ['ofrecer', 'no_se_hace'] as const;
export type TipoSiPreguntan = (typeof TIPOS_SI_PREGUNTAN)[number];

//*************************************//
//****  Edición (panel y carga)    ****//
//*************************************//

/** Ficha del agente de un servicio, tal como la edita el panel. Textos vacíos = null. */
export interface FichaAgenteEntrada {
  sinonimos: string[];
  paraQuien: string | null;
  sesiones: string | null;
  duracionServicio: string | null;
  recuperacionCuidados: string | null;
  resultados: string | null;
  duracionEfecto: string | null;
  contraindicaciones: string | null;
  ademas: string | null;
  precioDecible: boolean;
  codigosCatalogo: string[];
  porConfirmar: CampoPorConfirmar[];
  pendientesNegocio: string[];
  fuentes: Record<string, string>;
}

export interface FichaAgenteVista extends FichaAgenteEntrada {
  servicioId: string;
  version: number;
  origen: 'panel' | 'carga';
  actualizadoPor: string | null;
  actualizadoEn: string | null;
}

export interface TemaNegocioEntrada {
  clave: string;
  categoria: CategoriaTemaNegocio;
  tema: string;
  valor: string;
  palabrasClave: string[];
  visibleAgente: boolean;
  porConfirmar: boolean;
  fuente: string | null;
  orden: number;
  activo: boolean;
}

export interface TemaNegocioVista extends TemaNegocioEntrada {
  id: string;
  version: number;
  origen: 'panel' | 'carga';
  actualizadoEn: string;
}

export interface SiPreguntanEntrada {
  clave: string;
  tipo: TipoSiPreguntan;
  pregunta: string;
  sinonimos: string[];
  respuesta: string;
  /** Código del servicio del catálogo que se ofrece (opcional). */
  servicioCodigo: string | null;
  porConfirmar: boolean;
  fuente: string | null;
  activo: boolean;
}

export interface SiPreguntanVista extends Omit<SiPreguntanEntrada, 'servicioCodigo'> {
  id: string;
  servicioId: string | null;
  servicioCodigo: string | null;
  servicioNombre: string | null;
  version: number;
  origen: 'panel' | 'carga';
  actualizadoEn: string;
}

/** Datos base del servicio en la carga: los mismos del formulario de Servicios (`ValidadorServicio`). */
export interface ServicioCarga {
  codigo: string;
  nombre: string;
  categoria: string;
  descripcionPublica: string;
  requiereAsesoria: boolean;
  activo: boolean;
}

/** `POST /api/interno/catalogo-agente/carga/servicio`. */
export interface PeticionCargaServicio {
  servicio: ServicioCarga;
  ficha: FichaAgenteEntrada;
  /** true: dice qué haría, no escribe. */
  simular?: boolean;
}

export type AccionCarga = 'creado' | 'actualizado' | 'sin_cambios';

export interface ResultadoCarga {
  accion: AccionCarga;
  id: string | null;
  /** Campos que cambiaron (vacío si se crea o no cambia nada). */
  cambios: string[];
  simulado: boolean;
}

//*************************************//
//****  API del agente             ****//
//*************************************//

/**
 * Mismas rutas que `agente-ia/src/cerebro/contrato-catalogo.ts` (RUTAS_CATALOGO_AGENTE), relativas a
 * `/api/interno/agente/`. Cada respuesta trae primero los campos que lee el agente (`resultados`, `servicios`,
 * `datos`, `reglas`, con la forma de sus funciones `leer*`) y después el detalle (`porConfirmar`, `campos`…), que su
 * lector ignora.
 */
export const RUTAS_AGENTE_CATALOGO = {
  buscar: 'catalogo/buscar',
  indice: 'catalogo/indice',
  negocio: 'negocio',
  reglas: 'reglas',
} as const;

/** Lo que lee el agente de cada servicio (`ServicioCatalogo` de su contrato). */
export interface ResultadoCatalogoAgente {
  nombre: string;
  /** Solo lo confirmado y publicable: descripción, para quién, sesiones, tiempos, cuidados, resultados, además. Sin contraindicaciones ni precios. Hasta 1.200 caracteres (antes 900). */
  resumen: string;
  /** Texto con el precio vigente («1 unidad: 350.000 COP») SOLO si el negocio marcó `precioDecible`; si no, null. */
  precioDecible: string | null;
}

/** Una regla de precio vigente hoy de un servicio con `precioDecible`. */
export interface PrecioDecibleAgente {
  /** «1 unidad», «de 2 a 4 sesiones», «Zona: rostro completo». */
  descripcion: string;
  valorCop: number;
  formaValor: 'total' | 'por_unidad';
  unidad: string;
  vigenteHasta: string | null;
}

export interface ServicioAgente {
  codigo: string;
  nombre: string;
  categoria: string;
  /** Descripción para clientes (null si está por confirmar: va en `porConfirmar.descripcion`). */
  descripcion: string | null;
  sinonimos: string[];
  requiereAsesoria: boolean;
  /** Solo lo confirmado. Lo no confirmado va en `porConfirmar`. Un campo sin dato no aparece. */
  campos: Partial<Record<CampoFichaAgente, string>>;
  /** Lo que el negocio no ha confirmado: no se afirma. */
  porConfirmar: Partial<Record<CampoPorConfirmar, string>>;
  /** Afirmaciones que el negocio debe validar: no se dicen. */
  pendientesNegocio: string[];
  /** null salvo `precioDecible` y una regla vigente hoy. */
  precios: PrecioDecibleAgente[] | null;
  /** Los mismos precios como texto (lo que lee el agente), o null. */
  precioDecible: string | null;
  /** «Si preguntan por X, ofrecer este servicio». */
  siPreguntanPor: string[];
}

export interface SiPreguntanAgente {
  pregunta: string;
  tipo: TipoSiPreguntan;
  respuesta: string;
  servicio: string | null;
  porConfirmar: boolean;
}

/** `GET /api/interno/agente/catalogo/buscar?q=texto`. */
export interface RespuestaBuscarCatalogo {
  /** Lo que lee el agente (hasta 3). */
  resultados: ResultadoCatalogoAgente[];
  consulta: string;
  servicios: ServicioAgente[];
  siPreguntanPor: SiPreguntanAgente[];
}

/** `GET /api/interno/agente/catalogo/indice`. */
export interface RespuestaIndiceCatalogo {
  total: number;
  /** con la descripción pública, para que la IA sepa qué es cada uno sin inventarlo (caso de un servicio con nombre parecido a otro). */
  servicios: { nombre: string; categoria: string; descripcion: string | null }[];
  /**
   * lo que el negocio NO hace (entradas `no_se_hace` activas y confirmadas de «Si preguntan por…»), con
   * el servicio que se ofrece en su lugar si está activo. El agente con IA lo pone en su prefijo.
   */
  noSeHace: { pregunta: string; servicio: string | null }[];
}

export interface TemaNegocioAgente {
  clave: string;
  categoria: CategoriaTemaNegocio;
  tema: string;
  valor: string;
  porConfirmar: boolean;
}

/** `GET /api/interno/agente/negocio?tema=texto&categoria=…`. */
export interface RespuestaNegocioAgente {
  /** Lo que lee el agente: SOLO lo confirmado, `valor` hasta 800 caracteres (antes 600). */
  datos: { tema: string; valor: string }[];
  tema: string | null;
  /** Todo lo visible, con `porConfirmar`. */
  temas: TemaNegocioAgente[];
}

/** `GET /api/interno/agente/reglas?tema=texto`: las reglas ACTIVAS del agente (`reglas_agente`) de la cuenta. */
export interface RespuestaReglasAgente {
  /** `tema`: el código de la regla («identificarse-como-ia») o «regla del negocio» si la añadió el negocio. */
  reglas: { tema: string; texto: string; bloqueada: boolean; fundamento: string | null }[];
  tema: string | null;
}

//*************************************//
//****  Validación                 ****//
//*************************************//

const CLAVE = /^[a-z0-9][a-z0-9-]{0,79}$/;

function objeto(cuerpo: unknown): Record<string, unknown> {
  return cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
}

function textoOpcional(valor: unknown, campo: string, maximo: number, detalles: DetalleCampo[]): string | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string') {
    detalles.push({ campo, mensaje: 'Debe ser texto.' });
    return null;
  }
  const limpio = valor.trim();
  if (limpio.length > maximo) detalles.push({ campo, mensaje: `Hasta ${maximo} caracteres.` });
  return limpio || null;
}

function textoObligatorio(valor: unknown, campo: string, minimo: number, maximo: number, detalles: DetalleCampo[]): string {
  const texto = typeof valor === 'string' ? valor.trim() : '';
  if (texto.length < minimo || texto.length > maximo) detalles.push({ campo, mensaje: `Entre ${minimo} y ${maximo} caracteres.` });
  return texto;
}

function listaDeTextos(valor: unknown, campo: string, maxItems: number, maxLargo: number, detalles: DetalleCampo[], minusculas = false): string[] {
  if (valor === undefined || valor === null) return [];
  if (!Array.isArray(valor) || valor.some(v => typeof v !== 'string')) {
    detalles.push({ campo, mensaje: 'Debe ser una lista de textos.' });
    return [];
  }
  const vistos = new Set<string>();
  const salida: string[] = [];
  for (const crudo of valor as string[]) {
    const limpio = (minusculas ? crudo.toLowerCase() : crudo).replace(/\s+/g, ' ').trim();
    if (!limpio || vistos.has(limpio)) continue;
    if (limpio.length > maxLargo) {
      detalles.push({ campo, mensaje: `Cada elemento, hasta ${maxLargo} caracteres.` });
      continue;
    }
    vistos.add(limpio);
    salida.push(limpio);
  }
  if (salida.length > maxItems) detalles.push({ campo, mensaje: `Hasta ${maxItems} elementos.` });
  return salida;
}

function booleano(valor: unknown, campo: string, porDefecto: boolean, detalles: DetalleCampo[]): boolean {
  if (valor === undefined) return porDefecto;
  if (typeof valor !== 'boolean') detalles.push({ campo, mensaje: 'Debe ser verdadero o falso.' });
  return valor === true;
}

/** Valida la ficha del agente (panel y carga). Pura. */
export function validarFichaAgente(cuerpo: unknown): { detalles: DetalleCampo[]; valor: FichaAgenteEntrada | null } {
  const o = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  const textos = Object.fromEntries(CAMPOS_FICHA_AGENTE.map(c => [c, textoOpcional(o[c], c, 2000, detalles)])) as Record<CampoFichaAgente, string | null>;
  const porConfirmar = listaDeTextos(o.porConfirmar, 'porConfirmar', CAMPOS_POR_CONFIRMAR.length, 40, detalles);
  for (const campo of porConfirmar) {
    if (!(CAMPOS_POR_CONFIRMAR as readonly string[]).includes(campo)) detalles.push({ campo: 'porConfirmar', mensaje: `Campo desconocido: ${campo}.` });
  }
  const fuentesCrudas = o.fuentes === undefined || o.fuentes === null ? {} : o.fuentes;
  const fuentes: Record<string, string> = {};
  if (typeof fuentesCrudas !== 'object' || Array.isArray(fuentesCrudas)) {
    detalles.push({ campo: 'fuentes', mensaje: 'Debe ser un objeto campo → fuente.' });
  } else {
    for (const [k, v] of Object.entries(fuentesCrudas as Record<string, unknown>)) {
      if (typeof v !== 'string' || v.length > 300 || k.length > 40) detalles.push({ campo: 'fuentes', mensaje: 'Cada fuente, texto de hasta 300 caracteres.' });
      else if (v.trim()) fuentes[k] = v.trim();
    }
  }
  const valor: FichaAgenteEntrada = {
    sinonimos: listaDeTextos(o.sinonimos, 'sinonimos', 80, 80, detalles, true),
    ...textos,
    precioDecible: booleano(o.precioDecible, 'precioDecible', false, detalles),
    codigosCatalogo: listaDeTextos(o.codigosCatalogo, 'codigosCatalogo', 60, 30, detalles),
    porConfirmar: porConfirmar as CampoPorConfirmar[],
    pendientesNegocio: listaDeTextos(o.pendientesNegocio, 'pendientesNegocio', 40, 500, detalles),
    fuentes,
  };
  return detalles.length ? { detalles, valor: null } : { detalles: [], valor };
}

/** Valida un tema del negocio (panel y carga). Pura. */
export function validarTemaNegocio(cuerpo: unknown): { detalles: DetalleCampo[]; valor: TemaNegocioEntrada | null } {
  const o = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  const clave = typeof o.clave === 'string' ? o.clave.trim() : '';
  if (!CLAVE.test(clave)) detalles.push({ campo: 'clave', mensaje: 'Minúsculas, números y guiones; hasta 80.' });
  const categoria = typeof o.categoria === 'string' && (CATEGORIAS_TEMA_NEGOCIO as readonly string[]).includes(o.categoria) ? (o.categoria as CategoriaTemaNegocio) : null;
  if (!categoria) detalles.push({ campo: 'categoria', mensaje: `Una de: ${CATEGORIAS_TEMA_NEGOCIO.join(', ')}.` });
  const orden = o.orden === undefined ? 0 : o.orden;
  if (typeof orden !== 'number' || !Number.isInteger(orden) || orden < 0 || orden > 100_000) detalles.push({ campo: 'orden', mensaje: 'Entero entre 0 y 100000.' });
  const valor: TemaNegocioEntrada = {
    clave,
    categoria: categoria ?? 'datos_negocio',
    tema: textoObligatorio(o.tema, 'tema', 2, 200, detalles),
    valor: textoObligatorio(o.valor, 'valor', 2, 4000, detalles),
    palabrasClave: listaDeTextos(o.palabrasClave, 'palabrasClave', 60, 120, detalles, true),
    visibleAgente: booleano(o.visibleAgente, 'visibleAgente', true, detalles),
    porConfirmar: booleano(o.porConfirmar, 'porConfirmar', false, detalles),
    fuente: textoOpcional(o.fuente, 'fuente', 300, detalles),
    orden: typeof orden === 'number' ? orden : 0,
    activo: booleano(o.activo, 'activo', true, detalles),
  };
  return detalles.length ? { detalles, valor: null } : { detalles: [], valor };
}

/** Valida una entrada de «si preguntan por» (panel y carga). Pura. */
export function validarSiPreguntan(cuerpo: unknown): { detalles: DetalleCampo[]; valor: SiPreguntanEntrada | null } {
  const o = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  const clave = typeof o.clave === 'string' ? o.clave.trim() : '';
  if (!CLAVE.test(clave)) detalles.push({ campo: 'clave', mensaje: 'Minúsculas, números y guiones; hasta 80.' });
  const tipo = typeof o.tipo === 'string' && (TIPOS_SI_PREGUNTAN as readonly string[]).includes(o.tipo) ? (o.tipo as TipoSiPreguntan) : null;
  if (!tipo) detalles.push({ campo: 'tipo', mensaje: 'ofrecer o no_se_hace.' });
  const codigo = textoOpcional(o.servicioCodigo, 'servicioCodigo', 30, detalles);
  if (codigo && !/^[A-Z0-9]{2,30}$/.test(codigo.toUpperCase())) detalles.push({ campo: 'servicioCodigo', mensaje: 'Código del servicio: letras y números.' });
  const valor: SiPreguntanEntrada = {
    clave,
    tipo: tipo ?? 'ofrecer',
    pregunta: textoObligatorio(o.pregunta, 'pregunta', 2, 160, detalles),
    sinonimos: listaDeTextos(o.sinonimos, 'sinonimos', 40, 80, detalles, true),
    respuesta: textoObligatorio(o.respuesta, 'respuesta', 2, 1000, detalles),
    servicioCodigo: codigo ? codigo.toUpperCase() : null,
    porConfirmar: booleano(o.porConfirmar, 'porConfirmar', false, detalles),
    fuente: textoOpcional(o.fuente, 'fuente', 300, detalles),
    activo: booleano(o.activo, 'activo', true, detalles),
  };
  return detalles.length ? { detalles, valor: null } : { detalles: [], valor };
}
