import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import type { MatrizDocumental, ProgresoLecturaTexto, ResultadoAlarmasDocumentales } from '@bizzgrowth-crm/contratos';
import { PestanasModuloComponent } from '../../../core/shared/components/pestanas-modulo/pestanas-modulo.component';
import { pestanasDocumentos } from './pestanas-documentos';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { LecturaAsistenteComponent } from './lectura-asistente.component';
import { EnvioChatConfigComponent } from './envio-chat-config.component';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';

/** Cada cuánto se pregunta el progreso mientras haya documentos en la cola de lectura. */
export const CADA_PROGRESO_MS = 3000;

/**
 * La pestaña «Configuración» de Documentos (`/panel/documentos/configuracion`, `documento:administrar`): qué categorías ve y
 * descarga cada rol (la matriz rol ↔ categoría), correr ahora las alarmas de vencimiento y leer el texto de los PDF y
 * Word ya subidos, con su progreso, y lo que lee el asistente de cada categoría (cambiar contratos y nómina, solo
 * Dirección). Es la pestaña «Configuración» del módulo «Documentos». La API exige el mismo permiso.
 */
@Component({
  selector: 'app-configuracion-documental',
  standalone: true,
  imports: [MatButtonModule, PestanasModuloComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, LecturaAsistenteComponent, EnvioChatConfigComponent, InterruptoresComponent],
  templateUrl: './configuracion-documental.component.html',
  styleUrl: './documentos.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfiguracionDocumentalComponent implements OnInit {
  private servicio = inject(DocumentalService);
  private notificador = inject(NotificadorService);
  private almacen = inject(AlmacenDatos);
  private destruir = inject(DestroyRef);
  private sesion = inject(SesionService);
  /** «Documentos» y «Configuración» (esta pantalla, con `documento:administrar`). */
  readonly pestanas = pestanasDocumentos(p => this.sesion.puede(p));
  private reloj: ReturnType<typeof setTimeout> | null = null;

  readonly ejecutando = signal(false);
  readonly resultadoAlarmas = signal<ResultadoAlarmasDocumentales | null>(null);

  readonly matriz = signal<MatrizDocumental | null>(null);
  readonly borradorMatriz = signal<ReadonlySet<string>>(new Set());
  readonly guardandoMatriz = signal(false);
  readonly falloMatriz = signal<string | null>(null);
  readonly matrizCambiada = computed(() => {
    const m = this.matriz();
    if (!m) return false;
    const original = new Set(m.asignaciones.map(a => `${a.rol}|${a.categoria}`));
    const borrador = this.borradorMatriz();
    return original.size !== borrador.size || [...borrador].some(par => !original.has(par));
  });

  readonly progresoTexto = signal<ProgresoLecturaTexto | null>(null);
  readonly falloProgreso = signal<string | null>(null);
  readonly pidiendoLectura = signal(false);
  /** Hay algo que mandar a leer: PDF o Word sin leer o que fallaron, y nada en la cola. */
  readonly hayPorLeer = computed(() => {
    const p = this.progresoTexto();
    return !!p && p.enCola === 0 && p.sinLeer + p.errores > 0;
  });

  ngOnInit(): void {
    this.cargarMatriz();
    this.consultarProgreso();
    this.destruir.onDestroy(() => {
      if (this.reloj) clearTimeout(this.reloj);
    });
  }

  /** Lee el progreso y, mientras haya cola, vuelve a mirar cada {@link CADA_PROGRESO_MS}. */
  consultarProgreso(): void {
    if (this.reloj) clearTimeout(this.reloj);
    this.reloj = null;
    this.servicio.progresoTexto().subscribe({
      next: progreso => {
        const habiaCola = (this.progresoTexto()?.enCola ?? 0) > 0;
        this.falloProgreso.set(null);
        this.progresoTexto.set(progreso);
        if (progreso.enCola > 0) this.reloj = setTimeout(() => this.consultarProgreso(), CADA_PROGRESO_MS);
        // Terminó la cola: los listados de Documentos ya traen el texto nuevo.
        else if (habiaCola) this.almacen.invalidar('documentos');
      },
      error: (error: unknown) => this.falloProgreso.set(esErrorApi(error) ? error.mensaje : 'No pudimos leer el progreso.'),
    });
  }

  leerTexto(): void {
    if (this.pidiendoLectura()) return;
    this.pidiendoLectura.set(true);
    this.servicio.leerTexto().subscribe({
      next: resultado => {
        this.pidiendoLectura.set(false);
        this.progresoTexto.set(resultado.progreso);
        this.notificador.exito(
          resultado.pedidos === 1 ? 'Leyendo el texto de 1 documento.' : `Leyendo el texto de ${resultado.pedidos} documentos.`,
        );
        this.consultarProgreso();
      },
      error: (error: unknown) => {
        this.pidiendoLectura.set(false);
        this.notificador.error(error, 'No pudimos pedir la lectura.');
      },
    });
  }

  ejecutarAlarmas(): void {
    if (this.ejecutando()) return;
    this.ejecutando.set(true);
    this.servicio.ejecutarAlarmas().subscribe({
      next: resultado => {
        this.ejecutando.set(false);
        this.resultadoAlarmas.set(resultado);
        this.almacen.invalidar('documentos:vencimientos');
      },
      error: (error: unknown) => {
        this.ejecutando.set(false);
        this.notificador.error(error, 'No pudimos correr las alarmas.');
      },
    });
  }

  cargarMatriz(): void {
    this.falloMatriz.set(null);
    this.servicio.matriz().subscribe({
      next: matriz => {
        this.matriz.set(matriz);
        this.borradorMatriz.set(new Set(matriz.asignaciones.map(a => `${a.rol}|${a.categoria}`)));
      },
      error: (error: unknown) => this.falloMatriz.set(esErrorApi(error) ? error.mensaje : 'No pudimos leer el acceso por rol.'),
    });
  }

  tieneAcceso(rol: string, categoria: string): boolean {
    return this.borradorMatriz().has(`${rol}|${categoria}`);
  }

  alternarAcceso(rol: string, categoria: string, evento: Event): void {
    const siguiente = new Set(this.borradorMatriz());
    const par = `${rol}|${categoria}`;
    if ((evento.target as HTMLInputElement).checked) siguiente.add(par);
    else siguiente.delete(par);
    this.borradorMatriz.set(siguiente);
  }

  guardarMatriz(): void {
    if (this.guardandoMatriz() || !this.matrizCambiada()) return;
    const asignaciones = [...this.borradorMatriz()].map(par => {
      const [rol, categoria] = par.split('|');
      return { rol: rol!, categoria: categoria! };
    });
    this.guardandoMatriz.set(true);
    this.servicio.fijarMatriz(asignaciones).subscribe({
      next: matriz => {
        this.guardandoMatriz.set(false);
        this.matriz.set(matriz);
        this.borradorMatriz.set(new Set(matriz.asignaciones.map(a => `${a.rol}|${a.categoria}`)));
        this.notificador.exito('Acceso por rol guardado.');
        // Las categorías permitidas salen del catálogo: cambian con la matriz.
        this.almacen.invalidar('documentos:catalogo');
      },
      error: (error: unknown) => {
        this.guardandoMatriz.set(false);
        this.notificador.error(error, 'No pudimos guardar el acceso por rol.');
      },
    });
  }
}
