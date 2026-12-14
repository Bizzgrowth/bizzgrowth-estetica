/**
 *: lo que el agente expone al CRM bajo `/interno/ia/*`, con
 * `Authorization: Bearer <AGENTE_TOKEN_SERVICIO>` en tiempo constante (la misma guardia de `GET /interno/prompt`). Ninguno
 * envía nada a Chatwoot, a WhatsApp ni al cliente, ni escribe en el CRM.
 *
 *  a) `POST vista-previa`: el contexto completo que recibiría el modelo (instrucciones con las del negocio, formato,
 *     herramientas, horarios, conocimiento fijo), con la configuración publicada o el BORRADOR que pida el CRM.
 *  b) `POST probar` / `DELETE probar/:sesionId`: un turno de prueba con el modelo real y la configuración pedida, sobre un
 *     hilo propio en memoria (2 h). Las herramientas de consulta leen de verdad; las de EFECTO se simulan (apartar,
 *     liberar, confirmar, pasar a una persona, notas): la traza las marca `simulado: true` y nada sale del agente.
 *  c) `GET trazas?conversacion=&limite=&antesDe=` y `GET trazas/:turnoId`: «Qué hizo el agente» (`AlmacenTrazas`).
 *
 * La lógica pura vive aquí; el controlador de Nest es una capa fina (`ControladorIaInterno`).
 */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SERVICIOS_INICIALES_IA, ASESORIA_POR_DEFECTO_COP, type ContextoAgente, type RespuestaVistaPrevia, type TrazaTurno } from '../comun/contratos';
import { conTextosDelAgente } from '../nucleo/textos-agente';
import { CerebroHerramientas, type DependenciasCerebro } from '../cerebro/cerebro';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro, calendarioProximo } from '../cerebro/estado';
import { FORMATO_RESPUESTA } from '../cerebro/afirmaciones';
import { herramientasCerebro } from '../cerebro/herramientas';
import { lineaPrecioSinDar, motivosConLaObligatoria, NOMBRE_TEXTO_NEGOCIO } from '../cerebro/textos-negocio';
import { armarPrompt, horarioPublicadoCrm } from '../cerebro/instrucciones';
import { horarioDelEquipo } from '../turnos/horario';
import { esHechoFijo, hechosDelTurno } from '../cerebro/hechos';
import { ConocimientoDelCrm, type PuertoConocimiento } from '../cerebro/catalogo';
import { CacheConocimientoCrm } from '../cerebro/cache-conocimiento';
import type { PuertoModelo } from '../llm/cliente';
import { PUERTO_MODELO } from '../llm/cliente';
import { MemoriaHistorial, type ClienteHistorial, type EntradaHistorial } from '../llm/historial';
import { seudonimizar } from '../llm/seudonimizar';
import { relojAgenda } from '../motor/agenda-tiempo';
import { DATOS_NEGOCIO, horarioAtencion } from '../motor/negocio';
import { BaseDatos } from '../nucleo/base-datos';
import { ConfiguracionIaEnCaliente, type ConfiguracionIaEfectiva, type FuenteConfiguracionIa } from '../nucleo/config-ia';
import { Configuracion } from '../nucleo/configuracion';
import { conCronometro, Cronometro } from '../nucleo/tiempos';
import { PUERTO_CRM } from '../turnos/puertos';
import { GuardiaServicioAgente } from '../http/prompt-interno';
import { AlmacenTrazas, construirTraza, decisionDeTraza, diasDeTrazas } from './trazas';

export const RUTA_IA_INTERNO = 'interno/ia';
/** Lo que vive el hilo de una sesión de «Probar». */
export const SESION_PRUEBA_MS = 2 * 3_600_000;
export const MENSAJE_PRUEBA_MAX = 2_000;

/** Un Redis en memoria para los hilos de prueba (hash por clave, con caducidad). */
export class MemoriaDePrueba implements ClienteHistorial {
  private readonly datos = new Map<string, { campos: Map<string, string>; vence: number }>();
  ahora: () => number = () => Date.now();

