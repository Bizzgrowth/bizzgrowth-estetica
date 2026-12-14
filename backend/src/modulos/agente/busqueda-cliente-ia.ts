import { Inject, Injectable } from '@nestjs/common';
import {
  LARGO_BUSQUEDA_CLIENTE_IA_MAX,
  LARGO_NOMBRE_BUSQUEDA_IA_MIN,
  PERSONAS_BUSQUEDA_IA_MAX,
  type TipoBusquedaClienteIa,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { ErrorValidacion } from '../../nucleo/errores-http';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { normalizarTelefono } from '../crm/telefono-normalizado';

/**
 * Búsqueda por cliente en «Respuestas de la IA» (31B:
 * «filtra por cliente (nombre o teléfono)»).
 *
 * Se resuelve en el servidor contra lo que el CRM ya tiene, sin guardar nada
 * nuevo:
 *
 * - **Teléfono, exacto.** Se normaliza con la misma regla del alta y del
 *   control de duplicados (`normalizarTelefono`: «300 111 0201»,
 *   «+57 300 111 0201», «573001110201» y «(300) 111-0201» son el mismo) y se
 *   compara su HMAC (`SelladorBusqueda`) con el `identidadHash` de cada
 *   conversación que lee el CRM y con el `telefono_hash` de leads y clientes.
 *   Encuentra la conversación aunque la persona no tenga ficha.
 * - **Nombre, por un trozo, sin tildes ni mayúsculas.** El nombre está cifrado
 *   en `leads` y `clientes`, así que se abre en memoria para comparar (como
 *   la búsqueda de clientes de `CasosCrm`), entre los
 *   {@link PERSONAS_BUSQUEDA_IA_MAX} más recientes de cada tabla. Encuentra las
 *   conversaciones de las personas que tienen ficha en el CRM.
 *
 * Una conversación es de una persona con la misma regla que la ficha
 * (`CasosConversaciones.deLaPersona`): el agente la enlazó a alguno de sus ids
 * (atributo `ficha_crm`) o el hash de su teléfono es el de la persona. Una
 * cliente arrastra sus leads y un lead convertido, su cliente.
 *
 * El término no sale de aquí: ni a la auditoría ni a los registros. La
 * auditoría guarda solo el tipo («telefono» o «nombre»).
 */

export type BusquedaCliente = { tipo: 'telefono'; telefono: string } | { tipo: 'nombre'; nombre: string };

/** Solo dígitos, espacios, paréntesis, guiones, puntos y un «+» inicial: lo escribió como teléfono. */
const FORMA_DE_TELEFONO = /^\+?[\d\s().-]+$/;
/** Dígitos mínimos (con el indicativo) de un teléfono que se busca. */
const DIGITOS_TELEFONO_MIN = 7;

/** Minúsculas, sin tildes ni diéresis (la «ñ» queda «n»), con los espacios juntados. */
export function sinTildes(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** El término de la búsqueda, validado. `null` si no se buscó nada. */
export function leerBusquedaCliente(valor: unknown): BusquedaCliente | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string') {
    throw new ErrorValidacion('Búsqueda inválida.', [{ campo: 'cliente', mensaje: 'Escribe un nombre o un teléfono.' }]);
  }
  const crudo = valor.trim();
  if (!crudo) return null;
  if (Array.from(crudo).length > LARGO_BUSQUEDA_CLIENTE_IA_MAX) {
    throw new ErrorValidacion('Búsqueda demasiado larga.', [{ campo: 'cliente', mensaje: `Como mucho ${LARGO_BUSQUEDA_CLIENTE_IA_MAX} caracteres.` }]);
  }
  if (FORMA_DE_TELEFONO.test(crudo)) {
    const telefono = normalizarTelefono(crudo);
    // «+57» solo es un E.164 válido para la regla del CRM, pero no es el teléfono de nadie.
    if (!telefono || telefono.length - 1 < DIGITOS_TELEFONO_MIN) {
      throw new ErrorValidacion('Teléfono inválido.', [{ campo: 'cliente', mensaje: 'Escribe el teléfono completo, con o sin +57.' }]);
    }
    return { tipo: 'telefono', telefono };
  }
  const nombre = sinTildes(crudo);
  if (Array.from(nombre.replace(/[^\p{L}]/gu, '')).length < LARGO_NOMBRE_BUSQUEDA_IA_MIN) {
    throw new ErrorValidacion('Nombre muy corto.', [
      { campo: 'cliente', mensaje: `Escribe al menos ${LARGO_NOMBRE_BUSQUEDA_IA_MIN} letras del nombre, o el teléfono.` },
    ]);
  }
  return { tipo: 'nombre', nombre };
}

/** Las claves de una o varias personas: sus ids (cliente y leads) y los hashes de sus teléfonos. */
export interface ClavesPersonas {
  ids: Set<string>;
  hashes: Set<string>;
}

/** Las conversaciones de esas personas, por la ficha que puso el agente o por el hash del teléfono. */
export function conversacionesDe(conversaciones: readonly ConversacionDerivada[], claves: ClavesPersonas): Set<number> {
  const salida = new Set<number>();
  for (const c of conversaciones) {
    if ((c.ficha && claves.ids.has(c.ficha.id.toLowerCase())) || (c.identidadHash !== null && claves.hashes.has(c.identidadHash))) {
      salida.add(c.id);
    }
  }
  return salida;
}

