import { sqlLeadActivo } from '../crm/lead-activo';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { estadoDelInterruptor, interruptorDelPanelEncendido, modoDelInterruptor } from '../interruptores/estado';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { bandejasDelCrm } from '../pipeline-asesoras/pipeline-estandar';
import { celularMostrado, datosMinimosCompletos, type EntradaDatosMinimos, type EtiquetadorDatosMinimos, type ValoresDatosMinimos } from './ficha-contacto';

/**
 * Requerimiento 03 del negocio, «Datos mínimos». Literal: «aplicar automáticamente en Chatwoot cuando
 * […] detecte completos los campos necesarios para agendar. No basta con que el cliente diga que quiere una cita.
 * Tampoco debe faltar cuando los datos ya constan en la conversación o ficha.» Los campos son los de R-06 y R-07 del
 * informe: nombres, primer apellido, tipo y número de documento, y el celular.
 *
 * **Qué hace.** Pone la etiqueta {@link ETIQUETA_DATOS_MINIMOS} en la conversación de Chatwoot de un lead o cliente
 * cuya ficha del CRM tiene esos cinco datos válidos (`datosMinimosCompletos` de `ficha-contacto.ts`: la misma lista y
 * la misma validación que los datos de la ficha). Se comprueba en tres momentos:
 *  1. al guardar datos desde la ficha (`PATCH /api/chatwoot-botones/ficha/datos`), en ESA conversación;
 *  2. tras «Llenar con IA» (`POST …/ficha/llenar-ia`), en ESA conversación;
 *  3. cada {@link CADA_MS}, para lo que ya constaba: cada lead sin convertir y cada cliente con los datos completos,
 *     en su conversación más reciente (por última actividad) entre las que lee el sincronizador
 *     (`CHATWOOT_BANDEJAS_CRM`), cruzada por el atributo `ficha_crm` o por el teléfono, como
 *     `crm/etiquetas-temperatura.ts`. A un cliente también se le cruza por la ficha y el teléfono de sus leads.
 *
 * **Por qué así.** La reconciliación de la temperatura ponía y quitaba etiquetas en bucle y llenó Chatwoot
 * de 470 mensajes de actividad («agregó / eliminó a …»): cada cambio de etiqueta deja uno. Aquí:
 *  · SOLO SE PONE, nunca se quita (un dato completo no se «descompleta»), con
 *    `AdministracionChatwoot.cambiarEtiquetas(id, [], ['datos-minimos'])`: no pisa ninguna otra etiqueta, aunque otro
 *    proceso etiquete la misma conversación a la vez.
 *  · Nunca se reenvía si la conversación ya la tiene (la foto del sincronizador o la lectura de la ficha).
 *  · UNA escritura por conversación. Cada primera escritura queda en la auditoría
 *    (`etiqueta_datos_minimos_puesta`) y esa lista se relee al arrancar: tras un reinicio no se vuelve a poner, ni
 *    siquiera si una persona la quitó a mano (quitarla es una decisión de una persona, que el CRM respeta).
 *  · Como el trabajo de Chatwoot es asíncrono, una escritura sin ver aplicada no se repite durante
 *    {@link REENVIO_MS}; luego se reintenta, como mucho {@link INTENTOS_MAXIMOS} veces en total, y se avisa una vez.
 *    Un fallo de Chatwoot cuenta igual. Nunca en bucle.
 *  · Como mucho {@link ESCRITURAS_POR_VUELTA} escrituras por vuelta: al encender, lo que ya constaba sale en tandas.
 *
 * **El celular (LLENAR-IA-9NOV).** Cuenta el que muestra la ficha (`celularMostrado`): el de contacto
 * (061) o, si falta, el de WhatsApp solo si la identidad es un número. Una identidad `chatwoot:<id>` nunca es un
 * celular: sin celular de contacto, esa persona no tiene los datos mínimos.
 *
 * **Seguridad.** Ni el registro ni la auditoría llevan datos de la persona: solo el id de la conversación, el tipo e id
 * interno del lead o cliente (claves del CRM) y el origen.
 *
 * Corre donde corre el sincronizador (la API; no el worker). La enciende el negocio en Etiquetas de Chatwoot › En
 * Chatwoot (interruptor `etiqueta_datos_minimos`, 195; `CRM_ETIQUETA_DATOS_MINIMOS=apagado` la frena). Apagada, no lee
 * ni escribe nada (ni la vuelta ni la ficha).
 * La etiqueta, con su color y su descripción, la crea `ops/chatwoot/configurar.sh`.
 */

