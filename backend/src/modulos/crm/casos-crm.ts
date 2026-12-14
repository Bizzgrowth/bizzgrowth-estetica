import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DocumentoColombia,
  TelefonoColombia,
  ValidadorEditarLead,
  ValidadorLead,
  ValidadorCliente,
  ValidadorClienteParcial,
  ValidadorInteraccion,
  ValidadorServicio,
  type Canal,
  type DatosEdicionLead,
  type DatosFichaLead,
  type EstadoLead,
  type EstadoCliente,
  type InteraccionVista,
  type LeadVista,
  type Lista,
  type ModoComunicacion,
  type ClienteEntrada,
  type ClienteVista,
  type ServicioVista,
  type ResultadoInteraccion,
  type SexoGenero,
  type TipoDocumento,
  type TipoInteraccion,
  CANALES,
  NOMBRE_DATO_PASO_CLIENTE,
  documentoEnmascarado,
  mensajePasoCliente,
  type DatoPasoCliente,
  type OrigenPasoCliente,
  type PasoAClienteVista,
  type ResultadoPasoACliente,
  categoriaVisible,
  claveTexto,
  esServicioAsesoria,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { dependenciasEnPalabras } from '../../nucleo/dependencias-borrado';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion, esViolacionUnica } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { ambitoDeRuta, ambitoClientes, exigirVisible, filtroPropios, idsVisibles, PERMISOS_VER_CLIENTE } from '../../nucleo/ambito-propios';
import { armarPagina, condicionCursor, decodificarCursor } from '../cursor';
import { exigirCuenta, limiteDe } from '../exigir';
import { SincronizadorRespuestasRapidas } from '../respuestas-rapidas/sincronizador-respuestas-rapidas';
import { EntradaPipelineEstandar } from '../pipeline-asesoras/pipeline-estandar';
import { sacarLeadPorConversion } from '../pipeline-asesoras/salida-por-conversion';
import { fijarPrecioAsesoria } from '../modulo-ia/precio-asesoria';
import { minutosMemoriaBusqueda } from './memoria-busqueda';
import { detenerRelojSla } from '../scoring/reloj-sla';
import { CasosTareasContacto, personaDeGestion } from './casos-tareas-contacto';

/** Quién edita un cliente fuera de una sesión del CRM: `actorId` null cuando no es un usuario del CRM. */
export interface QuienEditaCliente {
  cuentaId: string;
  actorId: string | null;
  solicitudId: string;
}

/** quién pasa un lead a cliente. `actorId` null fuera de una sesión del CRM (etapa, script, Chatwoot sin vínculo). */
export interface QuienPasaACliente {
  cuentaId: string;
  actorId: string | null;
  solicitudId: string;
  origen: OrigenPasoCliente;
  /** Para la auditoría, sin datos de la persona (p. ej. el id de Chatwoot de quien lo pulsó, la acción de etapa). */
  detalle?: Record<string, string | number | null>;
}

type EjecutorSql = Pick<BaseDatos, 'query'>;

/** un celular colombiano en E.164 (`+573…`), o `null` (un `chatwoot:<id>`, un fijo, otro país). */
export function celularColombianoDe(valor: string | null | undefined): string | null {
  if (!valor) return null;
  return TelefonoColombia.parse(valor.replace(/[.]/g, ''))?.e164 ?? null;
}

interface FilaLeadPaso {
  id: string;
  telefono_cifrado: string;
  estado: EstadoLead;
  cliente_id: string | null;
  canal: string;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  segundo_apellido_cifrado: string | null;
  tipo_documento: TipoDocumento | null;
  documento_cifrado: string | null;
  celular_contacto_cifrado: string | null;
}

/** De quién es una gestión manual: la ruta lo decide. */
export type SujetoInteraccion = 'lead' | 'cliente';

/**
 * («Llenar con IA» de la ficha de Chatwoot; B2 de la auditoría): lo que se puede llenar en un
 * cliente cuando está vacío, con su columna (las de 001 y 061). Nombres y primer apellido no: en un cliente nunca
 * faltan (NOT NULL).
 */
const COLUMNAS_VACIAS_CLIENTE = {
  segundoApellido: { columna: 'segundo_apellido_cifrado', cifrada: true },
  tipoDocumento: { columna: 'tipo_documento', cifrada: false },
  documento: { columna: 'documento_cifrado', cifrada: true },
  fechaNacimiento: { columna: 'fecha_nacimiento', cifrada: false },
  email: { columna: 'email_cifrado', cifrada: true },
  direccion: { columna: 'direccion_cifrado', cifrada: true },
  // LLENAR-IA-9NOV, H2: el celular que la persona escribió en el chat (061). Nunca `telefono_cifrado`.
  celularContacto: { columna: 'celular_contacto_cifrado', cifrada: true },
} as const;
export type ClaveVaciaCliente = keyof typeof COLUMNAS_VACIAS_CLIENTE;

/** Mensaje del 422 de un celular de contacto que no vale (ficha de Chatwoot y `llenarVaciosClienteDe`). */
export const CELULAR_CONTACTO_INVALIDO = 'Celular no válido: 10 cifras que empiecen por 3 (Colombia) o «+», el indicativo y el número (8 a 15 cifras).';

/**
 * LLENAR-IA-9NOV, H2: el celular de contacto (061), normalizado.: «solo se debe
 * colocar el número», nunca un usuario. Se quitan espacios, guiones, puntos y paréntesis. Vale:
 *  · un celular de Colombia, 10 cifras que empiezan por 3, sin indicativo: «+57 300 123 4567», «57 3001234567» y
 *    «300-123-4567» dan «3001234567». Con «57» delante (con o sin «+»), tiene que ser 57 + 3XXXXXXXXX: «+57 1 234 5678»
 * o «+57300123456» no valen (A6 de la auditoría independiente);
 *  · un número de otro país, con «+» y de 8 a 15 cifras (E.164, sin empezar por 0), que no empiece por 57 ni sea
 *    3XXXXXXXXX: queda «+<cifras>». «+3001234567» es ambiguo (¿un celular de Colombia mal escrito?): no vale.
 * Lo demás (letras, `chatwoot:<id>`, cortos, largos), `null`. Pura. La misma regla para el PATCH de la ficha, para
 * «Llenar con IA» y para `llenarVaciosClienteDe`.
 */
export function celularDeContacto(entrada: string): string | null {
  const limpio = entrada.trim().replace(/[\s.()-]/g, '');
  const conMas = limpio.startsWith('+');
  const digitos = conMas ? limpio.slice(1) : limpio;
  if (!/^\d+$/.test(digitos)) return null;
  if (/^3\d{9}$/.test(digitos)) return conMas ? null : digitos;
  if (digitos.startsWith('57')) return /^573\d{9}$/.test(digitos) ? digitos.slice(2) : null;
  return conMas && /^[1-9]\d{7,14}$/.test(digitos) ? `+${digitos}` : null;
}
const PAREJAS_VACIAS_CLIENTE: readonly (readonly [ClaveVaciaCliente, ClaveVaciaCliente])[] = [
  ['tipoDocumento', 'documento'],
];
const CLAVES_CRM_VACIAS = ['segundoApellido', 'tipoDocumento', 'documento', 'fechaNacimiento', 'email', 'direccion'] as const;

/**
 * B2 (auditoría): de lo que se quiere llenar (`valores`), lo que sigue vacío AHORA (`ahora`, leído con
 * la fila bloqueada). Cada clave, solo si su valor actual es `null`. Una pareja (tipo y número de documento) va junta:
 * su lado vacío se escribe solo si el otro lado sigue como se validó (vacío y también se llena, o con el mismo valor);
 * si alguien cambió la pareja mientras tanto, no se escribe ninguno de los dos. `valores` lleva las dos claves de cada
 * pareja que toca (la que ya estaba guardada, con su valor). Pura.
 */
export function vaciosQueSeEscriben<K extends string>(
  ahora: Readonly<Record<K, string | null>>,
  valores: Readonly<Partial<Record<K, string | null>>>,
  parejas: readonly (readonly [K, K])[],
): K[] {
  const fuera = new Set<K>();
  const sigueIgual = (k: K) => (ahora[k] === null ? valores[k] !== null && valores[k] !== undefined : ahora[k] === valores[k]);
  for (const [a, b] of parejas) {
    if (!(a in valores) && !(b in valores)) continue;
    if (!sigueIgual(a) || !sigueIgual(b)) {
      fuera.add(a);
      fuera.add(b);
    }
  }
  return (Object.keys(valores) as K[]).filter((k) => valores[k] !== null && valores[k] !== undefined && ahora[k] === null && !fuera.has(k));
}

/** Resultados que cuentan como primera respuesta humana para el SLA. */
const RESULTADOS_QUE_RESPONDEN: readonly ResultadoInteraccion[] = ['contesto', 'agendo'];

/** Tope de gestiones que se devuelven en la ficha: es un historial, no un reporte. */
const TOPE_INTERACCIONES = 200;

interface FilaInteraccion {
  id: string;
  lead_id: string | null;
  cliente_id: string | null;
  cita_id: string | null;
  tipo: TipoInteraccion;
  resultado: ResultadoInteraccion;
  nota: string | null;
  creada_por: string | null;
  creada_por_nombre: string | null;
  creado_en: Date;
}

interface FilaCliente {
  id: string;
  nombres_cifrado: string;
  primer_apellido_cifrado: string;
  segundo_apellido_cifrado: string | null;
  tipo_documento: TipoDocumento | null;
  documento_cifrado: string | null;
  telefono_cifrado: string;
  email_cifrado: string | null;
  fecha_nacimiento: string | null;
  sexo_genero: SexoGenero | null;
  direccion_cifrado: string | null;
  canal_origen: Canal;
  notas_comerciales: string | null;
  modo_comunicacion: ModoComunicacion;
  estado: EstadoCliente;
  profesional_preferido_id: string | null;
  /** 183: cuándo se anonimizó (null: no lo está) y los contactos de Chatwoot que faltan por borrar. */
  anonimizada_en: Date | string | null;
  anonimizada_chatwoot_pendiente: (number | string)[] | null;
}

/** 183: un cliente anonimizada no se edita (ni desde el CRM ni desde la ficha de Chatwoot). */
const ANONIMIZADA_NO_SE_EDITA = 'Este cliente está anonimizada: sus datos ya no se pueden editar.';

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Una fila de `leads l` con su asesora (`usuarios u`), la de `SQL_LEAD`. */
interface FilaLead {
  id: string;
  nombre_cifrado: string;
  telefono_cifrado: string;
  canal: Canal;
  estado: EstadoLead;
  cliente_id: string | null;
  notas: string | null;
  utm_origen: string;
  utm_campana: string | null;
  asignado_a: string | null;
  asesora_nombre: string | null;
  servicio_interes_id: string | null;
}

const SQL_LEAD = `l.id, l.nombre_cifrado, l.telefono_cifrado, l.canal, l.estado, l.cliente_id, l.notas, l.utm_origen, l.utm_campana,
       l.asignado_a, u.nombre_completo AS asesora_nombre, l.servicio_interes_id`;

