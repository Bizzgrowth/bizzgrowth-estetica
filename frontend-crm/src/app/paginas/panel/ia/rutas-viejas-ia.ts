/**
 * Pantallas de IA que ahora son parte de la categoría
 * «Inteligencia artificial» (un solo lugar para la IA). Su ruta vieja
 * lleva a la sección y a la pestaña nuevas: un enlace guardado no se rompe.
 * Quien llega sin el permiso de esa sección lo resuelve la guarda de la
 * categoría, igual que antes la de la ruta vieja (`ia.routes.ts`).
 *
 * Sin dependencias de Angular a propósito: lo importan `app.routes.ts` y sus
 * pruebas sin arrastrar la categoría, que se carga perezosa.
 */
export const RUTAS_VIEJAS_IA: readonly { ruta: string; destino: string; antes: string; ahora: string }[] = [
  {
    ruta: 'prompt-ia',
    destino: '/panel/ia/que-ve-la-ia?vista=prompt',
    antes: 'Prompt de la IA',
    ahora: 'Qué ve la IA › Instrucciones en uso',
  },
  {
    ruta: 'respuestas-ia',
    destino: '/panel/ia/que-hizo-la-ia?vista=respuestas',
    antes: 'Respuestas de la IA',
    ahora: 'Qué hizo la IA › Respuestas y correcciones',
  },
  {
    ruta: 'claves',
    destino: '/panel/ia/proveedores-y-claves',
    antes: 'Servicios y claves',
    ahora: 'Proveedores y claves',
  },
  {
    ruta: 'modelo-agente',
    destino: '/panel/ia/modelo-y-proteccion',
    antes: 'Modelo y protección (pantalla suelta)',
    ahora: 'Modelo y protección',
  },
];

/**
 * Las rutas de las secciones dicen lo que hay en la pantalla. Cada ruta es el
 * título de la sección sin tildes y con guiones (`rutaDeTitulo`, con su
 * prueba). Las de antes llevan a las nuevas.
 */
export const SECCIONES_IA_RENOMBRADAS: Readonly<Record<string, string>> = {
  servicios: 'protocolos-de-la-ia',
  'servicios-del-agente': 'protocolos-de-la-ia',
  'datos-agendar': 'datos-para-agendar',
  conocimiento: 'conocimiento-del-negocio',
  preguntas: 'preguntas-sin-respuesta',
  'datos-personales': 'solicitudes-de-datos',
  modelo: 'modelo-y-proteccion',
  claves: 'proveedores-y-claves',
  'que-ve': 'que-ve-la-ia',
  'que-hizo': 'que-hizo-la-ia',
  'protocolos-del-agente': 'protocolos-de-la-ia',
  'que-ve-el-agente': 'que-ve-la-ia',
  'que-hizo-el-agente': 'que-hizo-la-ia',
  historial: 'historial-de-versiones',
  // «Voz» suma la lectura de fotos.
  voz: 'voz-y-fotos',
};

/**
 * secciones que se quitaron porque repetían lo de otro módulo. Su ruta lleva a donde vive el dato.
 */
export const SECCIONES_IA_QUITADAS: Readonly<Record<string, string>> = {
  'profesionales-y-catalogo': '/panel/servicios',
  profesionales: '/panel/servicios',
  // «Horarios» repetía el horario del negocio; lo que era solo de la IA está en «Comportamiento».
  horarios: '/panel/agenda/ia?ver=reglas',
};

/** La ruta de una sección a partir de su título visible: «Qué ve la IA» → `que-ve-la-ia`. */
export function rutaDeTitulo(titulo: string): string {
  return titulo
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
