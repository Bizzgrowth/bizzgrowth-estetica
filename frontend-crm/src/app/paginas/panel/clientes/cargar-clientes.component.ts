import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import {
  MAXIMO_CARACTERES_CARGA_CLIENTES,
  MAXIMO_FILAS_CARGA_CLIENTES,
  MOTIVOS_ERROR_CARGA_CLIENTES,
  NOMBRE_COLUMNA_CARGA_CLIENTES,
  type CargaClientesVista,
  type MotivoErrorCargaClientes,
  type OpcionLeadsCargaClientes,
  type ResumenCargaClientes,
} from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ErrorArchivoLista, textoDeArchivoLista } from '../campanas/leer-xlsx';
import { CargaClientesService } from './carga-clientes.service';
import { ArchivoComponent } from '../../../core/shared/components/archivo/archivo.component';

/** Cada cuánto se pide el avance mientras una carga está en curso. */
export const CADA_MS_AVANCE_CLIENTES = 2_000;

/** `true` al cerrar si alguna carga terminó o se puso en marcha (la lista de Clientes cambió). */
export type ResultadoCargarClientes = boolean;

/**
 * «Clientes › Cargar clientes»: la base del negocio (un listado de las asesoras o una exportación
 * de otro sistema, en Excel o CSV) entra sin digitar.
 *
 * 1. Se elige el archivo (el Excel se lee en el navegador con el mismo lector de las campañas, `leer-xlsx.ts`) y se
 *    revisa: el servidor dice cuántos son nuevos, cuántos ya son clientes (se completa lo que les falta), cuántos hoy
 *    son leads, cuántos se repiten y cuáles tienen error (línea y motivo; nunca el dato).
 * 2. Se carga: corre en segundo plano y aquí se ve el avance; se puede cancelar (lo ya cargado se queda).
 * Las reglas (qué celular vale, cómo se deduplica) viven en el servidor.
 */
