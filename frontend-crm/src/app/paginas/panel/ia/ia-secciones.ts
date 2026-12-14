import { TITULOS_SECCION_IA, TITULOS_TIPO_ELEMENTO_IA } from '@bizzgrowth-crm/contratos';
import type { NombreIcono } from '../../../core/shared/components/icono/icono.component';
import { permisosIa, type PermisosIa } from './permisos-ia';

/**
 * Cómo le llega al agente lo que se edita en cada sección:
 * - `borrador`: se edita en el borrador y aplica al publicar;
 * - `inmediato`: aplica al instante, con su propio historial;
 * - `lectura`: aquí solo se ve y se edita en otra página;
 * - `transparencia`: «Qué ve», «Qué hizo» y «Probar».
 */
export type ModoEntradaIa = 'borrador' | 'inmediato' | 'lectura' | 'transparencia' | 'mixto';

export interface EntradaIa {
  ruta: string;
  titulo: string;
  grupo: string;
  icono: NombreIcono;
  modo: ModoEntradaIa;
  /** Claves del resumen (`GET /api/ia`) que marcan la sección como «con cambios sin publicar». */
  claves: string[];
  /** Solo para el perfil de la plataforma (Dirección o Administración): el negocio no la ve ni la abre. */
  soloPlataforma?: true;
}

/**
 * Las secciones de la categoría, en el orden del menú interno. Todas se abren
 * con el único permiso del módulo, `ia:gestionar`: no hay
 * permisos por sección. El menú, las guardas de las rutas y la primera
 * sección a la que se entra leen la misma lista.
 *
 * ocho entradas con nombres llanos (`GRUPOS_IA`), con pestañas. «Profesionales y catálogo» se quitó (solo repetía lo de
 * «Servicios» y «Asignación»: su ruta lleva a «Servicios»); «Datos para agendar» enseña la lista única de los
 * datos para agendar y ya no se edita aquí.
 */
