import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, type ValidatorFn } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type { CorteAgenteVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { MfaService } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import {
  SupervisionService,
  type AlcanceCorte,
} from '../../../core/shared/services/supervision.service';

export interface DatosCorte {
  esSimulacro?: boolean;
  reanudar?: boolean;
  cortesActivos: CorteAgenteVista[];
}

/**
 * Diálogo del kill switch.
 *
 * Pide tres cosas y ninguna es decorativa: el **motivo** (después alguien
 * preguntará por qué el agente estuvo caído), el **código del segundo factor**
 * en el momento (apagar la operación no puede depender de una sesión abierta
 * hace horas) y la **confirmación** de que se entiende qué va a pasar.
 *
 * El texto distingue ensayo de corte real. Un ensayo corta de verdad
 * —esa es la gracia—, así que decirlo con claridad evita que alguien lo lance
 * en hora punta creyendo que es una prueba inocua.
 */
@Component({
  selector: 'app-cortar-agente',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslateModule,
    IconoComponent,
  ],
  templateUrl: './cortar-agente.component.html',
  styleUrl: './cortar-agente.component.scss',
})
export class CortarAgenteComponent {
  private fb = inject(FormBuilder);
  private supervision = inject(SupervisionService);
  private notificador = inject(NotificadorService);
  private traductor = inject(TranslateService);
  private sesion = inject(SesionService);
  private referencia = inject(MatDialogRef<CortarAgenteComponent>);
  readonly datos = inject<DatosCorte>(MAT_DIALOG_DATA);

  readonly enviando = signal(false);
  /**
   * 2.3 /: sin MFA activa, una administradora puede cortar sin código mientras la MFA no sea obligatoria (lo
   * decide la API, `GET /mfa` → `corteSinCodigo`; aquí solo se quita el campo). Queda en la auditoría del corte.
   */
  readonly sinCodigo = signal(false);
  private mfa = inject(MfaService);
  readonly puedePlataforma = puedeEscribir(this.sesion, 'chatbot:pausar-plataforma');

  private entre = (minimo: number, maximo: number): ValidatorFn[] => [
    control => Validators.required(control),
    control => Validators.minLength(minimo)(control),
    control => Validators.maxLength(maximo)(control),
  ];

  /** Seis dígitos exactos, que es lo que muestra la aplicación TOTP. */
  private codigoTotp: ValidatorFn[] = [
    control => Validators.required(control),
    control => Validators.pattern(/^\d{6}$/u)(control),
  ];

  readonly formulario = this.fb.group({
    alcance: ['cuenta'],
    // El motivo tiene mínimo de 10 porque «ya» o «prueba» no explican nada a
    // quien lea el registro dentro de un mes.
    motivo: ['', this.entre(10, 300)],
    codigo: ['', this.codigoTotp],
  });

  constructor() {
    this.mfa.estado().subscribe({
      next: estado => {
        if (estado.corteSinCodigo !== true) return;
        this.sinCodigo.set(true);
        this.formulario.controls.codigo.clearValidators();
        this.formulario.controls.codigo.updateValueAndValidity();
      },
      // Sin estado de la MFA, se pide el código como siempre.
      error: () => undefined,
    });
  }

  get esReanudar(): boolean {
    return this.datos.reanudar === true;
  }

  get esSimulacro(): boolean {
    return this.datos.esSimulacro === true;
  }

  enviar(): void {
    if (this.formulario.invalid) {
      this.formulario.markAllAsTouched();
      return;
    }
    const valores = this.formulario.getRawValue();
    this.enviando.set(true);

    if (this.esReanudar) {
      const corte = this.datos.cortesActivos[0];
      if (!corte) {
        this.enviando.set(false);
        this.referencia.close(false);
        return;
      }
      this.supervision.reanudar(corte.id, valores.motivo!, valores.codigo ?? '').subscribe({
        next: () => {
          this.enviando.set(false);
          this.referencia.close(true);
        },
        error: (error: unknown) => {
          this.enviando.set(false);
          this.notificador.error(error);
        },
      });
      return;
    }

    this.supervision
      .cortar({
        alcance: (valores.alcance ?? 'cuenta') as AlcanceCorte,
        motivo: valores.motivo!,
        esSimulacro: this.esSimulacro,
        codigo: valores.codigo ?? '',
      })
      .subscribe({
        next: resultado => {
          this.enviando.set(false);
          // Se informa el tiempo medido, no un «listo»: el número es lo que
          // demuestra que el corte cumple el objetivo del contrato.
          this.notificador.exito(
            String(
              this.traductor.instant(
                resultado.dentroDelObjetivo ? 'EJECUTIVO.CORTE_OK' : 'EJECUTIVO.CORTE_LENTO',
                {
                  ms: resultado.duracionMs,
                  descartados: resultado.trabajosDescartados,
                },
              ),
            ),
          );
          this.referencia.close(true);
        },
        error: (error: unknown) => {
          this.enviando.set(false);
          this.notificador.error(error);
        },
      });
  }

  cancelar(): void {
    this.referencia.close(false);
  }
}
