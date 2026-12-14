import { Component, DestroyRef, OnInit, computed, inject, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ETAPAS_EMBUDO, type ConversacionVista, type EtapaEmbudo } from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import {
  ETIQUETA_ESTADO_CONVERSACION,
  ETIQUETA_ETAPA,
  duracion,
  haceCuanto,
  nombreTratamiento,
} from './etiquetas-whatsapp';
import { WhatsappService } from './whatsapp.service';

/**
 * Conversaciones de WhatsApp de una persona, dentro de su ficha (frente A,
 * demo): bandeja, etapa del embudo, tratamiento de interés,
 * quién respondió y cuándo, etiquetas y notas del agente, y el enlace a la
 * conversación en Chatwoot. Se refresca sola cuando Chatwoot trae algo nuevo.
 *
 * La lectura va por la caché común (`recurso()`, clave
 * `conversaciones:<tipo>:<id>`): reabrir la ficha la enseña al instante. El
 * vigilante de `WhatsappService.cambios()` la invalida cuando Chatwoot trae
 * algo nuevo, y además se refresca cada 60 s con la pestaña visible.
 */
@Component({
  selector: 'app-conversaciones-persona',
  standalone: true,
  imports: [NgTemplateOutlet, MatTooltipModule, EstadoVacioComponent, IconoComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './conversaciones-persona.component.html',
  styleUrl: './conversaciones-persona.component.scss',
})
export class ConversacionesPersonaComponent implements OnInit {
  private whatsapp = inject(WhatsappService);
  private destruir = inject(DestroyRef);

  readonly tipo = input.required<'lead' | 'cliente'>();
  readonly personaId = input.required<string>();

  /** En fondo, un fallo no borra lo que ya se ve: la caché guarda lo último bueno. */
  readonly lectura = recurso(
    () => `conversaciones:${this.tipo()}:${this.personaId()}`,
    () => this.whatsapp.dePersona(this.tipo(), this.personaId()),
    { cuando: () => this.personaId() !== '' },
  );
  readonly datos = this.lectura.datos;
  readonly etapas = ETAPAS_EMBUDO;

  /**
   * QA #15: por cada línea (bandeja), la conversación con actividad más reciente; las anteriores de la misma
   * línea van plegadas en «Conversaciones anteriores». Antes salía la misma tarjeta «WhatsApp 3001110002» repetida.
   */
  readonly grupos = computed(() => {
    const todas = [...(this.datos()?.conversaciones ?? [])].sort((a, b) => b.ultimaActividad.localeCompare(a.ultimaActividad));
    const vistas = new Set<number>();
    const actuales: ConversacionVista[] = [];
    const anteriores: ConversacionVista[] = [];
    for (const c of todas) {
      (vistas.has(c.bandejaId) ? anteriores : actuales).push(c);
      vistas.add(c.bandejaId);
    }
    return { actuales, anteriores };
  });

  ngOnInit(): void {
    // Mantiene vivo el vigilante de Chatwoot: al haber algo nuevo invalida `conversaciones`.
    this.whatsapp.cambios(this.destruir).subscribe();
  }

  enlace(c: ConversacionVista): string | null {
    return this.whatsapp.enlace(this.datos()?.sincronizacion.cuentaChatwoot ?? null, c.id);
  }

  alcanzada(c: ConversacionVista, etapa: EtapaEmbudo): boolean {
    return ETAPAS_EMBUDO.indexOf(etapa) <= ETAPAS_EMBUDO.indexOf(c.etapa);
  }

  etiquetaEtapa(etapa: EtapaEmbudo): string {
    return ETIQUETA_ETAPA[etapa];
  }

  estadoConversacion(estado: string): string {
    return ETIQUETA_ESTADO_CONVERSACION[estado] ?? estado;
  }

  tratamiento(id: string | null): string {
    return nombreTratamiento(id);
  }

  duracion(segundos: number | null): string {
    return duracion(segundos);
  }

  hace(iso: string | null): string {
    return haceCuanto(iso);
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }
}