export const ENTRADAS_IA: readonly EntradaIa[] = [
  // «Comportamiento» lleva también «Cuándo responde la IA» (la sección `horarios`). La pantalla «Horarios» se
  // quitó: repetía el horario del negocio, que vive en «Agenda › Lo que agenda la IA» (rutas-viejas-ia.ts).
  { ruta: 'comportamiento', titulo: 'Comportamiento', grupo: 'Comportamiento', icono: 'bot', modo: 'mixto', claves: ['comportamiento', 'horarios'] },
  { ruta: 'voz-y-fotos', titulo: 'Voz y fotos', grupo: 'Comportamiento', icono: 'conversaciones', modo: 'borrador', claves: ['voz'] },
  // Lo que la IA escribe siempre igual (acuses, agradecimientos, el cupo apartado) y cómo pide cada dato.
  { ruta: 'mensajes-fijos', titulo: 'Mensajes fijos', grupo: 'Comportamiento', icono: 'conversaciones', modo: 'borrador', claves: ['mensajesFijos'] },
  { ruta: 'protocolos-de-la-ia', titulo: 'Protocolos de la IA', grupo: 'Avisos al equipo', icono: 'servicios', modo: 'borrador', claves: ['servicio'] },
  { ruta: 'responsables', titulo: 'Responsables', grupo: 'Avisos al equipo', icono: 'usuarios', modo: 'borrador', claves: ['responsable'] },
  // (A): avisa a la persona de turno cuando la IA deja un caso delicado, una urgencia o una queja; apagado por defecto.
  { ruta: 'alertas-al-turno', titulo: 'Alertas al turno', grupo: 'Avisos al equipo', icono: 'alerta', modo: 'inmediato', claves: [] },
  // el nombre, la dirección, cómo llegar y el teléfono que dice el asistente (antes escritos en su código).
  { ruta: 'datos-del-negocio', titulo: 'Datos del negocio', grupo: 'El negocio', icono: 'telefono', modo: 'borrador', claves: ['negocio'] },
  { ruta: 'asesoria', titulo: 'Asesoría', grupo: 'El negocio', icono: 'etiqueta', modo: 'inmediato', claves: [] },
  // lo que las asesoras mandaban (PDF, enlaces, imágenes), para que la IA lo mande igual; por confirmar y apagado al cargarlo.
  { ruta: 'material-para-enviar', titulo: 'Material para enviar', grupo: 'El negocio', icono: 'documento', modo: 'inmediato', claves: [] },
  // Los textos que las asesoras insertan en Chatwoot con «/»: se editan aquí y Chatwoot se actualiza solo (184).
  { ruta: 'respuestas-rapidas-de-chatwoot', titulo: 'Respuestas rápidas de Chatwoot', grupo: 'El negocio', icono: 'conversaciones', modo: 'inmediato', claves: [] },
  { ruta: 'conocimiento-del-negocio', titulo: 'Conocimiento del negocio', grupo: 'Conocimiento', icono: 'documento', modo: 'inmediato', claves: [] },
  { ruta: 'preguntas-sin-respuesta', titulo: 'Preguntas sin respuesta', grupo: 'Conocimiento', icono: 'buscar', modo: 'inmediato', claves: [] },
  // «Preguntar a la IA» en Documentos (P7): apagado por defecto; aplica al publicar.
  { ruta: 'asistente-de-documentos', titulo: 'Asistente de documentos', grupo: 'Conocimiento', icono: 'documento', modo: 'borrador', claves: ['asistenteDocumentos'] },
  { ruta: 'datos-para-agendar', titulo: 'Datos para agendar', grupo: 'Datos de clientes', icono: 'agenda', modo: 'lectura', claves: [] },
  { ruta: 'solicitudes-de-datos', titulo: 'Solicitudes de datos', grupo: 'Datos de clientes', icono: 'candado', modo: 'mixto', claves: ['datosPersonales'] },
  // «Qué ve» junta la vista previa y el antiguo «Prompt de la IA»; «Qué hizo», las
  // trazas y las antiguas «Respuestas de la IA».
  { ruta: 'probar', titulo: 'Probar', grupo: 'Probar y revisar', icono: 'conversaciones', modo: 'transparencia', claves: [] },
  { ruta: 'que-ve-la-ia', titulo: 'Qué ve la IA', grupo: 'Probar y revisar', icono: 'ojo', modo: 'transparencia', claves: [] },
  { ruta: 'que-hizo-la-ia', titulo: 'Qué hizo la IA', grupo: 'Probar y revisar', icono: 'auditoria', modo: 'transparencia', claves: [] },
  { ruta: 'historial-de-versiones', titulo: 'Historial de versiones', grupo: 'Probar y revisar', icono: 'refrescar', modo: 'transparencia', claves: [] },
  { ruta: 'modelo-y-proteccion', titulo: 'Modelo y protección', grupo: 'Modelo y claves', icono: 'ajustes', modo: 'inmediato', claves: [] },
  // Antes «Servicios y claves» (/panel/claves), fuera de la categoría.
  {
    ruta: 'proveedores-y-claves',
    titulo: 'Proveedores y claves',
    grupo: 'Modelo y claves',
    icono: 'cuentas',
    modo: 'inmediato',
    claves: [],
  },
  // Lo técnico de la IA (cómo redacta, el revisor, la continuidad tras el traspaso, los límites de llamadas y los textos
  // «Agendar» del modo de reglas fijas): solo el perfil de la plataforma.
  {
    ruta: 'avanzado-plataforma',
    titulo: 'Avanzado (plataforma)',
    grupo: 'Modelo y claves',
    icono: 'ajustes',
    modo: 'mixto',
    claves: [],
    soloPlataforma: true,
  },
];

/**
 * (2.ª vuelta, «unas 8-10 entradas como mucho»): las entradas del menú lateral. Cada una abre su primera
 * sección y enseña las demás de su grupo como pestañas arriba del contenido.
 */
export const GRUPOS_IA: readonly { titulo: string; icono: NombreIcono }[] = [
  { titulo: 'Comportamiento', icono: 'bot' },
  { titulo: 'Avisos al equipo', icono: 'usuarios' },
  { titulo: 'El negocio', icono: 'telefono' },
  { titulo: 'Conocimiento', icono: 'documento' },
  { titulo: 'Datos de clientes', icono: 'candado' },
  { titulo: 'Probar y revisar', icono: 'ojo' },
  { titulo: 'Modelo y claves', icono: 'ajustes' },
];

