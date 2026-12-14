import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { forkJoin } from 'rxjs';
import {
  ESTADOS_ACCION_PENDIENTE,
  fraseProgramacion,
  instanteEnPalabras,
  type AlcanceReglaVista,
  NOMBRE_ACCION_DISPARADOR,
  PERMISO_PIPELINE,
  TEXTO_PRUEBA_MAX,
  type DisparadorVista,
  type EjecucionDisparadorVista,
  type EntradaDisparador,
  type EstadoAccionPendiente,
  type EstadoDisparadoresVista,
  type OpcionesDisparadoresVista,
  type PipelineVista,
  type ProbarDisparadorResultado,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { BadgeEstadoComponent, type TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { abrirEditorRegla } from '../editor-regla/editor-regla.component';
import { AutomatizacionesService } from '../automatizaciones.service';
import { avisosAlEncender, entradaDeRegla, fraseDeRegla, reglaPideConfirmar } from '../frase-regla';
import { DisparadoresService } from './disparadores.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

const ETIQUETA_ESTADO: Record<EstadoAccionPendiente, string> = { pendiente: 'Pendiente', hecha: 'Hecha', fallida: 'Fallida', omitida: 'Omitida' };

const TONO_ESTADO: Record<EstadoAccionPendiente, TonoBadge> = { pendiente: 'aviso', hecha: 'exito', fallida: 'error', omitida: 'info' };

/** Texto de un campo de un formulario enviado; vacío si no está. */
function campo(datos: FormData, nombre: string): string {
  const valor = datos.get(nombre);
  return typeof valor === 'string' ? valor.trim() : '';
}

/** Ayudas (?) de la sección, en lenguaje simple. */
export const AYUDA_DISPARADORES = {
  probar: 'Escribe un mensaje de ejemplo y mira qué reglas de palabras se cumplirían. No se guarda ni se ejecuta nada.',
} as const;

/**
 * Las reglas «Cuando… entonces…» (los disparadores), en Pipeline › Automatizaciones. Solo para quien tiene
 * `pipeline:administrar` y puede escribir (`puedeConfigurar`, la misma regla que la vista y que la API).
 *
 * - **Lista**: cada regla en una frase, con «Cambiar o probar» (el editor de reglas, con «Probar con una persona»),
 *   pausar o activar y borrar. «Nueva regla» abre el editor vacío; `nueva(borrador)` lo abre ya lleno (las recetas).
 * - **Probar con un texto**: qué reglas de palabras se cumplirían, sin guardar nada.
 * - **Registro**: lo que hicieron, con su estado y su motivo; se refresca cada 60 s (`recurso`).
 *
 * Encender o apagar todas las reglas está arriba, en los interruptores de Automatizaciones.
 */
@Component({
  selector: 'app-disparadores-pipeline',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatTooltipModule, AyudaComponent, BadgeEstadoComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent],
  templateUrl: './disparadores.component.html',
  styleUrl: './configuracion.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DisparadoresComponent implements OnInit {
  private servicio = inject(DisparadoresService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);
  private automatizaciones = inject(AutomatizacionesService);

  /** La misma regla que la vista Automatizaciones y que la API (`pipeline:administrar`, sin solo lectura). */
  readonly puedeConfigurar = puedeEscribir(this.sesion, PERMISO_PIPELINE.administrar);

  readonly pipelines = input<PipelineVista[]>([]);
  /**
   * Qué parte se enseña: las reglas (con su prueba) o lo que hicieron. La vista Automatizaciones los separa en dos
   * pestañas («Reglas» y «Lo que pasó»); `todo`, las dos juntas.
   */
  readonly parte = input<'todo' | 'reglas' | 'registro'>('todo');
  /** Se guardó una regla (para quien la contiene). */
  readonly guardada = output<DisparadorVista>();

  readonly ayuda = AYUDA_DISPARADORES;
  readonly nombreAccion = NOMBRE_ACCION_DISPARADOR;
  readonly textoPruebaMax = TEXTO_PRUEBA_MAX;
  readonly estadosRegistro = ESTADOS_ACCION_PENDIENTE;

  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly estado = signal<EstadoDisparadoresVista | null>(null);
  readonly opciones = signal<OpcionesDisparadoresVista>({ lineas: [], equipos: [], aviso: null });
  readonly disparadores = signal<DisparadorVista[]>([]);
  readonly prueba = signal<ProbarDisparadorResultado | null>(null);
  readonly probando = signal(false);

  readonly filtroRegistro = signal<EstadoAccionPendiente | null>(null);
  private readonly recursoRegistro = recurso(
    () => `disparadores:registro:${this.filtroRegistro() ?? 'todos'}`,
    () => this.servicio.registro(this.filtroRegistro()),
  );
  readonly registro = computed<EjecucionDisparadorVista[]>(() => this.recursoRegistro.datos() ?? []);
  readonly falloRegistro = computed(() => this.recursoRegistro.error());

  ngOnInit(): void {
    if (this.puedeConfigurar) this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    forkJoin({ estado: this.servicio.estado(), lista: this.servicio.listar(), opciones: this.servicio.opciones() }).subscribe({
      next: datos => {
        this.estado.set(datos.estado);
        this.disparadores.set(datos.lista);
        this.opciones.set(datos.opciones);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las reglas.');
        this.cargando.set(false);
      },
    });
  }

  /** El editor de reglas: vacío, o ya lleno con `borrador` (una receta). */
  nueva(borrador: EntradaDisparador | null = null): void {
    this.abrirEditor(null, borrador);
  }

  /** Cambiar una regla (y probarla con una persona) en el editor. */
  editar(d: DisparadorVista): void {
    this.abrirEditor(d, null);
  }

  private abrirEditor(regla: DisparadorVista | null, borrador: EntradaDisparador | null): void {
    const o = this.opciones();
    abrirEditorRegla(this.dialogo, { pipelines: this.pipelines(), lineas: o.lineas, equipos: o.equipos, personas: o.personas, equiposCrm: o.equiposCrm, regla, borrador }).subscribe(guardada => {
      if (!guardada) return;
      this.disparadores.update(lista => (lista.some(x => x.id === guardada.id) ? lista.map(x => (x.id === guardada.id ? guardada : x)) : [...lista, guardada]));
      this.guardada.emit(guardada);
    });
  }

  /** La regla en una frase. */
  frase(d: DisparadorVista): string {
    return fraseDeRegla(d);
  }

  /** Por qué el WhatsApp de esta regla hoy no saldría (uno por mensaje automático), o nada. */
  avisosWhatsapp(d: DisparadorVista): string[] {
    return [...new Set([...d.acciones, ...d.accionesSiNo].map(a => (a.tipo === 'plantilla' ? a.campanaAviso : null)).filter((x): x is string => Boolean(x)))];
  }

  /**
   * Pausar se confirma (suave: se reactiva con un clic). Activar va directo, salvo que la regla cambie algo de las personas,
   * les escriba o sea de fecha u hora: entonces se confirma diciendo qué va a pasar (y a cuántas personas tocaría hoy).
   */
  alternar(d: DisparadorVista): void {
    if (!d.activo) {
      const entrada = entradaDeRegla(d);
      if (!reglaPideConfirmar(entrada)) return this.cambiarActivo(d);
      if (!d.programada) return this.confirmarActivar(d, entrada, null);
      this.automatizaciones.alcance(entrada).subscribe({
        next: a => this.confirmarActivar(d, entrada, a),
        error: () => this.confirmarActivar(d, entrada, null),
      });
      return;
    }
    const datos: DatosConfirmar = {
      titulo: 'Pausar la regla',
      mensaje: 'Mientras esté pausada no actúa y lo que tenía pendiente no se hace. La regla, su registro y la etapa de cada persona se conservan; la reactivas cuando quieras.',
      detalle: d.nombre,
      textoConfirmar: 'Pausar',
    };
    this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: 'calc(100vw - 2rem)' })
      .afterClosed()
      .subscribe(si => {
        if (si) this.cambiarActivo(d);
      });
  }

  private confirmarActivar(d: DisparadorVista, entrada: EntradaDisparador, alcance: AlcanceReglaVista | null): void {
    const alcanceTexto = d.programada
      ? `${fraseProgramacion(d.programada)}${alcance?.proximaTexto ? ` (la próxima: ${alcance.proximaTexto})` : ''}: ${
          alcance ? `hoy tocaría a ${alcance.tocaria === 1 ? '1 persona' : `${alcance.tocaria} personas`}${alcance.cumplen > alcance.tocaria ? ` de ${alcance.cumplen} que cumplen` : ''}` : 'no pudimos contar a cuántas personas tocaría'
        }.`
      : null;
    const datos: DatosConfirmar = {
      titulo: 'Activar la regla',
      mensaje: 'Desde que la actives, pasa esto. Se conserva: la pausas cuando quieras y lo pendiente deja de hacerse.',
      avisos: avisosAlEncender(entrada, alcanceTexto),
      detalle: d.nombre,
      textoConfirmar: 'Sí, activar',
      destructivo: [...d.acciones, ...d.accionesSiNo].some(a => a.tipo === 'plantilla' || a.tipo === 'cambiar_dato' || a.tipo === 'asignar'),
    };
    this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '32rem', maxWidth: 'calc(100vw - 2rem)' })
      .afterClosed()
      .subscribe(si => {
        if (si) this.cambiarActivo(d);
      });
  }

  private cambiarActivo(d: DisparadorVista): void {
    this.servicio.editar(d.id, { activo: !d.activo }).subscribe({
      next: vista => {
        this.disparadores.update(lista => lista.map(x => (x.id === vista.id ? vista : x)));
        this.notificador.exito(vista.activo ? 'Regla activada: cuenta desde ahora.' : 'Regla pausada.');
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** Borrar se confirma: lo que estaba pendiente de esa regla ya no se hace. Pausarla es la alternativa. */
  borrar(d: DisparadorVista): void {
    const datos: DatosConfirmar = {
      titulo: 'Borrar la regla',
      mensaje:
        'Se pierde: la regla y lo que tenía pendiente (ya no se hace). Se conserva: lo que ya hizo, en el registro y en la ficha de cada persona; nadie cambia de etapa por borrarla. Si solo quieres detenerla un tiempo, páusala.',
      detalle: d.nombre,
      textoConfirmar: 'Borrar la regla',
      destructivo: true,
    };
    this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: 'calc(100vw - 2rem)' })
      .afterClosed()
      .subscribe(si => {
        if (si) this.borrarYa(d);
      });
  }

  private borrarYa(d: DisparadorVista): void {
    this.servicio.borrar(d.id).subscribe({
      next: () => {
        this.disparadores.update(lista => lista.filter(x => x.id !== d.id));
        this.notificador.exito(`Regla «${d.nombre}» borrada.`);
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  probar(evento: SubmitEvent): void {
    evento.preventDefault();
    const datos = new FormData(evento.target as HTMLFormElement);
    const texto = campo(datos, 'texto');
    if (!texto) return this.notificador.aviso('Escribe un mensaje de ejemplo.');
    const linea = Number(campo(datos, 'lineaId'));
    this.probando.set(true);
    this.servicio.probar({ texto, lineaId: Number.isInteger(linea) && linea > 0 ? linea : null }).subscribe({
      next: r => {
        this.probando.set(false);
        this.prueba.set(r);
      },
      error: (error: unknown) => {
        this.probando.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** Cuántas veces actúa, al final de «Entonces». */
  veces(d: DisparadorVista): string {
    if (d.condicion === 'en_etapa') return ' Una vez cada vez que entra a la etapa.';
    if (d.programada) return ' Una vez por persona cada vez que llega la hora.';
    return d.unaVez ? ' Una vez por conversación.' : '';
  }

  /** Reglas de fecha u hora: la próxima vez y lo que pasó la última («50 de 62 personas: el tope dejó 12 para la siguiente»). */
  corridas(d: DisparadorVista): string | null {
    if (!d.programada) return null;
    const partes: string[] = [];
    if (d.activo && d.proximaCorrida) partes.push(`Próxima vez: ${instanteEnPalabras(new Date(d.proximaCorrida).getTime())}.`);
    else if (!d.proximaCorrida) partes.push('Ya no vuelve a actuar: su día y su hora pasaron.');
    const u = d.ultimaCorrida;
    if (u) {
      const quien = u.tocadas === 1 ? '1 persona' : `${u.tocadas} personas`;
      const fuera = u.cumplian > u.tocadas ? `; el tope dejó ${u.cumplian - u.tocadas} para la siguiente` : '';
      partes.push(`La última (${this.fecha(u.en)}): ${quien}${fuera}.`);
    }
    return partes.join(' ');
  }

  /**
   * Lo que dice la columna «Detalle»: con varias acciones, qué pasó con cada una («1. Poner una etiqueta…: Se puso…»);
   * con una, el motivo; si espera un plazo, cuándo se hará.
   */
  detalleFila(fila: EjecucionDisparadorVista): string {
    const siNo = fila.rama === 'si_no' ? 'No se cumplieron las condiciones: se hizo lo de «si no». ' : '';
    if (fila.pasos.length > 1) {
      const pasos = fila.pasos.map(p => `${p.orden}. ${NOMBRE_ACCION_DISPARADOR[p.tipo]}: ${p.detalle}`).join(' · ');
      return `${siNo}${pasos}${fila.estado === 'fallida' && fila.ultimoError ? ` · ${fila.ultimoError}` : ''}`;
    }
    if (fila.ultimoError) return `${siNo}${fila.ultimoError}`;
    if (fila.estado === 'pendiente' && fila.condicion === 'en_etapa' && fila.programadaPara) return `Se hará el ${this.fecha(fila.programadaPara)} si sigue en la etapa.`;
    if (fila.estado === 'pendiente' && (fila.condicion === 'fecha_hora' || fila.condicion === 'recurrente')) return 'Se hace en el próximo minuto, si sigue cumpliendo las condiciones.';
    if (fila.pasos.length === 1) return `${siNo}${fila.pasos[0]!.detalle}`;
    return siNo.trim() || '—';
  }

  filtrarRegistro(valor: string): void {
    this.filtroRegistro.set(valor ? (valor as EstadoAccionPendiente) : null);
  }

  reintentarRegistro(): void {
    this.recursoRegistro.recargar();
  }

  etiquetaEstado(estado: EstadoAccionPendiente): string {
    return ETIQUETA_ESTADO[estado];
  }

  tonoEstado(estado: EstadoAccionPendiente): TonoBadge {
    return TONO_ESTADO[estado];
  }

  fecha(iso: string | null): string {
    return iso ? fechaHoraNegocio(iso) : '—';
  }
}
