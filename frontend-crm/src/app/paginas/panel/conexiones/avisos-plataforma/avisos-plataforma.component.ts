import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import {
  MAX_DESTINATARIOS_AVISOS,
  PERMISO_CONEXIONES,
  correoAvisoDesde,
  type EstadoConector,
  type GrupoAvisos,
  type VistaAvisosPlataforma,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { ConectoresService } from '../conectores.service';
import { FilaConectorComponent } from '../fila-conector/fila-conector.component';
import { confirmar, esNoEncontrado, mensajeDe } from '../utilidades';

export const RESUMEN_AVISOS = 'Correos que reciben los avisos cuando algo de la plataforma falla: respaldos, espacio en disco, el CRM o la IA sin responder.';

/** Lo que cambia entre las dos listas: el nombre, la frase de qué es y qué pasa si queda vacía. */
export const TEXTOS_AVISOS: Readonly<Record<GrupoAvisos, { titulo: string; resumen: string; nadie: string; idCampo: string }>> = {
  plataforma: {
    titulo: 'Avisos de la plataforma',
    resumen: RESUMEN_AVISOS,
    nadie: 'nadie recibirá los avisos cuando algo de la plataforma falle',
    idCampo: 'ap-nuevo',
  },
  marketing: {
    titulo: 'Avisos de marketing',
    resumen: 'Correos que reciben un aviso, con el motivo, cuando alguien apaga el envío de citas a Meta (de todo el negocio o de una línea).',
    nadie: 'nadie recibirá el aviso cuando se apague el envío a Meta',
    idCampo: 'ap-nuevo-marketing',
  },
};

/**
 * Las listas de correos de «Conexiones», en el grupo de la copia externa. `grupo`:
 *  · `plataforma` (162): a quién le llegan los correos del monitoreo del servidor cuando algo falla;
 *  · `marketing` (168): a quién le llega el aviso, con el motivo, cuando alguien apaga el envío a Meta.
 * Las dos con la misma forma y las mismas reglas.
 *
 * Siempre a la vista: los correos como fichas (con «Quitar» si se puede editar), cuántos (en la cabecera), cuándo y
 * quién la cambió y, con la lista vacía, un aviso de que nadie recibirá los avisos. Para editar: un campo para agregar (Enter o
 * «Agregar»), «Guardar» y «Cancelar». Se valida como la API (`leerDestinatariosAvisos`): forma de correo, minúsculas,
 * sin repetidos, como mucho 10. Guardar la lista vacía pide confirmación.
 *
 * Permiso: el del módulo «Conexiones» (`conexiones:administrar`), como su API; sin él, la fila no se dibuja. Con una
 * sesión de solo lectura se ve sin poder editar. Si la ruta no existe en el servidor (404), «Sin conectar».
 */
@Component({
  selector: 'app-avisos-plataforma',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, IconoComponent, FilaConectorComponent],
  templateUrl: './avisos-plataforma.component.html',
  styleUrl: './avisos-plataforma.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AvisosPlataformaComponent implements OnInit {
  private servicio = inject(ConectoresService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);

  readonly visible = this.sesion.puede(PERMISO_CONEXIONES);
  readonly editable = puedeEscribir(this.sesion, PERMISO_CONEXIONES);
  readonly grupo = input<GrupoAvisos>('plataforma');
  readonly textos = computed(() => TEXTOS_AVISOS[this.grupo()]);

  readonly vista = signal<VistaAvisosPlataforma | null>(null);
  readonly sinServidor = signal(false);
  readonly error = signal<string | null>(null);
  readonly guardando = signal(false);

  /** La lista que se está editando (la guardada hasta que se toque). */
  readonly lista = signal<string[]>([]);
  readonly nuevo = signal('');
  readonly errorNuevo = signal('');

  readonly maximo = computed(() => this.vista()?.maximo ?? MAX_DESTINATARIOS_AVISOS);
  readonly lleno = computed(() => this.lista().length >= this.maximo());
  readonly cambiada = computed(() => {
    const guardada = this.vista()?.destinatarios ?? [];
    const actual = this.lista();
    return guardada.length !== actual.length || guardada.some((c, i) => c !== actual[i]);
  });
  readonly puedeGuardar = computed(() => this.editable && !this.guardando() && (this.cambiada() || this.pendienteValido() !== null));

  readonly estado = computed<EstadoConector | null>(() => {
    if (this.sinServidor()) return 'pendiente';
    const v = this.vista();
    if (!v) return null;
    return v.destinatarios.length > 0 ? 'conectado' : 'falta';
  });

  readonly uso = computed(() => {
    const v = this.vista();
    if (!v || this.sinServidor()) return '';
    return cuantos(v.destinatarios.length);
  });

  /** Cuándo y quién la cambió («Cambiada, 10:30 por …»), o que nunca se ha guardado desde aquí. Cuántos va en la cabecera. */
  readonly textoEstado = computed(() => {
    const v = this.vista();
    if (!v) return '';
    if (!v.actualizadoEn) return 'Sin cambios guardados desde aquí.';
    const quien = v.actualizadoPor ? ` por ${v.actualizadoPor}` : '';
    return `Cambiada el ${fechaHoraNegocio(v.actualizadoEn)}${quien}.`;
  });

  ngOnInit(): void {
    if (!this.visible) return;
    this.servicio.vistaAvisosPlataforma(this.grupo()).subscribe({
      next: v => this.aplicar(v),
      error: (e: unknown) => {
        if (esNoEncontrado(e)) this.sinServidor.set(true);
        else this.error.set(mensajeDe(e, 'No pudimos leer la lista de correos de los avisos.'));
      },
    });
  }

  escribir(valor: string): void {
    this.nuevo.set(valor);
    this.errorNuevo.set('');
  }

  /** Agrega lo escrito en el campo; si no vale, dice por qué y no agrega. */
  agregar(): boolean {
    if (!this.editable) return false;
    const texto = this.nuevo().trim();
    if (!texto) return false;
    const correo = correoAvisoDesde(texto);
    if (!correo) {
      this.errorNuevo.set('Eso no parece un correo. Debe verse como nombre@dominio.com.');
      return false;
    }
    if (this.lista().includes(correo)) {
      this.errorNuevo.set('Ese correo ya está en la lista.');
      return false;
    }
    if (this.lleno()) {
      this.errorNuevo.set(`Caben como mucho ${this.maximo()} correos.`);
      return false;
    }
    this.lista.update(l => [...l, correo]);
    this.nuevo.set('');
    this.errorNuevo.set('');
    return true;
  }

  quitar(correo: string): void {
    if (!this.editable || this.guardando()) return;
    this.lista.update(l => l.filter(c => c !== correo));
  }

  cancelar(): void {
    const v = this.vista();
    if (v) this.aplicar(v);
  }

  guardar(): void {
    if (!this.puedeGuardar()) return;
    // Lo escrito en el campo y no agregado todavía también se guarda (si vale).
    if (this.nuevo().trim() && !this.agregar()) return;
    const destinatarios = [...this.lista()];
    if (destinatarios.length === 0) {
      confirmar(this.dialogo, {
        titulo: 'Guardar sin correos',
        mensaje: `Si la lista queda vacía, ${this.textos().nadie}.`,
        textoConfirmar: 'Guardar sin correos',
        destructivo: true,
      }).subscribe(ok => {
        if (ok) this.enviar(destinatarios);
      });
      return;
    }
    this.enviar(destinatarios);
  }

  private enviar(destinatarios: string[]): void {
    this.guardando.set(true);
    this.servicio.guardarAvisosPlataforma({ destinatarios }, this.grupo()).subscribe({
      next: v => {
        this.guardando.set(false);
        this.aplicar(v);
        this.notificador.exito(v.destinatarios.length ? 'Lista de correos guardada.' : `Lista guardada vacía: ${this.textos().nadie}.`);
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar la lista de correos.');
      },
    });
  }

  private aplicar(v: VistaAvisosPlataforma): void {
    this.error.set(null);
    this.sinServidor.set(false);
    this.vista.set(v);
    this.lista.set([...v.destinatarios]);
    this.nuevo.set('');
    this.errorNuevo.set('');
  }

  /** Lo escrito en el campo, si es un correo nuevo que cabe; null si no. */
  private pendienteValido(): string | null {
    const correo = correoAvisoDesde(this.nuevo());
    return correo && !this.lista().includes(correo) && !this.lleno() ? correo : null;
  }
}

function cuantos(n: number): string {
  return n === 0 ? 'Sin correos' : n === 1 ? '1 correo' : `${n} correos`;
}
