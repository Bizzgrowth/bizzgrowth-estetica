import { Inject, Injectable } from '@nestjs/common';
import {
  LIMITES_REVISION,
  usosEnChatwoot,
} from './usos-etiqueta';
import { motivosDeSistema, significadoPropuesto } from './etiquetas-del-sistema';
import {
  validarEdicionEtiqueta,
  validarEntradaEtiqueta,
  type DetalleCampo,
  type EtiquetaEliminada,
  type EtiquetaVista,
  type ListaEtiquetas,
  type UsoEtiqueta,
  type UsosEtiqueta,
} from '../../comun/contratos';
import { AdministracionChatwoot, ErrorChatwootAdministracion, type EtiquetaChatwoot } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import {
  ErrorAplicacion,
  ErrorConflicto,
  ErrorNoEncontrado,
  ErrorReglaNegocio,
  ErrorValidacion,
} from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { seguirRenombres } from './nombres-etiquetas';

/** Chatwoot no está configurado, no respondió o rechazó la credencial. 502: el CRM está sano, falla de quien depende. */
export class ErrorChatwootEtiquetas extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 502;
}

function mensajeChatwoot(error: unknown): string {
  if (error instanceof ErrorChatwootAdministracion) {
    if (error.estado === 401 || error.estado === 403) return 'Chatwoot rechazó la credencial de administración del CRM.';
    return error.estado === null ? 'Chatwoot no respondió.' : `Chatwoot respondió con un error (${error.estado}).`;
  }
  return 'Chatwoot no respondió.';
}

/**
 * «Gestionar etiquetas»: el catálogo de etiquetas de Chatwoot desde el
 * CRM, con `etiqueta:administrar` (la guardia lo exige en cada ruta, `controlador-etiquetas.ts`).
 *
 * En Chatwoot 4.17.1 CE solo un administrador crea o borra etiquetas (`label_policy.rb`), así que todo va con el token
 * de administración del CRM (`AdministracionChatwoot`, `CHATWOOT_TOKEN`) y queda en la auditoría del CRM con quién lo
 * hizo y qué etiqueta (sin datos de clientes). Aplicar o quitar una etiqueta a una conversación no pasa por aquí.
 *
 * Eliminar:
 *  - Las etiquetas del sistema (`etiquetas-del-sistema.ts`) no se eliminan: 422 con el motivo.
 *  - Antes se revisa dónde se usa: acciones de etapa, reglas por etiqueta y acciones encoladas del CRM; macros,
 *    automatizaciones y carpetas de Chatwoot por su API; y cuántas conversaciones la llevan. Si la revisión de
 *    Chatwoot falla, no se elimina (falla cerrado).
 *  - Nunca se elimina sin `confirmar` igual a su nombre: sin él, 409 con los usos en `detalles`. El panel enseña los
 *    usos (`GET /etiquetas/:id/usos`) y manda la confirmación.
 *  - El CRM no toca sus propias reglas al eliminarla: las enseña para que la persona decida.
 */
