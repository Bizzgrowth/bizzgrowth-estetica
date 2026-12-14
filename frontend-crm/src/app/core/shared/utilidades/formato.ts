/**
 * Formato y etiquetas del CRM.
 *
 * Toda fecha se presenta en la zona del negocio (`window.BIZZ_CONFIG.zonaHoraria` de config.js, por defecto America/Bogota): el backend guarda instantes en UTC
 * y el negocio opera en hora del negocio, así que la zona se fija explícitamente y nunca
 * se deja a merced de la del navegador.
 */

import { esCelular, type EstadoSla } from '@bizzgrowth-crm/contratos';

/** Zona IANA del negocio: sale de config.js (editable sin recompilar) y, sin él, America/Bogota. */
function zonaConfigurada(): string {
  const valor = (globalThis as { BIZZ_CONFIG?: { zonaHoraria?: string } }).BIZZ_CONFIG?.zonaHoraria?.trim();
  if (!valor) return 'America/Bogota';
  try {
    new Intl.DateTimeFormat('es', { timeZone: valor });
    return valor;
  } catch {
    return 'America/Bogota';
  }
}

export const ZONA: string = zonaConfigurada();
const LOCAL = 'es-CO';

/**
 * Desfase UTC de la zona del negocio en una fecha y hora locales (`AAAA-MM-DD`, `HH:MM`), como «-05:00»:
 * sirve para armar un instante ISO a partir de lo que escribe la persona sin fijar un desfase a mano.
 */
export function desfaseNegocio(fecha: string, hora = '12:00'): string {
  const [a, m, d] = fecha.split('-').map(Number);
  const [h, mi] = hora.split(':').map(Number);
  const local = Date.UTC(a, m - 1, d, h, mi || 0);
  let instante = local;
  let minutos = 0;
  for (let i = 0; i < 2; i++) {
    const p: Record<string, number> = {};
    new Intl.DateTimeFormat('en-US', { timeZone: ZONA, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date(instante))
      .forEach(x => { if (x.type !== 'literal') p[x.type] = Number(x.value); });
    minutos = Math.round((Date.UTC(p['year'], p['month'] - 1, p['day'], p['hour'] % 24, p['minute']) - instante) / 60000);
    instante = local - minutos * 60000;
  }
  const abs = Math.abs(minutos);
  return `${minutos < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** Fecha del día de hoy en hora del negocio, en formato AAAA-MM-DD. */
export function hoyNegocio(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: ZONA });
}

/** Suma días a una fecha AAAA-MM-DD sin salirse del calendario civil. */
export function sumarDias(fecha: string, dias: number): string {
  const base = new Date(`${fecha}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + dias);
  return base.toISOString().slice(0, 10);
}

