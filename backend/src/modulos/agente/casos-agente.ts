import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { GUARDAS_DEL_SISTEMA } from '../../chatbot/guardas';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { proveedoresPermitidos, textoProveedorNoAutorizado } from '../claves-api/claves-api';
import { exigirCuenta } from '../exigir';
import { CATALOGO_MODELOS, modelosOfrecidos, proveedorConHerramientas } from './catalogo-modelos';

export interface ConfiguracionAgente {
  nombreAgente: string;
  textoIdentificacion: string;
  tono: 'formal' | 'calido' | 'cercano';
  instruccionesPropias: string;
  frasesPreferidas: string;
  frasesProhibidas: string;
  respuestaNoSe: string;
  insistenciasAntesDeEscalar: number;
  respondeFueraDeHorario: boolean;
  textoFueraDeHorario: string;
  actualizadoEn: string | null;
  actualizadoPor: string | null;
}

/**
 * Proveedores del modelo que el agente sabe usar (fase T3 de
 *). Mismo orden y mismos valores que el CHECK de
 * la 065: si divergen, la base rechaza lo que la API deja pasar.
 */
export const PROVEEDORES_LLM = ['deepseek', 'anthropic', 'openai', 'gemini'] as const;
export type ProveedorLlm = (typeof PROVEEDORES_LLM)[number];

/**
 * El principal de hoy («por ahora
 * principal deepseek»). Su clave existe desde antes de que el CRM pudiera
 * cambiarla, así que cuenta siempre como disponible aunque el aplicador de
 * claves no haya corrido nunca: si no, nadie podría volver a él desde el panel.
 */
const PROVEEDOR_SIEMPRE_DISPONIBLE: ProveedorLlm = 'deepseek';

export const CEREBROS_AGENTE = ['apagado', 'herramientas'] as const;
/** Señales de que una asesora tomó el control tras el traspaso. */
export const SENALES_TOMA_CONTROL = ['escribe', 'asigna', 'nota'] as const;
export type SenalTomaControl = (typeof SENALES_TOMA_CONTROL)[number];
export const REVISORES_AGENTE = ['apagado', 'encendido'] as const;

/**
 * Límites de la protección contra abuso y sus rangos (los mismos del CHECK
 * `configuracion_agente_abuso_rangos` de la 065).
 */
export const RANGOS_ABUSO = {
  mensajesConversacion: { min: 1, max: 500 },
  mensajesContacto: { min: 1, max: 500 },
  llamadasConversacionDia: { min: 1, max: 2000 },
  llamadasContactoDia: { min: 1, max: 2000 },
  intentos: { min: 1, max: 20 },
  pausaMin: { min: 1, max: 1440 },
} as const;
type LimiteAbuso = keyof typeof RANGOS_ABUSO;
const LIMITES_ABUSO = Object.keys(RANGOS_ABUSO) as LimiteAbuso[];

export interface AbusoAgente {
  proteccion: boolean | null;
  mensajesConversacion: number | null;
  mensajesContacto: number | null;
  llamadasConversacionDia: number | null;
  llamadasContactoDia: number | null;
  intentos: number | null;
  pausaMin: number | null;
}

/**
 * Cómo opera el agente: modelo, respaldo, protección contra abuso y los dos
 * interruptores. `null` en cualquier campo = «usar el valor del servidor»: así
 * nada cambia hasta que alguien lo configure desde el panel.
 */
export interface OperacionAgente {
  llmProveedor: ProveedorLlm | null;
  llmRespaldo: ProveedorLlm[] | null;
  abuso: AbusoAgente;
  cerebro: (typeof CEREBROS_AGENTE)[number] | null;
  revisor: (typeof REVISORES_AGENTE)[number] | null;
  /**
   * Continuidad tras el traspaso. Siempre es un objeto; cada campo `null` =
   * «lo del servidor» (`AGENTE_INFO_TRAS_TRASPASO` y `AGENTE_INFO_TRAS_TRASPASO_SENALES`). `senales` vacío va como null.
   */
  trasTraspaso: { responde: boolean | null; senales: SenalTomaControl[] | null };
  /**
   * (migración 115): cómo se usa la lista (`orden`: el principal y los demás solo si falla; `rotar`: se
   * turnan las conversaciones), los minutos de pausa del proveedor que falla, el modelo elegido de cada proveedor (sin él,
   * el de la pasarela) y los proveedores «Autorizado por la institución». `llmAutorizados` nunca es null.
   */
  llmModo: ModoLlm | null;
  llmPausaMin: number | null;
  llmModelos: Partial<Record<ProveedorLlm, string>> | null;
  llmAutorizados: ProveedorLlm[];
  /**
   * Migración 181: el porcentaje de conversaciones de cada proveedor en el modo `porcentaje` (null = partes iguales) y
   * los segundos que se espera a un proveedor antes de pasar al siguiente (null = el del agente).
   */
  llmPesos: Partial<Record<ProveedorLlm, number>> | null;
  llmEsperaSeg: number | null;
}

export const MODOS_LLM = ['orden', 'rotar', 'porcentaje'] as const;
export type ModoLlm = (typeof MODOS_LLM)[number];
/** Rango de la pausa del circuito, en minutos (CHECK `configuracion_agente_llm_pausa_valida` de la 115). */
export const RANGO_PAUSA_LLM = { min: 1, max: 120 } as const;
/** Segundos de espera a un proveedor antes de pasar al siguiente (CHECK `configuracion_agente_llm_espera_valida`, 181). */
export const RANGO_ESPERA_LLM = { min: 5, max: 18 } as const;

/** Lo que el panel necesita saber de cada proveedor del modelo para ofrecerlo (sin claves). */
export interface ProveedorModeloVista {
  id: ProveedorLlm;
  /** Según la última corrida del aplicador de claves (DeepSeek, siempre). */
  conClave: boolean;
  /** Marcado «Autorizado por la institución». */
  autorizado: boolean;
  /**
   * 2.15 /: está en la lista de la configuración del CRM (`CRM_PROVEEDORES_PERMITIDOS`). Si no, la casilla
   * no se puede marcar y `avisoListaPermitida` dice por qué, en palabras del negocio.
   */
  listaPermitida: boolean;
  avisoListaPermitida: string | null;
  /** Tiene algún modelo que llama herramientas: sin eso no se ofrece. */
  herramientas: boolean;
  /** Con clave, autorizado y con herramientas: se puede elegir. */
  disponible: boolean;
  /** Los modelos que se ofrecen (solo los que llaman herramientas). */
  modelos: { id: string; nombre: string }[];
}

