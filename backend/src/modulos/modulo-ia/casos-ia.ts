import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CLAVES_SECCION_IA,
  IA_POR_DEFECTO,
  LIMITES_IA,
  PERMISO_IA_GESTIONAR,
  PROVEEDORES_TRANSCRIPCION_IA,
  RUTA_TIPO_ELEMENTO_IA,
  TIPOS_ELEMENTO_IA,
  TITULOS_SECCION_IA,
  TITULOS_TIPO_ELEMENTO_IA,
  elementosEfectivosIa,
  esClaveSeccionIa,
  porDefectoSeccionIa,
  seccionEfectivaIa,
  tipoElementoDeRuta,
  rechazoDatoDelCupo,
  validarElementoIa,
  validarSeccionIa,
  type CambioIa,
  type ClaveSeccionIa,
  type ContenidoVersionIa,
  type DocumentoIa,
  type EstadoConfiguracionIa,
  type FilaElementoIa,
  type ProveedorTranscripcionIa,
  type ResumenIa,
  type TipoElementoIa,
  type VersionIaResumen,
  type VistaListaIa,
  type VistaSeccionIa,
  type VozIa,
} from '../../comun/contratos';
import { esProveedorClave, proveedoresPermitidos, textoProveedorNoAutorizado } from '../claves-api/claves-api';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { SincronizadorRespuestasRapidas } from '../respuestas-rapidas/sincronizador-respuestas-rapidas';
import {
  diferenciasIa,
  leerDocumento,
  leerElementos,
  leerFoto,
  reemplazarElementos,
  tomarRevision,
  type Consultable,
  type FotoIa,
} from './repositorio-ia';

/**
 * MODULO-IA: el borrador y la publicada de la configuración del agente (documento corto y listas), sus versiones, el
 * historial y las diferencias. Contrato:  a 
 *
 * Todo cambio del borrador pasa por `tomarRevision` dentro de una transacción (409 si otra persona lo cambió) y deja
 * auditoría con lo que cambió (`recurso = 'ia'`). Publicar copia el borrador entero a la publicada, sube la versión y
 * guarda la foto en `ia_configuracion_versiones` (inmutable). Aquí no se juzga el contenido: es texto para el modelo.
 */
/**
 * Quién publicó una versión: la persona del CRM o, si la publicó la siembra inicial (071, sin persona), el `autor` que
 * guarda su foto. Una versión cuya persona se borró (ON DELETE SET NULL) no tiene `autor` y queda sin nombre.
 */
const AUTOR_VERSION = `COALESCE(u.nombre_completo, v.contenido->>'autor')`;

/**
 * los servicios de «Voz y fotos» que no están autorizados en la lista (`CRM_PROVEEDORES_PERMITIDOS`, la
 * misma lista que limita el modelo en «Modelo y protección»). `local` (Whisper propio, en el servidor del agente) no sale
 * a ningún proveedor: nunca está aquí. Pura salvo el entorno.
 */
export function proveedoresVozNoAutorizados(entorno: NodeJS.ProcessEnv = process.env): { proveedor: ProveedorTranscripcionIa; aviso: string }[] {
  const listaPermitida = proveedoresPermitidos(entorno);
  return PROVEEDORES_TRANSCRIPCION_IA.flatMap(p => (esProveedorClave(p) && !listaPermitida.has(p) ? [{ proveedor: p, aviso: textoProveedorNoAutorizado(p) }] : []));
}

/**
 * como el modelo (`CasosAgente.exigirClaves`), solo se mira lo que se ELIGE ahora: un servicio que deja de estar
 * autorizado después no bloquea guardar otra cosa de la sección (por ejemplo, apagar un interruptor), y volver a «por
 * defecto» siempre se puede.
 */
function exigirListaPermitidaVoz(anterior: Partial<VozIa> | null, nuevo: Partial<VozIa> | null): void {
  const noAutorizados = new Map(proveedoresVozNoAutorizados().map(n => [n.proveedor as string, n.aviso]));
  const detalles: { campo: string; mensaje: string }[] = [];
  for (const campo of ['proveedorTranscripcion', 'proveedorVoz'] as const) {
    const elegido = nuevo?.[campo] ?? null;
    if (elegido === null || elegido === (anterior?.[campo] ?? null)) continue;
    const aviso = noAutorizados.get(elegido);
    if (aviso) detalles.push({ campo: `voz.${campo}`, mensaje: aviso });
  }
  if (detalles.length) throw new ErrorValidacion('Ese servicio no se puede elegir.', detalles);
}

