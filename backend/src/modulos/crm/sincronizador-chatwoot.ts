import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { EstadoSincronizacionVista, RedSocial } from '../../comun/contratos';
import {
  type BandejaChatwoot,
  type ConversacionChatwootLeida,
  type InformeLista,
  LectorChatwoot,
  type MensajeChatwootLeido,
} from '../../integraciones/lector-chatwoot';
import { SelladorBusqueda } from '../../nucleo/cifrador';
import { esBandejaQr, rotuloLineaQr } from './bandejas-qr';
import { esLineaOficialAdicional, lineasFijas, rotuloLineaOficial } from './bandejas-oficiales';
import { redDeBandeja, redesDmEncendido } from './bandejas-redes';
import { Configuracion } from '../../nucleo/configuracion';
import {
  acumular,
  autorDe,
  conMetadatos,
  conversacionNueva,
  type ConversacionDerivada,
  identidadDe,
  marcaDe,
} from './conversaciones-derivadas';

/** Cada cuánto se vuelve a mirar Chatwoot si nada falla (`CHATWOOT_SONDEO_SEGUNDOS`, mín. 5). */
const SONDEO_POR_DEFECTO_S = 15;
/** Cada cuánto se relee la lista entera (quita lo borrado, rehace bandejas), como mínimo. */
const PASADA_COMPLETA_MS = 10 * 60_000;
/**
 * La lista entera no ocupa a Chatwoot más de 1/10 del tiempo. Si
 * tardó D (o falló tras D), la siguiente pasada completa espera al menos 10 × D. Hasta 60 s de lista (~3.700
 * conversaciones a 0,4 s por página, medido) la espera sigue en {@link PASADA_COMPLETA_MS}.
 */
const FACTOR_ESPERA_COMPLETA = 10;
/** Margen de la ventana incremental: lo que pudo cambiar mientras corría la pasada anterior. */
const MARGEN_INCREMENTAL_S = 60;
/** Espera tras un fallo: 15 s, 30 s, 60 s… hasta 5 min. Nunca en bucle. */
const ESPERA_MAXIMA_MS = 5 * 60_000;
/** Conversaciones leídas a la vez. */
const EN_PARALELO = 4;
/**
 * una pasada incremental que ve una conversación de una bandeja que no conoce relee las bandejas (un número por
 * QR conectado hace un momento entra sin esperar a la pasada completa), como mucho una vez cada tanto.
 */
const RELEER_BANDEJAS_MS = 60_000;

/**
 * lo que escribió la persona en una conversación, en una pasada,
 * antes de que el texto se descarte (la minimización de
 * `conversaciones-derivadas.ts` sigue igual: aquí no se guarda nada). Lo usa
 * la baja de las campañas por palabra clave (`supervision/campanas-baja.ts`,
 * ). Solo mensajes entrantes, públicos y con texto, nuevos en esta
 * pasada (al arrancar se releen todos: quien escuche tiene que ser
 * idempotente por id de mensaje).
 */
export interface MensajesEntrantes {
  conversacionId: number;
  bandejaId: number;
  /** El mismo hash con el que el CRM busca leads y clientes por teléfono. */
  identidadHash: string | null;
  /** La identidad es un teléfono (WhatsApp) y no `chatwoot:<contacto>` (Instagram, Facebook). */
  porTelefono: boolean;
  /**
   * `en` en ms epoch.: `respondeA` es el id en Chatwoot del mensaje al
   * que responde (una respuesta de botón apunta a su plantilla) y
   * `respondeAExterno`, su wamid; `null` si no responde a nada.
   */
  mensajes: { id: number; en: number; texto: string; respondeA: number | null; respondeAExterno: string | null }[];
}

/**
 * lo que escribieron la persona y las asesoras en una conversación, en una pasada, para
 * buscar «posibles clientes» (`posibles-clientes/registro-posibles-clientes.ts`). Como {@link MensajesEntrantes}, el
 * texto no se guarda aquí; quien escuche solo debe guardar la señal y la fecha, y ser idempotente (al arrancar se releen
 * todos). Solo mensajes con texto, nuevos en esta pasada: los entrantes públicos de la
 * persona y los de una asesora (públicos o notas privadas). Ni los de la IA, ni los de usuarios técnicos, ni plantillas.
 */
