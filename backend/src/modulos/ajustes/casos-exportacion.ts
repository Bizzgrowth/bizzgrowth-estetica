import { inicioDiaEnZona, diaEnZona } from '../../nucleo/zona';
import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';

/**
 * Lo que el negocio puede exportar: su información operativa en el CRM.
 *
 * El contrato pide la capacidad, no un catálogo: «EL CLIENTE contará con
 * capacidad de: (…) h) Exportar información», y que ni una
 * suspensión por mora pueda «Bloquear la exportación de información de EL
 * CLIENTE». Lo demás que antes salía aquí (órdenes, cortes del
 * agente, lista de exclusión, conversaciones de Chatwoot, auditoría, JSON)
 * no hace falta en una pantalla: las bases de datos y las
 * conversaciones las entrega el proveedor al terminar.
 */
export const ENTIDADES = ['clientes', 'leads', 'citas'] as const;
export type Entidad = (typeof ENTIDADES)[number];

/** Tope de filas por archivo: evita que una descarga tumbe la API. */
export const TOPE_FILAS = 10_000;

/** Rango máximo de fechas de una exportación. */
const DIAS_MAXIMOS = 366;

/** Columnas del CSV de cada entidad, en orden. */
export const COLUMNAS: Readonly<Record<Entidad, readonly string[]>> = {
  clientes: [
    'id', 'nombres', 'primer_apellido', 'segundo_apellido', 'tipo_documento', 'documento', 'telefono', 'email',
    'fecha_nacimiento', 'canal_origen', 'modo_comunicacion', 'estado', 'creado_en',
  ],
  leads: ['id', 'nombre', 'telefono', 'canal', 'estado', 'cliente_id', 'notas', 'creado_en'],
  citas: ['id', 'cliente_id', 'profesional_id', 'tipo', 'motivo', 'inicio', 'fin', 'estado', 'intentos_confirmacion', 'creado_en'],
};

type Valor = string | number | boolean | null;

/** Lo que devuelve `GET /api/exportar/:entidad`. */
export interface ArchivoExportado {
  entidad: Entidad;
  nombre: string;
  /** El CSV tal cual (UTF-8 con BOM). */
  contenido: string;
  filas: number;
  /** Lo que la persona debe saber del archivo (p. ej. que el tope lo cortó). */
  avisos: string[];
}

interface Filtros {
  /** AAAA-MM-DD, días del negocio; null = sin límite. */
  desde: string | null;
  hasta: string | null;
  /** Instantes que corresponden: [inicio, fin), fin = el día siguiente a `hasta` a las 00:00 del negocio. */
  inicio: Date | null;
  fin: Date | null;
}

/**
 * Exportar información: clientes, leads y citas de la cuenta, en
 * CSV, con un rango de fechas opcional.
 *
 * Son datos personales (protección de datos; el negocio es quien responde por ellos), así que:
 * - en la base siguen cifrados; se descifran solo para armar el archivo;
 * - solo exporta quien tiene el permiso del módulo, `exportar:gestionar`
 *   (la guardia responde 403 a los demás);
 * - cada exportación queda en la auditoría (, «logs suficientes para
 *   permitir trazabilidad»): quién, qué entidad, qué rango, cuántas filas y el
 *   SHA-256 del archivo, para poder comprobar después cuál salió.
 */
