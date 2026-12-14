import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import { definicionInterruptor, type EventoAuditoriaVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { fechaHoraNegocio, pesos } from '../../../core/shared/utilidades/formato';
import { esDatoInterno, quienHizo, sobreQue } from './filtro-auditoria';

/**
 * Lo que guardó el cambio de un interruptor del negocio, con cada ajuste por el título que tiene en su pantalla
 * («Avisar a los: 15 → 20») y las listas de frases escritas; la clave ya va en «Sobre qué».
 */
function valoresInterruptor(valores: Record<string, unknown> | null): Record<string, unknown> {
  if (!valores) return {};
  const { clave, parametros, encendido, ...resto } = valores;
  const definicion = typeof clave === 'string' ? definicionInterruptor(clave) : null;
  const salida: Record<string, unknown> = { ...resto };
  if (encendido !== undefined) salida['Encendido'] = encendido;
  if (parametros && typeof parametros === 'object' && !Array.isArray(parametros)) {
    for (const [nombre, valor] of Object.entries(parametros as Record<string, unknown>)) {
      const titulo = definicion?.parametros?.find(p => p.clave === nombre)?.titulo ?? nombre;
      salida[titulo] = Array.isArray(valor) ? (valor.length ? valor.join(' · ') : 'Ninguna') : valor === '' ? null : valor;
    }
  }
  return salida;
}

/** Un campo que cambió, ya traducido a algo que se pueda leer. */
interface Cambio {
  campo: string;
  antes: string;
  despues: string;
  /** Solo apareció después: no es un cambio, es un dato del evento. */
  soloDespues: boolean;
}

/**
 * Nombres legibles de los campos que aparecen en auditoría.
 *
 * Sin esto la pantalla mostraba `{"estado": "confirmada_local"}`, que obliga a
 * quien audita a saber cómo se llaman las columnas por dentro. Un registro de
 * auditoría que hay que descifrar no se consulta.
 */
const CAMPOS: Record<string, string> = {
  estado: 'Estado',
  nivel: 'Prioridad del lead',
  justificacion: 'Justificación',
  motivo: 'Motivo',
  alcance: 'Alcance',
  canal: 'Canal',
  duracionMs: 'Tardó',
  trabajosDescartados: 'Mensajes descartados',
  nombre: 'Nombre',
  segmento: 'Segmento',
  destinatarios: 'Personas destinatarias',
  excluidosPorControl: 'Excluidas por tener una cita de control por hacer',
  enviados: 'Enviados',
  puntaje: 'Puntaje',
  requiereRecuperacion: 'Necesita que le llamen',
  // sin «Umbral de consumo», «Cuota del mes» ni «Minutos facturados»: la API ya no manda esos campos.
  minutos: 'Minutos',
  segundos: 'Duración en segundos',
  utmOrigen: 'Origen',
  utmCampana: 'Campaña',
  profesionales: 'Profesionales',
  pesos: 'Pesos de los criterios',
  umbrales: 'Umbrales',
  tareas: 'Tareas creadas',
  protocoloId: 'Protocolo',
  destinatarioId: 'Se asignó a',
  venceEn: 'Vence',
  avisa: 'Avisa a',
  vencido: 'Fuera de plazo',
  porcentaje: 'Porcentaje',
  entidad: 'Entidad',
  filas: 'Filas',
};

/** Valores internos traducidos a lo que entiende el negocio. */
const VALORES: Record<string, string> = {
  propuesta: 'Por confirmar',
  confirmada_local: 'Confirmada',
  asistio: 'Asistió',
  no_asistio: 'No asistió',
  cancelada: 'Cancelada',
  liberada: 'Liberada',
  nuevo: 'Nuevo',
  en_atencion: 'En atención',
  convertido: 'Convertido',
  perdido: 'Perdido',
  frio: 'Frío',
  tibio: 'Tibio',
  caliente: 'Caliente',
  borrador: 'Borrador',
  en_revision: 'Esperando revisión',
  aprobada: 'Aprobada',
  rechazada: 'Devuelta',
  enviada: 'Enviada',
  cuenta: 'Este negocio',
  plataforma: 'Todos los negocios',
  organico: 'Llegó por su cuenta',
  asesor: 'Asesora',
  asesor_y_supervisor: 'Asesora y supervisión',
  coordinacion: 'Coordinación',
  validado_humano: 'Validado por una persona',
  pendiente: 'Pendiente',
  true: 'Sí',
  false: 'No',
};

/**
 * Detalle de un evento de auditoría.
 *
 * Muestra **qué cambió**, no el JSON de la base. El volcado crudo obligaba a
 * traducir mentalmente `{"estado":"confirmada_local"}` → `{"estado":"asistio"}`
 * para entender que un cliente había asistido a su cita.
 */
@Component({
  selector: 'app-detalle-evento',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, TranslateModule, IconoComponent],
  template: `
    <h2 mat-dialog-title class="titulo">{{ datos.etiqueta }}</h2>

    <mat-dialog-content class="crm-scroll">
      <dl class="meta">
        <div>
          <dt>Cuándo</dt>
          <dd class="crm-cifra">{{ fechaHora(datos.evento.ocurridoEn) }}</dd>
        </div>
        <div>
          <dt>Quién</dt>
          <dd data-detalle-quien>{{ quien() }}</dd>
        </div>
        <div>
          <dt>Sobre qué</dt>
          <dd data-detalle-sobre>{{ recurso() }}</dd>
        </div>
      </dl>

      @if (cambios().length > 0) {
        <ul class="cambios">
          @for (cambio of cambios(); track cambio.campo) {
            <li class="cambio">
              <span class="cambio__campo">{{ cambio.campo }}</span>
              @if (cambio.soloDespues) {
                <span class="cambio__valor">{{ cambio.despues }}</span>
              } @else {
                <span class="cambio__par">
                  <span class="cambio__antes">{{ cambio.antes }}</span>
                  <app-icono nombre="adelante" [tamanoIcono]="14" />
                  <span class="cambio__despues">{{ cambio.despues }}</span>
                </span>
              }
            </li>
          }
        </ul>
      } @else {
        <p class="sin-cambios">
          Este evento no registró cambios de datos: queda constancia de que
          ocurrió, de quién lo hizo y de cuándo.
        </p>
      }

      <!-- El volcado técnico sigue disponible, pero plegado: quien audita a
           diario no lo necesita, y quien investiga un incidente sí. -->
      @if (hayDatos()) {
        <button type="button" class="tecnico__boton" (click)="alternarTecnico()">
          <app-icono
            nombre="adelante"
            [tamanoIcono]="14"
            [class.tecnico__chevron--abierto]="verTecnico()"
            class="tecnico__chevron"
          />
          {{ verTecnico() ? 'Ocultar el detalle técnico' : 'Ver el detalle técnico' }}
        </button>

        @if (verTecnico()) {
          <div class="comparacion">
            <section class="comparacion__lado">
              <h3 class="comparacion__titulo">Antes</h3>
              <pre class="comparacion__json crm-scroll">{{ formatear(datos.evento.antes) }}</pre>
            </section>
            <section class="comparacion__lado">
              <h3 class="comparacion__titulo">Después</h3>
              <pre class="comparacion__json crm-scroll">{{ formatear(datos.evento.despues) }}</pre>
            </section>
          </div>
        }
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton="filled" mat-dialog-close>{{ 'APP.CERRAR' | translate }}</button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .titulo {
        margin: 0;
        font-size: 1.0625rem;
        font-weight: 700;
        color: var(--crm-texto);
      }
      .meta {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
        gap: var(--crm-e3);
        margin: 0 0 var(--crm-e4);
        padding-bottom: var(--crm-e3);
        border-bottom: 1px solid var(--crm-borde-suave);

        dt {
          font-size: 0.6875rem;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.03em;
          color: var(--crm-texto-tenue);
        }
        dd {
          margin: 2px 0 0;
          font-size: 0.875rem;
          color: var(--crm-texto);
          overflow-wrap: anywhere;
        }
      }
      .cambios {
        margin: 0;
        padding: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: var(--crm-e2);
      }
      .cambio {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--crm-e3);
        padding: var(--crm-e3);
        border: 1px solid var(--crm-borde-suave);
        border-radius: var(--crm-radio-m);
        background: var(--crm-superficie-tenue);
        flex-wrap: wrap;
      }
      .cambio__campo {
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--crm-texto-suave);
      }
      .cambio__par {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        color: var(--crm-texto-tenue);
      }
      .cambio__antes {
        font-size: 0.8125rem;
        color: var(--crm-texto-suave);
        text-decoration: line-through;
      }
      .cambio__despues,
      .cambio__valor {
        font-size: 0.8125rem;
        font-weight: 700;
        color: var(--crm-texto);
      }
      .sin-cambios {
        margin: 0;
        padding: var(--crm-e3);
        border-radius: var(--crm-radio-m);
        background: var(--crm-info-fondo);
        color: var(--crm-info);
        font-size: 0.8125rem;
        line-height: 1.5;
      }
      .tecnico__boton {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        margin-top: var(--crm-e4);
        padding: 0;
        border: 0;
        background: none;
        cursor: pointer;
        font-family: inherit;
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--crm-acento);
      }
      .tecnico__chevron {
        transition: transform var(--crm-transicion);
      }
      .tecnico__chevron--abierto {
        transform: rotate(90deg);
      }
      .comparacion {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
        gap: var(--crm-e3);
        margin-top: var(--crm-e3);
      }
      .comparacion__titulo {
        margin: 0 0 var(--crm-e2);
        font-size: 0.6875rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--crm-texto-tenue);
      }
      .comparacion__json {
        margin: 0;
        padding: var(--crm-e3);
        font-family: 'Cascadia Code', Consolas, monospace;
        font-size: 0.6875rem;
        line-height: 1.5;
        color: var(--crm-texto-suave);
        background-color: var(--crm-superficie-tenue);
        border: 1px solid var(--crm-borde-suave);
        border-radius: var(--crm-radio-m);
        overflow-x: auto;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      mat-dialog-actions {
        gap: var(--crm-e2);
      }
      @media (prefers-reduced-motion: reduce) {
        .tecnico__chevron {
          transition: none;
        }
      }
    `,
  ],
})
export class DetalleEventoComponent {
  readonly datos = inject<{ evento: EventoAuditoriaVista; etiqueta: string }>(MAT_DIALOG_DATA);

