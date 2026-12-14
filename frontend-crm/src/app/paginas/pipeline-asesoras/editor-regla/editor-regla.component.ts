import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import {
  ACCIONES_DISPARADOR,
  ACCIONES_POR_RAMA_MAX,
  AVISO_WHATSAPP_REGLA,
  CAMPOS_DATO_REGLA,
  CAMPOS_WEBHOOK_DISPARADOR,
  DIA_MES_MAX,
  DIAS_TAREA_REGLA_MAX,
  FRECUENCIAS_REGLA,
  NOMBRE_CAMPO_DATO_REGLA,
  NOMBRE_DIA_SEMANA,
  NOMBRE_FRECUENCIA_REGLA,
  NOMBRE_VALOR_DATO_REGLA,
  TITULO_TAREA_REGLA_MAX,
  TOPE_CORRIDA_MAX,
  TOPE_CORRIDA_MIN,
  TOPE_CORRIDA_POR_DEFECTO,
  VALORES_DATO_REGLA,
  esProgramada,
  fraseProgramacion,
  hoyColombia,
  ESPERA_REVISION_META,
  CONDICIONES_DISPARADOR,
  CONDICIONES_EXTRA_MAX,
  HORAS_DIA,
  HORAS_ETAPA_MAX,
  HORAS_MAX,
  NIVELES_DISPARADOR,
  NOMBRE_CAMPO_WEBHOOK,
  NOMBRE_CONDICION_EXTRA,
  NOMBRE_NIVEL_DISPARADOR,
  NOMBRE_ORIGEN_DISPARADOR,
  NOTA_DISPARADOR_MAX,
  ORIGENES_DISPARADOR,
  TIPOS_CONDICION_EXTRA,
  fraseAccion,
  fraseCondicionExtra,
  fraseCuando,
  fraseDisparador,
  horasDePlazo,
  plazoEnUnidad,
  type AccionDisparador,
  type AccionDisparadorEntrada,
  type AlcanceReglaVista,
  type CampanasParaReglasVista,
  type CampoDatoRegla,
  type CampoWebhookDisparador,
  type CombinarCondiciones,
  type CondicionDisparador,
  type CondicionExtraEntrada,
  type DisparadorVista,
  type EntradaDisparador,
  type EquipoCrmReglaVista,
  type EquipoDisparador,
  type FrecuenciaRegla,
  type LineaDisparador,
  type MensajeAutomaticoSugerido,
  type ModoPalabras,
  type NivelLead,
  type OrigenDisparador,
  type PersonaReglaVista,
  type PipelineVista,
  type ProgramacionRegla,
  type ResponsableTareaRegla,
  type SimulacionReglaVista,
  type TarjetaPipeline,
  type TipoCondicionExtra,
  type UnidadPlazo,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AutomatizacionesService } from '../automatizaciones.service';
import { DisparadoresService } from '../configuracion/disparadores.service';
import { PipelineAsesorasService } from '../pipeline-asesoras.service';
import { avisosAlEncender, entradaDeRegla, reglaPideConfirmar } from '../frase-regla';
import { FormularioMensajeAutomaticoComponent, type DatosMensajeAutomatico } from '../../panel/campanas/formulario-mensaje-automatico.component';

/** Lo que recibe el editor: los pipelines (para las etapas), las líneas y equipos de Chatwoot y, si se edita, la regla. */
export interface DatosEditorRegla {
  pipelines: PipelineVista[];
  lineas: LineaDisparador[];
  equipos: EquipoDisparador[];
  /** La regla a cambiar; sin ella, una nueva. */
  regla?: DisparadorVista | null;
  /** Una regla nueva ya llena (una receta o «Añadir regla» desde una etapa). */
  borrador?: EntradaDisparador | null;
  /** Para «Probar con una persona»: la etapa que se propone primero. */
  etapaSugerida?: string | null;
  /** Una receta de recordatorio: el texto sugerido para crear su mensaje automático si todavía no hay uno. */
  whatsappSugerido?: MensajeAutomaticoSugerido | null;
  /** Para «Asignar a una persona» y el responsable de una tarea: las personas activas y los equipos del CRM. */
  personas?: PersonaReglaVista[];
  equiposCrm?: EquipoCrmReglaVista[];
}

/** Una condición de «y además» mientras se edita. */
interface FilaCondicion {
  clave: number;
  tipo: TipoCondicionExtra;
  etapaId: string;
  etiqueta: string;
  temperatura: NivelLead;
}

/** Una acción mientras se edita. */
interface FilaAccion {
  clave: number;
  tipo: AccionDisparador;
  etapaId: string;
  etiqueta: string;
  equipoId: string;
  nota: string;
  url: string;
  secreto: string;
  campos: CampoWebhookDisparador[];
  campanaId: string;
  /** Asignar: a una persona (`usuarioId`) o a quien menos tenga de un equipo (`equipoCrmId`). */
  modoAsignar: 'persona' | 'equipo';
  usuarioId: string;
  equipoCrmId: string;
  /** Tarea: qué, en cuántos días y de quién (`persona` usa `usuarioId`). */
  titulo: string;
  dias: number;
  responsable: ResponsableTareaRegla;
  /** Cambiar un dato: cuál y a qué valor (o la etiqueta que se quita). */
  campo: CampoDatoRegla;
  valor: string;
}

type Rama = 'si' | 'siNo';

let siguiente = 1;
const filaAccion = (o: Partial<FilaAccion> = {}): FilaAccion => ({
  clave: siguiente++,
  tipo: 'mover_etapa',
  etapaId: '',
  etiqueta: '',
  equipoId: '',
  nota: '',
  url: '',
  secreto: '',
  campos: [],
  campanaId: '',
  modoAsignar: 'persona',
  usuarioId: '',
  equipoCrmId: '',
  titulo: '',
  dias: 0,
  responsable: 'asesora',
  campo: 'temperatura',
  valor: '',
  ...o,
});
const filaCondicion = (o: Partial<FilaCondicion> = {}): FilaCondicion => ({ clave: siguiente++, tipo: 'tiene_etiqueta', etapaId: '', etiqueta: '', temperatura: 'caliente', ...o });

