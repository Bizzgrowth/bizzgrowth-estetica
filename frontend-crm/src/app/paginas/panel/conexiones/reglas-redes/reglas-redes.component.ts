import { ChangeDetectionStrategy, Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule, type MatDialogRef } from '@angular/material/dialog';
import { filter } from 'rxjs';
import {
  AYUDAS_REDES,
  ESPERA_MAX_SEGUNDOS,
  MENSAJE_PRIVADO_MAX,
  NOMBRE_RED,
  NOMBRE_REGLA_MAX,
  PERMISO_CONEXIONES,
  REDES_SOCIALES,
  REGLAS_MAX,
  RESPUESTA_PUBLICA_MAX,
  TEXTO_MOTIVO_OMITIDO,
  TEXTO_RESULTADO_REGLA,
  TOPE_DIARIO_MAX,
  VARIANTES_MAX,
  validarEntradaRegla,
  type AccionComentario,
  type CuentaParaReglas,
  type DetalleCampo,
  type EntradaInterruptorRed,
  type EstadoRedSocial,
  type EstadoRedesSociales,
  type PublicacionRed,
  type RedSocial,
  type RegistroComentario,
  type ReglaPalabraClave,
  type ResultadoSimulador,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { type DatosConfirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { LogoCanalComponent } from '../../../../core/shared/components/logo-canal/logo-canal.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { RedesSocialesService } from '../redes-sociales/redes-sociales.service';
import { confirmar } from '../utilidades';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

/** Lo que pasó con un comentario, dicho para el negocio. */
export const TEXTO_ACCION: Readonly<Record<AccionComentario, string>> = {
  respondido: 'Se respondió',
  sombra: 'En prueba: se habría respondido, sin publicar nada',
  sin_regla: 'Ninguna regla aplicaba',
  propio: 'Lo escribió la propia negocio: no se responde',
  apagado: 'Las respuestas estaban apagadas',
  fallo: 'Meta no aceptó la respuesta',
  omitido: 'No se respondió',
  programado: 'Se responde en unos minutos',
};

/** El formulario de una regla tal como se escribe (palabras una por línea; esperas en minutos). */
export interface FormularioRegla {
  id: string | null;
  nombre: string;
  redes: RedSocial[];
  cuentas: string[];
  palabras: string;
  publicaciones: string[];
  exclusiones: string;
  respuestasPublicas: string[];
  conPrivado: boolean;
  mensajesPrivados: string[];
  porcentaje: string;
  topeDiario: string;
  esperaMinima: string;
  esperaMaxima: string;
  unaPorPersona: boolean;
  activa: boolean;
  orden: string;
}

const CAMPOS_FORMULARIO = new Set([
  'nombre',
  'redes',
  'cuentas',
  'palabras',
  'publicaciones',
  'exclusiones',
  'respuestasPublicas',
  'mensajesPrivados',
  'porcentaje',
  'topeDiario',
  'esperaMinima',
  'esperaMaxima',
]);

/** Las líneas de un texto, sin vacías. Pura. */
function lineas(texto: string): string[] {
  return texto
    .split(/\r?\n/)
    .map(p => p.trim())
    .filter(Boolean);
}

/** Minutos escritos («1,5») → segundos enteros, o el texto tal cual si no es un número (lo rechaza la validación). Pura. */
function segundos(minutos: string): number | string {
  const n = Number(minutos.replace(',', '.').trim());
  return minutos.trim() !== '' && Number.isFinite(n) ? Math.round(n * 60) : minutos;
}

/** Segundos → minutos para el formulario («1,5»). Pura. */
function minutos(s: number): string {
  const m = s / 60;
  return Number.isInteger(m) ? String(m) : m.toFixed(1).replace('.', ',');
}

/** Lo que se manda al servidor. Pura. */
export function entradaDeFormulario(f: FormularioRegla): Record<string, unknown> {
  return {
    nombre: f.nombre,
    redes: [...f.redes],
    cuentas: [...f.cuentas],
    palabras: lineas(f.palabras),
    publicaciones: [...f.publicaciones],
    exclusiones: lineas(f.exclusiones),
    respuestasPublicas: f.respuestasPublicas.map(t => t.trim()).filter(Boolean),
    mensajesPrivados: f.conPrivado ? f.mensajesPrivados.map(t => t.trim()).filter(Boolean) : [],
    porcentaje: f.porcentaje.trim() === '' ? undefined : Number(f.porcentaje),
    topeDiario: f.topeDiario.trim() === '' ? undefined : Number(f.topeDiario),
    esperaMinima: segundos(f.esperaMinima),
    esperaMaxima: segundos(f.esperaMaxima),
    unaPorPersona: f.unaPorPersona,
    activa: f.activa,
    orden: f.orden.trim() === '' ? 0 : Number(f.orden),
  };
}

function formularioDe(r: ReglaPalabraClave): FormularioRegla {
  return {
    id: r.id,
    nombre: r.nombre,
    redes: [...r.redes],
    cuentas: [...r.cuentas],
    palabras: r.palabras.join('\n'),
    publicaciones: [...r.publicaciones],
    exclusiones: r.exclusiones.join('\n'),
    respuestasPublicas: r.respuestasPublicas.length ? [...r.respuestasPublicas] : [''],
    conPrivado: r.mensajesPrivados.length > 0,
    mensajesPrivados: r.mensajesPrivados.length ? [...r.mensajesPrivados] : [''],
    porcentaje: String(r.porcentaje),
    topeDiario: String(r.topeDiario),
    esperaMinima: minutos(r.esperaMinima),
    esperaMaxima: minutos(r.esperaMaxima),
    unaPorPersona: r.unaPorPersona,
    activa: r.activa,
    orden: String(r.orden),
  };
}

function porCampo(detalles: readonly DetalleCampo[]): Record<string, string> {
  const salida: Record<string, string> = {};
  for (const d of detalles) if (!salida[d.campo]) salida[d.campo] = d.mensaje;
  return salida;
}

/**
 * `/panel/conexiones/reglas-redes`: «Respuestas y reglas» de Instagram y Facebook. Antes
 * `/panel/conexiones/instagram-facebook`, que abre esta misma pantalla.
 *
 *  · Arriba, una fila por red: si se responden sus comentarios (interruptor en la fila) y si la IA atiende sus mensajes.
 *  · Las reglas: filas con su interruptor, «Editar», «Duplicar» y «Borrar». Editar y crear abren un panel lateral (MatDialog). Cada
 *    regla responde solo una parte de los comentarios (porcentaje), turna sus versiones, tiene tope por día, espera al azar
 *    y puede limitarse a cuentas y publicaciones. Nacen apagadas.
 *  · El simulador: se pega un comentario y el servidor dice qué pasaría, sin enviar nada.
 *  · El registro de los últimos comentarios.
 *
 * Solo con `conexiones:administrar` (la guarda de la ruta y la API). Un rol de solo lectura ve, pero no cambia nada. La
 * validación de la regla es la misma del servidor (`validarEntradaRegla`).
 */
@Component({
  selector: 'app-reglas-redes',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, LogoCanalComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reglas-redes.component.html',
  styleUrl: './reglas-redes.component.scss',
})
export class ReglasRedesComponent {
  private servicio = inject(RedesSocialesService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private sesion = inject(SesionService);

  readonly AYUDAS = AYUDAS_REDES;
  readonly NOMBRE_RED = NOMBRE_RED;
  readonly REDES = REDES_SOCIALES;
  readonly ACCION = TEXTO_ACCION;
  readonly MOTIVO = TEXTO_MOTIVO_OMITIDO;
  readonly RESULTADO = TEXTO_RESULTADO_REGLA;
  readonly NOMBRE_MAX = NOMBRE_REGLA_MAX;
  readonly PUBLICA_MAX = RESPUESTA_PUBLICA_MAX;
  readonly PRIVADO_MAX = MENSAJE_PRIVADO_MAX;
  readonly VARIANTES_MAX = VARIANTES_MAX;
  readonly REGLAS_MAX = REGLAS_MAX;
  readonly TOPE_MAX = TOPE_DIARIO_MAX;
  readonly ESPERA_MAX_MIN = ESPERA_MAX_SEGUNDOS / 60;

  readonly puedeEditar = puedeEscribir(this.sesion, PERMISO_CONEXIONES);

  readonly estado = signal<EstadoRedesSociales | null>(null);
  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly cambiando = signal<string | null>(null);

  readonly formulario = signal<FormularioRegla | null>(null);
  /** La plantilla del panel lateral de la regla y su diálogo abierto. */
  private readonly plantillaRegla = viewChild.required<TemplateRef<unknown>>('plantillaRegla');
  private panel: MatDialogRef<unknown> | null = null;
  readonly guardando = signal(false);
  readonly errores = signal<Record<string, string>>({});
  /** Las publicaciones cargadas por cuenta (para elegir en la regla y en el simulador). */
  readonly publicacionesPorCuenta = signal<Record<string, PublicacionRed[]>>({});
  readonly cargandoPublicaciones = signal<string | null>(null);

  readonly simRed = signal<RedSocial>('instagram');
  readonly simCuenta = signal<string>('');
  readonly simPublicacion = signal<string>('');
  readonly simTexto = signal('');
  readonly simulando = signal(false);
  readonly simResultado = signal<ResultadoSimulador | null>(null);

  readonly reglas = computed(() =>
    (this.estado()?.reglas ?? [])
      .map((r, i) => ({ r, i }))
      .sort((a, b) => a.r.orden - b.r.orden || a.i - b.i)
      .map(({ r }) => r),
  );

  readonly cuentasSimulador = computed(() => (this.estado()?.cuentas ?? []).filter(c => c.red === this.simRed()));

  /** Las cuentas que se pueden elegir en la regla: las de sus redes marcadas. */
  readonly cuentasFormulario = computed(() => {
    const f = this.formulario();
    return (this.estado()?.cuentas ?? []).filter(c => !f || f.redes.includes(c.red));
  });

  readonly modo = computed(() => this.estado()?.tope.comentarios ?? 'apagado');

  readonly otrosErrores = computed(() =>
    Object.entries(this.errores())
      .filter(([campo]) => !CAMPOS_FORMULARIO.has(campo))
      .map(([, mensaje]) => mensaje),
  );

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    this.servicio.leer().subscribe({
      next: e => {
        this.estado.set(e);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.cargando.set(false);
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las respuestas y reglas.');
      },
    });
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  nombresRedes(redes: readonly RedSocial[]): string {
    return redes.map(r => NOMBRE_RED[r]).join(' y ');
  }

  nombreCuenta(id: string | null): string | null {
    if (!id) return null;
    return this.estado()?.cuentas.find(c => c.id === id)?.nombre ?? null;
  }

  textoRegistro(f: RegistroComentario): string {
    if (f.accion === 'omitido' && f.motivo) return this.MOTIVO[f.motivo];
    if (f.accion === 'programado' && f.programadoPara) return `Se responde a las ${fechaHoraNegocio(f.programadoPara)}`;
    return this.ACCION[f.accion];
  }

  // ───────────── Las redes ─────────────

  iaEncendida(r: EstadoRedSocial): boolean {
    return r.mensajes.bandejas.some(b => b.iaEncendida === true);
  }

  motivoIaBloqueada(r: EstadoRedSocial): string | null {
    const e = this.estado();
    if (!e) return null;
    if (r.mensajes.bandejas.length === 0) return `Primero conecta ${r.red === 'facebook' ? 'la página' : 'la cuenta'} en «Conexiones».`;
    if (!e.puedeCambiarIa || !r.mensajes.bandejas.some(b => b.iaPermitida)) return 'La IA no está habilitada en esta red; la habilitamos nosotros. Mientras tanto responden las asesoras.';
    return null;
  }

  iaBloqueada(r: EstadoRedSocial): boolean {
    return !this.puedeEditar || this.cambiando() !== null || (this.motivoIaBloqueada(r) !== null && !this.iaEncendida(r));
  }

  comentariosBloqueados(r: EstadoRedSocial): boolean {
    if (!this.puedeEditar || this.cambiando() !== null) return true;
    return r.comentarios.estado === 'sin_conectar' && !r.comentarios.activos;
  }

  alternarIa(r: EstadoRedSocial): void {
    if (this.iaBloqueada(r)) return;
    const encender = !this.iaEncendida(r);
    const red = NOMBRE_RED[r.red];
    const datos: DatosConfirmar = encender
      ? { titulo: `Encender la IA en ${red}`, mensaje: `La IA responderá los mensajes privados de ${red}, igual que en WhatsApp.`, detalle: AYUDAS_REDES.ventana, textoConfirmar: 'Encender' }
      : { titulo: `Apagar la IA en ${red}`, mensaje: `Los mensajes privados de ${red} los atenderán las asesoras en Chatwoot hasta que la vuelvas a encender.`, textoConfirmar: 'Apagar', destructivo: true };
    confirmar(this.dialogo, datos).subscribe(si => {
      if (si) this.enviarInterruptor({ red: r.red, que: 'ia', encendido: encender });
    });
  }

  alternarComentarios(r: EstadoRedSocial): void {
    if (this.comentariosBloqueados(r)) return;
    const encender = !r.comentarios.activos;
    if (encender) return this.enviarInterruptor({ red: r.red, que: 'comentarios', encendido: true });
    const red = NOMBRE_RED[r.red];
    const datos: DatosConfirmar = {
      titulo: `Apagar las respuestas a comentarios en ${red}`,
      mensaje: `Los comentarios nuevos de ${red} dejan de recibir respuesta automática hasta que las vuelvas a encender. Las reglas y las respuestas ya publicadas se quedan.`,
      textoConfirmar: 'Apagar',
      destructivo: true,
    };
    confirmar(this.dialogo, datos).subscribe(si => {
      if (si) this.enviarInterruptor({ red: r.red, que: 'comentarios', encendido: false });
    });
  }

  private enviarInterruptor(entrada: EntradaInterruptorRed): void {
    this.cambiando.set(`${entrada.red}:${entrada.que}`);
    this.servicio.cambiarInterruptor(entrada).subscribe({
      next: e => {
        this.cambiando.set(null);
        this.estado.set(e);
        const que = entrada.que === 'ia' ? 'La IA' : 'Las respuestas a comentarios';
        const como = entrada.que === 'ia' ? (entrada.encendido ? 'encendida' : 'apagada') : entrada.encendido ? 'encendidas' : 'apagadas';
        this.notificador.exito(`${que} de ${NOMBRE_RED[entrada.red]}: ${como}.`);
      },
      error: (error: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(error, 'No pudimos cambiarlo. Vuelve a intentarlo en un momento.');
      },
    });
  }

  // ───────────── Reglas ─────────────

  nuevaRegla(): void {
    if (!this.puedeEditar) return;
    const ordenes = (this.estado()?.reglas ?? []).map(r => r.orden);
    const siguiente = ordenes.length ? Math.min(999, Math.max(...ordenes) + 1) : 0;
    this.formulario.set({
      id: null,
      nombre: '',
      redes: ['instagram', 'facebook'],
      cuentas: [],
      palabras: '',
      publicaciones: [],
      exclusiones: '',
      respuestasPublicas: [''],
      conPrivado: false,
      mensajesPrivados: [''],
      porcentaje: '30',
      topeDiario: '20',
      esperaMinima: '1',
      esperaMaxima: '5',
      unaPorPersona: true,
      activa: false,
      orden: String(siguiente),
    });
    this.errores.set({});
    this.abrirPanel();
  }

  editar(regla: ReglaPalabraClave): void {
    if (!this.puedeEditar) return;
    this.formulario.set(formularioDe(regla));
    this.errores.set({});
    this.abrirPanel();
  }

  /** Abre el panel lateral de la regla en un diálogo (velo, capa y foco los pone Material). */
  private abrirPanel(): void {
    if (this.panel) return;
    const panel = this.dialogo.open(this.plantillaRegla(), {
      panelClass: 'crm-panel-lateral',
      position: { right: '0', top: '0' },
      height: '100%',
      width: '40rem',
      maxWidth: '100vw',
      ariaLabelledBy: 'rr-panel-titulo',
      autoFocus: 'first-tabbable',
      disableClose: true,
    });
    this.panel = panel;
    // Escape y el clic fuera pasan por `cerrar()`, que no cierra mientras se guarda.
    panel.backdropClick().subscribe(() => this.cerrar());
    panel
      .keydownEvents()
      .pipe(filter(evento => evento.key === 'Escape'))
      .subscribe(() => this.cerrar());
    panel.afterClosed().subscribe(() => {
      if (this.panel === panel) this.panel = null;
      this.formulario.set(null);
      this.errores.set({});
    });
  }

  private cerrarPanel(): void {
    this.formulario.set(null);
    this.errores.set({});
    this.panel?.close();
  }

  cerrar(): void {
    if (this.guardando()) return;
    this.cerrarPanel();
  }

  private cambiar<K extends keyof FormularioRegla>(campo: K, valor: FormularioRegla[K]): void {
    const f = this.formulario();
    if (!f) return;
    this.formulario.set({ ...f, [campo]: valor });
    if (this.errores()[campo]) {
      const resto = { ...this.errores() };
      delete resto[campo];
      this.errores.set(resto);
    }
  }

  escribir(campo: 'nombre' | 'palabras' | 'exclusiones' | 'porcentaje' | 'topeDiario' | 'esperaMinima' | 'esperaMaxima' | 'orden', evento: Event): void {
    this.cambiar(campo, (evento.target as HTMLInputElement | HTMLTextAreaElement).value);
  }

  marcar(campo: 'unaPorPersona' | 'conPrivado' | 'activa', evento: Event): void {
    this.cambiar(campo, (evento.target as HTMLInputElement).checked);
  }

  alternarActivaFormulario(): void {
    const f = this.formulario();
    if (f) this.cambiar('activa', !f.activa);
  }

  marcarRed(red: RedSocial, evento: Event): void {
    const f = this.formulario();
    if (!f) return;
    const marcada = (evento.target as HTMLInputElement).checked;
    const redes = REDES_SOCIALES.filter(r => (r === red ? marcada : f.redes.includes(r)));
    const cuentas = f.cuentas.filter(id => (this.estado()?.cuentas ?? []).some(c => c.id === id && redes.includes(c.red)));
    this.formulario.set({ ...f, redes, cuentas });
  }

  marcarCuenta(id: string, evento: Event): void {
    const f = this.formulario();
    if (!f) return;
    const marcada = (evento.target as HTMLInputElement).checked;
    this.cambiar('cuentas', marcada ? [...new Set([...f.cuentas, id])] : f.cuentas.filter(c => c !== id));
  }

  marcarPublicacion(id: string, evento: Event): void {
    const f = this.formulario();
    if (!f) return;
    const marcada = (evento.target as HTMLInputElement).checked;
    this.cambiar('publicaciones', marcada ? [...new Set([...f.publicaciones, id])] : f.publicaciones.filter(p => p !== id));
  }

  escribirVariante(campo: 'respuestasPublicas' | 'mensajesPrivados', i: number, evento: Event): void {
    const f = this.formulario();
    if (!f) return;
    const lista = [...f[campo]];
    lista[i] = (evento.target as HTMLTextAreaElement).value;
    this.cambiar(campo, lista);
  }

  agregarVariante(campo: 'respuestasPublicas' | 'mensajesPrivados'): void {
    const f = this.formulario();
    if (!f || f[campo].length >= VARIANTES_MAX) return;
    this.cambiar(campo, [...f[campo], '']);
  }

  quitarVariante(campo: 'respuestasPublicas' | 'mensajesPrivados', i: number): void {
    const f = this.formulario();
    if (!f) return;
    const lista = f[campo].filter((_, j) => j !== i);
    this.cambiar(campo, lista.length ? lista : ['']);
  }

  /** Las publicaciones recientes de una cuenta (se piden una vez y se guardan mientras la pantalla está abierta). */
  cargarPublicaciones(cuenta: CuentaParaReglas): void {
    if (this.cargandoPublicaciones()) return;
    this.cargandoPublicaciones.set(cuenta.id);
    this.servicio.publicaciones(cuenta.id).subscribe({
      next: lista => {
        this.cargandoPublicaciones.set(null);
        this.publicacionesPorCuenta.set({ ...this.publicacionesPorCuenta(), [cuenta.id]: lista });
        if (lista.length === 0) this.notificador.exito(`«${cuenta.nombre}» no tiene publicaciones recientes.`);
      },
      error: (error: unknown) => {
        this.cargandoPublicaciones.set(null);
        this.notificador.error(error, 'No pudimos traer las publicaciones.');
      },
    });
  }

  publicacionesDe(cuenta: string): PublicacionRed[] {
    return this.publicacionesPorCuenta()[cuenta] ?? [];
  }

  guardar(): void {
    const f = this.formulario();
    if (!f || !this.puedeEditar || this.guardando()) return;
    const { valor, detalles } = validarEntradaRegla(entradaDeFormulario(f));
    if (!valor) {
      this.errores.set(porCampo(detalles));
      this.notificador.error('Revisa los campos marcados.');
      return;
    }
    this.guardando.set(true);
    const peticion = f.id ? this.servicio.editarRegla(f.id, valor) : this.servicio.crearRegla(valor);
    peticion.subscribe({
      next: e => {
        this.guardando.set(false);
        this.estado.set(e);
        this.cerrarPanel();
        this.notificador.exito(valor.activa ? 'Regla guardada y encendida.' : 'Regla guardada. Está apagada: enciéndela cuando la hayas probado.');
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        if (esErrorApi(error) && error.detalles.length > 0) this.errores.set(porCampo(error.detalles));
        this.notificador.error(error, 'No pudimos guardar la regla.');
      },
    });
  }

  alternarActiva(regla: ReglaPalabraClave): void {
    if (!this.puedeEditar || this.cambiando()) return;
    if (!regla.activa) return this.enviarActiva(regla);
    confirmar(this.dialogo, {
      titulo: 'Apagar esta regla',
      mensaje: 'Los comentarios nuevos con sus palabras dejan de recibir esta respuesta hasta que la vuelvas a encender. La regla y sus textos se quedan guardados.',
      detalle: regla.nombre,
      textoConfirmar: 'Apagar',
    }).subscribe(si => {
      if (si) this.enviarActiva(regla);
    });
  }

  private enviarActiva(regla: ReglaPalabraClave): void {
    this.cambiando.set(`regla:${regla.id}`);
    this.servicio.activarRegla(regla.id, !regla.activa).subscribe({
      next: e => {
        this.cambiando.set(null);
        this.estado.set(e);
        this.notificador.exito(regla.activa ? 'Regla apagada.' : 'Regla encendida.');
      },
      error: (error: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(error, 'No pudimos cambiar la regla.');
      },
    });
  }

  duplicar(regla: ReglaPalabraClave): void {
    if (!this.puedeEditar || this.cambiando()) return;
    this.cambiando.set(`regla:${regla.id}`);
    this.servicio.duplicarRegla(regla.id).subscribe({
      next: e => {
        this.cambiando.set(null);
        this.estado.set(e);
        this.notificador.exito('Copia creada (apagada).');
      },
      error: (error: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(error, 'No pudimos duplicar la regla.');
      },
    });
  }

  borrar(regla: ReglaPalabraClave): void {
    if (!this.puedeEditar) return;
    confirmar(this.dialogo, {
      titulo: 'Borrar esta regla',
      mensaje:
        'Se borran la regla, sus palabras y sus textos, y los comentarios nuevos dejan de recibir esta respuesta. Las respuestas ya publicadas se quedan. No se puede deshacer: si solo quieres pausarla, apágala.',
      detalle: regla.nombre,
      textoConfirmar: 'Borrar',
      destructivo: true,
    }).subscribe(si => {
      if (!si) return;
      this.servicio.borrarRegla(regla.id).subscribe({
        next: e => {
          this.estado.set(e);
          if (this.formulario()?.id === regla.id) this.cerrarPanel();
          this.notificador.exito('Regla borrada.');
        },
        error: (error: unknown) => this.notificador.error(error, 'No pudimos borrar la regla.'),
      });
    });
  }

  // ───────────── Simulador ─────────────

  elegirSimRed(elegido: string): void {
    this.simRed.set(elegido as RedSocial);
    this.simCuenta.set('');
    this.simPublicacion.set('');
    this.simResultado.set(null);
  }

  elegirSimCuenta(elegido: string): void {
    this.simCuenta.set(elegido);
    this.simPublicacion.set('');
    this.simResultado.set(null);
  }

  elegirSimPublicacion(elegido: string): void {
    this.simPublicacion.set(elegido);
    this.simResultado.set(null);
  }

  escribirSim(evento: Event): void {
    this.simTexto.set((evento.target as HTMLTextAreaElement).value);
  }

  cuentaSimulador(): CuentaParaReglas | null {
    return this.cuentasSimulador().find(c => c.id === this.simCuenta()) ?? null;
  }

  simular(): void {
    if (!this.simTexto().trim() || this.simulando()) return;
    this.simulando.set(true);
    this.servicio.simular({ red: this.simRed(), cuenta: this.simCuenta() || null, publicacion: this.simPublicacion() || null, texto: this.simTexto() }).subscribe({
      next: r => {
        this.simulando.set(false);
        this.simResultado.set(r);
      },
      error: (error: unknown) => {
        this.simulando.set(false);
        this.notificador.error(error, 'No pudimos probar el comentario.');
      },
    });
  }
}