/** Un campo que cambió en un `PATCH`: va a la auditoría y al historial. */
export interface CambioAgente {
  campo: string;
  antes: unknown;
  despues: unknown;
}

export interface VistaAgente {
  configuracion: ConfiguracionAgente;
  /**
   * Las reglas que el negocio **no** puede cambiar. Se envían para mostrarlas
   * en el panel: quien configura tiene que saber qué límites no va a poder
   * mover, o pasará la tarde intentándolo.
   */
  guardasFijas: string;
  operacion: OperacionAgente;
  /**
   * Proveedores que se pueden elegir como principal o respaldo: los que tienen
   * clave en el servidor según la última corrida del aplicador
   * (`claves_api_proveedores.clave_presente`), más DeepSeek siempre.
   */
  proveedoresConClave: ProveedorLlm[];
  /** cada proveedor del modelo con su clave, su autorización, sus herramientas y sus modelos. */
  proveedoresModelo: ProveedorModeloVista[];
}

/** Los campos de la configuración de siempre (sin los de solo lectura). */
const CAMPOS_CONFIGURACION = [
  'nombreAgente',
  'textoIdentificacion',
  'tono',
  'instruccionesPropias',
  'frasesPreferidas',
  'frasesProhibidas',
  'respuestaNoSe',
  'insistenciasAntesDeEscalar',
  'respondeFueraDeHorario',
  'textoFueraDeHorario',
] as const;

/**
 * Lo que solo cambia el perfil de plataforma (owner o admin), no un rol de
 * negocio: cómo redacta el agente y qué hace tras el traspaso cambian lo que se
 * dice a cada cliente. Los proveedores del modelo (cuál responde, el respaldo,
 * el reparto, la espera, el modelo, el aviso de saldo y los autorizados dentro
 * del techo de la configuración) y los límites de abuso son del negocio: con el
 * permiso del módulo (`ia:gestionar`, migración 074).
 *
 * Se mira si la clave VIENE en `operacion` (aunque sea `null`), no si cambia el
 * valor: un rol de negocio no manda estas claves, y si las manda es un 403 claro
 * en vez de un guardado que depende de lo que haya en la base en ese momento.
 */
const CLAVES_DE_PLATAFORMA = ['cerebro', 'revisor', 'trasTraspaso'] as const;

/** El mismo criterio de perfil de plataforma que `categoriasVisibles` y `rolPlataformaExigeMfa`. */
function esPerfilPlataforma(contexto: Contexto): boolean {
  return contexto.actor.rol === 'owner' || contexto.actor.rol === 'admin';
}

type Consultable = Pick<BaseDatos, 'query'>;

interface FilaOperacion {
  llm_proveedor: string | null;
  llm_respaldo: string[] | null;
  abuso_proteccion: boolean | null;
  abuso_mensajes_conversacion: number | null;
  abuso_mensajes_contacto: number | null;
  abuso_llamadas_conversacion_dia: number | null;
  abuso_llamadas_contacto_dia: number | null;
  abuso_intentos: number | null;
  abuso_pausa_min: number | null;
  agente_cerebro: string | null;
  agente_revisor: string | null;
  agente_tras_traspaso_responde: boolean | null;
  agente_tras_traspaso_senales: string[] | null;
  llm_autorizados: string[] | null;
  llm_modo: string | null;
  llm_pausa_min: number | null;
  llm_modelos: Record<string, unknown> | null;
  llm_pesos: Record<string, unknown> | null;
  llm_espera_seg: number | null;
  actualizado_en: Date | null;
}

function operacionVacia(): OperacionAgente {
  return {
    llmProveedor: null,
    llmRespaldo: null,
    abuso: {
      proteccion: null,
      mensajesConversacion: null,
      mensajesContacto: null,
      llamadasConversacionDia: null,
      llamadasContactoDia: null,
      intentos: null,
      pausaMin: null,
    },
    cerebro: null,
    revisor: null,
    trasTraspaso: { responde: null, senales: null },
    llmModo: null,
    llmPausaMin: null,
    llmModelos: null,
    // Sin fila, lo de la 115 (DEFAULT): DeepSeek.
    llmAutorizados: ['deepseek'],
    llmPesos: null,
    llmEsperaSeg: null,
  };
}

/**
 * El bloque `operacion` de una cuenta, tal como está en la base, y cuándo se
 * tocó la configuración por última vez. Lo usan el panel (`CasosAgente`) y el
 * agente en cada turno (`CasosAgenteInterno.contexto`): una sola lectura para
 * que los dos vean lo mismo. Sin fila, todo `null` («lo del servidor»).
 */
