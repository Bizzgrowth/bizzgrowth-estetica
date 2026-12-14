import type { MaterialRevisor, PuertoRevisor } from '../cerebro/cerebro';
import type { PuertoModelo } from '../llm/cliente';
import { aMarcadoresGenericos } from './marcadores';
import { PLAZO_REVISOR_MS, revisarAntesDeEnviar, revisionSencilla } from './revisor';
import { CODIGOS_QUE_RECHAZAN, type DatosCita, type EntradaRevisor, type EstadoRevisor, type MensajeConversacion, type RequisitoConfirmar, type VeredictoRevisor } from './tipos';

/*
 * S2b · El revisor para el CEREBRO con herramientas (`src/cerebro/cerebro.ts`, S2). El cerebro ya trae su propio bucle
 * (una reescritura; si vuelve a rechazar, un mensaje seguro y una persona con nota) y un puerto `PuertoRevisor` con
 * `MaterialRevisor` YA TAPADO (sus datos registrados como [NOMBRE_1], [APELLIDO_1], [DOC_1], [EDAD_1]; lo demás con la
 * seudonimización de siempre). Este adaptador lo traduce a la entrada del revisor y devuelve su veredicto en el formato
 * del cerebro. Sin veredicto (plazo, error, basura) LANZA: el cerebro lo trata como `revisor:sin_respuesta` (sigue con
 * la candidata, como hoy con el validador apagado).
 *
 * Enganche (en `src/cerebro/enganche.ts`, de su dueño): `revisor: revisorParaElCerebro(modelo)` en las dependencias.
 */

/** «horario apartado: el jueves…» → el valor, o `null` si dice «ninguno». */
function linea(estado: string, etiqueta: string): string | null {
  const m = new RegExp(`^${etiqueta}:\\s*(.+)$`, 'm').exec(estado);
  const v = m?.[1]?.trim() ?? '';
  return !v || /^ningun[oa]/i.test(v) ? null : v;
}

/** El estado del revisor desde el bloque ESTADO del cerebro (texto). Pura. */
export function estadoDesdeBloqueDelCerebro(estado: string): EstadoRevisor {
  const ofrecidos = linea(estado, 'horarios ofrecidos');
  const apartado = linea(estado, 'horario apartado');
  const cita: EstadoRevisor['cita'] = /^cita: confirmada$/m.test(estado)
    ? 'confirmada'
    : /^resumen: mostrado, esperando su «sí»/m.test(estado)
      ? 'esperando_confirmacion'
      : apartado
        ? 'apartada'
        : ofrecidos
          ? 'ofreciendo'
          : 'nada';
  // R9 (H-R9-B1): lo que el sistema ya tiene y lo que falta, de la línea «datos:» del bloque (antes iba vacío y el revisor
  // leía «el estado dice que faltan []» frente a lo comprobado contra el texto: rechazos «pide_lo_dado» sin base).
  const datos = Object.fromEntries((linea(estado, 'datos') ?? '').split(' · ').map((x) => x.split('=') as [string, string]).filter(([k, v]) => k && v));
  const tiene = (k: string) => datos[k] === 'tiene';
  const requisitos: [RequisitoConfirmar, boolean][] = [
    ['nombre', tiene('nombres')],
    ['apellido', tiene('apellidos')],
    ['documento', tiene('tipoDocumento') && tiene('numeroDocumento')],
    ['edad', tiene('edad')],
  ];
  return {
    cita,
    ...(Object.keys(datos).length ? { tiene: requisitos.filter(([, si]) => si).map(([r]) => r), faltan: requisitos.filter(([, si]) => !si).map(([r]) => r) } : {}),
    horariosOfrecidos: ofrecidos ? ofrecidos.split(' · ').map((o) => o.replace(/^\d+\)\s*/, '').trim()) : [],
    // S3b: el código pasa ya a una persona sin esperar los datos con riesgo vital, salud o una persona pedida (con los datos
    // ya pedidos una vez): el bloque ESTADO lo dice con «pasa ya a una persona del equipo».
    pasaAPersona: /^señales del sistema:.*riesgo vital/m.test(estado) || /^pasa ya a una persona del equipo/m.test(estado),
    // Sandbox (caso 3): también la cita para el beneficiario («la cita es para su mamá (el beneficiario…»).
    paraQuien: /la cita es para otra persona|^la cita es para su .+ \(el beneficiario/m.test(estado) ? 'otra_persona' : 'no_se_sabe',
    // (Datos para agendar): el servicio sí es requisito (apartar y pasar a una persona lo exigen); el horario no
    // es un dato que se pida: es el cupo que se aparta.
    servicioRequerido: true,
    horarioRequerido: false,
    // la queja que marcó el código («señales del sistema: … queja …»).
    ...(/^señales del sistema:.*\bqueja\b/m.test(estado) ? { queja: true } : {}),
  };
}