export interface MensajesConversacion {
  conversacionId: number;
  bandejaId: number;
  identidadHash: string | null;
  porTelefono: boolean;
  mensajes: { id: number; en: number; texto: string; autor: 'cliente' | 'asesora'; privado: boolean }[];
}

/**
 * Lee Chatwoot y mantiene en memoria lo que el CRM deriva de cada
 * conversación (frente A, demo; decisión en A-estado ).
 *
 * - **Por qué en memoria y no en una tabla:** Chatwoot es la fuente; esto es
 *   una vista derivada que se reconstruye entera al arrancar (≈ 1 llamada por
 *   conversación). No hay migración ni copia persistente de nada de la
 *   cliente. Lo invalidaría pasar de ~2.000 conversaciones o tener varias
 *   réplicas de la API.
 * - **Incremental:** cada {@link SONDEO_POR_DEFECTO_S} s pide solo las
 *   conversaciones actualizadas desde la última pasada (`updated_within`) y,
 *   de cada una, solo los mensajes posteriores al último leído. Cada
 *   {@link PASADA_COMPLETA_MS} relee la lista entera y olvida lo que ya no está.
 * - **Fallos:** se conserva la última foto, se anota el error (sin datos de
 *   clientes) y se reintenta con espera creciente hasta 5 min.
 * - **Idempotente:** los mensajes se cuentan por id; repetir una pasada no
 *   infla nada.
 * - **Pasada completa que falla:** ya no
 *   bloquea la incremental. La siguiente pasada vuelve a ser incremental, y la
 *   completa se reintenta pasado {@link PASADA_COMPLETA_MS} o 10 × lo que tardó
 *   (lo que sea mayor). Antes, una completa que fallaba (p. ej., más de 1.975
 *   conversaciones) se repetía siempre y el CRM dejaba de ver lo nuevo, también
 *   las bajas.
 */
/**
 * cuánto se espera la primera pasada antes de dar la alarma. Después de cada despliegue la primera lectura
 * tarda unos minutos; mientras tanto la pantalla dice «Conectando con Chatwoot…» en neutro. Si pasado este plazo no se
 * leyó nada, o si falla después de haber leído, vale la alarma de siempre.
 */
export const PLAZO_ARRANQUE_LECTURA_MS = 15 * 60_000;

/**
 * ¿la foto de Chatwoot ya sirve para puntuar leads? Hace falta que la primera pasada
 * COMPLETA haya terminado en este proceso (`ultimaSincronizacion`, que solo se pone al acabar una pasada). La primera
 * pasada lee las conversaciones de la más vieja a la más nueva (`created_at_asc`, `lector-chatwoot.ts`): a medio
 * camino la foto tiene las viejas y le faltan las de hoy, y un recálculo en ese momento deja fríos a los leads de hoy
 * (pasó en producción el a las 04:55, a los pocos minutos de desplegar). Sin Chatwoot, o con
 * `CRM_LEER_CHATWOOT=apagado`, no hay nada que esperar. La usan el botón y la simulación del recálculo y el recálculo
 * periódico. Pura.
 */
export function fotoDeChatwootLista(
  estado: Pick<EstadoSincronizacionVista, 'configurado' | 'ultimaSincronizacion'>,
  entorno: NodeJS.ProcessEnv = process.env,
): boolean {
  if ((entorno.CRM_LEER_CHATWOOT ?? '').trim().toLowerCase() === 'apagado') return true;
  return !estado.configurado || estado.ultimaSincronizacion !== null;
}

/** Lo que responde el CRM si se pide recalcular o simular antes de que termine esa primera pasada. */
export const ESPERANDO_FOTO_CHATWOOT =
  'Todavía estamos leyendo las conversaciones de Chatwoot (tarda unos minutos después de una actualización). Vuelve a intentarlo en un momento.';