export async function leerOperacionAgente(
  db: Consultable,
  cuentaId: string,
): Promise<{ operacion: OperacionAgente; actualizadoEn: string | null }> {
  const consulta = await db.query<FilaOperacion>(
    `SELECT llm_proveedor, llm_respaldo, abuso_proteccion, abuso_mensajes_conversacion, abuso_mensajes_contacto,
            abuso_llamadas_conversacion_dia, abuso_llamadas_contacto_dia, abuso_intentos, abuso_pausa_min,
            agente_cerebro, agente_revisor, agente_tras_traspaso_responde, agente_tras_traspaso_senales,
            llm_autorizados, llm_modo, llm_pausa_min, llm_modelos, llm_pesos, llm_espera_seg, actualizado_en
       FROM configuracion_agente WHERE cuenta_id = $1`,
    [cuentaId],
  );
  const fila = consulta.rows[0];
  const listaPermitida = proveedoresPermitidos(process.env);
  if (!fila) {
    const vacia = operacionVacia();
    return { operacion: { ...vacia, llmAutorizados: vacia.llmAutorizados.filter(p => listaPermitida.has(p)) }, actualizadoEn: null };
  }
  const respaldo = (fila.llm_respaldo ?? []).filter(esProveedorLlm);
  return {
    operacion: {
      llmProveedor: esProveedorLlm(fila.llm_proveedor) ? fila.llm_proveedor : null,
      // Vacío viaja como null, nunca como [] (contrato con el agente).
      llmRespaldo: respaldo.length > 0 ? respaldo : null,
      abuso: {
        proteccion: fila.abuso_proteccion ?? null,
        mensajesConversacion: fila.abuso_mensajes_conversacion ?? null,
        mensajesContacto: fila.abuso_mensajes_contacto ?? null,
        llamadasConversacionDia: fila.abuso_llamadas_conversacion_dia ?? null,
        llamadasContactoDia: fila.abuso_llamadas_contacto_dia ?? null,
        intentos: fila.abuso_intentos ?? null,
        pausaMin: fila.abuso_pausa_min ?? null,
      },
      cerebro: fila.agente_cerebro === 'apagado' || fila.agente_cerebro === 'herramientas' ? fila.agente_cerebro : null,
      revisor: fila.agente_revisor === 'apagado' || fila.agente_revisor === 'encendido' ? fila.agente_revisor : null,
      trasTraspaso: {
        responde: fila.agente_tras_traspaso_responde ?? null,
        senales: senalesONulo(fila.agente_tras_traspaso_senales),
      },
      llmModo: (MODOS_LLM as readonly unknown[]).includes(fila.llm_modo) ? (fila.llm_modo as ModoLlm) : null,
      llmPausaMin: fila.llm_pausa_min ?? null,
      llmModelos: modelosONulo(fila.llm_modelos),
      // 2.15 /: la lista de la configuración es el techo, para el panel y para el agente en cada turno.
      llmAutorizados: PROVEEDORES_LLM.filter(p => (fila.llm_autorizados ?? ['deepseek']).includes(p) && listaPermitida.has(p)),
      llmPesos: numerosPorProveedor(fila.llm_pesos, 0, 100, true),
      llmEsperaSeg: fila.llm_espera_seg ?? null,
    },
    actualizadoEn: fila.actualizado_en ? new Date(fila.actualizado_en).toISOString() : null,
  };
}

/** Las señales conocidas, sin repetidos; vacío = null. */
function senalesONulo(lista: string[] | null | undefined): SenalTomaControl[] | null {
  const conocidas = (lista ?? []).filter((s): s is SenalTomaControl => (SENALES_TOMA_CONTROL as readonly string[]).includes(s));
  const unicas = [...new Set(conocidas)];
  return unicas.length > 0 ? unicas : null;
}

/** Los modelos guardados que siguen en el catálogo (con herramientas); sin ninguno, null. */
function modelosONulo(valor: Record<string, unknown> | null | undefined): Partial<Record<ProveedorLlm, string>> | null {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return null;
  const leidos: Partial<Record<ProveedorLlm, string>> = {};
  for (const p of PROVEEDORES_LLM) {
    const m = valor[p];
    if (typeof m === 'string' && modelosOfrecidos(p).some(x => x.id === m)) leidos[p] = m;
  }
  return Object.keys(leidos).length > 0 ? leidos : null;
}

/** `{ proveedor: número }` con los proveedores conocidos y los números dentro del rango; sin ninguno, null. */
function numerosPorProveedor(
  valor: Record<string, unknown> | null | undefined,
  min: number,
  max: number,
  entero: boolean,
): Partial<Record<ProveedorLlm, number>> | null {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return null;
  const leidos: Partial<Record<ProveedorLlm, number>> = {};
  for (const p of PROVEEDORES_LLM) {
    const n = Number(valor[p]);
    if (valor[p] !== null && valor[p] !== undefined && Number.isFinite(n) && n >= min && n <= max && (!entero || Number.isInteger(n))) leidos[p] = n;
  }
  return Object.keys(leidos).length > 0 ? leidos : null;
}

function esProveedorLlm(valor: unknown): valor is ProveedorLlm {
  return typeof valor === 'string' && (PROVEEDORES_LLM as readonly string[]).includes(valor);
}

/**
 * Configuración del agente de IA (P1/P8).
 *
 * El negocio ajusta la personalidad de su asistente y los cambios surten
 * efecto **al instante**: no hay que desplegar ni reiniciar nada, porque el
 * motor lee esta tabla en cada conversación. Encontrar el tono adecuado exige
 * probar, y probar exige poder cambiarlo en el momento.
 *
 * Lo que no se puede tocar son las guardas de seguridad, que viven en código
 * (`chatbot/guardas.ts`) y se evalúan antes que nada.
 *
 * Aquí no hay clave del modelo de lenguaje, a propósito: la del
 * proveedor vive solo en `llm-gateway` (ADR-005). La copia por cuenta
 * que guardaba la migración 020 se retiró en la 023. Lo que sí hay desde la
 * 065 es el NOMBRE del proveedor elegido y el orden de respaldo (`operacion`):
 * elegir uno no da acceso a su clave, y solo se puede elegir uno cuya clave ya
 * esté en el servidor.
 */
