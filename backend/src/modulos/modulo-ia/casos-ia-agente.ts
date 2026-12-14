import { ZONA_HORARIA } from '../../nucleo/zona';
import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  AJUSTES_INICIALES_AGENDA_IA,
  LIMITES_IA,
  NUMEROS_COMPORTAMIENTO_AGENTE,
  TEXTOS_COMPORTAMIENTO_AGENTE,
  TEXTOS_MENSAJES_FIJOS,
  elementosEfectivosIa,
  type ConfiguracionIaParaAgente,
  type TextoMensajeFijo,
  type EstadoConfiguracionIa,
  type FilaElementoIa,
  type MarcaIa,
  type ServicioIaParaAgente,
  type RespuestaProfesionalesIa,
  type RespuestaIndiceServiciosIa,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { comparable, puntajeTema } from '../catalogo-agente/busqueda';
import { consultarProfesionalesIa, contarProfesionalesIa } from './profesionales-ia';
import { leerDocumento, leerElementos, type Consultable } from './repositorio-ia';
import { festivosConocidosHasta, festivosNacionalesEntre, hoyBogota } from './tiempo-ia';
import { decisionDelPanel } from '../interruptores/estado';

/** 195: lo que decidió el negocio para lo que aplica el agente (en memoria, de la cuenta del negocio). */
export function interruptoresParaAgente(): NonNullable<ConfiguracionIaParaAgente['interruptores']> {
  return {
    seguimiento: decisionDelPanel('ia_seguimiento'),
    seguimientoAgenda: decisionDelPanel('ia_seguimiento_agenda'),
    queSigaLaIa: decisionDelPanel('ia_que_siga'),
  };
}

/** Las claves de los temas de la asesoría: las condiciones y los medios de pago que el agente puede decir. */
export const TEMA_ASESORIA_CONDICIONES = 'negocio-asesoria';
export const TEMA_ASESORIA_MEDIOS_PAGO = 'ia-asesoria-medios-pago';

/**
 * lo que el agente lee de «Reglas de la agenda de la IA» y cambia sin publicar en «Inteligencia artificial»: el
 * margen, la caducidad y si la IA confirma las citas (de los ajustes; sin fila, los iniciales), el horario base y los festivos del negocio desde hoy.
 */
async function operacionDeLaAgenda(db: Consultable, cuentaId: string, hoy: string) {
  const ajustes = await db.query<{ margen_min: number; caducidad_horas: number; ia_confirma: boolean | null }>(
    `SELECT margen_min, caducidad_horas, ia_confirma FROM agenda_ia_ajustes WHERE cuenta_id = $1`,
    [cuentaId],
  );
  const laboral = await db.query<{ dia_semana: number; activo: boolean; hora_inicio: string; hora_fin: string }>(
    `SELECT dia_semana, activo, hora_inicio::text, hora_fin::text FROM agenda_ia_horario WHERE cuenta_id = $1 ORDER BY dia_semana`,
    [cuentaId],
  );
  const negocio = await db.query<{ fecha: string }>(
    `SELECT DISTINCT fecha::text AS fecha FROM agenda_ia_bloqueos WHERE cuenta_id = $1 AND tipo = 'festivo' AND desde IS NULL AND fecha >= $2::date ORDER BY 1`,
    [cuentaId, hoy],
  );
  const a = ajustes.rows[0];
  return {
    agenda: {
      margenMin: a ? Number(a.margen_min) : AJUSTES_INICIALES_AGENDA_IA.margenMin,
      caducidadHoras: a ? Number(a.caducidad_horas) : AJUSTES_INICIALES_AGENDA_IA.caducidadHoras,
      // 182: si la IA confirma las citas que agenda (sin fila, apagado).
      iaConfirma: a ? a.ia_confirma === true : AJUSTES_INICIALES_AGENDA_IA.iaConfirma,
    },
    laboral: laboral.rows.map(f => ({ dia: Number(f.dia_semana), activo: f.activo, desde: f.hora_inicio.slice(0, 5), hasta: f.hora_fin.slice(0, 5) })),
    festivosNegocio: negocio.rows.map(f => f.fecha),
  };
}