@Component({
  selector: 'app-cargar-clientes',
  standalone: true,
  imports: [ArchivoComponent, FormsModule, MatButtonModule, MatDialogModule, MatProgressBarModule, IconoComponent],
  template: `
    <h2 mat-dialog-title>Cargar clientes</h2>

    <mat-dialog-content class="carga">
      @if (actual(); as c) {
        <section class="avance" data-prueba="avance" aria-live="polite">
          <p class="avance__titulo"><strong>{{ c.nombre }}</strong> · {{ nombreEstado[c.estado] }}</p>
          <mat-progress-bar mode="determinate" [value]="c.avance" />
          <p class="avance__cifras">
            {{ c.procesadas.toLocaleString('es-CO') }} de {{ c.total.toLocaleString('es-CO') }} filas ({{ c.avance }} %)
          </p>
          <ul class="cifras" data-prueba="cifras-carga">
            <li>Clientes nuevos: {{ c.creados.toLocaleString('es-CO') }}</li>
            <li>Ya eran clientes y se completaron: {{ c.completados.toLocaleString('es-CO') }}</li>
            <li>Ya eran clientes, sin nada que completar: {{ c.sinCambios.toLocaleString('es-CO') }}</li>
            <li>Eran leads y pasaron a cliente: {{ c.leadsPasados.toLocaleString('es-CO') }}</li>
            <li>No se cargaron (repetidas o dejadas como lead): {{ c.omitidas.toLocaleString('es-CO') }}</li>
            <li>Con error: {{ c.conError.toLocaleString('es-CO') }}</li>
          </ul>
          @if (c.estado === 'en_curso') {
            <button matButton="outlined" type="button" data-accion="cancelar-carga" (click)="cancelar(c)">Cancelar la carga</button>
          } @else {
            <button matButton type="button" data-accion="otra-carga" (click)="otra()">Cargar otro archivo</button>
          }
        </section>
      } @else {
        <p class="ayuda">
          Sube el listado de las asesoras o la exportación de otro sistema (Excel o CSV). La primera fila tiene que traer los
          nombres de las columnas: «Nombres», «Apellidos» (o «Primer apellido» y «Segundo apellido») y «Celular»; si las
          tiene, también «Tipo de documento», «Documento», «Correo», «Fecha de nacimiento», «Sexo» y «Dirección».
        </p>

        <label class="campo">
          <span class="campo__etiqueta">Nombre de la carga</span>
          <input class="campo__control" name="nombre" maxlength="120" [(ngModel)]="nombre" placeholder="Por ejemplo: Clientes noviembre" />
        </label>

        <div class="campo">
          <span class="campo__etiqueta" id="cp-archivo-etiqueta">Archivo</span>
          <app-archivo texto="Elegir la lista">
            <input type="file" accept=".xlsx,.csv,.txt" data-prueba="archivo" aria-labelledby="cp-archivo-etiqueta" (change)="elegirArchivo($event)" />
          </app-archivo>
        </div>

        <!-- quien viene en la lista del negocio y hoy es lead pasa a
             cliente solo; ya no se elige. La API conserva «dejar» para quien la llame a mano. -->
        <p class="campo__ayuda" data-prueba="leads-pasan">Si alguien de la lista hoy es un lead, pasa a cliente y sale del tablero de leads.</p>

        @if (error()) {
          <p class="aviso aviso--error" role="alert" data-prueba="error-carga">
            <app-icono nombre="alerta" [tamanoIcono]="18" /><span>{{ error() }}</span>
          </p>
        }
        @if (revisando()) {
          <p role="status">Revisando el archivo…</p>
        }

        @if (resumen(); as r) {
          <section class="resumen" data-prueba="resumen">
            <p><strong>{{ r.filas.toLocaleString('es-CO') }}</strong> filas · columnas reconocidas: {{ columnas(r) }}</p>
            <ul class="cifras">
              <li data-prueba="nuevos">Clientes nuevos: <strong>{{ r.nuevos.toLocaleString('es-CO') }}</strong></li>
              <li data-prueba="existentes">Ya son clientes (se completa lo que les falte): <strong>{{ r.existentes.toLocaleString('es-CO') }}</strong></li>
              <li data-prueba="leads">Hoy son leads: <strong>{{ r.leads.toLocaleString('es-CO') }}</strong></li>
              <li>Repetidas en el archivo (se cargan una vez): <strong>{{ r.repetidas.toLocaleString('es-CO') }}</strong></li>
              <li data-prueba="con-error">Con error (no se cargan): <strong>{{ r.conError.toLocaleString('es-CO') }}</strong></li>
            </ul>
            @if (r.sinTipoDocumento) {
              <p class="nota">{{ r.sinTipoDocumento.toLocaleString('es-CO') }} documentos sin tipo se toman como cédula.</p>
            }
            @if (r.documentoDescartado) {
              <p class="nota">{{ r.documentoDescartado.toLocaleString('es-CO') }} se cargan sin documento porque el que traen no es válido; se completa después.</p>
            }
            @for (aviso of r.avisos; track aviso) {
              <p class="aviso" data-prueba="aviso-resumen"><app-icono nombre="alerta" [tamanoIcono]="18" /><span>{{ aviso }}</span></p>
            }
            @if (r.errores.length) {
              <details class="errores" data-prueba="errores">
                <summary>Ver las filas con error</summary>
                <ul>
                  @for (e of r.errores; track e.linea) {
                    <li>Fila {{ e.linea }}: {{ motivo(e.motivo) }}</li>
                  }
                  @if (r.conError > r.errores.length) {
                    <li>… y {{ (r.conError - r.errores.length).toLocaleString('es-CO') }} más.</li>
                  }
                </ul>
              </details>
            }
          </section>
        }
      }

      @if (recientes().length) {
        <section class="recientes" data-prueba="recientes">
          <h3>Cargas recientes</h3>
          <ul>
            @for (c of recientes(); track c.id) {
              <li>{{ c.nombre }} · {{ nombreEstado[c.estado] }} · {{ c.creados.toLocaleString('es-CO') }} nuevos, {{ c.completados.toLocaleString('es-CO') }} completados</li>
            }
          </ul>
        </section>
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cerrar()">Cerrar</button>
      @if (!actual()) {
        <button matButton="filled" type="button" data-accion="cargar" [disabled]="!puedeCargar() || iniciando()" (click)="cargar()">
          Cargar {{ aCargar().toLocaleString('es-CO') }} clientes
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: [
    `
      .carga {
        display: grid;
        gap: var(--crm-e3);
      }
      .ayuda,
      .nota {
        margin: 0;
        color: var(--crm-texto-suave);
        font-size: 0.875rem;
      }
      .campo {
        display: grid;
        gap: var(--crm-e1);
        border: 0;
        padding: 0;
        margin: 0;
      }
      .campo__etiqueta {
        font-weight: 600;
      }
      .opciones label {
        display: flex;
        gap: var(--crm-e2);
        align-items: center;
      }
      .aviso {
        display: flex;
        gap: var(--crm-e2);
        align-items: center;
        margin: 0;
        padding: var(--crm-e2) var(--crm-e3);
        background-color: var(--crm-acento-tenue);
        border-radius: var(--crm-radio-m);
      }
      .aviso--error {
        background-color: var(--crm-aviso-error-fondo);
        color: var(--crm-aviso-error-texto);
      }
      .cifras {
        margin: 0;
        padding-left: var(--crm-e4);
      }
      .avance {
        display: grid;
        gap: var(--crm-e2);
      }
      .avance__titulo,
      .avance__cifras {
        margin: 0;
      }
      .recientes h3 {
        margin: 0 0 var(--crm-e1);
        font-size: 0.95rem;
      }
      .recientes ul {
        margin: 0;
        padding-left: var(--crm-e4);
        font-size: 0.875rem;
      }
    `,
  ],
})
export class CargarClientesComponent implements OnInit {
  private servicio = inject(CargaClientesService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<CargarClientesComponent, ResultadoCargarClientes>);
  private dialogo = inject(MatDialog);
  private destruir = inject(DestroyRef);
  private sondeo: ReturnType<typeof setInterval> | null = null;
  private cambio = false;

  readonly nombreEstado: Record<CargaClientesVista['estado'], string> = { en_curso: 'Cargando', terminada: 'Terminada', cancelada: 'Cancelada' };

  nombre = '';
  leads: OpcionLeadsCargaClientes = 'pasar';
  readonly contenido = signal<string | null>(null);
  readonly resumen = signal<ResumenCargaClientes | null>(null);
  readonly error = signal<string | null>(null);
  readonly revisando = signal(false);
  readonly iniciando = signal(false);
  readonly actual = signal<CargaClientesVista | null>(null);
  readonly recientes = signal<CargaClientesVista[]>([]);

  ngOnInit(): void {
    this.destruir.onDestroy(() => this.pararSondeo());
    this.servicio.listar().subscribe({
      next: lista => {
        const enCurso = lista.find(c => c.estado === 'en_curso') ?? null;
        this.recientes.set(lista.filter(c => c.id !== enCurso?.id));
        if (enCurso) this.seguir(enCurso);
      },
      error: () => undefined,
    });
  }

  async elegirArchivo(evento: Event): Promise<void> {
    await this.revisarArchivo((evento.target as HTMLInputElement).files?.[0] ?? null);
  }

  async revisarArchivo(archivo: Blob & { name?: string } | null): Promise<void> {
    this.resumen.set(null);
    this.contenido.set(null);
    this.error.set(null);
    if (!archivo) return;
    if (!this.nombre.trim() && archivo.name) this.nombre = archivo.name.replace(/\.[^.]+$/, '').slice(0, 120);
    let contenido: string;
    try {
      contenido = await textoDeArchivoLista(archivo);
    } catch (error) {
      this.error.set(error instanceof ErrorArchivoLista ? error.message : 'No pudimos leer el archivo. Guárdalo como Excel (.xlsx) o como CSV e inténtalo otra vez.');
      return;
    }
    if (contenido.length > MAXIMO_CARACTERES_CARGA_CLIENTES) {
      this.error.set(`El archivo es demasiado grande: hasta ${MAXIMO_FILAS_CARGA_CLIENTES.toLocaleString('es-CO')} clientes. Pártelo en dos.`);
      return;
    }
    this.contenido.set(contenido);
    this.revisando.set(true);
    this.servicio.revisar(contenido).subscribe({
      next: r => {
        this.revisando.set(false);
        this.resumen.set(r);
      },
      error: (e: unknown) => {
        this.revisando.set(false);
        this.error.set(mensajeDe(e, 'No pudimos revisar el archivo. Vuelve a intentarlo.'));
      },
    });
  }

  columnas(r: ResumenCargaClientes): string {
    return r.columnas.map(c => NOMBRE_COLUMNA_CARGA_CLIENTES[c]).join(', ') || 'ninguna';
  }

  motivo(m: MotivoErrorCargaClientes): string {
    return MOTIVOS_ERROR_CARGA_CLIENTES[m] ?? 'No se puede cargar.';
  }

  /** Las filas que se cargarían con la opción elegida para los leads. */
  aCargar(): number {
    const r = this.resumen();
    if (!r) return 0;
    return r.nuevos + r.existentes + (this.leads === 'pasar' ? r.leads : 0);
  }

  puedeCargar(): boolean {
    return Boolean(this.contenido() && this.resumen() && this.aCargar() > 0 && this.nombre.trim().length >= 3);
  }

  cargar(): void {
    const contenido = this.contenido();
    if (!this.puedeCargar() || !contenido) {
      if (this.nombre.trim().length < 3) this.error.set('Ponle un nombre a la carga (mínimo 3 letras).');
      return;
    }
    this.iniciando.set(true);
    this.servicio.iniciar({ nombre: this.nombre.trim(), contenido, leads: this.leads }).subscribe({
      next: carga => {
        this.iniciando.set(false);
        this.cambio = true;
        this.resumen.set(null);
        this.contenido.set(null);
        this.seguir(carga);
      },
      error: (e: unknown) => {
        this.iniciando.set(false);
        this.error.set(mensajeDe(e, 'No pudimos empezar la carga. Vuelve a intentarlo.'));
      },
    });
  }

  /** Muestra la carga y, si sigue en curso, pide su avance cada {@link CADA_MS_AVANCE_CLIENTES}. */
  private seguir(carga: CargaClientesVista): void {
    this.actual.set(carga);
    if (carga.estado !== 'en_curso') return this.pararSondeo();
    if (this.sondeo) return;
    this.sondeo = setInterval(() => {
      const id = this.actual()?.id;
      if (!id) return this.pararSondeo();
      this.servicio.detalle(id).subscribe({
        next: c => {
          this.actual.set(c);
          if (c.estado !== 'en_curso') {
            this.pararSondeo();
            this.cambio = true;
            if (c.estado === 'terminada') this.notificador.exito(`Carga «${c.nombre}» terminada: ${c.creados.toLocaleString('es-CO')} clientes nuevos.`);
          }
        },
        error: () => undefined,
      });
    }, CADA_MS_AVANCE_CLIENTES);
  }

  private pararSondeo(): void {
    if (this.sondeo) clearInterval(this.sondeo);
    this.sondeo = null;
  }

  /** Pide confirmación: lo que falta no se carga y no se puede reanudar. */
  cancelar(carga: CargaClientesVista): void {
    confirmar(this.dialogo, {
      titulo: 'Cancelar la carga',
      mensaje: 'Las filas que faltan no se cargan y la carga no se puede reanudar: para cargarlas hay que subir el archivo otra vez. Los clientes ya cargados se quedan.',
      detalle: `${carga.nombre} · ${carga.procesadas.toLocaleString('es-CO')} de ${carga.total.toLocaleString('es-CO')} filas`,
      textoConfirmar: 'Cancelar la carga',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.cancelarConfirmada(carga);
    });
  }

  private cancelarConfirmada(carga: CargaClientesVista): void {
    this.servicio.cancelar(carga.id).subscribe({
      next: c => {
        this.pararSondeo();
        this.actual.set(c);
        this.cambio = true;
      },
      error: (e: unknown) => this.notificador.error(e),
    });
  }

  /** Tras una carga terminada o cancelada, volver a elegir archivo. */
  otra(): void {
    const c = this.actual();
    if (c) this.recientes.set([c, ...this.recientes().filter(x => x.id !== c.id)]);
    this.actual.set(null);
    this.nombre = '';
    this.error.set(null);
  }

  cerrar(): void {
    this.referencia.close(this.cambio);
  }
}

/** El mensaje del servidor (y sus detalles por campo), o uno por defecto. */
function mensajeDe(error: unknown, porDefecto: string): string {
  if (typeof error === 'object' && error !== null && 'mensaje' in error) {
    const detalles =
      'detalles' in error && Array.isArray(error.detalles)
        ? (error.detalles as { mensaje?: string }[]).map(d => d.mensaje).filter((m): m is string => Boolean(m))
        : [];
    return [String(error.mensaje), ...detalles].join(' ');
  }
  return porDefecto;
}
