import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  DIAS_PROMOCION_TERMINADA_BUSCAR,
  INTENTOS_CODIGO_PROMOCION_DIA,
  PEDIDA_PROMOCION_MAX,
  PREFIJO_HUELLA_CODIGO_PROMOCION,
  alcanceEnPalabras,
  codigosEnDescripcion,
  descripcionNombraCodigo,
  descripcionSinCodigos,
  elegibilidadPromocion,
  esCodigoPromocion,
  estadoPromocion,
  fechaBogota,
  normalizarCodigoPromocion,
  porQueNoLeAplica,
  serviciosDelAlcance,
  promocionEnLaNota,
  promocionQueNombra,
  validarEntradaPromocion,
  type AlcancePromocion,
  type ConfiguracionPromociones,
  type EntradaPromocion,
  type ListaPromociones,
  type MencionPromocion,
  type PersonaPromocion,
  type PersonasPromocion,
  type ServicioDePromocion,
  type PromocionParaAgente,
  type PromocionVista,
  type PublicoPromocion,
  type RespuestaPromocionNoAplica,
  type RespuestaPromocionesAgente,
  type RespuestaValidarCodigoPromocion,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';

/** Lo mínimo para leer: `BaseDatos`, o PGlite en pruebas. */
type Consultable = Pick<BaseDatos, 'query'>;

/** Cuántas promociones vigentes van al asistente como mucho (las que terminan antes, primero). */
export const MAX_PROMOCIONES_AGENTE = 12;

/** Una promoción tal como está en la base, con su alcance y sin resolver contra el catálogo. */
interface FilaPromocion {
  id: string;
  alcance: AlcancePromocion;
  publico: PublicoPromocion;
  mencion: MencionPromocion;
  servicio_id: string | null;
  servicio_ids: string[] | null;
  categorias: string[] | null;
  inicio: string;
  fin: string;
  descripcion: string;
  habilitada: boolean;
  actualizado_en: Date | string;
  codigo_cifrado: string | null;
  codigo_huella: string | null;
  /** un borrador de la carga, por confirmar hasta que alguien lo enciende. */
  por_confirmar?: boolean;
}

const COLUMNAS_PROMOCION = `pr.id, pr.alcance, pr.publico, pr.mencion, pr.servicio_id, pr.categorias,
        (SELECT array_agg(pp.servicio_id::text ORDER BY pp.servicio_id) FROM promociones_servicios pp WHERE pp.promocion_id = pr.id) AS servicio_ids,
        pr.inicio::text AS inicio, pr.fin::text AS fin, pr.descripcion, pr.habilitada, pr.actualizado_en, pr.codigo_cifrado, pr.codigo_huella, pr.por_confirmar`;

/** Lo que `elegibilidadPromocion` mira de una fila. Pura. */
function elegible(f: FilaPromocion) {
  return {
    alcance: f.alcance,
    servicioId: f.servicio_id,
    servicioIds: f.servicio_ids ?? [],
    categorias: f.categorias ?? [],
    publico: f.publico,
    inicio: f.inicio,
    fin: f.fin,
    habilitada: f.habilitada,
  };
}

/**
 * El catálogo de la cuenta como lo necesita la elegibilidad: id, nombre, categoría y si está activo. Los de
 * demostración no entran: no son la oferta del negocio.
 */
export async function catalogoDePromociones(db: Consultable, cuentaId: string): Promise<ServicioDePromocion[]> {
  const r = await db.query<{ id: string; nombre: string; categoria: string; activo: boolean }>(
    `SELECT id, nombre, categoria, activo FROM servicios WHERE cuenta_id = $1 AND NOT es_demo ORDER BY nombre`,
    [cuentaId],
  );
  return r.rows;
}

/** Lo que se guarda de una promoción para comparar al editar (con la huella del código, nunca el código). */
type Guardada = EntradaPromocion & { huella: string | null };

/** el cifrado del código, su huella para comparar y la del agente. Las pruebas lo arman con claves de prueba. */
export interface CodigosPromocion {
  cifrador: Pick<Cifrador, 'cifrar' | 'descifrar'>;
  sellador: Pick<SelladorBusqueda, 'hash'>;
  /** `AGENTE_TOKEN_SERVICIO`: la clave de la huella que recibe el agente. Sin él, el agente no recibe huellas. */
  tokenAgente: string | null;
}

/** La huella del código con la que se compara (HMAC con `HMAC_CLAVE`, por cuenta). Pura salvo el sellador. */
export function huellaCodigo(sellador: Pick<SelladorBusqueda, 'hash'>, cuentaId: string, codigo: string): string {
  return sellador.hash(`promocion-codigo:${cuentaId}:${normalizarCodigoPromocion(codigo)}`);
}

/** La huella del código para el agente (`PREFIJO_HUELLA_CODIGO_PROMOCION` del contrato). Pura. */
export function huellaCodigoAgente(token: string, ref: string, normalizado: string): string {
  return createHmac('sha256', token).update(`${PREFIJO_HUELLA_CODIGO_PROMOCION}${ref}:${normalizado}`).digest('hex');
}

