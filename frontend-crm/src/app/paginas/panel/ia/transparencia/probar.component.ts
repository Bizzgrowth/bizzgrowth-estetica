import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { LIMITES_IA, type EstadoConfiguracionIa, type TrazaTurno } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { IaApi } from '../ia-api';
import { TrazaIaComponent } from './traza.component';

interface Intercambio {
  id: number;
  mensaje: string;
  respuestas: string[];
  traza: TrazaTurno | null;
  error: string | null;
}

/**
 * «Probar»: quien edita escribe como si fuera un cliente y ve la
 * respuesta del agente con su traza al lado, con el borrador o con lo
 * publicado. Lo que tendría efecto (apartar, pasar a una persona, notas,
 * etiquetas, solicitudes, ficha) se simula y la traza lo marca. Cada mensaje
 * llama al modelo de verdad: el backend limita a 30 cada 10 minutos.
 */
@Component({
  selector: 'app-probar-ia',
  standalone: true,
  imports: [CabeceraPaginaComponent, IconoComponent, TrazaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './transparencia-ia.scss',
  templateUrl: './probar.component.html',
})
export class ProbarIaComponent {
  private api = inject(IaApi);

  readonly maximo = LIMITES_IA.mensajePrueba.max;
  readonly estado = signal<EstadoConfiguracionIa>('borrador');
  readonly mensaje = signal('');
  readonly enviando = signal(false);
  readonly sesionId = signal<string | null>(null);
  readonly intercambios = signal<Intercambio[]>([]);
  readonly elegido = signal<number | null>(null);
  private contador = 0;

  readonly valido = computed(() => {
    const largo = this.mensaje().trim().length;
    return largo >= LIMITES_IA.mensajePrueba.min && this.mensaje().length <= this.maximo;
  });

  /** La traza que se ve al lado: la elegida o, si no, la última. */
  readonly trazaVisible = computed(() => {
    const lista = this.intercambios();
    const elegido = this.elegido();
    const i = elegido !== null ? lista.find(x => x.id === elegido) : [...lista].reverse().find(x => x.traza);
    return i?.traza ?? null;
  });

  constructor() {
    // Al salir de la pantalla se cierra el hilo de prueba en el agente.
    inject(DestroyRef).onDestroy(() => {
      const sesion = this.sesionId();
      if (sesion) this.api.cerrarPrueba(sesion).subscribe({ error: () => undefined });
    });
  }

  escribir(evento: Event): void {
    this.mensaje.set((evento.target as HTMLTextAreaElement).value);
  }

  alPulsarTecla(evento: KeyboardEvent): void {
    if (evento.key === 'Enter' && !evento.shiftKey) {
      evento.preventDefault();
      this.enviar();
    }
  }

  cambiarEstado(estado: EstadoConfiguracionIa): void {
    if (estado === this.estado()) return;
    this.estado.set(estado);
    // Otra configuración es otra conversación: no se mezclan respuestas de las dos.
    if (this.intercambios().length) this.reiniciar();
  }

  enviar(): void {
    if (!this.valido() || this.enviando()) return;
    const texto = this.mensaje().trim();
    const id = ++this.contador;
    this.intercambios.update(l => [...l, { id, mensaje: texto, respuestas: [], traza: null, error: null }]);
    this.mensaje.set('');
    this.enviando.set(true);
    this.api.probar({ sesionId: this.sesionId(), estado: this.estado(), mensaje: texto, reiniciar: false }).subscribe({
      next: r => {
        this.enviando.set(false);
        this.sesionId.set(r.sesionId);
        this.intercambios.update(l => l.map(x => (x.id === id ? { ...x, respuestas: r.respuestas, traza: r.traza } : x)));
        this.elegido.set(null);
      },
      error: (e: unknown) => {
        this.enviando.set(false);
        this.intercambios.update(l => l.map(x => (x.id === id ? { ...x, error: this.explicar(e) } : x)));
      },
    });
  }

  reiniciar(): void {
    const sesion = this.sesionId();
    if (sesion) this.api.cerrarPrueba(sesion).subscribe({ error: () => undefined });
    this.sesionId.set(null);
    this.intercambios.set([]);
    this.elegido.set(null);
  }

  elegir(id: number): void {
    this.elegido.set(id);
  }

  private explicar(e: unknown): string {
    if (esErrorApi(e) && e.estado === 429) return 'Llegaste al límite de 30 mensajes en 10 minutos. Espera un momento y vuelve a intentarlo.';
    if (esErrorApi(e) && (e.estado === 502 || e.estado === 503)) return 'La IA no está disponible en este momento. Vuelve a intentarlo en unos minutos.';
    return esErrorApi(e) ? e.mensaje : 'No pudimos hablar con la IA. Vuelve a intentarlo en un momento.';
  }
}
