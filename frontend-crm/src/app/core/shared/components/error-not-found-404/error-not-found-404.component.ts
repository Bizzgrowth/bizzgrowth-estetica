import { Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterModule } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { IconoComponent } from '../icono/icono.component';

@Component({
  selector: 'app-error-not-found-404',
  standalone: true,
  imports: [RouterModule, MatButtonModule, TranslateModule, IconoComponent],
  templateUrl: './error-not-found-404.component.html',
  styleUrl: './error-not-found-404.component.scss',
})
export class ErrorNotFound404Component {}