const iguales = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Una promoción que le aplica a alguien hoy: su fila y su alcance ya resuelto (los servicios activos). */
interface Aplicable {
  fila: FilaPromocion;
  servicios: string[];
  /** A qué aplica, en palabras (con un solo servicio, su nombre). */
  etiqueta: string;
}

/**
 * las promociones de la cuenta que le aplican HOY a esa persona, con `elegibilidadPromocion` (la única regla:
 * interruptor, fechas, servicios activos del alcance y público contra la persona). `persona` `null`: nadie en
 * particular, o sea solo las de «todas las personas». La consulta solo adelanta el filtro de interruptor y fechas; quien
 * decide es la función. Las que terminan antes, primero. Pura salvo la base.
 */
async function aplicables(db: Consultable, cuentaId: string, hoy: string, persona: PersonaPromocion): Promise<Aplicable[]> {
  const filas = await db.query<FilaPromocion>(
    `SELECT ${COLUMNAS_PROMOCION}
       FROM promociones pr
      WHERE pr.cuenta_id = $1 AND pr.habilitada AND pr.inicio <= $2::date AND pr.fin >= $2::date`,
    [cuentaId, hoy],
  );
  if (!filas.rows.length) return [];
  const catalogo = await catalogoDePromociones(db, cuentaId);
  const salida: Aplicable[] = [];
  for (const fila of filas.rows) {
    const e = elegibilidadPromocion(elegible(fila), persona, hoy, catalogo);
    if (e.elegible) salida.push({ fila, servicios: e.servicios, etiqueta: alcanceEnPalabras(elegible(fila), e.servicios) });
  }
  return salida.sort((a, b) => a.fila.fin.localeCompare(b.fila.fin) || a.etiqueta.localeCompare(b.etiqueta, 'es') || a.fila.id.localeCompare(b.fila.id));
}

/**
 * Las promociones encendidas y vigentes el día `hoy` (zona del negocio) PARA TODA LA CUENTA, como antes de la 114: solo las de
 * «todas las personas» y de un solo servicio (activo y que no sea de demostración), con su nombre de hoy. Es lo que
 * leen `/interno/agente/promociones` (un agente anterior a nunca recibe una promoción con público ni una sin
 * servicio) y la ficha del contacto. Pura salvo la base.
 */
export async function promocionesVigentes(db: Consultable, cuentaId: string, hoy: string, codigos?: CodigosPromocion): Promise<PromocionParaAgente[]> {
  const todas = await aplicables(db, cuentaId, hoy, null);
  return todas
    .filter(a => a.fila.alcance === 'servicio')
    .slice(0, MAX_PROMOCIONES_AGENTE)
    .map(a => paraElAgente(a, codigos, false));
}

/**
 * las promociones que le aplican hoy a ESA persona (la ruta del agente por persona), con el alcance resuelto. Las
 * que le llegan por ser quien es (su público no es «todas las personas») van marcadas `personal`; cuál es el público no se
 * manda. Pura salvo la base.
 */
export async function promocionesParaPersona(db: Consultable, cuentaId: string, hoy: string, persona: NonNullable<PersonaPromocion>, codigos?: CodigosPromocion): Promise<PromocionParaAgente[]> {
  const todas = await aplicables(db, cuentaId, hoy, persona);
  return todas.slice(0, MAX_PROMOCIONES_AGENTE).map(a => paraElAgente(a, codigos, true));
}

/**
 * una promoción vigente como la recibe el agente. Con código (el del campo o uno que nombra la descripción), la
 * descripción va con el código tapado, `requiereCodigo` y, con el token del agente, la huella de cada código para que el
 * agente no lo deje salir en su respuesta. El código nunca va. Sin `codigos` (la ficha del contacto), el del campo no se
 * descifra: solo se tapa lo que nombra la descripción. (`conAlcance`, la ruta por persona): además el alcance y sus
 * servicios, y `personal` si su público no es «todas las personas».
 */
function paraElAgente(a: Aplicable, codigos: CodigosPromocion | undefined, conAlcance: boolean): PromocionParaAgente {
  const f = a.fila;
  const delCampo = f.codigo_cifrado && codigos ? codigos.cifrador.descifrar(f.codigo_cifrado) : null;
  const tapada = descripcionSinCodigos(f.descripcion, delCampo);
  const requiereCodigo = Boolean(f.codigo_huella) || tapada.codigos.length > 0;
  const base: PromocionParaAgente = {
    servicio: a.etiqueta,
    inicio: f.inicio,
    fin: f.fin,
    descripcion: tapada.descripcion,
    ref: f.id,
    ...(conAlcance
      ? {
          alcance: f.alcance,
          servicios: a.servicios,
          ...(f.alcance === 'categorias' ? { categorias: f.categorias ?? [] } : {}),
          ...(f.publico !== 'todos' ? { personal: true } : {}),
          ...(f.mencion === 'puede_ofrecer' ? { ofrecer: true } : {}),
        }
      : {}),
  };
  if (!requiereCodigo) return base;
  const token = codigos?.tokenAgente;
  return {
    ...base,
    requiereCodigo: true,
    ...(token && tapada.codigos.length ? { huellasCodigo: tapada.codigos.map(n => ({ largo: n.length, huella: huellaCodigoAgente(token, f.id, n) })) } : {}),
  };
}