export const INTERRUPTOR_DATOS_MINIMOS = 'CRM_ETIQUETA_DATOS_MINIMOS';
/** La etiqueta de Chatwoot. La misma que lee el embudo de la IA (`supervision/embudo-ia.ts`). */
export const ETIQUETA_DATOS_MINIMOS = 'datos-minimos';
/** La acción de la auditoría de cada primera escritura: es también la memoria de lo ya puesto tras un reinicio. */
export const ACCION_PUESTA = 'etiqueta_datos_minimos_puesta';

/** Cada cuánto se reconcilia lo que ya constaba. Lo nuevo de la ficha se pone al guardar, sin esperar. */
export const CADA_MS = 5 * 60_000;
/** Sin ver aplicada una escritura (el trabajo de Chatwoot es asíncrono), cuánto se espera antes de reintentarla. */
export const REENVIO_MS = 5 * 60_000;
/** Intentos por conversación en este proceso (el primero incluido), aplicados o fallidos. Luego se rinde y avisa. */
export const INTENTOS_MAXIMOS = 3;
/** Escrituras (o fallos) por vuelta, como mucho. */
export const ESCRITURAS_POR_VUELTA = 50;

export type PuertoConversaciones = Pick<SincronizadorChatwoot, 'estado' | 'todas'> & Partial<Pick<SincronizadorChatwoot, 'filtroBandejas'>>;
export type PuertoEtiquetas = Pick<AdministracionChatwoot, 'configurada' | 'cambiarEtiquetas'>;

export interface ResultadoDatosMinimos {
  estado: 'apagado' | 'sin_chatwoot' | 'sin_lectura' | 'sin_cuenta' | 'hecha' | 'en_curso';
  /** Personas con los datos mínimos completos y válidos. */
  completas: number;
  /** Con los cuatro campos guardados, pero alguno no pasa la validación (o no se pudo descifrar). */
  invalidas: number;
  sinConversacion: number;
  /** La conversación ya tiene la etiqueta: no se escribe. */
  yaLaTiene: number;
  /** El CRM ya la puso antes (en este proceso o según la auditoría): no se escribe otra vez. */
  yaPuesta: number;
  escrituras: number;
  /** Escrita y aún sin ver aplicada: no se reintenta todavía. */
  pendientes: number;
  /** {@link INTENTOS_MAXIMOS} intentos sin verla aplicada: no se insiste. */
  rendidas: number;
  /** Se pasó de {@link ESCRITURAS_POR_VUELTA}: van en la vuelta siguiente. */
  aplazadas: number;
  fallidas: number;
}

export type ResultadoAlGuardar = 'apagado' | 'sin_chatwoot' | 'otra_bandeja' | 'incompletos' | 'ya_la_tiene' | 'ya_puesta' | 'pendiente' | 'rendida' | 'puesta' | 'fallida';

type Persona = EntradaDatosMinimos['persona'];
type Origen = EntradaDatosMinimos['origen'] | 'reconciliacion';

interface FilaPersona {
  tipo: 'lead' | 'cliente';
  id: string;
  telefono_hash: string;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  tipo_documento: string | null;
  documento_cifrado: string | null;
  telefono_cifrado: string;
  /** LLENAR-IA-9NOV (061): el celular que la persona escribió en el chat. */
  celular_contacto_cifrado: string | null;
  /** De un cliente: los leads de los que vino (su `ficha_crm` y su teléfono también lo encuentran). */
  leads: string[] | null;
  hashes: string[] | null;
}