export interface ResultadoBusquedaCliente {
  tipo: TipoBusquedaClienteIa;
  conversaciones: Set<number>;
  truncada: boolean;
}

interface FilaPersona {
  id: string;
  telefono_hash: string | null;
}

@Injectable()
export class BuscadorClientesIa {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(SelladorBusqueda) private readonly sellador: SelladorBusqueda,
  ) {}

  /** Las conversaciones (de las que lee el CRM) de quien coincide con la búsqueda, en la cuenta. */
  async buscar(cuentaId: string, busqueda: BusquedaCliente, conversaciones: readonly ConversacionDerivada[]): Promise<ResultadoBusquedaCliente> {
    if (busqueda.tipo === 'telefono') {
      const hash = this.sellador.hash(busqueda.telefono);
      const leads = await this.db.query<FilaPersona>(`SELECT id, telefono_hash FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2`, [cuentaId, hash]);
      const clientes = await this.db.query<FilaPersona>(`SELECT id, telefono_hash FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2`, [
        cuentaId,
        hash,
      ]);
      const claves = await this.cerrar(
        cuentaId,
        leads.rows.map(f => f.id),
        clientes.rows.map(f => f.id),
      );
      // Aunque no tenga ficha: la conversación de ese teléfono es suya.
      claves.hashes.add(hash);
      return { tipo: 'telefono', conversaciones: conversacionesDe(conversaciones, claves), truncada: false };
    }

    const aguja = busqueda.nombre;
    const leads = await this.db.query<{ id: string; nombre_cifrado: string }>(
      `SELECT id, nombre_cifrado FROM leads WHERE cuenta_id = $1 ORDER BY creado_en DESC, id DESC LIMIT ${PERSONAS_BUSQUEDA_IA_MAX}`,
      [cuentaId],
    );
    const clientes = await this.db.query<{
      id: string;
      nombres_cifrado: string;
      primer_apellido_cifrado: string;
      segundo_apellido_cifrado: string | null;
    }>(
      `SELECT id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado FROM clientes
        WHERE cuenta_id = $1 ORDER BY creado_en DESC, id DESC LIMIT ${PERSONAS_BUSQUEDA_IA_MAX}`,
      [cuentaId],
    );
    const leadsQueCoinciden = leads.rows.filter(f => this.coincide(this.abrir(f.nombre_cifrado), aguja)).map(f => f.id);
    const clientesQueCoinciden = clientes.rows
      .filter(f =>
        this.coincide(
          [this.abrir(f.nombres_cifrado), this.abrir(f.primer_apellido_cifrado), this.abrir(f.segundo_apellido_cifrado)].filter(Boolean).join(' '),
          aguja,
        ),
      )
      .map(f => f.id);
    const claves = await this.cerrar(cuentaId, leadsQueCoinciden, clientesQueCoinciden);
    return {
      tipo: 'nombre',
      conversaciones: conversacionesDe(conversaciones, claves),
      truncada: leads.rows.length >= PERSONAS_BUSQUEDA_IA_MAX || clientes.rows.length >= PERSONAS_BUSQUEDA_IA_MAX,
    };
  }

  private coincide(nombre: string, aguja: string): boolean {
    return nombre !== '' && sinTildes(nombre).includes(aguja);
  }

  /** Un sobre que no abre (clave rotada, dato corrupto) no tumba la búsqueda: esa persona no coincide. */
  private abrir(sobre: string | null): string {
    if (!sobre) return '';
    try {
      return this.cifrador.descifrar(sobre);
    } catch {
      return '';
    }
  }

  /**
   * Las claves de esas personas con las que van con ellas: un cliente con
   * sus leads (`leads.cliente_id`) y un lead convertido con su cliente, como
   * la ficha del cliente en el CRM.
   */
  private async cerrar(cuentaId: string, leadIds: readonly string[], clienteIds: readonly string[]): Promise<ClavesPersonas> {
    const claves: ClavesPersonas = { ids: new Set(), hashes: new Set() };
    if (leadIds.length === 0 && clienteIds.length === 0) return claves;
    const clientes = await this.db.query<FilaPersona>(
      `SELECT p.id, p.telefono_hash FROM clientes p
        WHERE p.cuenta_id = $1
          AND (p.id = ANY($2::uuid[])
               OR p.id IN (SELECT l.cliente_id FROM leads l WHERE l.cuenta_id = $1 AND l.id = ANY($3::uuid[]) AND l.cliente_id IS NOT NULL))`,
      [cuentaId, [...clienteIds], [...leadIds]],
    );
    const todosLosClientes = clientes.rows.map(f => f.id);
    const leads = await this.db.query<FilaPersona>(
      `SELECT id, telefono_hash FROM leads WHERE cuenta_id = $1 AND (id = ANY($2::uuid[]) OR cliente_id = ANY($3::uuid[]))`,
      [cuentaId, [...leadIds], todosLosClientes],
    );
    for (const fila of [...clientes.rows, ...leads.rows]) {
      claves.ids.add(fila.id.toLowerCase());
      if (fila.telefono_hash) claves.hashes.add(fila.telefono_hash);
    }
    return claves;
  }
}