  readonly verTecnico = signal(false);

  /** Quién lo hizo: la persona por su nombre, «La IA» o «El sistema». */
  readonly quien = computed(() => quienHizo(this.datos.evento));

  /** Sobre qué, en palabras («Cliente: Ana Pérez»); nunca un identificador. */
  readonly recurso = computed(() => sobreQue(this.datos.evento));

  readonly hayDatos = computed(
    () => this.datos.evento.antes !== null || this.datos.evento.despues !== null,
  );

  /** Cambios campo a campo, en lenguaje legible. */
  readonly cambios = computed<Cambio[]>(() => {
    const evento = this.datos.evento;
    const interruptor = evento.recurso === 'interruptor';
    const antes = interruptor ? valoresInterruptor(evento.antes) : (evento.antes ?? {});
    const despues = interruptor ? valoresInterruptor(evento.despues) : (evento.despues ?? {});
    // Sin identificadores, huellas ni valores cifrados: no le dicen nada a quien audita.
    const claves = [...new Set([...Object.keys(antes), ...Object.keys(despues)])].filter(
      clave => !esDatoInterno(clave, antes[clave]) && !esDatoInterno(clave, despues[clave]),
    );

    return claves
      .map(clave => {
        const valorAntes = antes[clave];
        const valorDespues = despues[clave];
        const tieneAntes = valorAntes !== undefined && valorAntes !== null;
        return {
          campo: CAMPOS[clave] ?? (interruptor ? clave : this.humanizarClave(clave)),
          antes: this.legible(clave, valorAntes),
          despues: this.legible(clave, valorDespues),
          soloDespues: !tieneAntes,
        };
      })
      // Un campo que no cambió no aporta nada al que está auditando.
      .filter(cambio => cambio.soloDespues || cambio.antes !== cambio.despues);
  });

