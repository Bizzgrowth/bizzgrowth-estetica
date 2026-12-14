/**
 * Los datos de la persona que el agente exige antes de agendar, UNA sola definición.
 *
 * Los lee:
 *  · la ficha de datos del panel de Chatwoot (`backend/src/modulos/chatwoot-botones/ficha-contacto.ts`, que se los manda
 *    al script `frontend-crm/public/chatwoot/ficha-contacto.js`);
 *  · «Inteligencia artificial › Datos para agendar» del CRM, cuya lista arranca con los fijos de aquí
 *    (`DATOS_AGENDAR_FIJOS`, que el negocio redacta pero no quita) y a la que el negocio suma los suyos;
 *  · el agente, que no aparta un cupo ni pasa a una persona sin los fijos (`CAMPOS_EXIGIDOS_IA`) ni sin los que el
 *    negocio sumó (le llegan del CRM en `faltan` de la ficha).
 */
import { TIPOS_DOCUMENTO } from './modelo';
import type { CampoFichaIa } from './modulo-ia';

export interface DatoPersona {
  /** La clave en la ficha de Chatwoot y en su `PATCH` (snake_case, como las columnas). */
  readonly clave: string;
  readonly etiqueta: string;
  /** Sin este dato no se agenda. */
  readonly obligatorio: boolean;
  readonly opciones?: readonly string[];
  /** El campo de la ficha de la IA donde el agente lo guarda. */
  readonly campoIa: CampoFichaIa;
}

export const DATOS_PERSONA = [
  { clave: 'nombres', etiqueta: 'Nombres', obligatorio: true, campoIa: 'nombres' },
  { clave: 'primer_apellido', etiqueta: 'Primer apellido', obligatorio: true, campoIa: 'apellidos' },
  { clave: 'segundo_apellido', etiqueta: 'Segundo apellido', obligatorio: false, campoIa: 'apellidos' },
  { clave: 'tipo_documento', etiqueta: 'Tipo de documento', obligatorio: true, opciones: TIPOS_DOCUMENTO, campoIa: 'tipoDocumento' },
  { clave: 'documento', etiqueta: 'Documento', obligatorio: true, campoIa: 'numeroDocumento' },
  { clave: 'fecha_nacimiento', etiqueta: 'Fecha de nacimiento', obligatorio: false, campoIa: 'fechaNacimiento' },
  // El celular de contacto (061), no la llave con que la conversación encuentra a la persona.
  { clave: 'celular', etiqueta: 'Celular', obligatorio: false, campoIa: 'celular' },
  { clave: 'correo', etiqueta: 'Correo', obligatorio: false, campoIa: 'correo' },
  { clave: 'direccion', etiqueta: 'Dirección', obligatorio: false, campoIa: 'direccion' },
] as const satisfies readonly DatoPersona[];

export type ClaveDatoPersona = (typeof DATOS_PERSONA)[number]['clave'];

/**
 * Lo que el agente exige antes de apartar un cupo o de pasar a una persona para agendar: los datos obligatorios de la persona (en
 * los campos de su ficha) y dos más: la edad y el
 * servicio de interés (para qué es la cita). El día y la hora los trae el cupo.
 */
export type CampoExigidoIa = 'nombres' | 'apellidos' | 'tipoDocumento' | 'numeroDocumento' | 'edad' | 'servicio';
type ObligatorioPersona = Extract<(typeof DATOS_PERSONA)[number], { obligatorio: true }>['campoIa'];
export const CAMPOS_EXIGIDOS_IA: readonly CampoExigidoIa[] = [
  ...new Set(DATOS_PERSONA.filter(d => d.obligatorio).map(d => d.campoIa as ObligatorioPersona)),
  'edad',
  'servicio',
];

/** Cómo se nombra cada campo exigido en la lista que lee el modelo y en el CRM. */
export const ETIQUETAS_EXIGIDOS_IA: Readonly<Record<CampoExigidoIa, string>> = {
  nombres: 'Nombres',
  apellidos: 'Apellidos',
  tipoDocumento: 'Tipo de documento',
  numeroDocumento: 'Número de documento',
  edad: 'Edad',
  servicio: 'Servicio',
};

/** ¿El agente pide este dato antes de apartar? Sí, si su campo es uno de los exigidos y es obligatorio. Pura. */
export function laIaLoPide(dato: DatoPersona): boolean {
  return dato.obligatorio && (CAMPOS_EXIGIDOS_IA as readonly string[]).includes(dato.campoIa);
}

/** El campo de la ficha de la IA (y la clave en «Datos para agendar») de cada dato exigido. */
export const CLAVE_FICHA_EXIGIDO_IA: Readonly<Record<CampoExigidoIa, CampoFichaIa>> = {
  nombres: 'nombres',
  apellidos: 'apellidos',
  tipoDocumento: 'tipoDocumento',
  numeroDocumento: 'numeroDocumento',
  edad: 'edad',
  servicio: 'servicioInteres',
};

/**
 * Los «Datos para agendar» fijos: los exigidos, con la clave de la ficha. El negocio cambia cómo se piden (nombre,
 * descripción, mensaje) pero no los quita ni deja de exigirlos: sin ellos no se crea la persona, el CRM no
 * confirma la cita (servicio del catálogo).
 */
export const DATOS_AGENDAR_FIJOS: readonly CampoFichaIa[] = CAMPOS_EXIGIDOS_IA.map(c => CLAVE_FICHA_EXIGIDO_IA[c]);

/** El día y la hora los trae el cupo que ella elige: no son un dato que se pida aparte. */
export const DATOS_DEL_CUPO: readonly CampoFichaIa[] = ['diaPreferido', 'horaPreferida'];

export function esDatoAgendarFijo(clave: string): boolean {
  return (DATOS_AGENDAR_FIJOS as readonly string[]).includes(clave);
}