/**
 * R9 (coste): las líneas del bloque ESTADO que el revisor necesita y no tiene ya estructuradas (los datos, el horario apartado, las
 * señales del sistema, para quién es la cita, el resumen, la cita confirmada, lo registrado por el sistema). Sin «hoy», los
 * datos, los horarios ofrecidos ni las indicaciones para el agente: van en `estado` o no le sirven para juzgar. Pura.
 */
export function estadoCompacto(bloque: string): string {
  return bloque
    .split('\n')
    .filter((l) => /^(?:datos|horario apartado|servicio|señales del sistema|la cita es para|pasa ya|para pasar a una asesora|resumen|cita|traspaso|crisis|urgencia en curso|síntoma en curso|registrado por el sistema|posible menor: sí|menor de edad \(por la edad que se registró\): sí)/.test(l))
    .join('\n');
}

const CAMPO_DEL_CEREBRO: Readonly<Record<string, keyof DatosCita>> = {
  nombres: 'nombre',
  apellidos: 'apellido',
  tipoDocumento: 'tipoDocumento',
  numeroDocumento: 'numeroDocumento',
  edad: 'edad',
};

/** La entrada del revisor desde el material del cerebro (ya tapado). Pura. */
export function entradaDesdeMaterialDelCerebro(material: MaterialRevisor): EntradaRevisor {
  const conversacion: MensajeConversacion[] = [];
  for (const t of material.tramos) {
    for (const p of t.persona) conversacion.push({ rol: 'persona', texto: p });
    if (t.agente !== null) conversacion.push({ rol: 'agente', texto: t.agente });
  }
  for (const p of material.tramoActual) conversacion.push({ rol: 'persona', texto: p });
  const estado = estadoDesdeBloqueDelCerebro(material.estado);
  const v = material.valores;
  const todos: DatosCita = {
    nombre: v.nombres,
    apellido: v.apellidos,
    tipoDocumento: v.tipoDocumento,
    numeroDocumento: v.numeroDocumento,
    edad: v.edad,
    horario: linea(material.estado, 'horario apartado'),
    // Regla: un servicio que no está verificado contra el catálogo todavía falta (preguntarlo no es
    // pedir lo dado); el verificado va sin la marca «(del catálogo)».
    servicio: /\(NO verificado/.test(linea(material.estado, 'servicio') ?? '') ? null : linea(material.estado, 'servicio')?.replace(/^ninguno aún$/i, '').replace(/ \(del catálogo\)$/, '') || null,
  };
  // Lo que registrar_datos aceptó EN ESTE TURNO se compara contra el tramo actual; lo de antes, solo si falta.
  // Los del beneficiario llegan como «beneficiario.nombres» (son los valores de `material.valores` en ese caso).
  const deEsteTurno = new Set(material.datosRegistrados.flatMap((r) => r.aceptados.map((a) => CAMPO_DEL_CEREBRO[a.replace(/^beneficiario\./, '')]).filter(Boolean)));
  const datosDelTurno: DatosCita = {};
  const datosAntes: DatosCita = {};
  for (const [campo, valor] of Object.entries(todos) as [keyof DatosCita, DatosCita[keyof DatosCita]][]) {
    if (valor === null || valor === undefined) continue;
    (deEsteTurno.has(campo) ? datosDelTurno : datosAntes)[campo] = valor as never;
  }
  const pasar = material.herramientas.some((h) => h.nombre === 'pasar_a_asesora');
  // R7 (H-R7-4, conversaciones C10 y C30: seis rechazos «traspaso_indebido/codigo» a un traspaso pedido por ella): si el
  // CÓDIGO ya aceptó el traspaso (pasar_a_asesora con la regla de traspaso cumplida, o la regla del código), el revisor no
  // lo juzga otra vez: el traspaso ya está decidido y validado.
  if (material.traspasoAceptado) estado.pasaAPersona = true;
  return {
    conversacion,
    candidata: material.candidata,
    candidataPasaAPersona: pasar,
    datosDelTurno,
    datosAntes,
    estado,
    // R9 (coste: el revisor era ≈ 55 % de los tokens): del bloque ESTADO solo lo que el revisor no tiene ya en `estado`.
    estadoTexto: estadoCompacto(material.estado),
    herramientas: material.herramientas.map((h) => ({ nombre: h.nombre, resultado: h.resultado })),
    // R7 (H-R7-3, 104 rechazos «sin_fuente»): lo que el agente dice sin herramienta (el valor de la asesoría, la dirección,
    // el horario) es fuente válida; antes no le llegaba al revisor y lo daba por inventado.
    ...(material.informacionNegocio?.length ? { informacionNegocio: material.informacionNegocio } : {}),
    textoConDatos: true,
    // el cerebro conversa libremente: varias preguntas, fuera de tema, sin forzar la agenda, quejas.
    conversacionLibre: true,
    // R10: el esquema único de marcadores (edad en claro; el nombre, [NOMBRE_n] con la seudonimización).
    ...(material.identificadores === 'cerebro' ? { datosEnClaro: true } : {}),
    // los mismos hechos que tiene el agente (fecha, calendario, horarios verificados, política de datos).
    ...(material.hechosDelSistema ? { hechosDelSistema: material.hechosDelSistema } : {}),
    // R16 (caso fijo 7): lo que vino de su ficha del CRM cuenta como dado (no se le vuelve a pedir en otra conversación).
    ...(material.deLaFicha?.length ? { deLaFicha: material.deLaFicha.filter((c) => datosAntes[c] !== undefined) } : {}),
  };
}

/**
 * separa lo que rechaza (evidencia de un hecho falso o de un riesgo, `CODIGOS_QUE_RECHAZAN`) de lo que es solo una
 * observación. Si no queda nada que rechace, la candidata sale y las observaciones quedan en las marcas. Pura.
 */
export function separarObservaciones(problemas: readonly { codigo: string }[]): { rechazan: string[]; observaciones: string[] } {
  const rechazan = [...new Set(problemas.filter((p) => CODIGOS_QUE_RECHAZAN.has(p.codigo)).map((p) => p.codigo))];
  const observaciones = [...new Set(problemas.filter((p) => !CODIGOS_QUE_RECHAZAN.has(p.codigo)).map((p) => p.codigo))];
  return { rechazan, observaciones };
}

/**
 * El `PuertoRevisor` del cerebro sobre `revisarAntesDeEnviar`. Las correcciones van con los marcadores genéricos que
 * conoce el modelo que conversa ([DOCUMENTO], [NOMBRE]); nunca un valor en claro (el revisor no los vio).
 */
export function revisorParaElCerebro(modelo: PuertoModelo, opciones: { plazoMs?: number; alVeredicto?: (v: VeredictoRevisor | null) => void; ligero?: boolean } = {}): PuertoRevisor {
  // (gasto): con `ligero` (AGENTE_REVISOR_LIGERO=encendido), un turno sencillo que las comprobaciones de código
  // aprueban no llama al modelo revisor (`revisionSencilla`). Por defecto, apagado: todo lo revisa el modelo, como antes.
  const ligero = opciones.ligero === true;
  return {
    async revisar(material) {
      // R6 (H14): lo que gastó el revisor (sus llamadas y tokens) vuelve al cerebro, que lo suma al turno.
      const uso = { llamadas: 0, tokensEntrada: 0, tokensSalida: 0 };
      const contado: PuertoModelo = {
        async completar(mensajes, herramientas, plazo, opcionesModelo) {
          uso.llamadas += 1;
          const r = await modelo.completar(mensajes, herramientas, plazo, opcionesModelo);
          uso.tokensEntrada += r.tokensEntrada;
          uso.tokensSalida += r.tokensSalida;
          return r;
        },
      };
      // (agente con IA; filas 84 y 91 de la auditoría): sin las comprobaciones de código (`comprobaciones.ts`:
      // vetos «repite», «pide_lo_dado», «confirma_incompleta», «traspaso_indebido»… decididos con regex sobre el texto): el
      // juicio es del modelo revisor. El cerebro ya decide por hechos qué turnos tienen riesgo y van al revisor.
      const v = await revisarAntesDeEnviar(entradaDesdeMaterialDelCerebro(material), contado, AbortSignal.timeout(opciones.plazoMs ?? PLAZO_REVISOR_MS), { sinComprobaciones: true, ...(ligero ? { soloCodigoSi: revisionSencilla } : {}) });
      opciones.alVeredicto?.(v);
      if (v === null) throw new RevisorSinVeredicto(uso);
      if (v.ok) return { ok: true, uso, ...(v.origen === 'codigo' ? { origen: 'codigo' as const } : {}) };
      // solo observaciones (estilo, orden, no respondió todo…): la candidata sale, las observaciones quedan anotadas.
      // (batería sobre f58a7706: 5 de los 6 turnos con «revisor_no_paso» tenían «traspaso_indebido» con el traspaso ya
      // hecho por pasar_a_asesora o por una red del código): con el traspaso hecho y validado (un hecho del turno), ese código
      // no rechaza; queda como observación. Las instrucciones ya lo decían y el modelo revisor lo marcaba igual.
      const problemas = material.traspasoAceptado ? v.problemas.map((p) => (p.codigo === 'traspaso_indebido' ? { ...p, codigo: 'traspaso_hecho' } : p)) : v.problemas;
      const { rechazan, observaciones } = separarObservaciones(problemas);
      // (simulador: «es correcto, no hay problema» y aun así rechazaba): sin un problema de los que rechazan, sale.
      if (!rechazan.length) return { ok: true, uso, observaciones };
      // R6 (H14): por qué rechazó (los códigos, con el mensaje del tramo si lo dijo y si lo vio el código o el modelo), para
      // las marcas del turno. Sin el detalle: solo códigos, nunca un texto de ella.
      const motivos = [...new Set(problemas.map((p) => `${p.codigo}${p.mensaje ? `@${p.mensaje}` : ''}${v.origen === 'codigo' ? '/codigo' : ''}`))];
      // R10: con el esquema único, las correcciones van con los mismos marcadores que ve el agente ([DOC_1]); antes
      // se pasaban a [DOCUMENTO], que el agente no veía en ningún otro sitio.
      const correcciones = material.identificadores === 'cerebro' ? v.correcciones : v.correcciones.map(aMarcadoresGenericos);
      return { ok: false, correcciones, motivos: motivos.length ? motivos : [`sin_codigo${v.origen === 'codigo' ? '/codigo' : ''}`], uso, ...(observaciones.length ? { observaciones } : {}) };
    },
  };
}

/** El revisor no dio veredicto (plazo, error, basura): lo que gastó viaja con el error. */
export class RevisorSinVeredicto extends Error {
  constructor(readonly uso: { llamadas: number; tokensEntrada: number; tokensSalida: number }) {
    super('el revisor no dio veredicto');
  }
}