@Injectable()
export class CasosIa {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    // Respuestas rápidas de Chatwoot (184): publicar el enlace de la política de datos cambia sus textos; se piden actualizar. Opcional para los dobles.
    @Optional() @Inject(SincronizadorRespuestasRapidas) private readonly respuestasRapidas?: Pick<SincronizadorRespuestasRapidas, 'solicitar'> | null,
  ) {}

  //*****************************************//
  //****  Resumen                         ****//
  //*****************************************//

  async resumen(contexto: Contexto): Promise<ResumenIa> {
    const cuentaId = exigirCuenta(contexto);
    const borrador = await leerDocumento(this.db, cuentaId, 'borrador');
    const publicada = await leerDocumento(this.db, cuentaId, 'publicada');
    const cambios = diferenciasIa(await leerFoto(this.db, cuentaId, 'publicada'), await leerFoto(this.db, cuentaId, 'borrador'));
    const ultima = await this.db.query<{ publicada_en: Date; nombre: string | null }>(
      `SELECT v.publicada_en, ${AUTOR_VERSION} AS nombre FROM ia_configuracion_versiones v
         LEFT JOIN usuarios u ON u.id = v.publicada_por
        WHERE v.cuenta_id = $1 ORDER BY v.version DESC LIMIT 1`,
      [cuentaId],
    );
    const cambiadas = new Set(cambios.map(c => c.seccion));
    const puede = (permiso: Parameters<typeof puedeEfectivo>[2]) => puedeEfectivo(this.db, contexto, permiso);
    return {
      borrador: {
        revision: borrador.revision,
        versionBase: borrador.version,
        hayCambios: cambios.length > 0,
        actualizadoEn: borrador.actualizadoEn,
        actualizadoPor: borrador.actualizadoPor,
      },
      publicada: {
        version: publicada.version,
        publicadaEn: ultima.rows[0] ? new Date(ultima.rows[0].publicada_en).toISOString() : null,
        publicadaPor: ultima.rows[0]?.nombre ?? null,
      },
      secciones: [
        ...CLAVES_SECCION_IA.map(clave => ({ clave, titulo: TITULOS_SECCION_IA[clave], conBorrador: true as const, cambiada: cambiadas.has(clave) })),
        ...TIPOS_ELEMENTO_IA.map(tipo => ({ clave: tipo, titulo: TITULOS_TIPO_ELEMENTO_IA[tipo], conBorrador: true as const, cambiada: cambiadas.has(tipo) })),
      ],
      permisos: {
        gestionar: await puede(PERMISO_IA_GESTIONAR),
        plataforma: contexto.actor.rol === 'owner' || contexto.actor.rol === 'admin',
      },
    };
  }

  //*****************************************//
  //****  Secciones del documento         ****//
  //*****************************************//

  async verSeccion(contexto: Contexto, clave: unknown, estado: unknown): Promise<VistaSeccionIa> {
    const cuentaId = exigirCuenta(contexto);
    const seccion = exigirSeccion(clave);
    const e = estadoDe(estado);
    const doc = await leerDocumento(this.db, cuentaId, e);
    const borrador = e === 'borrador' ? doc : await leerDocumento(this.db, cuentaId, 'borrador');
    return {
      clave: seccion,
      estado: e,
      valor: (doc.contenido[seccion] ?? null) as never,
      efectivo: seccionEfectivaIa(seccion, doc.contenido),
      porDefecto: porDefectoSeccionIa(seccion),
      revision: borrador.revision,
      version: doc.version,
      ...(seccion === 'voz' ? { noAutorizados: proveedoresVozNoAutorizados() } : {}),
    };
  }

  async guardarSeccion(contexto: Contexto, clave: unknown, cuerpo: unknown): Promise<VistaSeccionIa> {
    const cuentaId = exigirCuenta(contexto);
    const seccion = exigirSeccion(clave);
    const o = objeto(cuerpo);
    if (!('valor' in o)) throw new ErrorValidacion('Falta el valor de la sección.', [{ campo: 'valor', mensaje: 'Manda la sección completa, o null para usar los valores por defecto.' }]);
    const validado = validarSeccionIa(seccion, o.valor);
    if (validado.detalles.length) throw new ErrorValidacion(`Revisa «${TITULOS_SECCION_IA[seccion]}».`, prefijar(validado.detalles, seccion));
    const nuevo = sinNulos(validado.valor as Record<string, unknown> | null);
    const cambios = await this.db.transaccion(async cliente => {
      await tomarRevision(cliente, cuentaId, o.revision, contexto.actor.id);
      const actual = await leerDocumento(cliente, cuentaId, 'borrador');
      const anterior = (actual.contenido[seccion] ?? null) as Record<string, unknown> | null;
      if (seccion === 'voz') exigirListaPermitidaVoz(anterior as Partial<VozIa> | null, nuevo as Partial<VozIa> | null);
      const contenido: DocumentoIa = { ...actual.contenido };
      if (nuevo) (contenido as Record<string, unknown>)[seccion] = nuevo;
      else delete contenido[seccion];
      if (JSON.stringify(contenido).length > LIMITES_IA.documentoBytes) {
        throw new ErrorValidacion('La configuración es demasiado grande.', [{ campo: seccion, mensaje: 'Acorta los textos.' }]);
      }
      await cliente.query(`UPDATE ia_configuracion SET contenido = $2::jsonb WHERE cuenta_id = $1 AND estado = 'borrador'`, [cuentaId, JSON.stringify(contenido)]);
      return camposCambiados(anterior, nuevo);
    });
    await this.auditar(contexto, cuentaId, 'ia_seccion_editada', seccion, cambios);
    return this.verSeccion(contexto, seccion, 'borrador');
  }

  //*****************************************//
  //****  Listas                          ****//
  //*****************************************//

  async verLista(contexto: Contexto, ruta: unknown, estado: unknown): Promise<VistaListaIa> {
    const cuentaId = exigirCuenta(contexto);
    const tipo = exigirTipo(ruta);
    const e = estadoDe(estado);
    const doc = await leerDocumento(this.db, cuentaId, e);
    const borrador = e === 'borrador' ? doc : await leerDocumento(this.db, cuentaId, 'borrador');
    const filas = await leerElementos(this.db, cuentaId, e, tipo);
    return { tipo, estado: e, revision: borrador.revision, version: doc.version, items: elementosEfectivosIa(tipo, filas) };
  }

  async guardarElemento(contexto: Contexto, ruta: unknown, clave: unknown, cuerpo: unknown): Promise<VistaListaIa> {
    const cuentaId = exigirCuenta(contexto);
    const tipo = exigirTipo(ruta);
    const o = objeto(cuerpo);
    const auditoria = await this.db.transaccion(async cliente => {
      await tomarRevision(cliente, cuentaId, o.revision, contexto.actor.id);
      const todas = await leerElementos(cliente, cuentaId, 'borrador');
      const responsables = new Set(
        elementosEfectivosIa('responsable', todas.filter(f => f.tipo === 'responsable') as FilaElementoIa<'responsable'>[], true).map(r => r.clave),
      );
      const delCupo = rechazoDatoDelCupo(tipo, typeof clave === 'string' ? clave.trim() : '');
      if (delCupo) throw new ErrorValidacion(`Revisa el elemento de «${TITULOS_TIPO_ELEMENTO_IA[tipo]}».`, [delCupo]);
      const validado = validarElementoIa(tipo, clave, o, responsables);
      if (!validado.valor) throw new ErrorValidacion(`Revisa el elemento de «${TITULOS_TIPO_ELEMENTO_IA[tipo]}».`, validado.detalles);
      const { clave: c, datos, activo } = validado.valor;
      const delTipo = todas.filter(f => f.tipo === tipo);
      const previa = delTipo.find(f => f.clave === c) ?? null;
      const esNuevo = !previa && !IA_POR_DEFECTO.elementos[tipo].some(d => d.clave === c);
      if (esNuevo && tipo === 'servicio' && elementosEfectivosIa(tipo, delTipo as FilaElementoIa<'servicio'>[]).length >= LIMITES_IA.servicios.max) {
        throw new ErrorValidacion('Hay demasiados servicios.', [{ campo: 'clave', mensaje: `Hasta ${LIMITES_IA.servicios.max}.` }]);
      }
      if (esNuevo && tipo === 'responsable' && elementosEfectivosIa(tipo, delTipo as FilaElementoIa<'responsable'>[]).length >= LIMITES_IA.responsables.max) {
        throw new ErrorValidacion('Hay demasiados responsables.', [{ campo: 'clave', mensaje: `Hasta ${LIMITES_IA.responsables.max}.` }]);
      }
      if (esNuevo && tipo === 'dato_agendar' && elementosEfectivosIa(tipo, delTipo as FilaElementoIa<'dato_agendar'>[]).length >= LIMITES_IA.datosAgendar.max) {
        throw new ErrorValidacion('Hay demasiados datos para agendar.', [{ campo: 'clave', mensaje: `Hasta ${LIMITES_IA.datosAgendar.max}.` }]);
      }
      if (tipo === 'responsable' && !activo) await exigirResponsableLibre(cliente, cuentaId, c);
      const orden = validado.valor.orden ?? previa?.orden ?? (delTipo.length ? Math.max(...delTipo.map(f => f.orden)) + 1 : 0);
      await cliente.query(
        `INSERT INTO ia_elementos (cuenta_id, estado, tipo, clave, datos, activo, orden, actualizado_por, actualizado_en)
         VALUES ($1, 'borrador', $2, $3, $4::jsonb, $5, $6, $7, now())
         ON CONFLICT (cuenta_id, estado, tipo, clave)
         DO UPDATE SET datos = EXCLUDED.datos, activo = EXCLUDED.activo, orden = EXCLUDED.orden,
                       actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [cuentaId, tipo, c, JSON.stringify(datos), activo, orden, contexto.actor.id],
      );
      const antes = previa ? { datos: previa.datos, activo: previa.activo, orden: previa.orden } : null;
      const despues = { datos, activo, orden };
      return { [c]: { antes, despues } };
    });
    await this.auditar(contexto, cuentaId, 'ia_elemento_guardado', tipo, auditoria);
    return this.verLista(contexto, ruta, 'borrador');
  }

  async borrarElemento(contexto: Contexto, ruta: unknown, clave: unknown, revision: unknown): Promise<VistaListaIa> {
    const cuentaId = exigirCuenta(contexto);
    const tipo = exigirTipo(ruta);
    const c = typeof clave === 'string' ? clave : '';
    const auditoria = await this.db.transaccion(async cliente => {
      await tomarRevision(cliente, cuentaId, numero(revision), contexto.actor.id);
      const previa = (await leerElementos(cliente, cuentaId, 'borrador', tipo)).find(f => f.clave === c);
      if (!previa) throw new ErrorNoEncontrado('Ese elemento no tiene cambios en el borrador.');
      // Un responsable por defecto vuelve a su valor por defecto: sigue existiendo y nada queda colgando.
      const esDefecto = IA_POR_DEFECTO.elementos[tipo].some(d => d.clave === c);
      if (tipo === 'responsable' && !esDefecto) await exigirResponsableLibre(cliente, cuentaId, c);
      await cliente.query(`DELETE FROM ia_elementos WHERE cuenta_id = $1 AND estado = 'borrador' AND tipo = $2 AND clave = $3`, [cuentaId, tipo, c]);
      return { [c]: { antes: { datos: previa.datos, activo: previa.activo, orden: previa.orden }, despues: null } };
    });
    await this.auditar(contexto, cuentaId, 'ia_elemento_borrado', tipo, auditoria);
    return this.verLista(contexto, ruta, 'borrador');
  }

  /** Reordena: cada clave queda con su posición; las de por defecto sin fila se crean con sus datos en null. */
  async reordenar(contexto: Contexto, ruta: unknown, cuerpo: unknown): Promise<VistaListaIa> {
    const cuentaId = exigirCuenta(contexto);
    const tipo = exigirTipo(ruta);
    const o = objeto(cuerpo);
    const claves = Array.isArray(o.claves) && o.claves.every(c => typeof c === 'string') ? (o.claves as string[]) : null;
    if (!claves || new Set(claves).size !== claves.length) throw new ErrorValidacion('Manda la lista de claves en el orden nuevo, sin repetidos.', [{ campo: 'claves', mensaje: 'Lista de claves.' }]);
    const auditoria = await this.db.transaccion(async cliente => {
      await tomarRevision(cliente, cuentaId, o.revision, contexto.actor.id);
      const efectivos = elementosEfectivosIa(tipo, (await leerElementos(cliente, cuentaId, 'borrador', tipo)) as FilaElementoIa<typeof tipo>[]);
      const conocidas = new Set(efectivos.map(e => e.clave));
      const desconocidas = claves.filter(c => !conocidas.has(c));
      if (desconocidas.length) throw new ErrorValidacion('Hay claves que no están en la lista.', [{ campo: 'claves', mensaje: desconocidas.join(', ') }]);
      for (const [i, c] of claves.entries()) {
        const e = efectivos.find(x => x.clave === c)!;
        await cliente.query(
          `INSERT INTO ia_elementos (cuenta_id, estado, tipo, clave, datos, activo, orden, actualizado_por)
           VALUES ($1, 'borrador', $2, $3, $4::jsonb, $5, $6, $7)
           ON CONFLICT (cuenta_id, estado, tipo, clave) DO UPDATE SET orden = EXCLUDED.orden, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
          [cuentaId, tipo, c, JSON.stringify(e.valor ?? {}), e.activo, i, contexto.actor.id],
        );
      }
      return { orden: { antes: efectivos.map(e => e.clave), despues: claves } };
    });
    await this.auditar(contexto, cuentaId, 'ia_lista_reordenada', tipo, auditoria);
    return this.verLista(contexto, ruta, 'borrador');
  }

  //*****************************************//
  //****  Publicar, descartar, versiones  ****//
  //*****************************************//

  async diferencias(contexto: Contexto): Promise<{ cambios: CambioIa[] }> {
    const cuentaId = exigirCuenta(contexto);
    return { cambios: diferenciasIa(await leerFoto(this.db, cuentaId, 'publicada'), await leerFoto(this.db, cuentaId, 'borrador')) };
  }

  async publicar(contexto: Contexto, cuerpo: unknown): Promise<{ version: number; publicadaEn: string }> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const nota = o.nota === undefined || o.nota === null ? null : typeof o.nota === 'string' ? o.nota.trim() || null : undefined;
    if (nota === undefined || (nota && nota.length > LIMITES_IA.notaPublicacion.max)) {
      throw new ErrorValidacion('Revisa la nota.', [{ campo: 'nota', mensaje: `Texto de hasta ${LIMITES_IA.notaPublicacion.max} caracteres.` }]);
    }
    const resultado = await this.db.transaccion(async cliente => {
      await tomarRevision(cliente, cuentaId, o.revision, contexto.actor.id);
      const borradorDoc = await leerDocumento(cliente, cuentaId, 'borrador');
      const borrador: FotoIa = { documento: borradorDoc.contenido, elementos: await leerElementos(cliente, cuentaId, 'borrador') };
      const publicadaDoc = await leerDocumento(cliente, cuentaId, 'publicada');
      const publicada: FotoIa = { documento: publicadaDoc.contenido, elementos: await leerElementos(cliente, cuentaId, 'publicada') };
      const cambios = diferenciasIa(publicada, borrador);
      if (!cambios.length) throw new ErrorReglaNegocio('No hay cambios que publicar: el borrador es igual a lo publicado.');
      const version = publicadaDoc.version + 1;
      await cliente.query(
        `UPDATE ia_configuracion SET contenido = $2::jsonb, version = $3, actualizado_por = $4, actualizado_en = now()
          WHERE cuenta_id = $1 AND estado = 'publicada'`,
        [cuentaId, JSON.stringify(borrador.documento), version, contexto.actor.id],
      );
      await reemplazarElementos(cliente, cuentaId, 'publicada', borrador.elementos, contexto.actor.id);
      await cliente.query(`UPDATE ia_configuracion SET version = $2, restaurada_de = NULL WHERE cuenta_id = $1 AND estado = 'borrador'`, [cuentaId, version]);
      const contenido: ContenidoVersionIa = { documento: borrador.documento, elementos: borrador.elementos };
      const fila = await cliente.query<{ publicada_en: Date }>(
        `INSERT INTO ia_configuracion_versiones (id, cuenta_id, version, contenido, origen, restaurada_de, nota, publicada_por)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8) RETURNING publicada_en`,
        [randomUUID(), cuentaId, version, JSON.stringify(contenido), borradorDoc.restauradaDe ? 'restauracion' : 'publicacion', borradorDoc.restauradaDe, nota, contexto.actor.id],
      );
      // El tono publicado es el `ajustes.tono` que el agente ya recibe en /contexto y el que usa el prompt visible.
      const tono = borrador.documento.comportamiento?.tono ?? null;
      if (tono) await cliente.query(`UPDATE ajustes_cuenta SET tono = $2 WHERE cuenta_id = $1`, [cuentaId, tono]);
      return {
        version,
        publicadaEn: new Date(fila.rows[0]!.publicada_en).toISOString(),
        anterior: publicadaDoc.version,
        restauradaDe: borradorDoc.restauradaDe,
        cambios: cambios.map(c => `${c.seccion}.${c.campo}`),
      };
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ia_publicada',
      recurso: 'ia',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { seccion: 'publicacion', campos: { version: resultado.anterior } },
      despues: { seccion: 'publicacion', campos: { version: resultado.version, nota, restauradaDe: resultado.restauradaDe, cambios: resultado.cambios } },
    });
    // El enlace de la política de datos es un dato de las respuestas rápidas de Chatwoot.
    if (resultado.cambios.some(c => c.startsWith('datosPersonales.'))) await this.respuestasRapidas?.solicitar(cuentaId, 'política de datos publicada');
    return { version: resultado.version, publicadaEn: resultado.publicadaEn };
  }

  async descartar(contexto: Contexto, cuerpo: unknown): Promise<ResumenIa> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const descartados = await this.db.transaccion(async cliente => {
      await tomarRevision(cliente, cuentaId, o.revision, contexto.actor.id);
      const publicada = await leerFoto(cliente, cuentaId, 'publicada');
      const borrador = await leerFoto(cliente, cuentaId, 'borrador');
      const cambios = diferenciasIa(publicada, borrador);
      const version = (await leerDocumento(cliente, cuentaId, 'publicada')).version;
      await cliente.query(
        `UPDATE ia_configuracion SET contenido = $2::jsonb, version = $3, restaurada_de = NULL WHERE cuenta_id = $1 AND estado = 'borrador'`,
        [cuentaId, JSON.stringify(publicada.documento), version],
      );
      await reemplazarElementos(cliente, cuentaId, 'borrador', publicada.elementos, contexto.actor.id);
      return cambios.map(c => `${c.seccion}.${c.campo}`);
    });
    await this.auditar(contexto, cuentaId, 'ia_borrador_descartado', 'borrador', { descartados: { antes: descartados, despues: null } });
    return this.resumen(contexto);
  }

  async versiones(contexto: Contexto, limite: unknown): Promise<{ items: VersionIaResumen[] }> {
    const cuentaId = exigirCuenta(contexto);
    const n = limiteEntre(limite, 50, 200);
    const r = await this.db.query<{ version: number; origen: 'publicacion' | 'restauracion'; restaurada_de: number | null; nota: string | null; nombre: string | null; publicada_en: Date }>(
      `SELECT v.version, v.origen, v.restaurada_de, v.nota, ${AUTOR_VERSION} AS nombre, v.publicada_en
         FROM ia_configuracion_versiones v LEFT JOIN usuarios u ON u.id = v.publicada_por
        WHERE v.cuenta_id = $1 ORDER BY v.version DESC LIMIT $2`,
      [cuentaId, n],
    );
    return {
      items: r.rows.map(f => ({
        version: Number(f.version),
        origen: f.origen,
        restauradaDe: f.restaurada_de === null ? null : Number(f.restaurada_de),
        nota: f.nota,
        publicadaPor: f.nombre,
        publicadaEn: new Date(f.publicada_en).toISOString(),
      })),
    };
  }

  async verVersion(contexto: Contexto, version: unknown): Promise<VersionIaResumen & { contenido: ContenidoVersionIa }> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.versionDe(this.db, cuentaId, version);
    return fila;
  }

  async restaurar(contexto: Contexto, version: unknown, cuerpo: unknown): Promise<ResumenIa> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const restaurada = await this.db.transaccion(async cliente => {
      await tomarRevision(cliente, cuentaId, o.revision, contexto.actor.id);
      const v = await this.versionDe(cliente, cuentaId, version);
      await cliente.query(
        `UPDATE ia_configuracion SET contenido = $2::jsonb, restaurada_de = $3 WHERE cuenta_id = $1 AND estado = 'borrador'`,
        [cuentaId, JSON.stringify(v.contenido.documento ?? {}), v.version],
      );
      await reemplazarElementos(cliente, cuentaId, 'borrador', (v.contenido.elementos ?? []) as FilaElementoIa[], contexto.actor.id);
      return v.version;
    });
    await this.auditar(contexto, cuentaId, 'ia_version_restaurada', 'borrador', { version: { antes: null, despues: restaurada } });
    return this.resumen(contexto);
  }

  async historial(contexto: Contexto, limite: unknown): Promise<{
    items: { accion: string; seccion: string | null; campos: { campo: string; antes: unknown; despues: unknown }[]; actor: string | null; ocurridoEn: string }[];
  }> {
    const cuentaId = exigirCuenta(contexto);
    const n = limiteEntre(limite, 100, 500);
    const r = await this.db.query<{ accion: string; antes: any; despues: any; nombre: string | null; ocurrido_en: Date }>(
      `SELECT a.accion, a.antes, a.despues, u.nombre_completo AS nombre, a.ocurrido_en
         FROM auditoria a LEFT JOIN usuarios u ON u.id = a.actor_id
        WHERE a.cuenta_id = $1 AND a.recurso = 'ia' ORDER BY a.ocurrido_en DESC LIMIT $2`,
      [cuentaId, n],
    );
    return {
      items: r.rows.map(f => {
        const antes = (f.antes?.campos ?? {}) as Record<string, unknown>;
        const despues = (f.despues?.campos ?? {}) as Record<string, unknown>;
        const campos = [...new Set([...Object.keys(antes), ...Object.keys(despues)])].map(campo => ({ campo, antes: antes[campo] ?? null, despues: despues[campo] ?? null }));
        // Sin persona (la siembra inicial de la 071), el autor que dejó escrito el registro.
        const actor = f.nombre ?? (typeof f.despues?.autor === 'string' ? f.despues.autor : null);
        return { accion: f.accion, seccion: f.despues?.seccion ?? f.antes?.seccion ?? null, campos, actor, ocurridoEn: new Date(f.ocurrido_en).toISOString() };
      }),
    };
  }

  //*****************************************//
  //****  Apoyo                           ****//
  //*****************************************//

  private async versionDe(db: Consultable, cuentaId: string, version: unknown): Promise<VersionIaResumen & { contenido: ContenidoVersionIa }> {
    const n = Number(version);
    if (!Number.isInteger(n) || n < 1) throw new ErrorValidacion('Versión inválida.', [{ campo: 'version', mensaje: 'Un número de versión publicada.' }]);
    const r = await db.query<{ version: number; origen: 'publicacion' | 'restauracion'; restaurada_de: number | null; nota: string | null; nombre: string | null; publicada_en: Date; contenido: ContenidoVersionIa }>(
      `SELECT v.version, v.origen, v.restaurada_de, v.nota, ${AUTOR_VERSION} AS nombre, v.publicada_en, v.contenido
         FROM ia_configuracion_versiones v LEFT JOIN usuarios u ON u.id = v.publicada_por
        WHERE v.cuenta_id = $1 AND v.version = $2`,
      [cuentaId, n],
    );
    const f = r.rows[0];
    if (!f) throw new ErrorNoEncontrado('No existe esa versión.');
    return {
      version: Number(f.version),
      origen: f.origen,
      restauradaDe: f.restaurada_de === null ? null : Number(f.restaurada_de),
      nota: f.nota,
      publicadaPor: f.nombre,
      publicadaEn: new Date(f.publicada_en).toISOString(),
      contenido: f.contenido,
    };
  }

  /** Auditoría con `recurso = 'ia'`: `{ seccion, campos: { ruta: valor } }`, solo con lo que cambió. */
  private async auditar(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    seccion: string,
    cambios: Record<string, { antes: unknown; despues: unknown }>,
  ): Promise<void> {
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion,
      recurso: 'ia',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { seccion, campos: Object.fromEntries(Object.entries(cambios).map(([k, v]) => [k, v.antes])) },
      despues: { seccion, campos: Object.fromEntries(Object.entries(cambios).map(([k, v]) => [k, v.despues])) },
    });
  }
}