@Injectable()
export class CasosExportacion {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(Auditor) private readonly auditor: Auditor,
  ) {}

  async exportar(contexto: Contexto, entidadCruda: unknown, consulta: Record<string, unknown> = {}): Promise<ArchivoExportado> {
    const entidad = this.leerEntidad(entidadCruda);
    const cuentaId = exigirCuenta(contexto);
    const filtros = this.leerFiltros(consulta);
    const generadoEn = new Date().toISOString();

    const { filas, truncado } = await this.datos(entidad, cuentaId, filtros);
    const contenido = this.aCsv([...COLUMNAS[entidad]], filas);
    const sha256 = createHash('sha256').update(contenido, 'utf8').digest('hex');

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'datos_exportados',
      recurso: entidad,
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: {
        entidad,
        formato: 'csv',
        filas: filas.length,
        sha256,
        bytes: Buffer.byteLength(contenido, 'utf8'),
        truncado,
        filtros: { desde: filtros.desde, hasta: filtros.hasta },
      },
    });

    const tope = TOPE_FILAS.toLocaleString('es-CO');
    return {
      entidad,
      nombre: this.nombre(entidad, filtros, generadoEn),
      contenido,
      filas: filas.length,
      avisos: truncado ? [`El archivo trae solo los ${tope} registros más recientes. Para el resto, elige un rango de fechas más corto.`] : [],
    };
  }

  /** `$2`/`$3`: inicio y fin del rango, o null. Se piden TOPE_FILAS + 1 para saber si el tope cortó. */
  private rango(columna: string): string {
    return `AND ($2::timestamptz IS NULL OR ${columna} >= $2::timestamptz) AND ($3::timestamptz IS NULL OR ${columna} < $3::timestamptz)`;
  }

  private async datos(entidad: Entidad, cuentaId: string, filtros: Filtros): Promise<{ filas: Valor[][]; truncado: boolean }> {
    const params = [cuentaId, filtros.inicio?.toISOString() ?? null, filtros.fin?.toISOString() ?? null];
    const limite = TOPE_FILAS + 1;
    const recortar = <T>(filas: T[]): { filas: T[]; truncado: boolean } =>
      filas.length > TOPE_FILAS ? { filas: filas.slice(0, TOPE_FILAS), truncado: true } : { filas, truncado: false };

    if (entidad === 'clientes') {
      const consulta = await this.db.query<{
        id: string; nombres_cifrado: string; primer_apellido_cifrado: string; segundo_apellido_cifrado: string | null;
        tipo_documento: string | null; documento_cifrado: string | null; telefono_cifrado: string; email_cifrado: string | null;
        fecha_nacimiento: string | null; canal_origen: string; modo_comunicacion: string; estado: string; creado_en: Date;
      }>(
        `SELECT id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, tipo_documento,
                documento_cifrado, telefono_cifrado, email_cifrado,
                to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fecha_nacimiento,
                canal_origen, modo_comunicacion, estado, creado_en
         FROM clientes WHERE cuenta_id = $1 ${this.rango('creado_en')}
         ORDER BY creado_en DESC LIMIT ${limite}`,
        params,
      );
      const r = recortar(consulta.rows);
      return {
        truncado: r.truncado,
        filas: r.filas.map(f => [
          f.id,
          this.cifrador.descifrar(f.nombres_cifrado),
          this.cifrador.descifrar(f.primer_apellido_cifrado),
          this.cifrador.abrir(f.segundo_apellido_cifrado),
          f.tipo_documento,
          this.cifrador.abrir(f.documento_cifrado),
          this.cifrador.descifrar(f.telefono_cifrado),
          this.cifrador.abrir(f.email_cifrado),
          f.fecha_nacimiento,
          f.canal_origen,
          f.modo_comunicacion,
          f.estado,
          iso(f.creado_en),
        ]),
      };
    }

    if (entidad === 'leads') {
      const consulta = await this.db.query<{
        id: string; nombre_cifrado: string; telefono_cifrado: string; canal: string;
        estado: string; cliente_id: string | null; notas: string | null; creado_en: Date;
      }>(
        `SELECT id, nombre_cifrado, telefono_cifrado, canal, estado, cliente_id, notas, creado_en
         FROM leads WHERE cuenta_id = $1 ${this.rango('creado_en')}
         ORDER BY creado_en DESC LIMIT ${limite}`,
        params,
      );
      const r = recortar(consulta.rows);
      return {
        truncado: r.truncado,
        filas: r.filas.map(f => [
          f.id,
          this.cifrador.descifrar(f.nombre_cifrado),
          this.cifrador.descifrar(f.telefono_cifrado),
          f.canal,
          f.estado,
          f.cliente_id,
          f.notas,
          iso(f.creado_en),
        ]),
      };
    }

    const consulta = await this.db.query<{
      id: string; cliente_id: string; profesional_id: string; tipo: string; motivo: string;
      inicio: Date; fin: Date; estado: string; intentos_confirmacion: number; creado_en: Date;
    }>(
      `SELECT id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado, intentos_confirmacion, creado_en
       FROM citas WHERE cuenta_id = $1 ${this.rango('inicio')}
       ORDER BY inicio DESC LIMIT ${limite}`,
      params,
    );
    const r = recortar(consulta.rows);
    return {
      truncado: r.truncado,
      filas: r.filas.map(f => [
        f.id, f.cliente_id, f.profesional_id, f.tipo, f.motivo,
        iso(f.inicio), iso(f.fin), f.estado, f.intentos_confirmacion, iso(f.creado_en),
      ]),
    };
  }

  /**
   * CSV con comillas siempre y BOM al inicio.
   *
   * El BOM es lo que hace que Excel reconozca UTF-8; sin él, las tildes de los
   * nombres salen rotas, y esto lo va a abrir alguien del negocio en Excel.
   *
   * Por lo mismo hay que neutralizar las fórmulas: los nombres y las notas los
   * escribe cualquiera desde el panel o desde un chat, así que alguien podría
   * registrarse como «=HYPERLINK(...)» y Excel lo ejecutaría al abrir el
   * archivo en el computador del negocio. Se antepone un apóstrofo, que
   * Excel entiende como «esto es texto» y no muestra en la celda.
   */
  private aCsv(cabecera: string[], filas: Valor[][]): string {
    const escapar = (valor: Valor): string => {
      let texto = String(valor ?? '');
      if (/^[=+\-@\t\r]/u.test(texto)) texto = `'${texto}`;
      return `"${texto.replace(/"/gu, '""')}"`;
    };
    const lineas = [
      cabecera.map(escapar).join(','),
      ...filas.map(fila => fila.map(escapar).join(',')),
    ];
    // Se construye con fromCharCode para no dejar un carácter invisible en el
    // fuente, que confunde a quien lo lea y al linter.
    const bom = String.fromCharCode(0xfeff);
    return bom + lineas.join('\r\n');
  }

  private nombre(entidad: Entidad, filtros: Filtros, generadoEn: string): string {
    const rango = filtros.desde || filtros.hasta ? `${filtros.desde ?? 'inicio'}_${filtros.hasta ?? 'hoy'}` : generadoEn.slice(0, 10);
    return `${entidad}-${rango}.csv`;
  }

  private leerEntidad(valor: unknown): Entidad {
    if (typeof valor !== 'string' || !(ENTIDADES as readonly string[]).includes(valor)) {
      throw new ErrorValidacion('Entidad no exportable.', [
        { campo: 'entidad', mensaje: `Usa: ${ENTIDADES.join(', ')}.` },
      ]);
    }
    return valor as Entidad;
  }

  private leerFiltros(consulta: Record<string, unknown>): Filtros {
    const detalles: { campo: string; mensaje: string }[] = [];
    const texto = (clave: string): string => {
      const valor = consulta[clave];
      return typeof valor === 'string' ? valor.trim() : '';
    };

    const desde = texto('desde') || null;
    const hasta = texto('hasta') || null;
    const inicio = desde ? diaBogota(desde) : null;
    const finDia = hasta ? diaBogota(hasta) : null;
    if (desde && !inicio) detalles.push({ campo: 'desde', mensaje: 'Una fecha AAAA-MM-DD.' });
    if (hasta && !finDia) detalles.push({ campo: 'hasta', mensaje: 'Una fecha AAAA-MM-DD.' });
    const fin = finDia ? new Date(finDia.getTime() + 24 * 3_600_000) : null;
    if (inicio && fin && inicio >= fin) detalles.push({ campo: 'hasta', mensaje: '«Hasta» no puede ser anterior a «Desde».' });
    if (inicio && fin && fin.getTime() - inicio.getTime() > DIAS_MAXIMOS * 24 * 3_600_000) {
      detalles.push({ campo: 'hasta', mensaje: `El rango no puede pasar de ${DIAS_MAXIMOS} días.` });
    }

    if (detalles.length > 0) throw new ErrorValidacion('Revisa las fechas.', detalles);
    return { desde, hasta, inicio, fin };
  }
}

/** Medianoche de un día en la zona del negocio. null si no es una fecha real. */
function diaBogota(valor: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  const fecha = inicioDiaEnZona(valor);
  if (Number.isNaN(fecha.getTime())) return null;
  // «» no es un día: Date lo pasaría al 2 de marzo.
  const deVuelta = diaEnZona(fecha);
  return deVuelta === valor ? fecha : null;
}

function iso(fecha: Date | string): string {
  return (fecha instanceof Date ? fecha : new Date(fecha)).toISOString();
}