@Injectable()
export class EtiquetaDatosMinimos implements EtiquetadorDatosMinimos, OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('EtiquetaDatosMinimos');
  private readonly avisados = new Set<string>();
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoDatosMinimos> | null = null;
  /** Conversaciones donde el CRM ya la escribió alguna vez (la auditoría al arrancar + lo de este proceso). */
  private readonly escritas = new Set<number>();
  private escritasCargadas = false;
  /** Escrituras de este proceso aún sin ver aplicadas: cuándo fue la última y cuántas van. */
  private readonly envios = new Map<number, { en: number; intentos: number }>();

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(SincronizadorChatwoot) private readonly conversaciones: PuertoConversaciones,
    @Inject(AdministracionChatwoot) private readonly chatwoot: PuertoEtiquetas,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'abrir' | 'descifrar'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  onModuleInit(): void {
    // El sincronizador no corre en el worker (sincronizador-chatwoot.ts): sin él no hay conversaciones.
    if (this.configuracion.modoProceso === 'worker') return;
    // Se programa siempre: el negocio la enciende y la apaga en el CRM y cada vuelta lo mira.
    if (modoDelInterruptor('etiqueta_datos_minimos') === 'desconocido') {
      this.log.warn(`${INTERRUPTOR_DATOS_MINIMOS} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
    }
    if (estadoDelInterruptor('etiqueta_datos_minimos').origen === 'freno') return;
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.reconciliar().finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca dos a la vez y nunca lanza. `ahora` y `entorno`, para las pruebas. */
  reconciliar(ahora: number = Date.now(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoDatosMinimos> {
    if (this.enCurso) return Promise.resolve(nada('en_curso'));
    this.enCurso = this.vuelta(ahora, entorno)
      .catch((error) => {
        this.avisar('inesperado', `La vuelta de «${ETIQUETA_DATOS_MINIMOS}» falló (no se escribió nada más): ${(error as Error).message}`);
        return { ...nada('hecha'), fallidas: 1 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  /**
   * Tras guardar datos en la ficha o «Llenar con IA»: la etiqueta en ESA conversación si ya están los datos mínimos.
   * Mismo interruptor, misma bandeja (`CHATWOOT_BANDEJAS_CRM`), misma memoria de escrituras que la vuelta: la vuelta
   * siguiente no la repite. Nunca lanza.
   */
  async alGuardar(entrada: EntradaDatosMinimos, ahora: number = Date.now(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoAlGuardar> {
    try {
      if (!interruptorDelPanelEncendido('etiqueta_datos_minimos', entorno)) return 'apagado';
      if (!this.chatwoot.configurada()) return 'sin_chatwoot';
      // las bandejas que lee el sincronizador (con las líneas por QR); sin él (dobles), la variable.
      const filtro = this.conversaciones.filtroBandejas ? this.conversaciones.filtroBandejas() : bandejasDelCrm(entorno);
      if (filtro && !filtro.has(entrada.bandejaId)) return 'otra_bandeja';
      if (!datosMinimosCompletos(entrada.valores)) return 'incompletos';
      if (entrada.etiquetas.includes(ETIQUETA_DATOS_MINIMOS)) {
        this.envios.delete(entrada.conversacionId);
        return 'ya_la_tiene';
      }
      await this.cargarEscritas(entrada.cuentaId);
      return await this.poner(entrada.conversacionId, entrada.persona, entrada.origen, entrada.cuentaId, ahora);
    } catch (error) {
      this.log.warn(`No se pudo comprobar «${ETIQUETA_DATOS_MINIMOS}» en la conversación ${entrada.conversacionId}: ${(error as Error).message.slice(0, 160)}`);
      return 'fallida';
    }
  }

  private async vuelta(ahora: number, entorno: NodeJS.ProcessEnv): Promise<ResultadoDatosMinimos> {
    if (!interruptorDelPanelEncendido('etiqueta_datos_minimos', entorno)) return nada('apagado');
    if (!this.chatwoot.configurada()) {
      this.avisar('sin_chatwoot', `Chatwoot no está configurado: no se pone «${ETIQUETA_DATOS_MINIMOS}».`);
      return nada('sin_chatwoot');
    }
    // Sin una pasada buena del sincronizador no se sabe qué conversación es de quién ni qué etiquetas tiene.
    if (!this.conversaciones.estado().disponible) return nada('sin_lectura');
    this.resuelto('sin_chatwoot');

    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const cuentaId = cuenta.rows[0]?.id;
    if (!cuentaId) return nada('sin_cuenta');
    // Puerta: sin la memoria de lo ya puesto no se escribe nada (la excepción para la vuelta entera).
    await this.cargarEscritas(cuentaId);

    const porFicha = new Map<string, ConversacionDerivada[]>();
    const porHash = new Map<string, ConversacionDerivada[]>();
    for (const c of this.conversaciones.todas()) {
      if (c.ficha) agregar(porFicha, `${c.ficha.tipo}:${c.ficha.id}`, c);
      if (c.identidadHash) agregar(porHash, c.identidadHash, c);
    }

    const resultado: ResultadoDatosMinimos = nada('hecha');
    const vistas = new Set<number>();
    for (const fila of await this.personas(cuentaId)) {
      if (!this.completa(fila)) {
        resultado.invalidas += 1;
        continue;
      }
      resultado.completas += 1;
      const candidatas = new Map<number, ConversacionDerivada>();
      const fichas = [`${fila.tipo}:${fila.id.toLowerCase()}`, ...(fila.leads ?? []).map((id) => `lead:${id.toLowerCase()}`)];
      for (const clave of fichas) for (const c of porFicha.get(clave) ?? []) candidatas.set(c.id, c);
      for (const hash of [fila.telefono_hash, ...(fila.hashes ?? [])]) for (const c of porHash.get(hash) ?? []) candidatas.set(c.id, c);
      const conversacion = [...candidatas.values()].sort((a, b) => b.ultimaActividad - a.ultimaActividad)[0];
      if (!conversacion) {
        resultado.sinConversacion += 1;
        continue;
      }
      if (vistas.has(conversacion.id)) continue;
      vistas.add(conversacion.id);
      if (conversacion.etiquetas.includes(ETIQUETA_DATOS_MINIMOS)) {
        resultado.yaLaTiene += 1;
        this.envios.delete(conversacion.id);
        continue;
      }
      if (this.escribiria(conversacion.id, ahora) && resultado.escrituras + resultado.fallidas >= ESCRITURAS_POR_VUELTA) {
        resultado.aplazadas += 1;
        continue;
      }
      const r = await this.poner(conversacion.id, { tipo: fila.tipo, id: fila.id }, 'reconciliacion', cuentaId, ahora);
      if (r === 'puesta') resultado.escrituras += 1;
      else if (r === 'ya_puesta') resultado.yaPuesta += 1;
      else if (r === 'pendiente') resultado.pendientes += 1;
      else if (r === 'rendida') resultado.rendidas += 1;
      else resultado.fallidas += 1;
    }
    // Regla de olvido: un intento de una conversación que ya no está en la vuelta no se recuerda. Lo ya escrito sí
    // (`escritas`), porque su memoria es la auditoría.
    for (const id of [...this.envios.keys()]) if (!vistas.has(id)) this.envios.delete(id);
    return resultado;
  }

  /** ¿Escribiría ahora en esta conversación? Sin efectos: decide si cuenta para el tope de la vuelta. */
  private escribiria(conversacionId: number, ahora: number): boolean {
    const previo = this.envios.get(conversacionId);
    if (previo) return ahora - previo.en >= REENVIO_MS && previo.intentos < INTENTOS_MAXIMOS;
    return !this.escritas.has(conversacionId);
  }

  /**
   * La escritura (delta: solo añade). La reserva se anota ANTES de esperar a Chatwoot: la ficha y la vuelta, que
   * pueden coincidir, nunca escriben dos veces la misma conversación. La primera escritura se audita.
   */
  private async poner(conversacionId: number, persona: Persona, origen: Origen, cuentaId: string, ahora: number): Promise<ResultadoAlGuardar> {
    const previo = this.envios.get(conversacionId);
    if (previo) {
      if (ahora - previo.en < REENVIO_MS) return 'pendiente';
      if (previo.intentos >= INTENTOS_MAXIMOS) {
        this.avisar(`rendida:${conversacionId}`, `Tras ${previo.intentos} intentos, Chatwoot no muestra «${ETIQUETA_DATOS_MINIMOS}» en la conversación ${conversacionId}: no se insiste más.`);
        return 'rendida';
      }
    } else if (this.escritas.has(conversacionId)) {
      return 'ya_puesta';
    }
    const intentos = (previo?.intentos ?? 0) + 1;
    this.envios.set(conversacionId, { en: ahora, intentos });
    try {
      await this.chatwoot.cambiarEtiquetas(conversacionId, [], [ETIQUETA_DATOS_MINIMOS]);
    } catch (error) {
      this.log.warn(`No se pudo poner «${ETIQUETA_DATOS_MINIMOS}» en la conversación ${conversacionId} (intento ${intentos} de ${INTENTOS_MAXIMOS}): ${(error as Error).message.slice(0, 160)}`);
      return 'fallida';
    }
    const primera = !this.escritas.has(conversacionId);
    this.escritas.add(conversacionId);
    // El id de la conversación y el origen; nada de la persona.
    this.log.log(`conversación=${conversacionId} etiqueta=${ETIQUETA_DATOS_MINIMOS} origen=${origen} intento=${intentos} (delta enviado)`);
    if (primera) {
      try {
        await this.auditor.registrar({
          cuentaId,
          actorId: null,
          accion: ACCION_PUESTA,
          recurso: persona.tipo,
          recursoId: persona.id,
          solicitudId: randomUUID(),
          despues: { chatwootConversacionId: conversacionId, origen },
        });
      } catch (error) {
        // La etiqueta ya va en camino: no se repite por un fallo de la auditoría (solo se pierde la memoria tras reiniciar).
        this.log.warn(`No se pudo registrar ${ACCION_PUESTA} de la conversación ${conversacionId}: ${(error as Error).message.slice(0, 160)}`);
      }
    }
    return 'puesta';
  }

  /** Lo ya puesto según la auditoría, una vez por proceso. Si falla, lanza: sin esa memoria no se escribe. */
  private async cargarEscritas(cuentaId: string): Promise<void> {
    if (this.escritasCargadas) return;
    const filas = await this.db.query<{ id: string | null }>(
      `SELECT DISTINCT despues->>'chatwootConversacionId' AS id FROM auditoria WHERE cuenta_id = $1 AND accion = $2`,
      [cuentaId, ACCION_PUESTA],
    );
    for (const f of filas.rows) {
      const id = Number(f.id);
      if (Number.isSafeInteger(id) && id > 0) this.escritas.add(id);
    }
    this.escritasCargadas = true;
  }

  /**
   * Leads activos (`sqlLeadActivo`: ni convertidos ni perdidos) y clientes (sin demo) con los cuatro campos guardados. El celular, el de contacto (061) o el
   * de la identidad (`telefono_cifrado`, NOT NULL), se elige después (`completa`, LLENAR-IA-9NOV). Lo que falta ya se
   * descarta aquí, sin descifrar nada; la validación va después.
   */
  private async personas(cuentaId: string): Promise<FilaPersona[]> {
    const r = await this.db.query<FilaPersona>(
      `SELECT 'lead' AS tipo, l.id::text AS id, l.telefono_hash, l.nombres_cifrado, l.primer_apellido_cifrado, l.tipo_documento,
              l.documento_cifrado, l.telefono_cifrado, l.celular_contacto_cifrado, NULL::text[] AS leads, NULL::text[] AS hashes
       FROM leads l
       WHERE l.cuenta_id = $1 AND l.cliente_id IS NULL AND ${sqlLeadActivo('l')} AND NOT l.es_demo
         AND l.nombres_cifrado IS NOT NULL AND l.primer_apellido_cifrado IS NOT NULL AND l.tipo_documento IS NOT NULL AND l.documento_cifrado IS NOT NULL
       UNION ALL
       SELECT 'cliente', p.id::text, p.telefono_hash, p.nombres_cifrado, p.primer_apellido_cifrado, p.tipo_documento,
              p.documento_cifrado, p.telefono_cifrado, p.celular_contacto_cifrado,
              array_agg(l.id::text) FILTER (WHERE l.id IS NOT NULL), array_agg(l.telefono_hash::text) FILTER (WHERE l.id IS NOT NULL)
       FROM clientes p LEFT JOIN leads l ON l.cliente_id = p.id AND l.cuenta_id = p.cuenta_id
       WHERE p.cuenta_id = $1 AND NOT p.es_demo AND p.tipo_documento IS NOT NULL AND p.documento_cifrado IS NOT NULL
       GROUP BY p.id`,
      [cuentaId],
    );
    return r.rows;
  }

  /** Descifra solo lo necesario y aplica la regla de la ficha. Lo que no se puede descifrar no cuenta (y se avisa una vez). */
  private completa(fila: FilaPersona): boolean {
    let valores: ValoresDatosMinimos;
    try {
      valores = {
        nombres: this.cifrador.abrir(fila.nombres_cifrado),
        primer_apellido: this.cifrador.abrir(fila.primer_apellido_cifrado),
        tipo_documento: fila.tipo_documento,
        documento: this.cifrador.abrir(fila.documento_cifrado),
        // LLENAR-IA-9NOV, H2: el que muestra la ficha; nunca `chatwoot:<id>`.
        celular: celularMostrado(this.cifrador.abrir(fila.celular_contacto_cifrado), this.cifrador.descifrar(fila.telefono_cifrado)).valor,
      };
    } catch {
      this.avisar(`descifrar:${fila.tipo}:${fila.id}`, `No se pudieron descifrar los datos del ${fila.tipo} ${fila.id}: no cuenta para «${ETIQUETA_DATOS_MINIMOS}».`);
      return false;
    }
    return datosMinimosCompletos(valores);
  }

  private avisar(clave: string, mensaje: string): void {
    if (this.avisados.has(clave)) return;
    this.avisados.add(clave);
    this.log.warn(mensaje);
  }

  private resuelto(clave: string): void {
    this.avisados.delete(clave);
  }
}

function nada(estado: ResultadoDatosMinimos['estado']): ResultadoDatosMinimos {
  return { estado, completas: 0, invalidas: 0, sinConversacion: 0, yaLaTiene: 0, yaPuesta: 0, escrituras: 0, pendientes: 0, rendidas: 0, aplazadas: 0, fallidas: 0 };
}

function agregar(mapa: Map<string, ConversacionDerivada[]>, clave: string, c: ConversacionDerivada): void {
  const lista = mapa.get(clave);
  if (lista) lista.push(c);
  else mapa.set(clave, [c]);
}
