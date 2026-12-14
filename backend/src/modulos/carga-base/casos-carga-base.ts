import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  etiquetaDeBase,
  etiquetaDeFila,
  fechaBogota,
  MAXIMO_CARACTERES_BASE,
  MAXIMO_ETIQUETAS_BASE,
  MAXIMO_FILAS_BASE,
  MAXIMO_NOTA_FILA,
  MAXIMO_TEXTO_CAMPANA,
  MODOS_CARGA_BASE,
  PREFIJO_NOTA_FILA,
  textoNotaCampana,
  type CargaBaseVista,
  type CifrasCargaBase,
  type CrucesChatwootCargaBase,
  type EstadoCargaBase,
  type ModoCargaBase,
  type OpcionesCargaBase,
  type ResumenCargaBase,
} from '../../comun/contratos';
import { ErrorProveedorSaturado } from '../../integraciones/puertos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { cruzarLista, leerLista, type ListaLeida } from '../supervision/campanas-lista';
import { ErrorChatwootCarga, PUERTO_CHATWOOT_CARGA_BASE, type BandejaCargaBase, type PuertoChatwootCargaBase } from './chatwoot-carga-base';
import {
  elegirConversacion,
  esperaSaturado,
  huellaNota,
  INTENTOS_FILA,
  SEGUNDOS_POR_VUELTA,
  type ConfigCargaBase,
} from './reglas-carga-base';

/**
 * «Cargar base a Chatwoot». Casos de uso: revisar la lista, ponerla en marcha y avanzarla
 * por lotes (lo llama `TrabajoCargaBase`), pausar, reanudar y cancelar.
 *
 * **Por fila** (`procesarFila`), cada paso se guarda antes del siguiente para retomar sin repetir:
 *  1. el contacto por teléfono (E.164) o uno nuevo con el nombre de la lista (un contacto existente no cambia de nombre);
 *  2. la conversación de la línea donde caerá la respuesta (`elegirConversacion`) o una nueva, que toma el modo elegido:
 *     `cerradas` pide `snoozed` (Chatwoot la deja «pending» con el bot en una bandeja con bot, `conversation.rb#
 *     determine_conversation_status`; «pospuesta hasta que responda» en una sin bot) y `abiertas` pide `open` con el
 *     equipo de la línea (en una bandeja con bot nace «pending» igual y se abre con el administrador técnico);
 *  3. las etiquetas `base-<slug>` y la de la fila, como delta (`bulk_actions`, dentro del candado por conversación);
 *  4. la nota PRIVADA de campaña con la marca (`textoNotaCampana`) y, si la fila trae «nota», otra nota privada sin marca;
 *     cada una una sola vez por conversación (`notas_campana_chatwoot`);
 *  5. la fila queda `hecha` y se borran su teléfono, su nombre y su nota cifrados.
 * Una conversación que ya existía (abierta con una asesora, pendiente con el bot…) solo recibe la nota y la etiqueta:
 * ni su estado ni su asignación se tocan.
 *
 * **Los leads** se crean o enlazan al ponerla en marcha, antes de tocar Chatwoot (`cruzarLista`, origen `otro`,
 * `utm_campana` «Base: <nombre>»): así el alta desde Chatwoot los encuentra por el hash y no los abre como
 * «automático» en el pipeline.
 *
 * **Chatwoot saturado** (429, 5xx o sin respuesta): la fila sigue pendiente en el paso en que iba y la carga espera
 * (`Retry-After` o 15 s, 30 s, 60 s… hasta 2 min, guardado en la base para que la otra réplica también espere). Un 401 o
 * 403 (el usuario técnico no es miembro de la bandeja, un token vencido) la pausa con el motivo.
 *
 * **Nunca sale nada hacia la persona**: no se crea ningún mensaje público (ver `chatwoot-carga-base.ts`).
 * **Auditoría y registros**: solo cifras e ids de Chatwoot; nunca un teléfono, un nombre o el texto de una nota.
 */

export const OPCIONES_CARGA_BASE = Symbol('OPCIONES_CARGA_BASE');

/** Lo que la carga necesita del entorno y del reloj (las pruebas lo cambian). */
export interface OpcionesCasosCargaBase {
  config: ConfigCargaBase;
  ahora?: () => Date;
  dormir?: (ms: number) => Promise<void>;
}

/** La foto de Chatwoot que mantiene el CRM (solo lectura). */
export type FotoChatwoot = Pick<SincronizadorChatwoot, 'estado' | 'todas' | 'nombreBandeja' | 'filtroBandejas'>;

export const FOTO_CHATWOOT_CARGA_BASE = Symbol('FOTO_CHATWOOT_CARGA_BASE');

interface FilaCarga {
  carga_id: string;
  linea: number;
  telefono_hash: string;
  telefono_cifrado: string | null;
  nombre_cifrado: string | null;
  nota_cifrada: string | null;
  etiqueta: string | null;
  estado: string;
  contacto_id: string | null;
  contacto_creado: boolean;
  conversacion_id: string | null;
  conversacion: 'creada' | 'existente' | null;
  abierta: boolean;
  intentos: number;
}

