import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { catchError, throwError } from 'rxjs';
import { NOMBRE_CATEGORIA_CORRECCION_IA } from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi, type ErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { RespuestasIaService, type ConsultaInformeIa } from './respuestas-ia.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const NOMBRE_MES = new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** «octubre de 2026» a partir de «2026-10». */
export function nombreMes(mes: string): string {
  if (!MES.test(mes)) return mes;
  const [anio, numero] = mes.split('-').map(Number) as [number, number];
  return NOMBRE_MES.format(new Date(Date.UTC(anio, numero - 1, 15)));
}

/** «45 min», «2 h 15 min», «3 d 4 h»; «—» si no hay atendidas. */
export function duracion(minutos: number | null): string {
  if (minutos === null) return '—';
  if (minutos < 60) return `${minutos} min`;
  if (minutos < 24 * 60) {
    const resto = minutos % 60;
    return `${Math.floor(minutos / 60)} h${resto ? ` ${resto} min` : ''}`;
  }
  const horas = Math.floor((minutos % (24 * 60)) / 60);
  return `${Math.floor(minutos / (24 * 60))} d${horas ? ` ${horas} h` : ''}`;
}

/**
 * «Informe mensual» de «Respuestas de la IA» (31B;,
 * escenario «reporte de calidad»): cuántas respuestas se marcaron para
 * corregir por mes del negocio, bandeja (canal) y categoría, cuántas se
 * atendieron y cuánto se tardó en atenderlas, para priorizar los ajustes del
 * cerebro. Solo cifras; el CSV tampoco lleva textos ni datos de personas.
 *
 * Todos los totales los calcula el backend a partir de las marcas.
 */
@Component({
  selector: 'app-informe-ia',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, EstadoVacioComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './informe-ia.component.html',
  styleUrl: './respuestas-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InformeIaComponent {
  private servicio = inject(RespuestasIaService);
  private notificador = inject(NotificadorService);

  /** Las bandejas que lee el CRM (las trae la lista de respuestas). */
  readonly bandejas = input<{ id: number; nombre: string }[]>([]);

  readonly nombreCategoria = NOMBRE_CATEGORIA_CORRECCION_IA;
  readonly nombreMes = nombreMes;
  readonly duracion = duracion;

  /**
   * Lo que pidió la persona (vacío: lo pone el backend). Va en la clave de la
   * caché común (`recurso()`): volver a un rango ya visto es instantáneo.
   */
  private readonly pedida = signal<ConsultaInformeIa>({});
  readonly lectura = recurso(
    () => {
      const p = this.pedida();
      return `respuestas-ia:informe:${p.desde ?? ''}:${p.hasta ?? ''}:${p.bandeja ?? ''}`;
    },
    () =>
      this.servicio.informe(this.pedida()).pipe(
        // La caché solo guarda el mensaje: se le da ya el de esta pantalla para el 403.
        catchError((error: unknown) => {
          if (!esErrorApi(error) || error.estado !== 403) return throwError(() => error);
          const traducido: ErrorApi = { ...error, mensaje: 'Tu usuario no tiene permiso para ver las respuestas de la IA. Pídelo a administración.' };
          return throwError(() => traducido);
        }),
      ),
  );
  readonly informe = this.lectura.datos;
  /** Los meses que aplicó el backend quedan en el formulario (y en la descarga). */
  readonly consulta = computed<ConsultaInformeIa>(() => {
    const pedida = this.pedida();
    const informe = this.informe();
    return informe ? { ...pedida, desde: informe.desde, hasta: informe.hasta } : pedida;
  });
  readonly cargando = computed(() => this.lectura.primeraCarga());
  readonly fallo = computed(() => (this.lectura.tieneDatos() ? null : (this.lectura.error() ?? null)));
  readonly descargando = signal(false);
  readonly separador = signal<',' | ';'>(',');


  filtrar(evento: Event): void {
    evento.preventDefault();
    const datos = new FormData(evento.target as HTMLFormElement);
    const texto = (nombre: string) => {
      const valor = datos.get(nombre);
      return typeof valor === 'string' ? valor.trim() : '';
    };
    const desde = texto('desde');
    const hasta = texto('hasta');
    if ((desde && !MES.test(desde)) || (hasta && !MES.test(hasta))) {
      this.notificador.aviso('Elige el mes de inicio y el de fin.');
      return;
    }
    const bandeja = texto('bandeja');
    // Cambia la clave: ese rango sale de la caché o se pide.
    this.pedida.set({ desde: desde || undefined, hasta: hasta || undefined, bandeja: /^[1-9]\d{0,11}$/.test(bandeja) ? Number(bandeja) : null });
  }

  elegirSeparador(elegido: string): void {
    this.separador.set(elegido === ';' ? ';' : ',');
  }

  descargar(): void {
    if (this.descargando()) return;
    this.descargando.set(true);
    this.servicio.informeCsv(this.consulta(), this.separador()).subscribe({
      next: ({ nombre, csv }) => {
        this.servicio.descargarCsv(nombre, csv);
        this.descargando.set(false);
      },
      error: (error: unknown) => {
        this.notificador.error(error, 'No pudimos descargar el CSV. Vuelve a intentarlo.');
        this.descargando.set(false);
      },
    });
  }
}
