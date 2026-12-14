import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { estadoDelInterruptor, interruptorDelPanelEncendido, modoDelInterruptor } from '../interruptores/estado';
import { LectorChatwoot } from '../../integraciones/lector-chatwoot';
import { BaseDatos } from '../../nucleo/base-datos';
import { SelladorBusqueda } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import { telefonoVerificadoEnWhatsapp, usuarioQrSinNumero, usuarioWhatsapp } from '../chatwoot-botones/ficha-contacto';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { identidadDeContacto } from '../crm/telefono-normalizado';
import { bandejasDelCrm } from '../pipeline-asesoras/pipeline-estandar';
import { ORIGEN_LEAD_QR } from '../crm/bandejas-qr';
import { RepartoLineas } from '../crm/reparto-lineas';
import { idDelCanal, identidadDeRed, nombreDeContactoRed, redDeConversacion, redesDmEncendido } from '../crm/bandejas-redes';
import type { RedSocial } from '../../comun/contratos';
import { CasosAgenteInterno, type OrigenLeadChatwoot, type PersonaIdentificada } from './casos-agente-interno';

/**
 * «El CRM crea la ficha».
 *
 * Hasta hoy el lead solo nacía en el alta del agente (`CasosAgenteInterno.contexto`). Con la IA apagada nadie
 * lo abría: las conversaciones nuevas de una bandeja no entraban al pipeline y la ficha decía «Sin pipeline» (medido el
 * ningún lead nuevo desde las 12:04). Esto lo hace el CRM, sin depender de la IA.
 *
 * **Una reconciliación, no eventos** (el patrón de `pipeline-automatico.ts` y `crm/etiquetas-temperatura.ts`). Cada
 * {@link CADA_MS}, sobre la foto en memoria del `SincronizadorChatwoot` (releída cada 15 s), mira las conversaciones de
 * las bandejas de `CHATWOOT_BANDEJAS_CRM` con teléfono y, solo donde falta algo, lo hace:
 *  - sin cliente ni lead con ese `telefono_hash`: los abre por el MISMO camino del agente
 *    (`CasosAgenteInterno.identificarDesdeChatwoot`: cliente primero, deduplicado por hash, `colocarNuevoLead` en la
 *    primera etapa del pipeline estandarizado, con `origen = 'automatico'`);
 *  - sin el atributo `ficha_crm` (y con `CRM_PANEL_URL`): lo escribe, el mismo enlace que pone el agente, también para
 *    un cliente o un lead que ya existían (los identifica, no crea nada).
 * Latencia: lo que tarde el sincronizador en ver la conversación (≤ 15 s) más esta vuelta (≤ 60 s): menos de 2 min.
 * Una vuelta que falle no pierde nada: la siguiente lo vuelve a mirar (con un tope de intentos, abajo).
 *
 * **Idempotente.** El lead se busca por `telefono_hash` antes de abrirlo y la base lo impide dos veces
 * (`ON CONFLICT (cuenta_id, telefono_hash)`); el enlace escrito se recuerda hasta que el sincronizador lo vea, así que
 * repetir una vuelta no abre ni escribe nada. Tras un reinicio, la foto ya trae el enlace. Cuando la IA se encienda,
 * su `contexto` encuentra el lead por el hash y no lo duplica.
 *
 * **Solo con un teléfono verificable.** El teléfono de un contacto lo puede editar cualquier agente de Chatwoot, así
 * que, como la ficha del panel «Contacto» (auditoría F2-2), solo cuenta si es el `source_id` (wa_id) de un
 * `contact_inbox` de WhatsApp de ese contacto EN la bandeja de la conversación (`telefonoVerificadoEnWhatsapp`, con
 * `contacts#show`). Un contacto de un canal API (una bandeja de pruebas), uno sin teléfono (Instagram, Facebook) o uno
 * cuyo teléfono se cambió a mano no abre nada. Solo bandejas de `CHATWOOT_BANDEJAS_CRM`
 * también la 6); vacía, no se da de alta a nadie.
 *
 * **Qué toca.** Lee Chatwoot (la foto del sincronizador y un `contacts#show` por conversación que lo necesite) y
 * escribe en Chatwoot solo `ficha_crm`. En el CRM guarda lo mismo que el alta del agente (nombre y teléfono cifrados,
 * `telefono_hash`, canal y origen `whatsapp`) y la auditoría `lead_creado` con `origen: 'crm_chatwoot'`. No envía nada a
 * nadie ni dispara acciones (la colocación es `automatico` y las acciones de etapa siguen con `CRM_PIPELINE_ACCIONES`).
 * El registro lleva números de conversación y conteos; nunca nombres ni teléfonos.
 *
 * **Las líneas por QR.** Las bandejas de los números conectados por QR (las reconoce el
 * sincronizador en la lista de bandejas de Chatwoot, `crm/bandejas-qr.ts`) entran siempre, sin tocar
 * `CHATWOOT_BANDEJAS_CRM`: un número que se conecte mañana se da de alta solo. Su lead nace con `utm_origen =
 * 'whatsapp_qr'` (migración 090). El teléfono se verifica con el `identifier` que pone Evolution (`<dígitos>@s.whatsapp.net`)
 * y un `contact_inbox` de esa bandeja (`telefonoVerificadoEnWhatsapp`, opción `lineaQr`). Sin IA y sin Meta: el alta no
 * llama al agente ni encola nada hacia Meta.
 *
 * **Las líneas oficiales adicionales.** Las bandejas Cloud API que no están en `CHATWOOT_BANDEJAS_CRM`
 * ni en `CRM_BANDEJAS_IA` (`crm/bandejas-oficiales.ts`; las conecta el negocio desde «Números oficiales (API de Meta)»)
 * también entran solas. Su lead nace `whatsapp`, con la bandeja en la auditoría; el teléfono se verifica con el wa_id, como
 * en las líneas oficiales.
 *
 * **Instagram y Facebook.** Con `CRM_REDES_DM=encendido`, las bandejas `Channel::Instagram` y
 * `Channel::FacebookPage` de Chatwoot (`crm/bandejas-redes.ts`) también entran. Quien escribe por ahí no trae celular: se
 * identifica por su contacto de Chatwoot (`chatwoot:<id>`, la misma identidad que usa el agente), verificado con un
 * `contact_inbox` de esa bandeja y de ese canal (`idDelCanal`). Su lead nace con canal y origen `instagram` o
 * `facebook`. Si esa persona ya había comentado una publicación y el CRM le abrió un lead por el comentario
 * (`instagram:<id>`), su contacto se une a ese lead (`leads_identidades`) en vez de abrir otro.
 * el canal es el de la CONVERSACIÓN, no solo el de la bandeja. Un mensaje directo de Instagram que
 * entra por la bandeja de una página de Facebook con Instagram vinculado (Chatwoot lo marca `instagram_direct_message`)
 * abre un lead `instagram`; el contacto se sigue verificando con el `contact_inbox` de esa bandeja de Facebook.
 *
 * Lo enciende el negocio en Etiquetas de Chatwoot › En Chatwoot (interruptor `alta_desde_chatwoot`, 195); la variable
 * `CRM_ALTA_DESDE_CHATWOOT` queda de freno (`apagado` lo frena siempre; un valor que no se entiende avisa al arrancar). Corre en el proceso de la API (donde vive el sincronizador), nunca en el worker. La colocación en
 * la primera etapa sigue pidiendo `CRM_PIPELINE_AUTO=encendido` (`EntradaPipelineEstandar`).
 */

