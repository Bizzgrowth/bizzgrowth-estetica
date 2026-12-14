import { entradaIa } from '../ia-secciones';

/**
 * De qué sección del CRM sale cada parte de lo que recibe el agente («Qué ve
 * el agente»). Solo dice lo que se sabe: una parte que no se edita en el CRM
 * lo dice así, en vez de colgarla de una sección cualquiera.
 */
export interface OrigenCrm {
  /** Ruta de la sección dentro de «Inteligencia artificial», o null si no se edita en el CRM. */
  ruta: string | null;
  /** Nombre de la sección, tal como sale en el menú lateral. */
  titulo: string | null;
}

export const SIN_ORIGEN_CRM: OrigenCrm = { ruta: null, titulo: null };

/** Palabras del título de una parte → sección. Va de lo más concreto a lo más general. */
const PISTAS: readonly { pistas: readonly string[]; ruta: string }[] = [
  { pistas: ['datos para agendar'], ruta: 'datos-para-agendar' },
  { pistas: ['datos personales'], ruta: 'solicitudes-de-datos' },
  { pistas: ['servicio'], ruta: 'protocolos-de-la-ia' },
  { pistas: ['responsable'], ruta: 'responsables' },
  { pistas: ['asesoria'], ruta: 'asesoria' },
  { pistas: ['conocimiento', 'datos del negocio'], ruta: 'conocimiento-del-negocio' },
  // cuándo responde la IA se edita en «Comportamiento» (el horario del negocio, en «Agenda»).
  { pistas: ['horario', 'festivo'], ruta: 'comportamiento' },
  { pistas: ['voz', 'foto'], ruta: 'voz-y-fotos' },
  // Tono, instrucciones base, «qué nunca hacer» y reglas de negocio se editan en «Comportamiento».
  { pistas: ['identidad', 'tono', 'asesorar', 'llevar a agendar', 'nunca hacer', 'regla'], ruta: 'comportamiento' },
];

function normal(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** La sección del CRM de la que sale una parte, por su título. */
export function origenDeTitulo(titulo: string | null): OrigenCrm {
  if (!titulo) return SIN_ORIGEN_CRM;
  const t = normal(titulo);
  const pista = PISTAS.find(p => p.pistas.some(x => t.includes(x)));
  return pista ? origenDeRuta(pista.ruta) : SIN_ORIGEN_CRM;
}

export function origenDeRuta(ruta: string): OrigenCrm {
  const entrada = entradaIa(ruta);
  return entrada ? { ruta: entrada.ruta, titulo: entrada.titulo } : SIN_ORIGEN_CRM;
}

export interface BloqueInstrucciones {
  /** El título sin «# », o null para lo que va antes del primer título. */
  titulo: string | null;
  /** El texto del bloque, con su título, tal cual (unidos dan las instrucciones completas). */
  texto: string;
  origen: OrigenCrm;
}

/**
 * Parte las instrucciones que arma el agente por sus títulos («# Identidad y
 * tono», «# Datos para agendar»…), sin quitar ni cambiar ninguna línea.
 */
export function partirInstrucciones(texto: string): BloqueInstrucciones[] {
  const bloques: { titulo: string | null; lineas: string[] }[] = [];
  for (const linea of texto.split('\n')) {
    const titulo = /^#{1,3}\s+(.+?)\s*$/.exec(linea);
    if (titulo || bloques.length === 0) bloques.push({ titulo: titulo ? titulo[1] : null, lineas: [linea] });
    else bloques[bloques.length - 1].lineas.push(linea);
  }
  return bloques
    .map((b, i) => ({
      titulo: b.titulo,
      // Cada bloque termina en salto de línea salvo el último: así, juntos, son el texto original.
      texto: b.lineas.join('\n') + (i < bloques.length - 1 ? '\n' : ''),
      origen: origenDeTitulo(b.titulo),
    }))
    .filter(b => b.texto.trim() !== '' || b.titulo !== null);
}