export function entradaIa(ruta: string): EntradaIa | undefined {
  return ENTRADAS_IA.find(e => e.ruta === ruta);
}

/** ¿Se puede abrir la sección? Con `ia:gestionar`, cualquiera (las de la plataforma, solo con su perfil); sin él, ninguna. */
export function seccionAbierta(entrada: EntradaIa | undefined, p: PermisosIa): boolean {
  return !!entrada && p.gestionar && (!entrada.soloPlataforma || p.plataforma);
}

/**
 * ¿Sale en el menú lateral? Con el permiso del módulo, igual que se abre. «Proveedores y claves» sale siempre: el estado,
 * el saldo y su aviso se ven con el permiso; para probar o cambiar una clave, la pantalla pide el código de seguridad y
 * lleva a activarlo.
 */
export function enMenuIa(entrada: EntradaIa, p: PermisosIa): boolean {
  return seccionAbierta(entrada, p);
}

/** ¿El menú principal enseña «Inteligencia artificial»? Solo con `ia:gestionar`. */
export function hayAlgunaSeccionIa(puede: Parameters<typeof permisosIa>[0]): boolean {
  return permisosIa(puede).gestionar;
}

/** La primera sección (`comportamiento`), o null sin el permiso del módulo. */
export function primeraRutaIa(p: PermisosIa): string | null {
  return p.gestionar ? ENTRADAS_IA[0].ruta : null;
}

/** Nombre legible de la sección de un cambio (`comportamiento` → «Comportamiento»). */
export function tituloSeccion(clave: string): string {
  return (TITULOS_SECCION_IA as Record<string, string>)[clave] ?? (TITULOS_TIPO_ELEMENTO_IA as Record<string, string>)[clave] ?? clave;
}

/** Nombre legible de un campo de un cambio, sin nombres de variables. */
const CAMPOS: Record<string, string> = {
  tono: 'Tono',
  identidad: 'Identidad y tono',
  asesorar: 'Cómo asesorar',
  agendar: 'Cómo llevar a agendar',
  nuncaHacer: 'Qué nunca hacer',
  rafagaEsperaS: 'Espera antes de responder',
  atencionAgente: 'A qué horas responde la IA',
  // los tres interruptores de «Voz y fotos».
  leerFotos: 'Leer las fotos que envían',
  transcripcion: 'Escuchar notas de voz',
  responderConVoz: 'Responder con notas de voz',
  proveedorTranscripcion: 'Servicio para entender la voz',
  proveedorVoz: 'Voz con la que responde',
  plazoRespuestaDiasHabiles: 'Plazo de respuesta',
  // «Datos del negocio».
  direccion: 'Dirección',
  comoLlegar: 'Cómo llegar',
  telefono: 'Teléfono para llamar',
  sinDatosEnRiesgoVital: 'Sin datos en riesgo vital',
  sinDatosEnUrgenciaGrave: 'Sin datos en urgencia',
  orden: 'Orden de la lista',
  nombre: 'Nombre',
  cuandoAplica: 'Cuándo aplica',
  queHace: 'Qué hace la IA',
  responsable: 'A quién avisa',
  etiqueta: 'Etiqueta o nombre',
  mensajeCliente: 'Qué le dice al cliente',
  sigueAtendiendo: 'Sigue atendiendo',
  pasaAPersona: 'Pasa a una asesora',
  urgente: 'Aviso urgente',
  registra: 'Qué registra',
  pideDatos: 'Pide los datos para agendar',
  palabrasClave: 'Palabras clave',
  tipo: 'Persona o equipo',
  chatwootEquipoId: 'Equipo en Chatwoot',
  chatwootUsuarioId: 'Persona en Chatwoot',
  horario: 'Horario',
  notaHorario: 'Nota del horario',
  descripcion: 'Descripción',
  validacion: 'Validación',
  exigidoPara: 'Para qué se exige',
  activo: 'Activo',
};

export function tituloCampo(campo: string): string {
  return CAMPOS[campo] ?? campo;
}
