import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LIMITES_IA, type EstadoConfiguracionIa, type RespuestaVistaPrevia } from '@bizzgrowth-crm/contratos';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { entradaIa, seccionAbierta } from '../ia-secciones';
import { SIN_ORIGEN_CRM, origenDeRuta, partirInstrucciones, type OrigenCrm } from './origen-crm';

interface Trozo {
  texto: string;
  marcado: boolean;
}

/** Parte un texto en trozos marcados y sin marcar según la búsqueda (sin HTML: nada se inyecta). */
export function resaltar(texto: string, busqueda: string): Trozo[] {
  const q = busqueda.trim().toLowerCase();
  if (!q) return [{ texto, marcado: false }];
  const trozos: Trozo[] = [];
  const bajo = texto.toLowerCase();
  let desde = 0;
  let i = bajo.indexOf(q);
  while (i !== -1) {
    if (i > desde) trozos.push({ texto: texto.slice(desde, i), marcado: false });
    trozos.push({ texto: texto.slice(i, i + q.length), marcado: true });
    desde = i + q.length;
    i = bajo.indexOf(q, desde);
  }
  if (desde < texto.length) trozos.push({ texto: texto.slice(desde), marcado: false });
  return trozos;
}

const ORIGEN_REGLA: Record<RespuestaVistaPrevia['reglas'][number]['origen'], string> = {
  obligatoria: 'Obligatoria',
  negocio: 'Del negocio',
  agente: 'Fija',
};

/**
 * «Qué ve la IA»: el contexto completo que recibe el
 * modelo, armado por el propio agente con la configuración en borrador o la
 * publicada, por secciones plegables y con buscador. Seudonimizado.
 *
 * Cada parte dice de qué sección del CRM sale (`origen-crm.ts`), con un enlace
 * a esa sección si la persona puede abrirla. La cabecera y la pestaña del
 * prompt base las pone `QueVeSeccionIaComponent`.
 */
@Component({
  selector: 'app-que-ve-ia',
  standalone: true,
  imports: [IconoComponent, NgTemplateOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './transparencia-ia.scss',
  templateUrl: './que-ve.component.html',
})
export class QueVeIaComponent {
  private api = inject(IaApi);
  private permisos = inject(IaEstado).permisos;

  readonly fecha = fechaHoraNegocio;
  readonly origenRegla = ORIGEN_REGLA;
  readonly maximoMensaje = LIMITES_IA.mensajePrueba.max;
  readonly origen = origenDeRuta;
  readonly sinOrigen = SIN_ORIGEN_CRM;

  readonly estado = signal<EstadoConfiguracionIa>('borrador');
  readonly ejemplo = signal('');
  readonly conversacion = signal('');
  readonly busqueda = signal('');
  readonly cargando = signal(false);
  readonly error = signal<string | null>(null);
  readonly previa = signal<RespuestaVistaPrevia | null>(null);

  /** Las instrucciones por partes, cada una con la sección del CRM de la que sale y la búsqueda resaltada. */
  readonly bloquesInstrucciones = computed(() =>
    partirInstrucciones(this.previa()?.instrucciones ?? '').map(b => ({ ...b, trozos: resaltar(b.texto, this.busqueda()) })),
  );

  /** ¿La persona puede abrir esa sección? Si no, el origen se nombra sin enlace. */
  puedeAbrir(origen: OrigenCrm): boolean {
    return origen.ruta !== null && seccionAbierta(entradaIa(origen.ruta), this.permisos());
  }

  /** Cuántas veces aparece la búsqueda en cada sección: las que la tienen se abren solas. */
  readonly coincidencias = computed(() => {
    const p = this.previa();
    const q = this.busqueda().trim().toLowerCase();
    const cuenta = (textos: string[]) => (q ? textos.reduce((n, t) => n + (t.toLowerCase().split(q).length - 1), 0) : 0);
    if (!p) return { instrucciones: 0, reglas: 0, servicios: 0, conocimiento: 0, ficha: 0, horarios: 0, herramientas: 0, mensajes: 0, avisos: 0 };
    return {
      instrucciones: cuenta([p.instrucciones]),
      reglas: cuenta(p.reglas.map(r => r.texto)),
      servicios: cuenta(p.servicios.map(x => `${x.nombre} ${x.clave}`)),
      conocimiento: cuenta(p.conocimiento.map(c => `${c.tema} ${c.clave}`)),
      ficha: cuenta(p.ficha ? [...p.ficha.campos, ...p.ficha.faltan] : []),
      horarios: cuenta([p.horarios.laboralResumen, p.horarios.atencionAgente, ...p.horarios.festivosProximos]),
      herramientas: cuenta(p.herramientas.map(h => `${h.nombre} ${h.descripcion}`)),
      mensajes: cuenta(p.mensajes.map(m => m.texto)),
      avisos: cuenta(p.avisos),
    };
  });

  readonly totalCoincidencias = computed(() => Object.values(this.coincidencias()).reduce((a, b) => a + b, 0));

  readonly mensajeValido = computed(() => this.ejemplo().length <= this.maximoMensaje);

  generar(): void {
    if (this.cargando() || !this.mensajeValido()) return;
    this.cargando.set(true);
    this.error.set(null);
    const ejemplo = this.ejemplo().trim();
    const conversacion = this.conversacion().trim();
    this.api.vistaPrevia({ estado: this.estado(), ejemplo: ejemplo ? { mensaje: ejemplo } : null, chatwootConversacionId: conversacion || null }).subscribe({
      next: p => {
        this.cargando.set(false);
        this.previa.set(p);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.error.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar la vista previa. Vuelve a intentarlo en un momento.');
      },
    });
  }

  abierta(seccion: keyof ReturnType<QueVeIaComponent['coincidencias']>, porDefecto = false): boolean {
    return porDefecto || (this.busqueda().trim() !== '' && this.coincidencias()[seccion] > 0);
  }

  hay(texto: string): boolean {
    const q = this.busqueda().trim().toLowerCase();
    return q !== '' && texto.toLowerCase().includes(q);
  }

  campo(evento: Event): string {
    return (evento.target as HTMLInputElement | HTMLTextAreaElement).value;
  }
}