  alternarTecnico(): void {
    this.verTecnico.update(actual => !actual);
  }

  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  formatear(valor: Record<string, unknown> | null): string {
    return valor ? JSON.stringify(valor, null, 2) : 'Sin datos';
  }

  /** Traduce un valor interno a algo que se pueda leer. */
  private legible(clave: string, valor: unknown): string {
    if (valor === undefined || valor === null) return '—';
    if (typeof valor === 'boolean') return valor ? 'Sí' : 'No';
    if (typeof valor === 'number') {
      if (clave.toLowerCase().includes('cop')) return pesos(valor);
      // Los milisegundos se leen mejor como tiempo que como número suelto.
      if (clave === 'duracionMs') return valor < 1000 ? `${valor} ms` : `${(valor / 1000).toFixed(1)} s`;
      return String(valor);
    }
    if (Array.isArray(valor)) {
      return valor.length === 0 ? 'Ninguno' : `${valor.length} elementos`;
    }
    if (typeof valor !== 'string') return 'Varios datos';
    return VALORES[valor] ?? valor;
  }

  /** Clave desconocida: al menos se muestra sin guiones bajos. */
  private humanizarClave(clave: string): string {
    const conEspacios = clave.replace(/([A-Z])/gu, ' $1').replace(/_/gu, ' ');
    return conEspacios.charAt(0).toUpperCase() + conEspacios.slice(1).toLowerCase();
  }
}