/**
 * la huella de la marca de `/contexto` (`MarcaIa.huella`): cambia cuando cambia algo de la agenda que el agente lee
 * por su cuenta (margen, caducidad, horario base, festivos del negocio), para que lo lea en caliente sin esperar a que se
 * publique otra versión de «Inteligencia artificial».
 */
export async function huellaOperacionAgente(db: Consultable, cuentaId: string): Promise<string> {
  const o = await operacionDeLaAgenda(db, cuentaId, hoyBogota());
  // 195: también cambia al encender o apagar en el CRM lo que aplica el agente, para que lo lea en caliente.
  return createHash('sha256').update(JSON.stringify({ ...o, interruptores: interruptoresParaAgente() })).digest('hex').slice(0, 16);
}

/** Hoy hay un solo negocio: la primera cuenta activa (la misma regla de `CasosAgenteInterno.cuentaActiva`). */
@Injectable()
export class CuentaDelAgente {
  private cache: { id: string; expira: number } | null = null;

  constructor(private readonly db: BaseDatos) {}

  async id(): Promise<string> {
    const ahora = Date.now();
    if (this.cache && ahora < this.cache.expira) return this.cache.id;
    const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const id = fila.rows[0]?.id;
    if (!id) throw new ErrorNoEncontrado('No hay ningún negocio activo para la IA.');
    this.cache = { id, expira: ahora + 60_000 };
    return id;
  }
}

/**
 * MODULO-IA : lo que recibe y consulta el agente. La configuración corta (`GET /api/interno/agente/ia`,
 * con ETag) y las herramientas nuevas: servicios del agente (índice y uno) y profesionales. Todo de solo
 * lectura, sin datos de clientes ni claves. `estado = 'borrador'` solo lo usan «Qué ve el agente» y «Probar».
 */
@Injectable()
export class CasosIaAgente {
  constructor(private readonly db: BaseDatos) {}

  /** La marca de `/contexto`: la versión publicada y cuándo se publicó. */
  async marca(cuentaId: string): Promise<MarcaIa> {
    const doc = await leerDocumento(this.db, cuentaId, 'publicada');
    const huella = await huellaOperacionAgente(this.db, cuentaId);
    if (doc.version === 0) return { version: 0, actualizadoEn: null, huella };
    return { version: doc.version, actualizadoEn: doc.actualizadoEn, huella };
  }