/**
 * Módulo «Promociones». Ver con `promociones:ver`; crear, editar, encender, apagar y borrar con
 * `promociones:administrar` (Gestión del negocio y Supervisión: `ACCIONES_PROMOCIONES` del contrato). Cada cambio queda
 * en la auditoría con quién lo hizo; al borrar, con lo que tenía (sin el código). El servicio se guarda por su id y su
 * nombre se lee del catálogo (fuente única).
 */
@Injectable()
export class CasosPromociones {
  /** El reloj (las pruebas lo fijan para el borde de medianoche del negocio). */
  reloj: () => Date = () => new Date();

  private readonly codigos: CodigosPromocion;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(Cifrador) cifrador: Pick<Cifrador, 'cifrar' | 'descifrar'>,
    @Inject(SelladorBusqueda) sellador: Pick<SelladorBusqueda, 'hash'>,
    @Inject(Configuracion) configuracion: Pick<Configuracion, 'agenteTokenServicio'>,
  ) {
    this.codigos = { cifrador, sellador, tokenAgente: configuracion.agenteTokenServicio };
  }

  /**
   * La lista (`promociones:ver`).: sin el código y con la descripción tapada; la configuración (quien administra)
   * la trae con el código en claro para editarlo.
   */
  async listar(contexto: Contexto, enClaro = false): Promise<ListaPromociones> {
    const cuentaId = exigirCuenta(contexto);
    const hoy = fechaBogota(this.reloj());
    const filas = await this.db.query<FilaPromocion>(`SELECT ${COLUMNAS_PROMOCION} FROM promociones pr WHERE pr.cuenta_id = $1`, [cuentaId]);
    const catalogo = await catalogoDePromociones(this.db, cuentaId);
    const items = filas.rows.map(f => this.vista(f, hoy, enClaro, catalogo));
    items.sort((a, b) => b.fin.localeCompare(a.fin) || a.servicio.localeCompare(b.servicio, 'es') || a.id.localeCompare(b.id));
    return { hoy, items };
  }

  /**
   * Para el formulario: la lista y los servicios activos del catálogo (id, nombre y categoría, sin precios).:
   * las categorías que tienen algún servicio activo y cuántas personas hay hoy de cada público («A quién le aparece hoy»).
   */
  async configuracion(contexto: Contexto): Promise<ConfiguracionPromociones> {
    const cuentaId = exigirCuenta(contexto);
    const lista = await this.listar(contexto, true);
    const servicios = (await catalogoDePromociones(this.db, cuentaId)).filter(p => p.activo).map(p => ({ id: p.id, nombre: p.nombre, categoria: p.categoria }));
    const categorias = [...new Set(servicios.map(p => p.categoria.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    return { ...lista, servicios, categorias, personas: await this.personas(cuentaId) };
  }

  /**
   * cuántas personas hay hoy en el CRM de cada público. Cliente: quien está en «Clientes». Nueva: un lead que no
   * se convirtió en cliente ni comparte teléfono con una (la misma regla con la que `contexto` identifica a quien escribe:
   * por el hash del teléfono, primero cliente y luego lead).
   */
  async personas(cuentaId: string): Promise<PersonasPromocion> {
    const r = await this.db.query<{ clientes: number; nuevas: number }>(
      `SELECT (SELECT count(*)::int FROM clientes WHERE cuenta_id = $1 AND NOT es_demo) AS clientes,
              (SELECT count(*)::int FROM leads l
                WHERE l.cuenta_id = $1 AND l.cliente_id IS NULL AND NOT l.es_demo
                  AND NOT EXISTS (SELECT 1 FROM clientes p WHERE p.cuenta_id = l.cuenta_id AND p.telefono_hash = l.telefono_hash)) AS nuevas`,
      [cuentaId],
    );
    return { clientes: r.rows[0]?.clientes ?? 0, nuevas: r.rows[0]?.nuevas ?? 0 };
  }

  /**
   * quién es, para las promociones, la persona que `contexto` identificó en este turno. El agente manda su tipo y
   * su id; aquí se vuelve a leer del CRM y no se le cree nada más: es cliente quien está en «Clientes», o el lead que se
   * convirtió en cliente o comparte teléfono (su hash) con una. Lo que la persona diga en el chat («soy cliente») no
   * entra en ningún momento. Alguien que no se encuentra cuenta como nueva.
   */
  async personaDe(cuentaId: string, persona: { tipo: 'cliente' | 'lead'; id: string }): Promise<'cliente' | 'nueva'> {
    if (persona.tipo === 'cliente') {
      const r = await this.db.query(`SELECT 1 FROM clientes WHERE id = $1 AND cuenta_id = $2`, [persona.id, cuentaId]);
      return r.rows.length ? 'cliente' : 'nueva';
    }
    const r = await this.db.query<{ es: boolean }>(
      `SELECT (l.cliente_id IS NOT NULL
               OR EXISTS (SELECT 1 FROM clientes p WHERE p.cuenta_id = l.cuenta_id AND p.telefono_hash = l.telefono_hash)) AS es
         FROM leads l WHERE l.id = $1 AND l.cuenta_id = $2`,
      [persona.id, cuentaId],
    );
    return r.rows[0]?.es ? 'cliente' : 'nueva';
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<PromocionVista> {
    const cuentaId = exigirCuenta(contexto);
    const entrada = validar(cuerpo);
    await this.exigirAlcance(cuentaId, entrada, null);
    const id = randomUUID();
    const codigo = this.sellarCodigo(cuentaId, entrada.codigo ?? null);
    await this.db.query(
      `INSERT INTO promociones (id, cuenta_id, servicio_id, descripcion, inicio, fin, habilitada, codigo_cifrado, codigo_huella, alcance, publico, categorias, mencion)
       VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8, $9, $10, $11, $12::text[], $13)`,
      [id, cuentaId, entrada.servicioId, entrada.descripcion, entrada.inicio, entrada.fin, entrada.habilitada, codigo.cifrado, codigo.huella, entrada.alcance, entrada.publico, entrada.categorias, entrada.mencion],
    );
    await this.fijarServiciosDeLaPromocion(id, entrada.servicioIds);
    await this.registrar(contexto, cuentaId, 'promocion_creada', id, null, { ...entrada, huella: codigo.huella });
    return this.una(cuentaId, id);
  }

  async editar(contexto: Contexto, id: string, cuerpo: unknown): Promise<PromocionVista> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.guardada(cuentaId, id);
    const entrada = validar(cuerpo);
    await this.exigirAlcance(cuentaId, entrada, antes);
    // sin `codigo` en el cuerpo, queda el que había; con `null` o vacío, se quita.
    const cambiaCodigo = entrada.codigo !== undefined;
    const codigo = cambiaCodigo ? this.sellarCodigo(cuentaId, entrada.codigo ?? null) : null;
    await this.db.query(
      `UPDATE promociones SET servicio_id = $3, descripcion = $4, inicio = $5::date, fin = $6::date, habilitada = $7,
              codigo_cifrado = CASE WHEN $8::boolean THEN $9 ELSE codigo_cifrado END,
              codigo_huella = CASE WHEN $8::boolean THEN $10 ELSE codigo_huella END,
              alcance = $11, publico = $12, categorias = $13::text[], mencion = $14,
              por_confirmar = por_confirmar AND NOT $7::boolean,
              actualizado_en = now()
        WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId, entrada.servicioId, entrada.descripcion, entrada.inicio, entrada.fin, entrada.habilitada, cambiaCodigo, codigo?.cifrado ?? null, codigo?.huella ?? null, entrada.alcance, entrada.publico, entrada.categorias, entrada.mencion],
    );
    await this.fijarServiciosDeLaPromocion(id, entrada.servicioIds);
    const huellaDespues = cambiaCodigo ? (codigo?.huella ?? null) : antes.huella;
    const soloInterruptor =
      huellaDespues === antes.huella &&
      antes.habilitada !== entrada.habilitada &&
      antes.alcance === entrada.alcance &&
      antes.publico === entrada.publico &&
      antes.mencion === entrada.mencion &&
      mismos(antes.servicioIds, entrada.servicioIds) &&
      mismos(antes.categorias, entrada.categorias) &&
      antes.servicioId === entrada.servicioId &&
      antes.inicio === entrada.inicio &&
      antes.fin === entrada.fin &&
      antes.descripcion === entrada.descripcion;
    const accion = soloInterruptor ? (entrada.habilitada ? 'promocion_encendida' : 'promocion_apagada') : 'promocion_editada';
    await this.registrar(contexto, cuentaId, accion, id, antes, { ...entrada, huella: huellaDespues });
    return this.una(cuentaId, id);
  }

  /** El interruptor: `{ habilitada: true | false }`. */
  async cambiarInterruptor(contexto: Contexto, id: string, cuerpo: unknown): Promise<PromocionVista> {
    const cuentaId = exigirCuenta(contexto);
    const habilitada = (cuerpo as { habilitada?: unknown } | null)?.habilitada;
    if (typeof habilitada !== 'boolean') throw new ErrorValidacion('Indica si la promoción queda encendida o apagada.', [{ campo: 'habilitada', mensaje: 'Debe ser sí o no.' }]);
    const antes = await this.guardada(cuentaId, id);
    if (antes.habilitada !== habilitada) {
      // encender un borrador de la carga lo confirma (quien lo enciende lo revisó).
      await this.db.query(`UPDATE promociones SET habilitada = $3, por_confirmar = por_confirmar AND NOT $3::boolean, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, habilitada]);
      await this.registrar(contexto, cuentaId, habilitada ? 'promocion_encendida' : 'promocion_apagada', id, antes, { ...antes, habilitada });
    }
    return this.una(cuentaId, id);
  }

  /**
   * («qué rol puede ver, editar, guardar, borrar»): borra una promoción. Lo pueden hacer los mismos que
   * la crean (`promociones:administrar`). Queda en la auditoría con lo que tenía (sin el código), para saber qué se borró y
   * quién. Desde ese momento el asistente no la conoce.
   */
  async borrar(contexto: Contexto, id: string): Promise<{ id: string; borrada: true }> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.guardada(cuentaId, id);
    await this.db.query(`DELETE FROM promociones WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    const sinCodigo = ({ codigo: _codigo, huella: _huella, ...resto }: Guardada) => resto;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'promocion_borrada',
      recurso: 'promocion',
      recursoId: id,
      antes: { ...sinCodigo(antes), conCodigo: Boolean(antes.huella) },
      despues: null,
      solicitudId: contexto.solicitudId,
    });
    return { id, borrada: true };
  }

  /** Lo que recibe el asistente: solo las encendidas y vigentes hoy en la zona del negocio; nada si el módulo está apagado. */
  async paraAgente(cuentaId: string): Promise<RespuestaPromocionesAgente> {
    const hoy = fechaBogota(this.reloj());
    return { hoy, promociones: await promocionesVigentes(this.db, cuentaId, hoy, this.codigos) };
  }

  /**
   * lo que recibe el asistente para UNA persona (`POST /interno/agente/promociones/persona`): solo las promociones
   * que le aplican hoy a ella. `{ persona: { tipo, id } }`: la persona es la que `contexto` identificó en este
   * turno (hash del teléfono: primero cliente, luego lead) y aquí se vuelve a leer (`personaDe`). Solo lee.
   */
  async paraAgentePersona(cuentaId: string, cuerpo: unknown): Promise<RespuestaPromocionesAgente> {
    const persona = leerPersona((cuerpo as { persona?: unknown } | null)?.persona);
    if (!persona) throw new ErrorValidacion('Falta la persona.', [{ campo: 'persona', mensaje: 'Indica el tipo (cliente o lead) y el id de la persona.' }]);
    const hoy = fechaBogota(this.reloj());
    const tipo = await this.personaDe(cuentaId, persona);
    return { hoy, promociones: await promocionesParaPersona(this.db, cuentaId, hoy, { tipo }, this.codigos) };
  }

  /**
   * Para la nota del equipo (`POST /interno/agente/promociones/no-aplica`): de lo que pidió (`pedida`), cuál promoción de
   * Promociones nombra y por qué no le aplica hoy a esa persona. Busca entre todas las de la cuenta (también apagadas,
   * programadas y las que terminaron hace menos de `DIAS_PROMOCION_TERMINADA_BUSCAR` días; no los borradores de la carga
   * sin revisar). Sin persona, alguien que no está en Clientes. Lo que pidió no se guarda. Solo lee.
   */
  async porQueNoAplica(cuentaId: string, cuerpo: unknown): Promise<RespuestaPromocionNoAplica> {
    const o = (cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? cuerpo : {}) as Record<string, unknown>;
    const pedida = typeof o['pedida'] === 'string' ? o['pedida'].trim().slice(0, PEDIDA_PROMOCION_MAX) : '';
    if (!pedida) throw new ErrorValidacion('Falta lo que pidió.', [{ campo: 'pedida', mensaje: `Lo que pidió (hasta ${PEDIDA_PROMOCION_MAX} caracteres).` }]);
    const quien = leerPersona(o['persona']);
    const persona: NonNullable<PersonaPromocion> = { tipo: quien ? await this.personaDe(cuentaId, quien) : 'nueva' };
    const hoy = fechaBogota(this.reloj());
    const filas = await this.db.query<FilaPromocion>(
      `SELECT ${COLUMNAS_PROMOCION}
         FROM promociones pr
        WHERE pr.cuenta_id = $1 AND NOT pr.por_confirmar AND pr.fin >= $2::date - $3::int
        ORDER BY pr.fin, pr.id
        LIMIT 60`,
      [cuentaId, hoy, DIAS_PROMOCION_TERMINADA_BUSCAR],
    );
    if (!filas.rows.length) return { resultado: 'ninguna' };
    const catalogo = await catalogoDePromociones(this.db, cuentaId);
    // Para buscar por nombre cuentan también los servicios inactivos: ella los nombra igual.
    const todoElCatalogo = catalogo.map(p => ({ ...p, activo: true }));
    const candidatas = filas.rows.map(fila => ({
      fila,
      servicios: serviciosDelAlcance(elegible(fila), todoElCatalogo),
      categorias: fila.categorias ?? [],
      descripcion: descripcionSinCodigos(fila.descripcion, null).descripcion,
    }));
    const nombrada = promocionQueNombra(pedida, candidatas);
    if (!nombrada) return { resultado: 'ninguna' };
    const e = elegibilidadPromocion(elegible(nombrada.fila), persona, hoy, catalogo);
    if (e.elegible || !e.motivo) return { resultado: 'le_aplica' };
    const aQue = alcanceEnPalabras(elegible(nombrada.fila), nombrada.servicios);
    return { resultado: 'no_aplica', promocion: promocionEnLaNota(nombrada.descripcion, aQue), motivo: e.motivo, porque: porQueNoLeAplica(e.motivo, elegible(nombrada.fila)) };
  }

  /**
   * valida el código que escribió la persona en una conversación contra las promociones encendidas y vigentes hoy
   * con código (el del campo, por su huella; sin campo, el que nombra la descripción). Como mucho
   * `INTENTOS_CODIGO_PROMOCION_DIA` fallidos por conversación y día del negocio: el quinto deja la conversación bloqueada y
   * desde ahí no se valida más ese día (tampoco un código bueno). El intento se reserva ANTES de comparar (un UPDATE
   * condicional), así que dos intentos a la vez no pasan del tope. Ni el código ni lo que se escribió se guardan, se
   * registran ni se auditan: la auditoría deja la promoción desbloqueada y el bloqueo, con la conversación.
   */
  async validarCodigo(cuentaId: string, cuerpo: unknown): Promise<RespuestaValidarCodigoPromocion> {
    const o = (cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? cuerpo : {}) as Record<string, unknown>;
    const conversacion = typeof o['conversacion'] === 'string' ? o['conversacion'].trim() : '';
    const codigo = typeof o['codigo'] === 'string' ? o['codigo'] : '';
    const servicio = typeof o['servicio'] === 'string' ? o['servicio'].trim().slice(0, 120) : '';
    // quién escribe (sin ella, un agente anterior: solo las promociones para todas las personas).
    const quien = leerPersona(o['persona']);
    const detalles = [
      ...(conversacion && conversacion.length <= 120 ? [] : [{ campo: 'conversacion', mensaje: 'Falta la conversación (hasta 120 caracteres).' }]),
      ...(codigo.trim() && codigo.length <= 80 ? [] : [{ campo: 'codigo', mensaje: 'Falta el código (hasta 80 caracteres).' }]),
    ];
    if (detalles.length) throw new ErrorValidacion('Revisa la validación del código.', detalles);
    const hoy = fechaBogota(this.reloj());
    await this.db.query(`DELETE FROM promociones_codigo_intentos WHERE dia < $1::date - 30`, [hoy]);
    await this.db.query(
      `INSERT INTO promociones_codigo_intentos (cuenta_id, conversacion, dia) VALUES ($1, $2, $3::date) ON CONFLICT DO NOTHING`,
      [cuentaId, conversacion, hoy],
    );
    const reservado = await this.db.query<{ fallidos: number }>(
      `UPDATE promociones_codigo_intentos SET fallidos = fallidos + 1, actualizado_en = now()
        WHERE cuenta_id = $1 AND conversacion = $2 AND dia = $3::date AND fallidos < $4
        RETURNING fallidos`,
      [cuentaId, conversacion, hoy, INTENTOS_CODIGO_PROMOCION_DIA],
    );
    const fallidos = reservado.rows[0]?.fallidos;
    if (fallidos === undefined) return { resultado: 'bloqueado' };

    const normalizado = normalizarCodigoPromocion(codigo);
    const persona: PersonaPromocion = quien ? { tipo: await this.personaDe(cuentaId, quien) } : null;
    const encontrada = esCodigoPromocion(normalizado) ? await this.promocionDelCodigo(cuentaId, hoy, normalizado, servicio, persona) : null;
    if (encontrada) {
      await this.db.query(
        `UPDATE promociones_codigo_intentos SET fallidos = fallidos - 1, validados = validados + 1, actualizado_en = now()
          WHERE cuenta_id = $1 AND conversacion = $2 AND dia = $3::date`,
        [cuentaId, conversacion, hoy],
      );
      await this.auditor.registrar({
        cuentaId, actorId: null, accion: 'promocion_codigo_validado', recurso: 'promocion', recursoId: encontrada.fila.id,
        antes: null, despues: { conversacion }, solicitudId: randomUUID(),
      });
      return { resultado: 'valido', promocion: paraElAgente(encontrada, this.codigos, persona !== null) };
    }
    if (fallidos >= INTENTOS_CODIGO_PROMOCION_DIA) {
      await this.auditor.registrar({
        cuentaId, actorId: null, accion: 'promocion_codigo_bloqueado', recurso: 'promocion', recursoId: null,
        antes: null, despues: { conversacion, dia: hoy, fallidos }, solicitudId: randomUUID(),
      });
      return { resultado: 'bloqueado' };
    }
    return { resultado: 'invalido', intentosRestantes: INTENTOS_CODIGO_PROMOCION_DIA - fallidos };
  }

  /**
   * La promoción vigente hoy que desbloquea ese código (normalizado): primero la del servicio dicho.: solo entre
   * las que le aplican a esa persona (sin persona, las de todas las personas y de un solo servicio, como antes).
   */
  private async promocionDelCodigo(cuentaId: string, hoy: string, normalizado: string, servicio: string, persona: PersonaPromocion): Promise<Aplicable | null> {
    const huella = huellaCodigo(this.codigos.sellador, cuentaId, normalizado);
    const candidatas = (await aplicables(this.db, cuentaId, hoy, persona)).filter(a => persona !== null || a.fila.alcance === 'servicio').slice(0, MAX_PROMOCIONES_AGENTE);
    const coinciden = candidatas.filter(a =>
      a.fila.codigo_huella ? iguales(a.fila.codigo_huella, huella) : codigosEnDescripcion(a.fila.descripcion).includes(normalizado),
    );
    const buscado = servicio.toLowerCase();
    return coinciden.find(a => buscado && a.servicios.some(n => n.toLowerCase().includes(buscado))) ?? coinciden[0] ?? null;
  }

  /** el código cifrado y su huella (los dos `null` sin código). */
  private sellarCodigo(cuentaId: string, codigo: string | null): { cifrado: string | null; huella: string | null } {
    if (!codigo) return { cifrado: null, huella: null };
    return { cifrado: this.codigos.cifrador.cifrar(codigo), huella: huellaCodigo(this.codigos.sellador, cuentaId, codigo) };
  }

  /**
   * lo elegido existe en el catálogo de la cuenta. Un servicio (o cada uno de varios) que se elige ahora tiene
   * que estar activo; el que ya estaba en la promoción puede seguir aunque hoy esté inactivo (como antes de la 114). Una
   * categoría tiene que ser de algún servicio del catálogo.
   */
  private async exigirAlcance(cuentaId: string, entrada: EntradaPromocion, antes: Guardada | null): Promise<void> {
    const no = (campo: string, mensaje: string) => new ErrorValidacion('Revisa la promoción.', [{ campo, mensaje }]);
    const catalogo = await catalogoDePromociones(this.db, cuentaId);
    const porId = new Map(catalogo.map(p => [p.id.toLowerCase(), p]));
    if (entrada.alcance === 'servicio') {
      const p = porId.get(entrada.servicioId ?? '');
      if (!p) throw no('servicioId', 'Elige un servicio del catálogo.');
      if (!p.activo && entrada.servicioId !== antes?.servicioId) throw no('servicioId', 'Ese servicio está inactivo en el catálogo.');
    } else if (entrada.alcance === 'servicios') {
      const ya = new Set(antes?.servicioIds ?? []);
      for (const id of entrada.servicioIds) {
        const p = porId.get(id);
        if (!p) throw no('servicioIds', 'Elige los servicios del catálogo.');
        if (!p.activo && !ya.has(id)) throw no('servicioIds', `«${p.nombre}» está inactivo en el catálogo.`);
      }
    } else if (entrada.alcance === 'categorias') {
      const existentes = new Set(catalogo.map(p => p.categoria.trim().toLocaleLowerCase('es')));
      const ajena = entrada.categorias.find(c => !existentes.has(c.toLocaleLowerCase('es')));
      if (ajena) throw no('categorias', `«${ajena}» no es una categoría del catálogo.`);
    }
  }

  /** deja en `promociones_servicios` exactamente esos servicios (ninguno si el alcance no es «Varios»). */
  private async fijarServiciosDeLaPromocion(id: string, servicioIds: readonly string[]): Promise<void> {
    await this.db.query(`DELETE FROM promociones_servicios WHERE promocion_id = $1 AND NOT (servicio_id::text = ANY($2::text[]))`, [id, [...servicioIds]]);
    if (!servicioIds.length) return;
    await this.db.query(
      `INSERT INTO promociones_servicios (promocion_id, servicio_id)
       SELECT $1, x::uuid FROM unnest($2::text[]) AS x
       ON CONFLICT DO NOTHING`,
      [id, [...servicioIds]],
    );
  }

  private async guardada(cuentaId: string, id: string): Promise<Guardada> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ErrorNoEncontrado('No encontramos esa promoción.');
    const r = await this.db.query<FilaPromocion>(`SELECT ${COLUMNAS_PROMOCION} FROM promociones pr WHERE pr.id = $1 AND pr.cuenta_id = $2`, [id, cuentaId]);
    const f = r.rows[0];
    if (!f) throw new ErrorNoEncontrado('No encontramos esa promoción.');
    return {
      alcance: f.alcance,
      servicioId: f.servicio_id,
      servicioIds: f.servicio_ids ?? [],
      categorias: f.categorias ?? [],
      publico: f.publico,
      mencion: f.mencion,
      inicio: f.inicio,
      fin: f.fin,
      descripcion: f.descripcion,
      habilitada: f.habilitada,
      huella: f.codigo_huella,
    };
  }

  private async una(cuentaId: string, id: string): Promise<PromocionVista> {
    const hoy = fechaBogota(this.reloj());
    const r = await this.db.query<FilaPromocion>(`SELECT ${COLUMNAS_PROMOCION} FROM promociones pr WHERE pr.id = $1 AND pr.cuenta_id = $2`, [id, cuentaId]);
    const f = r.rows[0];
    if (!f) throw new ErrorNoEncontrado('No encontramos esa promoción.');
    // Solo la usan crear, editar y el interruptor (`promociones:administrar`): con el código en claro.
    return this.vista(f, hoy, true, await catalogoDePromociones(this.db, cuentaId));
  }

  /**
   * La auditoría de crear, editar, encender y apagar.: nunca el código (ni cifrado ni su huella): si tiene código
   * y, al editar, si cambió.
   */
  private async registrar(contexto: Contexto, cuentaId: string, accion: string, id: string, antes: Guardada | null, despues: EntradaPromocion & { huella: string | null }): Promise<void> {
    const sinCodigo = ({ codigo: _codigo, huella: _huella, ...resto }: EntradaPromocion & { huella?: string | null }) => resto;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion,
      recurso: 'promocion',
      recursoId: id,
      antes: antes ? { ...sinCodigo(antes), conCodigo: Boolean(antes.huella) } : null,
      despues: { ...sinCodigo(despues), conCodigo: Boolean(despues.huella), ...(antes ? { codigoCambiado: antes.huella !== despues.huella } : {}) },
      solicitudId: contexto.solicitudId,
    });
  }

  /**
   * Una promoción como la ve el panel.: `conCodigo` si tiene el campo o la descripción nombra un código. `enClaro`
   * (quien administra): con el código y la descripción tal cual; si no, sin el código y con la descripción tapada.
   */
  private vista(f: FilaPromocion, hoy: string, enClaro: boolean, catalogo: readonly ServicioDePromocion[]): PromocionVista {
    const codigo = f.codigo_cifrado ? this.codigos.cifrador.descifrar(f.codigo_cifrado) : null;
    const tapada = descripcionSinCodigos(f.descripcion, codigo);
    const estado = estadoPromocion({ inicio: f.inicio, fin: f.fin, habilitada: f.habilitada }, hoy);
    // el alcance resuelto contra el catálogo de hoy. Con un solo servicio, su nombre aunque esté inactivo.
    const servicios = serviciosDelAlcance(elegible(f), catalogo);
    const unoSolo = f.alcance === 'servicio' ? (catalogo.find(p => p.id === f.servicio_id)?.nombre ?? null) : null;
    return {
      id: f.id,
      alcance: f.alcance,
      publico: f.publico,
      mencion: f.mencion,
      servicioId: f.servicio_id,
      servicioIds: f.servicio_ids ?? [],
      categorias: f.categorias ?? [],
      servicio: alcanceEnPalabras(elegible(f), servicios, unoSolo),
      servicios,
      servicioActivo: servicios.length > 0,
      inicio: f.inicio,
      fin: f.fin,
      descripcion: enClaro ? f.descripcion : tapada.descripcion,
      habilitada: f.habilitada,
      porConfirmar: f.por_confirmar === true,
      estado,
      laConoceElAsistente: estado === 'vigente' && servicios.length > 0,
      actualizadoEn: f.actualizado_en instanceof Date ? f.actualizado_en.toISOString() : String(f.actualizado_en),
      conCodigo: Boolean(codigo) || tapada.codigos.length > 0,
      ...(enClaro ? { codigo } : {}),
      codigoEnDescripcion: codigosEnDescripcion(f.descripcion).length > 0 || Boolean(codigo && descripcionNombraCodigo(f.descripcion, codigo)),
    };
  }
}

const UUID_PERSONA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** la persona que manda el agente (`{ tipo: 'cliente' | 'lead', id }`), o `null` si no tiene esa forma. Pura. */
function leerPersona(crudo: unknown): { tipo: 'cliente' | 'lead'; id: string } | null {
  const o = (crudo && typeof crudo === 'object' && !Array.isArray(crudo) ? crudo : {}) as Record<string, unknown>;
  const tipo = o['tipo'];
  const id = typeof o['id'] === 'string' ? o['id'].trim() : '';
  return (tipo === 'cliente' || tipo === 'lead') && UUID_PERSONA.test(id) ? { tipo, id: id.toLowerCase() } : null;
}

/** ¿Las mismas cosas, sin importar el orden ni las mayúsculas? Pura. */
function mismos(a: readonly string[], b: readonly string[]): boolean {
  const x = [...a].map(v => v.toLowerCase()).sort();
  const y = [...b].map(v => v.toLowerCase()).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function validar(cuerpo: unknown): EntradaPromocion {
  const r = validarEntradaPromocion(cuerpo);
  if (!r.valor) throw new ErrorValidacion('Revisa la promoción.', r.detalles);
  return r.valor;
}
