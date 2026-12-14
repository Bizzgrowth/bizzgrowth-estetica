import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { PedirTextoDialogComponent } from '../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { urlChatwoot } from '../../../core/shared/utilidades/chatwoot';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { EnvioCampanasService, type BajaCampanas, type PresupuestoCampanas, type VistaBajasCampanas } from './envio-campanas.service';
import { ZONA } from '../../../core/shared/utilidades/formato';

/**
 * dos prerrequisitos del envío de campañas, a la vista.
 *
 * **Límite de mensajes del mes**: solo avisa cerca del límite y
 * al llegar (el freno es del servidor).: sin dinero, tarifa, consumo
 *   ni porcentaje; sin límite configurado no dice nada.
 * **Bajas por WhatsApp**: quién pidió la baja escribiendo
 *   «BAJA», «STOP»… (solo el primer nombre), qué cuenta como baja, y
 *   «Levantar» con motivo para quien puede enviar campañas.
 */
@Component({
  selector: 'app-bajas-presupuesto',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './bajas-presupuesto.component.html',
  styleUrl: './bajas-presupuesto.component.scss',
})
export class BajasPresupuestoComponent implements OnInit {
  private servicio = inject(EnvioCampanasService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  readonly presupuesto = signal<PresupuestoCampanas | null>(null);
  /** QA (#18): la pantalla ya dice «Conectando con Chatwoot…» arriba; aquí no se repite. */
  readonly conectandoArriba = input(false);
  readonly bajas = signal<VistaBajasCampanas | null>(null);
  readonly falloBajas = signal(false);
  readonly verBajas = signal(false);
  /** filtro de la lista (activas es lo que importa), y el mensaje que se abrió de cada baja. */
  readonly filtro = signal<'activas' | 'sin-confirmar' | 'levantadas' | 'todas'>('activas');
  readonly mensajes = signal<Record<string, string | null>>({});
  readonly trabajando = signal<string | null>(null);
  readonly verLista = signal(false);
  /** Levantar una baja: quien administra las campañas (`campana:administrar`). */
  readonly puedeLevantar = puedeEscribir(this.sesion, 'campana:administrar');

  /** Las activas primero; dentro, las más recientes. */
  readonly ordenadas = computed(() => {
    const items = this.bajas()?.items ?? [];
    const filtro = this.filtro();
    const quedan = items.filter(b => {
      if (filtro === 'activas') return !b.levantada;
      if (filtro === 'sin-confirmar') return !b.levantada && !b.confirmada;
      if (filtro === 'levantadas') return Boolean(b.levantada);
      return true;
    });
    return [...quedan].sort((a, b) => Number(Boolean(a.levantada)) - Number(Boolean(b.levantada)));
  });

  readonly conteo = computed(() => {
    const items = this.bajas()?.items ?? [];
    return {
      activas: items.filter(b => !b.levantada).length,
      'sin-confirmar': items.filter(b => !b.levantada && !b.confirmada).length,
      levantadas: items.filter(b => b.levantada).length,
      todas: items.length,
    };
  });

  readonly filtros = [
    { clave: 'activas', nombre: 'Activas' },
    { clave: 'sin-confirmar', nombre: 'Sin confirmar' },
    { clave: 'levantadas', nombre: 'Deshechas' },
    { clave: 'todas', nombre: 'Todas' },
  ] as const;

  /** Enlace al chat en Chatwoot, o `null` si no se sabe la dirección o la cuenta. */
  enlace(baja: BajaCampanas): string | null {
    const base = urlChatwoot();
    const cuenta = this.bajas()?.cuentaChatwoot;
    if (!base || !cuenta) return null;
    return `${base}/app/accounts/${cuenta}/conversations/${baja.conversacion}`;
  }

  /** Lee el mensaje que disparó la baja (el CRM no lo guarda: lo pide a Chatwoot) y lo muestra debajo. */
  verMensaje(baja: BajaCampanas): void {
    if (baja.id in this.mensajes()) {
      this.mensajes.update(m => Object.fromEntries(Object.entries(m).filter(([id]) => id !== baja.id)));
      return;
    }
    this.trabajando.set(baja.id);
    this.servicio.mensajeDeBaja(baja.id).subscribe({
      next: r => {
        this.trabajando.set(null);
        this.mensajes.update(m => ({ ...m, [baja.id]: r.texto ?? (r.disponible ? '(mensaje sin texto)' : 'No pudimos cargar el mensaje: ábrelo en la conversación.') }));
      },
      error: () => {
        this.trabajando.set(null);
        this.mensajes.update(m => ({ ...m, [baja.id]: 'No pudimos cargar el mensaje: ábrelo en la conversación.' }));
      },
    });
  }

  /** La persona revisó el mensaje y confirma que es una baja de verdad. */
  confirmar(baja: BajaCampanas): void {
    this.trabajando.set(baja.id);
    this.servicio.confirmarBaja(baja.id).subscribe({
      next: () => {
        this.trabajando.set(null);
        this.notificador.exito('Baja confirmada.');
        this.cargar();
      },
      error: (error: unknown) => {
        this.trabajando.set(null);
        this.notificador.error(error);
      },
    });
  }

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.servicio.presupuesto().subscribe({
      next: valor => this.presupuesto.set(valor),
      error: () => this.presupuesto.set(null),
    });
    this.servicio.bajas().subscribe({
      next: valor => {
        this.bajas.set(valor);
        this.falloBajas.set(false);
      },
      error: () => {
        this.bajas.set(null);
        this.falloBajas.set(true);
      },
    });
  }

  /** qué escribió, en palabras (la descripción de la regla); el id interno de la regla no se enseña. */
  motivoBaja(baja: BajaCampanas): string {
    const regla = this.bajas()?.lista.reglas.find(r => r.id === baja.regla);
    return regla ? `escribió ${regla.descripcion}` : 'escribió que no quiere recibir mensajes';
  }

  personas(baja: BajaCampanas): string {
    if (baja.personas.length === 0) return 'Aún no está en el CRM (quedará fuera de las campañas cuando llegue)';
    return baja.personas.map(p => `${p.nombre ?? 'Sin nombre'} (${p.tipo === 'cliente' ? 'cliente' : 'lead'})`).join(', ');
  }

  fecha(iso: string): string {
    return new Date(iso).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: ZONA });
  }

  /** Levantar una baja exige decir por qué (5–300): un falso positivo o el cliente que pidió volver. */
  levantar(baja: BajaCampanas): void {
    const referencia = this.dialogo.open(PedirTextoDialogComponent, {
      data: {
        titulo: 'Deshacer la baja',
        etiqueta: 'Por qué se deshace',
        ayuda: 'Ese teléfono vuelve a poder recibir campañas. Queda en la auditoría.',
        minimo: 5,
        maximo: 300,
        textoConfirmar: 'Deshacer la baja',
      },
      width: '32rem',
      maxWidth: '94vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe((motivo: string | undefined) => {
      if (!motivo) return;
      this.servicio.levantarBaja(baja.id, motivo).subscribe({
        next: () => {
          this.notificador.exito('Baja deshecha. Si ese teléfono no tiene otra baja ni otra exclusión, vuelve a poder recibir campañas.');
          this.cargar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }
}
