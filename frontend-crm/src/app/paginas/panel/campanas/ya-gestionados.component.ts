import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import {
  JUSTIFICACION_YA_GESTIONADO,
  type CandidatoYaGestionado,
  type EstadoYaGestionado,
  type ExportacionYaGestionado,
  type MarcaYaGestionado,
  type OrigenYaGestionado,
  type TipoPersonaYaGestionado,
  type VistaYaGestionado,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { PedirTextoDialogComponent } from '../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { YaGestionadosService } from './ya-gestionados.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { ZONA } from '../../../core/shared/utilidades/formato';

/**
 * E-P3X ·: la lista de exclusión «ya gestionado», como
 * pestaña de Campañas.
 *
 * Va en Campañas y no en Leads porque la lista sirve para decidir audiencias:
 * saca a la persona de las campañas de P5 y es el archivo que se lleva a la
 * plataforma de anuncios. La gestiona quien tiene Campañas.
 *
 * - La lista con filtro (estado, origen y tipo), página a página.
 * - «Revertir», con justificación (5–300), solo en las vigentes.
 * - «Marcar a mano»: se busca por teléfono (el servidor busca por el sello;
 *   el número no vuelve en la respuesta) y se marca con justificación.
 * «Descargar la lista» (antes «Exportar (hash)»): descarga el CSV tal cual llega (solo hashes) y enseña,
 *   plegado en «Detalles», su SHA-256, que queda registrado. El hash no se recalcula en el navegador:
 * el panel no usa la Web Crypto (`claves-api.test.ts`).
 */
@Component({
  selector: 'app-ya-gestionados',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule, MatInputModule, IconoComponent],
  templateUrl: './ya-gestionados.component.html',
  styleUrl: './ya-gestionados.component.scss',
})
export class YaGestionadosComponent implements OnInit {
  private servicio = inject(YaGestionadosService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  /** Marcar y sacar de la lista: `campana:administrar` (Gestión y Supervisión). */
  readonly puedeGestionar = puedeEscribir(this.sesion, 'campana:administrar');

  readonly vista = signal<VistaYaGestionado | null>(null);
  readonly items = signal<MarcaYaGestionado[]>([]);
  readonly cargando = signal(true);
  readonly fallo = signal(false);

  readonly estado = signal<EstadoYaGestionado | ''>('vigente');
  readonly origen = signal<OrigenYaGestionado | ''>('');
  readonly tipo = signal<TipoPersonaYaGestionado | ''>('');

  readonly telefono = signal('');
  readonly candidatos = signal<CandidatoYaGestionado[] | null>(null);
  readonly buscando = signal(false);

  readonly exportando = signal(false);
  readonly archivo = signal<ExportacionYaGestionado | null>(null);

  ngOnInit(): void {
    this.cargar();
  }

  /** Primera página con los filtros de ahora. */
  cargar(): void {
    this.cargando.set(true);
    this.servicio.listar({ estado: this.estado(), origen: this.origen(), tipo: this.tipo() }).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.items.set(vista.items);
        this.fallo.set(false);
        this.cargando.set(false);
      },
      error: () => {
        this.fallo.set(true);
        this.cargando.set(false);
      },
    });
  }

  /** La página siguiente, debajo de lo que ya se ve. */
  cargarMas(): void {
    const cursor = this.vista()?.siguienteCursor;
    if (!cursor) return;
    this.servicio.listar({ estado: this.estado(), origen: this.origen(), tipo: this.tipo(), cursor }).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.items.update(actuales => [...actuales, ...vista.items]);
      },
      error: (error: unknown) => this.notificador.error(error, 'No pudimos cargar más resultados. Vuelve a intentarlo.'),
    });
  }

  filtrarEstado(valor: string): void {
    this.estado.set(valor as EstadoYaGestionado | '');
    this.cargar();
  }

  filtrarOrigen(valor: string): void {
    this.origen.set(valor as OrigenYaGestionado | '');
    this.cargar();
  }

  filtrarTipo(valor: string): void {
    this.tipo.set(valor as TipoPersonaYaGestionado | '');
    this.cargar();
  }

  /** Sacar de la lista exige decir por qué. */
  revertir(marca: MarcaYaGestionado): void {
    const referencia = this.dialogo.open(PedirTextoDialogComponent, {
      data: {
        titulo: 'Quitar de «Ya atendidos»',
        etiqueta: 'Por qué sale de la lista',
        ayuda: 'Vuelve a poder recibir campañas y deja de salir en la descarga. Queda en la auditoría.',
        minimo: JUSTIFICACION_YA_GESTIONADO.minimo,
        maximo: JUSTIFICACION_YA_GESTIONADO.maximo,
        textoConfirmar: 'Revertir',
      },
      width: '32rem',
      maxWidth: '94vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe((justificacion: string | undefined) => {
      if (!justificacion) return;
      this.servicio.revertir(marca.id, justificacion).subscribe({
        next: () => {
          this.notificador.exito('Salió de la lista. Si no tiene otra exclusión, vuelve a poder recibir campañas.');
          this.cargar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /** Busca por teléfono a quién marcar a mano. */
  buscar(): void {
    const telefono = this.telefono().trim();
    if (!telefono) return;
    this.buscando.set(true);
    this.servicio.candidatos(telefono).subscribe({
      next: r => {
        this.candidatos.set(r.items);
        this.buscando.set(false);
      },
      error: (error: unknown) => {
        this.candidatos.set(null);
        this.buscando.set(false);
        this.notificador.error(error, 'No pudimos buscar ese teléfono. Vuelve a intentarlo.');
      },
    });
  }

  /** Marca a mano, con justificación. */
  marcar(candidato: CandidatoYaGestionado): void {
    const referencia = this.dialogo.open(PedirTextoDialogComponent, {
      data: {
        titulo: 'Marcar como ya atendido',
        etiqueta: 'Por qué la marcas',
        ayuda: 'Queda fuera de las campañas (con el marcado automático encendido) y sale en la descarga. Queda en la auditoría.',
        minimo: JUSTIFICACION_YA_GESTIONADO.minimo,
        maximo: JUSTIFICACION_YA_GESTIONADO.maximo,
        textoConfirmar: 'Marcar',
      },
      width: '32rem',
      maxWidth: '94vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe((justificacion: string | undefined) => {
      if (!justificacion) return;
      this.servicio.marcar({ tipo: candidato.tipo, id: candidato.id, justificacion }).subscribe({
        next: () => {
          this.notificador.exito('Quedó en «Ya atendidos».');
          this.candidatos.update(lista => (lista ?? []).map(c => (c.tipo === candidato.tipo && c.id === candidato.id ? { ...c, vigente: true } : c)));
          this.cargar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /** Descarga el CSV (solo hashes) tal cual y enseña su SHA-256. */
  exportar(): void {
    this.exportando.set(true);
    this.servicio.exportar().subscribe({
      next: archivo => {
        this.exportando.set(false);
        this.archivo.set(archivo);
        this.guardarArchivo(archivo);
        this.cargar();
      },
      error: (error: unknown) => {
        this.exportando.set(false);
        this.notificador.error(error, 'No pudimos descargar la lista. Vuelve a intentarlo.');
      },
    });
  }

  /** Guarda el contenido tal cual: el SHA-256 que dio el servidor es el de estos bytes. */
  guardarArchivo(archivo: ExportacionYaGestionado): void {
    const blob = new Blob([archivo.contenido], { type: archivo.tipoContenido });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = archivo.nombre;
    enlace.click();
    URL.revokeObjectURL(url);
  }

  persona(marca: { tipo: TipoPersonaYaGestionado; nombre: string | null }): string {
    return `${marca.nombre ?? 'Sin nombre'} (${marca.tipo === 'cliente' ? 'cliente' : 'lead'})`;
  }

  origenTexto(marca: MarcaYaGestionado): string {
    return marca.origen === 'automatico' ? 'Automático: primera respuesta de una asesora' : `A mano por ${marca.marcadaPor ?? 'una persona'}`;
  }

  fecha(iso: string): string {
    return new Date(iso).toLocaleString('es-CO', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: ZONA,
    });
  }

  numero(valor: number): string {
    return valor.toLocaleString('es-CO');
  }
}