  async configuracion(cuentaId: string, estado: EstadoConfiguracionIa): Promise<{ cuerpo: ConfiguracionIaParaAgente; etag: string }> {
    const doc = await leerDocumento(this.db, cuentaId, estado);
    const elementos = await leerElementos(this.db, cuentaId, estado);
    const c = doc.contenido;
    const hoy = hoyBogota();
    const operacion = await operacionDeLaAgenda(this.db, cuentaId, hoy);
    const festivos = [...new Set([...festivosNacionalesEntre(hoy, 400), ...operacion.festivosNegocio])].sort();
    // «Datos para agendar» publicados: los fijos y los del negocio (la misma lista que valida la ficha).
    const datosAgendar = elementosEfectivosIa('dato_agendar', elementos.filter(e => e.tipo === 'dato_agendar') as FilaElementoIa<'dato_agendar'>[], true);
    const servicios = elementosEfectivosIa('servicio', elementos.filter(e => e.tipo === 'servicio') as FilaElementoIa<'servicio'>[], true);
    const cuerpo: ConfiguracionIaParaAgente = {
      version: doc.version,
      estado,
      actualizadoEn: doc.actualizadoEn,
      comportamiento: {
        tono: c.comportamiento?.tono ?? null,
        identidad: c.comportamiento?.identidad ?? null,
        asesorar: c.comportamiento?.asesorar ?? null,
        agendar: c.comportamiento?.agendar ?? null,
        nuncaHacer: c.comportamiento?.nuncaHacer ?? null,
        // R17: lo de negocio que estaba en el código del agente (sembrado por la 081).
        presentarOpciones: c.comportamiento?.presentarOpciones ?? null,
        precioServicio: c.comportamiento?.precioServicio ?? null,
        insistePrecio: c.comportamiento?.insistePrecio ?? null,
        motivosTraspaso: c.comportamiento?.motivosTraspaso ?? null,
        alPasarAPersona: c.comportamiento?.alPasarAPersona ?? null,
        trasTraspaso: c.comportamiento?.trasTraspaso ?? null,
        // «Al volver de una persona».
        alVolverDePersona: c.comportamiento?.alVolverDePersona ?? null,
        // «Si pide una promoción que no está vigente».
        promocionNoVigente: c.comportamiento?.promocionNoVigente ?? null,
        // La nota interna si pide una promoción que no le aplica, solo si el negocio la cambió (sin ella, la de siempre).
        ...(c.comportamiento?.notaPromocionNoAplica ? { notaPromocionNoAplica: c.comportamiento.notaPromocionNoAplica } : {}),
        // el nombre propio de la asistente («Clara»), solo si el negocio lo puso (sin él, sin nombre propio).
        ...(c.comportamiento?.nombreAsistente ? { nombreAsistente: c.comportamiento.nombreAsistente } : {}),
        // La nota de cuando ella no eligió el servicio, la regla 6 del modo de respaldo, la naturalidad y el precio
        // insistente: solo los que tienen valor (sin él, el agente usa el de siempre).
        ...Object.fromEntries(
          [...TEXTOS_COMPORTAMIENTO_AGENTE, ...NUMEROS_COMPORTAMIENTO_AGENTE]
            .map(k => [k, c.comportamiento?.[k]] as const)
            .filter(([, v]) => v !== null && v !== undefined),
        ),
      },
      horarios: {
        zonaHoraria: ZONA_HORARIA,
        laboral: operacion.laboral,
        festivos,
        festivosConocidosHasta: festivosConocidosHasta(),
        rafagaEsperaS: c.horarios?.rafagaEsperaS ?? null,
        atencionAgente: c.horarios?.atencionAgente ?? null,
        // el horario de las personas y el seguimiento (null: los de siempre, los del agente hasta hoy).
        atencionPersonas: c.horarios?.atencionPersonas ?? null,
        seguimiento: c.horarios?.seguimiento ?? null,
      },
      // el margen y la caducidad de «Reglas de la agenda de la IA» (un solo dueño; el agente ya no tiene los suyos).
      agenda: operacion.agenda,
      asesoria: await this.asesoria(this.db, cuentaId),
      // los tres interruptores de «Voz y fotos» (null: prendido, el valor por defecto del agente).
      voz: {
        leerFotos: c.voz?.leerFotos ?? null,
        transcripcion: c.voz?.transcripcion ?? null,
        responderConVoz: c.voz?.responderConVoz ?? null,
        proveedorTranscripcion: c.voz?.proveedorTranscripcion ?? null,
        proveedorVoz: c.voz?.proveedorVoz ?? null,
      },
      // 195: seguimiento, seguimiento de la agenda y «que siga la IA», como los decidió el negocio (null: sin decidir).
      interruptores: interruptoresParaAgente(),
      // el aviso de tratamiento de datos y el enlace de la política (null: los de siempre).
      datosPersonales: {
        plazoRespuestaDiasHabiles: c.datosPersonales?.plazoRespuestaDiasHabiles ?? null,
        avisoDatos: c.datosPersonales?.avisoDatos ?? null,
        enlacePolitica: c.datosPersonales?.enlacePolitica ?? null,
        contactoPrivacidad: c.datosPersonales?.contactoPrivacidad ?? null,
      },
      // «Datos del negocio» (null: el agente dice el de por defecto, el de siempre).
      negocio: {
        nombre: c.negocio?.nombre ?? null,
        direccion: c.negocio?.direccion ?? null,
        comoLlegar: c.negocio?.comoLlegar ?? null,
        telefono: c.negocio?.telefono ?? null,
      },
      // «Mensajes fijos» (cada campo null: el agente dice el de siempre).
      mensajesFijos: {
        ...(Object.fromEntries(TEXTOS_MENSAJES_FIJOS.map(k => [k, c.mensajesFijos?.[k] ?? null])) as Record<TextoMensajeFijo, string | null>),
        graciasComprobante: c.mensajesFijos?.graciasComprobante ?? null,
        pedirDatos: c.mensajesFijos?.pedirDatos ?? null,
      },
      datosParaAgendar: {
        campos: datosAgendar.map(d => ({ clave: d.clave, ...d.efectivo })),
        sinDatosEnRiesgoVital: c.datosParaAgendar?.sinDatosEnRiesgoVital ?? true,
        sinDatosEnUrgenciaGrave: c.datosParaAgendar?.sinDatosEnUrgenciaGrave ?? true,
      },
      herramientas: {
        // si el protocolo pasa la conversación a una persona y la IA deja de responder en ella.
        servicios: servicios.map(p => ({ clave: p.clave, nombre: p.efectivo.nombre, detieneIa: p.efectivo.pasaAPersona && !p.efectivo.sigueAtendiendo })),
        ...(await this.conteos(cuentaId)),
      },
    };
    const hash = createHash('sha256').update(JSON.stringify(cuerpo)).digest('hex').slice(0, 16);
    return { cuerpo, etag: `"ia-${estado}-${doc.version}-${hash}"` };
  }

