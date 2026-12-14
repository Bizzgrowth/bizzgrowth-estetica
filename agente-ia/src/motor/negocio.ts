/**
 * Datos públicos del negocio que el agente puede decir (nombre, dirección, horario, web y el aviso de datos). No son
 * de aquí: se leen de lo PUBLICADO en el CRM (`operacionNegocio()`): «Datos del negocio», «Datos personales», «Comportamiento» (cuándo responde y el seguimiento)
 * y el horario laboral de «Agenda de la IA». Lo que queda en el código es solo el respaldo, el por defecto del contrato
 * (`IA_POR_DEFECTO`), para cuando el agente nunca pudo leer el CRM.: el horario también en el camino de
 * reglas, la voz y las fechas.
 */
import { IA_POR_DEFECTO, textoAvisoDatosIa } from '../comun/contratos';
import { FESTIVOS_NACIONALES } from '../../../backend/src/modulos/protocolos/motor-protocolos';
import { operacionNegocio, ventanasDeDias, type VentanasPorDia } from '../nucleo/operacion-negocio';

/*
 * («repites hasta el horario»): el horario del negocio ya no está escrito aquí. Tiene un dueño, el
 * horario laboral de «Agenda de la IA» en el CRM, que llega publicado (`configuracionIa.horarioLaboral`) y queda en
 * `operacionNegocio()`. Todos los caminos (el modelo, las reglas, la voz, la agenda y las fechas) lo leen con
 * `horarioAtencion()` y `DATOS_NEGOCIO.horario`. Si el agente nunca pudo leer el CRM, el respaldo es el valor por defecto
 * del contrato (`IA_POR_DEFECTO.horarioLaboral`), el mismo que siembra el CRM: no hay otro horario en el código.
 */

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;
type DiaLaboral = { dia: number; activo: boolean; desde: string; hasta: string };

