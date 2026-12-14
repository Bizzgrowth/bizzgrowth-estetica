import { ChangeDetectionStrategy, Component, computed, input, model, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { QUE_ES_CONECTOR, TEXTO_ESTADO_CONECTOR, type EstadoConector, type PasoConector } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';

/** Lo que dijo «Probar conexión», en una línea; con `en`, la fecha y hora de esa prueba. */
export interface ResultadoPrueba {
  ok: boolean;
  mensaje: string;
  en?: string | null;
}

/** Un enlace de un paso, listo para pintar: interno (ruta del CRM con su consulta) o externo (otra pestaña). */
interface EnlacePaso {
  texto: string;
  externo: boolean;
  url: string;
  ruta: string;
  consulta: Record<string, string>;
}

let siguiente = 0;

/**
 * la fila de un conector de «Conexiones», a todo lo ancho, como la de «WhatsApp API oficial»: logo,
 * nombre, estado (chip) y una línea de resumen a la izquierda; a la derecha, el interruptor (`[cabecera]`), «Probar
 * conexión», el botón principal y «Configurar». La configuración se despliega debajo, en la misma fila (`[panel]`), con
 * «¿Cómo se hace?» al pie. Lo que siempre se ve (las líneas de WhatsApp, las cuentas) va en el contenido por defecto.
 *
 * Sustituye a la tarjeta de (columnas estrechas). Se ordena por el ancho de la fila (`container-name: fila`), no
 * de la ventana: en angosto, las acciones bajan debajo del nombre.
 *
 * No llama a nadie: avisa con `principal` y `probar`, y abre o cierra el panel con `abierta` (enlace en dos sentidos).
 */
@Component({
  selector: 'app-fila-conector',
  standalone: true,
  imports: [MatButtonModule, RouterLink, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './fila-conector.component.html',
  styleUrl: './fila-conector.component.scss',
})
export class FilaConectorComponent {
  readonly titulo = input.required<string>();
  /** null mientras no se sabe: sin chip. */
  readonly estado = input.required<EstadoConector | null>();
  readonly resumen = input<string>('');
  /** El uso junto al estado («2 de 10 en uso»). */
  readonly uso = input<string>('');
  readonly cargando = input(false);
  readonly error = input<string | null>(null);
  /** Para las pruebas y los enlaces internos: `data-conector`. También elige la frase de «qué es» (`QUE_ES_CONECTOR`). */
  readonly clave = input<string>('');
  /** Qué es el conector, en una frase; vacío: la de `QUE_ES_CONECTOR` para su `clave`. */
  readonly descripcion = input<string>('');

  /** Si tiene un panel de configuración que se despliega. */
  readonly configurable = input(false);
  readonly textoAbrir = input('Configurar');
  /** Si no se puede configurar todavía, por qué (corto); el botón queda deshabilitado y esto se lee debajo. */
  readonly razonAbrir = input('');
  readonly abierta = model(false);

  /** El botón principal (vacío, sin botón); con `enlace`, abre esa dirección en otra pestaña. */
  readonly textoBoton = input<string>('');
  readonly enlace = input<string | null>(null);
  readonly botonDeshabilitado = input(false);

  readonly puedeProbar = input(false);
  readonly probando = input(false);
  readonly resultado = input<ResultadoPrueba | null>(null);
  readonly pasos = input<readonly PasoConector[]>([]);

  readonly principal = output<void>();
  readonly probar = output<void>();

  readonly idPanel = `fc-panel-${++siguiente}`;

  readonly textoEstado = computed(() => {
    const e = this.estado();
    return e ? TEXTO_ESTADO_CONECTOR[e] : '';
  });

  /** La frase fija de «qué es», siempre visible bajo el nombre. */
  readonly queEs = computed(() => this.descripcion() || QUE_ES_CONECTOR[this.clave()] || '');

  /** El resumen del estado de ahora; si solo repite «qué es», no se pinta dos veces. */
  readonly resumenVisible = computed(() => {
    const r = this.resumen().trim();
    return r && r !== this.queEs() ? r : '';
  });

  readonly cuando = computed(() => {
    const en = this.resultado()?.en;
    return en ? `(${fechaHoraNegocio(en)})` : '';
  });

  /** «¿Cómo se hace?»: en el panel si lo hay (al abrirlo); si no, al pie de la fila. */
  readonly verPasos = computed(() => this.pasos().length > 0 && (!this.configurable() || this.abierta()));

  readonly enlaces = computed(() => this.pasos().map(p => (p.enlace ? enlaceDe(p.enlace) : null)));

  alternar(): void {
    this.abierta.update(a => !a);
  }
}

function enlaceDe(e: { texto: string; url: string }): EnlacePaso {
  if (!e.url.startsWith('/')) return { texto: e.texto, externo: true, url: e.url, ruta: '', consulta: {} };
  const [ruta = '', consulta = ''] = e.url.split('?');
  return { texto: e.texto, externo: false, url: e.url, ruta, consulta: Object.fromEntries(new URLSearchParams(consulta)) };
}