  private hash(clave: string, crear = false) {
    const h = this.datos.get(clave);
    if (h && h.vence > this.ahora()) return h;
    if (h) this.datos.delete(clave);
    if (!crear) return null;
    const nuevo = { campos: new Map<string, string>(), vence: this.ahora() + SESION_PRUEBA_MS };
    this.datos.set(clave, nuevo);
    return nuevo;
  }
  async hgetall(clave: string): Promise<Record<string, string>> {
    return Object.fromEntries(this.hash(clave)?.campos ?? []);
  }
  async hset(clave: string, campo: string, valor: string): Promise<number> {
    this.hash(clave, true)!.campos.set(campo, valor);
    return 1;
  }
  async hdel(clave: string, ...campos: string[]): Promise<number> {
    const h = this.hash(clave);
    for (const c of campos) h?.campos.delete(c);
    return campos.length;
  }
  async expire(clave: string, segundos: number): Promise<number> {
    const h = this.hash(clave);
    if (h) h.vence = this.ahora() + Math.min(segundos * 1000, SESION_PRUEBA_MS);
    return 1;
  }
  /** Borra todo lo de una sesión (sus claves llevan el id de la conversación de prueba). */
  borrar(marca: string): number {
    let n = 0;
    for (const k of [...this.datos.keys()]) if (k.endsWith(marca)) n += Number(this.datos.delete(k));
    return n;
  }
}

/** El CRM de una prueba: las consultas, de verdad; lo que tiene efecto, simulado (nada se aparta ni se confirma). Pura. */
export function crmDePrueba(crm: DependenciasCerebro['crm']): DependenciasCerebro['crm'] {
  let n = 0;
  return {
    ...(crm.agendaIaFranjas ? { agendaIaFranjas: crm.agendaIaFranjas.bind(crm) } : {}),
    ...(crm.agenteCatalogoBuscar ? { agenteCatalogoBuscar: crm.agenteCatalogoBuscar.bind(crm) } : {}),
    ...(crm.agenteCatalogoIndice ? { agenteCatalogoIndice: crm.agenteCatalogoIndice.bind(crm) } : {}),
    ...(crm.agenteNegocio ? { agenteNegocio: crm.agenteNegocio.bind(crm) } : {}),
    ...(crm.agenteNegocioCategoria ? { agenteNegocioCategoria: crm.agenteNegocioCategoria.bind(crm) } : {}),
    ...(crm.agenteReglas ? { agenteReglas: crm.agenteReglas.bind(crm) } : {}),
    agendaIaApartar: async (p) => ({ ok: true as const, reservaId: `prueba-${++n}`, inicio: p.inicio, fin: p.inicio, estado: 'apartada' as const }),
    agendaIaLiberar: async () => ({ ok: true, estado: 'liberada' as const }),
    agendaIaConfirmar: async (p) => ({ ok: true as const, reservaId: p.reservaId, inicio: new Date().toISOString(), fin: new Date().toISOString(), estado: 'confirmada' as const }),
  };
}

/** Una petición validada de «Probar». Pura. */
export function validarPeticionProbar(cuerpo: unknown): { sesionId: string; estado: 'publicada' | 'borrador'; mensaje: string; reiniciar: boolean } {
  const c = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Record<string, unknown>;
  const sesionId = typeof c['sesionId'] === 'string' ? c['sesionId'].trim() : '';
  if (!/^[A-Za-z0-9-]{8,64}$/.test(sesionId)) throw new BadRequestException({ mensaje: 'sesionId debe ser un identificador (8 a 64 letras, cifras o guiones).' });
  const mensaje = typeof c['mensaje'] === 'string' ? c['mensaje'].trim() : '';
  if (!mensaje || mensaje.length > MENSAJE_PRUEBA_MAX) throw new BadRequestException({ mensaje: `mensaje debe tener de 1 a ${MENSAJE_PRUEBA_MAX} caracteres.` });
  return { sesionId, estado: c['estado'] === 'borrador' ? 'borrador' : 'publicada', mensaje, reiniciar: c['reiniciar'] === true };
}