interface CargaFila {
  id: string;
  cuenta_id: string;
  nombre: string;
  etiqueta: string;
  bandeja: string;
  modo: ModoCargaBase;
  equipo: string | null;
  campana_nombre: string | null;
  campana_fecha: string | null;
  campana_texto: string | null;
  nota_campana: string | null;
  estado: EstadoCargaBase;
  espera: string | null;
  espera_hasta: Date | string | null;
  saturada_veces: number;
  ritmo_por_minuto: string | number | null;
  creada_por: string | null;
  creada_en: Date | string;
  terminada_en: Date | string | null;
}

export interface ResultadoAvance {
  procesadas: number;
  terminada: boolean;
  saturada: boolean;
  /** Ms que pidió esperar Chatwoot (o la espera creciente), si se saturó. */
  esperaMs: number | null;
}

const ES_VIOLACION_UNICA = (error: unknown) => (error as { code?: string } | null)?.code === '23505';
const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIJO_UTM_BASE = 'Base: ';

function objeto(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}
const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

@Injectable()
export class CasosCargaBase {
  private readonly log = new Logger('CargaBase');
  private readonly ahora: () => Date;
  private readonly dormir: (ms: number) => Promise<void>;
  /** Por proceso: la bandeja leída de Chatwoot y las etiquetas ya aseguradas en el catálogo, por carga. */
  private readonly bandejas = new Map<string, BandejaCargaBase>();
  private readonly etiquetasListas = new Set<string>();

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query' | 'transaccion'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'cifrar' | 'descifrar'>,
    @Inject(SelladorBusqueda) private readonly sellador: Pick<SelladorBusqueda, 'hash'>,
    @Inject(PUERTO_CHATWOOT_CARGA_BASE) private readonly chatwoot: PuertoChatwootCargaBase,
    @Inject(OPCIONES_CARGA_BASE) private readonly opciones: OpcionesCasosCargaBase,
    @Optional() @Inject(FOTO_CHATWOOT_CARGA_BASE) private readonly foto: FotoChatwoot | null = null,
  ) {
    this.ahora = opciones.ahora ?? (() => new Date());
    this.dormir = opciones.dormir ?? (ms => new Promise(listo => setTimeout(listo, ms)));
  }

  get config(): ConfigCargaBase {
    return this.opciones.config;
  }

  //****  Opciones y revisión (no escriben nada)  ****//

  opcionesDeCarga(): OpcionesCargaBase {
    const c = this.config;
    return {
      configurada: c.encendida,
      motivo: c.motivo,
      lineas: c.bandejas.map((bandeja, i) => ({
        bandeja,
        nombre: this.nombreBandeja(bandeja),
        porDefecto: i === 0,
        equipo: c.equipos[bandeja] ?? null,
      })),
      maximoFilas: MAXIMO_FILAS_BASE,
      maximoTextoCampana: MAXIMO_TEXTO_CAMPANA,
      porMinuto: c.porMinuto,
      conFotoChatwoot: this.foto?.estado().disponible === true,
    };
  }

  private nombreBandeja(bandeja: string): string {
    try {
      return this.foto?.nombreBandeja(Number(bandeja)) ?? `Línea ${bandeja}`;
    } catch {
      return `Línea ${bandeja}`;
    }
  }

  private bandejaDe(valor: unknown): string {
    const c = this.config;
    const pedida = typeof valor === 'string' && valor.trim() ? valor.trim() : c.bandejas[0];
    if (!pedida || !c.bandejas.includes(pedida)) {
      throw new ErrorValidacion('Esa línea no se puede elegir.', [
        { campo: 'bandeja', mensaje: `Elige una de las líneas configuradas (${c.bandejas.join(', ') || 'ninguna'}).` },
      ]);
    }
    return pedida;
  }

  private leer(contenido: unknown): ListaLeida {
    return leerLista(contenido, { maximoFilas: MAXIMO_FILAS_BASE, maximoCaracteres: MAXIMO_CARACTERES_BASE, extras: true });
  }

  /** Cruce con la foto de Chatwoot del CRM (sin pedir nada a Chatwoot). */
  private cruces(lista: ListaLeida, bandeja: string): CrucesChatwootCargaBase {
    const vacio = { conDato: false, conChatAbierto: 0, conAsesora: 0, soloResueltos: 0, sinChat: 0 };
    if (!this.foto) return vacio;
    const estado = this.foto.estado();
    const filtro = this.foto.filtroBandejas();
    if (!estado.disponible || (filtro && !filtro.has(Number(bandeja)))) return vacio;
    const porHash = new Map<string, { abierta: boolean; asesora: boolean }>();
    for (const c of this.foto.todas()) {
      if (String(c.bandejaId) !== bandeja || !c.identidadHash) continue;
      const previo = porHash.get(c.identidadHash) ?? { abierta: false, asesora: false };
      if (c.estado !== 'resolved') {
        previo.abierta = true;
        if (c.asignadaA !== null) previo.asesora = true;
      }
      porHash.set(c.identidadHash, previo);
    }
    const r = { ...vacio, conDato: true };
    for (const fila of lista.validas) {
      const x = porHash.get(this.sellador.hash(fila.telefono));
      if (!x) r.sinChat += 1;
      else if (x.abierta) {
        r.conChatAbierto += 1;
        if (x.asesora) r.conAsesora += 1;
      } else r.soloResueltos += 1;
    }
    return r;
  }

  private etiquetasDe(lista: ListaLeida): { etiquetas: string[]; invalidas: number } {
    const etiquetas = new Set<string>();
    let invalidas = 0;
    for (const f of lista.validas) {
      if (!f.etiqueta) continue;
      const e = etiquetaDeFila(f.etiqueta);
      if (e) etiquetas.add(e);
      else invalidas += 1;
    }
    return { etiquetas: [...etiquetas].sort(), invalidas };
  }

  /** `POST /api/carga-base/revisar`: el resumen de la lista y su cruce con el CRM y con la foto de Chatwoot. No guarda nada. */
  async revisar(contexto: Contexto, cuerpo: unknown): Promise<ResumenCargaBase> {
    const cuentaId = exigirCuenta(contexto);
    const entrada = objeto(cuerpo);
    const bandeja = this.bandejaDe(entrada['bandeja']);
    const lista = this.leer(entrada['contenido']);
    const { resumen } = await cruzarLista({ db: this.db, cifrador: this.cifrador, sellador: this.sellador }, cuentaId, lista, { crear: false, etiqueta: '' });
    const chatwoot = this.cruces(lista, bandeja);
    const { etiquetas, invalidas } = this.etiquetasDe(lista);
    return {
      lista: resumen,
      chatwoot,
      chatsNuevos: chatwoot.conDato ? Math.max(0, resumen.validas - chatwoot.conChatAbierto) : null,
      etiquetas,
      etiquetasInvalidas: invalidas,
      conNota: lista.validas.filter(f => f.nota).length,
      bandeja,
    };
  }

  //****  Poner en marcha  ****//

  /** `POST /api/carga-base`: crea o enlaza los leads, guarda la carga y sus filas (cifradas) y la deja en marcha. */
  async iniciar(contexto: Contexto, cuerpo: unknown): Promise<CargaBaseVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!this.config.encendida) throw new ErrorReglaNegocio(this.config.motivo ?? 'La carga a Chatwoot está apagada.');
    const entrada = objeto(cuerpo);
    const nombre = typeof entrada['nombre'] === 'string' ? entrada['nombre'].replace(/\s+/g, ' ').trim() : '';
    if (nombre.length < 3 || nombre.length > 120) {
      throw new ErrorValidacion('Ponle un nombre a la base.', [{ campo: 'nombre', mensaje: 'Entre 3 y 120 caracteres (p. ej. «Temporada Alta noviembre»).' }]);
    }
    const etiqueta = etiquetaDeBase(nombre);
    if (!etiqueta) throw new ErrorValidacion('El nombre no da una etiqueta.', [{ campo: 'nombre', mensaje: 'Usa letras o números en el nombre.' }]);
    const bandeja = this.bandejaDe(entrada['bandeja']);
    const modo = (entrada['modo'] ?? 'cerradas') as ModoCargaBase;
    if (!MODOS_CARGA_BASE.includes(modo)) throw new ErrorValidacion('Modo no válido.', [{ campo: 'modo', mensaje: '«cerradas» o «abiertas».' }]);

    const campana = entrada['campana'] === null || entrada['campana'] === undefined ? null : objeto(entrada['campana']);
    const textoCampana = campana && typeof campana['texto'] === 'string' ? campana['texto'].trim() : '';
    if (campana && textoCampana.length > MAXIMO_TEXTO_CAMPANA) {
      throw new ErrorValidacion('El mensaje de la campaña es muy largo.', [{ campo: 'campana.texto', mensaje: `Hasta ${MAXIMO_TEXTO_CAMPANA} caracteres.` }]);
    }
    const campanaNombre = textoCampana ? (typeof campana?.['nombre'] === 'string' && campana['nombre'].trim() ? campana['nombre'].trim().slice(0, 120) : nombre) : null;
    const campanaFecha = textoCampana
      ? typeof campana?.['fecha'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(campana['fecha'].trim())
        ? campana['fecha'].trim()
        : fechaBogota(this.ahora())
      : null;
    const notaCampana = textoCampana ? textoNotaCampana(campanaNombre!, campanaFecha!, textoCampana) : null;

    const lista = this.leer(entrada['contenido']);
    if (lista.validas.length === 0) {
      throw new ErrorValidacion('La lista no tiene ningún celular colombiano válido.', [{ campo: 'contenido', mensaje: 'Revisa la columna del teléfono.' }]);
    }
    const { etiquetas } = this.etiquetasDe(lista);
    if (etiquetas.length > MAXIMO_ETIQUETAS_BASE) {
      throw new ErrorValidacion('Demasiadas etiquetas distintas.', [{ campo: 'contenido', mensaje: `Hasta ${MAXIMO_ETIQUETAS_BASE} distintas en la columna «etiqueta» (hay ${etiquetas.length}).` }]);
    }
    const abierta = await this.db.query<{ id: string }>(`SELECT id FROM cargas_base_chatwoot WHERE cuenta_id = $1 AND estado IN ('en_curso', 'pausada') LIMIT 1`, [cuentaId]);
    if (abierta.rows[0]) throw new ErrorConflicto('Ya hay una carga en marcha o pausada: espera a que termine, o cancélala, antes de subir otra.');

    const id = randomUUID();
    const equipo = modo === 'abiertas' ? this.config.equipos[bandeja] ?? null : null;
    let leadsCreados = 0;
    let filasGuardadas = 0;
    try {
      await this.db.transaccion(async cliente => {
        const cruce = await cruzarLista({ db: cliente, cifrador: this.cifrador, sellador: this.sellador }, cuentaId, lista, { crear: true, etiqueta: `${PREFIJO_UTM_BASE}${nombre}` });
        leadsCreados = cruce.resumen.creados;
        await cliente.query(
          `INSERT INTO cargas_base_chatwoot (id, cuenta_id, nombre, etiqueta, bandeja, modo, equipo, campana_nombre, campana_fecha, campana_texto, nota_campana, creada_por, creada_en)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [id, cuentaId, nombre, etiqueta, bandeja, modo, equipo, campanaNombre, campanaFecha, textoCampana || null, notaCampana, contexto.actor.id, this.ahora()],
        );
        const persona = new Map(cruce.personas.map(p => [p.linea, p]));
        // Solo las filas con persona en el CRM (las de demostración quedan fuera, como en la lista de campañas).
        const filas = lista.validas.filter(f => persona.has(f.linea));
        for (let i = 0; i < filas.length; i += 500) {
          const tramo = filas.slice(i, i + 500);
          const valores: unknown[] = [];
          const marcas = tramo.map((f, j) => {
            const p = persona.get(f.linea)!;
            const nota = (f.nota ?? '').slice(0, MAXIMO_NOTA_FILA);
            valores.push(
              f.linea,
              this.sellador.hash(f.telefono),
              this.cifrador.cifrar(f.telefono),
              f.nombre ? this.cifrador.cifrar(f.nombre) : null,
              nota ? this.cifrador.cifrar(nota) : null,
              etiquetaDeFila(f.etiqueta),
              p.tipo === 'lead' ? p.id : null,
              p.tipo === 'cliente' ? p.id : null,
              p.nueva,
            );
            const b = j * 9;
            return `($1, $2, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11})`;
          });
          await cliente.query(
            `INSERT INTO cargas_base_filas (carga_id, cuenta_id, linea, telefono_hash, telefono_cifrado, nombre_cifrado, nota_cifrada, etiqueta, lead_id, cliente_id, lead_creado)
             VALUES ${marcas.join(', ')}`,
            [id, cuentaId, ...valores],
          );
        }
        filasGuardadas = filas.length;
      });
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay una carga en marcha o pausada: espera a que termine, o cancélala, antes de subir otra.');
      throw error;
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'carga_base_iniciada',
      recurso: 'carga_base',
      recursoId: id,
      despues: {
        bandeja,
        modo,
        conTextoCampana: Boolean(textoCampana),
        filas: lista.filas,
        validas: lista.validas.length,
        invalidas: lista.invalidas.length,
        duplicadas: lista.duplicadas.length,
        enCarga: filasGuardadas,
        leadsCreados,
        etiquetasDeFila: etiquetas.length,
      },
      solicitudId: contexto.solicitudId,
    });
    return this.detalle(contexto, id);
  }

  //****  Ver, pausar, reanudar, cancelar  ****//

  async listar(contexto: Contexto): Promise<{ items: CargaBaseVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const r = await this.db.query<CargaFila>(`SELECT * FROM cargas_base_chatwoot WHERE cuenta_id = $1 ORDER BY creada_en DESC LIMIT 20`, [cuentaId]);
    return { items: await Promise.all(r.rows.map(c => this.vista(c))) };
  }

  async detalle(contexto: Contexto, id: string): Promise<CargaBaseVista> {
    const carga = await this.carga(exigirCuenta(contexto), id);
    return this.vista(carga);
  }

  async pausar(contexto: Contexto, id: string): Promise<CargaBaseVista> {
    return this.cambiarEstado(contexto, id, 'en_curso', 'pausada', 'carga_base_pausada', 'Pausada por una persona del equipo.');
  }

  async reanudar(contexto: Contexto, id: string): Promise<CargaBaseVista> {
    if (!this.config.encendida) throw new ErrorReglaNegocio(this.config.motivo ?? 'La carga a Chatwoot está apagada.');
    return this.cambiarEstado(contexto, id, 'pausada', 'en_curso', 'carga_base_reanudada', null);
  }

  /** Lo que falte no se carga: sus filas quedan «omitidas» y se borran sus datos cifrados. Lo hecho en Chatwoot se queda. */
  async cancelar(contexto: Contexto, id: string): Promise<CargaBaseVista> {
    const cuentaId = exigirCuenta(contexto);
    const carga = await this.carga(cuentaId, id);
    if (carga.estado !== 'en_curso' && carga.estado !== 'pausada') throw new ErrorReglaNegocio('Esa carga ya terminó.');
    await this.db.query(`UPDATE cargas_base_chatwoot SET estado = 'cancelada', terminada_en = $3, espera = NULL WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, this.ahora()]);
    await this.db.query(
      `UPDATE cargas_base_filas SET estado = 'omitida', telefono_cifrado = NULL, nombre_cifrado = NULL, nota_cifrada = NULL WHERE carga_id = $1 AND estado = 'pendiente'`,
      [id],
    );
    const vista = await this.vista(await this.carga(cuentaId, id));
    await this.auditar(cuentaId, contexto.actor.id, contexto.solicitudId, 'carga_base_cancelada', id, vista.cifras);
    return vista;
  }

  private async cambiarEstado(contexto: Contexto, id: string, desde: EstadoCargaBase, hacia: EstadoCargaBase, accion: string, espera: string | null): Promise<CargaBaseVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.carga(cuentaId, id);
    const r = await this.db.query<{ id: string }>(
      `UPDATE cargas_base_chatwoot SET estado = $4, espera = $5, espera_hasta = NULL, saturada_veces = 0, fallos_seguidos = 0
       WHERE id = $1 AND cuenta_id = $2 AND estado = $3 RETURNING id`,
      [id, cuentaId, desde, hacia, espera],
    );
    if (!r.rows[0]) throw new ErrorReglaNegocio(desde === 'en_curso' ? 'Esa carga no está en marcha.' : 'Esa carga no está pausada.');
    const vista = await this.vista(await this.carga(cuentaId, id));
    await this.auditar(cuentaId, contexto.actor.id, contexto.solicitudId, accion, id, vista.cifras);
    return vista;
  }

  private async auditar(cuentaId: string, actorId: string | null, solicitudId: string, accion: string, id: string, cifras: CifrasCargaBase): Promise<void> {
    await this.auditor.registrar({ cuentaId, actorId, accion, recurso: 'carga_base', recursoId: id, despues: { ...cifras }, solicitudId });
  }

  private async carga(cuentaId: string, id: string): Promise<CargaFila> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const r = await this.db.query<CargaFila>(`SELECT * FROM cargas_base_chatwoot WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    if (!r.rows[0]) throw new ErrorNoEncontrado();
    return r.rows[0];
  }

  async cifras(cargaId: string): Promise<CifrasCargaBase> {
    const r = await this.db.query<Record<string, string | number>>(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE estado = 'pendiente') AS pendientes,
              count(*) FILTER (WHERE estado = 'hecha') AS hechas,
              count(*) FILTER (WHERE estado = 'fallida') AS fallidas,
              count(*) FILTER (WHERE contacto_creado) AS contactos_creados,
              count(*) FILTER (WHERE conversacion = 'creada') AS chats_creados,
              count(*) FILTER (WHERE conversacion = 'existente') AS chats_existentes,
              count(*) FILTER (WHERE nota = 'puesta') AS notas,
              count(*) FILTER (WHERE nota = 'repetida') AS notas_repetidas,
              count(*) FILTER (WHERE lead_creado) AS leads_creados
       FROM cargas_base_filas WHERE carga_id = $1`,
      [cargaId],
    );
    const f = r.rows[0] ?? {};
    const n = (k: string) => Number(f[k] ?? 0);
    return {
      total: n('total'),
      pendientes: n('pendientes'),
      hechas: n('hechas'),
      fallidas: n('fallidas'),
      contactosCreados: n('contactos_creados'),
      chatsCreados: n('chats_creados'),
      chatsExistentes: n('chats_existentes'),
      notas: n('notas'),
      notasRepetidas: n('notas_repetidas'),
      leadsCreados: n('leads_creados'),
    };
  }

  private async vista(c: CargaFila): Promise<CargaBaseVista> {
    return {
      id: c.id,
      nombre: c.nombre,
      etiqueta: c.etiqueta,
      bandeja: c.bandeja,
      modo: c.modo,
      campana: c.campana_texto ? { nombre: c.campana_nombre ?? c.nombre, fecha: c.campana_fecha ?? '', texto: c.campana_texto } : null,
      estado: c.estado,
      espera: c.espera,
      cifras: await this.cifras(c.id),
      ritmo: c.ritmo_por_minuto === null ? null : Number(c.ritmo_por_minuto),
      creadaPor: c.creada_por,
      creadaEn: iso(c.creada_en)!,
      terminadaEn: iso(c.terminada_en),
    };
  }

  //****  Avanzar (lo llama el trabajo en segundo plano, con el turno de la carga)  ****//

  /**
   * Un lote de la carga: hasta lo que cabe en {@link SEGUNDOS_POR_VUELTA} al ritmo configurado, con hasta `enParalelo`
   * filas en curso. Nunca lanza por una fila: lo que no sale queda pendiente (saturado) o fallido (con su código).
   */
  async avanzar(cargaId: string): Promise<ResultadoAvance> {
    const nada: ResultadoAvance = { procesadas: 0, terminada: false, saturada: false, esperaMs: null };
    const r = await this.db.query<CargaFila>(`SELECT * FROM cargas_base_chatwoot WHERE id = $1`, [cargaId]);
    const carga = r.rows[0];
    if (!carga || carga.estado !== 'en_curso') return nada;
    const ahora = this.ahora();
    if (carga.espera_hasta && new Date(carga.espera_hasta).getTime() > ahora.getTime()) return nada;

    let bandeja: BandejaCargaBase;
    try {
      bandeja = await this.prepararBandeja(carga);
    } catch (error) {
      return this.trasError(carga, error, 0);
    }

    const { porMinuto, enParalelo } = this.config;
    const tamano = Math.max(1, Math.min(500, Math.round((porMinuto * SEGUNDOS_POR_VUELTA) / 60)));
    const filas = (
      await this.db.query<FilaCarga>(`SELECT * FROM cargas_base_filas WHERE carga_id = $1 AND estado = 'pendiente' ORDER BY linea LIMIT $2`, [cargaId, tamano])
    ).rows;
    if (filas.length === 0) return this.terminar(carga);

    const intervalo = 60_000 / porMinuto;
    const inicio = Date.now();
    const limite = inicio + SEGUNDOS_POR_VUELTA * 1000;
    let parar: { error: unknown } | null = null;
    let procesadas = 0;
    const enCurso = new Set<Promise<void>>();
    for (let i = 0; i < filas.length; i += 1) {
      if (parar || Date.now() > limite) break;
      while (enCurso.size >= enParalelo) await Promise.race(enCurso);
      if (parar) break;
      // Las salidas espaciadas por el ritmo (la primera, sin esperar).
      if (i > 0) await this.dormir(intervalo);
      if (parar) break;
      const fila = filas[i]!;
      const trabajo: Promise<void> = this.procesarFila(carga, bandeja, fila)
        .then(() => {
          procesadas += 1;
        })
        .catch(async error => {
          if (error instanceof ErrorProveedorSaturado || (error instanceof ErrorChatwootCarga && (error.estado === 401 || error.estado === 403))) {
            parar ??= { error };
            return;
          }
          await this.falloDeFila(fila, error);
        })
        .finally(() => {
          enCurso.delete(trabajo);
        });
      enCurso.add(trabajo);
    }
    await Promise.all(enCurso);

    const minutos = (Date.now() - inicio) / 60_000;
    if (procesadas > 0 && minutos > 0) {
      await this.db.query(`UPDATE cargas_base_chatwoot SET ritmo_por_minuto = $2 WHERE id = $1`, [cargaId, Math.min(99_999, Math.round((procesadas / minutos) * 10) / 10)]);
    }
    if (parar) return this.trasError(carga, (parar as { error: unknown }).error, procesadas);
    await this.db.query(`UPDATE cargas_base_chatwoot SET saturada_veces = 0, espera = NULL, espera_hasta = NULL WHERE id = $1 AND estado = 'en_curso'`, [cargaId]);
    const quedan = await this.db.query<{ n: string }>(`SELECT count(*) AS n FROM cargas_base_filas WHERE carga_id = $1 AND estado = 'pendiente'`, [cargaId]);
    if (Number(quedan.rows[0]?.n ?? 0) === 0) return { ...(await this.terminar(carga)), procesadas };
    return { procesadas, terminada: false, saturada: false, esperaMs: null };
  }

  /** La bandeja (una vez por proceso) y las etiquetas del catálogo (una vez por carga y proceso). */
  private async prepararBandeja(carga: CargaFila): Promise<BandejaCargaBase> {
    let bandeja = this.bandejas.get(carga.bandeja);
    if (!bandeja) {
      bandeja = await this.chatwoot.bandeja(carga.bandeja);
      this.bandejas.set(carga.bandeja, bandeja);
    }
    if (!this.etiquetasListas.has(carga.id)) {
      const deFilas = await this.db.query<{ etiqueta: string }>(
        `SELECT DISTINCT etiqueta FROM cargas_base_filas WHERE carga_id = $1 AND etiqueta IS NOT NULL ORDER BY etiqueta`,
        [carga.id],
      );
      await this.chatwoot.asegurarEtiqueta(carga.etiqueta, `Base cargada desde el CRM: ${carga.nombre}`.slice(0, 250));
      for (const { etiqueta } of deFilas.rows) await this.chatwoot.asegurarEtiqueta(etiqueta, `Etiqueta de la base «${carga.nombre}»`.slice(0, 250));
      this.etiquetasListas.add(carga.id);
    }
    return bandeja;
  }

  private async trasError(carga: CargaFila, error: unknown, procesadas: number): Promise<ResultadoAvance> {
    if (error instanceof ErrorProveedorSaturado) {
      const veces = carga.saturada_veces + 1;
      const espera = esperaSaturado(veces, error.esperaMs);
      await this.db.query(
        `UPDATE cargas_base_chatwoot SET saturada_veces = $2, espera_hasta = $3, espera = $4 WHERE id = $1 AND estado = 'en_curso'`,
        [carga.id, veces, new Date(this.ahora().getTime() + espera), `Chatwoot pidió esperar: sigue sola en ${Math.ceil(espera / 1000)} s.`],
      );
      this.log.warn(`Carga ${carga.id}: Chatwoot saturado (${String(error.message).slice(0, 120)}); espera ${Math.ceil(espera / 1000)} s.`);
      return { procesadas, terminada: false, saturada: true, esperaMs: espera };
    }
    // Un 401/403 (o la bandeja que no se pudo leer) no se arregla solo: se pausa con el motivo.
    const estado = error instanceof ErrorChatwootCarga ? error.estado : null;
    const motivo =
      estado === 401 || estado === 403
        ? 'Chatwoot no deja escribir al CRM en esa línea: le falta permiso. Cuando lo tenga, vuelve a intentarlo con «Reanudar».'
        : `No pudimos leer la línea ${carga.bandeja} en Chatwoot. Vuelve a intentarlo con «Reanudar».`;
    await this.db.query(`UPDATE cargas_base_chatwoot SET estado = 'pausada', espera = $2 WHERE id = $1 AND estado = 'en_curso'`, [carga.id, motivo]);
    this.log.warn(`Carga ${carga.id} pausada: ${String((error as Error)?.message ?? error).slice(0, 160)}`);
    return { procesadas, terminada: false, saturada: false, esperaMs: null };
  }

  private async terminar(carga: CargaFila): Promise<ResultadoAvance> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE cargas_base_chatwoot SET estado = 'terminada', terminada_en = $2, espera = NULL, espera_hasta = NULL WHERE id = $1 AND estado = 'en_curso' RETURNING id`,
      [carga.id, this.ahora()],
    );
    if (r.rows[0]) {
      const cifras = await this.cifras(carga.id);
      await this.auditor.registrar({ cuentaId: carga.cuenta_id, actorId: null, accion: 'carga_base_terminada', recurso: 'carga_base', recursoId: carga.id, despues: { ...cifras }, solicitudId: randomUUID() });
      this.log.log(`Carga ${carga.id} terminada: ${cifras.hechas} hechas, ${cifras.fallidas} fallidas, ${cifras.chatsCreados} chats creados, ${cifras.notas} notas.`);
    }
    return { procesadas: 0, terminada: true, saturada: false, esperaMs: null };
  }

  private async falloDeFila(fila: FilaCarga, error: unknown): Promise<void> {
    const intentos = fila.intentos + 1;
    const codigo = error instanceof ErrorChatwootCarga ? error.message : `Error del CRM: ${String((error as Error)?.message ?? error).slice(0, 150)}`;
    // Un 4xx de Chatwoot (no 429) no cambia reintentando: falla ya. Lo demás, hasta INTENTOS_FILA.
    const definitivo = error instanceof ErrorChatwootCarga || intentos >= INTENTOS_FILA;
    await this.db.query(
      `UPDATE cargas_base_filas SET intentos = $3, error = $4,
         estado = CASE WHEN $5::boolean THEN 'fallida' ELSE estado END,
         telefono_cifrado = CASE WHEN $5::boolean THEN NULL ELSE telefono_cifrado END,
         nombre_cifrado = CASE WHEN $5::boolean THEN NULL ELSE nombre_cifrado END,
         nota_cifrada = CASE WHEN $5::boolean THEN NULL ELSE nota_cifrada END
       WHERE carga_id = $1 AND linea = $2 AND estado = 'pendiente'`,
      [fila.carga_id, fila.linea, intentos, codigo.slice(0, 200), definitivo],
    );
    this.log.warn(`Carga ${fila.carga_id}, línea ${fila.linea}: ${codigo.slice(0, 160)}${definitivo ? ' (fallida)' : ' (se reintenta)'}`);
  }

  /** Una fila, paso a paso; cada paso guarda lo hecho antes del siguiente. Lanza `ErrorProveedorSaturado` para esperar. */
  private async procesarFila(carga: CargaFila, bandeja: BandejaCargaBase, fila: FilaCarga): Promise<void> {
    if (!fila.telefono_cifrado) throw new Error('la fila no tiene el teléfono (¿ya se borró?)');
    const telefono = this.cifrador.descifrar(fila.telefono_cifrado);
    const nombre = fila.nombre_cifrado ? this.cifrador.descifrar(fila.nombre_cifrado) : '';
    const guardar = (campos: string, valores: unknown[]) =>
      this.db.query(`UPDATE cargas_base_filas SET ${campos} WHERE carga_id = $1 AND linea = $2`, [fila.carga_id, fila.linea, ...valores]);

    // 1 · Contacto.
    let contactoId = fila.contacto_id === null ? null : Number(fila.contacto_id);
    let contactoNuevo = false;
    if (contactoId === null) {
      const encontrado = await this.chatwoot.buscarContacto(telefono);
      if (encontrado) contactoId = encontrado;
      else {
        const creado = await this.chatwoot.crearContacto(telefono, nombre);
        contactoId = creado.id;
        contactoNuevo = creado.creado;
      }
      await guardar('contacto_id = $3, contacto_creado = $4', [contactoId, contactoNuevo]);
    }

    // 2 · Conversación de la línea.
    let conversacionId = fila.conversacion_id === null ? null : Number(fila.conversacion_id);
    let tipo = fila.conversacion;
    if (conversacionId === null) {
      const eleccion = contactoNuevo ? ({ tipo: 'crear' } as const) : elegirConversacion(await this.chatwoot.conversaciones(contactoId), carga.bandeja, bandeja.unaSola);
      if (eleccion.tipo === 'existente') {
        conversacionId = eleccion.conversacion.id;
        tipo = 'existente';
        await guardar(`conversacion_id = $3, conversacion = 'existente'`, [conversacionId]);
      } else {
        const nueva = await this.chatwoot.crearConversacion({
          contactoId,
          bandeja: carga.bandeja,
          telefono,
          estado: carga.modo === 'abiertas' ? 'open' : 'snoozed',
          equipo: carga.modo === 'abiertas' ? carga.equipo : null,
        });
        conversacionId = nueva.id;
        tipo = 'creada';
        // En modo «abiertas», si Chatwoot la dejó «pending» (bandeja con bot) falta abrirla; si no, ya está como se pidió.
        await guardar(`conversacion_id = $3, conversacion = 'creada', abierta = $4`, [conversacionId, carga.modo !== 'abiertas' || nueva.estado === 'open']);
        fila.abierta = carga.modo !== 'abiertas' || nueva.estado === 'open';
      }
    }
    if (tipo === 'creada' && carga.modo === 'abiertas' && !fila.abierta) {
      await this.chatwoot.abrir(conversacionId);
      await guardar('abierta = true', []);
    }

    // 3 · Etiquetas (delta: no quita ninguna de las que tenga).
    await this.chatwoot.sumarEtiquetas(conversacionId, [carga.etiqueta, ...(fila.etiqueta ? [fila.etiqueta] : [])]);

    // 4 · Notas privadas.
    let nota: 'puesta' | 'repetida' | 'sin_texto' = 'sin_texto';
    if (carga.nota_campana && carga.campana_texto) {
      nota = await this.ponerNota(carga, conversacionId, carga.nota_campana, huellaNota('campana', carga.campana_nombre ?? '', carga.campana_texto));
    }
    if (fila.nota_cifrada) {
      const texto = this.cifrador.descifrar(fila.nota_cifrada);
      await this.ponerNota(carga, conversacionId, `${PREFIJO_NOTA_FILA} «${carga.nombre}»: ${texto}`, huellaNota('fila', carga.nombre, texto));
    }

    // 5 · Hecha: se borra lo cifrado.
    await guardar(
      `estado = 'hecha', nota = $3, hecha_en = $4, error = NULL, telefono_cifrado = NULL, nombre_cifrado = NULL, nota_cifrada = NULL`,
      [nota, this.ahora()],
    );
  }

  /**
   * Una nota privada una sola vez por conversación y huella. Si un intento anterior murió entre pedirla y anotarla
   * (`en_curso`), antes de repetirla se mira en los mensajes recientes de la conversación.
   */
  private async ponerNota(carga: CargaFila, conversacionId: number, texto: string, huella: string): Promise<'puesta' | 'repetida'> {
    const nueva = await this.db.query<{ huella: string }>(
      `INSERT INTO notas_campana_chatwoot (cuenta_id, conversacion_id, huella, carga_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (cuenta_id, conversacion_id, huella) DO NOTHING RETURNING huella`,
      [carga.cuenta_id, conversacionId, huella, carga.id],
    );
    if (!nueva.rows[0]) {
      const previa = await this.db.query<{ estado: string }>(
        `SELECT estado FROM notas_campana_chatwoot WHERE cuenta_id = $1 AND conversacion_id = $2 AND huella = $3`,
        [carga.cuenta_id, conversacionId, huella],
      );
      if (previa.rows[0]?.estado === 'puesta') return 'repetida';
      const ya = (await this.chatwoot.mensajesRecientes(conversacionId)).find(m => m.privado && m.texto.trim() === texto.trim());
      if (ya) {
        await this.db.query(
          `UPDATE notas_campana_chatwoot SET estado = 'puesta', mensaje_id = $4 WHERE cuenta_id = $1 AND conversacion_id = $2 AND huella = $3`,
          [carga.cuenta_id, conversacionId, huella, ya.id],
        );
        return 'repetida';
      }
    }
    const mensajeId = await this.chatwoot.notaPrivada(conversacionId, texto);
    await this.db.query(
      `UPDATE notas_campana_chatwoot SET estado = 'puesta', mensaje_id = $4, carga_id = $5 WHERE cuenta_id = $1 AND conversacion_id = $2 AND huella = $3`,
      [carga.cuenta_id, conversacionId, huella, mensajeId, carga.id],
    );
    return 'puesta';
  }
}
