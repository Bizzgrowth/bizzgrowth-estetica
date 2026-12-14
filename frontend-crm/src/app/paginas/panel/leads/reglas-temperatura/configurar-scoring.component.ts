import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormBuilder,
  ReactiveFormsModule,
  Validators,
  type AbstractControl,
  type ValidationErrors,
  type ValidatorFn,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatSliderModule } from '@angular/material/slider';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type {
  ActualizacionScoring,
  ConfiguracionScoringVista,
  CriterioScoring,
  NivelLead,
  ReglasTemperaturaScoring,
  SimulacionTemperaturaVista,
  TipoCriterio,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { confirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { AparecerDirective } from '../../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { InterruptoresComponent } from '../../../../core/shared/components/interruptores/interruptores.component';
import { AlmacenDatos } from '../../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { type CambiosScoring, ScoringService } from '../../../../core/shared/services/scoring.service';
import { fechaHoraNegocio, horaNegocio } from '../../../../core/shared/utilidades/formato';

/**
 * Nombre sin jerga para los criterios cuyo nombre guardado la trae
 * («Ticket potencial estimado»). Si el nombre que puso el negocio ya se
 * entiende, se respeta.
 */
const NOMBRE_SIN_JERGA: Partial<Record<TipoCriterio, string>> = {
  servicio_interes: 'Servicio que le interesa',
  ticket_potencial: 'Servicio de alto valor',
  intencion: 'Ganas de agendar',
  capacidad_pago: 'Señales sobre el precio',
  urgencia_comercial: 'Una fecha que la apura',
  recencia: 'Qué tan reciente es',
  canal: 'Por dónde llegó',
  respuesta_whatsapp: 'Respondió por WhatsApp',
  etapa_embudo: 'Qué tan avanzada va la conversación',
  recencia_actividad_whatsapp: 'Actividad reciente en WhatsApp',
  intencion_agendar_o_precio: 'Pidió agendar o precio por WhatsApp',
  tomada_por_asesora: 'Una asesora ya la atiende',
};

const JERGA = /\b(score|umbral(es)?|sla|ticket)\b/i;

/** Un criterio en la pantalla: nombre legible y si estaba encendido al abrir. */
interface CriterioVista {
  codigo: string;
  nombre: string;
  ayuda: string;
  /** Señal creada por el negocio (palabras propias): se puede quitar. */
  senalDelNegocio: boolean;
}

/** Tibio tiene que empezar antes que Caliente: se valida en vivo, no al guardar. */
const ordenDeCortes: ValidatorFn = (grupo: AbstractControl): ValidationErrors | null => {
  const tibio = Number(grupo.get('umbralTibio')?.value);
  const caliente = Number(grupo.get('umbralCaliente')?.value);
  if (!Number.isFinite(tibio) || !Number.isFinite(caliente)) return null;
  return caliente > tibio ? null : { ordenCortes: true };
};

/** «1.234 fríos» con el plural bien puesto. */
function cantidad(n: number, singular: string, plural: string): string {
  return `${n.toLocaleString('es-CO')} ${n === 1 ? singular : plural}`;
}

/** Las columnas en el orden en que se leen en la simulación. */
const COLUMNAS: readonly { nivel: NivelLead; texto: string }[] = [
  { nivel: 'caliente', texto: 'Calientes' },
  { nivel: 'tibio', texto: 'Tibios' },
  { nivel: 'frio', texto: 'Fríos' },
];

/**
 * Lo que dice la simulación en dos frases: cómo quedarían los leads y qué pasa con las etiquetas de
 * Chatwoot. Pura, para probarla sin pantalla.
 */
export function resumenSimulacion(s: SimulacionTemperaturaVista): { leads: string; etiquetas: string } {
  const d = s.distribucion;
  const leads =
    `Quedarían ${cantidad(d.frio, 'frío', 'fríos')}, ${cantidad(d.tibio, 'tibio', 'tibios')} y ` +
    `${cantidad(d.caliente, 'caliente', 'calientes')}; ${cantidad(s.cambianDeTemperatura, 'lead cambia', 'leads cambian')} de columna.`;
  const etiquetas = s.etiquetas.encendidas
    ? `Cambian ${cantidad(s.etiquetas.cambian, 'etiqueta', 'etiquetas')} en Chatwoot.`
    : 'Las etiquetas de Chatwoot no cambian.';
  return { leads, etiquetas };
}

/**
 * «Reglas de temperatura», el engranaje de «Leads › Por temperatura».
 *
 * Los criterios y sus pesos los decide el negocio, no el desarrollador:
 * cambiar la importancia de un servicio no debería exigir un despliegue.
 * Los pesos no tienen que sumar 100; el motor normaliza, y por eso junto a
 * cada peso se ve qué parte del total representa: así nadie tiene que hacer
 * cuentas para saber cuánto pesa de verdad.
 *
 * Cambios frente a la versión anterior:
 * - sin jerga («score», «umbral», «SLA», «ticket»);
 * - un criterio en 0 sigue en la lista y se vuelve a encender subiéndole el
 *   peso (antes desaparecía para siempre: la API solo devolvía los activos);
 * - el orden de los cortes se valida mientras se escribe;
 * - el plazo de respuesta tiene su propio bloque;
 * - «Guardando…» mientras el servidor reordena los leads por temperatura;
 * - quién cambió las reglas y cuándo.
 */
@Component({
  selector: 'app-configurar-scoring',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatSliderModule,
    MatSlideToggleModule,
    TranslateModule,
    AparecerDirective,
    AyudaComponent,
    CargandoMarcaComponent,
    IconoComponent,
    InterruptoresComponent,
  ],
  templateUrl: './configurar-scoring.component.html',
  styleUrl: './configurar-scoring.component.scss',
})
export class ConfigurarScoringComponent {
  private fb = inject(FormBuilder);
  private scoring = inject(ScoringService);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);
  private destruir = inject(DestroyRef);
  private referencia = inject(MatDialogRef<ConfigurarScoringComponent>);
  private dialogo = inject(MatDialog);
  private almacen = inject(AlmacenDatos);

  /**
   * Criterios, cortes y quién los cambió, con la caché común
   * (`core/shared/datos/recurso.ts`). El diálogo es modal: mientras está
   * abierto no hay refresco de fondo que mueva lo que se está editando.
   */
  readonly configuracion = recurso('scoring:criterios', () => this.scoring.criterios());

  readonly criterios = signal<CriterioVista[]>([]);
  readonly actualizacion = signal<ActualizacionScoring | null>(null);
  /** El formulario ya tiene los valores del servidor. */
  readonly listo = signal(false);
  readonly guardando = signal(false);
  readonly intentoGuardar = signal(false);
  /**
   * (adenda): al encender «temperatura por señales» o cambiar sus números, primero se ve cómo quedarían los leads
   * (sin guardar nada) y se confirma. Cualquier cambio en el formulario la descarta.
   */
  readonly simulacion = signal<SimulacionTemperaturaVista | null>(null);
  readonly simulando = signal(false);
  readonly resumen = computed(() => {
    const s = this.simulacion();
    return s ? resumenSimulacion(s) : null;
  });
  /** Columna por columna: cuántos quedarían y los tres motivos más frecuentes. */
  readonly columnasSimulacion = computed(() => {
    const s = this.simulacion();
    if (!s) return [];
    return COLUMNAS.map(c => ({
      ...c,
      total: s.distribucion[c.nivel],
      antes: s.actual[c.nivel],
      motivos: s.motivos[c.nivel].slice(0, 3),
    }));
  });
  /** Las reglas de temperatura como llegaron del servidor: con ellas se sabe si hay que simular antes de guardar. */
  private temperaturaInicial: ReglasTemperaturaScoring | null = null;

  // Los validadores se envuelven en flechas porque `Validators.min` es un
  // método y pasarlo por referencia pierde su `this` (regla unbound-method).
  private entre = (minimo: number, maximo: number): ValidatorFn[] => [
    control => Validators.required(control),
    control => Validators.min(minimo)(control),
    control => Validators.max(maximo)(control),
  ];

  private textoDe = (minimo: number, maximo: number): ValidatorFn[] => [
    control => Validators.required(control),
    control => Validators.minLength(minimo)(control),
    control => Validators.maxLength(maximo)(control),
  ];

  readonly formulario = this.fb.group(
    {
      pesos: this.fb.record<number>({}),
      umbralTibio: [40, this.entre(1, 99)],
      umbralCaliente: [70, this.entre(2, 100)],
      slaMinutos: [30, this.entre(1, 1440)],
      porSenales: [true],
      diasEnfriarCaliente: [3, this.entre(1, 365)],
      diasEnfriarTibio: [7, this.entre(1, 365)],
      minMensajesTibio: [3, this.entre(1, 20)],
    },
    { validators: [ordenDeCortes] },
  );

  /** Señal nueva del negocio: se guarda aparte, en el momento, sin tocar lo que se edita arriba. */
  readonly nuevaSenal = this.fb.nonNullable.group({
    nombre: ['', this.textoDe(3, 120)],
    // Al menos una palabra de dos letras; las comas sueltas no cuentan.
    terminos: ['', [...this.textoDe(1, 2000), (control: AbstractControl) => Validators.pattern(/[^,\s]{2,}/)(control)]],
    peso: [10, this.entre(0, 100)],
  });
  readonly guardandoSenal = signal(false);
  readonly intentoSenal = signal(false);

  /** Lo que hay en el formulario ahora, como señal: los porcentajes y la franja se rehacen al mover cualquier cosa. */
  private readonly valores = signal(this.formulario.getRawValue());

  /** Suma de los pesos encendidos: la base de los porcentajes. */
  readonly sumaPesos = computed(() =>
    Object.values(this.valores().pesos ?? {}).reduce((suma: number, peso) => suma + Math.max(0, Number(peso) || 0), 0),
  );

  /** Franja de vista previa de las tres columnas con los cortes actuales. */
  readonly franja = computed(() => {
    const tibio = Number(this.valores().umbralTibio);
    const caliente = Number(this.valores().umbralCaliente);
    if (!Number.isFinite(tibio) || !Number.isFinite(caliente) || caliente <= tibio || tibio < 1 || caliente > 100) return null;
    return [
      { nivel: 'frio', texto: 'Frío', desde: 0, hasta: tibio - 1, ancho: tibio },
      { nivel: 'tibio', texto: 'Tibio', desde: tibio, hasta: caliente - 1, ancho: caliente - tibio },
      { nivel: 'caliente', texto: 'Caliente', desde: caliente, hasta: 100, ancho: 101 - caliente },
    ];
  });

  readonly ultimoCambio = computed(() => {
    const cambio = this.actualizacion();
    if (!cambio?.por) return '';
    return `Último cambio: ${fechaHoraNegocio(cambio.en)} · ${cambio.por}`;
  });

  /** Hora de los datos, si el refresco al abrir falló y se editan los de la caché. */
  readonly horaDatos = computed(() => {
    const fecha = this.configuracion.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  });

  constructor() {
    this.formulario.valueChanges
      .pipe(takeUntilDestroyed(this.destruir))
      .subscribe(() => {
        this.valores.set(this.formulario.getRawValue());
        // Lo simulado ya no es lo que hay en pantalla.
        this.simulacion.set(null);
      });

    // El formulario se llena una sola vez, y con datos frescos: si la caché
    // tenía una copia vieja, se espera a que termine el refresco que lanza el
    // recurso al abrir (si ese refresco falla, se usa la copia y se avisa de
    // qué hora es). Después no se vuelve a tocar: pisaría lo que se edita.
    effect(() => {
      const datos = this.configuracion.datos();
      if (!datos || this.configuracion.actualizando() || untracked(this.listo)) return;
      untracked(() => this.llenar(datos));
    });
  }

  private llenar(configuracion: ConfiguracionScoringVista): void {
    const pesos = this.formulario.controls.pesos;
    for (const criterio of configuracion.items) {
      // Un criterio apagado se ve en 0 aunque guarde otro peso: así lo
      // que se ve es lo que suma. Se enciende subiéndolo.
      const encendido = criterio.activo !== false;
      pesos.addControl(criterio.codigo, this.fb.control(encendido ? criterio.peso : 0));
    }
    this.criterios.set(configuracion.items.map(criterio => this.vista(criterio)));
    this.actualizacion.set(configuracion.actualizacion ?? null);
    this.formulario.patchValue({
      umbralTibio: configuracion.umbrales.umbralTibio,
      umbralCaliente: configuracion.umbrales.umbralCaliente,
      slaMinutos: configuracion.umbrales.slaMinutos,
      ...(configuracion.umbrales.temperatura ?? {}),
    });
    this.temperaturaInicial = configuracion.umbrales.temperatura ?? null;
    this.valores.set(this.formulario.getRawValue());
    this.listo.set(true);
  }

  peso(codigo: string): number {
    return Number(this.valores().pesos?.[codigo] ?? 0);
  }

  /** Qué parte del total representa el peso (los pesos no tienen que sumar 100). */
  porcentaje(codigo: string): number {
    const suma = this.sumaPesos();
    return suma > 0 ? Math.round((this.peso(codigo) / suma) * 100) : 0;
  }

  /** Error de un campo de número: vacío solo cuenta tras intentar guardar; fuera de rango, en cuanto se escribe. */
  errorDe(campo: 'umbralTibio' | 'umbralCaliente' | 'slaMinutos' | 'diasEnfriarCaliente' | 'diasEnfriarTibio' | 'minMensajesTibio', minimo: number, maximo: number): string {
    const control = this.formulario.controls[campo];
    if (control.hasError('required')) return this.intentoGuardar() ? 'Escribe un número.' : '';
    if (control.hasError('min') || control.hasError('max')) return `Entre ${minimo} y ${maximo}.`;
    return '';
  }

  /** El orden de los cortes, en vivo: Caliente tiene que empezar después de Tibio. */
  errorOrden(): string {
    return this.formulario.hasError('ordenCortes') ? 'Caliente tiene que empezar en más puntos que Tibio.' : '';
  }

  /** Lo que hay en el formulario, como lo recibe el servidor (para guardar y para simular). */
  private cambios(): CambiosScoring {
    const valores = this.formulario.getRawValue();
    return {
      pesos: Object.entries(valores.pesos ?? {}).map(([codigo, peso]) => ({
        codigo,
        peso: Number(peso),
        // Explícito: lo que se ve en 0 queda apagado; lo demás, encendido.
        activo: Number(peso) > 0,
      })),
      umbrales: {
        umbralTibio: Number(valores.umbralTibio),
        umbralCaliente: Number(valores.umbralCaliente),
        slaMinutos: Number(valores.slaMinutos),
        temperatura: {
          porSenales: valores.porSenales === true,
          diasEnfriarCaliente: Number(valores.diasEnfriarCaliente),
          diasEnfriarTibio: Number(valores.diasEnfriarTibio),
          minMensajesTibio: Number(valores.minMensajesTibio),
        },
      },
    };
  }

  /**
   * (adenda): ¿hay que ver la simulación antes de guardar? Sí si la temperatura por señales queda encendida y
   * antes estaba apagada, o si cambió alguno de sus números.
   */
  necesitaSimulacion(): boolean {
    const t = this.cambios().umbrales?.temperatura;
    if (!t?.porSenales) return false;
    const antes = this.temperaturaInicial;
    return (
      !antes ||
      !antes.porSenales ||
      antes.diasEnfriarCaliente !== t.diasEnfriarCaliente ||
      antes.diasEnfriarTibio !== t.diasEnfriarTibio ||
      antes.minMensajesTibio !== t.minMensajesTibio
    );
  }

  guardar(): void {
    this.intentoGuardar.set(true);
    if (this.formulario.invalid || this.guardando() || this.simulando()) {
      this.formulario.markAllAsTouched();
      return;
    }
    if (this.necesitaSimulacion() && !this.simulacion()) {
      this.simular();
      return;
    }
    this.enviar();
  }

  /** Primero, cómo quedarían los leads (no se guarda nada ni se toca Chatwoot). */
  private simular(): void {
    this.simulando.set(true);
    this.scoring.simular(this.cambios()).subscribe({
      next: simulacion => {
        this.simulando.set(false);
        this.simulacion.set(simulacion);
      },
      error: (error: unknown) => {
        this.simulando.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** «Volver a las reglas»: se descarta la simulación y se sigue editando. */
  volverALasReglas(): void {
    this.simulacion.set(null);
  }

  private enviar(): void {
    this.guardando.set(true);
    this.scoring
      .configurar(this.cambios())
      .subscribe({
        next: () => {
          this.guardando.set(false);
          // Las reglas y el orden del tablero cambiaron: todo lo de `scoring` se vuelve a pedir.
          this.almacen.invalidar('scoring');
          this.notificador.exito('Guardado. Los leads ya están reordenados por temperatura.');
          this.referencia.close(true);
        },
        error: (error: unknown) => {
          this.guardando.set(false);
          this.notificador.error(error);
        },
      });
  }

  cancelar(): void {
    this.referencia.close(false);
  }

  /**
   * Agrega una señal del negocio. Se guarda en el momento (el
   * servidor recalcula los leads) y su peso aparece en «Qué suma puntos» sin
   * tocar lo que se esté editando en los demás.
   */
  agregarSenal(): void {
    this.intentoSenal.set(true);
    if (this.nuevaSenal.invalid || this.guardandoSenal()) {
      this.nuevaSenal.markAllAsTouched();
      return;
    }
    const valor = this.nuevaSenal.getRawValue();
    const terminos = valor.terminos.split(',').map(t => t.trim()).filter(t => t.length > 0);
    if (terminos.length === 0) return;
    this.guardandoSenal.set(true);
    this.scoring.crearSenal({ nombre: valor.nombre.trim(), terminos, peso: Number(valor.peso) }).subscribe({
      next: configuracion => {
        this.guardandoSenal.set(false);
        const conocidos = new Set(this.criterios().map(c => c.codigo));
        const nuevos = configuracion.items.filter(c => !conocidos.has(c.codigo));
        for (const criterio of nuevos) {
          this.formulario.controls.pesos.addControl(criterio.codigo, this.fb.nonNullable.control(criterio.activo !== false ? criterio.peso : 0));
        }
        this.criterios.update(lista => [...lista, ...nuevos.map(c => this.vista(c))]);
        this.valores.set(this.formulario.getRawValue());
        this.nuevaSenal.reset({ nombre: '', terminos: '', peso: 10 });
        this.intentoSenal.set(false);
        this.almacen.invalidar('scoring');
        this.notificador.exito('Señal agregada. Los leads ya se recalcularon con ella.');
      },
      error: (error: unknown) => {
        this.guardandoSenal.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** Pide confirmación: quitar una señal no se puede deshacer y recalcula la prioridad de los leads. */
  quitarSenal(codigo: string): void {
    if (this.guardandoSenal()) return;
    const nombre = this.criterios().find(c => c.codigo === codigo)?.nombre ?? 'esta señal';
    confirmar(this.dialogo, {
      titulo: 'Quitar la señal',
      mensaje: 'Sus palabras dejan de subir la prioridad y los leads se recalculan sin ella. No se puede deshacer: para tenerla otra vez hay que crearla de nuevo.',
      detalle: `«${nombre}». Los leads y sus conversaciones se conservan; los demás criterios no cambian.`,
      textoConfirmar: 'Quitar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.eliminarSenal(codigo);
    });
  }

  private eliminarSenal(codigo: string): void {
    this.guardandoSenal.set(true);
    this.scoring.eliminarSenal(codigo).subscribe({
      next: () => {
        this.guardandoSenal.set(false);
        // `removeControl` de un FormRecord dentro de un grupo tipado no acepta un código suelto: se quita por la API sin tipos.
        (this.formulario.controls.pesos as unknown as { removeControl(nombre: string): void }).removeControl(codigo);
        this.criterios.update(lista => lista.filter(c => c.codigo !== codigo));
        this.valores.set(this.formulario.getRawValue());
        this.almacen.invalidar('scoring');
        this.notificador.exito('Señal quitada.');
      },
      error: (error: unknown) => {
        this.guardandoSenal.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** Error de un campo de la señal nueva, en palabras. */
  errorSenal(campo: 'nombre' | 'terminos' | 'peso'): string {
    const control = this.nuevaSenal.controls[campo];
    if (!control.invalid || (!control.touched && !this.intentoSenal())) return '';
    if (campo === 'nombre') return 'Entre 3 y 120 caracteres.';
    if (campo === 'terminos') return 'Escribe al menos una palabra; si son varias, sepáralas con comas.';
    return 'Entre 0 y 100.';
  }

  private vista(criterio: CriterioScoring): CriterioVista {
    const nombre = JERGA.test(criterio.nombre) ? (NOMBRE_SIN_JERGA[criterio.tipo] ?? criterio.nombre) : criterio.nombre;
    const terminos = criterio.terminos ?? [];
    return {
      codigo: criterio.codigo,
      nombre,
      // Una señal del negocio se explica con sus propias palabras.
      ayuda:
        criterio.tipo === 'palabras_clave'
          ? `Suma si el lead escribe: ${terminos.join(', ')}.`
          : String(this.traductor.instant(`PIPELINE.TIPO_${criterio.tipo.toUpperCase()}`)),
      senalDelNegocio: criterio.tipo === 'palabras_clave',
    };
  }
}