export const INTERRUPTOR_ALTA_DESDE_CHATWOOT = 'CRM_ALTA_DESDE_CHATWOOT';

/** Cada cuánto se reconcilia (como el pipeline automático y las etiquetas de temperatura). */
export const CADA_MS = 60_000;
/** Conversaciones que se miran en Chatwoot por vuelta, como mucho; el resto, en la siguiente. */
export const TOPE_POR_VUELTA = 20;
/** Fallos seguidos de una conversación (sin cambiar) antes de dejarla hasta que cambie: nunca se reintenta para siempre. */
export const INTENTOS_MAXIMOS = 3;

export interface ResultadoAlta {
  estado: 'apagado' | 'sin_chatwoot' | 'sin_lectura' | 'sin_bandejas' | 'sin_cuenta' | 'hecha' | 'en_curso';
  /** Conversaciones a las que les faltaba algo (persona o enlace) en esta vuelta. */
  candidatas: number;
  /** Leads abiertos. */
  creados: number;
  /** Leads abiertos y colocados en la primera etapa del pipeline estandarizado. */
  colocados: number;
  /** Cliente o lead que ya existía, identificado (sin abrir nada). */
  identificados: number;
  /** Atributos `ficha_crm` escritos en Chatwoot. */
  fichas: number;
  /** El teléfono no es el de su WhatsApp en la bandeja (canal API, cambiado a mano o sin teléfono en Chatwoot). */
  sinVerificar: number;
  fallidas: number;
  /** Quedaron por el tope: van en la vuelta siguiente. */
  pendientes: number;
}

