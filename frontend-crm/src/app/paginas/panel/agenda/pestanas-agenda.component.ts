import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import {
  PestanasModuloComponent,
  type PestanaModulo,
} from '../../../core/shared/components/pestanas-modulo/pestanas-modulo.component';
import { SesionService } from '../../../core/shared/services/sesion.service';

/**
 * Las pestañas del módulo «Agenda», en el orden del trabajo del día: las citas, las que faltan por confirmar,
 * lo que agenda la IA y el horario de los profesionales. Cada una es su propia pantalla.
 *
 * «Lo que agenda la IA» sale solo con `agenda-ia:ver`: los mismos
 * permisos que piden sus rutas y su API.
 */
export function pestanasAgenda(puede: (permiso: Parameters<SesionService['puede']>[0]) => boolean): PestanaModulo[] {
  return [
    { ruta: '/panel/agenda', texto: 'Citas', clave: 'citas' },
    { ruta: '/panel/agenda/por-confirmar', texto: 'Por confirmar', clave: 'por-confirmar' },
    ...(puede('agenda-ia:ver') ? [{ ruta: '/panel/agenda/ia', texto: 'Lo que agenda la IA', clave: 'ia' }] : []),
    { ruta: '/panel/agenda/horario-profesionales', texto: 'Horario de los profesionales', clave: 'horario' },
  ];
}

/** La cabecera del módulo «Agenda» con sus pestañas; las acciones de la pestaña abierta van como contenido. */
@Component({
  selector: 'app-pestanas-agenda',
  standalone: true,
  imports: [PestanasModuloComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-pestanas-modulo titulo="Agenda" [pestanas]="pestanas" [descripcion]="descripcion" data-pestanas-agenda>
      <ng-content />
    </app-pestanas-modulo>
  `,
})
export class PestanasAgendaComponent {
  private readonly sesion = inject(SesionService);
  readonly pestanas = pestanasAgenda(p => this.sesion.puede(p));
  /** Una frase de para qué sirve la pestaña abierta. */
  @Input() descripcion = '';
}