/** lo que dice la pantalla mientras la lectura arranca (no es una falla). */
export const CONECTANDO_CHATWOOT =
  'Conectando con Chatwoot… tarda unos minutos después de una actualización; las campañas aprobadas salen solas cuando termine.';

@Injectable()
export class SincronizadorChatwoot implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('SincronizadorChatwoot');
  private conversaciones = new Map<number, ConversacionDerivada>();
  private bandejasCuenta: BandejaChatwoot[] = [];
  /** cuándo se leyó la lista de bandejas por última vez (`null`: nunca). */
  private bandejasLeidasEn: number | null = null;
  private tecnicos: Set<number> | null = null;
  private ultimaSincronizacion: number | null = null;
  /** cuándo se programó la primera pasada (`null`: la lectura no arrancó en este proceso). */
  private lecturaDesde: number | null = null;
  private ultimaCompleta: number | null = null;
  /** Último intento de pasada completa, haya salido bien o mal: desde él se cuenta la espera hasta la siguiente. */
  private intentoCompleta: number | null = null;
  /** Espera hasta la siguiente pasada completa: {@link PASADA_COMPLETA_MS} o {@link FACTOR_ESPERA_COMPLETA} × lo que tardó la lista. */
  private esperaCompletaMs = PASADA_COMPLETA_MS;
  private version = 0;
  private error: string | null = null;
  private fallosSeguidos = 0;
  private temporizador: NodeJS.Timeout | null = null;
  private enCurso: Promise<void> | null = null;
  private detenido = false;
  private oyentesCambio: Array<(hashes: ReadonlySet<string>) => void> = [];
  // oyentes de los mensajes entrantes (baja por palabra clave) y si cada conversación es de un teléfono.
  private oyentesEntrantes: Array<(lectura: MensajesEntrantes) => void> = [];
  // oyentes de los mensajes de la persona y de las asesoras («posibles clientes»).
  private oyentesConversacion: Array<(lectura: MensajesConversacion) => void> = [];
  private porTelefono = new Map<number, boolean>();

  constructor(
    private readonly lector: LectorChatwoot,
    private readonly configuracion: Configuracion,
    private readonly sellador: SelladorBusqueda,
  ) {}

  onModuleInit(): void {
    // El worker no atiende HTTP: la vista solo hace falta en el proceso que la sirve.
    if (this.configuracion.modoProceso === 'worker') return;
    if (!this.lector.configurado()) {
      this.log.log('Chatwoot no está configurado: el CRM muestra leads y clientes sin conversaciones.');
      return;
    }
    if ((process.env.CRM_LEER_CHATWOOT ?? '').trim().toLowerCase() === 'apagado') {
      this.log.log('CRM_LEER_CHATWOOT=apagado: no se leen conversaciones de Chatwoot.');
      return;
    }
    this.arrancarLectura();
    this.programar(0);
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  /** Una pasada ahora (o espera la que ya está en curso). Nunca lanza: el error queda en `estado()`. */
  sincronizar(ahora: number = Date.now()): Promise<void> {
    if (this.enCurso) return this.enCurso;
    this.enCurso = this.pasada(ahora).finally(() => {
      this.enCurso = null;
    });
    return this.enCurso;
  }

  /** anota que la lectura arrancó (desde aquí se cuenta el plazo de la primera pasada). */
  arrancarLectura(ahora: number = Date.now()): void {
    this.lecturaDesde = ahora;
  }

  /**
   * ¿la lectura está arrancando? Encendida en este proceso, sin ninguna pasada completa todavía y dentro
   * de {@link PLAZO_ARRANQUE_LECTURA_MS}. Un error de la primera pasada dentro del plazo sigue siendo «conectando» (se
   * reintenta solo); pasado el plazo, o con una pasada ya hecha, no.
   */
  conectando(ahora: number = Date.now()): boolean {
    return this.lecturaDesde !== null && this.ultimaSincronizacion === null && ahora - this.lecturaDesde < PLAZO_ARRANQUE_LECTURA_MS;
  }

  estado(ahora: number = Date.now()): EstadoSincronizacionVista {
    const filtro = this.filtroBandejas();
    return {
      configurado: this.lector.configurado(),
      disponible: this.ultimaSincronizacion !== null && this.error === null,
      conectando: this.conectando(ahora),
      ultimaSincronizacion: this.ultimaSincronizacion ? new Date(this.ultimaSincronizacion).toISOString() : null,
      version: this.version,
      conversaciones: this.conversaciones.size,
      bandejas: this.bandejasCuenta
        .filter(b => !filtro || filtro.has(b.id))
        .map(b => ({ id: b.id, nombre: b.name })),
      error: this.error,
      cuentaChatwoot: this.lector.cuenta(),
    };
  }

  /** Las conversaciones derivadas de las bandejas leídas. */
  todas(): ConversacionDerivada[] {
    return [...this.conversaciones.values()];
  }

  /** CRM-ANUNCIO: una conversación derivada por su número (el `display_id` de Chatwoot), si está en memoria. */
  conversacion(id: number): ConversacionDerivada | undefined {
    return this.conversaciones.get(id);
  }

  /**
   * Avisa a quien se suscriba cuando una pasada trajo cambios reales (P2,
   * el scoring recalcula solo con esto), con el `identidadHash`
   * de cada conversación que cambió (correcciones de la auditoría: así quien
   * escucha puede acotar su trabajo a esos leads y no barrer toda la cuenta).
   * No avisa si la pasada no cambió nada, para no disparar un recálculo por
   * cada sondeo vacío.
   */
  alCambiar(oyente: (hashes: ReadonlySet<string>) => void): void {
    this.oyentesCambio.push(oyente);
  }

  /**
   * avisa con los mensajes que escribió la persona, nuevos en cada
   * pasada (`MensajesEntrantes`). Un oyente que falle no tira la pasada.
   */
  alMensajesEntrantes(oyente: (lectura: MensajesEntrantes) => void): void {
    this.oyentesEntrantes.push(oyente);
  }

  /** avisa con los mensajes de la persona y de las asesoras, nuevos en cada pasada (`MensajesConversacion`). */
  alMensajesConversacion(oyente: (lectura: MensajesConversacion) => void): void {
    this.oyentesConversacion.push(oyente);
  }

  nombreBandeja(id: number): string {
    return this.bandejasCuenta.find(b => b.id === id)?.name ?? `Bandeja ${id}`;
  }

  /**
   * Las bandejas que lee el CRM: `CHATWOOT_BANDEJAS_CRM` («4» o «4,6») y, las de los números por QR que hay en
   * Chatwoot (`bandejasQr`) y, las líneas oficiales adicionales (`bandejasOficiales`). `CHATWOOT_BANDEJAS_CRM`
   * vacía: todas las de la cuenta (`null`).
   */
  filtroBandejas(): Set<number> | null {
    const crudo = (process.env.CHATWOOT_BANDEJAS_CRM ?? '').trim();
    if (!crudo) return null;
    const ids = crudo.split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0);
    // con `CRM_REDES_DM=encendido`, también las de Instagram y Facebook que haya en Chatwoot.
    const redes = redesDmEncendido() ? [...this.bandejasRedes().keys()] : [];
    return ids.length ? new Set([...ids, ...this.bandejasQr(), ...this.bandejasOficiales(), ...redes]) : null;
  }

  /**
   * las bandejas de mensajes directos de Instagram y Facebook de la última lista de Chatwoot, con su red
   * (`crm/bandejas-redes.ts`). Vacío hasta la primera pasada. No dice si entran al CRM (eso es `CRM_REDES_DM`).
   */
  bandejasRedes(): ReadonlyMap<number, RedSocial> {
    const mapa = new Map<number, RedSocial>();
    for (const b of this.bandejasCuenta) {
      const red = redDeBandeja(b);
      if (red) mapa.set(b.id, red);
    }
    return mapa;
  }

  /** la lista de bandejas (id, nombre y canal) de la última pasada, para la pantalla «Instagram y Facebook». */
  bandejasDeLaCuenta(): readonly { id: number; name: string; channel_type?: string | null }[] {
    return this.bandejasCuenta;
  }

  /** las bandejas de Instagram y Facebook con la misma frescura que {@link lineasQrAlDia}. Lanza si Chatwoot no contesta. */
  async bandejasRedesAlDia(ahora: number = Date.now()): Promise<ReadonlyMap<number, RedSocial>> {
    await this.bandejasAlDia(ahora);
    return this.bandejasRedes();
  }

  /**
   * las líneas oficiales adicionales (Cloud API fuera de `CHATWOOT_BANDEJAS_CRM` y `CRM_BANDEJAS_IA`), según la
   * última lista de bandejas de Chatwoot (`crm/bandejas-oficiales.ts`). Vacío hasta la primera pasada.
   */
  bandejasOficiales(): ReadonlySet<number> {
    const fijas = lineasFijas(process.env);
    return new Set(
      this.bandejasCuenta.filter(b => esLineaOficialAdicional({ id: b.id, canal: b.channel_type, proveedor: b.provider }, fijas)).map(b => b.id),
    );
  }

  /** «WhatsApp · <nombre de la bandeja>» si es una línea oficial adicional; si no, `null`. */
  lineaOficial(id: number): string | null {
    const bandeja = this.bandejasCuenta.find(b => b.id === id);
    return bandeja && esLineaOficialAdicional({ id: bandeja.id, canal: bandeja.channel_type, proveedor: bandeja.provider }, lineasFijas(process.env))
      ? rotuloLineaOficial(bandeja.name)
      : null;
  }

  /**
   * el rótulo de una línea que atienden SOLO personas y que entra al CRM sin estar en el `.env` (por QR u
   * oficial adicional); `null` si no lo es. Lo usa la ficha para no ofrecer IA y para enseñar la línea.
   */
  lineaSinIa(id: number): string | null {
    return this.lineaQr(id) ?? this.lineaOficial(id);
  }

  /**
   * las líneas oficiales adicionales para quien no puede equivocarse (el envío a Meta, que nunca sale de una de
   * ellas), con la misma frescura que {@link lineasQrAlDia}. Lanza si Chatwoot no contesta: quien llama reintenta.
   */
  async lineasOficialesAlDia(ahora: number = Date.now()): Promise<ReadonlySet<number>> {
    await this.bandejasAlDia(ahora);
    return this.bandejasOficiales();
  }

  /**
   * las bandejas de los números conectados por QR, según la última lista de bandejas de Chatwoot
   * (`crm/bandejas-qr.ts`). Vacío hasta la primera pasada.
   */
  bandejasQr(): ReadonlySet<number> {
    return new Set(this.bandejasCuenta.filter(b => esBandejaQr({ canal: b.channel_type, webhook: b.webhook_url })).map(b => b.id));
  }

  /** ¿es la bandeja de un número por QR? */
  esBandejaQr(id: number): boolean {
    return this.bandejasQr().has(id);
  }

  /** «WhatsApp QR · <nombre de la bandeja>» si la bandeja es de un número por QR; si no, `null`. */
  lineaQr(id: number): string | null {
    const bandeja = this.bandejasCuenta.find(b => b.id === id);
    return bandeja && esBandejaQr({ canal: bandeja.channel_type, webhook: bandeja.webhook_url }) ? rotuloLineaQr(bandeja.name) : null;
  }

  /**
   * las bandejas por QR para quien no puede equivocarse (el envío a Meta, que nunca sale de una de ellas): la
   * lista de la última pasada si la hay y tiene menos de {@link PASADA_COMPLETA_MS} y, si no (aún sin pasada, o con la
   * lectura de Chatwoot apagada), una lectura de las bandejas ahora. Lanza si Chatwoot no contesta: quien llama
   * reintenta, no supone.
   */
  async lineasQrAlDia(ahora: number = Date.now()): Promise<ReadonlySet<number>> {
    await this.bandejasAlDia(ahora);
    return this.bandejasQr();
  }

  /** La lista de bandejas de la última pasada si tiene menos de {@link PASADA_COMPLETA_MS}; si no, se lee ahora. */
  private async bandejasAlDia(ahora: number): Promise<void> {
    if (this.bandejasLeidasEn === null || ahora - this.bandejasLeidasEn > PASADA_COMPLETA_MS) {
      if (!this.lector.configurado()) return;
      this.bandejasCuenta = await this.lector.bandejas();
      this.bandejasLeidasEn = ahora;
    }
  }

  private programar(esperaMs: number): void {
    if (this.detenido) return;
    if (this.temporizador) clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => {
      void this.sincronizar().then(() => this.programar(this.siguienteEspera()));
    }, esperaMs);
    // Que el sondeo no mantenga vivo el proceso al apagarse.
    this.temporizador.unref?.();
  }

  private siguienteEspera(): number {
    if (this.fallosSeguidos > 0) return Math.min(ESPERA_MAXIMA_MS, 15_000 * 2 ** (this.fallosSeguidos - 1));
    const segundos = Number(process.env.CHATWOOT_SONDEO_SEGUNDOS ?? SONDEO_POR_DEFECTO_S);
    return Math.max(5, Number.isFinite(segundos) ? segundos : SONDEO_POR_DEFECTO_S) * 1000;
  }

  private async pasada(ahora: number): Promise<void> {
    if (!this.lector.configurado()) return;
    const inicio = Date.now();
    let cambios = 0;
    /** `identidadHash` de las conversaciones que cambiaron en esta pasada (P2, correcciones de la auditoría: acota el recálculo automático a los leads afectados). */
    const hashesCambiados = new Set<string>();
    const informe: InformeLista = { paginas: 0 };
    // Una completa que falla no vuelve a intentarse en la pasada siguiente, sino tras su espera; entretanto, incremental.
    const completa =
      this.ultimaSincronizacion === null || this.ultimaCompleta === null || ahora - (this.intentoCompleta ?? this.ultimaCompleta) >= this.esperaCompletaMs;
    if (completa) this.intentoCompleta = ahora;
    try {
      if (this.tecnicos === null) this.tecnicos = await this.usuariosTecnicos();
      if (completa) {
        this.bandejasCuenta = await this.lector.bandejas();
        this.bandejasLeidasEn = ahora;
      }
      const cruda = completa
        ? await this.lector.todasLasConversaciones({ informe })
        : await this.lector.conversacionesActualizadas((ahora - (this.ultimaSincronizacion ?? ahora)) / 1000 + MARGEN_INCREMENTAL_S);
      // una bandeja que no se conocía (p. ej. un número por QR recién conectado): se relee la lista ya.
      const conocidas = new Set(this.bandejasCuenta.map(b => b.id));
      if (!completa && cruda.some(c => !conocidas.has(Number(c.inbox_id))) && ahora - (this.bandejasLeidasEn ?? 0) >= RELEER_BANDEJAS_MS) {
        this.bandejasCuenta = await this.lector.bandejas();
        this.bandejasLeidasEn = ahora;
      }
      const filtro = this.filtroBandejas();
      const leida = cruda.filter(c => !filtro || filtro.has(Number(c.inbox_id)));
      const lista = leida;

      // Las que se quedaron a medias (más mensajes que el tope de una pasada) siguen aunque no hayan cambiado.
      const vistas = new Set(lista.map(c => c.id));
      const pendientes = [...this.conversaciones.values()].filter(d => !d.mensajesCompletos && !vistas.has(d.id)).map(d => d.id);

      const porLeer = lista.filter(c => {
        const previa = this.conversaciones.get(c.id);
        return !previa || previa.marca !== marcaDe(c) || !previa.mensajesCompletos;
      });
      await enParalelo(porLeer, EN_PARALELO, async c => {
        const derivada = await this.leerConversacion(c);
        this.conversaciones.set(c.id, derivada);
        if (derivada.identidadHash) hashesCambiados.add(derivada.identidadHash);
        cambios += 1;
      });
      for (const id of pendientes) {
        const previa = this.conversaciones.get(id);
        if (!previa) continue;
        const { mensajes, completo } = await this.lector.mensajesDespuesDe(id, previa.ultimoMensajeId);
        this.avisarEntrantes(id, previa.bandejaId, previa.identidadHash, this.porTelefono.get(id) ?? false, mensajes, previa.ultimoMensajeId);
        const actualizada = { ...acumular(previa, mensajes, this.tecnicos ?? new Set()), mensajesCompletos: completo };
        this.conversaciones.set(id, actualizada);
        if (actualizada.identidadHash) hashesCambiados.add(actualizada.identidadHash);
        cambios += 1;
      }

      if (completa) {
        for (const id of [...this.conversaciones.keys()]) {
          if (!vistas.has(id)) {
            const borrada = this.conversaciones.get(id);
            if (borrada?.identidadHash) hashesCambiados.add(borrada.identidadHash);
            this.conversaciones.delete(id);
            this.porTelefono.delete(id);
            cambios += 1;
          }
        }
        this.ultimaCompleta = ahora;
      }
      if (cambios > 0 || this.ultimaSincronizacion === null) this.version += 1;
      this.ultimaSincronizacion = ahora;
      this.error = null;
      this.fallosSeguidos = 0;
      if (cambios > 0 || completa) {
        this.log.log(
          `Pasada ${completa ? 'completa' : 'incremental'}: ${lista.length} conversaciones vistas, ${cambios} cambios, ${this.conversaciones.size} en memoria, ${Date.now() - inicio} ms.`,
        );
      }
      if (cambios > 0) this.avisarCambio(hashesCambiados);
    } catch (error) {
      // Lo que sí se leyó antes del fallo ya está en memoria: que el panel lo vea,
      // y que el scoring lo recalcule (la pasada siguiente no lo vuelve a leer).
      if (cambios > 0) this.version += 1;
      if (cambios > 0) this.avisarCambio(hashesCambiados);
      this.fallosSeguidos += 1;
      this.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      this.log.warn(`No se pudo leer Chatwoot (${this.fallosSeguidos} seguidos): ${this.error}`);
    } finally {
      // La espera hasta la siguiente completa, salga bien o mal: así la lista no ocupa a Chatwoot más de 1/10 del tiempo.
      if (completa) this.esperaCompletaMs = Math.max(PASADA_COMPLETA_MS, FACTOR_ESPERA_COMPLETA * (informe.ms ?? 0));
    }
  }

  private async leerConversacion(c: ConversacionChatwootLeida): Promise<ConversacionDerivada> {
    const identidad = identidadDe(c);
    const hash = identidad ? this.sellador.hash(identidad) : null;
    const previa = this.conversaciones.get(c.id);
    const base = conMetadatos(previa ?? conversacionNueva(c, hash), c, hash);
    const { mensajes, completo } = await this.lector.mensajesDespuesDe(c.id, base.ultimoMensajeId);
    // la identidad es un teléfono (no `chatwoot:<contacto>`).
    const esTelefono = identidad !== null && !identidad.startsWith('chatwoot:');
    this.porTelefono.set(c.id, esTelefono);
    this.avisarEntrantes(c.id, c.inbox_id, hash, esTelefono, mensajes, base.ultimoMensajeId);
    return { ...acumular(base, mensajes, this.tecnicos ?? new Set()), mensajesCompletos: completo, marca: marcaDe(c) };
  }

  /**
   * los mensajes entrantes, públicos y con texto posteriores a `desde`, a quien escuche. Nunca lanza.
   */
  private avisarEntrantes(
    conversacionId: number,
    bandejaId: number,
    identidadHash: string | null,
    porTelefono: boolean,
    mensajes: readonly MensajeChatwootLeido[],
    desde: number,
  ): void {
    this.avisarConversacion(conversacionId, bandejaId, identidadHash, porTelefono, mensajes, desde);
    if (this.oyentesEntrantes.length === 0) return;
    const entrantes = mensajes
      .filter(m => m.id > desde && m.message_type === 0 && !m.private && (m.content ?? '').trim() !== '')
      .map(m => ({ id: m.id, en: m.created_at * 1000, texto: m.content ?? '', ...respuestaDe(m) }));
    if (entrantes.length === 0) return;
    for (const oyente of this.oyentesEntrantes) {
      try {
        oyente({ conversacionId, bandejaId, identidadHash, porTelefono, mensajes: entrantes });
      } catch (error) {
        this.log.warn(`Un oyente de mensajes entrantes falló: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** los mensajes de la persona y de las asesoras posteriores a `desde`, a quien escuche. Nunca lanza. */
  private avisarConversacion(
    conversacionId: number,
    bandejaId: number,
    identidadHash: string | null,
    porTelefono: boolean,
    mensajes: readonly MensajeChatwootLeido[],
    desde: number,
  ): void {
    if (this.oyentesConversacion.length === 0) return;
    const tecnicos = this.tecnicos ?? new Set<number>();
    const lista: MensajesConversacion['mensajes'] = [];
    for (const m of mensajes) {
      if (m.id <= desde || (m.content ?? '').trim() === '') continue;
      const autor = autorDe(m, tecnicos);
      if (autor === 'cliente' && m.private) continue;
      if (autor !== 'cliente' && autor !== 'asesora') continue;
      lista.push({ id: m.id, en: m.created_at * 1000, texto: m.content ?? '', autor, privado: m.private === true });
    }
    if (lista.length === 0) return;
    for (const oyente of this.oyentesConversacion) {
      try {
        oyente({ conversacionId, bandejaId, identidadHash, porTelefono, mensajes: lista });
      } catch (error) {
        this.log.warn(`Un oyente de mensajes de la conversación falló: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** Un oyente que falle no debe tirar la pasada ni frenar a los demás oyentes. */
  private avisarCambio(hashes: ReadonlySet<string>): void {
    for (const oyente of this.oyentesCambio) {
      try {
        oyente(hashes);
      } catch (error) {
        this.log.warn(`Un oyente de cambios falló: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /**
   * Usuarios de Chatwoot que no son personas del equipo: el técnico del CRM
   * (dueño de `CHATWOOT_TOKEN_ENVIO`, que manda recordatorios) y los que se
   * digan en `CHATWOOT_USUARIOS_TECNICOS`. Sus mensajes no son «respuestas de
   * una asesora».
   */
  private async usuariosTecnicos(): Promise<Set<number>> {
    const ids = new Set<number>();
    for (const parte of (process.env.CHATWOOT_USUARIOS_TECNICOS ?? '').split(',')) {
      const n = Number(parte.trim());
      if (Number.isInteger(n) && n > 0) ids.add(n);
    }
    const tokenEnvio = (process.env.CHATWOOT_TOKEN_ENVIO ?? '').trim();
    if (tokenEnvio) {
      const id = await this.lector.idDelToken(tokenEnvio).catch(() => null);
      if (id !== null) ids.add(id);
    }
    return ids;
  }
}

/** a qué mensaje responde (`content_attributes` de Chatwoot), con tipos comprobados. */
function respuestaDe(m: MensajeChatwootLeido): { respondeA: number | null; respondeAExterno: string | null } {
  const atributos = m.content_attributes && typeof m.content_attributes === 'object' ? m.content_attributes : null;
  const crudo = atributos?.in_reply_to;
  const numero = typeof crudo === 'number' ? crudo : typeof crudo === 'string' && /^\d+$/.test(crudo) ? Number(crudo) : null;
  const externo = atributos?.in_reply_to_external_id;
  return {
    respondeA: numero !== null && Number.isSafeInteger(numero) && numero > 0 ? numero : null,
    respondeAExterno: typeof externo === 'string' && externo.trim() !== '' ? externo.trim().slice(0, 200) : null,
  };
}

async function enParalelo<T>(items: readonly T[], limite: number, trabajo: (item: T) => Promise<void>): Promise<void> {
  let siguiente = 0;
  const hilos = Array.from({ length: Math.min(limite, items.length) }, async () => {
    while (siguiente < items.length) {
      const item = items[siguiente++] as T;
      await trabajo(item);
    }
  });
  await Promise.all(hilos);
}