  async servicios(cuentaId: string, q: unknown, tema: unknown, estado: EstadoConfiguracionIa): Promise<{ cuerpo: RespuestaIndiceServiciosIa; etag: string }> {
    const texto = [textoBusqueda(q, 'q'), textoBusqueda(tema, 'tema')].filter(Boolean).join(' ');
    const doc = await leerDocumento(this.db, cuentaId, estado);
    const filas = (await leerElementos(this.db, cuentaId, estado, 'servicio')) as FilaElementoIa<'servicio'>[];
    let lista = elementosEfectivosIa('servicio', filas, true);
    if (texto) {
      lista = lista
        .map(p => ({ p, s: puntajeTema(texto, p.efectivo.nombre, p.efectivo.palabrasClave, p.efectivo.cuandoAplica) }))
        .filter(x => x.s >= 6)
        .sort((a, b) => b.s - a.s)
        .map(x => x.p);
    }
    const cuerpo: RespuestaIndiceServiciosIa = {
      servicios: lista.map(p => ({
        clave: p.clave,
        nombre: p.efectivo.nombre,
        cuandoAplica: recortar(p.efectivo.cuandoAplica, LIMITES_IA.cuandoAplicaIndice),
        urgente: p.efectivo.urgente,
      })),
      version: doc.version,
      estado,
    };
    const hash = createHash('sha256').update(JSON.stringify(cuerpo)).digest('hex').slice(0, 16);
    return { cuerpo, etag: `"ia-${estado}-${doc.version}-${hash}"` };
  }

  async servicio(cuentaId: string, clave: string, estado: EstadoConfiguracionIa): Promise<ServicioIaParaAgente> {
    const todas = await leerElementos(this.db, cuentaId, estado);
    const servicio = elementosEfectivosIa('servicio', todas.filter(e => e.tipo === 'servicio') as FilaElementoIa<'servicio'>[], true).find(p => p.clave === clave);
    if (!servicio) throw new ErrorNoEncontrado('No hay un servicio activo con esa clave.');
    const responsables = elementosEfectivosIa('responsable', todas.filter(e => e.tipo === 'responsable') as FilaElementoIa<'responsable'>[], true);
    const responsable = responsables.find(r => r.clave === servicio.efectivo.responsable) ?? null;
    return {
      clave: servicio.clave,
      ...servicio.efectivo,
      responsable: responsable ? { clave: responsable.clave, ...responsable.efectivo } : null,
      editado: servicio.origen !== 'por_defecto',
    };
  }

