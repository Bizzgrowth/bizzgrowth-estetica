import { CommonModule } from '@angular/common';
import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnInit, Output, viewChild } from '@angular/core';
import { TranslateModule } from '@ngx-translate/core';
import { ToastPosition } from '../../services/toast.service';
import { IconoComponent, NombreIcono } from '../icono/icono.component';

@Component({
  selector: 'app-toast',
  templateUrl: './toast.component.html',
  styleUrls: ['./toast.component.scss'],
  imports: [CommonModule, TranslateModule, IconoComponent],
})
export class ToastComponent implements OnInit, AfterViewInit {
  private readonly contenedor = viewChild.required<ElementRef<HTMLElement>>('contenedor');

  @Input() message = '';
  @Input() title = '';
  @Input() type: 'success' | 'error' | 'warning' | 'info' = 'info';
  @Input() duration = 5000;
  /**
   * @deprecated Ya no decide nada: la «X» se muestra siempre.
   *
   * Cuando dependía de esta bandera, los avisos de éxito salían sin forma de
   * cerrarlos y había que esperar los cuatro segundos mirando. Se conserva la
   * entrada porque varias llamadas la siguen pasando.
   */
  @Input() showCloseButton = false;
  @Input() position?: ToastPosition;

  @Output() closed = new EventEmitter<void>();

  get hasTitle(): boolean {
    return this.title.trim().length > 0;
  }

  ngOnInit() {
    if (this.duration > 0) {
      setTimeout(() => this.close(), this.duration);
    }
  }

  /**
   * Sube el aviso a la capa superior del navegador para que quede encima de los
   * diálogos y paneles laterales ya abiertos (también están ahí). Mientras está
   * abierto «¿Sigues ahí?» no sube: ese aviso queda encima de todo.
   */
  ngAfterViewInit() {
    const el = this.contenedor().nativeElement;
    if (!('showPopover' in el) || !el.isConnected) return;
    if (el.ownerDocument.querySelector('.crm-capa-bloqueo')) return;
    el.setAttribute('popover', 'manual');
    try {
      el.showPopover();
    } catch {
      // Si el navegador no lo deja, se queda en su capa (`--crm-capa-aviso`) y visible.
      el.removeAttribute('popover');
    }
  }

  close() {
    this.closed.emit();
  }

  get icon(): NombreIcono {
    switch (this.type) {
      case 'success': return 'exito';
      case 'error': return 'error';
      case 'warning': return 'alerta';
      default: return 'informacion';
    }
  }

  isTranslationKey(msg: string): boolean {
    return msg.includes('.') || msg.startsWith('LESSONS');
  }
}
