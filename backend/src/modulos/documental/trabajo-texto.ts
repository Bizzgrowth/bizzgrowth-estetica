import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  TIPOS_ARCHIVO_CON_LECTURA,
  type EstadoLecturaTexto,
  type ProgresoLecturaTexto,
  type ResultadoPedirLectura,
  type TipoArchivoDocumento,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { exigirCuenta } from '../exigir';
import { exigirPermiso } from './acceso-documental';
import { extraerTexto, type ResultadoLectura } from './extraer-texto';
import { descifrarArchivo, limpiarTextoLeido } from './reglas-documental';

/** Cada cuánto mira la cola el worker cuando no hay nada. */
export const CADA_MS = 10_000;
/** Documentos por vuelta, como mucho; si quedan más, la siguiente vuelta empieza enseguida. */
export const POR_VUELTA = 20;
/** Un documento que lleva más de esto «leyendo» se da por abandonado (el proceso se reinició) y se retoma. */
export const MINUTOS_ABANDONO = 10;
/** Veces que se toma un documento antes de dejarlo en error. */
export const INTENTOS_MAXIMOS = 3;

type Consultable = Pick<BaseDatos, 'query'>;
export type Lector = (tipo: TipoArchivoDocumento, bytes: Uint8Array) => Promise<ResultadoLectura>;

interface FilaTomada {
  id: string;
  cuenta_id: string;
  texto_intentos: number;
}

/**
 * Lectura del texto de los PDF y de los Word (.docx) de Documentos, en segundo plano.
 *
 * La cola vive en la base (`documental_documentos.texto_estado`, 173), no en Redis: la subida solo marca el documento
 * como `pendiente` y responde; el worker (o el proceso único en `todo`) toma uno a la vez con `FOR UPDATE SKIP
 * LOCKED`, lo descifra, lee su texto en un hilo aparte con topes ({@link extraerTexto}) y lo guarda en `texto`; el
 * disparador de la 043 recalcula `busqueda`. Así la búsqueda de texto completo y el asistente de documentos ven el
 * contenido del PDF como ven el de un .txt.
 *
 * - Lo que quedó «leyendo» más de {@link MINUTOS_ABANDONO} minutos se retoma; al intento {@link INTENTOS_MAXIMOS}
 *   queda en `error`.
 * - Categorías sensibles (contratos, nómina): `reservado`, sin texto, salvo que Dirección encienda «El asistente lee su
 *   contenido» en esa categoría (`documental_categorias.asistente_lee`, 182): entonces se leen como las demás, también
 *   sus .txt.
 * - Categorías negocios: no tienen archivo; nunca entran a la cola.
 * - Cada lectura terminada queda en la auditoría (estado, páginas y largo; nunca el contenido).
 *
 * «Leer el texto de los documentos ya subidos» ({@link pedir}) pone en la cola los PDF y Word que nunca se leyeron o
 * que fallaron; {@link progreso} cuenta cómo va.
 */