/** Antes de quitar o desactivar un responsable, que ningún servicio efectivo del borrador lo use. */
async function exigirResponsableLibre(db: Consultable, cuentaId: string, clave: string): Promise<void> {
  const filas = (await leerElementos(db, cuentaId, 'borrador', 'servicio')) as FilaElementoIa<'servicio'>[];
  const usan = elementosEfectivosIa('servicio', filas, true).filter(p => p.efectivo.responsable === clave).map(p => p.efectivo.nombre);
  if (usan.length) {
    throw new ErrorValidacion('Ese responsable está en uso.', [{ campo: 'clave', mensaje: `Lo usan: ${usan.join(', ')}. Cámbialo primero en esos servicios.` }]);
  }
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
  }
  return cuerpo as Record<string, unknown>;
}

export function estadoDe(valor: unknown): EstadoConfiguracionIa {
  if (valor === undefined || valor === null || valor === '' || valor === 'borrador') return 'borrador';
  if (valor === 'publicada') return 'publicada';
  throw new ErrorValidacion('Estado inválido.', [{ campo: 'estado', mensaje: 'borrador o publicada.' }]);
}

function exigirSeccion(clave: unknown): ClaveSeccionIa {
  if (!esClaveSeccionIa(clave)) throw new ErrorNoEncontrado('No existe esa sección. Vuelve a cargar la página.');
  return clave;
}