@Injectable()
export class CasosAgente {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async obtener(contexto: Contexto): Promise<VistaAgente> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.filaDe(cuentaId);
    const { operacion } = await leerOperacionAgente(this.db, cuentaId);
    return {
      configuracion: fila,
      guardasFijas: GUARDAS_DEL_SISTEMA,
      operacion,
      proveedoresConClave: await this.proveedoresConClave(),
      proveedoresModelo: await this.proveedoresModelo(operacion),
    };
  }

  /**
   * Guarda la configuración y deja constancia de la versión anterior.
   *
   * Si alguien afloja una instrucción y el agente empieza a decir algo que no
   * debe, hay que poder saber quién lo cambió, cuándo y qué decía antes.
   *
   * `operacion` es opcional y se fusiona campo a campo: lo que no viene se
   * conserva, `null` vuelve al valor del servidor. Un cuerpo con solo
   * `operacion` (sin los campos de siempre) cambia solo eso.
   */
  async guardar(contexto: Contexto, cuerpo: unknown): Promise<VistaAgente> {
    const cuentaId = exigirCuenta(contexto);
    const anterior = await this.filaDe(cuentaId);
    const { operacion: operacionAnterior } = await leerOperacionAgente(this.db, cuentaId);
    const origen = comoObjeto(cuerpo);
    const traeOperacion = origen.operacion !== undefined;
    // Compatibilidad: sin `operacion`, el cuerpo es el de siempre y se valida
    // entero, como antes. Con `operacion` y ningún campo de siempre, solo se
    // toca la operación.
    const traeConfiguracion = !traeOperacion || CAMPOS_CONFIGURACION.some(campo => origen[campo] !== undefined);

    // Primero el permiso, antes de validar: a quien no puede cambiar el
    // proveedor no se le dice qué proveedores tienen clave ni qué valores valen.
    const pedido = origen.operacion;
    const tocaPlataforma =
      !!pedido &&
      typeof pedido === 'object' &&
      !Array.isArray(pedido) &&
      CLAVES_DE_PLATAFORMA.some(clave => (pedido as Record<string, unknown>)[clave] !== undefined);
    if (tocaPlataforma && !esPerfilPlataforma(contexto)) {
      throw new ErrorProhibido(
        'El modo de redacción, el revisor y la continuidad tras el traspaso solo los cambian Dirección y Administración.',
      );
    }

    const datos = traeConfiguracion ? this.leer(origen) : null;
    const pedida = traeOperacion ? leerOperacion(origen.operacion, operacionAnterior) : operacionAnterior;
    // Primero se valida lo que se ELIGE (clave, herramientas); después, lo que perdió la autorización en este
    // mismo guardado sale de la lista.
    await this.exigirClaves(operacionAnterior, pedida);
    const operacion = traeOperacion ? sinNoAutorizados(pedida) : pedida;

    const cambios = [
      ...(datos ? diferenciasConfiguracion(anterior, datos) : []),
      ...diferenciasOperacion(operacionAnterior, operacion),
    ];

    await this.db.transaccion(async cliente => {
      await cliente.query(
        `INSERT INTO versiones_agente (id, cuenta_id, configuracion, cambiado_por)
         VALUES ($1,$2,$3::jsonb,$4)`,
        [randomUUID(), cuentaId, JSON.stringify({ ...anterior, operacion: operacionAnterior, cambios }), contexto.actor.id],
      );
      if (datos) {
        await cliente.query(
          `UPDATE configuracion_agente
           SET nombre_agente = $2, texto_identificacion = $3, tono = $4,
               instrucciones_propias = $5, frases_preferidas = $6, frases_prohibidas = $7,
               respuesta_no_se = $8, insistencias_antes_de_escalar = $9,
               responde_fuera_de_horario = $10, texto_fuera_de_horario = $11,
               actualizado_por = $12
           WHERE cuenta_id = $1`,
          [
            cuentaId,
            datos.nombreAgente,
            datos.textoIdentificacion,
            datos.tono,
            datos.instruccionesPropias,
            datos.frasesPreferidas,
            datos.frasesProhibidas,
            datos.respuestaNoSe,
            datos.insistenciasAntesDeEscalar,
            datos.respondeFueraDeHorario,
            datos.textoFueraDeHorario,
            contexto.actor.id,
          ],
        );
        // El texto de identificación vive también en los ajustes de la cuenta,
        // que es de donde lo lee el motor: se mantienen alineados.
        await cliente.query(
          `UPDATE ajustes_cuenta SET texto_identificacion = $2 WHERE cuenta_id = $1`,
          [cuentaId, datos.textoIdentificacion],
        );
      }
      if (traeOperacion) {
        await cliente.query(
          `UPDATE configuracion_agente
           SET llm_proveedor = $2, llm_respaldo = $3::text[], abuso_proteccion = $4,
               abuso_mensajes_conversacion = $5, abuso_mensajes_contacto = $6,
               abuso_llamadas_conversacion_dia = $7, abuso_llamadas_contacto_dia = $8,
               abuso_intentos = $9, abuso_pausa_min = $10, agente_cerebro = $11, agente_revisor = $12,
               actualizado_por = $13, agente_tras_traspaso_responde = $14, agente_tras_traspaso_senales = $15::text[],
               llm_autorizados = $16::text[], llm_modo = $17, llm_pausa_min = $18, llm_modelos = $19::jsonb,
               llm_pesos = $20::jsonb, llm_espera_seg = $21
           WHERE cuenta_id = $1`,
          [
            cuentaId,
            operacion.llmProveedor,
            operacion.llmRespaldo,
            operacion.abuso.proteccion,
            operacion.abuso.mensajesConversacion,
            operacion.abuso.mensajesContacto,
            operacion.abuso.llamadasConversacionDia,
            operacion.abuso.llamadasContactoDia,
            operacion.abuso.intentos,
            operacion.abuso.pausaMin,
            operacion.cerebro,
            operacion.revisor,
            contexto.actor.id,
            operacion.trasTraspaso.responde,
            operacion.trasTraspaso.senales,
            operacion.llmAutorizados,
            operacion.llmModo,
            operacion.llmPausaMin,
            operacion.llmModelos ? JSON.stringify(operacion.llmModelos) : null,
            operacion.llmPesos ? JSON.stringify(operacion.llmPesos) : null,
            operacion.llmEsperaSeg,
          ],
        );
      }
    });

    // `campos` lleva, por cada campo que cambió, su valor anterior y el nuevo:
    // quién lo cambió es `actorId`. `tono` y `nombre` se conservan como antes.
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'agente_configurado',
      recurso: 'agente',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: {
        tono: anterior.tono,
        nombre: anterior.nombreAgente,
        campos: Object.fromEntries(cambios.map(cambio => [cambio.campo, cambio.antes])),
      },
      despues: {
        tono: datos?.tono ?? anterior.tono,
        nombre: datos?.nombreAgente ?? anterior.nombreAgente,
        campos: Object.fromEntries(cambios.map(cambio => [cambio.campo, cambio.despues])),
      },
    });

    return this.obtener(contexto);
  }

  /** Historial de cambios: quién tocó al agente, cuándo y qué campos (antes → después). */
  async historial(contexto: Contexto): Promise<{
    items: { id: string; cambiadoPor: string | null; creadoEn: string; tono: string; cambios: CambioAgente[] }[];
  }> {
    const cuentaId = exigirCuenta(contexto);
    const consulta = await this.db.query<{
      id: string;
      nombre: string | null;
      creado_en: Date;
      configuracion: { tono?: string; cambios?: CambioAgente[] };
    }>(
      `SELECT v.id, u.nombre_completo AS nombre, v.creado_en, v.configuracion
       FROM versiones_agente v
       LEFT JOIN usuarios u ON u.id = v.cambiado_por
       WHERE v.cuenta_id = $1 ORDER BY v.creado_en DESC LIMIT 50`,
      [cuentaId],
    );
    return {
      items: consulta.rows.map(fila => ({
        id: fila.id,
        cambiadoPor: fila.nombre,
        creadoEn: fila.creado_en.toISOString(),
        tono: fila.configuracion.tono ?? 'calido',
        // Las versiones anteriores a la 065 no guardaban qué cambió.
        cambios: Array.isArray(fila.configuracion.cambios) ? fila.configuracion.cambios : [],
      })),
    };
  }

  /**
   * Los proveedores con clave en el servidor, en el orden de `PROVEEDORES_LLM`.
   * Solo se lee `clave_presente`: el CRM nunca ve la clave.
   */
  private async proveedoresConClave(): Promise<ProveedorLlm[]> {
    const consulta = await this.db.query<{ proveedor: string }>(
      `SELECT proveedor FROM claves_api_proveedores WHERE clave_presente`,
    );
    const conClave = new Set<string>([PROVEEDOR_SIEMPRE_DISPONIBLE, ...consulta.rows.map(fila => fila.proveedor)]);
    return PROVEEDORES_LLM.filter(proveedor => conClave.has(proveedor));
  }

  /**
   * cada proveedor del modelo con lo que el panel necesita para ofrecerlo: clave (aplicador), autorización
   *, herramientas (catálogo) y los modelos que se ofrecen. Disponible = las tres cosas.
   */
  private async proveedoresModelo(operacion: OperacionAgente): Promise<ProveedorModeloVista[]> {
    const conClave = new Set(await this.proveedoresConClave());
    const listaPermitida = proveedoresPermitidos(process.env);
    return PROVEEDORES_LLM.map(id => {
      const enListaPermitida = listaPermitida.has(id);
      const autorizado = operacion.llmAutorizados.includes(id) && enListaPermitida;
      const herramientas = proveedorConHerramientas(id);
      return {
        id,
        conClave: conClave.has(id),
        autorizado,
        listaPermitida: enListaPermitida,
        avisoListaPermitida: enListaPermitida ? null : textoProveedorNoAutorizado(id),
        herramientas,
        disponible: conClave.has(id) && autorizado && herramientas,
        modelos: modelosOfrecidos(id).map(m => ({ id: m.id, nombre: m.nombre })),
      };
    });
  }

  /**
   * No se puede elegir como principal ni añadir al respaldo un proveedor sin
   * clave: el agente fallaría en el primer turno y caería al respaldo (o a una
   * persona) sin que nadie entendiera por qué. Solo se mira lo que se ELIGE
   * ahora: si una clave se retira después, eso no bloquea guardar otra cosa
   * (por ejemplo, el tono), y quitar o reordenar el respaldo siempre se puede.
   *
   * además tiene que estar autorizado por la institución y llamar herramientas; un modelo
   * elegido tiene que estar en el catálogo de su proveedor (se valida en `leerOperacion`).
   */
  private async exigirClaves(anterior: OperacionAgente, nueva: OperacionAgente): Promise<void> {
    const nuevoPrincipal = nueva.llmProveedor !== null && nueva.llmProveedor !== anterior.llmProveedor ? nueva.llmProveedor : null;
    const yaEnRespaldo = new Set(anterior.llmRespaldo ?? []);
    const nuevosRespaldo = (nueva.llmRespaldo ?? []).filter(proveedor => !yaEnRespaldo.has(proveedor));
    if (nuevoPrincipal === null && nuevosRespaldo.length === 0) return;

    const conClave = new Set(await this.proveedoresConClave());
    const detalles: { campo: string; mensaje: string }[] = [];
    const porque = (p: ProveedorLlm): string | null => {
      if (!conClave.has(p)) return `${p} no tiene clave en el servidor. Cárgala primero en «Proveedores y claves».`;
      if (!nueva.llmAutorizados.includes(p)) return `${p} no está marcado como autorizado por el negocio.`;
      if (!proveedorConHerramientas(p)) return `${p} no tiene un modelo que sepa consultar la agenda y la ficha (lo que la IA necesita para atender).`;
      return null;
    };
    if (nuevoPrincipal !== null) {
      const motivo = porque(nuevoPrincipal);
      if (motivo) detalles.push({ campo: 'operacion.llmProveedor', mensaje: motivo });
    }
    for (const p of nuevosRespaldo) {
      const motivo = porque(p);
      if (motivo) detalles.push({ campo: 'operacion.llmRespaldo', mensaje: motivo });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Ese proveedor no se puede elegir.', detalles);
  }

  private async filaDe(cuentaId: string): Promise<ConfiguracionAgente> {
    await this.db.query(
      `INSERT INTO configuracion_agente (cuenta_id, texto_identificacion)
       SELECT $1, texto_identificacion FROM ajustes_cuenta WHERE cuenta_id = $1
       ON CONFLICT (cuenta_id) DO NOTHING`,
      [cuentaId],
    );
    const consulta = await this.db.query<{
      nombre_agente: string;
      texto_identificacion: string;
      tono: 'formal' | 'calido' | 'cercano';
      instrucciones_propias: string;
      frases_preferidas: string;
      frases_prohibidas: string;
      respuesta_no_se: string;
      insistencias_antes_de_escalar: number;
      responde_fuera_de_horario: boolean;
      texto_fuera_de_horario: string;
      actualizado_en: Date | null;
      nombre: string | null;
    }>(
      `SELECT c.nombre_agente, c.texto_identificacion, c.tono, c.instrucciones_propias,
              c.frases_preferidas, c.frases_prohibidas, c.respuesta_no_se,
              c.insistencias_antes_de_escalar, c.responde_fuera_de_horario,
              c.texto_fuera_de_horario, c.actualizado_en, u.nombre_completo AS nombre
       FROM configuracion_agente c
       LEFT JOIN usuarios u ON u.id = c.actualizado_por
       WHERE c.cuenta_id = $1`,
      [cuentaId],
    );
    const fila = consulta.rows[0];
    return {
      nombreAgente: fila?.nombre_agente ?? 'Asistente virtual',
      textoIdentificacion: fila?.texto_identificacion ?? '',
      tono: fila?.tono ?? 'calido',
      instruccionesPropias: fila?.instrucciones_propias ?? '',
      frasesPreferidas: fila?.frases_preferidas ?? '',
      frasesProhibidas: fila?.frases_prohibidas ?? '',
      respuestaNoSe: fila?.respuesta_no_se ?? '',
      insistenciasAntesDeEscalar: fila?.insistencias_antes_de_escalar ?? 2,
      respondeFueraDeHorario: fila?.responde_fuera_de_horario ?? true,
      textoFueraDeHorario: fila?.texto_fuera_de_horario ?? '',
      actualizadoEn: fila?.actualizado_en ? fila.actualizado_en.toISOString() : null,
      actualizadoPor: fila?.nombre ?? null,
    };
  }

  private leer(origen: Record<string, unknown>): Omit<ConfiguracionAgente, 'actualizadoEn' | 'actualizadoPor'> {
    const detalles: { campo: string; mensaje: string }[] = [];

    const texto = (clave: string, min: number, max: number): string => {
      const valor = typeof origen[clave] === 'string' ? (origen[clave] as string).trim() : '';
      if (valor.length < min || valor.length > max) {
        detalles.push({ campo: clave, mensaje: `Entre ${min} y ${max} caracteres.` });
      }
      return valor;
    };

    const nombreAgente = texto('nombreAgente', 2, 60);
    const textoIdentificacion = texto('textoIdentificacion', 20, 500);
    const respuestaNoSe = texto('respuestaNoSe', 10, 500);
    const textoFueraDeHorario = texto('textoFueraDeHorario', 10, 500);
    // Estos tres pueden ir vacíos: el negocio no está obligada a añadir nada.
    const instruccionesPropias =
      typeof origen.instruccionesPropias === 'string'
        ? origen.instruccionesPropias.trim().slice(0, 4000)
        : '';
    const frasesPreferidas =
      typeof origen.frasesPreferidas === 'string' ? origen.frasesPreferidas.trim().slice(0, 1000) : '';
    const frasesProhibidas =
      typeof origen.frasesProhibidas === 'string' ? origen.frasesProhibidas.trim().slice(0, 1000) : '';

    const tono = origen.tono;
    if (tono !== 'formal' && tono !== 'calido' && tono !== 'cercano') {
      detalles.push({ campo: 'tono', mensaje: 'Elige formal, cálido o cercano.' });
    }

    const insistencias = Number(origen.insistenciasAntesDeEscalar ?? 2);
    if (!Number.isInteger(insistencias) || insistencias < 1 || insistencias > 5) {
      detalles.push({ campo: 'insistenciasAntesDeEscalar', mensaje: 'Entre 1 y 5.' });
    }

    // El texto de identificación tiene que dejar claro que es una IA
    //. Si el negocio lo borra o lo suaviza hasta que deje de
    // decirlo, la obligación legal se incumple sin que nadie se dé cuenta.
    const plano = textoIdentificacion
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase();
    const declaraIa =
      /\bia\b|inteligencia artificial|asistente virtual|virtual|automatico|automatizado|bot\b/u.test(
        plano,
      );
    if (textoIdentificacion.length >= 20 && !declaraIa) {
      detalles.push({
        campo: 'textoIdentificacion',
        mensaje:
          'El texto debe decir que es un asistente virtual o de inteligencia artificial: es obligatorio informarlo.',
      });
    }

    if (detalles.length > 0) throw new ErrorValidacion('Revisa la configuración.', detalles);

    return {
      nombreAgente,
      textoIdentificacion,
      tono: tono as 'formal' | 'calido' | 'cercano',
      instruccionesPropias,
      frasesPreferidas,
      frasesProhibidas,
      respuestaNoSe,
      insistenciasAntesDeEscalar: insistencias,
      respondeFueraDeHorario: origen.respondeFueraDeHorario !== false,
      textoFueraDeHorario,
    };
  }
}

function comoObjeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
      { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
    ]);
  }
  return cuerpo as Record<string, unknown>;
}

/**
 * Valida el bloque `operacion` del `PATCH` y lo fusiona con el actual: un
 * campo ausente se conserva; `null` vuelve a «lo del servidor». Todos los
 * errores se juntan en una sola respuesta para que el panel los marque a la vez.
 */
export function leerOperacion(valor: unknown, actual: OperacionAgente): OperacionAgente {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) {
    throw new ErrorValidacion('Revisa la operación de la IA.', [
      { campo: 'operacion', mensaje: 'Debe ser un objeto.' },
    ]);
  }
  const origen = valor as Record<string, unknown>;
  const detalles: { campo: string; mensaje: string }[] = [];
  const lista = PROVEEDORES_LLM.join(', ');

  let llmProveedor = actual.llmProveedor;
  if (origen.llmProveedor !== undefined) {
    if (origen.llmProveedor === null || esProveedorLlm(origen.llmProveedor)) {
      llmProveedor = origen.llmProveedor;
    } else {
      detalles.push({
        campo: 'operacion.llmProveedor',
        mensaje: `Proveedor desconocido. Elige uno de: ${lista}, o déjalo vacío para usar el del servidor.`,
      });
    }
  }

  let llmRespaldo = actual.llmRespaldo;
  if (origen.llmRespaldo !== undefined) {
    const respaldo = origen.llmRespaldo;
    if (respaldo === null || (Array.isArray(respaldo) && respaldo.length === 0)) {
      llmRespaldo = null;
    } else if (!Array.isArray(respaldo) || !respaldo.every(esProveedorLlm)) {
      detalles.push({
        campo: 'operacion.llmRespaldo',
        mensaje: `El respaldo es una lista de proveedores: ${lista}.`,
      });
    } else if (new Set(respaldo).size !== respaldo.length) {
      detalles.push({ campo: 'operacion.llmRespaldo', mensaje: 'El respaldo tiene proveedores repetidos.' });
    } else if (respaldo.length > 3) {
      // La 065 lo limita a 3 en la base; sin esta comprobación el CHECK
      // saltaría como un error interno (500) en vez de uno de validación.
      detalles.push({ campo: 'operacion.llmRespaldo', mensaje: 'El respaldo admite como mucho 3 proveedores.' });
    } else {
      llmRespaldo = [...respaldo];
    }
  }
  // Se mira con el principal que quedará, venga o no en este cuerpo: cambiar
  // solo el principal a uno que ya estaba en el respaldo también es un error.
  if (llmProveedor !== null && llmRespaldo?.includes(llmProveedor)) {
    detalles.push({
      campo: 'operacion.llmRespaldo',
      mensaje: `El respaldo no puede incluir al principal (${llmProveedor}).`,
    });
  }

  const abuso: AbusoAgente = { ...actual.abuso };
  if (origen.abuso !== undefined) {
    if (!origen.abuso || typeof origen.abuso !== 'object' || Array.isArray(origen.abuso)) {
      detalles.push({ campo: 'operacion.abuso', mensaje: 'Debe ser un objeto.' });
    } else {
      const entrada = origen.abuso as Record<string, unknown>;
      if (entrada.proteccion !== undefined) {
        if (entrada.proteccion === null || typeof entrada.proteccion === 'boolean') {
          abuso.proteccion = entrada.proteccion;
        } else {
          detalles.push({ campo: 'operacion.abuso.proteccion', mensaje: 'Encendida, apagada o vacía (la del servidor).' });
        }
      }
      for (const limite of LIMITES_ABUSO) {
        const numero = entrada[limite];
        if (numero === undefined) continue;
        const { min, max } = RANGOS_ABUSO[limite];
        if (numero === null) {
          abuso[limite] = null;
        } else if (typeof numero === 'number' && Number.isInteger(numero) && numero >= min && numero <= max) {
          abuso[limite] = numero;
        } else {
          detalles.push({
            campo: `operacion.abuso.${limite}`,
            mensaje: `Un número entero entre ${min} y ${max}, o vacío para usar el del servidor.`,
          });
        }
      }
    }
  }

  let cerebro = actual.cerebro;
  if (origen.cerebro !== undefined) {
    if (origen.cerebro === null || origen.cerebro === 'apagado' || origen.cerebro === 'herramientas') {
      cerebro = origen.cerebro;
    } else {
      detalles.push({ campo: 'operacion.cerebro', mensaje: 'Elige «apagado» (camino actual) o «herramientas».' });
    }
  }

  let revisor = actual.revisor;
  if (origen.revisor !== undefined) {
    if (origen.revisor === null || origen.revisor === 'apagado' || origen.revisor === 'encendido') {
      revisor = origen.revisor;
    } else {
      detalles.push({ campo: 'operacion.revisor', mensaje: 'Elige «apagado» o «encendido».' });
    }
  }

  const trasTraspaso = { ...actual.trasTraspaso };
  if (origen.trasTraspaso !== undefined) {
    const entrada = origen.trasTraspaso;
    if (entrada === null) {
      trasTraspaso.responde = null;
      trasTraspaso.senales = null;
    } else if (typeof entrada !== 'object' || Array.isArray(entrada)) {
      detalles.push({ campo: 'operacion.trasTraspaso', mensaje: 'Debe ser un objeto { responde, senales }.' });
    } else {
      const t = entrada as Record<string, unknown>;
      if (t.responde !== undefined) {
        if (t.responde === null || typeof t.responde === 'boolean') trasTraspaso.responde = t.responde;
        else detalles.push({ campo: 'operacion.trasTraspaso.responde', mensaje: 'Sí, no o vacío (el del servidor).' });
      }
      if (t.senales !== undefined) {
        const senales = t.senales;
        if (senales === null || (Array.isArray(senales) && senales.length === 0)) {
          trasTraspaso.senales = null;
        } else if (!Array.isArray(senales) || !senales.every(s => (SENALES_TOMA_CONTROL as readonly unknown[]).includes(s))) {
          detalles.push({ campo: 'operacion.trasTraspaso.senales', mensaje: `Señales: ${SENALES_TOMA_CONTROL.join(', ')}.` });
        } else if (new Set(senales).size !== senales.length) {
          detalles.push({ campo: 'operacion.trasTraspaso.senales', mensaje: 'Hay señales repetidas.' });
        } else {
          trasTraspaso.senales = [...senales] as SenalTomaControl[];
        }
      }
    }
  }

  // modo, pausa, modelo de cada proveedor y autorizados.
  let llmModo = actual.llmModo;
  if (origen.llmModo !== undefined) {
    if (origen.llmModo === null || (MODOS_LLM as readonly unknown[]).includes(origen.llmModo)) llmModo = origen.llmModo as ModoLlm | null;
    else detalles.push({ campo: 'operacion.llmModo', mensaje: 'Elige «en orden», «por turnos» o «por porcentaje».' });
  }

  let llmPausaMin = actual.llmPausaMin;
  if (origen.llmPausaMin !== undefined) {
    const n = origen.llmPausaMin;
    if (n === null) llmPausaMin = null;
    else if (typeof n === 'number' && Number.isInteger(n) && n >= RANGO_PAUSA_LLM.min && n <= RANGO_PAUSA_LLM.max) llmPausaMin = n;
    else detalles.push({ campo: 'operacion.llmPausaMin', mensaje: `Un número entero de ${RANGO_PAUSA_LLM.min} a ${RANGO_PAUSA_LLM.max} minutos, o vacío (5).` });
  }

  let llmModelos = actual.llmModelos;
  if (origen.llmModelos !== undefined) {
    const entrada = origen.llmModelos;
    if (entrada === null) llmModelos = null;
    else if (typeof entrada !== 'object' || Array.isArray(entrada)) {
      detalles.push({ campo: 'operacion.llmModelos', mensaje: 'Debe ser un objeto { proveedor: modelo }.' });
    } else {
      const leidos: Partial<Record<ProveedorLlm, string>> = {};
      for (const [p, m] of Object.entries(entrada as Record<string, unknown>)) {
        if (m === null) continue;
        if (!esProveedorLlm(p)) {
          detalles.push({ campo: 'operacion.llmModelos', mensaje: `Proveedor desconocido. Elige uno de: ${lista}.` });
        } else if (typeof m !== 'string' || !modelosOfrecidos(p).some(x => x.id === m)) {
          detalles.push({ campo: `operacion.llmModelos.${p}`, mensaje: 'Ese modelo no sabe consultar la agenda ni la ficha, y la IA lo necesita para atender. Elige uno de la lista.' });
        } else {
          leidos[p] = m;
        }
      }
      llmModelos = Object.keys(leidos).length > 0 ? leidos : null;
    }
  }

  let llmAutorizados = actual.llmAutorizados;
  if (origen.llmAutorizados !== undefined) {
    const entrada = origen.llmAutorizados;
    if (!Array.isArray(entrada) || !entrada.every(esProveedorLlm)) {
      detalles.push({ campo: 'operacion.llmAutorizados', mensaje: `Una lista de proveedores: ${lista}.` });
    } else if (entrada.length === 0) {
      detalles.push({ campo: 'operacion.llmAutorizados', mensaje: 'Deja al menos un proveedor: sin ninguno la IA no puede responder.' });
    } else {
      llmAutorizados = PROVEEDORES_LLM.filter(p => entrada.includes(p));
      // 2.15 /: no se puede marcar como autorizado lo que la configuración no autoriza.
      const listaPermitida = proveedoresPermitidos(process.env);
      for (const p of llmAutorizados.filter(x => !listaPermitida.has(x))) {
        detalles.push({ campo: 'operacion.llmAutorizados', mensaje: textoProveedorNoAutorizado(p) });
      }
    }
  }

  // Migración 181: porcentajes y espera.
  let llmPesos = actual.llmPesos;
  if (origen.llmPesos !== undefined) {
    const entrada = origen.llmPesos;
    if (entrada === null) llmPesos = null;
    else if (typeof entrada !== 'object' || Array.isArray(entrada)) {
      detalles.push({ campo: 'operacion.llmPesos', mensaje: 'Debe ser un objeto { proveedor: porcentaje }.' });
    } else {
      const leidos: Partial<Record<ProveedorLlm, number>> = {};
      for (const [p, n] of Object.entries(entrada as Record<string, unknown>)) {
        if (n === null) continue;
        if (!esProveedorLlm(p)) detalles.push({ campo: 'operacion.llmPesos', mensaje: `Proveedor desconocido. Elige uno de: ${lista}.` });
        else if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 100) {
          detalles.push({ campo: `operacion.llmPesos.${p}`, mensaje: 'Un porcentaje entero de 0 a 100.' });
        } else leidos[p] = n;
      }
      llmPesos = Object.keys(leidos).length > 0 ? leidos : null;
      if (llmPesos && Object.values(llmPesos).every(n => n === 0)) {
        detalles.push({ campo: 'operacion.llmPesos', mensaje: 'Al menos un proveedor tiene que llevar más de 0 %.' });
      }
    }
  }

  let llmEsperaSeg = actual.llmEsperaSeg;
  if (origen.llmEsperaSeg !== undefined) {
    const n = origen.llmEsperaSeg;
    if (n === null) llmEsperaSeg = null;
    else if (typeof n === 'number' && Number.isInteger(n) && n >= RANGO_ESPERA_LLM.min && n <= RANGO_ESPERA_LLM.max) llmEsperaSeg = n;
    else {
      detalles.push({
        campo: 'operacion.llmEsperaSeg',
        mensaje: `Un número entero de ${RANGO_ESPERA_LLM.min} a ${RANGO_ESPERA_LLM.max} segundos, o vacío (12).`,
      });
    }
  }

  if (detalles.length > 0) throw new ErrorValidacion('Revisa la operación de la IA.', detalles);
  return {
    llmProveedor,
    llmRespaldo,
    abuso,
    cerebro,
    revisor,
    trasTraspaso,
    llmModo,
    llmPausaMin,
    llmModelos,
    llmAutorizados,
    llmPesos,
    llmEsperaSeg,
  };
}

