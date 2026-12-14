import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CATEGORIAS_TEMA_NEGOCIO,
  ESTADOS_CONOCIMIENTO_IA,
  IA_POR_DEFECTO,
  columnasDeEstadoConocimiento,
  estadoConocimiento,
  type EstadoConocimientoIa,
  type BeneficiarioIa,
  type DestinosChatwootIa,
  type FichaIa,
  type TemaNegocioVista,
  type TemaConocimientoIa,
  type AsesoriaIa,
} from '../../comun/contratos';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { CasosReglasAgente } from '../agente/casos-reglas';
import { comparable } from '../catalogo-agente/busqueda';
import { CasosCatalogoAgente } from '../catalogo-agente/casos-catalogo-agente';
import { ambitoDe, exigirVisible, idsVisibles } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import { SincronizadorRespuestasRapidas } from '../respuestas-rapidas/sincronizador-respuestas-rapidas';
import { FESTIVOS_NACIONALES } from '../protocolos/motor-protocolos';
import { CasosFichaIa, type PersonaConFicha } from './casos-ficha-ia';
import { TEMA_ASESORIA_CONDICIONES, TEMA_ASESORIA_MEDIOS_PAGO } from './casos-ia-agente';
import { consultarProfesionalesIa } from './profesionales-ia';
import { festivosConocidosHasta, hoyBogota } from './tiempo-ia';
import { fijarPrecioAsesoria } from './precio-asesoria';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * MODULO-IA : las secciones con efecto inmediato. Ninguna duplica datos: las reglas son `reglas_agente` (016, con
 * la lógica de `CasosReglasAgente`), el conocimiento es `negocio_temas_agente` (064, con la de `CasosCatalogoAgente`,
 * que valida y audita), el horario y los festivos son los de la agenda de la IA (042), los profesionales y el catálogo
 * se leen de sus tablas. Aquí solo se agregan el estado del conocimiento (vigente, por confirmar, retirado), la
 * asesoría como dato configurable y la ficha del cliente vista desde el panel.
 */
