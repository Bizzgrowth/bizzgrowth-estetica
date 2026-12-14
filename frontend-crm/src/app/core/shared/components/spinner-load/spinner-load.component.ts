import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

@Component({
  selector: 'app-spinner-load',
  standalone: true,
  imports: [CommonModule, MatProgressSpinnerModule],
  templateUrl: './spinner-load.component.html',
  styleUrl: './spinner-load.component.scss',
})
export class SpinnerLoadComponent {
  /** Identifica qué pantalla pidió la carga; se usa para textos distintos. */
  @Input() key: string | number = '';
}
