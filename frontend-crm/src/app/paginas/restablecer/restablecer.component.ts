import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, type ValidatorFn } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { LogotipoComponent } from '../../core/shared/components/logotipo/logotipo.component';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { RestablecerService } from '../../core/shared/services/restablecer.service';

/**
 * Pantalla para fijar una contraseña nueva con un enlace de un solo uso.
 *
 * El enlace se comprueba **al abrir**, antes de mostrar el formulario: pedirle
 * a alguien que escriba una contraseña dos veces y solo entonces decirle que
 * el enlace caducó es hacerle perder el tiempo por nada.
 */
@Component({
  selector: 'app-restablecer',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    TranslateModule,
    IconoComponent,
    LogotipoComponent,
  ],
  templateUrl: './restablecer.component.html',
  styleUrl: './restablecer.component.scss',
})
export class RestablecerComponent implements OnInit {
  private fb = inject(FormBuilder);
  private restablecer = inject(RestablecerService);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);
  private ruta = inject(ActivatedRoute);
  private router = inject(Router);

  readonly comprobando = signal(true);
  readonly valido = signal(false);
  readonly usuario = signal<string | null>(null);
  readonly enviando = signal(false);
  readonly listo = signal(false);
  readonly verContrasena = signal(false);

  private token = '';

  private minimo: ValidatorFn[] = [
    control => Validators.required(control),
    control => Validators.minLength(12)(control),
    control => Validators.maxLength(200)(control),
  ];

  readonly formulario = this.fb.group({
    contrasena: ['', this.minimo],
    repetir: ['', this.minimo],
  });

  ngOnInit(): void {
    this.token = this.ruta.snapshot.queryParamMap.get('token') ?? '';
    if (!this.token) {
      this.comprobando.set(false);
      return;
    }
    this.restablecer.verificar(this.token).subscribe({
      next: resultado => {
        this.valido.set(resultado.valido);
        this.usuario.set(resultado.usuario);
        this.comprobando.set(false);
      },
      error: () => {
        this.comprobando.set(false);
      },
    });
  }

  alternarVer(): void {
    this.verContrasena.update(actual => !actual);
  }

  /** ¿Las dos escrituras coinciden? */
  coinciden(): boolean {
    const valores = this.formulario.getRawValue();
    return (valores.contrasena ?? '') === (valores.repetir ?? '');
  }

  enviar(): void {
    if (this.formulario.invalid || !this.coinciden()) {
      this.formulario.markAllAsTouched();
      return;
    }
    this.enviando.set(true);
    this.restablecer.consumir(this.token, this.formulario.getRawValue().contrasena ?? '').subscribe({
      next: () => {
        this.enviando.set(false);
        this.listo.set(true);
        // Se lleva al login solo tras avisar: cambiar de pantalla de golpe
        // deja la duda de si el cambio se guardó.
        setTimeout(() => void this.router.navigate(['/entrar']), 2500);
      },
      error: (error: unknown) => {
        this.enviando.set(false);
        this.notificador.error(error);
      },
    });
  }

  txt(clave: string): string {
    return String(this.traductor.instant(clave));
  }
}