/** 09:30 a. m. */
export function horaNegocio(iso: string): string {
  return new Date(iso).toLocaleTimeString(LOCAL, {
    timeZone: ZONA,
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** */
export function fechaNegocio(iso: string): string {
  return new Date(iso).toLocaleDateString(LOCAL, {
    timeZone: ZONA,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/** 09:30 a. m. */
export function fechaHoraNegocio(iso: string): string {
  return `${fechaNegocio(iso)}, ${horaNegocio(iso)}`;
}

/**
 * 09:30:07 a. m. — con segundos: para saber quién pidió primero un
 * mismo cupo (dos clientes pueden pedirlo en el mismo minuto).
 */
export function fechaHoraSegundosNegocio(iso: string): string {
  const hora = new Date(iso).toLocaleTimeString(LOCAL, { timeZone: ZONA, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `${fechaNegocio(iso)}, ${hora}`;
}

/**
 * Día de la semana y fecha: «Miércoles, 23 de septiembre».
 *
 * Se capitaliza aquí y no con `text-transform: capitalize`, que pondría en
 * mayúscula **todas** las palabras y dejaría «Jueves, 24 De Septiembre». En
 * español solo va en mayúscula la inicial.
 */
export function diaLargoNegocio(fecha: string): string {
  const texto = new Date(`${fecha}T12:00:00Z`).toLocaleDateString(LOCAL, {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return mayusculaInicial(texto);
}

/** Primera letra en mayúscula, el resto tal cual. */
export function mayusculaInicial(texto: string): string {
  if (texto.length === 0) return texto;
  return texto.charAt(0).toLocaleUpperCase(LOCAL) + texto.slice(1);
}

/** Pesos colombianos sin decimales: $ 180.000 */
export function pesos(valor: number): string {
  return new Intl.NumberFormat(LOCAL, {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(valor);
}

/**
 * lo que se ve cuando la persona no tiene celular. Quien escribe por Instagram o Facebook llega
 * sin teléfono y el CRM guarda como su «teléfono» la identidad interna `chatwoot:<id del contacto>` (la llave con la
 * que la reconoce, `conversaciones-derivadas.ts`). En producción una tarjeta enseñaba «chatwoot:3775».
 */
export const SIN_CELULAR = 'Sin celular';

/**
 * ¿Es un número de teléfono (cifras, «+», espacios, guiones, puntos o paréntesis) y no una identidad interna? Vive en
 * los contratos: la búsqueda de Leads, que lo usa, corre también en el servidor.
 */
export { esCelular };

/** Celular legible: 300 123 4567. Lo que no es un número (`chatwoot:<id>`, vacío), «Sin celular». */
export function telefonoLegible(valor: string): string {
  if (!esCelular(valor)) return SIN_CELULAR;
  const digitos = valor.replace(/\D/g, '').slice(-10);
  if (digitos.length !== 10) return valor;
  return `${digitos.slice(0, 3)} ${digitos.slice(3, 6)} ${digitos.slice(6)}`;
}

/** Nombre completo del cliente a partir de sus partes. */
export function nombreCompleto(persona: {
  nombres: string;
  primerApellido: string;
  segundoApellido?: string | null;
}): string {
  return [persona.nombres, persona.primerApellido, persona.segundoApellido]
    .filter(Boolean)
    .join(' ');
}

/** Iniciales para los avatares, sin cargar ninguna imagen. */
export function iniciales(texto: string): string {
  // Solo palabras que empiezan con letra: «(demo)» o «[EJEMPLO]» no dan iniciales.
  const partes = texto.trim().split(/\s+/).filter(parte => /^\p{L}/u.test(parte));
  const primera = partes[0]?.charAt(0) ?? '';
  const segunda = partes.length > 1 ? (partes[partes.length - 1]?.charAt(0) ?? '') : '';
  return (primera + segunda).toUpperCase();
}

//****************************************//
//**** ETIQUETAS DE ESTADO (español) ****//
//****************************************//
// El usuario nunca ve el valor técnico del estado.

export const ETIQUETA_ESTADO_CITA: Record<string, string> = {
  propuesta: 'Por confirmar',
  confirmada_local: 'Confirmada',
  asistio: 'Asistió',
  no_asistio: 'No asistió',
  cancelada: 'Cancelada',
  liberada: 'Liberada',
};

export const ETIQUETA_TIPO_CITA: Record<string, string> = {
  asesoria: 'Asesoría',
  servicio: 'Servicio',
  control: 'Control',
};

export const ETIQUETA_ESTADO_CLIENTE: Record<string, string> = {
  activo: 'Activo',
  inactivo: 'Inactivo',
  no_contactar: 'No contactar',
};

export const ETIQUETA_ESTADO_LEAD: Record<string, string> = {
  nuevo: 'Nuevo',
  en_atencion: 'En atención',
  convertido: 'Convertido',
  perdido: 'Perdido',
};

/**
 * Tiempo de la primera respuesta a un lead, sin la sigla «SLA». Un solo mapa
 * para las vistas de Leads (por temperatura y por tiempo de respuesta) y la
 * ficha. Los grupos del panel de leads (`GRUPOS_SLA_PANEL`) son claves de
 * este mismo mapa: el grupo `vencido`, que junta «Fuera de plazo» y «Muy
 * retrasado», se llama «Fuera de plazo».
 */
export const ETIQUETA_TIEMPO_RESPUESTA: Readonly<Record<EstadoSla, string>> = {
  a_tiempo: 'A tiempo',
  por_vencer: 'Por vencer',
  vencido: 'Fuera de plazo',
  critico: 'Muy retrasado',
};

export const ETIQUETA_CANAL: Record<string, string> = {
  local: 'Panel',
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  facebook: 'Facebook',
  referido: 'Referido',
};

export const ETIQUETA_MODO_COMUNICACION: Record<string, string> = {
  formal: 'Formal',
  calido: 'Cálido',
  no_escribir: 'No escribirle',
};

/**
 * Etiqueta legible del rol de plataforma. «de plataforma» distingue a
 * Dirección y Administración de plataforma del rol de negocio
 * «Administración», que es de la institución.
 */
export const ETIQUETA_ROL: Record<string, string> = {
  owner: 'Dirección de plataforma',
  admin: 'Administración de plataforma',
  user: 'Equipo',
};

export const ETIQUETA_ESTADO_USUARIO: Record<string, string> = {
  activo: 'Activo',
  suspendido: 'Suspendido',
  retirado: 'Retirado',
};

export const ETIQUETA_TIPO_DOCUMENTO: Record<string, string> = {
  CC: 'Cédula de ciudadanía',
  CE: 'Cédula de extranjería',
  PA: 'Pasaporte',
  TI: 'Tarjeta de identidad',
};

export const ETIQUETA_SEXO: Record<string, string> = {
  femenino: 'Femenino',
  masculino: 'Masculino',
  otro: 'Otro',
  no_declara: 'Prefiere no decirlo',
};

/**
 * Los nombres de los días, de domingo (0) a sábado (6), como `Date.getDay()`.
 * La única lista del panel: Agenda y la agenda de la IA la importan.
 */
export const ETIQUETA_DIA_SEMANA: readonly string[] = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
];

/** Los días de lunes a domingo, en índices de `ETIQUETA_DIA_SEMANA`. */
export const ORDEN_LUNES_A_DOMINGO = [1, 2, 3, 4, 5, 6, 0] as const;

/**
 * Meses en minúscula, como se escriben en medio de una frase («14 de marzo»).
 * La única lista del panel: Agenda la importa.
 */
export const NOMBRES_MES: readonly string[] = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];