  async profesionales(cuentaId: string, servicio: unknown): Promise<RespuestaProfesionalesIa> {
    const filtro = textoBusqueda(servicio, 'servicio');
    const filas = await consultarProfesionalesIa(this.db, cuentaId);
    let profesionales = filas.map(f => ({
      nombre: f.nombre,
      especialidades: f.especialidades,
      servicios: [...new Set(f.servicios.map(p => p.nombre))].sort(),
      esReferente: f.esReferente,
    }));
    if (filtro) {
      const buscado = comparable(filtro);
      profesionales = profesionales.filter(e => e.servicios.some(p => comparable(p).includes(buscado)) || e.especialidades.some(s => comparable(s).includes(buscado)));
    }
    return { profesionales };
  }

  /** La asesoría: precio de `ajustes_cuenta` (0 = sin configurar) y los dos temas, si el agente puede verlos. */
  async asesoria(db: Consultable, cuentaId: string): Promise<ConfiguracionIaParaAgente['asesoria']> {
    const ajustes = await db.query<{ costo_asesoria_cop: number }>(`SELECT costo_asesoria_cop FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
    const temas = await db.query<{ clave: string; valor: string; por_confirmar: boolean }>(
      `SELECT clave, valor, por_confirmar FROM negocio_temas_agente
        WHERE cuenta_id = $1 AND clave IN ($2, $3) AND activo AND visible_agente`,
      [cuentaId, TEMA_ASESORIA_CONDICIONES, TEMA_ASESORIA_MEDIOS_PAGO],
    );
    const condiciones = temas.rows.find(t => t.clave === TEMA_ASESORIA_CONDICIONES) ?? null;
    const medios = temas.rows.find(t => t.clave === TEMA_ASESORIA_MEDIOS_PAGO) ?? null;
    const precio = Number(ajustes.rows[0]?.costo_asesoria_cop ?? 0);
    return {
      precioCop: precio > 0 ? precio : null,
      condiciones: condiciones?.valor ?? null,
      mediosPago: medios?.valor ?? null,
      estado: condiciones?.por_confirmar || medios?.por_confirmar ? 'por_confirmar' : 'vigente',
    };
  }

  private async conteos(cuentaId: string): Promise<{ reglasActivas: number; conocimientoVigente: number; catalogoActivos: number; profesionales: number }> {
    const profesionales = await contarProfesionalesIa(this.db, cuentaId);
    const r = await this.db.query<{ reglas: number; conocimiento: number; catalogo: number }>(
      `SELECT (SELECT count(*)::int FROM reglas_agente WHERE cuenta_id = $1 AND activa) AS reglas,
              (SELECT count(*)::int FROM negocio_temas_agente WHERE cuenta_id = $1 AND activo AND visible_agente AND NOT por_confirmar) AS conocimiento,
              (SELECT count(*)::int FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo) AS catalogo`,
      [cuentaId],
    );
    const f = r.rows[0];
    return { reglasActivas: Number(f?.reglas ?? 0), conocimientoVigente: Number(f?.conocimiento ?? 0), catalogoActivos: Number(f?.catalogo ?? 0), profesionales };
  }
}

function textoBusqueda(valor: unknown, campo: string): string {
  if (valor === undefined || valor === null) return '';
  if (typeof valor !== 'string' || valor.length > 200) throw new ErrorValidacion('Búsqueda inválida.', [{ campo, mensaje: 'Texto de hasta 200 caracteres.' }]);
  return valor.trim();
}

function recortar(texto: string, maximo: number): string {
  return texto.length <= maximo ? texto : `${texto.slice(0, maximo - 1).trimEnd()}…`;
}