function exigirTipo(ruta: unknown): TipoElementoIa {
  const tipo = tipoElementoDeRuta(ruta);
  if (!tipo) throw new ErrorNoEncontrado('No existe esa lista. Vuelve a cargar la página.');
  return tipo;
}

function numero(valor: unknown): number | null {
  if (typeof valor === 'number') return valor;
  if (typeof valor === 'string' && /^\d+$/.test(valor)) return Number(valor);
  return null;
}

function limiteEntre(valor: unknown, porDefecto: number, maximo: number): number {
  if (valor === undefined || valor === '') return porDefecto;
  const n = Number(valor);
  if (!Number.isInteger(n) || n < 1 || n > maximo) throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: `Entre 1 y ${maximo}.` }]);
  return n;
}

/** Una sección cuyos campos son todos null equivale a «por defecto»: se guarda como ausente. */
function sinNulos(valor: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!valor) return null;
  return Object.values(valor).some(v => v !== null) ? valor : null;
}

function camposCambiados(antes: Record<string, unknown> | null, despues: Record<string, unknown> | null): Record<string, { antes: unknown; despues: unknown }> {
  const salida: Record<string, { antes: unknown; despues: unknown }> = {};
  for (const campo of new Set([...Object.keys(antes ?? {}), ...Object.keys(despues ?? {})])) {
    const a = antes?.[campo] ?? null;
    const d = despues?.[campo] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(d)) salida[campo] = { antes: a, despues: d };
  }
  return salida;
}

function prefijar(detalles: { campo: string; mensaje: string }[], seccion: string): { campo: string; mensaje: string }[] {
  return detalles.map(d => ({ campo: d.campo.startsWith(seccion) ? d.campo : `${seccion}.${d.campo}`, mensaje: d.mensaje }));
}