@Injectable()
export class CasosIaDatos {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly reglas: CasosReglasAgente,
    private readonly catalogo: CasosCatalogoAgente,
    private readonly fichas: CasosFichaIa,
    // para listar equipos y personas de Chatwoot en «Responsables». Opcional: sin él, listas vacías.
    @Optional() @Inject(AdministracionChatwoot) private readonly chatwoot?: AdministracionChatwoot,
    // Respuestas rápidas de Chatwoot (184): el precio de la asesoría está en sus textos; se piden actualizar. Opcional para los dobles.
    @Optional() @Inject(SincronizadorRespuestasRapidas) private readonly respuestasRapidas?: Pick<SincronizadorRespuestasRapidas, 'solicitar'> | null,
  ) {}

  //*****************************************//
  //****  Reglas de negocio (016)         ****//
  //*****************************************//

  async listarReglas(contexto: Contexto) {
    const { reglas } = await this.reglas.listar(contexto);
    return { reglas };
  }

  crearRegla(contexto: Contexto, cuerpo: unknown) {
    return this.reglas.crearRegla(contexto, cuerpo);
  }

  editarRegla(contexto: Contexto, id: string, cuerpo: unknown) {
    return this.reglas.editarRegla(contexto, id, cuerpo);
  }

  eliminarRegla(contexto: Contexto, id: string) {
    return this.reglas.eliminarRegla(contexto, id);
  }

  //*****************************************//
  //****  Horarios (042)                  ****//
  //*****************************************//

  async horarios(contexto: Contexto) {
    const cuentaId = exigirCuenta(contexto);
    const hoy = hoyBogota();
    const laboral = await this.db.query<{ dia_semana: number; activo: boolean; hora_inicio: string; hora_fin: string }>(
      `SELECT dia_semana, activo, hora_inicio::text, hora_fin::text FROM agenda_ia_horario WHERE cuenta_id = $1 ORDER BY dia_semana`,
      [cuentaId],
    );
    const negocio = await this.db.query<{ id: string; fecha: string; motivo: string | null }>(
      `SELECT id, fecha::text AS fecha, motivo FROM agenda_ia_bloqueos WHERE cuenta_id = $1 AND tipo = 'festivo' AND fecha >= $2::date ORDER BY fecha`,
      [cuentaId, hoy],
    );
    const ajustes = await this.db.query<{ activo: boolean }>(`SELECT activo FROM agenda_ia_ajustes WHERE cuenta_id = $1`, [cuentaId]);
    return {
      laboral: laboral.rows.map(f => ({ dia: Number(f.dia_semana), activo: f.activo, desde: f.hora_inicio.slice(0, 5), hasta: f.hora_fin.slice(0, 5) })),
      laboralPorDefecto: IA_POR_DEFECTO.horarioLaboral,
      festivos: {
        nacionales: [...FESTIVOS_NACIONALES].filter(f => f >= hoy).sort(),
        negocio: negocio.rows,
        conocidosHasta: festivosConocidosHasta(),
      },
      agendaActiva: ajustes.rows[0]?.activo === true,
    };
  }

  //*****************************************//
  //****  Conocimiento (064)              ****//
  //*****************************************//

  async listarConocimiento(contexto: Contexto, filtros: Record<string, unknown>): Promise<{ items: TemaConocimientoIa[]; conteo: Record<EstadoConocimientoIa, number> }> {
    const estado = filtroDe(filtros.estado, ESTADOS_CONOCIMIENTO_IA, 'estado');
    const categoria = filtroDe(filtros.categoria, CATEGORIAS_TEMA_NEGOCIO, 'categoria');
    const q = typeof filtros.q === 'string' ? comparable(filtros.q.trim()) : '';
    const todos = (await this.catalogo.listarTemas(contexto)).items.map(comoConocimiento);
    const conteo = { vigente: 0, por_confirmar: 0, retirado: 0 } as Record<EstadoConocimientoIa, number>;
    for (const t of todos) conteo[t.estado] += 1;
    const items = todos.filter(
      t =>
        (!estado || t.estado === estado) &&
        (!categoria || t.categoria === categoria) &&
        (!q || comparable(`${t.tema} ${t.valor} ${t.palabrasClave.join(' ')} ${t.clave}`).includes(q)),
    );
    return { items, conteo };
  }

  async crearConocimiento(contexto: Contexto, cuerpo: unknown): Promise<TemaConocimientoIa> {
    const o = objeto(cuerpo);
    const estado = estadoDe(o.estado ?? 'vigente');
    const cols = columnasDeEstadoConocimiento(estado, false);
    const { estado: _e, version: _v, ...resto } = o;
    return comoConocimiento(await this.catalogo.guardarTema(contexto, { ...resto, activo: cols.activo, porConfirmar: cols.porConfirmar }));
  }

  async editarConocimiento(contexto: Contexto, id: string, cuerpo: unknown): Promise<TemaConocimientoIa> {
    if (!UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese tema.');
    const o = objeto(cuerpo);
    const actual = (await this.catalogo.listarTemas(contexto)).items.find(t => t.id === id);
    if (!actual) throw new ErrorNoEncontrado('No encontramos ese tema.');
    if (o.version !== undefined && o.version !== actual.version) {
      throw new ErrorConflicto('Otra persona cambió este tema mientras lo editabas. Recarga para ver la versión actual.', [{ campo: 'version', mensaje: `La versión actual es ${actual.version}.` }]);
    }
    const estado = o.estado === undefined ? estadoConocimiento(actual.activo, actual.porConfirmar) : estadoDe(o.estado);
    const cols = columnasDeEstadoConocimiento(estado, actual.porConfirmar);
    const { estado: _e, version: _v, id: _i, origen: _o, actualizadoEn: _a, ...resto } = o;
    const entrada = {
      clave: actual.clave,
      categoria: actual.categoria,
      tema: actual.tema,
      valor: actual.valor,
      palabrasClave: actual.palabrasClave,
      visibleAgente: actual.visibleAgente,
      fuente: actual.fuente,
      orden: actual.orden,
      ...resto,
      activo: cols.activo,
      porConfirmar: cols.porConfirmar,
    };
    return comoConocimiento(await this.catalogo.guardarTema(contexto, entrada, id));
  }

  //*****************************************//
  //****  Asesoría                      ****//
  //*****************************************//

  async asesoria(contexto: Contexto): Promise<AsesoriaIa> {
    const cuentaId = exigirCuenta(contexto);
    const ajustes = await this.db.query<{ costo_asesoria_cop: number }>(`SELECT costo_asesoria_cop FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
    const temas = await this.temasAsesoria(cuentaId);
    const condiciones = temas.find(t => t.clave === TEMA_ASESORIA_CONDICIONES && t.activo) ?? null;
    const medios = temas.find(t => t.clave === TEMA_ASESORIA_MEDIOS_PAGO && t.activo) ?? null;
    const precio = Number(ajustes.rows[0]?.costo_asesoria_cop ?? 0);
    return {
      precioCop: precio > 0 ? precio : null,
      condiciones: condiciones?.valor ?? null,
      mediosPago: medios?.valor ?? null,
      estado: condiciones?.porConfirmar || medios?.porConfirmar ? 'por_confirmar' : 'vigente',
      fuente: condiciones?.fuente ?? medios?.fuente ?? null,
    };
  }

  async guardarAsesoria(contexto: Contexto, cuerpo: unknown): Promise<AsesoriaIa> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const detalles: { campo: string; mensaje: string }[] = [];
    let precio: number | null | undefined;
    if (o.precioCop !== undefined) {
      if (o.precioCop === null) precio = 0;
      else if (typeof o.precioCop === 'number' && Number.isInteger(o.precioCop) && o.precioCop >= 0 && o.precioCop <= 50_000_000) precio = o.precioCop;
      else detalles.push({ campo: 'precioCop', mensaje: 'Un valor entero en pesos, de 0 a 50.000.000 (vacío = sin configurar).' });
    }
    const texto = (valor: unknown, campo: string): string | null | undefined => {
      if (valor === undefined) return undefined;
      if (valor === null || (typeof valor === 'string' && !valor.trim())) return null;
      if (typeof valor !== 'string' || valor.trim().length < 2 || valor.trim().length > 4000) {
        detalles.push({ campo, mensaje: 'Entre 2 y 4000 caracteres.' });
        return undefined;
      }
      return valor.trim();
    };
    const condiciones = texto(o.condiciones, 'condiciones');
    const medios = texto(o.mediosPago, 'mediosPago');
    const estado = o.estado === undefined ? undefined : o.estado === 'vigente' || o.estado === 'por_confirmar' ? o.estado : (detalles.push({ campo: 'estado', mensaje: 'vigente o por_confirmar.' }), undefined);
    const fuente = o.fuente === undefined ? undefined : o.fuente === null ? null : typeof o.fuente === 'string' && o.fuente.trim().length <= 300 ? o.fuente.trim() || null : (detalles.push({ campo: 'fuente', mensaje: 'Hasta 300 caracteres.' }), undefined);
    if (detalles.length) throw new ErrorValidacion('Revisa la asesoría.', detalles);

    const antes = await this.asesoria(contexto);
    if (precio !== undefined) await fijarPrecioAsesoria(this.db, cuentaId, precio);
    const temas = await this.temasAsesoria(cuentaId);
    const escribir = async (clave: string, tema: string, valor: string | null | undefined, palabras: string[]) => {
      const actual = temas.find(t => t.clave === clave) ?? null;
      if (valor === undefined && estado === undefined && fuente === undefined) return;
      if (!actual && (valor === undefined || valor === null)) return;
      const porConfirmar = estado === undefined ? (actual?.porConfirmar ?? false) : estado === 'por_confirmar';
      const entrada = {
        clave,
        categoria: actual?.categoria ?? 'datos_negocio',
        tema: actual?.tema ?? tema,
        valor: valor ?? actual?.valor ?? '',
        palabrasClave: actual?.palabrasClave ?? palabras,
        visibleAgente: true,
        porConfirmar,
        fuente: fuente === undefined ? (actual?.fuente ?? 'Panel · Inteligencia artificial › Asesoría') : fuente,
        orden: actual?.orden ?? 0,
        // Vaciar el texto retira el tema (no se borra: queda en la auditoría).
        activo: valor === null ? false : true,
      };
      if (valor === null) entrada.valor = actual!.valor;
      await this.catalogo.guardarTema(contexto, entrada, actual?.id);
    };
    await escribir(TEMA_ASESORIA_CONDICIONES, 'Asesoría', condiciones, ['asesoria', 'consulta', 'cuanto cuesta la asesoria']);
    await escribir(TEMA_ASESORIA_MEDIOS_PAGO, 'Medios de pago de la asesoría', medios, ['medios de pago', 'como pagar', 'transferencia', 'tarjeta']);
    const despues = await this.asesoria(contexto);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ia_asesoria_editada',
      recurso: 'ia',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { seccion: 'asesoria', campos: antes as unknown as Record<string, unknown> },
      despues: { seccion: 'asesoria', campos: despues as unknown as Record<string, unknown> },
    });
    if (antes.precioCop !== despues.precioCop) await this.respuestasRapidas?.solicitar(cuentaId, 'precio de la asesoría');
    return despues;
  }

  //*****************************************//
  //****  Profesionales y catálogo        ****//
  //*****************************************//

  async profesionales(contexto: Contexto) {
    const cuentaId = exigirCuenta(contexto);
    return { items: await consultarProfesionalesIa(this.db, cuentaId) };
  }

  /**
   * los equipos y las personas de Chatwoot para «Responsables» (se elige de la lista; antes se escribía el número).
   * Sin las cuentas técnicas. Si Chatwoot no está configurado o no responde, `conectado: false`: el panel lo dice.
   */
  async chatwootDestinos(contexto: Contexto): Promise<DestinosChatwootIa> {
    exigirCuenta(contexto);
    if (!this.chatwoot?.configurada()) return { conectado: false, equipos: [], personas: [] };
    try {
      const [equipos, agentes] = await Promise.all([this.chatwoot.equipos(), this.chatwoot.agentes()]);
      const porNombre = (a: { nombre: string }, b: { nombre: string }) => a.nombre.localeCompare(b.nombre, 'es');
      return {
        conectado: true,
        equipos: equipos.map(e => ({ id: e.id, nombre: e.nombre })).sort(porNombre),
        personas: agentes.filter(a => !a.tecnico).map(a => ({ id: a.id, nombre: a.nombre })).sort(porNombre),
      };
    } catch {
      return { conectado: false, equipos: [], personas: [] };
    }
  }

  //*****************************************//
  //****  Ficha desde el panel            ****//
  //*****************************************//

  async ficha(contexto: Contexto, tipo: string, id: string): Promise<FichaIa> {
    const cuentaId = exigirCuenta(contexto);
    if ((tipo !== 'lead' && tipo !== 'cliente' && tipo !== 'beneficiario') || !UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa persona.');
    // El beneficiario se ve con el permiso de quien escribe por ella.
    const deQuien = await this.personaDeFicha(cuentaId, tipo, id);
    if (!deQuien) throw new ErrorNoEncontrado('No encontramos esa persona.');
    // Con el módulo y el ámbito de esa persona (`ambito-propios.ts`): sin él, o ajena, 404.
    await exigirVisible(this.db, contexto, cuentaId, deQuien.tipo, deQuien.id).catch((e: unknown) => {
      if (e instanceof ErrorNoEncontrado) throw new ErrorNoEncontrado('No encontramos esa persona.');
      if (e instanceof ErrorProhibido) {
        throw new ErrorProhibido(deQuien.tipo === 'lead' ? 'Para ver la ficha de un lead hace falta poder ver leads.' : 'Para ver la ficha de un cliente hace falta poder ver clientes.');
      }
      throw e;
    });
    const persona: PersonaConFicha = { tipo, id };
    const ficha = await this.fichas.leer(cuentaId, persona);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ficha_ia_consultada',
      recurso: tipo,
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { campos: Object.keys(ficha.campos) },
    });
    return ficha;
  }

  /** De quién depende ver una ficha: el lead o el cliente. null si no existe. */
  private async personaDeFicha(
    cuentaId: string,
    tipo: 'lead' | 'cliente' | 'beneficiario',
    id: string,
  ): Promise<{ tipo: 'lead' | 'cliente'; id: string } | null> {
    if (tipo === 'lead' || tipo === 'cliente') return { tipo, id };
    const solicitante = (await this.fichas.beneficiario(this.db, cuentaId, id))?.solicitante;
    return solicitante ? { tipo: solicitante.tipo, id: solicitante.id } : null;
  }

  /**
   * Las beneficiarios de una conversación, para ver en «Qué hizo el agente» la ficha de la persona para quien es
   * la cita. Solo las de quien escribe con el permiso que se tiene (lead:leer o cliente:leer).
   */
  async beneficiarios(contexto: Contexto, conversacion: unknown): Promise<{ beneficiarios: BeneficiarioIa[] }> {
    const cuentaId = exigirCuenta(contexto);
    const { beneficiarios } = await this.fichas.beneficiariosDeConversacion(cuentaId, conversacion);
    // De quien escribe, con el módulo y el ámbito de su ficha (`ambito-propios.ts`).
    const [leads, clientes] = await Promise.all([ambitoDe(this.db, contexto, ['lead:leer']), ambitoDe(this.db, contexto, ['cliente:leer'])]);
    const deTipo = (t: 'lead' | 'cliente') => beneficiarios.filter(b => b.solicitante.tipo === t).map(b => b.solicitante.id);
    const [leadsVisibles, clientesVisibles] = await Promise.all([
      leads ? idsVisibles(this.db, cuentaId, contexto.actor.id, 'lead', deTipo('lead'), leads) : new Set<string>(),
      clientes ? idsVisibles(this.db, cuentaId, contexto.actor.id, 'cliente', deTipo('cliente'), clientes) : new Set<string>(),
    ]);
    return { beneficiarios: beneficiarios.filter(b => (b.solicitante.tipo === 'lead' ? leadsVisibles : clientesVisibles).has(b.solicitante.id)) };
  }

  private async temasAsesoria(cuentaId: string) {
    const r = await this.db.query<{ id: string; clave: string; categoria: string; tema: string; valor: string; palabras_clave: string[]; activo: boolean; por_confirmar: boolean; fuente: string | null; orden: number }>(
      `SELECT id, clave, categoria, tema, valor, palabras_clave, activo, por_confirmar, fuente, orden FROM negocio_temas_agente WHERE cuenta_id = $1 AND clave IN ($2, $3)`,
      [cuentaId, TEMA_ASESORIA_CONDICIONES, TEMA_ASESORIA_MEDIOS_PAGO],
    );
    return r.rows.map(f => ({
      id: f.id,
      clave: f.clave,
      categoria: f.categoria,
      tema: f.tema,
      valor: f.valor,
      palabrasClave: f.palabras_clave ?? [],
      activo: f.activo,
      porConfirmar: f.por_confirmar,
      fuente: f.fuente,
      orden: Number(f.orden),
    }));
  }
}

function comoConocimiento(t: TemaNegocioVista): TemaConocimientoIa {
  return {
    id: t.id,
    clave: t.clave,
    categoria: t.categoria,
    tema: t.tema,
    valor: t.valor,
    palabrasClave: t.palabrasClave,
    visibleAgente: t.visibleAgente,
    estado: estadoConocimiento(t.activo, t.porConfirmar),
    fuente: t.fuente,
    orden: t.orden,
    version: t.version,
    origen: t.origen,
    actualizadoEn: t.actualizadoEn,
  };
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
  return cuerpo as Record<string, unknown>;
}

function estadoDe(valor: unknown): EstadoConocimientoIa {
  if (typeof valor === 'string' && (ESTADOS_CONOCIMIENTO_IA as readonly string[]).includes(valor)) return valor as EstadoConocimientoIa;
  throw new ErrorValidacion('Revisa el estado.', [{ campo: 'estado', mensaje: 'vigente, por_confirmar o retirado.' }]);
}

function filtroDe<T extends string>(valor: unknown, lista: readonly T[], campo: string): T | null {
  if (valor === undefined || valor === '') return null;
  if (typeof valor === 'string' && (lista as readonly string[]).includes(valor)) return valor as T;
  throw new ErrorValidacion('Revisa los filtros.', [{ campo, mensaje: `Uno de: ${lista.join(', ')}.` }]);
}
