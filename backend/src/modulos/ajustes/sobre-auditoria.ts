import { ZONA_HORARIA } from '../../nucleo/zona';
import type { BaseDatos } from '../../nucleo/base-datos';
import type { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { puedeEfectivo } from '../../nucleo/guardia';
import { definicionInterruptor, rolDeCuentaPorCodigo, type CodigoPermiso } from '../../comun/contratos';
import { SALDO_POR_PROVEEDOR } from '../claves-api/saldos';

type Consultable = Pick<BaseDatos, 'query'>;

/** Lo que hace falta de un evento para decir en palabras sobre qué fue. */
export interface EventoSobre {
  id: string;
  recurso: string;
  recurso_id: string | null;
  antes: Record<string, unknown> | null;
  despues?: Record<string, unknown> | null;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cada recurso que se nombra, con el permiso que hace falta para ver su nombre (el del módulo donde vive). */
const PERMISO_DEL_RECURSO: Readonly<Record<string, CodigoPermiso>> = {
  cliente: 'cliente:leer',
  lead: 'lead:leer',
  cita: 'cita:leer',
  pago: 'pago:leer',
  documental_documento: 'documento:leer',
  usuario: 'usuario:leer',
  servicio: 'servicio:leer',
  campana: 'campana:leer',
  profesional: 'cita:leer',
  orden: 'orden:leer',
  disparador: 'pipeline:leer',
  inventario_producto: 'inventario:gestionar',
  inventario_bodega: 'inventario:gestionar',
};

/** Recursos sin tabla propia que se nombran con lo que guardó su evento. */
const RECURSOS_SIN_REGISTRO = new Set(['saldos_umbrales', 'interruptor']);

/** Día y hora del negocio, cortos: «12 nov, 10:00». */
function cuando(fecha: Date | string): string {
  return new Date(fecha).toLocaleString('es-CO', {
    timeZone: ZONA_HORARIA,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/**
 * «Sobre qué» de cada evento de Auditoría, en palabras: el nombre del cliente o del lead (descifrado aquí, nunca
 * enviado cifrado), el título del documento, el nombre del servicio, de la campaña o de la persona del equipo, y
 * de una cita o un pago, su fecha y hora y su cliente («12 nov, 10:00 · Ana Pérez»). Solo si quien mira tiene el módulo de ese dato: sin él, nada (el
 * panel dice solo el tipo, «Cliente», sin nombre). Nunca un identificador. Un documento borrado se nombra con el
 * título que guardó su evento de borrado.
 */
export async function sobreEventos(
  db: Consultable,
  cifrador: Pick<Cifrador, 'descifrar'> | null,
  contexto: Contexto,
  eventos: readonly EventoSobre[],
): Promise<Map<string, string>> {
  const salida = new Map<string, string>();
  const porRecurso = new Map<string, Set<string>>();
  for (const e of eventos) {
    if (!e.recurso_id || !ES_UUID.test(e.recurso_id) || !(e.recurso in PERMISO_DEL_RECURSO)) continue;
    const ids = porRecurso.get(e.recurso) ?? new Set<string>();
    ids.add(e.recurso_id);
    porRecurso.set(e.recurso, ids);
  }
  if (porRecurso.size === 0 && !eventos.some(e => RECURSOS_SIN_REGISTRO.has(e.recurso))) return salida;

  const puede = new Map<CodigoPermiso, boolean>();
  const tiene = async (permiso: CodigoPermiso): Promise<boolean> => {
    if (!puede.has(permiso)) puede.set(permiso, await puedeEfectivo(db, contexto, permiso));
    return puede.get(permiso)!;
  };
  const abrir = (valor: string | null): string | null => {
    if (!valor || !cifrador) return null;
    try {
      return cifrador.descifrar(valor);
    } catch {
      return null;
    }
  };
  const nombreCliente = (fila: { nombres: string | null; apellido: string | null; anonimizada?: boolean }): string | null => {
    if (fila.anonimizada) return 'Cliente anonimizada';
    const nombre = [abrir(fila.nombres), abrir(fila.apellido)].filter(Boolean).join(' ');
    return nombre || null;
  };
  /** Nombres de un recurso: `id → texto`. */
  const nombres = new Map<string, Map<string, string>>();
  const guardar = (recurso: string, id: string, texto: string | null): void => {
    if (!texto) return;
    const mapa = nombres.get(recurso) ?? new Map<string, string>();
    mapa.set(id, texto);
    nombres.set(recurso, mapa);
  };

  for (const [recurso, conjunto] of porRecurso) {
    if (!(await tiene(PERMISO_DEL_RECURSO[recurso]!))) continue;
    const ids = [...conjunto];
    if (recurso === 'cliente') {
      const filas = await db.query<{ id: string; nombres: string | null; apellido: string | null; anonimizada: boolean }>(
        `SELECT id, nombres_cifrado AS nombres, primer_apellido_cifrado AS apellido, (anonimizada_en IS NOT NULL) AS anonimizada
           FROM clientes WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      for (const f of filas.rows) guardar(recurso, f.id, nombreCliente(f));
    } else if (recurso === 'lead') {
      const filas = await db.query<{ id: string; nombre: string | null }>(`SELECT id, nombre_cifrado AS nombre FROM leads WHERE id = ANY($1::uuid[])`, [ids]);
      for (const f of filas.rows) guardar(recurso, f.id, abrir(f.nombre));
    } else if (recurso === 'orden') {
      // «N.º 25 · Ana Pérez»: el número que se ve en Órdenes y, con el módulo Clientes, de quién es.
      const verCliente = await tiene('cliente:leer');
      const filas = await db.query<{ id: string; numero: number; nombres: string | null; apellido: string | null; anonimizada: boolean }>(
        `SELECT o.id, o.numero, p.nombres_cifrado AS nombres, p.primer_apellido_cifrado AS apellido, (p.anonimizada_en IS NOT NULL) AS anonimizada
           FROM ordenes_servicio o JOIN clientes p ON p.id = o.cliente_id WHERE o.id = ANY($1::uuid[])`,
        [ids],
      );
      for (const f of filas.rows) guardar(recurso, f.id, [`N.º ${f.numero}`, verCliente ? nombreCliente(f) : null].filter(Boolean).join(' · '));
    } else if (recurso === 'cita' || recurso === 'pago') {
      const verCliente = await tiene('cliente:leer');
      const filas = await db.query<{ id: string; fecha: Date | string; nombres: string | null; apellido: string | null; anonimizada: boolean }>(
        recurso === 'cita'
          ? `SELECT c.id, c.inicio AS fecha, p.nombres_cifrado AS nombres, p.primer_apellido_cifrado AS apellido, (p.anonimizada_en IS NOT NULL) AS anonimizada
               FROM citas c JOIN clientes p ON p.id = c.cliente_id WHERE c.id = ANY($1::uuid[])`
          : `SELECT g.id, g.creado_en AS fecha, p.nombres_cifrado AS nombres, p.primer_apellido_cifrado AS apellido, (p.anonimizada_en IS NOT NULL) AS anonimizada
               FROM pagos g JOIN clientes p ON p.id = g.cliente_id WHERE g.id = ANY($1::uuid[])`,
        [ids],
      );
      for (const f of filas.rows) {
        const quien = verCliente ? nombreCliente(f) : null;
        guardar(recurso, f.id, [cuando(f.fecha), quien].filter(Boolean).join(' · '));
      }
    } else {
      const sql: Record<string, string> = {
        documental_documento: `SELECT id, titulo AS texto FROM documental_documentos WHERE id = ANY($1::uuid[])`,
        usuario: `SELECT id, nombre_completo AS texto FROM usuarios WHERE id = ANY($1::uuid[])`,
        servicio: `SELECT id, nombre AS texto FROM servicios WHERE id = ANY($1::uuid[])`,
        campana: `SELECT id, nombre AS texto FROM campanas WHERE id = ANY($1::uuid[])`,
        profesional: `SELECT id, nombre_visible AS texto FROM profesionales WHERE id = ANY($1::uuid[])`,
        disparador: `SELECT id, nombre AS texto FROM disparadores WHERE id = ANY($1::uuid[])`,
        inventario_producto: `SELECT id, nombre AS texto FROM inventario_productos WHERE id = ANY($1::uuid[])`,
        inventario_bodega: `SELECT id, nombre AS texto FROM inventario_bodegas WHERE id = ANY($1::uuid[])`,
      };
      const filas = await db.query<{ id: string; texto: string | null }>(sql[recurso]!, [ids]);
      for (const f of filas.rows) guardar(recurso, f.id, f.texto);
    }
  }

  for (const e of eventos) {
    // El aviso de saldo no tiene registro propio: el servicio va en el evento («ElevenLabs»).
    if (e.recurso === 'saldos_umbrales') {
      const proveedor = e.despues?.['proveedor'] ?? e.antes?.['proveedor'];
      const nombre = typeof proveedor === 'string' ? (SALDO_POR_PROVEEDOR as Record<string, { nombre: string }>)[proveedor]?.nombre : undefined;
      if (nombre) salida.set(e.id, nombre);
      continue;
    }
    // Un interruptor del negocio tampoco: su clave va en el evento y se nombra con el título de su pantalla.
    if (e.recurso === 'interruptor') {
      const clave = e.despues?.['clave'] ?? e.antes?.['clave'];
      const titulo = typeof clave === 'string' ? definicionInterruptor(clave)?.titulo : undefined;
      if (titulo) salida.set(e.id, titulo);
      continue;
    }
    if (!e.recurso_id) continue;
    let texto = nombres.get(e.recurso)?.get(e.recurso_id) ?? null;
    // Una persona eliminada ya no está en su tabla: su evento guardó quién era y su rol («Laura · Asesor comercial»).
    if (!texto && e.recurso === 'usuario' && (await tiene('usuario:leer'))) {
      const codigo = e.antes?.['rolNegocio'] ?? e.antes?.['rol'];
      const rol = typeof codigo === 'string' ? rolDeCuentaPorCodigo(codigo)?.nombre : undefined;
      const persona = typeof e.antes?.['persona'] === 'string' ? (e.antes['persona'] as string).trim() : '';
      const partes = [persona, rol].filter(Boolean);
      if (partes.length) texto = partes.join(' · ');
    }
    // Un documento borrado ya no está en su tabla: su evento de borrado guardó el título.
    if (!texto && e.recurso === 'documental_documento' && typeof e.antes?.['titulo'] === 'string' && (await tiene('documento:leer'))) {
      texto = e.antes['titulo'] as string;
    }
    if (texto) salida.set(e.id, texto);
  }
  // Los demás eventos del mismo documento borrado también lo nombran.
  const titulosBorrados = new Map<string, string>();
  for (const e of eventos) if (e.recurso === 'documental_documento' && e.recurso_id && salida.has(e.id)) titulosBorrados.set(e.recurso_id, salida.get(e.id)!);
  for (const e of eventos) if (e.recurso === 'documental_documento' && e.recurso_id && !salida.has(e.id) && titulosBorrados.has(e.recurso_id)) salida.set(e.id, titulosBorrados.get(e.recurso_id)!);
  return salida;
}
