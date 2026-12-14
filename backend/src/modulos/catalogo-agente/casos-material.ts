import { createHash, randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  TAMANO_MAXIMO_MATERIAL,
  validarCargaMaterial,
  validarCargaPromocionBorrador,
  type ArchivoMaterialAgente,
  type ListaMaterialAgente,
  type MaterialAgente,
  type MaterialAgenteVista,
  type MimeMaterialAgente,
  type RespuestaMaterialAgente,
  type ResultadoCarga,
  type TipoMaterialAgente,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { documentosParaElAgente } from '../documental/envio-documental';
import { exigirCuenta } from '../exigir';
import { SincronizadorRespuestasRapidas } from '../respuestas-rapidas/sincronizador-respuestas-rapidas';

/*
 * (fase 2): el material que la IA puede enviar (migración 134) y los borradores de promoción de la
 * carga. La carga (script con `CRM_TOKEN_CARGA_CATALOGO`) lo deja por confirmar y apagado; el panel («Inteligencia
 * artificial › Material para enviar», `ia:gestionar`) lo enciende, y encenderlo lo confirma; el agente solo ve lo encendido.
 */

interface FilaMaterial {
  id: string;
  clave: string;
  tipo: TipoMaterialAgente;
  titulo: string;
  cuando_enviar: string;
  texto_al_enviar: string | null;
  servicio: string | null;
  servicio_id: string | null;
  url: string | null;
  nombre_archivo: string | null;
  tipo_mime: MimeMaterialAgente | null;
  tamano_bytes: number | null;
  sha256: string | null;
  veces_enviado: number;
  conversaciones: number;
  por_confirmar: boolean;
  activo: boolean;
  fuente: string | null;
  origen: 'panel' | 'carga';
  actualizado_en: Date | string;
}

const COLUMNAS = `m.id, m.clave, m.tipo, m.titulo, m.cuando_enviar, m.texto_al_enviar, p.nombre AS servicio, m.servicio_id, m.url,
  m.nombre_archivo, m.tipo_mime, m.tamano_bytes, m.sha256, m.veces_enviado, m.conversaciones, m.por_confirmar, m.activo, m.fuente, m.origen, m.actualizado_en`;
const DESDE = `FROM material_agente m LEFT JOIN servicios p ON p.id = m.servicio_id`;
const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** El tipo real del archivo por sus primeros bytes (no se confía en lo que dice la carga). Pura. */
export function mimePorBytes(b: Buffer): MimeMaterialAgente | null {
  if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

function vista(f: FilaMaterial): MaterialAgenteVista {
  return {
    id: f.id,
    clave: f.clave,
    tipo: f.tipo,
    titulo: f.titulo,
    cuandoEnviar: f.cuando_enviar,
    textoAlEnviar: f.texto_al_enviar,
    servicio: f.servicio,
    url: f.url,
    nombreArchivo: f.nombre_archivo,
    tipoMime: f.tipo_mime,
    tamanoBytes: f.tamano_bytes === null ? null : Number(f.tamano_bytes),
    vecesEnviado: Number(f.veces_enviado),
    conversaciones: Number(f.conversaciones),
    porConfirmar: f.por_confirmar,
    activo: f.activo,
    fuente: f.fuente,
    origen: f.origen,
    actualizadoEn: f.actualizado_en instanceof Date ? f.actualizado_en.toISOString() : String(f.actualizado_en),
  };
}

@Injectable()
export class CasosMaterialAgente {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    // Respuestas rápidas de Chatwoot (184): un enlace encendido o apagado cambia sus textos; se piden actualizar. Opcional para los dobles.
    @Optional() @Inject(SincronizadorRespuestasRapidas) private readonly respuestasRapidas?: Pick<SincronizadorRespuestasRapidas, 'solicitar'> | null,
  ) {}

  //****  Panel (`ia:gestionar`)  ****//

  async listar(contexto: Contexto): Promise<ListaMaterialAgente> {
    const cuentaId = exigirCuenta(contexto);
    const r = await this.db.query<FilaMaterial>(`SELECT ${COLUMNAS} ${DESDE} WHERE m.cuenta_id = $1 ORDER BY m.activo DESC, m.por_confirmar DESC, m.conversaciones DESC, m.titulo`, [cuentaId]);
    return { items: r.rows.map(vista) };
  }

  /** Encender (lo confirma), apagar o corregir cuándo se manda y el texto que lo acompaña. */
  async cambiar(contexto: Contexto, id: string, cuerpo: unknown): Promise<MaterialAgenteVista> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.fila(cuentaId, id);
    const c = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const detalles: { campo: string; mensaje: string }[] = [];
    const activo = c.activo === undefined ? antes.activo : c.activo;
    if (typeof activo !== 'boolean') detalles.push({ campo: 'activo', mensaje: 'Encendido o apagado.' });
    const cuando = c.cuandoEnviar === undefined ? antes.cuando_enviar : typeof c.cuandoEnviar === 'string' ? c.cuandoEnviar.trim() : '';
    if (cuando.length < 2 || cuando.length > 500) detalles.push({ campo: 'cuandoEnviar', mensaje: 'Entre 2 y 500 caracteres.' });
    let textoAl: string | null = antes.texto_al_enviar;
    if (c.textoAlEnviar !== undefined) {
      textoAl = typeof c.textoAlEnviar === 'string' && c.textoAlEnviar.trim() ? c.textoAlEnviar.trim() : null;
      if (textoAl !== null && (textoAl.length < 2 || textoAl.length > 300)) detalles.push({ campo: 'textoAlEnviar', mensaje: 'Entre 2 y 300 caracteres, o vacío.' });
    }
    if (detalles.length) throw new ErrorValidacion('Revisa el material.', detalles);
    await this.db.query(
      `UPDATE material_agente SET activo = $3, por_confirmar = por_confirmar AND NOT $3::boolean, cuando_enviar = $4, texto_al_enviar = $5,
              actualizado_por = $6, version = version + 1
        WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId, activo, cuando, textoAl, contexto.actor.id],
    );
    const accion = antes.activo !== activo ? (activo ? 'material_agente_encendido' : 'material_agente_apagado') : 'material_agente_editado';
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion, recurso: 'material_agente', recursoId: id, solicitudId: contexto.solicitudId,
      antes: { activo: antes.activo, porConfirmar: antes.por_confirmar, cuandoEnviar: antes.cuando_enviar, textoAlEnviar: antes.texto_al_enviar },
      despues: { activo, porConfirmar: antes.por_confirmar && !activo, cuandoEnviar: cuando, textoAlEnviar: textoAl },
    });
    if (antes.tipo === 'enlace' && (antes.activo !== activo || antes.texto_al_enviar !== textoAl)) await this.respuestasRapidas?.solicitar(cuentaId, 'material para enviar');
    return vista(await this.fila(cuentaId, id));
  }

  /**
   * Material nuevo desde el panel: un enlace del negocio, un PDF o una imagen (hasta 5 MB). Quien lo agrega lo revisó:
   * entra confirmado y encendido, salvo que pida dejarlo apagado (`activo: false`). La clave se arma con el título.
   */
  async crear(contexto: Contexto, cuerpo: unknown): Promise<MaterialAgenteVista> {
    const cuentaId = exigirCuenta(contexto);
    const c = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const base = (typeof c.titulo === 'string' ? c.titulo : '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    const clave = `${base || 'material'}-${randomUUID().slice(0, 8)}`;
    const v = validarCargaMaterial({ ...c, clave, servicioCodigo: null, vecesEnviado: 0, conversaciones: 0, fuente: null, simular: false });
    if (!v.valor) throw new ErrorValidacion('Revisa el material.', v.detalles);
    const m = v.valor;
    const activo = c.activo !== false;
    let bytes: Buffer | null = null;
    let sha: string | null = null;
    if (m.tipo !== 'enlace') {
      bytes = Buffer.from(m.base64 ?? '', 'base64');
      if (!bytes.length || bytes.length > TAMANO_MAXIMO_MATERIAL) throw new ErrorValidacion('Revisa el archivo.', [{ campo: 'base64', mensaje: 'El archivo tiene que pesar menos de 5 MB.' }]);
      const real = mimePorBytes(bytes);
      if (!real || real !== m.tipoMime) throw new ErrorValidacion('Revisa el archivo.', [{ campo: 'tipoMime', mensaje: 'El archivo no es un PDF, un JPG o un PNG.' }]);
      sha = createHash('sha256').update(bytes).digest('hex');
      const repetido = await this.db.query<{ titulo: string }>(`SELECT titulo FROM material_agente WHERE cuenta_id = $1 AND sha256 = $2`, [cuentaId, sha]);
      if (repetido.rows[0]) throw new ErrorConflicto(`Ese archivo ya está en la lista, como «${repetido.rows[0].titulo}».`);
    } else {
      const repetido = await this.db.query<{ titulo: string }>(`SELECT titulo FROM material_agente WHERE cuenta_id = $1 AND url = $2`, [cuentaId, m.url]);
      if (repetido.rows[0]) throw new ErrorConflicto(`Ese enlace ya está en la lista, como «${repetido.rows[0].titulo}».`);
    }
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO material_agente (id, cuenta_id, clave, tipo, titulo, cuando_enviar, texto_al_enviar, url, nombre_archivo, tipo_mime,
                                    tamano_bytes, sha256, contenido, por_confirmar, activo, origen, actualizado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, false, $14, 'panel', $15)`,
      [id, cuentaId, m.clave, m.tipo, m.titulo, m.cuandoEnviar, m.textoAlEnviar ?? null, m.url ?? null, m.nombreArchivo ?? null, m.tipoMime ?? null,
        bytes ? bytes.length : null, sha, bytes, activo, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion: 'material_agente_creado', recurso: 'material_agente', recursoId: id, solicitudId: contexto.solicitudId,
      antes: null, despues: { tipo: m.tipo, titulo: m.titulo, sha256: sha, origen: 'panel', activo },
    });
    if (m.tipo === 'enlace' && activo) await this.respuestasRapidas?.solicitar(cuentaId, 'material para enviar');
    return vista(await this.fila(cuentaId, id));
  }

  /** Quitar un material de la lista: la IA deja de mandarlo desde su siguiente mensaje. Lo ya enviado no cambia. */
  async borrar(contexto: Contexto, id: string): Promise<void> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.fila(cuentaId, id);
    await this.db.query(`DELETE FROM material_agente WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion: 'material_agente_borrado', recurso: 'material_agente', recursoId: id, solicitudId: contexto.solicitudId,
      antes: { tipo: antes.tipo, titulo: antes.titulo, activo: antes.activo, origen: antes.origen }, despues: null,
    });
    if (antes.tipo === 'enlace' && antes.activo) await this.respuestasRapidas?.solicitar(cuentaId, 'material para enviar');
  }

  /** Para ver el archivo antes de encenderlo (panel). */
  async archivoPanel(contexto: Contexto, id: string): Promise<ArchivoMaterialAgente> {
    return this.archivo(exigirCuenta(contexto), id, false);
  }

  //****  Agente (solo lectura; solo lo encendido)  ****//

  async paraElAgente(): Promise<RespuestaMaterialAgente> {
    const cuentaId = await this.cuentaActiva();
    const r = await this.db.query<FilaMaterial>(`SELECT ${COLUMNAS} ${DESDE} WHERE m.cuenta_id = $1 AND m.activo AND NOT m.por_confirmar ORDER BY m.titulo`, [cuentaId]);
    return {
      material: r.rows.map(
        (f): MaterialAgente => ({
          id: f.id, clave: f.clave, tipo: f.tipo, titulo: f.titulo, cuandoEnviar: f.cuando_enviar, textoAlEnviar: f.texto_al_enviar,
          servicio: f.servicio, url: f.url, nombreArchivo: f.nombre_archivo, tipoMime: f.tipo_mime,
        }),
      ).concat(await documentosParaElAgente(this.db, cuentaId)),
    };
  }

  async archivoAgente(id: string): Promise<ArchivoMaterialAgente> {
    return this.archivo(await this.cuentaActiva(), id, true);
  }

  //****  Carga (script, `CRM_TOKEN_CARGA_CATALOGO`)  ****//

  /**
   * Idempotente por clave y por huella: lo que ya está igual responde `sin_cambios`. Lo que el negocio ya encendió no se
   * toca (ni se apaga ni se reescribe): la carga solo crea o actualiza lo que sigue por confirmar.
   */
  async cargarMaterial(cuerpo: unknown): Promise<ResultadoCarga> {
    const v = validarCargaMaterial(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa el material.', v.detalles);
    const m = v.valor;
    const cuentaId = await this.cuentaActiva();
    let bytes: Buffer | null = null;
    let sha: string | null = null;
    if (m.tipo !== 'enlace') {
      bytes = Buffer.from(m.base64 ?? '', 'base64');
      if (!bytes.length || bytes.length > TAMANO_MAXIMO_MATERIAL) throw new ErrorValidacion('Revisa el archivo.', [{ campo: 'base64', mensaje: 'Entre 1 byte y 5 MB.' }]);
      const real = mimePorBytes(bytes);
      if (!real || real !== m.tipoMime) throw new ErrorValidacion('Revisa el archivo.', [{ campo: 'tipoMime', mensaje: 'El contenido no es un PDF, un JPG o un PNG como dice.' }]);
      sha = createHash('sha256').update(bytes).digest('hex');
    }
    const servicioId = m.servicioCodigo
      ? ((await this.db.query<{ id: string }>(`SELECT id FROM servicios WHERE cuenta_id = $1 AND codigo = $2 AND NOT es_demo`, [cuentaId, m.servicioCodigo])).rows[0]?.id ?? null)
      : null;
    const porClave = (await this.db.query<FilaMaterial>(`SELECT ${COLUMNAS} ${DESDE} WHERE m.cuenta_id = $1 AND m.clave = $2`, [cuentaId, m.clave])).rows[0] ?? null;
    const porHuella = sha ? ((await this.db.query<FilaMaterial>(`SELECT ${COLUMNAS} ${DESDE} WHERE m.cuenta_id = $1 AND m.sha256 = $2`, [cuentaId, sha])).rows[0] ?? null) : null;
    const actual = porClave ?? porHuella;
    if (actual && !actual.por_confirmar) return { accion: 'sin_cambios', id: actual.id, cambios: [], simulado: m.simular === true };
    const nuevo = {
      titulo: m.titulo, cuando_enviar: m.cuandoEnviar, texto_al_enviar: m.textoAlEnviar ?? null, servicio_id: servicioId, url: m.url ?? null,
      nombre_archivo: m.nombreArchivo ?? null, tipo_mime: m.tipoMime ?? null, sha256: sha, veces_enviado: m.vecesEnviado ?? 0, conversaciones: m.conversaciones ?? 0,
    };
    const cambios = actual ? (Object.keys(nuevo) as (keyof typeof nuevo)[]).filter((k) => String(actual[k] ?? '') !== String(nuevo[k] ?? '')) : [];
    if (actual && !cambios.length) return { accion: 'sin_cambios', id: actual.id, cambios, simulado: m.simular === true };
    if (m.simular) return { accion: actual ? 'actualizado' : 'creado', id: actual?.id ?? null, cambios, simulado: true };
    const id = actual?.id ?? randomUUID();
    const valores = [
      id, cuentaId, m.clave, m.tipo, nuevo.titulo, nuevo.cuando_enviar, nuevo.texto_al_enviar, nuevo.servicio_id, nuevo.url, nuevo.nombre_archivo,
      nuevo.tipo_mime, bytes ? bytes.length : null, sha, bytes, nuevo.veces_enviado, nuevo.conversaciones, m.fuente ?? null,
    ];
    if (!actual) {
      await this.db.query(
        `INSERT INTO material_agente (id, cuenta_id, clave, tipo, titulo, cuando_enviar, texto_al_enviar, servicio_id, url, nombre_archivo, tipo_mime,
                                      tamano_bytes, sha256, contenido, veces_enviado, conversaciones, fuente, por_confirmar, activo, origen)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, true, false, 'carga')`,
        valores,
      );
    } else {
      await this.db.query(
        `UPDATE material_agente SET clave=$3, tipo=$4, titulo=$5, cuando_enviar=$6, texto_al_enviar=$7, servicio_id=$8, url=$9, nombre_archivo=$10,
                tipo_mime=$11, tamano_bytes=$12, sha256=$13, contenido=$14, veces_enviado=$15, conversaciones=$16, fuente=$17, origen='carga', version = version + 1
          WHERE id=$1 AND cuenta_id=$2 AND por_confirmar AND NOT activo`,
        valores,
      );
    }
    await this.auditor.registrar({
      cuentaId, actorId: null, accion: actual ? 'material_agente_editado' : 'material_agente_creado', recurso: 'material_agente', recursoId: id,
      solicitudId: randomUUID(), antes: actual ? { cambios } : null, despues: { clave: m.clave, tipo: m.tipo, titulo: m.titulo, sha256: sha, origen: 'carga', porConfirmar: true, activo: false },
    });
    return { accion: actual ? 'actualizado' : 'creado', id, cambios, simulado: false };
  }

  /**
   * Un borrador de promoción con lo que decían las asesoras y las campañas: apagado y por confirmar. Idempotente por
   * `clave_carga`; uno que el negocio ya encendió o confirmó no se toca.
   */
  async cargarPromocionBorrador(cuerpo: unknown): Promise<ResultadoCarga> {
    const v = validarCargaPromocionBorrador(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa la promoción.', v.detalles);
    const p = v.valor;
    const cuentaId = await this.cuentaActiva();
    const proc = (await this.db.query<{ id: string }>(`SELECT id FROM servicios WHERE cuenta_id = $1 AND codigo = $2 AND NOT es_demo`, [cuentaId, p.servicioCodigo])).rows[0];
    if (!proc) throw new ErrorValidacion('Revisa la promoción.', [{ campo: 'servicioCodigo', mensaje: 'No está en el catálogo.' }]);
    const actual = (
      await this.db.query<{ id: string; descripcion: string; inicio: string; fin: string; publico: string; servicio_id: string; habilitada: boolean; por_confirmar: boolean }>(
        `SELECT id, descripcion, inicio::text AS inicio, fin::text AS fin, publico, servicio_id, habilitada, por_confirmar FROM promociones WHERE cuenta_id = $1 AND clave_carga = $2`,
        [cuentaId, p.clave],
      )
    ).rows[0];
    if (actual && (!actual.por_confirmar || actual.habilitada)) return { accion: 'sin_cambios', id: actual.id, cambios: [], simulado: p.simular === true };
    const cambios = actual
      ? (['descripcion', 'inicio', 'fin', 'publico'] as const).filter((k) => actual[k] !== p[k]).concat(actual.servicio_id !== proc.id ? ['servicio' as never] : [])
      : [];
    if (actual && !cambios.length) return { accion: 'sin_cambios', id: actual.id, cambios, simulado: p.simular === true };
    if (p.simular) return { accion: actual ? 'actualizado' : 'creado', id: actual?.id ?? null, cambios, simulado: true };
    const id = actual?.id ?? randomUUID();
    if (!actual) {
      await this.db.query(
        `INSERT INTO promociones (id, cuenta_id, servicio_id, descripcion, inicio, fin, habilitada, alcance, publico, categorias, mencion, por_confirmar, clave_carga)
         VALUES ($1, $2, $3, $4, $5::date, $6::date, false, 'servicio', $7, '{}', 'si_pregunta', true, $8)`,
        [id, cuentaId, proc.id, p.descripcion, p.inicio, p.fin, p.publico, p.clave],
      );
    } else {
      await this.db.query(
        `UPDATE promociones SET servicio_id = $3, descripcion = $4, inicio = $5::date, fin = $6::date, publico = $7, actualizado_en = now()
          WHERE id = $1 AND cuenta_id = $2 AND por_confirmar AND NOT habilitada`,
        [id, cuentaId, proc.id, p.descripcion, p.inicio, p.fin, p.publico],
      );
    }
    await this.auditor.registrar({
      cuentaId, actorId: null, accion: actual ? 'promocion_editada' : 'promocion_creada', recurso: 'promocion', recursoId: id, solicitudId: randomUUID(),
      antes: actual ? { cambios } : null, despues: { clave: p.clave, inicio: p.inicio, fin: p.fin, publico: p.publico, habilitada: false, porConfirmar: true, origen: 'carga' },
    });
    return { accion: actual ? 'actualizado' : 'creado', id, cambios, simulado: false };
  }

  //****  Apoyo  ****//

  private async fila(cuentaId: string, id: string): Promise<FilaMaterial> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese material.');
    const f = (await this.db.query<FilaMaterial>(`SELECT ${COLUMNAS} ${DESDE} WHERE m.id = $1 AND m.cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (!f) throw new ErrorNoEncontrado('No encontramos ese material.');
    return f;
  }

  private async archivo(cuentaId: string, id: string, soloActivo: boolean): Promise<ArchivoMaterialAgente> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese material.');
    const r = await this.db.query<{ nombre_archivo: string | null; tipo_mime: MimeMaterialAgente | null; contenido: Buffer | Uint8Array | null; activo: boolean; por_confirmar: boolean }>(
      `SELECT nombre_archivo, tipo_mime, contenido, activo, por_confirmar FROM material_agente WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const f = r.rows[0];
    if (!f || !f.contenido || !f.nombre_archivo || !f.tipo_mime || (soloActivo && (!f.activo || f.por_confirmar))) throw new ErrorNoEncontrado('No encontramos ese material.');
    return { nombreArchivo: f.nombre_archivo, tipoMime: f.tipo_mime, base64: Buffer.from(f.contenido).toString('base64') };
  }

  /** La cuenta del negocio: la misma regla que `CasosCatalogoAgente` (la primera activa). */
  private async cuentaActiva(): Promise<string> {
    const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const id = fila.rows[0]?.id;
    if (!id) throw new ErrorNoEncontrado('No hay ningún negocio activo.');
    return id;
  }
}