/**
 * al quitar la autorización de un proveedor, sale de la lista en el mismo guardado: si era el
 * principal, sube el primero autorizado del respaldo (o queda «el del servidor»). El agente, además, nunca le envía
 * nada aunque el cambio llegue por otro camino (`agente-ia/src/nucleo/operacion.ts`). Pura.
 */
export function sinNoAutorizados(operacion: OperacionAgente): OperacionAgente {
  const vale = (p: ProveedorLlm) => operacion.llmAutorizados.includes(p);
  const respaldo = (operacion.llmRespaldo ?? []).filter(vale);
  let principal = operacion.llmProveedor;
  if (principal !== null && !vale(principal)) principal = respaldo.shift() ?? null;
  return { ...operacion, llmProveedor: principal, llmRespaldo: respaldo.length > 0 ? respaldo : null };
}

function distintos(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

function diferenciasConfiguracion(
  anterior: ConfiguracionAgente,
  nueva: Omit<ConfiguracionAgente, 'actualizadoEn' | 'actualizadoPor'>,
): CambioAgente[] {
  return CAMPOS_CONFIGURACION.filter(campo => distintos(anterior[campo], nueva[campo])).map(campo => ({
    campo,
    antes: anterior[campo],
    despues: nueva[campo],
  }));
}

function diferenciasOperacion(anterior: OperacionAgente, nueva: OperacionAgente): CambioAgente[] {
  const cambios: CambioAgente[] = [];
  const comparar = (campo: string, antes: unknown, despues: unknown) => {
    if (distintos(antes, despues)) cambios.push({ campo, antes, despues });
  };
  comparar('operacion.llmProveedor', anterior.llmProveedor, nueva.llmProveedor);
  comparar('operacion.llmRespaldo', anterior.llmRespaldo, nueva.llmRespaldo);
  comparar('operacion.abuso.proteccion', anterior.abuso.proteccion, nueva.abuso.proteccion);
  for (const limite of LIMITES_ABUSO) comparar(`operacion.abuso.${limite}`, anterior.abuso[limite], nueva.abuso[limite]);
  comparar('operacion.cerebro', anterior.cerebro, nueva.cerebro);
  comparar('operacion.revisor', anterior.revisor, nueva.revisor);
  comparar('operacion.trasTraspaso.responde', anterior.trasTraspaso.responde, nueva.trasTraspaso.responde);
  comparar('operacion.trasTraspaso.senales', anterior.trasTraspaso.senales, nueva.trasTraspaso.senales);
  comparar('operacion.llmModo', anterior.llmModo, nueva.llmModo);
  comparar('operacion.llmPausaMin', anterior.llmPausaMin, nueva.llmPausaMin);
  comparar('operacion.llmModelos', anterior.llmModelos, nueva.llmModelos);
  comparar('operacion.llmAutorizados', anterior.llmAutorizados, nueva.llmAutorizados);
  comparar('operacion.llmPesos', anterior.llmPesos, nueva.llmPesos);
  comparar('operacion.llmEsperaSeg', anterior.llmEsperaSeg, nueva.llmEsperaSeg);
  return cambios;
}