/** El contexto de una prueba (sin persona real: un lead de prueba). */
function contextoDePrueba(costo: number | null): ContextoAgente {
  return {
    cuentaId: 'prueba',
    persona: { tipo: 'lead', id: '00000000-0000-4000-8000-0000000000aa', nombre: null, nueva: true },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: costo ?? ASESORIA_POR_DEFECTO_COP, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

/** El contexto fijo que ve el modelo con una configuración (publicada o borrador), sin nada de ninguna cliente. */
export async function armarVistaPrevia(p: {
  config: ConfiguracionIaEfectiva;
  costoAsesoriaCop: number;
  rafagaEsperaS: number;
  ejemplo: string | null;
  conocimiento: PuertoConocimiento;
  avisos?: string[];
  ahora?: Date;
}): Promise<RespuestaVistaPrevia> {
  const ahora = p.ahora ?? relojAgenda.ahora();
  // el prompt real, armado con la configuración (publicada o borrador) y con el origen de cada sección.
  const armado = armarPrompt({ config: p.config, costoAsesoriaCop: p.costoAsesoriaCop, iaConfirma: false });
  // el horario publicado en esta configuración, como en el turno real; sin él, el de motor/negocio.ts.
  const horario = horarioPublicadoCrm(p.config.horarioLaboral);
  const hechos = await hechosDelTurno({ mensajes: p.ejemplo ? [p.ejemplo] : [], servicioActual: null, costoAsesoriaCop: p.costoAsesoriaCop, conocimiento: p.conocimiento, horario, promocionNoVigente: armado.textos.promocionNoVigente }).catch(() => []);
  const fijos = hechos.filter((h) => esHechoFijo(h.id));
  const instrucciones = [armado.texto, FORMATO_RESPUESTA, fijos.length ? ['HECHOS (fijos):', ...fijos.map((h) => `[${h.id}] ${h.texto}`)].join('\n') : null].filter(Boolean).join('\n\n');
  const reglas: RespuestaVistaPrevia['reglas'] = armado.secciones.map((sec) => ({ origen: sec.origen === 'codigo' ? ('obligatoria' as const) : ('negocio' as const), texto: `${sec.titulo}${sec.origen === 'por_defecto' ? ' (valor por defecto del agente)' : sec.origen === 'crm' ? ' (publicado en el CRM)' : ''}: ${sec.texto}` }));
  // R17: lo del negocio que va fuera del prefijo (en pasar_a_asesora y en el ESTADO, cuando el código ve la situación).
  const t = armado.textos;
  const deDonde = (campo: keyof typeof NOMBRE_TEXTO_NEGOCIO) => (t.delCrm.includes(campo) ? ' (publicado en el CRM)' : ' (valor por defecto del agente)');
  reglas.push(
    { origen: 'negocio', texto: `${NOMBRE_TEXTO_NEGOCIO.motivosTraspaso}${deDonde('motivosTraspaso')}: ${motivosConLaObligatoria(t).join('; ')}. La urgencia de salud pasa siempre.` },
    { origen: 'negocio', texto: `${NOMBRE_TEXTO_NEGOCIO.insistePrecio}${deDonde('insistePrecio')}, en el turno siguiente a un precio que no se dio: ${lineaPrecioSinDar(t)}` },
    { origen: 'negocio', texto: `${NOMBRE_TEXTO_NEGOCIO.alPasarAPersona}${deDonde('alPasarAPersona')}, al pasarla a una persona o dejar su caso al equipo (una queja, un síntoma, un pago) y si pregunta qué sigue: ${t.alPasarAPersona}` },
    { origen: 'negocio', texto: `${NOMBRE_TEXTO_NEGOCIO.trasTraspaso}${deDonde('trasTraspaso')}: ${t.trasTraspaso}` },
    { origen: 'negocio', texto: `${NOMBRE_TEXTO_NEGOCIO.alVolverDePersona}${deDonde('alVolverDePersona')}, el primer turno después de que una persona del equipo le devuelve la conversación: ${t.alVolverDePersona}` },
    // en el hecho H-REGLA-PROMOCIONES (siempre) y en la corrección del verificador de promociones.
    { origen: 'negocio', texto: `${NOMBRE_TEXTO_NEGOCIO.promocionNoVigente}${deDonde('promocionNoVigente')}, si nombra una promoción, un descuento o un código que no está vigente hoy en Promociones (el código no la deja confirmar ni repetir su cifra): ${t.promocionNoVigente}` },
  );
  const calendario = calendarioProximo(ahora, 14, horarioDelEquipo(p.config.horarioLaboral, horarioAtencion()));
  return {
    generadoEn: new Date().toISOString(),
    seudonimizado: true,
    estado: p.config.estado,
    version: p.config.version,
    instrucciones,
    reglas,
    servicios: p.config.servicios.map((x) => ({ clave: x.clave, nombre: x.nombre, origen: (SERVICIOS_INICIALES_IA as readonly string[]).includes(x.clave) ? ('por_defecto' as const) : ('negocio' as const) })),
    conocimiento: hechos.map((h) => ({ clave: h.id, tema: h.texto.slice(0, 80), estado: 'vigente' as const, usado: true })),
    ficha: null,
    horarios: {
      laboralResumen: horario ?? DATOS_NEGOCIO.horario,
      atencionAgente: '24x7',
      festivosProximos: calendario.split(' · ').filter((d) => /festivo/.test(d)),
      rafagaEsperaS: p.config.rafagaEsperaS ?? p.rafagaEsperaS,
    },
    herramientas: herramientasCerebro(armado.textos).map((h) => ({ nombre: h.function.name, descripcion: h.function.description })),
    mensajes: p.ejemplo ? [{ rol: 'usuario' as const, texto: seudonimizar(p.ejemplo, [], { fechasDeAgenda: true }).texto }] : [],
    avisos: p.avisos ?? [],
  };
}

/**
 * Un turno de «Probar» sobre el hilo de la sesión. La traza va con `prueba: true` y vive con la sesión (no va a la base).
 */
export class ProbadorIa {
  private readonly memoria = new MemoriaDePrueba();
  private readonly historiales = new Map<string, { entradas: EntradaHistorial[]; vence: number; trazas: TrazaTurno[] }>();

  constructor(private readonly crear: (cliente: ClienteHistorial) => CerebroHerramientas) {}

  borrar(sesionId: string): boolean {
    const existia = this.historiales.delete(sesionId);
    this.memoria.borrar(`prueba-${sesionId}`);
    return existia;
  }

  async probar(p: { sesionId: string; mensaje: string; reiniciar: boolean; config: ConfiguracionIaEfectiva; costoAsesoriaCop: number | null }): Promise<{ sesionId: string; respuestas: string[]; traza: TrazaTurno }> {
    if (p.reiniciar) this.borrar(p.sesionId);
    for (const [id, h] of this.historiales) if (h.vence <= Date.now()) this.borrar(id);
    const hilo = this.historiales.get(p.sesionId) ?? { entradas: [], vence: 0, trazas: [] };
    hilo.vence = Date.now() + SESION_PRUEBA_MS;
    this.historiales.set(p.sesionId, hilo);
    const conversacionId = `prueba-${p.sesionId}`;
    const cerebro = this.crear(this.memoria);
    const cronometro = new Cronometro();
    // «Probar» usa los mensajes fijos y los límites de la configuración que se prueba (el borrador), solo en este turno.
    const r = await conCronometro(cronometro, () =>
      conTextosDelAgente(p.config, () => cerebro.turno({
        conversacionId,
        mensajes: [p.mensaje],
        historial: [...hilo.entradas],
        contexto: contextoDePrueba(p.costoAsesoriaCop),
        iaConfirma: false,
        primerMensaje: hilo.entradas.length === 0,
        configuracionIa: p.config,
      })),
    );
    if (r) hilo.entradas.push(...r.historial);
    const traza = construirTraza({
      turnoId: `${conversacionId}-${hilo.trazas.length + 1}`,
      conversacionId,
      inicio: new Date(cronometro.inicio),
      duracionMs: cronometro.totalMs,
      etapas: cronometro.resumen(),
      configuracion: { version: p.config.version, estado: p.config.estado },
      recibido: { texto: seudonimizar(p.mensaje, [], { fechasDeAgenda: true }).texto, adjuntos: [], rafaga: 1 },
      decision: r ? decisionDeTraza({ escalar: r.escalar, marcar: r.marcar, motivo: r.motivo, respuesta: r.texto, flags: r.flags }) : { tipo: 'silencio', motivo: 'sin respuesta del modelo' },
      cerebro: r?.traza ?? null,
      respuesta: null,
      prueba: true,
      error: r ? null : 'el modelo no respondió (tope de turnos o error)',
    });
    hilo.trazas.push(traza);
    return { sesionId: p.sesionId, respuestas: r ? [r.texto] : [], traza };
  }
}

@Controller(RUTA_IA_INTERNO)
@UseGuards(GuardiaServicioAgente)
export class ControladorIaInterno {
  private readonly log = new Logger('IaInterno');
  private readonly trazas: AlmacenTrazas;
  private readonly config: ConfiguracionIaEnCaliente;
  private readonly probador: ProbadorIa;
  private readonly crm: DependenciasCerebro['crm'];
  private readonly cacheConocimiento: CacheConocimientoCrm;

  constructor(
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Inject(BaseDatos) db: BaseDatos,
    @Inject(PUERTO_MODELO) modelo: PuertoModelo,
    @Inject(PUERTO_CRM) crm: DependenciasCerebro['crm'] & Partial<FuenteConfiguracionIa>,
    @Optional() @Inject(CerebroHerramientas) _cerebro?: CerebroHerramientas | null,
    /** la configuración compartida (app.module.ts): la publicada en caché, la misma del turno. */
    @Optional() @Inject(ConfiguracionIaEnCaliente) config?: ConfiguracionIaEnCaliente,
    /** la caché compartida del conocimiento del CRM (la misma del turno). */
    @Optional() @Inject(CacheConocimientoCrm) cacheConocimiento?: CacheConocimientoCrm,
  ) {
    this.crm = crm;
    this.cacheConocimiento = cacheConocimiento ?? new CacheConocimientoCrm(null, this.log);
    const cacheDelProbador = this.cacheConocimiento;
    this.trazas = new AlmacenTrazas(db, diasDeTrazas(process.env), this.log, configuracion.claveCola ?? null);
    this.config = config ?? new ConfiguracionIaEnCaliente(typeof crm.configuracionIa === 'function' ? (crm as FuenteConfiguracionIa) : null, this.log);
    // La prueba: el mismo cerebro de producción (seudonimización y revisor del entorno), con el CRM de prueba y efectos
    // simulados, sobre la memoria de la sesión.
    this.probador = new ProbadorIa(
      (cliente) =>
        new CerebroHerramientas({
          modelo,
          crm: crmDePrueba(crm),
          estado: new MemoriaEstadoCerebro(cliente),
          memoria: new MemoriaHistorial(cliente, { warn: () => undefined }),
          mensajes: new MemoriaMensajesCerebro(cliente),
          seudonimiza: (process.env['AGENTE_CEREBRO_SEUDONIMIZA'] ?? '').trim().toLowerCase() === 'encendido',
          simulado: true,
          log: this.log,
          cacheConocimiento: cacheDelProbador,
        }),
    );
  }

  @Get('trazas')
  async listar(@Query('conversacion') conversacion?: string, @Query('limite') limite?: string, @Query('antesDe') antesDe?: string) {
    if (!conversacion || !/^[A-Za-z0-9-]{1,64}$/.test(conversacion)) throw new BadRequestException({ mensaje: 'conversacion es obligatoria.' });
    const r = await this.trazas.listar(conversacion, Number(limite ?? 50), antesDe?.trim() || null);
    return { ...r, retencionDias: this.trazas.dias };
  }

  @Get('trazas/:turnoId')
  async leer(@Param('turnoId') turnoId: string) {
    const t = await this.trazas.leer(String(turnoId).slice(0, 80));
    if (!t) throw new NotFoundException({ mensaje: 'No hay traza de ese turno (o ya venció).' });
    return t;
  }

  @Post('vista-previa')
  @HttpCode(200)
  async vistaPrevia(@Body() cuerpo: unknown): Promise<RespuestaVistaPrevia> {
    const c = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Record<string, unknown>;
    const estado = c['estado'] === 'borrador' ? 'borrador' : 'publicada';
    const ejemplo = typeof (c['ejemplo'] as { mensaje?: unknown } | null)?.mensaje === 'string' ? String((c['ejemplo'] as { mensaje: string }).mensaje).slice(0, MENSAJE_PRUEBA_MAX) : null;
    const avisos: string[] = [];
    if (c['conversacion']) avisos.push('La lectura de una conversación real todavía no está en la vista previa: se muestra el contexto fijo.');
    const config = await this.config.leer(estado);
    // el precio publicado en «Asesoría» (antes 300.000 fijo aquí); sin él, el respaldo del contrato.
    return armarVistaPrevia({ config, costoAsesoriaCop: config?.asesoria?.precioCop ?? ASESORIA_POR_DEFECTO_COP, rafagaEsperaS: Math.round((this.configuracion.rafaga?.esperaMs ?? 0) / 1000), ejemplo, conocimiento: new ConocimientoDelCrm(this.crm, this.cacheConocimiento), avisos });
  }

  @Post('probar')
  @HttpCode(200)
  async probar(@Body() cuerpo: unknown) {
    const p = validarPeticionProbar(cuerpo);
    const config = await this.config.leer(p.estado);
    return this.probador.probar({ ...p, config, costoAsesoriaCop: null });
  }

  @Delete('probar/:sesionId')
  @HttpCode(200)
  borrar(@Param('sesionId') sesionId: string) {
    if (!this.probador.borrar(String(sesionId))) throw new NotFoundException({ mensaje: 'No hay una sesión de prueba con ese id.' });
    return { borrada: true };
  }
}
