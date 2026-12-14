import { createHash, randomBytes, randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  APERTURAS_ENLACE_DEFECTO,
  APERTURAS_ENLACE_MAXIMO,
  HORAS_ENLACE_DEFECTO,
  HORAS_ENLACE_MAXIMO,
  LARGO_CUANDO_IA_MAXIMO,
  LARGO_CUANDO_IA_MINIMO,
  LARGO_TEXTO_ENVIO_MAXIMO,
  LARGO_TEXTO_ENVIO_MINIMO,
  TEXTO_ENVIO_DEFECTO,
  estadoEnlace,
  textoDelEnvio,
  venceEnPalabras,
  type AjustesEnvioDocumento,
  type DetalleCampo,
  type DocumentosParaEnviar,
  type EnvioChatDocumento,
  type EnvioDocumentoVista,
  type ListaEnviosDocumento,
  type MaterialAgente,
  type OrigenEnvioDocumento,
  type RespuestaEnlaceAgente,
  type TipoArchivoDocumento,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { panelUrl } from '../interno/alta-desde-chatwoot';
import { categoriasVisibles, exigirPermiso, registrarAcceso } from './acceso-documental';
import { CHATWOOT_DOCUMENTAL, type PuertoChatwootDocumental } from './chatwoot-envio-documental';
import { CONVERSACIONES_PERSONA, type PuertoConversacionesPersona } from './puerto-conversaciones-persona';
import { ES_UUID, descifrarArchivo } from './reglas-documental';

type Consultable = Pick<BaseDatos, 'query'>;

/** El entorno que lee el envío: la dirección pública del CRM (`CRM_PANEL_URL`), con la que se arma el enlace. */
export const ENTORNO_ENVIO_DOCUMENTAL = Symbol('EntornoEnvioDocumental');

/** Ruta pública del enlace, bajo `/api` (el nginx del panel la pasa a la API). */
export const RUTA_ENLACE_DOCUMENTO = 'd';

/** Código del enlace: 32 bytes aleatorios en base64url (43 caracteres). */
export function nuevoCodigoEnlace(): string {
  return randomBytes(32).toString('base64url');
}

/** ¿Tiene la forma de un código de enlace? Uno que no la tiene ni se busca. Pura. */
export function esCodigoEnlace(codigo: unknown): codigo is string {
  return typeof codigo === 'string' && /^[A-Za-z0-9_-]{43}$/.test(codigo);
}

/** La huella que se guarda (SHA-256 en hexadecimal); el código nunca se guarda. Pura. */
export function huellaCodigo(codigo: string): string {
  return createHash('sha256').update(codigo, 'utf8').digest('hex');
}

/** La extensión de cada tipo de archivo, para el nombre con que lo recibe el cliente. */
const EXTENSION: Readonly<Record<TipoArchivoDocumento, string>> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'text/plain': 'txt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

/**
 * El nombre con que el cliente recibe el archivo: el título del documento (lo que ella ve en la página), sin
 * caracteres que no van en un nombre de archivo, y la extensión de su tipo. Nunca el nombre con que el equipo lo subió,
 * que puede traer nombres de personas o rutas. Pura.
 */
export function nombreDescarga(titulo: string, tipoMime: TipoArchivoDocumento): string {
  // eslint-disable-next-line no-control-regex
  const base = titulo.replace(/[\u0000-\u001f\u007f"<>|:*?\\/]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120);
  return `${base || 'documento'}.${EXTENSION[tipoMime] ?? 'bin'}`;
}

/** Lo que puede pasar al abrir un enlace. */
export type EstadoApertura = 'ok' | 'invalido' | 'vencido' | 'usado' | 'no_disponible';

interface FilaEnvio {
  id: string;
  cuenta_id: string;
  documento_id: string | null;
  titulo: string;
  origen: OrigenEnvioDocumento;
  enviado_por: string | null;
  chatwoot_conversacion_id: number;
  estado: 'pendiente' | 'enviado' | 'fallido';
  vence_en: Date | string;
  aperturas: number;
  aperturas_maximas: number;
  ultima_apertura: Date | string | null;
  anulado_en: Date | string | null;
  anulado_por: string | null;
  creado_en: Date | string;
}

interface FilaEnviable {
  id: string;
  cuenta_id: string;
  titulo: string;
  categoria: string;
  sensible: boolean;
  se_envia: boolean;
  con_archivo: boolean;
  anulado_en: Date | string | null;
  ia_envia: boolean;
  ia_cuando: string | null;
}

interface FilaAjustes {
  horas_vigencia: number;
  aperturas: number;
  texto: string;
  actualizado_por: string | null;
  actualizado_en: Date | string | null;
}

const SQL_ENVIO = `
  SELECT e.id, e.cuenta_id, e.documento_id, e.titulo, e.origen, u.nombre_completo AS enviado_por, e.chatwoot_conversacion_id,
         e.estado, e.vence_en, e.aperturas, e.aperturas_maximas, e.ultima_apertura, e.anulado_en, ua.nombre_completo AS anulado_por,
         e.creado_en
    FROM documental_envios e
    LEFT JOIN usuarios u ON u.id = e.enviado_por
    LEFT JOIN usuarios ua ON ua.id = e.anulado_por`;

const SQL_ENVIABLE = `
  SELECT d.id, d.cuenta_id, d.titulo, d.categoria, c.sensible, c.se_envia, d.anulado_en, d.ia_envia, d.ia_cuando,
         EXISTS (SELECT 1 FROM documental_archivos a WHERE a.documento_id = d.id) AS con_archivo
    FROM documental_documentos d JOIN documental_categorias c ON c.codigo = d.categoria`;

function iso(valor: Date | string): string {
  return new Date(valor).toISOString();
}

function objeto(valor: unknown): Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}

export function vistaEnvio(f: FilaEnvio, ahora: Date = new Date()): EnvioDocumentoVista {
  const venceEn = iso(f.vence_en);
  const anuladoEn = f.anulado_en ? iso(f.anulado_en) : null;
  const aperturas = Number(f.aperturas);
  const aperturasMaximas = Number(f.aperturas_maximas);
  return {
    id: f.id,
    documentoId: f.documento_id,
    titulo: f.titulo,
    origen: f.origen,
    enviadoPor: f.origen === 'ia' ? null : f.enviado_por,
    conversacionId: Number(f.chatwoot_conversacion_id),
    enviadoEn: iso(f.creado_en),
    venceEn,
    aperturas,
    aperturasMaximas,
    ultimaApertura: f.ultima_apertura ? iso(f.ultima_apertura) : null,
    estado: estadoEnlace({ venceEn, aperturas, aperturasMaximas, anuladoEn, fallido: f.estado === 'fallido' }, ahora),
    anuladoPor: f.anulado_por,
    anuladoEn,
  };
}

/** Lo enviable de un documento para su vista: categoría que se envía, con archivo y sin anular. Pura. */
function envioChatDe(f: FilaEnviable): EnvioChatDocumento {
  return { permitido: f.se_envia && f.con_archivo && !f.anulado_en, ia: f.ia_envia, iaCuando: f.ia_cuando };
}

/**
 * Los documentos que la IA puede enviar (marcados «La IA lo puede enviar», de una categoría que se envía, con archivo y
 * sin anular), como material del agente: tipo `documento`, clave `documento-<id>`. Los lee `paraElAgente` del material.
 */
export async function documentosParaElAgente(db: Consultable, cuentaId: string): Promise<MaterialAgente[]> {
  const filas = await db.query<{ id: string; titulo: string; ia_cuando: string }>(
    `${SQL_ENVIABLE}
      WHERE d.cuenta_id = $1 AND d.ia_envia AND c.se_envia AND d.anulado_en IS NULL
        AND EXISTS (SELECT 1 FROM documental_archivos a WHERE a.documento_id = d.id)
      ORDER BY d.titulo LIMIT 20`,
    [cuentaId],
  );
  return filas.rows.map(f => ({
    id: f.id,
    clave: `documento-${f.id}`,
    tipo: 'documento' as const,
    titulo: f.titulo.slice(0, 160),
    cuandoEnviar: f.ia_cuando,
    textoAlEnviar: null,
    servicio: null,
    url: null,
    nombreArchivo: null,
    tipoMime: null,
  }));
}

/**
 * Documentos › «Enviar por chat»: un documento del repositorio le llega al cliente en su conversación de Chatwoot
 * como un enlace que vence (contrato en `contratos/src/documentos-por-chat.ts`).
 *
 * - Solo documentos con archivo, sin anular, de una categoría marcada «Se envía a clientes» (nunca negocios ni
 *   sensibles: CHECK de la 193) y visible para quien envía.
 * - El enlace sirve las horas de la configuración y se abre las veces de la configuración. El CRM guarda la huella del
 *   código, nunca el código.
 * - Cada envío (también el que no salió) y cada apertura quedan en Auditoría.
 * - La IA solo envía los documentos marcados «La IA lo puede enviar» (`enlaceParaElAgente`).
 */
@Injectable()
export class CasosEnvioDocumental {
  private readonly log = new Logger('EnvioDocumental');

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'cifradoClave'>,
    @Inject(CHATWOOT_DOCUMENTAL) private readonly chatwoot: PuertoChatwootDocumental,
    @Inject(ENTORNO_ENVIO_DOCUMENTAL) private readonly entorno: { CRM_PANEL_URL?: string },
    @Optional() @Inject(CONVERSACIONES_PERSONA) private readonly conversaciones: PuertoConversacionesPersona | null = null,
  ) {}

  //****  Configuración  ****//

  async ajustes(contexto: Contexto): Promise<AjustesEnvioDocumento> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    return this.vistaAjustes(cuentaId);
  }

  /** Horas, aperturas, texto y qué categorías se envían. Solo quien configura Documentos. Queda en Auditoría. */
  async cambiarAjustes(contexto: Contexto, cuerpo: unknown): Promise<AjustesEnvioDocumento> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    const c = objeto(cuerpo);
    const detalles: DetalleCampo[] = [];
    const horas = c.horasVigencia;
    if (typeof horas !== 'number' || !Number.isInteger(horas) || horas < 1 || horas > HORAS_ENLACE_MAXIMO) {
      detalles.push({ campo: 'horasVigencia', mensaje: `Entre 1 y ${HORAS_ENLACE_MAXIMO} horas (una semana).` });
    }
    const aperturas = c.aperturas;
    if (typeof aperturas !== 'number' || !Number.isInteger(aperturas) || aperturas < 1 || aperturas > APERTURAS_ENLACE_MAXIMO) {
      detalles.push({ campo: 'aperturas', mensaje: `Entre 1 y ${APERTURAS_ENLACE_MAXIMO} veces.` });
    }
    const texto = typeof c.texto === 'string' ? c.texto.trim() : '';
    if (texto.length < LARGO_TEXTO_ENVIO_MINIMO || texto.length > LARGO_TEXTO_ENVIO_MAXIMO) {
      detalles.push({ campo: 'texto', mensaje: `Entre ${LARGO_TEXTO_ENVIO_MINIMO} y ${LARGO_TEXTO_ENVIO_MAXIMO} caracteres.` });
    }
    const pedidas = Array.isArray(c.categorias) ? c.categorias.filter((x): x is string => typeof x === 'string') : null;
    if (!pedidas) detalles.push({ campo: 'categorias', mensaje: 'La lista de categorías que se envían.' });
    const posibles = await this.categoriasPosibles();
    const codigos = new Set(posibles.map(p => p.codigo));
    for (const codigo of pedidas ?? []) {
      if (!codigos.has(codigo)) detalles.push({ campo: 'categorias', mensaje: 'Las categorías negocios y las sensibles no se envían a clientes.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el envío por chat.', detalles.slice(0, 6));

    const antes = await this.vistaAjustes(cuentaId);
    const nuevas = [...new Set(pedidas!)].sort();
    await this.db.query(
      `INSERT INTO documental_envio_ajustes (cuenta_id, horas_vigencia, aperturas, texto, actualizado_por, actualizado_en)
       VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (cuenta_id) DO UPDATE SET horas_vigencia = $2, aperturas = $3, texto = $4, actualizado_por = $5, actualizado_en = now()`,
      [cuentaId, horas, aperturas, texto, contexto.actor.id],
    );
    // Las categorías son del catálogo (una sola institución, como «Lo que lee el asistente»).
    await this.db.query(
      `UPDATE documental_categorias SET se_envia = (codigo = ANY($1::text[])) WHERE NOT negocio AND NOT sensible`,
      [nuevas],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_envio_ajustes_cambiados',
      recurso: 'documental_envio_ajustes',
      recursoId: null,
      antes: { horasVigencia: antes.horasVigencia, aperturas: antes.aperturas, categorias: antes.categorias, textoCambiado: false },
      despues: { horasVigencia: horas, aperturas, categorias: nuevas, textoCambiado: texto !== antes.texto },
      solicitudId: contexto.solicitudId,
    });
    return this.vistaAjustes(cuentaId);
  }

  /** «La IA lo puede enviar» y cuándo. Solo quien configura Documentos. Queda en Auditoría. */
  async cambiarIa(contexto: Contexto, documentoId: string, cuerpo: unknown): Promise<EnvioChatDocumento> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    const fila = await this.visible(contexto, cuentaId, documentoId);
    const c = objeto(cuerpo);
    if (typeof c.ia !== 'boolean') throw new ErrorValidacion('Revisa el cambio.', [{ campo: 'ia', mensaje: 'Sí o no.' }]);
    const cuando = typeof c.iaCuando === 'string' && c.iaCuando.trim() ? c.iaCuando.trim() : null;
    const detalles: DetalleCampo[] = [];
    if (c.ia && (!cuando || cuando.length < LARGO_CUANDO_IA_MINIMO)) {
      detalles.push({ campo: 'iaCuando', mensaje: 'Escribe cuándo lo envía la IA, por ejemplo: «cuando pregunta qué cuidados tener después del servicio».' });
    }
    if (cuando && cuando.length > LARGO_CUANDO_IA_MAXIMO) detalles.push({ campo: 'iaCuando', mensaje: `Como mucho ${LARGO_CUANDO_IA_MAXIMO} caracteres.` });
    if (c.ia && !envioChatDe(fila).permitido) {
      detalles.push({ campo: 'ia', mensaje: 'Este documento no se puede enviar a clientes: su categoría no se envía, no tiene archivo o está anulado.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el cambio.', detalles);
    await this.db.query(
      `UPDATE documental_documentos SET ia_envia = $3, ia_cuando = $4, ia_por = $5, ia_en = now() WHERE id = $1 AND cuenta_id = $2`,
      [documentoId, cuentaId, c.ia, cuando, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: c.ia ? 'documental_ia_envia_encendido' : 'documental_ia_envia_apagado',
      recurso: 'documental_documento',
      recursoId: documentoId,
      antes: { ia: fila.ia_envia },
      despues: { ia: c.ia },
      solicitudId: contexto.solicitudId,
    });
    return { permitido: envioChatDe(fila).permitido, ia: c.ia, iaCuando: cuando };
  }

  //****  Enviar y ver lo enviado  ****//

  /**
   * «Enviar por chat» del panel: `{ persona: { tipo, id }, conversacionId, texto? }`. Antes de escribir comprueba que quien
   * envía ve a esa persona (ámbito «propios»: ajena, 404) y que la conversación es de ella (si no, 422). Así nadie le
   * escribe desde el CRM a una conversación que no le corresponde.
   */
  async enviarDesdeElPanel(contexto: Contexto, documentoId: string, cuerpo: unknown): Promise<EnvioDocumentoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    // Primero el documento (que exista y que el rol lo vea; si no, 404) y solo después la persona y su conversación.
    await this.visible(contexto, cuentaId, documentoId);
    const c = objeto(cuerpo);
    const persona = objeto(c.persona);
    const tipo = persona.tipo;
    const id = persona.id;
    if ((tipo !== 'lead' && tipo !== 'cliente') || typeof id !== 'string' || !ES_UUID.test(id)) {
      throw new ErrorValidacion('Revisa el envío.', [{ campo: 'persona', mensaje: 'Elige a quién se lo envías.' }]);
    }
    const conversacionId = c.conversacionId;
    if (typeof conversacionId !== 'number' || !Number.isInteger(conversacionId) || conversacionId < 1 || conversacionId > 2_147_483_647) {
      throw new ErrorValidacion('Revisa el envío.', [{ campo: 'conversacionId', mensaje: 'Elige la conversación.' }]);
    }
    if (!this.conversaciones) throw new ErrorConflicto('No pudimos comprobar la conversación: no se envió. Vuelve a intentarlo.');
    if (!(await this.conversaciones.esDeLaPersona(contexto, tipo, id, conversacionId))) {
      throw new ErrorValidacion('Esa conversación no es de la persona elegida: no se envió.', [
        { campo: 'conversacionId', mensaje: 'Elige una de sus conversaciones.' },
      ]);
    }
    return this.enviar(contexto, documentoId, { conversacionId, texto: c.texto });
  }

  /**
   * Envía el documento a esa conversación de Chatwoot con un enlace que vence. Quien llama ya comprobó que la conversación
   * le corresponde: el panel, con {@link enviarDesdeElPanel}; la ficha de Chatwoot, con la conversación que Chatwoot le
   * deja ver.
   */
  async enviar(contexto: Contexto, documentoId: string, cuerpo: unknown): Promise<EnvioDocumentoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    const c = objeto(cuerpo);
    const conversacionId = c.conversacionId;
    const detalles: DetalleCampo[] = [];
    if (typeof conversacionId !== 'number' || !Number.isInteger(conversacionId) || conversacionId < 1 || conversacionId > 2_147_483_647) {
      detalles.push({ campo: 'conversacionId', mensaje: 'Elige la conversación.' });
    }
    const texto = typeof c.texto === 'string' ? c.texto.trim() : '';
    if (texto && (texto.length < LARGO_TEXTO_ENVIO_MINIMO || texto.length > LARGO_TEXTO_ENVIO_MAXIMO)) {
      detalles.push({ campo: 'texto', mensaje: `Entre ${LARGO_TEXTO_ENVIO_MINIMO} y ${LARGO_TEXTO_ENVIO_MAXIMO} caracteres.` });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el envío.', detalles);
    const fila = await this.visible(contexto, cuentaId, documentoId);
    this.exigirEnviable(fila);
    const ajustes = await this.vistaAjustes(cuentaId);
    const plantilla = texto || ajustes.texto;
    const { envio, mensaje } = await this.crearEnlace(fila, conversacionId as number, 'panel', contexto.actor.id, ajustes, plantilla);

    let mensajeId: number | null;
    try {
      mensajeId = await this.chatwoot.enviar(conversacionId as number, mensaje);
    } catch (error) {
      await this.db.query(`UPDATE documental_envios SET estado = 'fallido' WHERE id = $1`, [envio.id]);
      this.log.warn(`No salió el documento ${documentoId} a la conversación ${conversacionId as number}: ${String(error).slice(0, 160)}`);
      await this.registrarEnvio(contexto.actor.id, contexto.solicitudId, fila, envio, 'documental_documento_envio_fallido');
      throw new ErrorConflicto('Chatwoot no aceptó el mensaje: no se envió. Revisa que la conversación exista y vuelve a intentarlo.');
    }
    await this.db.query(`UPDATE documental_envios SET estado = 'enviado', chatwoot_mensaje_id = $2 WHERE id = $1`, [envio.id, mensajeId]);
    await this.registrarEnvio(contexto.actor.id, contexto.solicitudId, fila, envio, 'documental_documento_enviado');
    // Para el equipo: quién lo mandó y hasta cuándo sirve. Si la nota falla, el envío ya salió.
    await this.chatwoot
      .nota(
        conversacionId as number,
        `«${fila.titulo}» enviado por ${contexto.actor.nombreCompleto} desde el CRM. El enlace sirve hasta el ${venceEnPalabras(envio.vence_en)} y se puede abrir ${plural(ajustes.aperturas)}.`,
      )
      .catch(error => this.log.warn(`No se pudo dejar la nota del envío en la conversación ${conversacionId as number}: ${String(error).slice(0, 160)}`));
    return this.envio(cuentaId, envio.id);
  }

  /**
   * Lo que quien pregunta puede enviar por chat (para «Enviar documento» de la ficha de Chatwoot): documentos con archivo,
   * sin anular, de una categoría que se envía a clientes y visible para su rol, con lo de la configuración para la
   * vista previa. Los mismos que ofrece «Enviar por chat» en Documentos.
   */
  async enviables(contexto: Contexto): Promise<DocumentosParaEnviar> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    const [visibles, filas, ajustes] = await Promise.all([
      categoriasVisibles(this.db, contexto, cuentaId),
      this.db.query<{ id: string; titulo: string; categoria: string; categoria_nombre: string }>(
        `SELECT d.id, d.titulo, d.categoria, c.nombre AS categoria_nombre
           FROM documental_documentos d JOIN documental_categorias c ON c.codigo = d.categoria
          WHERE d.cuenta_id = $1 AND c.se_envia AND d.anulado_en IS NULL
            AND EXISTS (SELECT 1 FROM documental_archivos a WHERE a.documento_id = d.id)
          ORDER BY c.orden, c.nombre, d.titulo
          LIMIT 200`,
        [cuentaId],
      ),
      this.vistaAjustes(cuentaId),
    ]);
    return {
      documentos: filas.rows.filter(f => visibles.has(f.categoria)).map(f => ({ id: f.id, titulo: f.titulo, categoria: f.categoria_nombre })),
      texto: ajustes.texto,
      horasVigencia: ajustes.horasVigencia,
      aperturas: ajustes.aperturas,
    };
  }

  /** Los enlaces enviados de un documento, el más reciente primero. */
  async envios(contexto: Contexto, documentoId: string): Promise<ListaEnviosDocumento> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    await this.visible(contexto, cuentaId, documentoId);
    const filas = await this.db.query<FilaEnvio>(
      `${SQL_ENVIO} WHERE e.cuenta_id = $1 AND e.documento_id = $2 ORDER BY e.creado_en DESC LIMIT 100`,
      [cuentaId, documentoId],
    );
    const ahora = new Date();
    return { items: filas.rows.map(f => vistaEnvio(f, ahora)) };
  }

  /** «Anular enlace»: deja de abrirse en el momento. Queda en Auditoría. */
  async anular(contexto: Contexto, envioId: string): Promise<EnvioDocumentoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    if (!ES_UUID.test(envioId)) throw new ErrorNoEncontrado();
    const fila = (await this.db.query<FilaEnvio>(`${SQL_ENVIO} WHERE e.id = $1 AND e.cuenta_id = $2`, [envioId, cuentaId])).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    if (fila.documento_id) await this.visible(contexto, cuentaId, fila.documento_id);
    if (vistaEnvio(fila).estado !== 'vigente') throw new ErrorConflicto('Este enlace ya no se puede abrir: no hace falta anularlo.');
    await this.db.query(`UPDATE documental_envios SET anulado_en = now(), anulado_por = $3 WHERE id = $1 AND cuenta_id = $2`, [envioId, cuentaId, contexto.actor.id]);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_enlace_anulado',
      recurso: 'documental_documento',
      recursoId: fila.documento_id,
      despues: { envio: envioId, conversacion: Number(fila.chatwoot_conversacion_id) },
      solicitudId: contexto.solicitudId,
    });
    return this.envio(cuentaId, envioId);
  }

  //****  El agente (`/api/interno/agente/documentos/:id/enlace`)  ****//

  /**
   * El mensaje con un enlace nuevo para que la IA lo mande en esa conversación. Solo si el documento sigue marcado «La
   * IA lo puede enviar» y se puede enviar. El agente lo manda; el envío queda en Auditoría como de la IA.
   */
  async enlaceParaElAgente(documentoId: string, cuerpo: unknown): Promise<RespuestaEnlaceAgente> {
    if (!ES_UUID.test(documentoId)) throw new ErrorNoEncontrado();
    const conversacionId = Number(objeto(cuerpo).conversacionId);
    if (!Number.isInteger(conversacionId) || conversacionId < 1 || conversacionId > 2_147_483_647) {
      throw new ErrorValidacion('Revisa la conversación.', [{ campo: 'conversacionId', mensaje: 'El número de la conversación.' }]);
    }
    const fila = (await this.db.query<FilaEnviable>(`${SQL_ENVIABLE} WHERE d.id = $1`, [documentoId])).rows[0];
    if (!fila || !fila.ia_envia) throw new ErrorNoEncontrado('Ese documento no está entre los que la IA puede enviar.');
    this.exigirEnviable(fila);
    const ajustes = await this.vistaAjustes(fila.cuenta_id);
    const { envio, mensaje } = await this.crearEnlace(fila, conversacionId, 'ia', null, ajustes, ajustes.texto);
    await this.db.query(`UPDATE documental_envios SET estado = 'enviado' WHERE id = $1`, [envio.id]);
    await this.registrarEnvio(null, randomUUID(), fila, envio, 'documental_documento_enviado');
    return { texto: mensaje, venceEn: iso(envio.vence_en) };
  }

  //****  El enlace público (`/api/d/<código>`)  ****//

  /** Lo que dice la página del enlace, sin abrir nada ni gastar una apertura. */
  async consultar(codigo: string): Promise<{ estado: EstadoApertura; titulo?: string; venceEn?: string; quedan?: number }> {
    if (!esCodigoEnlace(codigo)) return { estado: 'invalido' };
    const f = (await this.db.query<FilaEnvio & { disponible: boolean }>(
      `SELECT e.*, (d.id IS NOT NULL AND d.anulado_en IS NULL AND c.se_envia
                    AND EXISTS (SELECT 1 FROM documental_archivos a WHERE a.documento_id = d.id)) AS disponible
         FROM documental_envios e
         LEFT JOIN documental_documentos d ON d.id = e.documento_id
         LEFT JOIN documental_categorias c ON c.codigo = d.categoria
        WHERE e.token_hash = $1`,
      [huellaCodigo(codigo)],
    )).rows[0];
    if (!f) return { estado: 'invalido' };
    if (f.estado === 'fallido' || f.anulado_en || !f.disponible) return { estado: 'no_disponible' };
    if (Number(f.aperturas) >= Number(f.aperturas_maximas)) return { estado: 'usado' };
    if (new Date(f.vence_en).getTime() <= Date.now()) return { estado: 'vencido' };
    return { estado: 'ok', titulo: f.titulo, venceEn: iso(f.vence_en), quedan: Number(f.aperturas_maximas) - Number(f.aperturas) };
  }

  /**
   * Abrir el documento: gasta una apertura en la misma sentencia que comprueba que sirve (dos aperturas a la vez no
   * pasan del tope), descifra el archivo y deja la apertura en Auditoría.
   */
  async abrir(
    codigo: string,
  ): Promise<{ estado: 'ok'; nombre: string; tipoMime: TipoArchivoDocumento; contenido: Buffer } | { estado: Exclude<EstadoApertura, 'ok'> }> {
    if (!esCodigoEnlace(codigo)) return { estado: 'invalido' };
    const gastada = (await this.db.query<{ id: string; cuenta_id: string; documento_id: string; aperturas: number; aperturas_maximas: number; chatwoot_conversacion_id: number }>(
      `UPDATE documental_envios e SET aperturas = e.aperturas + 1, ultima_apertura = now()
        WHERE e.token_hash = $1 AND e.estado <> 'fallido' AND e.anulado_en IS NULL AND e.vence_en > now()
          AND e.aperturas < e.aperturas_maximas
          AND EXISTS (SELECT 1 FROM documental_documentos d JOIN documental_categorias c ON c.codigo = d.categoria
                       WHERE d.id = e.documento_id AND d.anulado_en IS NULL AND c.se_envia)
        RETURNING e.id, e.cuenta_id, e.documento_id, e.aperturas, e.aperturas_maximas, e.chatwoot_conversacion_id`,
      [huellaCodigo(codigo)],
    )).rows[0];
    if (!gastada) {
      const { estado } = await this.consultar(codigo);
      return { estado: estado === 'ok' ? 'no_disponible' : estado };
    }
    const archivo = (await this.db.query<{ titulo: string; tipo_mime: TipoArchivoDocumento; contenido: Buffer | Uint8Array }>(
      `SELECT d.titulo, a.tipo_mime, a.contenido FROM documental_archivos a JOIN documental_documentos d ON d.id = a.documento_id
        WHERE a.documento_id = $1 AND a.cuenta_id = $2`,
      [gastada.documento_id, gastada.cuenta_id],
    )).rows[0];
    if (!archivo) return { estado: 'no_disponible' };
    const contenido = descifrarArchivo(this.configuracion.cifradoClave, gastada.documento_id, Buffer.from(archivo.contenido));
    await this.auditor.registrar({
      cuentaId: gastada.cuenta_id,
      actorId: null,
      accion: 'documental_enlace_abierto',
      recurso: 'documental_documento',
      recursoId: gastada.documento_id,
      despues: {
        envio: gastada.id,
        conversacion: Number(gastada.chatwoot_conversacion_id),
        apertura: Number(gastada.aperturas),
        de: Number(gastada.aperturas_maximas),
      },
      solicitudId: randomUUID(),
    });
    return { estado: 'ok', nombre: nombreDescarga(archivo.titulo, archivo.tipo_mime), tipoMime: archivo.tipo_mime, contenido };
  }

  // ------------------------------------------------------------------

  /** El documento, si existe en la cuenta y su categoría es visible; si no: «denegado» en el log y 404. */
  private async visible(contexto: Contexto, cuentaId: string, id: string): Promise<FilaEnviable> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const fila = (await this.db.query<FilaEnviable>(`${SQL_ENVIABLE} WHERE d.id = $1 AND d.cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    if (!(await categoriasVisibles(this.db, contexto, cuentaId)).has(fila.categoria)) {
      await registrarAcceso(this.db, contexto, cuentaId, { accion: 'denegado', documentoId: id, categoria: fila.categoria, sensible: fila.sensible });
      throw new ErrorNoEncontrado();
    }
    return fila;
  }

  private exigirEnviable(fila: FilaEnviable): void {
    if (fila.anulado_en) throw new ErrorConflicto('Este documento está anulado: no se envía.');
    if (!fila.con_archivo) throw new ErrorConflicto('Este documento no tiene archivo: no hay nada que enviar.');
    if (!fila.se_envia) {
      throw new ErrorConflicto('Los documentos de esta categoría no se envían a clientes. Gestión del negocio lo cambia en Documentos › Configuración › Envío por chat.');
    }
    if (!this.direccionPublica()) throw new ErrorConflicto('Falta la dirección pública del CRM para armar el enlace.');
    if (!this.chatwoot.configurado()) throw new ErrorConflicto('Chatwoot no está conectado al CRM: no hay por dónde enviar.');
  }

  private direccionPublica(): string | null {
    return panelUrl(this.entorno as NodeJS.ProcessEnv);
  }

  /** Guarda el enlace (con la huella del código) y arma el mensaje. El código solo vive en el mensaje. */
  private async crearEnlace(
    fila: FilaEnviable,
    conversacionId: number,
    origen: OrigenEnvioDocumento,
    actorId: string | null,
    ajustes: AjustesEnvioDocumento,
    plantilla: string,
  ): Promise<{ envio: { id: string; vence_en: Date }; mensaje: string }> {
    const codigo = nuevoCodigoEnlace();
    const id = randomUUID();
    const venceEn = new Date(Date.now() + ajustes.horasVigencia * 3_600_000);
    await this.db.query(
      `INSERT INTO documental_envios (id, cuenta_id, documento_id, titulo, token_hash, origen, enviado_por, chatwoot_conversacion_id, vence_en, aperturas_maximas)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, fila.cuenta_id, fila.id, fila.titulo.slice(0, 200), huellaCodigo(codigo), origen, actorId, conversacionId, venceEn.toISOString(), ajustes.aperturas],
    );
    const enlace = `${this.direccionPublica()}/api/${RUTA_ENLACE_DOCUMENTO}/${codigo}`;
    const mensaje = textoDelEnvio(plantilla, { documento: fila.titulo, enlace, vence: venceEnPalabras(venceEn) });
    return { envio: { id, vence_en: venceEn }, mensaje };
  }

  private async registrarEnvio(
    actorId: string | null,
    solicitudId: string,
    fila: FilaEnviable,
    envio: { id: string; vence_en: Date },
    accion: 'documental_documento_enviado' | 'documental_documento_envio_fallido',
  ): Promise<void> {
    const datos = (await this.db.query<{ origen: string; chatwoot_conversacion_id: number; aperturas_maximas: number }>(
      `SELECT origen, chatwoot_conversacion_id, aperturas_maximas FROM documental_envios WHERE id = $1`,
      [envio.id],
    )).rows[0]!;
    await this.auditor.registrar({
      cuentaId: fila.cuenta_id,
      actorId,
      accion,
      recurso: 'documental_documento',
      recursoId: fila.id,
      despues: {
        envio: envio.id,
        origen: datos.origen,
        conversacion: Number(datos.chatwoot_conversacion_id),
        venceEn: envio.vence_en.toISOString(),
        aperturas: Number(datos.aperturas_maximas),
      },
      solicitudId,
    });
  }

  private async envio(cuentaId: string, id: string): Promise<EnvioDocumentoVista> {
    const fila = (await this.db.query<FilaEnvio>(`${SQL_ENVIO} WHERE e.id = $1 AND e.cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    return vistaEnvio(fila);
  }

  private async categoriasPosibles(): Promise<{ codigo: string; nombre: string; se_envia: boolean }[]> {
    return (await this.db.query<{ codigo: string; nombre: string; se_envia: boolean }>(
      `SELECT codigo, nombre, se_envia FROM documental_categorias WHERE NOT negocio AND NOT sensible ORDER BY orden, nombre`,
    )).rows;
  }

  private async vistaAjustes(cuentaId: string): Promise<AjustesEnvioDocumento> {
    const fila = (await this.db.query<FilaAjustes & { actualizado_por_nombre: string | null }>(
      `SELECT a.horas_vigencia, a.aperturas, a.texto, u.nombre_completo AS actualizado_por_nombre, a.actualizado_en
         FROM documental_envio_ajustes a LEFT JOIN usuarios u ON u.id = a.actualizado_por WHERE a.cuenta_id = $1`,
      [cuentaId],
    )).rows[0];
    const posibles = await this.categoriasPosibles();
    return {
      horasVigencia: fila ? Number(fila.horas_vigencia) : HORAS_ENLACE_DEFECTO,
      aperturas: fila ? Number(fila.aperturas) : APERTURAS_ENLACE_DEFECTO,
      texto: fila?.texto ?? TEXTO_ENVIO_DEFECTO,
      categorias: posibles.filter(p => p.se_envia).map(p => p.codigo),
      categoriasPosibles: posibles.map(p => ({ codigo: p.codigo, nombre: p.nombre })),
      direccionPublica: this.direccionPublica() !== null,
      chatwootConectado: this.chatwoot.configurado(),
      actualizadoPor: fila?.actualizado_por_nombre ?? null,
      actualizadoEn: fila?.actualizado_en ? iso(fila.actualizado_en) : null,
    };
  }
}

function plural(veces: number): string {
  return veces === 1 ? 'una vez' : `${veces} veces`;
}