/** Los «cuándo» en palabras del negocio, en el orden en que más se usan. */
export const CUANDO_EN_PALABRAS: Readonly<Record<CondicionDisparador, string>> = {
  en_etapa: 'Lleva un tiempo en una etapa',
  sin_respuesta: 'No responde al último mensaje del negocio',
  sin_atender: 'Escribió y nadie le responde',
  mensaje: 'Escribe ciertas palabras',
  temperatura: 'Se vuelve un lead frío, tibio o caliente',
  origen: 'Llega por un anuncio, Instagram, Facebook…',
  recurrente: 'Cada día, cada semana o cada mes, a una hora',
  fecha_hora: 'Un día y una hora',
};
const ORDEN_CUANDO: readonly CondicionDisparador[] = ['en_etapa', 'sin_respuesta', 'sin_atender', 'mensaje', 'temperatura', 'origen', 'recurrente', 'fecha_hora'];

export const ENTONCES_EN_PALABRAS: Readonly<Record<AccionDisparador, string>> = {
  mover_etapa: 'Pasarla a una etapa',
  etiqueta: 'Ponerle una etiqueta',
  nota: 'Dejar una nota al equipo',
  equipo: 'Pasarla a un equipo',
  webhook: 'Avisar a otro sistema',
  plantilla: 'Mandarle un WhatsApp',
  asignar: 'Asignarla a una persona',
  tarea: 'Crear una tarea',
  cambiar_dato: 'Cambiar un dato',
};
const ORDEN_ENTONCES: readonly AccionDisparador[] = ['mover_etapa', 'etiqueta', 'nota', 'tarea', 'asignar', 'cambiar_dato', 'plantilla', 'equipo', 'webhook'];

/** Ejemplos de negocio para el «cuándo» elegido. */
const EJEMPLO_CUANDO: Readonly<Record<CondicionDisparador, string>> = {
  en_etapa: 'Ejemplo: si lleva 2 días en «Asesoría agendada» sin la etiqueta «confirmada».',
  sin_respuesta: 'Ejemplo: le mandamos los precios de la consultoría y lleva 3 días sin contestar.',
  sin_atender: 'Ejemplo: preguntó por el abono a las 9 y a las 11 nadie le ha contestado.',
  mensaje: 'Ejemplo: escribe «precio» o «cuánto cuesta» el plan premium.',
  temperatura: 'Ejemplo: el lead pasa a caliente porque pidió fecha para la asesoría.',
  origen: 'Ejemplo: llega una conversación desde un anuncio de Meta.',
  recurrente: 'Ejemplo: cada lunes a las 8, a quien sigue en «Seguimiento», una tarea de llamarla.',
  fecha_hora: 'Ejemplo: el 1 de diciembre a las 9, a quien tiene la etiqueta «gran-venta», pasarla a «Promoción».',
};

/**
 * El editor de reglas en lenguaje natural: «Cuando [algo pasa], y además [condición], entonces [acciones]», con listas
 * en palabras del negocio, la frase completa de vista previa siempre a la vista, «Probar con una persona» (qué haría
 * con alguien de verdad, sin ejecutar nada) y Guardar. Crea o cambia una regla del motor de siempre (los disparadores):
 * `POST` o `PUT pipeline-asesoras/disparadores`. Devuelve la regla guardada al cerrarse.
 */