/** «08:00» → «8:00 a. m.». Pura. */
export function horaEnPalabras(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/** «los sábados», «los lunes». */
const plural = (d: number) => `los ${DIAS[d]}${DIAS[d]!.endsWith('s') ? '' : 's'}`;

/**
 * El horario en palabras, como lo dice la asistente: «de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de
 * 8:00 a. m. a 2:00 p. m.». Días seguidos con las mismas horas van juntos. `null` sin ningún día válido. Pura.
 */
export function horarioEnPalabras(laboral: readonly DiaLaboral[]): string | null {
  const activos = laboral.filter((f) => f.activo && f.desde < f.hasta).sort((a, b) => ((a.dia + 6) % 7) - ((b.dia + 6) % 7));
  if (!activos.length) return null;
  const grupos: { dias: number[]; desde: string; hasta: string }[] = [];
  for (const f of activos) {
    const g = grupos.at(-1);
    if (g && g.desde === f.desde && g.hasta === f.hasta && (g.dias.at(-1)! + 1) % 7 === f.dia) g.dias.push(f.dia);
    else grupos.push({ dias: [f.dia], desde: f.desde, hasta: f.hasta });
  }
  const partes = grupos.map((g) => {
    const dias = g.dias.length > 2 ? `de ${DIAS[g.dias[0]!]} a ${DIAS[g.dias.at(-1)!]}` : g.dias.map(plural).join(' y ');
    return `${dias} de ${horaEnPalabras(g.desde)} a ${horaEnPalabras(g.hasta)}`;
  });
  return partes.length > 1 ? `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)}` : partes[0]!;
}

/** El horario laboral vigente: el publicado en el CRM o, sin leerlo nunca, el por defecto del contrato. */
function laboralVigente(): readonly DiaLaboral[] {
  const publicado = operacionNegocio().laboralPublicado;
  return publicado.some((f) => f.activo && f.desde < f.hasta) ? publicado : IA_POR_DEFECTO.horarioLaboral;
}

/** Termina en «p. m.» o «a. m.»: ya lleva su punto. */
function diasVigentes(): string {
  return horarioEnPalabras(laboralVigente()) ?? horarioEnPalabras(IA_POR_DEFECTO.horarioLaboral)!;
}

export const DATOS_NEGOCIO = {
  // el nombre y la dirección son los de por defecto de «Datos del negocio» del módulo IA del CRM
  // (`IA_POR_DEFECTO.negocio`, un solo lugar en el código). AUD-IA: la dirección con el barrio.
  // se leen en caliente de lo PUBLICADO en «Datos del negocio» (`operacionNegocio`), también en el
  // camino de reglas, la voz y la seudonimización; sin publicar, los de siempre.
  get nombre(): string {
    return operacionNegocio().nombre;
  },
  get direccion(): string {
    return operacionNegocio().direccion;
  },
  /** el horario publicado en el CRM (o el por defecto del contrato), con la frase de domingos y festivos. */
  get horario(): string {
    const domingo = laboralVigente().some((f) => f.dia === 0 && f.activo && f.desde < f.hasta);
    return `${diasVigentes()} ${domingo ? 'Festivos' : 'Domingos y festivos'} no atendemos.`;
  },
  /** (C-10): el mismo horario sin la frase de domingos y festivos (para «Atendemos …» tras explicar el cierre). */
  get horarioDias(): string {
    return diasVigentes();
  },
  web: 'https://www.negocioejemplo.com',
  /** el enlace publicado en «Datos personales» (sin publicar, el de siempre, `IA_POR_DEFECTO.datosPersonales`). */
  get politicaDatos(): string {
    return operacionNegocio().enlacePolitica;
  },
};

/**
 * El respaldo del horario en minutos del negocio por día (0 domingo … 6 sábado; sin entrada: cerrado): el por defecto del
 * contrato, solo si el agente nunca pudo leer el CRM.: ya no se escribe a mano aquí.
 */
export const HORARIO_ATENCION: VentanasPorDia = ventanasDeDias(IA_POR_DEFECTO.horarioLaboral)!;

/** el horario del negocio VIGENTE en ventanas: el publicado en el CRM o, sin leerlo nunca, `HORARIO_ATENCION`. */
export function horarioAtencion(): VentanasPorDia {
  return operacionNegocio().horarioLaboral ?? HORARIO_ATENCION;
}

/**
 * cuándo recibe una persona del equipo casos nuevos por el chat. Desde es el horario
 * del negocio («Agenda › Lo que agenda la IA»); esto es solo el respaldo, el por defecto del contrato
 * (`IA_POR_DEFECTO.horarios.atencionPersonas`: el sábado acaba a la 1:00 p. m.).
 */
export const HORARIO_CHAT_PERSONAS: VentanasPorDia = ventanasDeDias(IA_POR_DEFECTO.horarios.atencionPersonas.dias)!;

/**
 * el horario de las personas del equipo VIGENTE: el horario del negocio publicado («Agenda › Lo que agenda la IA») o,
 * sin cargar, el de siempre (`HORARIO_CHAT_PERSONAS`, igual a `IA_POR_DEFECTO.horarios.atencionPersonas`).
 */
export function horarioChatPersonas(): typeof HORARIO_ATENCION {
  return operacionNegocio().horarioPersonas;
}

/**
 * los festivos en que no atienden las personas: los nacionales (`FESTIVOS_NACIONALES`, hasta 2100) y los del negocio
 * que publica el CRM, (los del horario del negocio).
 */
export function festivosDePersonas(): ReadonlySet<string> {
  const o = operacionNegocio();
  if (o.personasAtiendenFestivos) return new Set<string>();
  return o.festivosNegocio.size ? new Set([...FESTIVOS_NACIONALES, ...o.festivosNegocio]) : FESTIVOS_NACIONALES;
}

/**
 * Aviso de tratamiento de datos: una sola línea en el primer
 * mensaje del hilo. No bloquea la conversación ni pide «ACEPTO».
 * Sandbox: redactado neutro (sin tú ni usted), para que sirva con cualquier tono. El módulo IA
 * (`datosPersonales`) aún no tiene un campo para este texto: vive aquí hasta que el CRM lo publique.
 */
export const AVISO_DATOS = textoAvisoDatosIa(null);

/**
 * el aviso VIGENTE: las palabras y el enlace publicados en «Inteligencia artificial › Datos personales» o, sin
 * publicar, los de siempre (`AVISO_DATOS`). Que vaya en el primer mensaje del hilo lo decide el código (protección de datos).
 */
export function avisoDatos(): string {
  return operacionNegocio().avisoDatos;
}

/** Lo que responde el motor cuando preguntan el horario o dónde queda el negocio (con la dirección de siempre). */
export const TEXTO_INFORMACION_NEGOCIO =
  `Estamos en la ${IA_POR_DEFECTO.negocio.direccion}. Atendemos ${DATOS_NEGOCIO.horario} ¿Te ayudo a agendar tu asesoría?`;

/** lo mismo con la dirección VIGENTE (la publicada en «Datos del negocio»). */
export function textoInformacionNegocio(): string {
  return `Estamos en la ${DATOS_NEGOCIO.direccion}. Atendemos ${DATOS_NEGOCIO.horario} ¿Te ayudo a agendar tu asesoría?`;
}

/** Un valor en pesos como lo lee un cliente: «$150.000». */
export function pesos(valor: number): string {
  return `$${Math.round(valor).toLocaleString('es-CO').replace(/,/g, '.')}`;
}