@Injectable()
export class TrabajoTextoDocumental implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TextoDocumental');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<number> | null = null;
  /** Quién lee el archivo. Las pruebas lo cambian por uno falso cuando no prueban la lectura en sí. */
  lector: Lector = (tipo, bytes) => extraerTexto(tipo, bytes);

  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso' | 'cifradoClave'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  onModuleInit(): void {
    // En `api` no se lee: lo hace el worker, para que un PDF pesado no frene al proceso que atiende el panel.
    if (this.configuracion.modoProceso === 'api') return;
    this.programar(CADA_MS);
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(espera: number): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.vuelta().then(leidos => this.programar(leidos >= POR_VUELTA ? 0 : CADA_MS));
    }, espera);
    this.temporizador.unref?.();
  }

  /** Una vuelta: hasta {@link POR_VUELTA} documentos. Nunca dos a la vez y nunca lanza. Devuelve cuántos tomó. */
  vuelta(): Promise<number> {
    if (this.enCurso) return Promise.resolve(0);
    this.enCurso = (async () => {
      let tomados = 0;
      while (!this.detenido && tomados < POR_VUELTA && (await this.siguiente())) tomados += 1;
      return tomados;
    })()
      .catch(error => {
        this.log.error(`La lectura de texto de documentos falló: ${(error as Error).message}`);
        return 0;
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  /** Toma el siguiente documento de la cola y lo lee. Falso si la cola está vacía. */
  async siguiente(): Promise<boolean> {
    const tomada = (await this.db.query<FilaTomada>(
      `UPDATE documental_documentos d
          SET texto_estado = 'leyendo', texto_intentos = d.texto_intentos + 1, texto_tomado_en = now()
        WHERE d.id = (
          SELECT id FROM documental_documentos
           WHERE texto_estado = 'pendiente'
              OR (texto_estado = 'leyendo' AND texto_tomado_en < now() - make_interval(mins => $1))
           ORDER BY creado_en, id
           LIMIT 1
           FOR UPDATE SKIP LOCKED)
        RETURNING d.id, d.cuenta_id, d.texto_intentos`,
      [MINUTOS_ABANDONO],
    )).rows[0];
    if (!tomada) return false;
    const resultado =
      Number(tomada.texto_intentos) > INTENTOS_MAXIMOS
        ? ({ estado: 'error', detalle: 'No pudimos leer el texto de este archivo tras varios intentos.' } as const)
        : await this.leer(tomada.id);
    await this.guardar(tomada, resultado);
    return true;
  }

  /** Descifra el archivo y lo lee; `reservado` si su categoría es sensible y no se lee. Nunca lanza. */
  private async leer(documentoId: string): Promise<ResultadoLectura | { estado: 'reservado' }> {
    try {
      const fila = (await this.db.query<{ tipo_mime: TipoArchivoDocumento; contenido: Buffer | Uint8Array; sensible: boolean; negocio: boolean; asistente_lee: boolean }>(
        `SELECT a.tipo_mime, a.contenido, c.sensible, c.negocio, c.asistente_lee
           FROM documental_archivos a
           JOIN documental_documentos d ON d.id = a.documento_id
           JOIN documental_categorias c ON c.codigo = d.categoria
          WHERE a.documento_id = $1`,
        [documentoId],
      )).rows[0];
      const esTexto = fila?.tipo_mime === 'text/plain';
      if (!fila || fila.negocio || (!esTexto && !TIPOS_ARCHIVO_CON_LECTURA.includes(fila.tipo_mime))) {
        return { estado: 'error', detalle: 'Este documento no tiene un PDF o un Word que leer.' };
      }
      if (fila.sensible && !fila.asistente_lee) return { estado: 'reservado' };
      const bytes = descifrarArchivo(this.configuracion.cifradoClave, documentoId, Buffer.from(fila.contenido));
      // Un .txt de una categoría sensible que se empezó a leer: su texto tal cual, como al subirlo.
      if (esTexto) return { estado: 'leido', texto: limpiarTextoLeido(new TextDecoder('utf-8').decode(bytes)), paginas: null, detalle: null };
      return await this.lector(fila.tipo_mime, bytes);
    } catch (error) {
      this.log.warn(`No se pudo leer el documento ${documentoId}: ${(error as Error).name}`);
      return { estado: 'error', detalle: 'No pudimos leer el texto de este archivo.' };
    }
  }

  /** Guarda el resultado si nadie volvió a pedir la lectura entre tanto, y lo deja en la auditoría. */
  private async guardar(tomada: FilaTomada, resultado: ResultadoLectura | { estado: 'reservado' }): Promise<void> {
    const texto = resultado.estado === 'leido' ? resultado.texto || null : null;
    const paginas = resultado.estado === 'leido' || resultado.estado === 'sin_texto' ? resultado.paginas : null;
    const detalle = resultado.estado === 'reservado' ? null : resultado.detalle;
    const guardado = await this.db.query(
      `UPDATE documental_documentos
          SET texto = $2, texto_estado = $3, texto_paginas = $4, texto_detalle = $5, texto_leido_en = now(), texto_tomado_en = NULL
        WHERE id = $1 AND texto_estado = 'leyendo'`,
      [tomada.id, texto, resultado.estado, paginas, detalle],
    );
    if ((guardado.rowCount ?? 0) === 0) return;
    await this.auditor.registrar({
      cuentaId: tomada.cuenta_id,
      actorId: null,
      accion: 'documental_texto_leido',
      recurso: 'documental_documento',
      recursoId: tomada.id,
      despues: { estado: resultado.estado, paginas, caracteres: texto?.length ?? 0, intento: Number(tomada.texto_intentos) },
      solicitudId: randomUUID(),
    });
  }

  /**
   * «Leer el texto de los documentos ya subidos»: pone en la cola los PDF y Word de la cuenta que nunca se leyeron o
   * que fallaron (los de categorías sensibles quedan `reservado` sin pasar por la cola). Lo que ya está en la cola, leído
   * o sin texto legible no se toca. Queda en la auditoría con quién lo pidió y cuántos entraron.
   */
  async pedir(contexto: Contexto): Promise<ResultadoPedirLectura> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    const candidatos = `FROM documental_archivos a, documental_categorias c
        WHERE a.documento_id = d.id AND c.codigo = d.categoria AND d.cuenta_id = $1 AND NOT c.negocio
          AND a.tipo_mime = ANY($2::text[]) AND (d.texto_estado IS NULL OR d.texto_estado = 'error')`;
    const reservados = await this.db.query(
      `UPDATE documental_documentos d SET texto_estado = 'reservado', texto = NULL, texto_detalle = NULL, texto_leido_en = now()
         ${candidatos} AND c.sensible AND NOT c.asistente_lee`,
      [cuentaId, TIPOS_ARCHIVO_CON_LECTURA],
    );
    const pedidos = await this.db.query(
      `UPDATE documental_documentos d SET texto_estado = 'pendiente', texto_intentos = 0, texto_detalle = NULL, texto_tomado_en = NULL
         ${candidatos} AND (NOT c.sensible OR c.asistente_lee)`,
      [cuentaId, TIPOS_ARCHIVO_CON_LECTURA],
    );
    const progreso = await this.contar(cuentaId);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_lectura_texto_pedida',
      recurso: 'documental_documento',
      recursoId: null,
      despues: { pedidos: pedidos.rowCount ?? 0, reservados: reservados.rowCount ?? 0, total: progreso.total },
      solicitudId: contexto.solicitudId,
    });
    return { pedidos: pedidos.rowCount ?? 0, progreso };
  }

  async progreso(contexto: Contexto): Promise<ProgresoLecturaTexto> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    return this.contar(cuentaId);
  }

  private async contar(cuentaId: string): Promise<ProgresoLecturaTexto> {
    const filas = await this.db.query<{ estado: EstadoLecturaTexto | null; cuantos: string | number }>(
      `SELECT d.texto_estado AS estado, count(*) AS cuantos
         FROM documental_documentos d JOIN documental_archivos a ON a.documento_id = d.id
        WHERE d.cuenta_id = $1 AND a.tipo_mime = ANY($2::text[])
        GROUP BY d.texto_estado`,
      [cuentaId, TIPOS_ARCHIVO_CON_LECTURA],
    );
    const de = (estado: EstadoLecturaTexto | null) => Number(filas.rows.find(f => f.estado === estado)?.cuantos ?? 0);
    return {
      total: filas.rows.reduce((suma, f) => suma + Number(f.cuantos), 0),
      sinLeer: de(null),
      enCola: de('pendiente') + de('leyendo'),
      leidos: de('leido'),
      sinTexto: de('sin_texto'),
      errores: de('error'),
      reservados: de('reservado'),
    };
  }
}