/** El enlace a la ficha del CRM: la misma ruta que pone el agente (`atributosConversacion` de `agente-ia/src/turnos/decidir.ts`). */
export function enlaceFicha(panelUrl: string, persona: Pick<PersonaIdentificada, 'tipo' | 'id'>): string {
  const pagina = persona.tipo === 'cliente' ? 'clientes' : 'leads';
  return `${panelUrl}/panel/${pagina}?ficha=${encodeURIComponent(persona.id)}`;
}

/** `CRM_PANEL_URL` (la misma variable que lee el agente): http(s), sin barra final; `null` si falta o no es una URL. */
export function panelUrl(entorno: NodeJS.ProcessEnv = process.env): string | null {
  const crudo = (entorno.CRM_PANEL_URL ?? '').trim();
  if (!crudo) return null;
  try {
    const url = new URL(crudo);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function textoDe(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() ? valor.trim() : null;
}

@Injectable()
export class AltaDesdeChatwoot implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AltaDesdeChatwoot');
  private readonly avisados = new Set<string>();
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoAlta> | null = null;
  /** `ficha_crm` escrito y aún no visto en la foto, por conversación: no se reescribe mientras tanto. */
  private readonly escritas = new Map<number, string>();
  /** Conversaciones que no se vuelven a mirar mientras no cambien (`marca` del sincronizador): sin verificar o con fallos de más. */
  private readonly descartadas = new Map<number, string>();
  /** Fallos seguidos por conversación, con la marca en la que fallaron. */
  private readonly fallos = new Map<number, { marca: string; veces: number }>();

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(SelladorBusqueda) private readonly sellador: Pick<SelladorBusqueda, 'hash'>,
    // `bandejasQr`, opcional para los dobles de las pruebas (sin él, ninguna línea por QR).
    @Inject(SincronizadorChatwoot)
    private readonly sincronizador: Pick<SincronizadorChatwoot, 'estado' | 'todas'> & Partial<Pick<SincronizadorChatwoot, 'bandejasQr' | 'bandejasOficiales' | 'bandejasRedes'>>,
    @Inject(LectorChatwoot) private readonly lector: Pick<LectorChatwoot, 'configurado' | 'contacto'>,
    @Inject(AdministracionChatwoot)
    private readonly chatwoot: Pick<AdministracionChatwoot, 'configurada' | 'ponerAtributosConversacion'> & Partial<Pick<AdministracionChatwoot, 'renombrarContacto'>>,
    @Inject(CasosAgenteInterno)
    private readonly agente: Pick<CasosAgenteInterno, 'identificarDesdeChatwoot'> & Partial<Pick<CasosAgenteInterno, 'nombrarSiGenerico' | 'renombrarDesdePerfil'>>,
    // la conversación nueva de una línea registrada va a la asesora que el lead ya tenía. Opcional.
    @Optional() @Inject(RepartoLineas) private readonly reparto?: Pick<RepartoLineas, 'aSuAsesora'> | null,
  ) {}

  onModuleInit(): void {
    // El sincronizador no corre en el worker: sin él no hay conversaciones.
    if (this.configuracion.modoProceso === 'worker') return;
    // Se programa siempre: el negocio la enciende y la apaga en el CRM y cada vuelta lo mira.
    if (modoDelInterruptor('alta_desde_chatwoot') === 'desconocido') {
      this.log.warn(`${INTERRUPTOR_ALTA_DESDE_CHATWOOT} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
    }
    if (estadoDelInterruptor('alta_desde_chatwoot').origen === 'freno') return;
    if (!bandejasDelCrm()) this.log.warn('CHATWOOT_BANDEJAS_CRM está vacía: el CRM no da de alta a nadie hasta que diga qué bandejas.');
    if (!panelUrl()) this.log.warn('Sin CRM_PANEL_URL: el CRM abre los leads pero no escribe el enlace ficha_crm en la conversación.');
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

  /** Una vuelta. Nunca lanza (lo que falle queda en el registro, una vez) ni corren dos a la vez. */
  reconciliar(): Promise<ResultadoAlta> {
    if (this.enCurso) return Promise.resolve(vacio('en_curso'));
    this.enCurso = this.vuelta()
      .catch((error) => {
        this.avisar('inesperado', `La vuelta del alta desde Chatwoot falló: ${(error as Error).message}`);
        return { ...vacio('hecha'), fallidas: 1 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vuelta(): Promise<ResultadoAlta> {
    if (!interruptorDelPanelEncendido('alta_desde_chatwoot')) return vacio('apagado');
    if (!this.lector.configurado() || !this.chatwoot.configurada()) return vacio('sin_chatwoot');
    // Sin una pasada buena del sincronizador no se sabe qué conversación es de quién.
    if (!this.sincronizador.estado().disponible) return vacio('sin_lectura');
    // las de CHATWOOT_BANDEJAS_CRM y las de los números por QR (estas, aunque la variable esté vacía).: y las
    // líneas oficiales adicionales (solo existen con CHATWOOT_BANDEJAS_CRM definida, `crm/bandejas-oficiales.ts`).
    const qr = this.sincronizador.bandejasQr?.() ?? new Set<number>();
    const oficiales = this.sincronizador.bandejasOficiales?.() ?? new Set<number>();
    const base = bandejasDelCrm();
    // las de Instagram y Facebook, solo con `CRM_REDES_DM=encendido`.
    const redes: ReadonlyMap<number, RedSocial> = redesDmEncendido() ? (this.sincronizador.bandejasRedes?.() ?? new Map()) : new Map();
    const filtro = base || qr.size > 0 || redes.size > 0 ? new Set([...(base ?? []), ...qr, ...oficiales, ...redes.keys()]) : null;
    if (!filtro) {
      this.avisar('sin_bandejas', 'CHATWOOT_BANDEJAS_CRM está vacía: no se da de alta a nadie.');
      return vacio('sin_bandejas');
    }
    this.resuelto('sin_bandejas');
    const panel = panelUrl();

    // Las conversaciones de las bandejas del CRM con TELÉFONO (la identidad no es `chatwoot:<contacto>`), lo más reciente
    // primero: la conversación con la que se abre el lead es la más viva.
    const todas = this.sincronizador.todas();
    this.olvidarLasQueYaNoEstan(todas);
    // en una bandeja de Instagram o Facebook, también quien no trae celular (su identidad es su contacto).
    const conTelefono = todas
      .filter(
        (c) =>
          filtro.has(c.bandejaId) &&
          !!c.identidadHash &&
          // también quien no trae teléfono en una línea de WhatsApp (usuario de WhatsApp sin número), y
          // en una línea por QR (número oculto, `@lid`): `atender` lo comprueba con su contacto y lo
          // identifica por `chatwoot:<contacto>`.
          c.contactoId !== null,
      )
      .sort((a, b) => b.ultimaActividad - a.ultimaActividad || b.id - a.id);
    for (const c of conTelefono) if (c.ficha) this.escritas.delete(c.id);
    if (conTelefono.length === 0) return vacio('hecha');

    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const cuentaId = cuenta.rows[0]?.id;
    if (!cuentaId) return vacio('sin_cuenta');
    const hashes = [...new Set(conTelefono.map((c) => c.identidadHash!))];
    const conocidas = new Set(
      (
        await this.db.query<{ telefono_hash: string }>(
          `SELECT telefono_hash FROM clientes WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[])
           UNION SELECT telefono_hash FROM leads WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[])
           UNION SELECT identidad_hash FROM leads_identidades WHERE cuenta_id = $1 AND identidad_hash = ANY($2::text[])`,
          [cuentaId, hashes],
        )
      ).rows.map((f) => f.telefono_hash),
    );

    const candidatas = conTelefono.filter((c) => {
      const sinPersona = !conocidas.has(c.identidadHash!);
      const sinEnlace = panel !== null && c.ficha === null && !this.escritas.has(c.id);
      return (sinPersona || sinEnlace) && this.descartadas.get(c.id) !== c.marca;
    });
    const r: ResultadoAlta = { ...vacio('hecha'), candidatas: candidatas.length };
    let miradas = 0;
    for (const c of candidatas) {
      // Otra conversación de la misma persona ya la abrió en esta vuelta y esta ya tiene su enlace: nada que hacer.
      if (conocidas.has(c.identidadHash!) && (panel === null || c.ficha !== null || this.escritas.has(c.id))) continue;
      if (miradas >= TOPE_POR_VUELTA) {
        r.pendientes += 1;
        continue;
      }
      miradas += 1;
      try {
        const red = redes.get(c.bandejaId);
        const identificada = red ? await this.atenderRed(c, panel, r, red, cuentaId) : await this.atender(c, panel, r, qr.has(c.bandejaId), oficiales.has(c.bandejaId));
        this.fallos.delete(c.id);
        if (identificada) conocidas.add(c.identidadHash!);
      } catch (error) {
        r.fallidas += 1;
        const previo = this.fallos.get(c.id);
        const veces = previo && previo.marca === c.marca ? previo.veces + 1 : 1;
        this.fallos.set(c.id, { marca: c.marca, veces });
        if (veces >= INTENTOS_MAXIMOS) {
          // Se deja hasta que la conversación cambie (un mensaje nuevo, otra etiqueta): nunca en bucle.
          this.descartadas.set(c.id, c.marca);
          this.fallos.delete(c.id);
          this.log.warn(`La conversación ${c.id} falló ${veces} veces seguidas al darla de alta; se deja hasta que cambie: ${(error as Error).message.slice(0, 200)}`);
        } else {
          this.avisar(`fallo:${c.id}`, `No se pudo dar de alta la conversación ${c.id} (intento ${veces} de ${INTENTOS_MAXIMOS}): ${(error as Error).message.slice(0, 200)}`);
        }
      }
    }
    this.registrar(r);
    return r;
  }

  /**
   * Una conversación: verifica el teléfono con `contacts#show`, identifica o abre por el camino del agente y escribe el
   * enlace si falta. `true` si la persona quedó identificada (o abierta). Lanza si Chatwoot o la base fallan (lo cuenta
   * la vuelta).
   */
  private async atender(c: ConversacionDerivada, panel: string | null, r: ResultadoAlta, lineaQr: boolean, lineaOficial = false): Promise<boolean> {
    const contactoId = c.contactoId!;
    const contacto = await this.lector.contacto(contactoId);
    const telefono = textoDe(contacto?.['phone_number']);
    const identidad = telefono ? identidadDeContacto(telefono, contactoId) : null;
    // usuario de WhatsApp sin número (escribe con nombre de usuario): su lead por su contacto de Chatwoot.
    // Si escribe con nombre de usuario y alguien le puso un teléfono a mano, ese teléfono no lo identifica: su contacto sí.
    if (contacto && !lineaQr && usuarioWhatsapp(contacto, contactoId, c.bandejaId) && (!telefono || !telefonoVerificadoEnWhatsapp(contacto, contactoId, telefono, c.bandejaId))) {
      return this.atenderSinTelefono(c, contacto, panel, r);
    }
    // en una línea por QR, quien escribe con el número oculto (`@lid`): su lead por su contacto de Chatwoot,
    // con el origen y la línea de las QR. Cuando aparezca su número, `identificarDesdeChatwoot` lo une a este mismo lead.
    if (contacto && lineaQr && !telefono && usuarioQrSinNumero(contacto, contactoId, c.bandejaId)) {
      return this.atenderSinTelefono(c, contacto, panel, r, { utmOrigen: ORIGEN_LEAD_QR, bandejaId: c.bandejaId }, true);
    }
    if (!contacto || !telefono || !identidad || identidad.startsWith('chatwoot:')) {
      r.sinVerificar += 1;
      this.descartadas.set(c.id, c.marca);
      return false;
    }
    // El teléfono del contacto cambió desde la foto. Cambiar el contacto no cambia la conversación, así que la foto no se
    // relee hasta que la conversación cambie (un mensaje nuevo): hasta entonces no se vuelve a preguntar.
    if (this.sellador.hash(identidad) !== c.identidadHash) {
      this.descartadas.set(c.id, c.marca);
      return false;
    }
    if (!telefonoVerificadoEnWhatsapp(contacto, contactoId, telefono, c.bandejaId, { lineaQr })) {
      r.sinVerificar += 1;
      this.descartadas.set(c.id, c.marca);
      this.log.warn(`Alta desde Chatwoot: el teléfono del contacto ${contactoId} no es el de su WhatsApp en la conversación ${c.id}; no se abre nada.`);
      return false;
    }
    const { cuentaId, persona, colocacion } = await this.agente.identificarDesdeChatwoot({
      telefono,
      chatwootContactoId: String(contactoId),
      nombre: textoDe(contacto['name']),
      chatwootConversacionId: String(c.id),
    },
    // el lead de una línea oficial adicional nace `whatsapp` (como las líneas oficiales) con la bandeja en la auditoría,
    // para que «Quitar número» sepa cuáles nacieron en ella.
    lineaQr ? { utmOrigen: ORIGEN_LEAD_QR, bandejaId: c.bandejaId } : lineaOficial ? { utmOrigen: 'whatsapp', bandejaId: c.bandejaId } : undefined);
    if (persona.nueva) {
      r.creados += 1;
      if (colocacion === 'colocado') r.colocados += 1;
    } else r.identificados += 1;
    if (persona.tipo === 'lead' && !persona.nueva) await this.yaEraLead(c, cuentaId, persona.id, textoDe(contacto['name']), lineaQr || lineaOficial);
    if (panel !== null && c.ficha === null && !this.escritas.has(c.id)) {
      const enlace = enlaceFicha(panel, persona);
      await this.chatwoot.ponerAtributosConversacion(c.id, { ficha_crm: enlace });
      this.escritas.set(c.id, enlace);
      r.fichas += 1;
    }
    return true;
  }

  /**
   * quien ya tenía lead y escribe por otra conversación. El nombre del contacto
   * pasa al lead si el que tenía salió del perfil (`renombrarDesdePerfil`); en una línea registrada (por QR u oficial
   * adicional), la conversación va a la asesora que ya tenía (`RepartoLineas.aSuAsesora`). Ninguno de los dos para el
   * alta: si fallan, lo dice el registro y sigue.
   */
  private async yaEraLead(c: ConversacionDerivada, cuentaId: string, leadId: string, nombre: string | null, lineaRegistrada: boolean): Promise<void> {
    if (nombre && this.agente.renombrarDesdePerfil) {
      await this.agente
        .renombrarDesdePerfil(leadId, nombre, { bandejaId: c.bandejaId, chatwootConversacionId: String(c.id) })
        .catch((e: Error) => this.avisar(`renombrar:${c.id}`, `No se pudo poner el nombre del contacto al lead de la conversación ${c.id}: ${e.message.slice(0, 160)}`));
    }
    if (lineaRegistrada && this.reparto) {
      await this.reparto
        .aSuAsesora(cuentaId, c)
        .catch((e: Error) => this.avisar(`asesora:${c.id}`, `No se pudo dar la conversación ${c.id} a la asesora que ya tenía la persona: ${e.message.slice(0, 160)}`));
    }
  }

  /**
   * el lead de quien escribe por WhatsApp sin número, con la identidad `chatwoot:<contacto>` (como las redes).
   * también el de quien escribe con el número oculto a una línea por QR (`linea` con el origen de las QR y
   * `lineaRegistrada`, para que quien ya tenía lead siga con su asesora, como en `atender`).
   */
  private async atenderSinTelefono(
    c: ConversacionDerivada,
    contacto: Record<string, unknown>,
    panel: string | null,
    r: ResultadoAlta,
    linea: OrigenLeadChatwoot = { utmOrigen: 'whatsapp', bandejaId: c.bandejaId },
    lineaRegistrada = false,
  ): Promise<boolean> {
    const contactoId = c.contactoId!;
    const hecho = await this.agente.identificarDesdeChatwoot(
      { telefono: null, chatwootContactoId: String(contactoId), nombre: textoDe(contacto['name']), chatwootConversacionId: String(c.id) },
      linea,
    );
    const persona = hecho.persona;
    if (persona.nueva) {
      r.creados += 1;
      if (hecho.colocacion === 'colocado') r.colocados += 1;
    } else r.identificados += 1;
    if (lineaRegistrada && persona.tipo === 'lead' && !persona.nueva) await this.yaEraLead(c, hecho.cuentaId, persona.id, textoDe(contacto['name']), true);
    if (panel !== null && c.ficha === null && !this.escritas.has(c.id)) {
      const enlace = enlaceFicha(panel, persona);
      await this.chatwoot.ponerAtributosConversacion(c.id, { ficha_crm: enlace });
      this.escritas.set(c.id, enlace);
      r.fichas += 1;
    }
    return true;
  }

  /**
   * una conversación de Instagram o Facebook. Verifica con `contacts#show` que el contacto es de esa bandeja y de
   * ese canal (`idDelCanal`, con la red de la BANDEJA), une su contacto al lead de su comentario si lo hay, o lo identifica
   * o abre por el camino del agente con el origen de la red por la que escribió (`redDeConversacion`); y escribe
   * el enlace si falta.
   */
  private async atenderRed(c: ConversacionDerivada, panel: string | null, r: ResultadoAlta, redBandeja: RedSocial, cuentaId: string): Promise<boolean> {
    const contactoId = c.contactoId!;
    const contacto = await this.lector.contacto(contactoId);
    const idCanal = idDelCanal(contacto, contactoId, c.bandejaId, redBandeja);
    const red = redDeConversacion(redBandeja, c);
    if (!contacto || !idCanal) {
      r.sinVerificar += 1;
      this.descartadas.set(c.id, c.marca);
      return false;
    }
    // el nombre que se ve (el del perfil o «@usuario»). Si Chatwoot dejó el contacto sin nombre o con «John Doe»,
    // se lo pone, para que las asesoras vean a quién atienden. Si no se puede, sigue sin él (lo dice el registro).
    const { nombre, renombrar } = nombreDeContactoRed(contacto);
    if (renombrar && nombre && this.chatwoot.renombrarContacto) {
      await this.chatwoot.renombrarContacto(contactoId, nombre).catch((e: Error) => this.avisar(`nombre:${contactoId}`, `No se pudo poner el nombre al contacto ${contactoId} en Chatwoot: ${e.message.slice(0, 160)}`));
    }
    // Quien comentó antes de escribir: su lead nació con `instagram:<id>`; el contacto de Chatwoot se une a ese lead.
    const delComentario = await this.db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`, [
      cuentaId,
      this.sellador.hash(identidadDeRed(red, idCanal)),
    ]);
    const previo = delComentario.rows[0]?.id;
    let persona: PersonaIdentificada;
    if (previo) {
      await this.db.query(
        `INSERT INTO leads_identidades (cuenta_id, identidad_hash, lead_id, origen) VALUES ($1, $2, $3, 'comentario') ON CONFLICT DO NOTHING`,
        [cuentaId, this.sellador.hash(`chatwoot:${contactoId}`), previo],
      );
      persona = { tipo: 'lead', id: previo, nueva: false };
      r.identificados += 1;
    } else {
      const hecho = await this.agente.identificarDesdeChatwoot(
        { telefono: null, chatwootContactoId: String(contactoId), nombre, chatwootConversacionId: String(c.id) },
        { utmOrigen: red, bandejaId: c.bandejaId },
      );
      persona = hecho.persona;
      if (persona.nueva) {
        r.creados += 1;
        if (hecho.colocacion === 'colocado') r.colocados += 1;
      } else r.identificados += 1;
    }
    // el lead que nació sin nombre («Contacto de Instagram», «Comentó en Instagram») toma el que ahora se sabe.
    if (persona.tipo === 'lead' && !persona.nueva && nombre && this.agente.nombrarSiGenerico) {
      await this.agente.nombrarSiGenerico(persona.id, nombre).catch(() => false);
    }
    if (panel !== null && c.ficha === null && !this.escritas.has(c.id)) {
      const enlace = enlaceFicha(panel, persona);
      await this.chatwoot.ponerAtributosConversacion(c.id, { ficha_crm: enlace });
      this.escritas.set(c.id, enlace);
      r.fichas += 1;
    }
    return true;
  }

  /** Lo que se recuerda de una conversación que ya no está en la foto (borrada, o fuera de las bandejas), se olvida. */
  private olvidarLasQueYaNoEstan(todas: readonly ConversacionDerivada[]): void {
    const ids = new Set(todas.map((c) => c.id));
    for (const mapa of [this.escritas, this.descartadas, this.fallos] as Map<number, unknown>[]) {
      for (const id of [...mapa.keys()]) if (!ids.has(id)) mapa.delete(id);
    }
  }

  /** Conteos, nunca personas; solo si la vuelta hizo o intentó algo. */
  private registrar(r: ResultadoAlta): void {
    if (r.creados + r.identificados + r.fichas + r.sinVerificar + r.fallidas + r.pendientes === 0) return;
    this.log.log(
      `Alta desde Chatwoot: ${r.creados} leads abiertos (${r.colocados} en la primera etapa), ${r.identificados} identificados, ` +
        `${r.fichas} enlaces ficha_crm, ${r.sinVerificar} sin teléfono verificable, ${r.fallidas} fallos, ${r.pendientes} para la vuelta siguiente.`,
    );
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

function vacio(estado: ResultadoAlta['estado']): ResultadoAlta {
  return { estado, candidatas: 0, creados: 0, colocados: 0, identificados: 0, fichas: 0, sinVerificar: 0, fallidas: 0, pendientes: 0 };
}
