import { Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterModule } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { EstadoVacioComponent } from '../../shared/components/estado-vacio/estado-vacio.component';

@Component({
  selector: 'app-not-found',
  standalone: true,
  imports: [MatButtonModule, RouterModule, TranslateModule, EstadoVacioComponent],
  template: `
    <div class="no-encontrado">
      <div class="no-encontrado__caja">
        <app-estado-vacio
          icono="sin-resultados"
          [titulo]="'APP.NO_ENCONTRADO.TITULO' | translate"
          [descripcion]="'APP.NO_ENCONTRADO.TEXTO' | translate"
        />
        <button matButton="filled" routerLink="/panel">
          {{ 'APP.IR_AL_PANEL' | translate }}
        </button>
      </div>
    </div>
  `,
  styles: [
    `
      .no-encontrado {
        display: grid;
        place-items: center;
        min-height: 100vh;
        padding: var(--crm-e5);
        background-color: var(--crm-fondo);
      }
      .no-encontrado__caja {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--crm-e2);
        padding-bottom: var(--crm-e6);
        max-width: 28rem;
        width: 100%;
        background-color: var(--crm-superficie);
        border: 1px solid var(--crm-borde-suave);
        border-radius: var(--crm-radio-l);
        box-shadow: var(--crm-sombra-s);
      }
    `,
  ],
})
export class NotFoundComponent {}