@Component({
  selector: 'app-editor-regla',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, AyudaComponent, IconoComponent],
  templateUrl: './editor-regla.component.html',
  styleUrls: ['../configuracion/configuracion.scss', './editor-regla.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EditorReglaComponent {
  private disparadores = inject(DisparadoresService);
  private automatizaciones = inject(AutomatizacionesService);
  private pipelinesServicio = inject(PipelineAsesorasService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private referencia = inject<MatDialogRef<EditorReglaComponent, DisparadorVista>>(MatDialogRef);
  readonly datos = inject<DatosEditorRegla>(MAT_DIALOG_DATA);

  readonly cuandos = ORDEN_CUANDO.filter(c => (CONDICIONES_DISPARADOR as readonly string[]).includes(c));
  readonly cuandoEnPalabras = CUANDO_EN_PALABRAS;
  readonly ejemploCuando = EJEMPLO_CUANDO;
  readonly entonces = ORDEN_ENTONCES.filter(a => (ACCIONES_DISPARADOR as readonly string[]).includes(a));
  readonly entoncesEnPalabras = ENTONCES_EN_PALABRAS;
  readonly tiposCondicion = TIPOS_CONDICION_EXTRA;
  readonly nombreCondicion = NOMBRE_CONDICION_EXTRA;
  readonly niveles = NIVELES_DISPARADOR;
  readonly nombreNivel = NOMBRE_NIVEL_DISPARADOR;
  readonly origenes = ORIGENES_DISPARADOR;
  readonly nombreOrigen = NOMBRE_ORIGEN_DISPARADOR;
  readonly camposWebhook = CAMPOS_WEBHOOK_DISPARADOR;
  readonly nombreCampo = NOMBRE_CAMPO_WEBHOOK;
  readonly notaMax = NOTA_DISPARADOR_MAX;
  readonly accionesMax = ACCIONES_POR_RAMA_MAX;
  readonly condicionesMax = CONDICIONES_EXTRA_MAX;
  readonly esEdicion = Boolean(this.datos.regla);
  readonly avisoWhatsapp = AVISO_WHATSAPP_REGLA;
  readonly esperaMeta = ESPERA_REVISION_META;
  /** Los mensajes automáticos (los que se pueden elegir y los que esperan algo), y si el envío está encendido. */
  readonly campanas = signal<CampanasParaReglasVista | null>(null);
  /** Los que se pueden elegir ya: aprobados por otra persona y por Meta. */
  readonly mensajesListos = computed(() => (this.campanas()?.campanas ?? []).filter(c => c.disponible));
  /** Los que todavía esperan algo (a Meta o la aprobación), con lo que les falta. */
  readonly mensajesEnEspera = computed(() => (this.campanas()?.campanas ?? []).filter(c => !c.disponible));

  readonly nombre = signal('');
  readonly cuando = signal<CondicionDisparador>('en_etapa');
  readonly palabras = signal('');
  readonly modo = signal<ModoPalabras>('alguna');
  readonly plazo = signal(3);
  readonly unidad = signal<UnidadPlazo>('dias');
  readonly temperatura = signal<NivelLead>('caliente');
  readonly origen = signal<OrigenDisparador>('anuncio');
  readonly etapaCuando = signal('');
  readonly salvo = signal('');
  readonly lineas = signal<number[]>([]);
  readonly unaVez = signal(true);
  readonly condiciones = signal<FilaCondicion[]>([]);
  readonly combinar = signal<CombinarCondiciones>('y');
  readonly acciones = signal<FilaAccion[]>([filaAccion()]);
  readonly accionesSiNo = signal<FilaAccion[]>([]);
  readonly guardando = signal(false);
  readonly error = signal<string | null>(null);
  // Reglas de fecha u hora.
  readonly fecha = signal('');
  readonly hora = signal('08:00');
  readonly frecuencia = signal<FrecuenciaRegla>('semana');
  readonly diaSemana = signal(1);
  readonly diaMes = signal(1);
  readonly tope = signal(TOPE_CORRIDA_POR_DEFECTO);
  /** «Hoy serían N personas»: se recalcula sola al cambiar la regla (sin guardar nada). */
  readonly alcance = signal<AlcanceReglaVista | null>(null);
  readonly calculandoAlcance = signal(false);
  readonly frecuencias = FRECUENCIAS_REGLA;
  readonly nombreFrecuencia = NOMBRE_FRECUENCIA_REGLA;
  readonly diasSemana = [1, 2, 3, 4, 5, 6, 7];
  readonly nombreDiaSemana = NOMBRE_DIA_SEMANA;
  readonly diaMesMax = DIA_MES_MAX;
  readonly topeMin = TOPE_CORRIDA_MIN;
  readonly topeMax = TOPE_CORRIDA_MAX;
  readonly hoy = hoyColombia();
  // Asignar, tareas y datos.
  readonly personasEquipo: PersonaReglaVista[] = this.datos.personas ?? [];
  /** A quién se le puede asignar un lead: solo a quien tiene el módulo Leads. */
  readonly personasConLeads: PersonaReglaVista[] = this.personasEquipo.filter(p => p.conLeads !== false);
  readonly equiposCrm: EquipoCrmReglaVista[] = this.datos.equiposCrm ?? [];
  readonly camposDato = CAMPOS_DATO_REGLA;
  readonly nombreCampoDato = NOMBRE_CAMPO_DATO_REGLA;
  readonly nombreValorDato = NOMBRE_VALOR_DATO_REGLA;
  readonly tituloTareaMax = TITULO_TAREA_REGLA_MAX;
  readonly diasTareaMax = DIAS_TAREA_REGLA_MAX;

  // Probar con una persona.
  readonly etapaPrueba = signal('');
  readonly personas = signal<TarjetaPipeline[] | null>(null);
  readonly personaPrueba = signal('');
  readonly probando = signal(false);
  readonly simulacion = signal<SimulacionReglaVista | null>(null);

  /** Todas las etapas de los pipelines activos, con su pipeline («Contact center · Seguimiento»). */
  readonly etapas = computed(() =>
    this.datos.pipelines
      .filter(p => p.activo)
      .flatMap(p => p.etapas.map(e => ({ id: e.id, pipelineId: p.id, texto: this.datos.pipelines.length > 1 ? `${p.nombre} · ${e.nombre}` : e.nombre, nombre: e.nombre }))),
  );
  readonly usaPlazo = computed(() => this.cuando() === 'en_etapa' || this.cuando() === 'sin_respuesta' || this.cuando() === 'sin_atender');
  /** Una regla de fecha u hora: actúa sobre quien cumple las condiciones de «a quién». */
  readonly programada = computed(() => esProgramada(this.cuando()));
  /** Lo más que admite el plazo, en la unidad elegida: 30 días en una etapa; una semana en las demás. */
  readonly plazoMax = computed(() => {
    const horas = this.cuando() === 'en_etapa' ? HORAS_ETAPA_MAX : HORAS_MAX;
    return this.unidad() === 'dias' ? horas / HORAS_DIA : horas;
  });
  readonly eligeUnaVez = computed(() => this.cuando() === 'mensaje' || this.cuando() === 'sin_respuesta' || this.cuando() === 'sin_atender');
  readonly eligeLineas = computed(() => this.cuando() !== 'en_etapa' && !this.programada() && this.datos.lineas.length > 1);
  /** Avisar a otro sistema no va con las palabras de un mensaje (pueden ser datos sensibles). */
  readonly entoncesPosibles = computed(() => (this.cuando() === 'mensaje' ? this.entonces.filter(a => a !== 'webhook') : this.entonces));
  readonly equiposElegibles = computed(() => this.datos.equipos.filter(e => !e.asignaSolo));
  readonly bloques = computed(() => [
    { rama: 'si' as Rama, titulo: 'Entonces', lista: this.acciones() },
    ...(this.condiciones().length > 0 && !this.programada() ? [{ rama: 'siNo' as Rama, titulo: 'Si no se cumple (opcional)', lista: this.accionesSiNo() }] : []),
  ]);

  /** Cuándo llega la hora, tal como está en el formulario (`null` si no es de fecha u hora). */
  readonly programacion = computed<ProgramacionRegla | null>(() => {
    const c = this.cuando();
    if (!esProgramada(c)) return null;
    const f = this.frecuencia();
    return {
      fecha: c === 'fecha_hora' ? this.fecha() || null : null,
      hora: this.hora(),
      frecuencia: c === 'recurrente' ? f : null,
      diaSemana: c === 'recurrente' && f === 'semana' ? this.diaSemana() : null,
      diaMes: c === 'recurrente' && f === 'mes' ? this.diaMes() : null,
      tope: this.tope(),
    };
  });

  /** La frase completa de la regla, con lo que va eligiendo. */
  readonly frase = computed(() => {
    const cuando = fraseCuando(
      {
        condicion: this.cuando(),
        palabras: this.listaPalabras(),
        modoPalabras: this.modo(),
        horas: this.horas(),
        temperatura: this.temperatura(),
        origen: this.origen(),
        salvoEtiqueta: this.salvo().trim().toLowerCase() || null,
        programada: this.programacion() && (this.cuando() === 'recurrente' || this.fecha()) ? this.programacion() : null,
      },
      this.nombreEtapa(this.etapaCuando()),
    );
    const aQuien = this.programada();
    return fraseDisparador({
      cuando,
      condiciones: this.condiciones().map(c =>
        fraseCondicionExtra({ tipo: c.tipo, etiqueta: c.etiqueta.trim().toLowerCase() || null, temperatura: c.temperatura }, this.nombreEtapa(c.etapaId), aQuien),
      ),
      combinar: this.combinar(),
      acciones: this.acciones().map(a => this.fraseFila(a)),
      siNo: this.condiciones().length > 0 && !aQuien ? this.accionesSiNo().map(a => this.fraseFila(a)) : [],
      aQuien,
      tope: aQuien ? this.tope() : null,
    });
  });
  readonly conWhatsapp = computed(() => [...this.acciones(), ...this.accionesSiNo()].some(a => a.tipo === 'plantilla'));
  /** Lo que la regla hace o no hace con el cliente, dicho al lado de la frase. */
  readonly aclaracion = computed(() => {
    if (this.conWhatsapp()) return this.avisoWhatsapp;
    const todas = [...this.acciones(), ...this.accionesSiNo()];
    if (todas.some(a => a.tipo === 'nota' || a.tipo === 'etiqueta')) return 'La regla no le escribe al cliente: deja la nota y la etiqueta para que el equipo la vea en Chatwoot.';
    if (todas.some(a => a.tipo === 'tarea')) return 'La regla no le escribe al cliente: la tarea aparece en «Para hoy» y en su ficha.';
    return null;
  });

  /** «Hoy serían 37 personas (30 leads y 7 clientes); como mucho 50 cada vez.» */
  readonly textoAlcance = computed(() => {
    const a = this.alcance();
    if (!a) return null;
    const quienes = a.cumplen === 1 ? '1 persona' : `${a.cumplen} personas`;
    const detalle = a.cumplen > 0 && a.leads > 0 && a.clientes > 0 ? ` (${a.leads} leads y ${a.clientes} clientes)` : '';
    const tope = a.cumplen > a.tope ? `; como mucho ${a.tope} cada vez, el resto en la siguiente` : '';
    return `Hoy serían ${quienes}${detalle}${tope}.`;
  });
  /** Por qué no se puede elegir «Mandarle un WhatsApp» hoy, o `null`. */
  readonly motivoSinWhatsapp = computed(() => {
    const c = this.campanas();
    if (!c) return null;
    if (!c.envioActivo) return c.motivo ?? 'El envío de WhatsApp está apagado en el servidor.';
    if (!c.puedeEnviar) return 'Mandar un WhatsApp desde una regla lo activa quien puede enviar campañas. Pídeselo a administración.';
    return null;
  });
  /** Al editar una regla que avisa a otro sistema, la clave se pide de nuevo (nunca se muestra). */
  readonly pideClave = computed(() => this.esEdicion && [...this.acciones(), ...this.accionesSiNo()].some(a => a.tipo === 'webhook'));

  constructor() {
    const r = this.datos.regla;
    if (r) this.cargarRegla(r);
    else if (this.datos.borrador) this.cargarBorrador(this.datos.borrador);
    this.etapaPrueba.set(this.datos.etapaSugerida ?? (this.cuando() === 'en_etapa' ? this.etapaCuando() : '') ?? '');
    if (this.etapaPrueba()) this.cargarPersonas();
    this.cargarMensajes();
    // La vista previa de una regla de fecha u hora: se pide un momento después del último cambio.
    effect(onCleanup => {
      if (!this.programada() || this.falta() !== null) return this.alcance.set(null);
      const regla = this.entrada();
      const espera = setTimeout(() => untracked(() => this.pedirAlcance(regla)), 600);
      onCleanup(() => clearTimeout(espera));
    });
  }

  private pedirAlcance(regla: EntradaDisparador, luego?: (a: AlcanceReglaVista | null) => void): void {
    this.calculandoAlcance.set(true);
    this.automatizaciones.alcance({ ...regla, nombre: regla.nombre || 'Prueba' }).subscribe({
      next: a => {
        this.calculandoAlcance.set(false);
        this.alcance.set(a);
        luego?.(a);
      },
      error: () => {
        this.calculandoAlcance.set(false);
        this.alcance.set(null);
        luego?.(null);
      },
    });
  }

  /** Los mensajes automáticos; con una receta, se propone el que se llama como el texto sugerido. */
  private cargarMensajes(): void {
    this.automatizaciones.campanas().subscribe({
      next: c => {
        this.campanas.set(c);
        const sugerido = this.datos.whatsappSugerido?.nombre;
        const propuesto = sugerido ? this.mensajesListos().find(m => m.nombre.trim().toLowerCase() === sugerido.toLowerCase()) : undefined;
        if (propuesto) {
          for (const r of ['si', 'siNo'] as Rama[]) this.rama(r).update(l => l.map(a => (a.tipo === 'plantilla' && !a.campanaId ? { ...a, campanaId: propuesto.id } : a)));
        }
      },
      error: () =>
        this.campanas.set({ envioActivo: false, motivo: 'No pudimos leer los mensajes automáticos. Vuelve a intentarlo.', puedeEnviar: false, puedeCrear: false, campanas: [] }),
    });
  }

  /**
   * «Crear un mensaje automático»: el formulario de Campañas, encima del editor (la regla que se está escribiendo no se
   * pierde). Con una receta, viene con su texto sugerido. Cuando Meta y otra persona lo aprueben, se elige aquí.
   */
  crearMensajeAutomatico(): void {
    const datos: DatosMensajeAutomatico = { sugerencia: this.datos.whatsappSugerido ?? null };
    this.dialogo
      .open(FormularioMensajeAutomaticoComponent, { data: datos, width: '36rem', maxWidth: 'calc(100vw - 2rem)', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe(creado => {
        if (creado) this.cargarMensajes();
      });
  }

  //****  Cargar lo que ya existe  ****//

  private cargarRegla(r: DisparadorVista): void {
    this.cargarBorrador(entradaDeRegla(r));
  }

  private cargarBorrador(b: EntradaDisparador): void {
    this.nombre.set(b.nombre ?? '');
    this.cuando.set(b.condicion);
    this.palabras.set((b.palabras ?? []).join('\n'));
    this.modo.set(b.modoPalabras ?? 'alguna');
    if (b.horas) {
      const p = plazoEnUnidad(b.horas);
      this.plazo.set(p.cantidad);
      this.unidad.set(p.unidad);
    }
    if (b.temperatura) this.temperatura.set(b.temperatura);
    if (b.origen) this.origen.set(b.origen);
    this.etapaCuando.set(b.etapaCondicionId ?? '');
    this.salvo.set(b.salvoEtiqueta ?? '');
    this.lineas.set(b.lineas ?? []);
    this.unaVez.set(b.unaVez ?? true);
    if (b.programada) {
      this.fecha.set(b.programada.fecha ?? '');
      this.hora.set(b.programada.hora ?? '08:00');
      if (b.programada.frecuencia) this.frecuencia.set(b.programada.frecuencia);
      if (b.programada.diaSemana) this.diaSemana.set(b.programada.diaSemana);
      if (b.programada.diaMes) this.diaMes.set(b.programada.diaMes);
      this.tope.set(b.programada.tope ?? TOPE_CORRIDA_POR_DEFECTO);
    }
    this.condiciones.set(
      (b.condiciones ?? []).map(c => filaCondicion({ tipo: c.tipo, etapaId: c.etapaId ?? '', etiqueta: c.etiqueta ?? '', temperatura: c.temperatura ?? 'caliente' })),
    );
    this.combinar.set(b.combinar ?? 'y');
    const aFila = (a: AccionDisparadorEntrada) =>
      filaAccion({
        tipo: a.tipo,
        etapaId: a.etapaId ?? '',
        etiqueta: a.etiqueta ?? '',
        equipoId: a.equipoId ? String(a.equipoId) : '',
        nota: a.nota ?? '',
        url: a.url ?? '',
        campos: a.campos ?? [],
        campanaId: a.campanaId ?? '',
        modoAsignar: a.tipo === 'asignar' && a.equipoCrmId !== undefined && a.equipoCrmId !== null ? 'equipo' : 'persona',
        usuarioId: a.usuarioId ?? '',
        equipoCrmId: a.equipoCrmId ?? '',
        titulo: a.titulo ?? '',
        dias: a.dias ?? 0,
        responsable: a.responsable ?? 'asesora',
        campo: a.campo ?? 'temperatura',
        valor: a.valor ?? '',
      });
    const lista = b.acciones ?? (b.accion ? [{ tipo: b.accion, etapaId: b.etapaId, etiqueta: b.etiqueta, equipoId: b.equipoId, nota: b.nota }] : []);
    this.acciones.set(lista.length > 0 ? lista.map(aFila) : [filaAccion()]);
    this.accionesSiNo.set((b.accionesSiNo ?? []).map(aFila));
  }

  //****  Editar  ****//

  elegirCuando(valor: string): void {
    const c = valor as CondicionDisparador;
    this.cuando.set(c);
    if (c === 'en_etapa' && this.unidad() === 'horas' && this.plazo() < 1) this.plazo.set(1);
    if (c === 'mensaje') {
      const sinAviso = (lista: FilaAccion[]) => lista.map(a => (a.tipo === 'webhook' ? filaAccion({ clave: a.clave, tipo: 'etiqueta' }) : a));
      this.acciones.update(sinAviso);
      this.accionesSiNo.update(sinAviso);
    }
    // Una regla de fecha u hora necesita a quién (empieza con «está en la etapa…») y no lleva «si no se cumple».
    if (esProgramada(c)) {
      this.accionesSiNo.set([]);
      if (this.condiciones().length === 0) this.condiciones.set([filaCondicion({ tipo: 'etapa', etapaId: this.etapaCuando() })]);
    }
    this.simulacion.set(null);
  }

  /** El dato elegido, con su primer valor posible (o vacío si es una etiqueta). */
  elegirCampoDato(r: Rama, clave: number, campo: CampoDatoRegla): void {
    this.cambiarAccion(r, clave, { campo, valor: campo === 'quitar_etiqueta' ? '' : (VALORES_DATO_REGLA[campo][0] ?? '') });
  }

  valoresDato(campo: CampoDatoRegla): readonly string[] {
    return campo === 'quitar_etiqueta' ? [] : VALORES_DATO_REGLA[campo];
  }

  /** El responsable de una tarea en un solo selector: «asesora», «equipo» o «persona:<id>». */
  valorResponsable(a: FilaAccion): string {
    return a.responsable === 'persona' ? `persona:${a.usuarioId}` : a.responsable;
  }

  elegirResponsable(r: Rama, clave: number, valor: string): void {
    if (valor.startsWith('persona:')) this.cambiarAccion(r, clave, { responsable: 'persona', usuarioId: valor.slice('persona:'.length) });
    else this.cambiarAccion(r, clave, { responsable: valor as ResponsableTareaRegla, usuarioId: '' });
  }

  /** La persona elegida para asignar no tiene su usuario de Chatwoot: a los leads con conversación no se les asigna. */
  sinChatwoot(usuarioId: string): boolean {
    return Boolean(usuarioId) && this.personasEquipo.find(p => p.id === usuarioId)?.enChatwoot === false;
  }

  /** El texto de cuándo llega la hora, para el resumen bajo «Cuándo». */
  readonly textoProgramacion = computed(() => {
    const p = this.programacion();
    if (!p || (this.cuando() === 'fecha_hora' && !p.fecha)) return null;
    return fraseProgramacion(p);
  });

  valor(evento: Event): string {
    return (evento.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  numero(evento: Event): number {
    return Number((evento.target as HTMLInputElement).value);
  }

  marcado(evento: Event): boolean {
    return (evento.target as HTMLInputElement).checked;
  }

  alternarLinea(id: number, si: boolean): void {
    this.lineas.update(l => (si ? [...new Set([...l, id])] : l.filter(x => x !== id)));
  }

  agregarCondicion(): void {
    this.condiciones.update(l => (l.length >= CONDICIONES_EXTRA_MAX ? l : [...l, filaCondicion()]));
  }

  quitarCondicion(clave: number): void {
    this.condiciones.update(l => l.filter(c => c.clave !== clave));
    if (this.condiciones().length === 0) this.accionesSiNo.set([]);
  }

  cambiarCondicion(clave: number, cambio: Partial<Omit<FilaCondicion, 'clave'>>): void {
    this.condiciones.update(l => l.map(c => (c.clave === clave ? { ...c, ...cambio } : c)));
  }

  private rama(r: Rama) {
    return r === 'si' ? this.acciones : this.accionesSiNo;
  }

  agregarAccion(r: Rama): void {
    this.rama(r).update(l => (l.length >= ACCIONES_POR_RAMA_MAX ? l : [...l, filaAccion({ tipo: l.length === 0 ? 'mover_etapa' : 'nota' })]));
  }

  /** «Que además le llegue un WhatsApp»: una fila de «Mandarle un WhatsApp» al final de «Entonces». */
  agregarWhatsapp(): void {
    this.acciones.update(l => (l.length >= ACCIONES_POR_RAMA_MAX ? l : [...l, filaAccion({ tipo: 'plantilla' })]));
  }

  /** El texto del mensaje automático elegido, para leerlo antes de guardar. */
  cuerpoCampana(id: string): string | null {
    return id ? (this.campanas()?.campanas.find(c => c.id === id)?.cuerpo ?? null) : null;
  }

  quitarAccion(r: Rama, clave: number): void {
    this.rama(r).update(l => l.filter(a => a.clave !== clave));
  }

  cambiarAccion(r: Rama, clave: number, cambio: Partial<Omit<FilaAccion, 'clave'>>): void {
    this.rama(r).update(l => l.map(a => (a.clave === clave ? { ...a, ...cambio } : a)));
    this.simulacion.set(null);
  }

  marcarCampo(r: Rama, clave: number, campo: CampoWebhookDisparador, si: boolean): void {
    this.rama(r).update(l => l.map(a => (a.clave === clave ? { ...a, campos: CAMPOS_WEBHOOK_DISPARADOR.filter(c => (c === campo ? si : a.campos.includes(c))) } : a)));
  }

  //****  Lo que va a la API  ****//

  private listaPalabras(): string[] {
    return this.palabras()
      .split(/\n|,/)
      .map(p => p.trim())
      .filter(Boolean);
  }

  private horas(): number | null {
    return this.usaPlazo() ? horasDePlazo(this.plazo(), this.unidad()) : null;
  }

  /** La regla tal como la pide la API. */
  entrada(): EntradaDisparador {
    const c = this.cuando();
    const e: EntradaDisparador = { nombre: this.nombre().trim(), condicion: c, lineas: c === 'en_etapa' ? [] : this.lineas() };
    if (c === 'mensaje') {
      e.palabras = this.listaPalabras();
      e.modoPalabras = this.modo();
    }
    if (this.usaPlazo()) e.horas = this.horas();
    if (c === 'temperatura') e.temperatura = this.temperatura();
    if (c === 'origen') e.origen = this.origen();
    if (c === 'en_etapa') {
      e.etapaCondicionId = this.etapaCuando();
      const salvo = this.salvo().trim().toLowerCase();
      if (salvo) e.salvoEtiqueta = salvo;
    }
    if (this.eligeUnaVez()) e.unaVez = this.unaVez();
    const p = this.programacion();
    if (p) {
      e.programada =
        c === 'fecha_hora'
          ? { fecha: p.fecha, hora: p.hora, tope: p.tope }
          : { frecuencia: p.frecuencia, hora: p.hora, tope: p.tope, ...(p.diaSemana ? { diaSemana: p.diaSemana } : {}), ...(p.diaMes ? { diaMes: p.diaMes } : {}) };
    }
    e.acciones = this.acciones().map(a => this.accionApi(a));
    if (this.condiciones().length > 0) {
      e.condiciones = this.condiciones().map(x => this.condicionApi(x));
      e.combinar = this.combinar();
      if (this.accionesSiNo().length > 0) e.accionesSiNo = this.accionesSiNo().map(a => this.accionApi(a));
    }
    return e;
  }

  private accionApi(a: FilaAccion): AccionDisparadorEntrada {
    switch (a.tipo) {
      case 'mover_etapa':
        return { tipo: a.tipo, etapaId: a.etapaId };
      case 'etiqueta':
        return { tipo: a.tipo, etiqueta: a.etiqueta.trim().toLowerCase() };
      case 'equipo':
        return { tipo: a.tipo, equipoId: Number(a.equipoId) };
      case 'nota':
        return { tipo: a.tipo, nota: a.nota.trim() };
      case 'webhook':
        return { tipo: a.tipo, url: a.url.trim(), campos: a.campos, secreto: a.secreto };
      case 'plantilla':
        return { tipo: a.tipo, campanaId: a.campanaId };
      case 'asignar':
        return a.modoAsignar === 'equipo' ? { tipo: a.tipo, equipoCrmId: a.equipoCrmId } : { tipo: a.tipo, usuarioId: a.usuarioId };
      case 'tarea':
        return { tipo: a.tipo, titulo: a.titulo.trim(), dias: a.dias, responsable: a.responsable, ...(a.responsable === 'persona' ? { usuarioId: a.usuarioId } : {}) };
      case 'cambiar_dato':
        return { tipo: a.tipo, campo: a.campo, valor: a.campo === 'quitar_etiqueta' ? a.valor.trim().toLowerCase() : a.valor };
    }
  }

  private condicionApi(c: FilaCondicion): CondicionExtraEntrada {
    switch (c.tipo) {
      case 'etapa':
        return { tipo: c.tipo, etapaId: c.etapaId };
      case 'tiene_etiqueta':
      case 'no_tiene_etiqueta':
        return { tipo: c.tipo, etiqueta: c.etiqueta.trim().toLowerCase() };
      case 'temperatura':
        return { tipo: c.tipo, temperatura: c.temperatura };
    }
  }

  private fraseFila(a: FilaAccion): string {
    const equipo = this.datos.equipos.find(e => String(e.id) === a.equipoId);
    const campana = this.campanas()?.campanas.find(c => c.id === a.campanaId);
    const usuario = a.usuarioId && (a.tipo === 'tarea' ? a.responsable === 'persona' : a.modoAsignar === 'persona') ? this.personasEquipo.find(p => p.id === a.usuarioId) : undefined;
    const equipoCrm = a.tipo === 'asignar' && a.modoAsignar === 'equipo' ? this.equiposCrm.find(e => e.id === a.equipoCrmId) : undefined;
    return fraseAccion(
      {
        tipo: a.tipo,
        etiqueta: a.etiqueta.trim().toLowerCase(),
        equipoNombre: equipo?.nombre ?? null,
        url: a.url.trim(),
        campanaNombre: campana?.nombre ?? null,
        usuarioNombre: usuario?.nombre ?? null,
        equipoCrmNombre: equipoCrm?.nombre ?? null,
        titulo: a.titulo.trim(),
        dias: a.dias,
        responsable: a.responsable,
        campo: a.campo,
        valor: a.campo === 'quitar_etiqueta' ? a.valor.trim().toLowerCase() : a.valor,
      },
      this.nombreEtapa(a.etapaId),
    );
  }

  nombreEtapa(id: string): string | null {
    return id ? (this.etapas().find(e => e.id === id)?.nombre ?? null) : null;
  }

  /** Lo que falta para poder guardar o probar, en una frase; `null` si está completa. */
  readonly falta = computed<string | null>(() => {
    const c = this.cuando();
    if (c === 'mensaje' && this.listaPalabras().length === 0) return 'Escribe al menos una palabra.';
    if (c === 'en_etapa' && !this.etapaCuando()) return 'Elige la etapa en «Cuándo».';
    if (this.usaPlazo() && (!Number.isInteger(this.plazo()) || this.plazo() < 1 || this.plazo() > this.plazoMax())) return `El plazo va de 1 a ${this.plazoMax()} ${this.unidad() === 'dias' ? 'días' : 'horas'}.`;
    if (c === 'fecha_hora' && !this.fecha()) return 'Elige el día en «Cuándo».';
    if (esProgramada(c) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(this.hora())) return 'Elige la hora en «Cuándo».';
    if (c === 'recurrente' && this.frecuencia() === 'mes' && (!Number.isInteger(this.diaMes()) || this.diaMes() < 1 || this.diaMes() > DIA_MES_MAX)) return `El día del mes va de 1 a ${DIA_MES_MAX}.`;
    if (esProgramada(c) && (!Number.isInteger(this.tope()) || this.tope() < TOPE_CORRIDA_MIN || this.tope() > TOPE_CORRIDA_MAX)) return `El tope va de ${TOPE_CORRIDA_MIN} a ${TOPE_CORRIDA_MAX} personas.`;
    if (esProgramada(c) && this.condiciones().length === 0) return 'Di a quién en «A quién»: por ejemplo, la etapa en la que está.';
    for (const x of this.condiciones()) {
      const bloque = esProgramada(c) ? '«A quién»' : '«Y además»';
      if (x.tipo === 'etapa' && !x.etapaId) return `Elige la etapa en ${bloque}.`;
      if ((x.tipo === 'tiene_etiqueta' || x.tipo === 'no_tiene_etiqueta') && !x.etiqueta.trim()) return `Escribe la etiqueta en ${bloque}.`;
    }
    if (this.acciones().length === 0) return 'Agrega al menos una acción en «Entonces».';
    for (const a of [...this.acciones(), ...this.accionesSiNo()]) {
      if (a.tipo === 'mover_etapa' && !a.etapaId) return 'Elige a qué etapa pasa.';
      if (a.tipo === 'etiqueta' && !a.etiqueta.trim()) return 'Escribe la etiqueta.';
      if (a.tipo === 'nota' && !a.nota.trim()) return 'Escribe la nota para el equipo.';
      if (a.tipo === 'equipo' && !a.equipoId) return 'Elige el equipo.';
      if (a.tipo === 'webhook' && !a.url.trim()) return 'Escribe la dirección del otro sistema.';
      if (a.tipo === 'asignar' && a.modoAsignar === 'persona' && !a.usuarioId) return 'Elige a quién se le asigna.';
      if (a.tipo === 'asignar' && a.modoAsignar === 'equipo' && !a.equipoCrmId) return 'Elige el equipo del que se reparte.';
      if (a.tipo === 'tarea' && !a.titulo.trim()) return 'Escribe qué dice la tarea.';
      if (a.tipo === 'tarea' && (!Number.isInteger(a.dias) || a.dias < 0 || a.dias > DIAS_TAREA_REGLA_MAX)) return `La tarea va de 0 (el mismo día) a ${DIAS_TAREA_REGLA_MAX} días.`;
      if (a.tipo === 'tarea' && a.responsable === 'persona' && !a.usuarioId) return 'Elige de quién es la tarea.';
      if (a.tipo === 'cambiar_dato' && !a.valor.trim()) return a.campo === 'quitar_etiqueta' ? 'Escribe la etiqueta que se quita.' : 'Elige el valor nuevo.';
      if (a.tipo === 'plantilla' && this.motivoSinWhatsapp()) return this.motivoSinWhatsapp();
      if (a.tipo === 'plantilla' && !a.campanaId) {
        return this.mensajesListos().length === 0
          ? 'Todavía no hay un mensaje automático listo: guarda la regla sin el WhatsApp y agrégalo cuando Meta y otra persona lo aprueben.'
          : 'Elige el mensaje automático que le llega.';
      }
    }
    return null;
  });

  //****  Probar con una persona  ****//

  elegirEtapaPrueba(id: string): void {
    this.etapaPrueba.set(id);
    this.personaPrueba.set('');
    this.simulacion.set(null);
    this.cargarPersonas();
  }

  private cargarPersonas(): void {
    const etapa = this.etapas().find(e => e.id === this.etapaPrueba());
    if (!etapa) return this.personas.set(null);
    this.personas.set(null);
    this.pipelinesServicio.columna(etapa.pipelineId, etapa.id, 0, 20).subscribe({
      next: pagina => {
        this.personas.set(pagina.personas);
        if (pagina.personas[0] && !this.personaPrueba()) this.personaPrueba.set(pagina.personas[0].id);
      },
      error: () => this.personas.set([]),
    });
  }

  probar(): void {
    const persona = this.personas()?.find(p => p.id === this.personaPrueba());
    if (!persona) return this.notificador.aviso('Elige a una persona para probar.');
    const falta = this.falta();
    if (falta) return this.notificador.aviso(falta);
    this.probando.set(true);
    const regla = this.entrada();
    this.automatizaciones.simular({ ...regla, nombre: regla.nombre || 'Prueba' }, { tipo: persona.tipo, id: persona.id }).subscribe({
      next: r => {
        this.probando.set(false);
        this.simulacion.set(r);
      },
      error: (error: unknown) => {
        this.probando.set(false);
        this.notificador.error(error, 'No pudimos probar la regla.');
      },
    });
  }

  //****  Guardar  ****//

  guardar(): void {
    if (this.guardando()) return;
    const regla = this.entrada();
    if (!regla.nombre) return this.error.set('Ponle un nombre a la regla (solo lo ve el equipo).');
    const falta = this.falta();
    if (falta) return this.error.set(falta);
    if (this.pideClave() && [...(regla.acciones ?? []), ...(regla.accionesSiNo ?? [])].some(a => a.tipo === 'webhook' && !a.secreto)) {
      return this.error.set('Por seguridad, la clave del aviso no se muestra: escríbela de nuevo para guardar.');
    }
    this.error.set(null);
    // Lo que no se deshace solo (un WhatsApp enviado, una asesora o un dato cambiados) o actúa sobre muchas personas a la
    // vez (una regla de fecha u hora) se confirma en un overlay que dice qué va a pasar.
    if (!reglaPideConfirmar(regla)) return this.enviar(regla);
    if (!this.programada()) return this.confirmarYEnviar(regla, null);
    this.pedirAlcance(regla, a => this.confirmarYEnviar(regla, a));
  }

  private confirmarYEnviar(regla: EntradaDisparador, alcance: AlcanceReglaVista | null): void {
    const pausada = this.datos.regla?.activo === false;
    const p = this.programacion();
    const alcanceTexto = p
      ? `${fraseProgramacion(p)}${alcance?.proximaTexto ? ` (la próxima: ${alcance.proximaTexto})` : ''}: ${
          alcance ? `hoy tocaría a ${alcance.tocaria === 1 ? '1 persona' : `${alcance.tocaria} personas`}${alcance.cumplen > alcance.tocaria ? ` de ${alcance.cumplen} que cumplen (tope de ${alcance.tope})` : ''}` : 'no pudimos contar a cuántas personas tocaría'
        }.`
      : null;
    const conWhatsapp = this.conWhatsapp();
    const datos: DatosConfirmar = {
      titulo: pausada ? 'Guardar la regla' : conWhatsapp ? 'Encender el WhatsApp automático' : 'Encender la regla',
      mensaje: pausada
        ? 'La regla está pausada: no hace nada hasta que la actives. Al activarla pasa esto:'
        : 'Desde que guardes, pasa esto. Se conserva: puedes pausar o borrar la regla cuando quieras, y lo pendiente deja de hacerse.',
      avisos: avisosAlEncender(regla, alcanceTexto),
      detalle: regla.nombre,
      textoConfirmar: pausada ? 'Guardar' : conWhatsapp ? 'Sí, encender el WhatsApp' : 'Sí, guardar y encender',
      destructivo: conWhatsapp || [...(regla.acciones ?? []), ...(regla.accionesSiNo ?? [])].some(a => a.tipo === 'cambiar_dato' || a.tipo === 'asignar'),
    };
    this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '32rem', maxWidth: 'calc(100vw - 2rem)' })
      .afterClosed()
      .subscribe(si => {
        if (si) this.enviar(regla);
      });
  }

  private enviar(regla: EntradaDisparador): void {
    this.guardando.set(true);
    const pedido = this.datos.regla ? this.disparadores.reemplazar(this.datos.regla.id, regla) : this.disparadores.crear(regla);
    pedido.subscribe({
      next: guardada => {
        this.guardando.set(false);
        this.notificador.exito(this.esEdicion ? `Regla «${guardada.nombre}» guardada. Cuenta desde ahora.` : `Regla «${guardada.nombre}» creada${guardada.activo ? ' y activa' : ''}.`);
        this.referencia.close(guardada);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.error.set(esErrorApi(error) ? error.mensaje : 'No pudimos guardar la regla.');
      },
    });
  }

  cerrar(): void {
    this.referencia.close();
  }
}

/** Abre el editor de reglas con su tamaño de siempre (a 375 ocupa el ancho con margen). Emite la regla guardada. */
export function abrirEditorRegla(dialogo: MatDialog, datos: DatosEditorRegla) {
  return dialogo
    .open<EditorReglaComponent, DatosEditorRegla, DisparadorVista>(EditorReglaComponent, {
      data: datos,
      width: '48rem',
      maxWidth: 'calc(100vw - 2rem)',
      maxHeight: 'calc(100dvh - 2rem)',
      autoFocus: '#er-nombre',
    })
    .afterClosed();
}
