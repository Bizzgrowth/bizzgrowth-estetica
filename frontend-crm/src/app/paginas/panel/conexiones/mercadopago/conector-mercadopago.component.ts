import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import {
  AYUDAS_CONEXIONES,
  PASOS_CONECTOR,
  PERMISO_CONEXIONES,
  claveAvisosMercadoPagoDesde,
  tokenMercadoPagoDesde,
  type VistaConectorMercadoPago,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { CampoCodigoComponent, CampoSecretoComponent, InterruptorComponent } from '../campos/campos';
import { ConectoresService } from '../conectores.service';
import { FilaConectorComponent } from '../fila-conector/fila-conector.component';
import { codigoValido, confirmar, mensajeDe } from '../utilidades';

/**
 * Mercado Pago, los cobros con enlace de pago. Lo mínimo para conectar: el Access Token de producción y la clave secreta
 * de los avisos (los dos solo se escriben: «Guardado ••••1234», «Cambiar»), y la dirección de avisos para pegar en
 * Mercado Pago. «Probar conexión» solo consulta. El interruptor va en la cabecera de la fila y solo se enciende con una
 * prueba buena. Apagada, los enlaces de pago son de prueba; encendida, son reales, y un pago aprobado sigue esperando a
 * que una persona lo revise.
 *
 * Permiso: el del módulo «Conexiones» (`conexiones:administrar`), como su API; sin él, la fila no se dibuja.
 */
@Component({
  selector: 'app-conector-mercadopago',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, AyudaComponent, IconoComponent, FilaConectorComponent, CampoSecretoComponent, CampoCodigoComponent, InterruptorComponent],
  templateUrl: './conector-mercadopago.component.html',
  styleUrl: './conector-mercadopago.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConectorMercadoPagoComponent implements OnInit {
  private servicio = inject(ConectoresService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);

  readonly visible = this.sesion.puede(PERMISO_CONEXIONES);
  readonly editable = puedeEscribir(this.sesion, PERMISO_CONEXIONES);
  readonly PASOS = PASOS_CONECTOR.mercadoPago;
  readonly AYUDAS = AYUDAS_CONEXIONES;

  readonly vista = signal<VistaConectorMercadoPago | null>(null);
  readonly error = signal<string | null>(null);
  readonly abierta = signal(false);
  readonly guardando = signal(false);
  readonly probando = signal(false);

  readonly token = signal('');
  readonly claveAvisos = signal('');
  readonly codigoSegundoFactor = signal('');

  readonly tokenNormalizado = computed(() => (this.token().trim() ? tokenMercadoPagoDesde(this.token()) : null));
  readonly claveNormalizada = computed(() => (this.claveAvisos().trim() ? claveAvisosMercadoPagoDesde(this.claveAvisos()) : null));
  readonly pideCodigo = computed(() => this.tokenNormalizado() !== null || this.claveNormalizada() !== null);
  readonly puedeGuardar = computed(
    () =>
      this.editable &&
      !this.guardando() &&
      this.pideCodigo() &&
      (this.token().trim() === '' || this.tokenNormalizado() !== null) &&
      (this.claveAvisos().trim() === '' || this.claveNormalizada() !== null) &&
      codigoValido(this.codigoSegundoFactor()),
  );

  /** Por qué no se puede encender todavía (corto); vacío si se puede. */
  readonly razonApagada = computed(() => {
    const v = this.vista();
    if (!v || v.encendido) return '';
    if (!v.datos.tokenGuardado || !v.datos.claveAvisosGuardada) return 'Primero guarda la clave de acceso y la clave de los avisos.';
    if (v.ultimaPrueba?.ok !== true) return 'Se enciende después de una prueba buena.';
    return '';
  });

  ngOnInit(): void {
    if (!this.visible) return;
    this.servicio.vista<VistaConectorMercadoPago>('mercadopago').subscribe({
      next: v => this.aplicar(v),
      error: (e: unknown) => this.error.set(mensajeDe(e, 'No pudimos leer la conexión con Mercado Pago.')),
    });
  }

  guardar(): void {
    if (!this.puedeGuardar()) return;
    const cuerpo: Record<string, unknown> = { codigoSegundoFactor: this.codigoSegundoFactor() };
    if (this.tokenNormalizado()) cuerpo['accessToken'] = this.tokenNormalizado();
    if (this.claveNormalizada()) cuerpo['claveAvisos'] = this.claveNormalizada();
    this.token.set('');
    this.claveAvisos.set('');
    this.enviar(cuerpo, 'Datos de Mercado Pago guardados.', true);
  }

  cancelar(): void {
    this.token.set('');
    this.claveAvisos.set('');
    this.codigoSegundoFactor.set('');
    this.abierta.set(false);
  }

  cambiarEncendido(encendido: boolean): void {
    if (!this.editable || this.guardando()) return;
    if (encendido) return this.enviar({ encendido }, 'Cobros por Mercado Pago encendidos: los enlaces nuevos son reales.', false);
    confirmar(this.dialogo, {
      titulo: 'Apagar los cobros por Mercado Pago',
      mensaje: 'Los enlaces de pago nuevos vuelven a ser de prueba y no cobran nada de verdad hasta que los vuelvas a encender. Los cobros ya hechos no cambian.',
      textoConfirmar: 'Apagar',
      destructivo: true,
    }).subscribe(ok => {
      if (ok) this.enviar({ encendido: false }, 'Cobros por Mercado Pago apagados: los enlaces nuevos son de prueba.', false);
    });
  }

  desconectar(): void {
    if (!this.editable || this.guardando()) return;
    confirmar(this.dialogo, {
      titulo: 'Desconectar Mercado Pago',
      mensaje: 'Se borran la clave de acceso (Access Token) y la clave de los avisos, y los enlaces de pago vuelven a ser de prueba. Los cobros ya hechos no cambian.',
      textoConfirmar: 'Desconectar',
      destructivo: true,
    }).subscribe(ok => {
      if (ok) this.enviar({ accessToken: null, claveAvisos: null, encendido: false }, 'Mercado Pago quedó desconectado.', false);
    });
  }

  probar(): void {
    if (this.probando()) return;
    this.probando.set(true);
    this.servicio.probar<VistaConectorMercadoPago>('mercadopago').subscribe({
      next: v => {
        this.probando.set(false);
        this.aplicar(v);
      },
      error: (e: unknown) => {
        this.probando.set(false);
        this.notificador.error(e, 'No pudimos probar la conexión.');
      },
    });
  }

  copiar(texto: string): void {
    const ok = () => this.notificador.exito('La dirección quedó copiada.');
    const mal = () => this.notificador.error('No pudimos copiarla: selecciónala y cópiala a mano.');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(texto).then(ok, mal);
    else mal();
  }

  private enviar(cuerpo: Record<string, unknown>, exito: string, probarDespues: boolean): void {
    this.guardando.set(true);
    this.servicio.guardar<VistaConectorMercadoPago>('mercadopago', cuerpo).subscribe({
      next: v => {
        this.guardando.set(false);
        this.codigoSegundoFactor.set('');
        this.aplicar(v);
        this.notificador.exito(exito);
        if (probarDespues && v.datos.tokenGuardado) this.probar();
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar.');
      },
    });
  }

  private aplicar(v: VistaConectorMercadoPago): void {
    this.error.set(null);
    this.vista.set(v);
  }
}