@Injectable()
export class CasosEtiquetas {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(AdministracionChatwoot) private readonly chatwoot: AdministracionChatwoot,
  ) {}

  async listar(contexto: Contexto): Promise<ListaEtiquetas> {
    const cuentaId = exigirCuenta(contexto);
    const etiquetas = await this.catalogo();
    // si alguien renombró una etiqueta en Chatwoot, sus reglas del CRM se ponen al día ya (y cada 5 min, sin abrir esto).
    await seguirRenombres(this.db, this.auditor, cuentaId, etiquetas).catch(() => []);
    return { items: etiquetas.map(vista) };
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<EtiquetaVista> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaEtiqueta(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa los datos de la etiqueta.', detalles);
    const existentes = await this.catalogo();
    if (existentes.some(e => e.titulo.toLowerCase() === valor.titulo)) {
      throw new ErrorConflicto(`Ya existe la etiqueta «${valor.titulo}».`, [{ campo: 'titulo', mensaje: 'Ya existe una etiqueta con ese nombre.' }]);
    }
    let creada: EtiquetaChatwoot;
    try {
      creada = await this.chatwoot.crearEtiqueta(valor);
    } catch (error) {
      if (error instanceof ErrorChatwootAdministracion && error.estado === 422) {
        throw new ErrorConflicto(`Chatwoot no aceptó la etiqueta «${valor.titulo}» (puede que ya exista).`, [{ campo: 'titulo', mensaje: 'Chatwoot no la aceptó.' }]);
      }
      throw new ErrorChatwootEtiquetas(`No se creó la etiqueta: ${mensajeChatwoot(error)}`);
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'etiqueta_creada',
      recurso: 'etiqueta_chatwoot',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { titulo: creada.titulo, chatwootId: creada.id, color: creada.color },
    });
    return vista(creada);
  }

  async usos(contexto: Contexto, id: string): Promise<UsosEtiqueta> {
    const cuentaId = exigirCuenta(contexto);
    const etiqueta = await this.buscar(id);
    return this.revisar(cuentaId, etiqueta);
  }

  /**
   * cambia la descripción («qué significa») y el color de una etiqueta, también de una del sistema: el nombre no
   * se toca (lo usan por su nombre las reglas, las carpetas y el agente). Queda en la auditoría con lo de antes.
   */
  async actualizar(contexto: Contexto, id: string, cuerpo: unknown): Promise<EtiquetaVista> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEdicionEtiqueta(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa los datos de la etiqueta.', detalles);
    const antes = await this.buscar(id);
    let hecha: EtiquetaChatwoot;
    try {
      hecha = await this.chatwoot.actualizarEtiqueta(antes.id, valor);
    } catch (error) {
      throw new ErrorChatwootEtiquetas(mensajeChatwoot(error));
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'etiqueta_actualizada',
      recurso: 'etiqueta_chatwoot',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { titulo: antes.titulo, chatwootId: antes.id, color: antes.color, descripcion: antes.descripcion },
      despues: { titulo: hecha.titulo, chatwootId: hecha.id, color: hecha.color, descripcion: hecha.descripcion },
    });
    return vista(hecha);
  }

  async eliminar(contexto: Contexto, id: string, confirmar: string | undefined): Promise<EtiquetaEliminada> {
    const cuentaId = exigirCuenta(contexto);
    const etiqueta = await this.buscar(id);
    const motivos = motivosDeSistema(etiqueta.titulo);
    if (motivos) {
      throw new ErrorReglaNegocio(
        `«${etiqueta.titulo}» es una etiqueta del sistema y no se elimina desde aquí: el CRM o la IA la usan por su nombre.`,
        motivos.map(mensaje => ({ campo: 'sistema', mensaje })),
      );
    }
    const revision = await this.revisar(cuentaId, etiqueta);
    if ((confirmar ?? '') !== etiqueta.titulo) {
      throw new ErrorConflicto(
        `Para eliminar «${etiqueta.titulo}» hay que confirmarlo con su nombre. ${resumen(revision)}`,
        detallesDe(revision),
      );
    }
    try {
      await this.chatwoot.eliminarEtiqueta(etiqueta.id);
    } catch (error) {
      if (error instanceof ErrorChatwootAdministracion && error.estado === 404) throw new ErrorNoEncontrado('Esa etiqueta ya no existe en Chatwoot.');
      throw new ErrorChatwootEtiquetas(`No se eliminó la etiqueta: ${mensajeChatwoot(error)}`);
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'etiqueta_eliminada',
      recurso: 'etiqueta_chatwoot',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { titulo: etiqueta.titulo, chatwootId: etiqueta.id, color: etiqueta.color },
      despues: { usos: revision.usos.length, lugares: [...new Set(revision.usos.map(u => u.lugar))], conversaciones: revision.conversaciones },
    });
    return { eliminada: true, titulo: etiqueta.titulo, usos: revision.usos.length };
  }

  //****  Interno  ****//

  private async catalogo(): Promise<EtiquetaChatwoot[]> {
    if (!this.chatwoot.configurada()) {
      throw new ErrorChatwootEtiquetas('Chatwoot no está conectado al CRM.');
    }
    try {
      return await this.chatwoot.etiquetas();
    } catch (error) {
      throw new ErrorChatwootEtiquetas(`No pudimos leer las etiquetas: ${mensajeChatwoot(error)}`);
    }
  }

  private async buscar(id: string): Promise<EtiquetaChatwoot> {
    const numero = /^\d{1,12}$/.test(id) ? Number(id) : NaN;
    if (!Number.isSafeInteger(numero) || numero <= 0) {
      throw new ErrorValidacion('Etiqueta inválida.', [{ campo: 'id', mensaje: 'El id de la etiqueta en Chatwoot es un número.' }]);
    }
    const etiqueta = (await this.catalogo()).find(e => e.id === numero);
    if (!etiqueta) throw new ErrorNoEncontrado('No encontramos esa etiqueta en Chatwoot.');
    return etiqueta;
  }

  /** Dónde se usa. La parte de Chatwoot es obligatoria (si falla, se lanza); el conteo de conversaciones, no. */
  private async revisar(cuentaId: string, etiqueta: EtiquetaChatwoot): Promise<UsosEtiqueta> {
    const titulo = etiqueta.titulo;
    const enCrm = await this.usosEnCrm(cuentaId, titulo);
    let enChatwoot: UsoEtiqueta[];
    try {
      const [macros, automatizaciones, carpetas] = await Promise.all([
        this.chatwoot.macros(),
        this.chatwoot.automatizaciones(),
        this.chatwoot.carpetas(),
      ]);
      enChatwoot = usosEnChatwoot(titulo, { macros, automatizaciones, carpetas });
    } catch (error) {
      throw new ErrorChatwootEtiquetas(
        `No pudimos revisar dónde se usa la etiqueta en Chatwoot (macros, automatizaciones o carpetas): ${mensajeChatwoot(error)} Sin esa revisión no se elimina.`,
      );
    }
    let conversaciones: number | null;
    try {
      conversaciones = await this.chatwoot.contarConversacionesConEtiqueta(titulo);
    } catch {
      conversaciones = null;
    }
    return {
      etiqueta: vista(etiqueta),
      usos: [...enCrm, ...enChatwoot],
      conversaciones,
      limites: [...LIMITES_REVISION],
      confirmacion: titulo,
    };
  }

  /** Las tablas del CRM que nombran la etiqueta: acciones de etapa (032), reglas por etiqueta (035) y lo encolado. */
  private async usosEnCrm(cuentaId: string, titulo: string): Promise<UsoEtiqueta[]> {
    const acciones = await this.db.query<{ nombre: string; activa: boolean; pipeline: string; etapa: string }>(
      `SELECT a.nombre, a.activa, p.nombre AS pipeline, e.nombre AS etapa
         FROM pipeline_etapa_acciones a
         JOIN pipelines p ON p.id = a.pipeline_id
         JOIN pipeline_etapas e ON e.id = a.etapa_id
        WHERE a.cuenta_id = $1 AND a.tipo = 'etiqueta_chatwoot' AND a.etiqueta = $2
        ORDER BY p.nombre, e.orden, a.nombre`,
      [cuentaId, titulo],
    );
    const reglas = await this.db.query<{ nombre: string; activa: boolean; tipo: string; pipeline: string | null; etapa: string | null }>(
      `SELECT r.nombre, r.activa, r.tipo, p.nombre AS pipeline, e.nombre AS etapa
         FROM etiqueta_reglas r
         LEFT JOIN pipelines p ON p.id = r.pipeline_id
         LEFT JOIN pipeline_etapas e ON e.id = r.etapa_id
        WHERE r.cuenta_id = $1 AND r.etiqueta = $2
        ORDER BY r.nombre`,
      [cuentaId, titulo],
    );
    const encoladas = await this.db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pipeline_acciones_pendientes
        WHERE cuenta_id = $1 AND tipo = 'etiqueta_chatwoot' AND etiqueta = $2 AND estado = 'pendiente'`,
      [cuentaId, titulo],
    );
    const usos: UsoEtiqueta[] = acciones.rows.map(a => ({
      lugar: 'accion_etapa',
      nombre: a.nombre,
      efecto: `Al entrar en «${a.etapa}» del pipeline «${a.pipeline}», pone la etiqueta en la conversación. Al eliminarla, la acción sigue nombrándola: cámbiala o desactívala en «Pipeline», menú de la etapa › «Disparadores».`,
      activa: a.activa,
    }));
    for (const r of reglas.rows) {
      const hace = r.tipo === 'mover_etapa' ? `mueve a la persona a «${r.etapa ?? '?'}» del pipeline «${r.pipeline ?? '?'}»` : 'llama a un webhook';
      usos.push({
        lugar: 'regla_etiqueta',
        nombre: r.nombre,
        efecto: `Al añadirse la etiqueta, ${hace}. Sin la etiqueta en el catálogo, nadie podrá añadirla desde Chatwoot y la regla no se disparará.`,
        activa: r.activa,
      });
    }
    const n = Number(encoladas.rows[0]?.n ?? 0);
    if (n > 0) {
      usos.push({
        lugar: 'accion_encolada',
        nombre: `${n} ${n === 1 ? 'acción' : 'acciones'} por ejecutar`,
        efecto: 'Ya están en la cola del pipeline y pondrán la etiqueta al ejecutarse.',
        activa: true,
      });
    }
    return usos;
  }
}

function vista(e: EtiquetaChatwoot): EtiquetaVista {
  const motivos = motivosDeSistema(e.titulo);
  // QA: las descripciones que sembramos en Chatwoot llevaban «», «»…; el negocio no las ve.
  return { id: e.id, titulo: e.titulo, color: e.color, descripcion: e.descripcion, sistema: motivos ? { motivos } : null, significadoPropuesto: significadoPropuesto(e.titulo) };
}

function resumen(r: UsosEtiqueta): string {
  const partes = [
    r.usos.length === 0 ? 'No se encontró en ninguna regla, macro ni carpeta visible.' : `Se usa en ${r.usos.length} ${r.usos.length === 1 ? 'sitio' : 'sitios'}.`,
    r.conversaciones === null ? 'No se pudo contar en cuántas conversaciones está.' : `La llevan ${r.conversaciones} ${r.conversaciones === 1 ? 'conversación' : 'conversaciones'}, y Chatwoot se la quitará.`,
  ];
  return partes.join(' ');
}

function detallesDe(r: UsosEtiqueta): DetalleCampo[] {
  return r.usos.map(u => ({ campo: u.lugar, mensaje: `${u.nombre}: ${u.efecto}${u.activa === false ? ' (inactiva)' : ''}` }));
}