@Injectable()
export class CasosCrm {
  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly sellador: SelladorBusqueda,
    private readonly auditor: Auditor,
    // el lead creado a mano entra en la primera etapa del pipeline estandarizado. Opcional para los dobles.
    @Optional() @Inject(EntradaPipelineEstandar) private readonly entrada?: Pick<EntradaPipelineEstandar, 'colocarLeadManual'> | null,
    // Respuestas rápidas de Chatwoot (184): el nombre y si está activo un servicio salen en sus textos; se piden actualizar. Opcional para los dobles.
    @Optional() @Inject(SincronizadorRespuestasRapidas) private readonly respuestasRapidas?: Pick<SincronizadorRespuestasRapidas, 'solicitar'> | null,
  ) {}

  async listarClientes(
    contexto: Contexto,
    q: unknown,
    limite: unknown,
    cursorCrudo?: unknown,
  ): Promise<Lista<ClienteVista>> {
    const cuentaId = exigirCuenta(contexto);
    const tope = limiteDe(limite);
    const texto = typeof q === 'string' ? q.trim() : '';
    // Ámbito «propios» (`ambito-propios.ts`): con él, solo sus clientes, también al buscar.
    const ambito = await ambitoClientes(this.db, contexto);
    const visibles = async (items: ClienteVista[]): Promise<ClienteVista[]> => {
      if (ambito === 'todos') return items;
      const ven = await idsVisibles(this.db, cuentaId, contexto.actor.id, 'cliente', items.map(p => p.id), ambito);
      return items.filter(p => ven.has(p.id));
    };

    // Búsqueda exacta por teléfono o cédula: el backend resuelve por HMAC y
    // devuelve como mucho una ficha, así que no hay nada que paginar.
    if (texto) {
      const telefono = TelefonoColombia.parse(texto);
      if (telefono) return { items: await visibles(await this.clientesPor('telefono_hash', this.sellador.hash(telefono.e164), cuentaId)), siguienteCursor: null };
      const documento = DocumentoColombia.parse(texto);
      if (documento) return { items: await visibles(await this.clientesPor('documento_hash', this.sellador.hash(documento), cuentaId)), siguienteCursor: null };
    }

    // Búsqueda por nombre: la PII está cifrada, así que hay que descifrar para
    // comparar. No se pagina, porque el cursor no puede saltarse filas que el
    // filtro descartará.: se miran TODOS los clientes de la
    // cuenta (antes, los 300 más recientes: con 5.000, el n.º 301 no aparecía
    // por su nombre), con los nombres descifrados en `nombresClientes` por
    // cliente y `actualizado_en`; luego se leen enteros solo los que salen.
    if (texto) {
      const aguja = this.plano(texto);
      const nombres = await this.nombresClientes(cuentaId);
      let coinciden = nombres.filter(p => p.plano.includes(aguja)).map(p => p.id);
      if (ambito === 'propios') {
        const ven = await idsVisibles(this.db, cuentaId, contexto.actor.id, 'cliente', coinciden, ambito);
        coinciden = coinciden.filter(id => ven.has(id));
      }
      const ids = coinciden.slice(0, tope);
      if (ids.length === 0) return { items: [], siguienteCursor: null };
      const consulta = await this.db.query<FilaCliente>(this.sqlCliente(`WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`), [cuentaId, ids]);
      const porId = new Map(consulta.rows.map(fila => [fila.id, fila]));
      return { items: ids.flatMap(id => (porId.has(id) ? [this.cliente(porId.get(id)!)] : [])), siguienteCursor: null };
    }

    const cursor = decodificarCursor(cursorCrudo);
    const condicion = condicionCursor(cursor, 2);
    const [consulta, conteo] = await Promise.all([
      this.db.query<FilaCliente & { creado_en: Date }>(
        this.sqlCliente(
          `WHERE cuenta_id = $1${filtroPropios('cliente', ambito, 'clientes', '$1', '$2::uuid')}${condicion.sql} ORDER BY creado_en DESC, id DESC LIMIT ${tope + 1}`,
          true,
        ),
        [cuentaId, contexto.actor.id, ...condicion.parametros],
      ),
      // El total de todas las páginas, con el mismo ámbito: la lista dice «26 clientes», no los 25 de la página.
      this.db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM clientes WHERE cuenta_id = $1${filtroPropios('cliente', ambito, 'clientes', '$1', '$2::uuid')}`,
        [cuentaId, contexto.actor.id],
      ),
    ]);
    const { pagina, siguienteCursor } = armarPagina(consulta.rows, tope);
    return { items: pagina.map(fila => this.cliente(fila)), siguienteCursor, total: Number(conteo.rows[0]?.total ?? pagina.length) };
  }

  async crearCliente(contexto: Contexto, cuerpo: unknown): Promise<ClienteVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = new ValidadorCliente().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa la ficha del cliente.', validado.detalles);
    await this.choqueTelefono(cuentaId, validado.valor.telefono, null);
    const id = randomUUID();
    try {
      await this.insertarCliente(id, cuentaId, validado.valor, contexto.actor.id);
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe una persona con ese teléfono o documento en el negocio.');
      throw error;
    }
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'cliente_creado', recurso: 'cliente', recursoId: id, solicitudId: contexto.solicitudId, despues: { estado: validado.valor.estado } });
    // Quien la crea la tiene como suya (`creado_por`): con ámbito «propios» la ve, la lista y la edita desde ya.
    return this.leerCliente(contexto, cuentaId, id);
  }

  /**
   * La ficha de un cliente. La ruta se abre con Clientes, Agenda, Pagos u Órdenes (quien agenda, cobra o arma una
   * orden busca al cliente): manda el ámbito más amplio de esos módulos (`ambito-propios.ts`). Ajeno: 404.
   */
  async obtenerCliente(contexto: Contexto, id: string): Promise<ClienteVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cliente', id, PERMISOS_VER_CLIENTE);
    return this.leerCliente(contexto, cuentaId, id);
  }

  /** Editar la ficha es del módulo Clientes: con su ámbito «propios», solo las suyas (ajena: 404). */
  async actualizarCliente(contexto: Contexto, id: string, cuerpo: unknown): Promise<ClienteVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cliente', id);
    await this.actualizarClienteDe({ cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId }, id, cuerpo);
    return this.leerCliente(contexto, cuentaId, id);
  }

  /** La ficha ya autorizada, con su lectura en la auditoría. */
  private async leerCliente(contexto: Contexto, cuentaId: string, id: string): Promise<ClienteVista> {
    const fila = await this.clienteEnCuenta(cuentaId, id);
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'cliente_leido', recurso: 'cliente', recursoId: id, solicitudId: contexto.solicitudId });
    return this.cliente(fila);
  }

  /**
   * El caso de uso de editar un cliente, sin la lectura final. Lo usan el panel del CRM (`actualizarCliente`, con su
   * usuario) y la ficha del panel «Contacto» de Chatwoot (`chatwoot-botones/ficha-contacto.ts`), donde
   * quien edita es una persona de Chatwoot y no un usuario del CRM (`actorId: null`; su id de Chatwoot queda en la
   * auditoría de la ficha con el mismo `solicitudId`). Misma validación, mismas columnas y misma auditoría.
   */
  async actualizarClienteDe(quien: QuienEditaCliente, id: string, cuerpo: unknown): Promise<void> {
    const { cuentaId, actorId, solicitudId } = quien;
    const actual = await this.clienteEnCuenta(cuentaId, id);
    if (actual.anonimizada_en) throw new ErrorConflicto(ANONIMIZADA_NO_SE_EDITA);
    const validado = new ValidadorClienteParcial().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa la ficha del cliente.', validado.detalles);
    const mezcla = { ...this.cliente(actual), ...validado.valor };
    if (mezcla.telefono !== this.cifrador.descifrar(actual.telefono_cifrado)) await this.choqueTelefono(cuentaId, mezcla.telefono, id);
    try {
      await this.db.query(
        `UPDATE clientes SET nombres_cifrado=$3, primer_apellido_cifrado=$4, segundo_apellido_cifrado=$5,
         tipo_documento=$6, documento_cifrado=$7, documento_hash=$8, telefono_cifrado=$9, telefono_hash=$10,
         email_cifrado=$11, fecha_nacimiento=$12, sexo_genero=$13, direccion_cifrado=$14, canal_origen=$15,
         notas_comerciales=$16, modo_comunicacion=$17, estado=$18 WHERE id=$1 AND cuenta_id=$2`,
        [id, cuentaId, ...this.parametrosCliente(mezcla)],
      );
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe una persona con ese teléfono o documento en el negocio.');
      throw error;
    }
    await this.auditor.registrar({
      cuentaId,
      actorId,
      accion: 'cliente_actualizado',
      recurso: 'cliente',
      recursoId: id,
      solicitudId,
      antes: { estado: actual.estado, modoComunicacion: actual.modo_comunicacion },
      despues: { estado: mezcla.estado, modoComunicacion: mezcla.modoComunicacion },
    });
  }

  /**
   * («Llenar con IA» de la ficha de Chatwoot; B2 de la auditoría): llena SOLO lo que sigue vacío
   * en el cliente, sin pisar lo que una persona guardó mientras la IA leía. A diferencia de `actualizarClienteDe`
   * (lee, mezcla y escribe la fila entera), aquí, en una transacción, se bloquea la fila (`SELECT … FOR UPDATE`), se
   * vuelve a mirar qué columnas siguen vacías (`vaciosQueSeEscriben`: el documento con su tipo, juntos) y se escriben
   * solo esas, cifradas con el mismo cifrador y, el documento, con su hash de búsqueda. Misma validación del CRM
   * (`ValidadorClienteParcial`). Devuelve las claves que de
   * verdad se escribieron; solo si hay alguna queda `cliente_actualizado` en la auditoría (con las claves, nunca los
   * valores). 404 si no es de la cuenta; 409 si el documento ya es de otra persona de la cuenta.
   */
  async llenarVaciosClienteDe(
    quien: QuienEditaCliente,
    id: string,
    valores: Partial<Record<ClaveVaciaCliente, string | null>>,
  ): Promise<ClaveVaciaCliente[]> {
    const { cuentaId, actorId, solicitudId } = quien;
    const limpios = this.validarVacios(valores);
    const escritos = await this.db.transaccion(async (clienteBd) => {
      const fila = (
        await clienteBd.query<Record<string, string | null>>(
          `SELECT segundo_apellido_cifrado, tipo_documento, documento_cifrado, to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fecha_nacimiento,
                  email_cifrado, direccion_cifrado, celular_contacto_cifrado, anonimizada_en
           FROM clientes WHERE id = $1 AND cuenta_id = $2 FOR UPDATE`,
          [id, cuentaId],
        )
      ).rows[0];
      if (!fila) throw new ErrorNoEncontrado();
      if (fila['anonimizada_en']) throw new ErrorConflicto(ANONIMIZADA_NO_SE_EDITA);
      const ahora = Object.fromEntries(
        (Object.keys(COLUMNAS_VACIAS_CLIENTE) as ClaveVaciaCliente[]).map((k) => {
          const { columna, cifrada } = COLUMNAS_VACIAS_CLIENTE[k];
          const crudo = fila[columna] ?? null;
          return [k, cifrada ? this.cifrador.abrir(crudo) : crudo];
        }),
      ) as Record<ClaveVaciaCliente, string | null>;
      const escribir = vaciosQueSeEscriben(ahora, limpios, PAREJAS_VACIAS_CLIENTE);
      if (!escribir.length) return [];
      const sets: string[] = [];
      const parametros: unknown[] = [id, cuentaId];
      for (const k of escribir) {
        const { columna, cifrada } = COLUMNAS_VACIAS_CLIENTE[k];
        const valor = limpios[k] ?? null;
        parametros.push(cifrada ? this.cifrador.sellar(valor) : valor);
        sets.push(`${columna} = $${parametros.length}`);
        if (k === 'documento') {
          parametros.push(valor ? this.sellador.hash(valor) : null);
          sets.push(`documento_hash = $${parametros.length}`);
        }
      }
      try {
        await clienteBd.query(`UPDATE clientes SET ${sets.join(', ')} WHERE id = $1 AND cuenta_id = $2`, parametros);
      } catch (error) {
        if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe una persona con ese documento en el negocio.');
        throw error;
      }
      return escribir;
    });
    if (escritos.length) {
      await this.auditor.registrar({ cuentaId, actorId, accion: 'cliente_actualizado', recurso: 'cliente', recursoId: id, solicitudId, despues: { claves: escritos } });
    }
    return escritos;
  }

  /** Lo que llega a `llenarVaciosClienteDe`, con la validación del CRM: normalizado, o 422 con los errores. */
  private validarVacios(valores: Partial<Record<ClaveVaciaCliente, string | null>>): Partial<Record<ClaveVaciaCliente, string | null>> {
    const salida: Partial<Record<ClaveVaciaCliente, string | null>> = {};
    const detalles: { campo: string; mensaje: string }[] = [];
    const delCrm = CLAVES_CRM_VACIAS.filter((k) => k in valores);
    if (delCrm.length) {
      const r = new ValidadorClienteParcial().validar(Object.fromEntries(delCrm.map((k) => [k, valores[k] ?? null])));
      if (r.valor) for (const k of delCrm) salida[k] = (r.valor as unknown as Record<string, string | null>)[k] ?? null;
      else detalles.push(...r.detalles);
    }
    // LLENAR-IA-9NOV, H2: el celular de contacto, con la regla de la ficha (`celularDeContacto`).
    if ('celularContacto' in valores) {
      const crudo = valores.celularContacto ?? null;
      const celular = crudo === null ? null : celularDeContacto(crudo);
      if (crudo === null || celular) salida.celularContacto = celular;
      else detalles.push({ campo: 'celularContacto', mensaje: CELULAR_CONTACTO_INVALIDO });
    }
    if (detalles.length) throw new ErrorValidacion('Revisa la ficha del cliente.', detalles);
    return salida;
  }

  async listarLeads(
    contexto: Contexto,
    limite?: unknown,
    cursorCrudo?: unknown,
  ): Promise<Lista<LeadVista>> {
    const cuentaId = exigirCuenta(contexto);
    const tope = limiteDe(limite);
    const ambito = await ambitoDeRuta(this.db, contexto, ['lead:leer']);
    const cursor = decodificarCursor(cursorCrudo);
    const condicion = condicionCursor(cursor, 2, 'l');
    const consulta = await this.db.query<FilaLead & { creado_en: Date }>(
      `SELECT ${SQL_LEAD}, l.creado_en
       FROM leads l LEFT JOIN usuarios u ON u.id = l.asignado_a
       WHERE l.cuenta_id = $1${filtroPropios('lead', ambito, 'l', '$1', '$2::uuid')}${condicion.sql}
       ORDER BY l.creado_en DESC, l.id DESC LIMIT ${tope + 1}`,
      [cuentaId, contexto.actor.id, ...condicion.parametros],
    );
    const { pagina, siguienteCursor } = armarPagina(consulta.rows, tope);
    return {
      items: pagina.map((fila) => this.vistaLead(fila)),
      siguienteCursor,
    };
  }

  async crearLead(contexto: Contexto, cuerpo: unknown): Promise<LeadVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = new ValidadorLead().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa el lead.', validado.detalles);
    await this.choqueTelefono(cuentaId, validado.valor.telefono, null);
    const id = randomUUID();
    // Quien trabaja solo sus leads (ámbito «propios»: la asesora) queda a cargo del que crea a mano: sin eso quedaba
    // «Sin asesora a cargo» y no lo podía pasar a cliente sin antes asignárselo. Jefatura («todos») lo deja sin asignar.
    const aCargo = (await ambitoDeRuta(this.db, contexto, ['lead:leer'])) === 'propios' ? contexto.actor.id : null;
    try {
      await this.db.query(
        `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, notas, utm_origen, utm_campana, asignado_a)
         VALUES ($1,$2,$3,$4,$5,$6,'nuevo',$7,$8,$9,$10)`,
        [id, cuentaId, this.cifrador.cifrar(validado.valor.nombre), this.cifrador.cifrar(validado.valor.telefono), this.sellador.hash(validado.valor.telefono), validado.valor.canal, validado.valor.notas, validado.valor.utmOrigen, validado.valor.utmCampana, aCargo],
      );
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe un lead con ese teléfono en el negocio.', [{ campo: 'telefono', mensaje: 'Teléfono ya registrado.' }]);
      throw error;
    }
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'lead_creado', recurso: 'lead', recursoId: id, solicitudId: contexto.solicitudId, despues: { estado: 'nuevo', utmOrigen: validado.valor.utmOrigen, utmCampana: validado.valor.utmCampana, ...(aCargo ? { asignadoA: aCargo } : {}) } });
    // como el alta desde Chatwoot, entra en la primera etapa del pipeline estandarizado (nunca lanza).
    if (this.entrada) await this.entrada.colocarLeadManual(cuentaId, id);
    const creado = await this.unLead(cuentaId, id);
    if (!creado) throw new ErrorNoEncontrado();
    return creado;
  }

  /**
   * Convierte un lead en cliente (o lo enlaza al cliente que ya tiene su
   * teléfono). En la misma transacción, el lead sale de su pipeline de leads
   * con historial `salida_por_conversion` (v-07, decisión): si
   * algo falla, ni se crea el cliente, ni se convierte el lead, ni sale.
   * También en ella, los datos de la persona guardados en el lead (056) pasan al
   * cliente donde este no tiene el suyo (`rellenarConElLead`).
   */
  async convertirLead(contexto: Contexto, id: string, cuerpo: unknown): Promise<ClienteVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirLeadParaPasar(contexto, cuentaId, id);
    const lead = await this.db.query<{ id: string; telefono_cifrado: string; estado: EstadoLead; cliente_id: string | null }>(
      `SELECT id, telefono_cifrado, estado, cliente_id FROM leads WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = lead.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    if (fila.cliente_id) return this.obtenerCliente(contexto, fila.cliente_id);
    const telefono = this.cifrador.descifrar(fila.telefono_cifrado);
    const existente = await this.clientesPor('telefono_hash', this.sellador.hash(telefono), cuentaId);
    const validado = new ValidadorCliente().validar({ ...(this.objeto(cuerpo)), telefono });
    if (!validado.valor) throw new ErrorValidacion('Revisa la ficha para convertir el lead.', validado.detalles);
    const clienteId = existente[0]?.id ?? randomUUID();
    const ficha = validado.valor;
    const salida = await this.db.transaccion(async (clienteBd) => {
      if (!existente[0]) {
        try {
          await this.insertarCliente(clienteId, cuentaId, ficha, contexto.actor.id, clienteBd);
        } catch (error) {
          if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe una persona con ese documento en el negocio.');
          throw error;
        }
      }
      // Auditoría F2-7: el documento del lead se relee AQUÍ, con la fila bloqueada, y no antes de la transacción: un
      // PATCH de la ficha a la vez espera (y luego ve el lead convertido) y el hash es del documento que se copia.
      const bloqueado = await clienteBd.query<{ documento_cifrado: string | null }>(
        `SELECT documento_cifrado FROM leads WHERE id = $1 AND cuenta_id = $2 FOR UPDATE`,
        [id, cuentaId],
      );
      await this.rellenarConElLead(clienteBd, cuentaId, clienteId, id, bloqueado.rows[0]?.documento_cifrado ?? null);
      // El lead se marca antes de sacarlo del pipeline: su fila queda bloqueada
      // hasta confirmar, así que un movimiento de pipeline a la vez espera y
      // después ya lo ve convertido (`moverPersona` lo vuelve a mirar).
      await clienteBd.query(`UPDATE leads SET estado = 'convertido', cliente_id = $3 WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, clienteId]);
      return sacarLeadPorConversion(clienteBd, { cuentaId, leadId: id, actorId: contexto.actor.id });
    });
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'lead_convertido', recurso: 'lead', recursoId: id, solicitudId: contexto.solicitudId, despues: { estado: 'convertido' } });
    if (salida) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'pipeline_salida_por_conversion',
        recurso: 'lead',
        recursoId: id,
        solicitudId: contexto.solicitudId,
        antes: { pipelineId: salida.pipelineId, etapaId: salida.etapaId, desde: salida.desde },
        despues: { pipelineId: null, clienteId, tipo: 'salida_por_conversion' },
      });
    }
    return this.obtenerCliente(contexto, clienteId);
  }

  //****: «Pasar a cliente» con los datos que ya tiene el lead ****//

  /**
   * `GET /api/leads/:id/paso-a-cliente`: qué haría «Pasar a cliente» (crear, unir a un cliente que ya existe, ya es
   * cliente, o qué datos faltan) y con qué datos, antes de confirmar. No escribe nada; la lectura queda en la auditoría,
   * sin valores. Lead del módulo Leads (`lead:leer`) y, como crea clientes, también `cliente:leer`.
   */
  async verPasoACliente(contexto: Contexto, id: string): Promise<PasoAClienteVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirModuloClientes(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', id);
    const plan = await this.planPasoACliente(this.db, cuentaId, id, false);
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'lead_paso_cliente_revisado', recurso: 'lead', recursoId: id, solicitudId: contexto.solicitudId, despues: { accion: plan.vista.accion } });
    return plan.vista;
  }

  /** `POST /api/leads/:id/pasar-a-cliente`: el paso, desde el panel del CRM. Mismos permisos que `verPasoACliente`. */
  async pasarACliente(contexto: Contexto, id: string): Promise<ResultadoPasoACliente> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigirModuloClientes(contexto);
    await this.exigirLeadParaPasar(contexto, cuentaId, id);
    return this.pasarAClienteDe({ cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId, origen: 'panel' }, id);
  }

  /** Lo que `verPasoACliente` muestra, para quien llama desde fuera de una sesión del CRM (panel de Chatwoot, script). */
  async planPasoAClienteDe(cuentaId: string, leadId: string): Promise<PasoAClienteVista> {
    return (await this.planPasoACliente(this.db, cuentaId, leadId, false)).vista;
  }

  /**
   * El paso a cliente, el mismo para el panel del CRM, el panel de Chatwoot, la acción de etapa «Marcar como
   * cliente» y el script de la semilla de Chatwoot. En UNA transacción, con la fila del lead bloqueada:
   *  1. si ya está unido a un cliente, nada (idempotente);
   *  2. si hay un cliente con su celular, o con su documento, se une a él (sin duplicar) y se le completa SOLO lo que
   *     le falta con lo del lead (`rellenarConElLead`, lo de siempre al convertir);
   *  3. si no, se crea con los datos que ya tiene el lead (056: los que registró la IA en el chat, «Llenar con IA» o la
   *     asesora; nunca el nombre del perfil de WhatsApp) y su celular; sin nombres, primer apellido o celular, 422 con lo
   *     que falta (nada se inventa);
   *  4. el lead queda `convertido` con su `cliente_id` y sale del pipeline de leads (v-07, `sacarLeadPorConversion`).
   * Auditoría: `cliente_creado` (si se creó), `lead_convertido` con el origen, el resultado y por qué se unió, y
   * `pipeline_salida_por_conversion` si estaba en un pipeline. Sin valores de la persona.
   */
  async pasarAClienteDe(quien: QuienPasaACliente, leadId: string): Promise<ResultadoPasoACliente> {
    const { cuentaId, actorId, solicitudId, origen } = quien;
    let creado = false;
    const hecho = await this.db.transaccion(async (clienteBd) => {
      const plan = await this.planPasoACliente(clienteBd as unknown as EjecutorSql, cuentaId, leadId, true);
      const { vista } = plan;
      if (vista.accion === 'ya_es_cliente') return { vista, clienteId: vista.clienteId!, salida: null, yaEra: true };
      if (vista.accion === 'faltan_datos' || (vista.accion === 'crear' && !plan.ficha)) {
        throw new ErrorValidacion(vista.mensaje, vista.faltan.map((campo) => ({ campo, mensaje: `Falta ${NOMBRE_DATO_PASO_CLIENTE[campo]}.` })));
      }
      const clienteId = vista.clienteId ?? randomUUID();
      try {
        if (vista.accion === 'crear') {
          await this.insertarCliente(clienteId, cuentaId, plan.ficha!, actorId, clienteBd);
          creado = true;
        }
        await this.rellenarConElLead(clienteBd, cuentaId, clienteId, leadId, plan.documentoCifrado);
      } catch (error) {
        if (error instanceof ErrorConflicto) throw error;
        if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe una persona con ese celular o documento en el negocio.');
        throw error;
      }
      // si «Marcar como cliente» lo había dejado pendiente por falta de datos, deja de estarlo (lo pase quien lo pase).
      await clienteBd.query(
        `UPDATE leads SET estado = 'convertido', cliente_id = $3,
           paso_cliente_pendiente_motivo = NULL, paso_cliente_pendiente_desde = NULL, paso_cliente_pendiente_accion = NULL
         WHERE id = $1 AND cuenta_id = $2`,
        [leadId, cuentaId, clienteId],
      );
      const salida = await sacarLeadPorConversion(clienteBd, { cuentaId, leadId, actorId });
      return { vista, clienteId, salida, yaEra: false };
    });
    const resultado: ResultadoPasoACliente = {
      leadId,
      clienteId: hecho.clienteId,
      resultado: hecho.yaEra ? 'ya_era_cliente' : creado ? 'creado' : 'enlazado',
      enlazaPor: hecho.yaEra ? null : hecho.vista.enlazaPor,
      salioDelPipeline: hecho.salida !== null,
    };
    if (hecho.yaEra) return resultado;
    if (creado) {
      await this.auditor.registrar({ cuentaId, actorId, accion: 'cliente_creado', recurso: 'cliente', recursoId: hecho.clienteId, solicitudId, despues: { estado: 'activo', origen, leadId } });
    }
    await this.auditor.registrar({
      cuentaId,
      actorId,
      accion: 'lead_convertido',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId,
      despues: { estado: 'convertido', clienteId: hecho.clienteId, origen, resultado: resultado.resultado, enlazaPor: resultado.enlazaPor, ...(quien.detalle ?? {}) },
    });
    if (hecho.salida) {
      await this.auditor.registrar({
        cuentaId,
        actorId,
        accion: 'pipeline_salida_por_conversion',
        recurso: 'lead',
        recursoId: leadId,
        solicitudId,
        antes: { pipelineId: hecho.salida.pipelineId, etapaId: hecho.salida.etapaId, desde: hecho.salida.desde },
        despues: { pipelineId: null, clienteId: hecho.clienteId, tipo: 'salida_por_conversion' },
      });
    }
    return resultado;
  }

  /**
   * crea un cliente fuera de una sesión del CRM (la carga de clientes), con la misma validación, las
   * mismas columnas cifradas y la misma auditoría que el alta a mano, y la carga que lo creó (`clientes.carga_id`, 116).
   * 409 si el celular o el documento ya son de otra persona de la cuenta (lo resuelve quien llama). Devuelve el id.
   */
  async crearClienteDe(quien: Omit<QuienPasaACliente, 'detalle'>, entrada: unknown, cargaId: string | null): Promise<string> {
    const { cuentaId, actorId, solicitudId, origen } = quien;
    const validado = new ValidadorCliente().validar(entrada);
    if (!validado.valor) throw new ErrorValidacion('Revisa la ficha del cliente.', validado.detalles);
    const id = randomUUID();
    try {
      await this.db.transaccion(async (clienteBd) => {
        await this.insertarCliente(id, cuentaId, validado.valor!, actorId, clienteBd);
        if (cargaId) await clienteBd.query(`UPDATE clientes SET carga_id = $3 WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, cargaId]);
      });
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe una persona con ese celular o documento en el negocio.');
      throw error;
    }
    await this.auditor.registrar({ cuentaId, actorId, accion: 'cliente_creado', recurso: 'cliente', recursoId: id, solicitudId, despues: { estado: validado.valor.estado, origen, ...(cargaId ? { cargaId } : {}) } });
    return id;
  }

  /**
   * El lead que se pasa a cliente: visible para quien lo pasa (ajeno: 404) y, con ámbito «propios», asignado a él. Uno
   * sin asesora se toma antes (`PUT /leads/:id/asesora`): así el cliente que sale queda entre las suyas (su lead) y
   * nadie une un lead suelto a la ficha de un cliente que no ve.
   */
  private async exigirLeadParaPasar(contexto: Contexto, cuentaId: string, id: string): Promise<void> {
    const ambito = await exigirVisible(this.db, contexto, cuentaId, 'lead', id);
    if (ambito === 'todos') return;
    const fila = (await this.db.query<{ asignado_a: string | null }>(`SELECT asignado_a FROM leads WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (fila?.asignado_a !== contexto.actor.id) {
      // `asesora`: el panel ofrece «Asignármelo y convertir» (un lead sin asesora se puede tomar; uno ajeno no se ve).
      throw new ErrorConflicto('Este lead no está a tu cargo: asígnatelo para pasarlo a cliente.', [{ campo: 'asesora', mensaje: 'Sin asesora a cargo.' }]);
    }
  }

  /** «Pasar a cliente» crea clientes: además del módulo Leads (la ruta), el de Clientes. */
  private async exigirModuloClientes(contexto: Contexto): Promise<void> {
    if (!(await puedeEfectivo(this.db, contexto, 'cliente:leer'))) {
      throw new ErrorProhibido('Pasar a cliente es del módulo Clientes: pide ese acceso a quien administra el CRM.');
    }
  }

  /**
   * El plan del paso. Pura salvo las lecturas: el lead (bloqueado con `bloquear`, dentro de la transacción del
   * paso), el cliente con su celular y el cliente con su documento.
   *  · Celular del cliente: el del lead si es un celular colombiano; si no (un contacto sin teléfono, `chatwoot:<id>`),
   *    el celular de contacto que dio en el chat (061), si es colombiano.
   *  · Nombres y apellidos: SOLO los de la ficha del lead (056). El nombre con que llegó (perfil de WhatsApp, «membresía
   *    Lovers») no se parte ni se usa: si faltan, se dice.
   *  · Documento: el del lead con su tipo, si es válido; uno inválido no frena el paso (no se copia).
   */
  private async planPasoACliente(
    ejecutor: EjecutorSql,
    cuentaId: string,
    leadId: string,
    bloquear: boolean,
  ): Promise<{ vista: PasoAClienteVista; ficha: ClienteEntrada | null; documentoCifrado: string | null }> {
    const fila = (
      await ejecutor.query<FilaLeadPaso>(
        `SELECT id, telefono_cifrado, estado, cliente_id, canal, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado,
                tipo_documento, documento_cifrado, celular_contacto_cifrado
         FROM leads WHERE id = $1 AND cuenta_id = $2${bloquear ? ' FOR UPDATE' : ''}`,
        [leadId, cuentaId],
      )
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese lead.');
    const nombres = this.cifrador.abrir(fila.nombres_cifrado)?.trim() || null;
    const primerApellido = this.cifrador.abrir(fila.primer_apellido_cifrado)?.trim() || null;
    const segundoApellido = this.cifrador.abrir(fila.segundo_apellido_cifrado)?.trim() || null;
    const tipoDocumento = fila.tipo_documento;
    const documentoCrudo = this.cifrador.abrir(fila.documento_cifrado);
    const documento = documentoCrudo && tipoDocumento ? DocumentoColombia.parse(documentoCrudo, tipoDocumento) : null;
    const datos: PasoAClienteVista['datos'] = { nombres, primerApellido, segundoApellido, tipoDocumento: documento ? tipoDocumento : null, documento: documentoEnmascarado(documento) };
    const saleDe = await this.posicionDeLead(ejecutor, cuentaId, leadId);
    const vista = (accion: PasoAClienteVista['accion'], extra: Partial<PasoAClienteVista> = {}): PasoAClienteVista => ({
      leadId,
      accion,
      clienteId: null,
      enlazaPor: null,
      faltan: [],
      datos,
      saleDe,
      ...extra,
      mensaje: mensajePasoCliente(accion, extra.faltan ?? [], extra.enlazaPor ?? null),
    });
    if (fila.cliente_id) return { vista: vista('ya_es_cliente', { clienteId: fila.cliente_id, saleDe: null }), ficha: null, documentoCifrado: null };

    const celular = celularColombianoDe(this.cifrador.descifrar(fila.telefono_cifrado)) ?? celularColombianoDe(this.cifrador.abrir(fila.celular_contacto_cifrado));
    if (celular) {
      const porCelular = await ejecutor.query<{ id: string }>(`SELECT id FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`, [cuentaId, this.sellador.hash(celular)]);
      if (porCelular.rows[0]) return { vista: vista('enlazar', { clienteId: porCelular.rows[0].id, enlazaPor: 'celular' }), ficha: null, documentoCifrado: fila.documento_cifrado };
    }
    if (documento) {
      const porDocumento = await ejecutor.query<{ id: string }>(`SELECT id FROM clientes WHERE cuenta_id = $1 AND documento_hash = $2 LIMIT 1`, [cuentaId, this.sellador.hash(documento)]);
      // Unido por el documento: el cliente ya lo tiene, así que `rellenarConElLead` no lo vuelve a copiar.
      if (porDocumento.rows[0]) return { vista: vista('enlazar', { clienteId: porDocumento.rows[0].id, enlazaPor: 'documento' }), ficha: null, documentoCifrado: null };
    }

    // Un segundo apellido que no pasa la regla del CRM (2 a 80 caracteres) no frena el paso: se crea sin él.
    const segundo = segundoApellido && segundoApellido.length >= 2 && segundoApellido.length <= 80 ? segundoApellido : null;
    const validado = new ValidadorCliente().validar({
      nombres,
      primerApellido,
      segundoApellido: segundo,
      tipoDocumento: documento ? tipoDocumento : null,
      documento,
      telefono: celular,
      canalOrigen: (CANALES as readonly string[]).includes(fila.canal) ? fila.canal : 'local',
    });
    if (!validado.valor) {
      const conError = new Set(validado.detalles.map((d) => d.campo));
      const faltan: DatoPasoCliente[] = [];
      if (!nombres || conError.has('nombres')) faltan.push('nombres');
      if (!primerApellido || conError.has('primerApellido')) faltan.push('primerApellido');
      if (!celular || conError.has('telefono')) faltan.push('celular');
      if (!faltan.length) faltan.push('nombres');
      return { vista: vista('faltan_datos', { faltan }), ficha: null, documentoCifrado: null };
    }
    // Creado con su documento: `rellenarConElLead` no lo vuelve a copiar (el cliente ya lo tiene).
    return { vista: vista('crear'), ficha: validado.valor, documentoCifrado: null };
  }

  /** El pipeline y la etapa en que está el lead, para decir de dónde sale. */
  private async posicionDeLead(ejecutor: EjecutorSql, cuentaId: string, leadId: string): Promise<PasoAClienteVista['saleDe']> {
    const r = await ejecutor.query<{ pipeline: string; etapa: string }>(
      `SELECT p.nombre AS pipeline, e.nombre AS etapa FROM pipeline_posiciones pos
       JOIN pipelines p ON p.id = pos.pipeline_id JOIN pipeline_etapas e ON e.id = pos.etapa_id
       WHERE pos.cuenta_id = $1 AND pos.lead_id = $2 LIMIT 1`,
      [cuentaId, leadId],
    );
    return r.rows[0] ?? null;
  }

  /**
   * El catálogo de la cuenta. El precio de referencia solo para quien administra «Servicios» (`conPrecio`, su ruta;
   * ). El de la asesoría es el de «Inteligencia artificial › Asesoría» (`ajustes_cuenta.costo_asesoria_cop`):
   * un solo dato, el mismo que dice la IA. La categoría va con la primera letra en mayúscula.
   */
  async listarServicios(contexto: Contexto, conPrecio: boolean): Promise<Lista<ServicioVista>> {
    const cuentaId = exigirCuenta(contexto);
    const asesoria = conPrecio ? await this.precioAsesoria(cuentaId) : 0;
    const consulta = await this.db.query<{
      id: string; codigo: string; nombre: string; categoria: string; descripcion_publica: string; requiere_asesoria: boolean; activo: boolean; precio_referencia_cop: number;
      alto_valor: boolean; alto_valor_propuesto: boolean;
    }>(`SELECT id, codigo, nombre, categoria, descripcion_publica, requiere_asesoria, activo, precio_referencia_cop, alto_valor, alto_valor_propuesto FROM servicios WHERE cuenta_id = $1 ORDER BY nombre`, [cuentaId]);
    return {
      items: consulta.rows.map((fila) => {
        const esAsesoria = esServicioAsesoria(fila);
        const base: ServicioVista = {
          id: fila.id,
          codigo: fila.codigo,
          nombre: fila.nombre,
          categoria: categoriaVisible(fila.categoria),
          descripcionPublica: fila.descripcion_publica,
          requiereAsesoria: fila.requiere_asesoria,
          activo: fila.activo,
          altoValor: fila.alto_valor,
          altoValorPropuesto: fila.alto_valor_propuesto,
          ...(esAsesoria ? { esAsesoria: true } : {}),
        };
        if (!conPrecio) return base;
        return { ...base, precioReferenciaCop: esAsesoria ? asesoria : fila.precio_referencia_cop };
      }),
      siguienteCursor: null,
    };
  }

  /** El precio de la asesoría: su único dueño es `ajustes_cuenta.costo_asesoria_cop` («Inteligencia artificial › Asesoría»). */
  private async precioAsesoria(cuentaId: string): Promise<number> {
    const fila = await this.db.query<{ costo_asesoria_cop: number | string }>(`SELECT costo_asesoria_cop FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
    return Number(fila.rows[0]?.costo_asesoria_cop ?? 0);
  }

  /**
   * La categoría como ya existe en la cuenta: «facial», «Facial » y «FACIAL» son la misma. Si es nueva, con la primera
   * letra en mayúscula. Así el catálogo no se llena de categorías repetidas con otra escritura.
   */
  private async categoriaCanonica(cuentaId: string, categoria: string): Promise<string> {
    const clave = claveTexto(categoria);
    const existentes = await this.db.query<{ categoria: string; n: number }>(
      `SELECT categoria, count(*)::int AS n FROM servicios WHERE cuenta_id = $1 GROUP BY categoria ORDER BY n DESC, categoria`,
      [cuentaId],
    );
    const igual = existentes.rows.find(f => claveTexto(f.categoria) === clave);
    return categoriaVisible(igual?.categoria ?? categoria);
  }

  /**
   * Renombrar o unir categorías: todos los servicios de la categoría `de` (con cualquier escritura) pasan a `a`.
   * Si `a` ya existe, se unen. Queda en la auditoría.
   */
  async renombrarCategoria(contexto: Contexto, cuerpo: unknown): Promise<{ cambiados: number; categoria: string }> {
    const cuentaId = exigirCuenta(contexto);
    const o = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Record<string, unknown>;
    const de = typeof o.de === 'string' ? o.de.trim() : '';
    const a = typeof o.a === 'string' ? o.a.replace(/\s+/g, ' ').trim() : '';
    const detalles: { campo: string; mensaje: string }[] = [];
    if (!de) detalles.push({ campo: 'de', mensaje: 'Elige la categoría que vas a cambiar.' });
    if (a.length < 2 || a.length > 50) detalles.push({ campo: 'a', mensaje: 'Entre 2 y 50 caracteres.' });
    if (detalles.length) throw new ErrorValidacion('Revisa la categoría.', detalles);
    const destino = await this.categoriaCanonica(cuentaId, a);
    const todas = await this.db.query<{ categoria: string }>(`SELECT DISTINCT categoria FROM servicios WHERE cuenta_id = $1`, [cuentaId]);
    const origen = todas.rows.map(f => f.categoria).filter(c => claveTexto(c) === claveTexto(de));
    if (origen.length === 0) throw new ErrorNoEncontrado('No encontramos esa categoría.');
    const cambio = await this.db.query(`UPDATE servicios SET categoria = $3 WHERE cuenta_id = $1 AND categoria = ANY($2::text[])`, [cuentaId, origen, destino]);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'servicios_categoria_renombrada',
      recurso: 'servicio',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { categoria: categoriaVisible(de) },
      despues: { categoria: destino, servicios: cambio.rowCount ?? 0 },
    });
    return { cambiados: cambio.rowCount ?? 0, categoria: destino };
  }

  /**
   * «Servicio de alto valor»: el interruptor que usa el criterio «ticket» del scoring en lugar de los
   * precios internos. Lo cambia quien administra Servicios (lo exige la ruta). Al tocarlo, deja de ser la propuesta
   * del CRM. Queda en la auditoría, y los leads abiertos se reordenan en el siguiente recálculo.
   */
  async marcarAltoValor(contexto: Contexto, id: string, cuerpo: unknown): Promise<ServicioVista> {
    const cuentaId = exigirCuenta(contexto);
    const altoValor = (cuerpo as { altoValor?: unknown } | null)?.altoValor;
    if (typeof altoValor !== 'boolean') {
      throw new ErrorValidacion('Revisa el servicio.', [{ campo: 'altoValor', mensaje: 'Indica si es de alto valor (sí o no).' }]);
    }
    const cambio = await this.db.query<{ nombre: string; antes: boolean; propuesto_antes: boolean }>(
      `UPDATE servicios p SET alto_valor = $3, alto_valor_propuesto = false
         FROM (SELECT id, alto_valor AS antes, alto_valor_propuesto AS propuesto_antes FROM servicios WHERE id = $1) a
        WHERE p.id = a.id AND p.cuenta_id = $2
        RETURNING p.nombre, a.antes, a.propuesto_antes`,
      [id, cuentaId, altoValor],
    );
    const fila = cambio.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'servicio_alto_valor',
      recurso: 'servicio',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { servicio: fila.nombre, altoValor: fila.antes, propuesto: fila.propuesto_antes },
      despues: { servicio: fila.nombre, altoValor, propuesto: false },
    });
    const vista = (await this.listarServicios(contexto, false)).items.find(item => item.id === id);
    if (!vista) throw new ErrorNoEncontrado();
    return vista;
  }

  async eliminarCliente(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    const existe = await this.db.query(`SELECT id FROM clientes WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    // Los pagos y las órdenes de servicio se conservan (son registros contables y de lo que se le hizo): con ellos la
    // cliente no se borra, ni ellos se van en cascada. Se le dice a quien borra qué tiene y qué puede hacer.
    const ligados = (
      await this.db.query<{ pagos: number; ordenes: number }>(
        `SELECT (SELECT count(*)::int FROM pagos WHERE cuenta_id = $1 AND cliente_id = $2) AS pagos,
                (SELECT count(*)::int FROM ordenes_servicio WHERE cuenta_id = $1 AND cliente_id = $2) AS ordenes`,
        [cuentaId, id],
      )
    ).rows[0];
    const impide = dependenciasEnPalabras([
      [ligados?.pagos ?? 0, 'pago', 'pagos'],
      [ligados?.ordenes ?? 0, 'orden de servicio', 'órdenes de servicio'],
    ]);
    if (impide) {
      throw new ErrorConflicto(
        `No se puede borrar porque tiene ${impide}, que se conservan. Si pidió que se borren sus datos, usa «Anonimizar» en su ficha. Si solo dejó de ser cliente del negocio, cambia su estado a «Inactivo» o «No contactar» en «Editar ficha».`,
      );
    }
    await this.db.transaccion(async (clienteBd) => {
      await clienteBd.query(`DELETE FROM citas WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, id]);
      await clienteBd.query(
        `UPDATE leads SET cliente_id = NULL, estado = CASE WHEN estado = 'convertido' THEN 'perdido' ELSE estado END WHERE cuenta_id = $1 AND cliente_id = $2`,
        [cuentaId, id],
      );
      // MODULO-IA : la ficha del cliente no tiene FK (es polimórfica): se borra con ella. : y sus
      // beneficiarios (para quienes agendó), con las fichas de ellas.
      await clienteBd.query(`DELETE FROM ficha_ia_campos WHERE cuenta_id = $1 AND persona_tipo = 'cliente' AND persona_id = $2`, [cuentaId, id]);
      await borrarBeneficiariosDe(clienteBd, cuentaId, 'cliente', id);
      await clienteBd.query(`DELETE FROM clientes WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'cliente_eliminado',
      recurso: 'cliente',
      recursoId: id,
      solicitudId: contexto.solicitudId,
    });
    return { eliminado: true };
  }

  /**
   * Auditoría F2-8: lo que la asesora escribió en el lead desde la ficha de Chatwoot (056) y el diálogo de conversión
   * precarga al abrirse (`GET /leads/:id/datos-ficha`, permiso `lead:leer`). Solo lo que pide ese formulario;
   * se descifra un lead cada vez (nunca en el listado). La lectura queda en la auditoría, sin valores.
   */
  async datosFichaLead(contexto: Contexto, id: string): Promise<DatosFichaLead> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', id);
    const fila = (
      await this.db.query<{ nombres_cifrado: string | null; primer_apellido_cifrado: string | null; segundo_apellido_cifrado: string | null; tipo_documento: TipoDocumento | null; documento_cifrado: string | null }>(
        `SELECT nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, tipo_documento, documento_cifrado FROM leads WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId],
      )
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'lead_datos_ficha_leidos', recurso: 'lead', recursoId: id, solicitudId: contexto.solicitudId });
    return {
      nombres: this.cifrador.abrir(fila.nombres_cifrado),
      primerApellido: this.cifrador.abrir(fila.primer_apellido_cifrado),
      segundoApellido: this.cifrador.abrir(fila.segundo_apellido_cifrado),
      tipoDocumento: fila.tipo_documento,
      documento: this.cifrador.abrir(fila.documento_cifrado),
    };
  }

  /** lo que la edición precarga y no viaja en la lista (el correo). Auditado, sin valores. */
  async datosEdicionLead(contexto: Contexto, id: string): Promise<DatosEdicionLead> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', id);
    const fila = (await this.db.query<{ email_cifrado: string | null }>(`SELECT email_cifrado FROM leads WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'lead_datos_edicion_leidos', recurso: 'lead', recursoId: id, solicitudId: contexto.solicitudId });
    return { correo: this.cifrador.abrir(fila.email_cifrado) };
  }

  /**
   * editar un lead desde el panel (`PATCH /api/leads/:id`, módulo Leads). Nombre, teléfono, correo, servicio
   * de interés y notas; el canal y el origen no (son la atribución). Un lead convertido se edita en su
   * ficha de cliente (409). Cambiar el teléfono cambia con quién se cruza en Chatwoot: no puede ser el de otro lead
   * ni el de un cliente (409). La auditoría dice qué campos cambiaron, nunca sus valores.
   */
  async editarLead(contexto: Contexto, id: string, cuerpo: unknown): Promise<LeadVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', id);
    const validado = new ValidadorEditarLead().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa el lead.', validado.detalles);
    const cambios = validado.valor;
    const actual = (
      await this.db.query<{ estado: EstadoLead; cliente_id: string | null; telefono_hash: string }>(
        `SELECT estado, cliente_id, telefono_hash FROM leads WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId],
      )
    ).rows[0];
    if (!actual) throw new ErrorNoEncontrado();
    if (actual.estado === 'convertido' || actual.cliente_id) throw new ErrorConflicto('Este lead ya es cliente: edita su ficha de cliente.');

    const columnas: [string, unknown][] = [];
    if (cambios.nombre !== undefined) columnas.push(['nombre_cifrado', this.cifrador.cifrar(cambios.nombre)]);
    if (cambios.telefono !== undefined) {
      const hash = this.sellador.hash(cambios.telefono);
      if (hash !== actual.telefono_hash) {
        const cliente = await this.db.query(`SELECT 1 FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2`, [cuentaId, hash]);
        if ((cliente.rowCount ?? 0) > 0) throw new ErrorConflicto('Ya existe un cliente con ese teléfono.', [{ campo: 'telefono', mensaje: 'Teléfono ya registrado.' }]);
        columnas.push(['telefono_cifrado', this.cifrador.cifrar(cambios.telefono)], ['telefono_hash', hash]);
      }
    }
    if (cambios.correo !== undefined) columnas.push(['email_cifrado', cambios.correo === null ? null : this.cifrador.cifrar(cambios.correo)]);
    if (cambios.servicioInteresId !== undefined) {
      if (cambios.servicioInteresId !== null) {
        const proc = await this.db.query(`SELECT 1 FROM servicios WHERE id = $1 AND cuenta_id = $2`, [cambios.servicioInteresId, cuentaId]);
        if ((proc.rowCount ?? 0) === 0) throw new ErrorValidacion('Revisa el lead.', [{ campo: 'servicioInteresId', mensaje: 'Ese servicio no está en el catálogo.' }]);
      }
      columnas.push(['servicio_interes_id', cambios.servicioInteresId]);
    }
    if (cambios.notas !== undefined) columnas.push(['notas', cambios.notas]);

    if (columnas.length > 0) {
      try {
        await this.db.query(
          `UPDATE leads SET ${columnas.map(([c], i) => `${c} = $${i + 3}`).join(', ')}, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`,
          [id, cuentaId, ...columnas.map(([, v]) => v)],
        );
      } catch (error) {
        if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe un lead con ese teléfono.', [{ campo: 'telefono', mensaje: 'Teléfono ya registrado.' }]);
        throw error;
      }
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'lead_editado',
      recurso: 'lead',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { campos: Object.keys(cambios).sort() },
    });
    const editado = await this.unLead(cuentaId, id);
    if (!editado) throw new ErrorNoEncontrado();
    return editado;
  }

  /** Un lead de la cuenta como sale en la lista. */
  private async unLead(cuentaId: string, id: string): Promise<LeadVista | null> {
    const consulta = await this.db.query<FilaLead>(
      `SELECT ${SQL_LEAD} FROM leads l LEFT JOIN usuarios u ON u.id = l.asignado_a WHERE l.id = $1 AND l.cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = consulta.rows[0];
    return fila ? this.vistaLead(fila) : null;
  }

  private vistaLead(fila: FilaLead): LeadVista {
    return {
      id: fila.id,
      nombre: this.cifrador.descifrar(fila.nombre_cifrado),
      telefono: this.cifrador.descifrar(fila.telefono_cifrado),
      canal: fila.canal,
      estado: fila.estado,
      clienteId: fila.cliente_id,
      notas: fila.notas,
      utmOrigen: fila.utm_origen,
      utmCampana: fila.utm_campana,
      asignadoA: fila.asignado_a ? { id: fila.asignado_a, nombre: fila.asesora_nombre ?? 'Usuario retirado' } : null,
      servicioInteresId: fila.servicio_interes_id,
    };
  }

  async eliminarLead(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    const existe = await this.db.query(`SELECT id FROM leads WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    await this.db.transaccion((clienteBd) => borrarLeadEnTransaccion(clienteBd, cuentaId, id));
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'lead_eliminado',
      recurso: 'lead',
      recursoId: id,
      solicitudId: contexto.solicitudId,
    });
    return { eliminado: true };
  }

  async eliminarServicio(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    // Un servicio que está en órdenes de servicio o que es el interés de un lead no se borra: las órdenes se
    // conservan y el lead perdería su dato. Se desactiva, y deja de ofrecerse.
    const ligados = (
      await this.db.query<{ ordenes: number; leads: number }>(
        `SELECT (SELECT count(DISTINCT i.orden_id)::int FROM items_orden i JOIN servicios p ON p.id = i.servicio_id
                  WHERE i.servicio_id = $1 AND p.cuenta_id = $2) AS ordenes,
                (SELECT count(*)::int FROM leads WHERE cuenta_id = $2 AND servicio_interes_id = $1) AS leads`,
        [id, cuentaId],
      )
    ).rows[0];
    const impide = dependenciasEnPalabras([
      [ligados?.ordenes ?? 0, 'orden de servicio', 'órdenes de servicio'],
      [ligados?.leads ?? 0, 'lead que lo tiene como interés', 'leads que lo tienen como interés'],
    ]);
    if (impide) {
      throw new ErrorConflicto(
        `No se puede borrar porque está en ${impide}. Para que deje de ofrecerse, edítalo y desmarca «Activo en el catálogo».`,
      );
    }
    // qué se borró (código y nombre), para que la auditoría lo diga sin buscar el id.
    const resultado = await this.db.query<{ codigo: string; nombre: string }>(
      `DELETE FROM servicios WHERE id = $1 AND cuenta_id = $2 RETURNING codigo, nombre`,
      [id, cuentaId],
    );
    if ((resultado.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'servicio_eliminado',
      recurso: 'servicio',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { codigo: resultado.rows[0]!.codigo, servicio: resultado.rows[0]!.nombre },
    });
    await this.respuestasRapidas?.solicitar(cuentaId, 'servicio eliminado');
    return { eliminado: true };
  }

  /**
   * Crea o edita un servicio del catálogo.
   *
   * Desde el panel no pide el código (la columna sigue siendo
   * NOT NULL y única por cuenta, y la agenda de la IA y el catálogo
   * del agente lo siguen leyendo):
   * - al crear sin código, se genera `PROC0001`, `PROC0002`… (siguiente libre
   *   de la cuenta; solo letras y números, como pide el catálogo del agente); si otra petición se lleva el mismo número a la vez, se
   *   reintenta con el siguiente;
   * - al editar sin código, se conserva el que tenía;
   * - si llega un código explícito, se usa como antes y choca igual que antes.
   */
  async guardarServicio(contexto: Contexto, cuerpo: unknown, id?: string): Promise<ServicioVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = new ValidadorServicio().validarCodigoOpcional(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa el servicio.', validado.detalles);
    const valor = { ...validado.valor, categoria: await this.categoriaCanonica(cuentaId, validado.valor.categoria) };
    const conflictoCodigo = () => new ErrorConflicto('Ya existe ese código. Usa otro.', [{ campo: 'codigo', mensaje: 'Código ya usado.' }]);
    const servicioId = id ?? randomUUID();
    // crear y editar también quedan en la auditoría (antes solo borrar). El precio va sin su valor, como en
    // «Precios y condiciones»: la auditoría la consulta quien no ve precios.
    let antes: ServicioVista | null = null;
    if (id) {
      antes = (await this.listarServicios(contexto, true)).items.find((item) => item.id === id) ?? null;
      if (!antes) throw new ErrorNoEncontrado();
      const resultado = await this.db
        .query(
          `UPDATE servicios SET codigo=COALESCE($3::varchar, codigo), nombre=$4, categoria=$5, descripcion_publica=$6, precio_referencia_cop=$7, requiere_asesoria=$8, activo=$9 WHERE id=$1 AND cuenta_id=$2`,
          [id, cuentaId, valor.codigo, valor.nombre, valor.categoria, valor.descripcionPublica, valor.precioReferenciaCop, valor.requiereAsesoria, valor.activo],
        )
        .catch((error: unknown) => {
          if (esViolacionUnica(error)) throw conflictoCodigo();
          throw error;
        });
      if ((resultado.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
      // La asesoría: su precio vive en «Inteligencia artificial › Asesoría». Cambiarlo aquí lo cambia allá (y la base
      // deja la fila del servicio igual, `ajustes_asesoria_a_servicio`, 196).
      if (esServicioAsesoria({ codigo: valor.codigo ?? antes.codigo, nombre: valor.nombre }) && valor.precioReferenciaCop !== antes.precioReferenciaCop) {
        await fijarPrecioAsesoria(this.db, cuentaId, valor.precioReferenciaCop);
      }
    } else {
      const insertar = (codigo: string) =>
        this.db.query(
          `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, requiere_asesoria, activo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [servicioId, cuentaId, codigo, valor.nombre, valor.categoria, valor.descripcionPublica, valor.precioReferenciaCop, valor.requiereAsesoria, valor.activo],
        );
      if (valor.codigo !== null) {
        try {
          await insertar(valor.codigo);
        } catch (error) {
          if (esViolacionUnica(error)) throw conflictoCodigo();
          throw error;
        }
      } else {
        await this.insertarConCodigoGenerado(cuentaId, insertar);
      }
      // La asesoría nueva: con precio, ese pasa a ser el de la IA; sin precio, toma el que ya dice la IA.
      if (esServicioAsesoria({ codigo: valor.codigo, nombre: valor.nombre })) {
        if (valor.precioReferenciaCop > 0) {
          await fijarPrecioAsesoria(this.db, cuentaId, valor.precioReferenciaCop);
        } else {
          await this.db.query(`UPDATE servicios SET precio_referencia_cop = $3 WHERE id = $1 AND cuenta_id = $2`, [servicioId, cuentaId, await this.precioAsesoria(cuentaId)]);
        }
      }
    }
    const lista = await this.listarServicios(contexto, true);
    const guardado = lista.items.find((item) => item.id === servicioId);
    if (!guardado) throw new ErrorNoEncontrado();
    // El nombre va como `servicio`: el auditor descarta `nombre` (lo usan los datos de personas).
    const sinPrecio = ({ codigo, nombre, categoria, descripcionPublica, requiereAsesoria, activo }: ServicioVista) => ({
      codigo, servicio: nombre, categoria, descripcionPublica, requiereAsesoria, activo,
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: antes ? 'servicio_actualizado' : 'servicio_creado',
      recurso: 'servicio',
      recursoId: servicioId,
      solicitudId: contexto.solicitudId,
      antes: antes ? sinPrecio(antes) : null,
      despues: { ...sinPrecio(guardado), precioReferenciaCambio: antes ? antes.precioReferenciaCop !== guardado.precioReferenciaCop : (guardado.precioReferenciaCop ?? 0) > 0, origen: 'panel' },
    });
    if (antes && (antes.nombre !== guardado.nombre || antes.activo !== guardado.activo)) await this.respuestasRapidas?.solicitar(cuentaId, 'servicio');
    return guardado;
  }

  /**
   * Inserta con el siguiente `PROCnnnn` libre de la cuenta. El número sale del
   * mayor de los ya generados (los códigos escritos a mano, como `PLN`, no
   * cuentan). Si dos altas simultáneas calculan el mismo número, la segunda
   * choca con la unicidad y vuelve a calcular; tras unos pocos intentos se
   * rinde con el mismo conflicto de siempre.
   */
  private async insertarConCodigoGenerado(cuentaId: string, insertar: (codigo: string) => Promise<unknown>): Promise<void> {
    const INTENTOS = 5;
    for (let intento = 1; intento <= INTENTOS; intento++) {
      const consulta = await this.db.query<{ ultimo: number | string | null }>(
        `SELECT MAX(CAST(SUBSTRING(codigo FROM 5) AS integer)) AS ultimo FROM servicios WHERE cuenta_id = $1 AND codigo ~ '^PROC[0-9]{1,9}$'`,
        [cuentaId],
      );
      const ultimo = Number(consulta.rows[0]?.ultimo ?? 0) || 0;
      const codigo = `PROC${String(ultimo + 1).padStart(4, '0')}`;
      try {
        await insertar(codigo);
        return;
      } catch (error) {
        if (!esViolacionUnica(error) || intento === INTENTOS) {
          if (esViolacionUnica(error)) throw new ErrorConflicto('No se pudo asignar un código al servicio. Inténtalo de nuevo.', [{ campo: 'codigo', mensaje: 'Código ya usado.' }]);
          throw error;
        }
      }
    }
  }

  //**************************************************************//
  //**** Gestiones manuales del contact center ****//
  //**************************************************************//

  /**
   * Gestiones de una persona, de la más reciente a la más antigua.
   *
   * Una persona es un solo registro: la ficha del cliente trae
   * también las llamadas que se le hicieron cuando todavía era lead, y la del
   * lead convertido, las que se le hicieron ya como cliente.
   */
  async listarInteracciones(contexto: Contexto, sujeto: SujetoInteraccion, id: string): Promise<Lista<InteraccionVista>> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, sujeto, id);
    const persona = await this.personaDeInteraccion(cuentaId, sujeto, id);
    const consulta = await this.db.query<FilaInteraccion>(
      `SELECT i.id, i.lead_id, i.cliente_id, i.cita_id, i.tipo, i.resultado, i.nota, i.creada_por,
              u.nombre_completo AS creada_por_nombre, i.creado_en
       FROM interacciones i
       LEFT JOIN usuarios u ON u.id = i.creada_por
       WHERE i.cuenta_id = $1
         AND (i.cliente_id = $2::uuid
              OR i.lead_id = $3::uuid
              OR i.lead_id IN (SELECT l.id FROM leads l WHERE l.cuenta_id = $1 AND l.cliente_id = $2::uuid))
       ORDER BY i.creado_en DESC, i.id DESC
       LIMIT ${TOPE_INTERACCIONES}`,
      [cuentaId, persona.clienteId, persona.leadId],
    );
    return { items: consulta.rows.map(fila => this.interaccion(fila)), siguienteCursor: null };
  }

  /**
   * Registra una llamada con su resultado y la cuenta donde manda:
   *
   * **SLA de primera respuesta.** Si la llamada es a un lead y
   *   alguien habló con la persona (contestó o agendó), es la primera
   *   respuesta humana: detiene el reloj igual que el botón «respondido».
   *   Una llamada que nadie contestó no es una respuesta y no lo detiene.
   * - **En la cita, aparte.** Si la llamada se liga a una cita (`citaId`, que
   *   tiene que ser de esta persona y de esta cuenta), la cita la muestra:
   *   cuántas llamadas sin respuesta y cuándo contestó por última vez. NO se
   *   toca `citas.intentos_confirmacion`, el contador de los recordatorios que
   * libera el cupo al tercero: tres llamadas sin respuesta
   * liberaban así una cita con anticipo pagado, y eso es lo que (aún
   * abierta) quiere evitar. Ajuste de.
   *
   * - **Volver a llamar.** Con ese resultado y un día (`volverEl`), queda en la misma transacción la tarea «Volver a
   *   llamar» de quien registró la llamada, que sale en «Para hoy» ese día.
   *
   * Las gestiones no se editan ni se borran: son el registro de lo que pasó.
   */
  async registrarInteraccion(
    contexto: Contexto,
    sujeto: SujetoInteraccion,
    id: string,
    cuerpo: unknown,
  ): Promise<InteraccionVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = new ValidadorInteraccion().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa la gestión.', validado.detalles);
    const gestion = validado.valor;
    await exigirVisible(this.db, contexto, cuentaId, sujeto, id);
    const persona = await this.personaDeInteraccion(cuentaId, sujeto, id);
    if (gestion.citaId) await this.exigirCitaDeLaPersona(cuentaId, gestion.citaId, persona.clienteId);
    const interaccionId = randomUUID();

    const efectos = await this.db.transaccion(async clienteBd => {
      await clienteBd.query(
        `INSERT INTO interacciones (id, cuenta_id, lead_id, cliente_id, cita_id, tipo, resultado, nota, creada_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          interaccionId,
          cuentaId,
          sujeto === 'lead' ? id : null,
          sujeto === 'cliente' ? id : null,
          gestion.citaId,
          gestion.tipo,
          gestion.resultado,
          gestion.nota,
          contexto.actor.id,
        ],
      );

      const tareaId = gestion.volverEl
        ? await new CasosTareasContacto(this.db, this.cifrador, this.auditor).crearPorLlamada(
            clienteBd,
            { cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId },
            sujeto,
            id,
            gestion.volverEl,
          )
        : null;

      let slaDetenido = false;
      if (persona.leadId && RESULTADOS_QUE_RESPONDEN.includes(gestion.resultado)) {
        // El mismo «Ya le respondí» del tablero, dentro de esta transacción.
        slaDetenido = await detenerRelojSla(clienteBd, persona.leadId, cuentaId, { asignarA: contexto.actor.id });
      }
      return { slaDetenido, tareaId };
    });

    // La nota no va al registro de auditoría: puede llevar datos de la persona.
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'interaccion_registrada',
      recurso: sujeto,
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: {
        interaccionId,
        tipo: gestion.tipo,
        resultado: gestion.resultado,
        conNota: gestion.nota !== null,
        citaId: gestion.citaId,
        slaDetenido: efectos.slaDetenido,
        tareaId: efectos.tareaId,
      },
    });

    const lista = await this.listarInteracciones(contexto, sujeto, id);
    const creada = lista.items.find(item => item.id === interaccionId);
    if (!creada) throw new ErrorNoEncontrado();
    return creada;
  }

  /**
   * La cita a la que se liga una llamada tiene que ser de la misma cuenta y de
   * la misma persona: si no, una llamada se colgaría de la cita de otra.
   */
  private async exigirCitaDeLaPersona(cuentaId: string, citaId: string, clienteId: string | null): Promise<void> {
    if (!clienteId) {
      throw new ErrorValidacion('Revisa la gestión.', [
        { campo: 'citaId', mensaje: 'Este lead no es cliente: no tiene citas.' },
      ]);
    }
    const cita = await this.db.query(`SELECT id FROM citas WHERE id = $1 AND cuenta_id = $2 AND cliente_id = $3`, [
      citaId,
      cuentaId,
      clienteId,
    ]);
    if ((cita.rowCount ?? 0) === 0) {
      throw new ErrorValidacion('Revisa la gestión.', [{ campo: 'citaId', mensaje: 'Esa cita no es de esta persona.' }]);
    }
  }

  /**
   * La persona de la gestión, con su otra mitad si la tiene: el cliente de un
   * lead convertido o el lead del que vino un cliente.
   */
  private async personaDeInteraccion(
    cuentaId: string,
    sujeto: SujetoInteraccion,
    id: string,
  ): Promise<{ leadId: string | null; clienteId: string | null }> {
    return personaDeGestion(this.db, cuentaId, sujeto, id);
  }

  private interaccion(fila: FilaInteraccion): InteraccionVista {
    return {
      id: fila.id,
      leadId: fila.lead_id,
      clienteId: fila.cliente_id,
      citaId: fila.cita_id,
      tipo: fila.tipo,
      resultado: fila.resultado,
      nota: fila.nota,
      creadaPor: fila.creada_por,
      creadaPorNombre: fila.creada_por_nombre,
      creadoEn: new Date(fila.creado_en).toISOString(),
    };
  }

  private async choqueTelefono(cuentaId: string, telefono: string, ignorarCliente: string | null): Promise<void> {
    const hash = this.sellador.hash(telefono);
    const cliente = await this.db.query(`SELECT id FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2 AND ($3::uuid IS NULL OR id <> $3)`, [cuentaId, hash, ignorarCliente]);
    if ((cliente.rowCount ?? 0) > 0) throw new ErrorConflicto('Ya existe un cliente con ese teléfono.', [{ campo: 'telefono', mensaje: 'Teléfono ya registrado.' }]);
    const lead = await this.db.query(`SELECT id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 AND estado <> 'convertido'`, [cuentaId, hash]);
    if ((lead.rowCount ?? 0) > 0 && !ignorarCliente) throw new ErrorConflicto('Ya existe un lead con ese teléfono.', [{ campo: 'telefono', mensaje: 'Teléfono ya registrado.' }]);
  }

  private async clientesPor(columna: 'telefono_hash' | 'documento_hash', hash: string, cuentaId: string): Promise<ClienteVista[]> {
    const consulta = await this.db.query<FilaCliente>(this.sqlCliente(`WHERE cuenta_id = $1 AND ${columna} = $2`), [cuentaId, hash]);
    return consulta.rows.map((fila) => this.cliente(fila));
  }

  private async clienteEnCuenta(cuentaId: string, id: string): Promise<FilaCliente> {
    const consulta = await this.db.query<FilaCliente>(this.sqlCliente(`WHERE cuenta_id = $1 AND id = $2`), [cuentaId, id]);
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    return fila;
  }

  /** @param conCreadoEn incluye la marca de tiempo que necesita el cursor. */
  private sqlCliente(where: string, conCreadoEn = false): string {
    return `SELECT id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, tipo_documento, documento_cifrado,
      telefono_cifrado, email_cifrado, to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fecha_nacimiento, sexo_genero, direccion_cifrado,
      canal_origen, notas_comerciales, modo_comunicacion, estado, profesional_preferido_id, anonimizada_en, anonimizada_chatwoot_pendiente${conCreadoEn ? ', creado_en' : ''}
      FROM clientes ${where}`;
  }

  private cliente(fila: FilaCliente): ClienteVista {
    return {
      id: fila.id,
      nombres: this.cifrador.descifrar(fila.nombres_cifrado),
      primerApellido: this.cifrador.descifrar(fila.primer_apellido_cifrado),
      segundoApellido: this.cifrador.abrir(fila.segundo_apellido_cifrado),
      tipoDocumento: fila.tipo_documento,
      documento: this.cifrador.abrir(fila.documento_cifrado),
      telefono: this.cifrador.descifrar(fila.telefono_cifrado),
      email: this.cifrador.abrir(fila.email_cifrado),
      fechaNacimiento: fila.fecha_nacimiento,
      sexoGenero: fila.sexo_genero,
      direccion: this.cifrador.abrir(fila.direccion_cifrado),
      canalOrigen: fila.canal_origen,
      notasComerciales: fila.notas_comerciales,
      modoComunicacion: fila.modo_comunicacion,
      estado: fila.estado,
      profesionalPreferidoId: fila.profesional_preferido_id,
      ...(fila.anonimizada_en
        ? { anonimizacion: { en: new Date(fila.anonimizada_en).toISOString(), chatwootPendientes: (fila.anonimizada_chatwoot_pendiente ?? []).map(Number) } }
        : {}),
    };
  }

  private parametrosCliente(valor: ClienteEntrada): unknown[] {
    return [
      this.cifrador.cifrar(valor.nombres),
      this.cifrador.cifrar(valor.primerApellido),
      this.cifrador.sellar(valor.segundoApellido),
      valor.tipoDocumento,
      this.cifrador.sellar(valor.documento),
      valor.documento ? this.sellador.hash(valor.documento) : null,
      this.cifrador.cifrar(valor.telefono),
      this.sellador.hash(valor.telefono),
      this.cifrador.sellar(valor.email),
      valor.fechaNacimiento,
      valor.sexoGenero,
      this.cifrador.sellar(valor.direccion),
      valor.canalOrigen,
      valor.notasComerciales,
      valor.modoComunicacion,
      valor.estado,
    ];
  }

  /**
   * («Guardarlos en el lead», 056): los datos que la asesora guardó
   * en el lead desde la ficha de Chatwoot pasan al cliente SOLO donde este no tiene el suyo (lo que se escribe al
   * convertir, o lo que ya tenía el cliente, manda). Son los mismos sobres del mismo cifrador. El documento va con su
   * tipo y su hash de búsqueda, como pareja. Nombres y primer apellido nunca faltan en un cliente (NOT NULL), así que
   * no se tocan. Dentro de la transacción de la conversión.
   * LLENAR-IA-9NOV, H2: también el celular de contacto (061), si el cliente no tiene el suyo. La identidad
   * (`telefono_cifrado`, `telefono_hash`) no se toca.
   */
  private async rellenarConElLead(
    clienteBd: { query: (texto: string, params: unknown[]) => Promise<unknown> },
    cuentaId: string,
    clienteId: string,
    leadId: string,
    documentoCifrado: string | null,
  ): Promise<void> {
    const hash = documentoCifrado ? this.sellador.hash(this.cifrador.descifrar(documentoCifrado)) : null;
    const sinDocumento = `p.documento_cifrado IS NULL AND p.tipo_documento IS NULL AND l.documento_cifrado IS NOT NULL`;
    try {
      await clienteBd.query(
        `UPDATE clientes p SET
           segundo_apellido_cifrado = coalesce(p.segundo_apellido_cifrado, l.segundo_apellido_cifrado),
           fecha_nacimiento = coalesce(p.fecha_nacimiento, l.fecha_nacimiento),
           email_cifrado = coalesce(p.email_cifrado, l.email_cifrado),
           direccion_cifrado = coalesce(p.direccion_cifrado, l.direccion_cifrado),
           celular_contacto_cifrado = coalesce(p.celular_contacto_cifrado, l.celular_contacto_cifrado),
           tipo_documento = CASE WHEN ${sinDocumento} THEN l.tipo_documento ELSE p.tipo_documento END,
           documento_cifrado = CASE WHEN ${sinDocumento} THEN l.documento_cifrado ELSE p.documento_cifrado END,
           documento_hash = CASE WHEN ${sinDocumento} THEN $4 ELSE p.documento_hash END
         FROM leads l
         WHERE p.id = $1 AND p.cuenta_id = $2 AND l.id = $3 AND l.cuenta_id = $2`,
        [clienteId, cuentaId, leadId, hash],
      );
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe una persona con el documento que tenía el lead. Búscala en la lista.');
      throw error;
    }
  }

  /**
   * El único INSERT de clientes del CRM. `creadoPor`: el usuario del CRM que la crea (`clientes.creado_por`, 179; con
   * ámbito «propios», quien crea un cliente la tiene como suya) o `null` si la crea el sistema sin una persona. Un id
   * que no es de un usuario del CRM queda en `null`: el alta nunca falla por quién la hizo.
   * `ejecutor`: el cliente de una transacción, si la hay (la conversión).
   */
  private async insertarCliente(
    id: string,
    cuentaId: string,
    valor: ClienteEntrada,
    creadoPor: string | null,
    ejecutor: { query: (texto: string, params: unknown[]) => Promise<unknown> } = this.db,
  ): Promise<void> {
    await ejecutor.query(
      `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, tipo_documento,
        documento_cifrado, documento_hash, telefono_cifrado, telefono_hash, email_cifrado, fecha_nacimiento, sexo_genero,
        direccion_cifrado, canal_origen, notas_comerciales, modo_comunicacion, estado, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,(SELECT u.id FROM usuarios u WHERE u.id = $19::uuid))`,
      [id, cuentaId, ...this.parametrosCliente(valor), creadoPor],
    );
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return {};
    return cuerpo as Record<string, unknown>;
  }

  /** lo descifrado de los nombres de los clientes por cuenta (ver {@link nombresClientes}). */
  private readonly cacheNombresClientes = new Map<string, { clientes: Map<string, { en: number; plano: string }>; soltar: NodeJS.Timeout }>();

  /**
   * el nombre completo (en `plano`) de cada cliente de la cuenta, del más reciente al más viejo. Se descifra una
   * vez por cliente y `actualizado_en`; un cambio del cliente lo vuelve a descifrar y uno borrado sale. Vive en la
   * memoria de la API y se suelta sola tras 15 min sin búsquedas (lo mismo que la lista de Leads).
   */
  private async nombresClientes(cuentaId: string): Promise<{ id: string; plano: string }[]> {
    const filas = await this.db.query<{ id: string; actualizado_en: Date }>(
      `SELECT id, actualizado_en FROM clientes WHERE cuenta_id = $1 ORDER BY creado_en DESC, id DESC`,
      [cuentaId],
    );
    const previa = this.cacheNombresClientes.get(cuentaId)?.clientes ?? new Map<string, { en: number; plano: string }>();
    const faltan = filas.rows.filter(f => previa.get(f.id)?.en !== new Date(f.actualizado_en).getTime()).map(f => f.id);
    if (faltan.length > 0) {
      const leidas = await this.db.query<{ id: string; actualizado_en: Date; n: string; a: string; s: string | null }>(
        `SELECT id, actualizado_en, nombres_cifrado AS n, primer_apellido_cifrado AS a, segundo_apellido_cifrado AS s
         FROM clientes WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
        [cuentaId, faltan],
      );
      for (const f of leidas.rows) {
        const nombre = `${this.cifrador.descifrar(f.n)} ${this.cifrador.descifrar(f.a)} ${this.cifrador.abrir(f.s) ?? ''}`;
        previa.set(f.id, { en: new Date(f.actualizado_en).getTime(), plano: this.plano(nombre) });
      }
    }
    const vigentes = new Map<string, { en: number; plano: string }>();
    const salida: { id: string; plano: string }[] = [];
    for (const f of filas.rows) {
      const p = previa.get(f.id);
      if (!p) continue;
      vigentes.set(f.id, p);
      salida.push({ id: f.id, plano: p.plano });
    }
    const anterior = this.cacheNombresClientes.get(cuentaId);
    if (anterior) clearTimeout(anterior.soltar);
    // con `CRM_BUSQUEDA_MEMORIA_MIN=0` no se guarda; si no, se suelta tras esos minutos sin búsquedas.
    const minutos = minutosMemoriaBusqueda();
    if (minutos === 0) {
      this.cacheNombresClientes.delete(cuentaId);
      return salida;
    }
    const soltar = setTimeout(() => this.cacheNombresClientes.delete(cuentaId), minutos * 60_000);
    soltar.unref?.();
    this.cacheNombresClientes.set(cuentaId, { clientes: vigentes, soltar });
    return salida;
  }

  private plano(texto: string): string {
    return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  }
}

/**
 * El borrado de un lead (`DELETE /leads/:id`, permiso `lead:eliminar`), dentro de una transacción que abre quien llama:
 * sus fichas de la IA, sus beneficiarios con sus fichas, y el lead. Lo que cuelga de él con FK (posiciones
 * de pipeline, interacciones/gestiones, puntuaciones, asignaciones…) se va por `ON DELETE CASCADE`. Lo usa también
 * «Quitar número» de «Números por QR» (`chatwoot-botones/numeros-qr.ts`) para no tener dos borrados. La fila de
 * auditoría `lead_eliminado` la deja quien llama. `true` si el lead existía y se borró.
 */
export async function borrarLeadEnTransaccion(
  clienteBd: { query: (sql: string, valores: unknown[]) => Promise<{ rowCount?: number | null }> },
  cuentaId: string,
  id: string,
): Promise<boolean> {
  await clienteBd.query(`DELETE FROM ficha_ia_campos WHERE cuenta_id = $1 AND persona_tipo = 'lead' AND persona_id = $2`, [cuentaId, id]);
  await borrarBeneficiariosDe(clienteBd, cuentaId, 'lead', id);
  const borrado = await clienteBd.query(`DELETE FROM leads WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
  return (borrado.rowCount ?? 0) > 0;
}

/**
 * MODULO-IA : al eliminar al lead o al cliente, se van también sus beneficiarios (las personas para quienes
 * agendó) y las fichas de ellas. `ia_beneficiarios` no tiene FK al solicitante (es polimórfico); las reservas que las
 * nombraban quedan con `beneficiario_id` en null (FK con ON DELETE SET NULL).
 */
export async function borrarBeneficiariosDe(clienteBd: { query: (sql: string, valores: unknown[]) => Promise<unknown> }, cuentaId: string, tipo: 'lead' | 'cliente', id: string): Promise<void> {
  await clienteBd.query(
    `DELETE FROM ficha_ia_campos WHERE cuenta_id = $1 AND persona_tipo = 'beneficiario'
       AND persona_id IN (SELECT b.id FROM ia_beneficiarios b WHERE b.cuenta_id = $1 AND b.solicitante_tipo = $2 AND b.solicitante_id = $3)`,
    [cuentaId, tipo, id],
  );
  await clienteBd.query(`DELETE FROM ia_beneficiarios WHERE cuenta_id = $1 AND solicitante_tipo = $2 AND solicitante_id = $3`, [cuentaId, tipo, id]);
}
