import { ChangeDetectionStrategy, Component, Input, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import type { Subscription } from 'rxjs';
import { BadgeEstadoComponent, type TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import {
  ConfirmarDialogComponent,
  type DatosConfirmar,
} from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { SinSesion } from '../../../core/shared/utilidades/paginas-chatwoot';
import { refrescoAutomatico } from '../../chatwoot-pipeline/refresco-automatico';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { horaNegocio } from '../respuestas-ia/hora-negocio';
import {
  INSIGNIA_ESTADO,
  NOMBRE_ESTADO_SOLICITUD,
  PATRON_CLAVE,
  efectoAlAplicar,
  errorSolicitud,
  queHacer,
  type EstadoProveedorClave,
  type EstadoSolicitudClave,
  type ProveedorClave,
  type ProveedorClaveVista,
  type ResultadoProbar,
  type VistaClaves,
} from './claves';
import { ClavesApiService } from './claves.service';

type Estado = 'cargando' | 'sin_sesion' | 'prohibido' | 'lista' | 'error';

/** El valor de un campo de un formulario enviado (vacío si no está). No se recorta: la clave va tal cual. */
function campo(datos: FormData, nombre: string): string {
  const valor = datos.get(nombre);
  return typeof valor === 'string' ? valor : '';
}

/**
 * «Servicios y claves»: estado de las claves de
 * API del servidor (DeepSeek, ElevenLabs, Anthropic, OpenAI y Gemini; la lista
 * la da la API, así que un proveedor nuevo no pide cambios aquí), «Cambiar clave» y el historial
 * (sin «Ir a pagar»; los proveedores los paga quien administra; el saldo, cuando el proveedor lo da, con su aviso «Avisarme cuando baje de…»). La usan la página del
 * panel (`/panel/claves`) y la Dashboard App de Chatwoot (`/chatwoot-claves`,
 * con `enChatwoot`).
 *
 * La clave nueva vive solo en el campo del formulario: se lee al enviar, el
 * formulario se vacía en ese mismo momento y no queda en ninguna señal ni
 * propiedad. El CRM la cifra con la llave pública del servidor y no puede
 * volver a leerla; aquí vuelven solo sus 4 últimos caracteres. Lo que
 * decide si se puede (permiso, segundo factor, llave pública, aplicador) lo
 * dice el servidor y la página lo enseña tal cual.
 *
 * Se refresca sola cada 60 s con la pestaña visible (decisión del usuario,
 * ): así se ve pasar una solicitud de «pendiente» a «aplicada» sin
 * tocar nada. Con el formulario de una clave abierto no refresca. Va con
 * `refrescoAutomatico` y no con `recurso()` porque la misma pieza vive dentro
 * de Chatwoot, donde no hay usuario cargado y la caché no guarda nada sin él.
 */
@Component({
  selector: 'app-servicios-claves',
  standalone: true,
  imports: [MatButtonModule, RouterLink, BadgeEstadoComponent, IconoComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './servicios-claves.component.html',
  styleUrl: './servicios-claves.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiciosClavesComponent implements OnInit, OnDestroy {
  /** Dentro de Chatwoot: sin sesión ofrece entrar en una pestaña aparte; los enlaces al CRM se abren aparte. */
  @Input() enChatwoot = false;

  private servicio = inject(ClavesApiService);
  private dialogo = inject(MatDialog);

  readonly estado = signal<Estado>('cargando');
  readonly vista = signal<VistaClaves | null>(null);
  readonly mensajeError = signal('');
  /** Proveedor con el formulario de cambio abierto. */
  readonly cambiando = signal<ProveedorClave | null>(null);
  readonly enviando = signal(false);
  readonly errorFormulario = signal('');
  readonly aviso = signal('');
  /** Hora (ISO) de lo que se ve si el último refresco falló; vacío si está al día. */
  readonly sinActualizarDesde = signal('');
  /** «Probar» en curso: de qué proveedor y si es la clave pegada o la puesta. */
  readonly probando = signal<{ proveedor: ProveedorClave; que: 'clave_nueva' | 'clave_puesta' } | null>(null);
  /** El último resultado de «Probar» de cada proveedor (sin la clave). */
  readonly resultados = signal<Partial<Record<ProveedorClave, ResultadoProbar>>>({});

  readonly nombreEstado = NOMBRE_ESTADO_SOLICITUD;
  readonly insignia = INSIGNIA_ESTADO;
  readonly hora = horaNegocio;

  private peticion: Subscription | null = null;
  private recibidaEn = '';
  private readonly refresco = refrescoAutomatico(() => this.cargar(true), {
    pausar: () => this.cambiando() !== null || this.enviando() || this.probando() !== null,
  });

  ngOnInit(): void {
    globalThis.addEventListener('storage', this.alCambiarSesion);
    this.cargar();
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener('storage', this.alCambiarSesion);
    this.peticion?.unsubscribe();
  }

  /** `enFondo`: el refresco automático, sin el velo global de carga. */
  cargar(enFondo = false): void {
    this.peticion?.unsubscribe();
    this.refresco.empezo();
    if (this.vista() === null) this.estado.set('cargando');
    this.peticion = (enFondo ? this.servicio.vista(true) : this.servicio.vista()).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.recibidaEn = new Date().toISOString();
        this.sinActualizarDesde.set('');
        this.estado.set('lista');
        this.refresco.termino(true);
      },
      error: (error: unknown) => {
        const sinSesion = error instanceof SinSesion || (esErrorApi(error) && error.estado === 401);
        const prohibido = esErrorApi(error) && error.estado === 403;
        // Un refresco que falla por la red o el servidor no borra lo que se ve:
        // queda, y se dice de cuándo es.
        if (!sinSesion && !prohibido && this.estado() === 'lista' && this.vista() !== null) {
          this.sinActualizarDesde.set(this.recibidaEn);
          this.refresco.termino(false);
          return;
        }
        this.sinActualizarDesde.set('');
        this.vista.set(null);
        this.cambiando.set(null);
        if (sinSesion) {
          this.estado.set('sin_sesion');
          // Sin sesión no hay nada que refrescar: la vuelve a pedir el evento `storage`.
          this.refresco.detener();
          return;
        }
        this.refresco.termino(false);
        if (esErrorApi(error) && error.estado === 403) {
          this.mensajeError.set(error.mensaje);
          this.estado.set('prohibido');
          return;
        }
        this.mensajeError.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las claves. Vuelve a intentarlo en un momento.');
        this.estado.set('error');
      },
    });
  }

  entrar(): void {
    globalThis.open('/entrar', '_blank', 'noopener');
  }

  abrirCambio(proveedor: ProveedorClave): void {
    this.errorFormulario.set('');
    this.aviso.set('');
    this.resultados.update(r => ({ ...r, [proveedor]: undefined }));
    this.cambiando.set(this.cambiando() === proveedor ? null : proveedor);
  }

  /** Minutos que tarda en quedar puesta una clave nueva (los da la API; 5 si es una anterior). */
  minutos(): number {
    return this.vista()?.minutosAplicar ?? 5;
  }

  efecto(proveedor: ProveedorClave): string {
    return efectoAlAplicar(proveedor, this.minutos());
  }

  /** El estado del proveedor (de la API, o deducido de la clave con una API anterior). */
  estadoDe(p: ProveedorClaveVista): EstadoProveedorClave {
    if (p.estado) return p.estado;
    if (p.permitidoPorLista === false) return 'no_autorizado';
    if (p.enCurso) return 'en_espera';
    if (p.clavePresente === null) return 'sin_revisar';
    return p.clavePresente ? 'conectado' : 'falta_clave';
  }

  queHacer(p: ProveedorClaveVista): string | null {
    return queHacer(this.estadoDe(p), p.nombre, this.minutos());
  }

  /** Color del resultado de «Probar». */
  tonoResultado(r: ResultadoProbar): 'exito' | 'aviso' | 'error' {
    if (r.resultado === 'sirve') return 'exito';
    if (r.resultado === 'rechazada' || r.resultado === 'sin_credito' || r.resultado === 'falla') return 'error';
    return 'aviso';
  }

  /** «Probar» la clave puesta: de punta a punta, la IA le escribe al servicio con la clave que tiene el servidor. */
  probarPuesta(proveedor: ProveedorClave): void {
    if (this.probando()) return;
    this.pedirPrueba(proveedor, 'clave_puesta');
  }

  /**
   * «Probar esta clave»: la que está escrita en el formulario, sin guardarla. Se lee del campo en el momento y no
   * queda en ninguna señal; el campo no se vacía, para poder guardarla después sin volver a pegarla.
   */
  probarNueva(formulario: HTMLFormElement, proveedor: ProveedorClave): void {
    if (this.probando()) return;
    const clave = campo(new FormData(formulario), 'clave');
    if (!PATRON_CLAVE.test(clave)) {
      this.errorFormulario.set(errorSolicitud(clave, '000000') ?? 'Pega la clave completa.');
      return;
    }
    this.errorFormulario.set('');
    this.pedirPrueba(proveedor, 'clave_nueva', clave);
  }

  private pedirPrueba(proveedor: ProveedorClave, que: 'clave_nueva' | 'clave_puesta', clave?: string): void {
    this.probando.set({ proveedor, que });
    this.resultados.update(r => ({ ...r, [proveedor]: undefined }));
    this.servicio.probar(proveedor, clave).subscribe({
      next: resultado => {
        this.probando.set(null);
        this.resultados.update(r => ({ ...r, [proveedor]: resultado }));
      },
      error: (error: unknown) => {
        this.probando.set(null);
        if (error instanceof SinSesion || (esErrorApi(error) && error.estado === 401)) {
          this.estado.set('sin_sesion');
          return;
        }
        const mensaje = esErrorApi(error) ? error.mensaje : 'No pudimos hacer la prueba. Vuelve a intentarlo en un momento.';
        this.resultados.update(r => ({ ...r, [proveedor]: { proveedor, que, resultado: 'falla', mensaje } }));
      },
    });
  }

  /**
   * Envía la clave una sola vez. El formulario se vacía antes de enviar, pase
   * lo que pase después: si el servidor dice que no (código del segundo factor,
   * formato, llave), hay que volver a escribirla.
   */
  enviar(evento: Event, proveedor: ProveedorClave): void {
    evento.preventDefault();
    const formulario = evento.target as HTMLFormElement;
    const actual = this.vista()?.proveedores.find(p => p.id === proveedor);
    // Reemplazar una clave que ya está puesta no se deshace desde aquí: se confirma antes, en rojo, diciendo qué se
    // pierde. La clave sigue solo en el campo mientras tanto (no pasa a ninguna señal).
    if (actual?.clavePresente && !this.enviando()) {
      const datos: DatosConfirmar = {
        titulo: `Cambiar la clave de ${actual.nombre}`,
        mensaje: `La clave que está puesta${actual.huellaActual ? ` (termina en …${actual.huellaActual})` : ''} se reemplaza por la nueva en unos ${this.minutos()} minutos y deja de usarse. No se puede volver a ella desde aquí: si la necesitas, tendrías que pegarla otra vez.`,
        detalle: actual.nombre,
        textoConfirmar: 'Cambiar la clave',
        destructivo: true,
      };
      this.dialogo
        .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
        .afterClosed()
        .subscribe(confirmado => {
          if (confirmado) this.enviarFormulario(formulario, proveedor);
        });
      return;
    }
    this.enviarFormulario(formulario, proveedor);
  }

  private enviarFormulario(formulario: HTMLFormElement, proveedor: ProveedorClave): void {
    const datos = new FormData(formulario);
    const clave = campo(datos, 'clave');
    const codigo = campo(datos, 'codigo').replace(/\s+/gu, '');
    formulario.reset();
    if (this.enviando() || !this.vista()?.formulario.habilitado) return;
    const motivo = errorSolicitud(clave, codigo);
    if (motivo) {
      this.errorFormulario.set(motivo);
      return;
    }
    this.enviando.set(true);
    this.errorFormulario.set('');
    this.servicio.solicitar({ proveedor, clave, codigo }).subscribe({
      next: ({ solicitud }) => {
        this.enviando.set(false);
        this.cambiando.set(null);
        this.aviso.set(
          `Clave de ${this.nombreProveedor(proveedor)} terminada en …${solicitud.huella} guardada. Queda puesta sola en unos ${this.minutos()} minutos; no hace falta nada más.`,
        );
        this.cargar();
      },
      error: (error: unknown) => {
        this.enviando.set(false);
        if (error instanceof SinSesion || (esErrorApi(error) && error.estado === 401)) {
          this.estado.set('sin_sesion');
          return;
        }
        this.errorFormulario.set(esErrorApi(error) ? error.mensaje : 'No pudimos enviar la clave. Escríbela de nuevo y vuelve a intentarlo.');
      },
    });
  }

  // ── Saldo y «Avisarme cuando baje de X USD» ─────────────────────

  /** Lo escrito en el aviso de cada proveedor, mientras no se guarda. */
  readonly umbralEscrito = signal<Partial<Record<ProveedorClave, string>>>({});
  readonly guardandoUmbral = signal<ProveedorClave | null>(null);
  readonly errorUmbral = signal<Partial<Record<ProveedorClave, string>>>({});

  /**
   * El saldo y su aviso se ven aquí para los servicios que escriben las respuestas. El de la voz (ElevenLabs) vive en
   * «Conexiones › Voz»: aquí no se repite.
   */
  muestraSaldo(p: ProveedorClaveVista): boolean {
    return !!p.saldo && p.id !== 'elevenlabs';
  }

  /** El proveedor dio una cifra (hoy, DeepSeek). */
  conSaldo(p: ProveedorClaveVista): boolean {
    return this.muestraSaldo(p) && !!p.saldo?.disponible && p.saldo.valor !== null;
  }

  /** La moneda del saldo (la que da el proveedor). */
  moneda(p: ProveedorClaveVista): string {
    return p.saldo?.moneda ?? p.umbralAviso?.moneda ?? 'USD';
  }

  /** «12,50 USD». */
  textoSaldo(p: ProveedorClaveVista): string {
    const s = p.saldo;
    if (!s || s.valor === null) return '';
    return `${new Intl.NumberFormat('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(s.valor)} ${this.moneda(p)}`;
  }

  /** Sin cifra: por qué (o que el proveedor no la informa). */
  sinCifra(p: ProveedorClaveVista): string {
    if (!p.saldo?.disponible) return 'Este proveedor no muestra su saldo aquí; revísalo en su página.';
    return p.saldo.motivo || 'Todavía no se ha leído.';
  }

  /** Los servicios que se enseñan: los que el negocio autorizó. Uno sin autorizar no se puede usar ni habilitar aquí. */
  visibles(v: VistaClaves): ProveedorClaveVista[] {
    return v.proveedores.filter(p => p.permitidoPorLista !== false);
  }

  /** Sin el código de seguridad activo no se prueba ni se cambia una clave (el estado y el saldo sí se ven). */
  sinCodigo(v: VistaClaves): boolean {
    return v.segundoFactorActivo === false;
  }

  /** La lista de «Avisos de la plataforma» está vacía: el correo del aviso de saldo no le llegaría a nadie. */
  sinDestinatarios(p: ProveedorClaveVista): boolean {
    return p.umbralAviso?.destinatarios === 0;
  }

  /** «Aviso guardado el … por …», mientras no se esté cambiando. */
  guardadoEl(p: ProveedorClaveVista): string | null {
    const u = p.umbralAviso;
    if (!u || u.valor === null || !u.actualizadoEn || this.umbralCambiado(p)) return null;
    return `Aviso guardado el ${fechaHoraNegocio(u.actualizadoEn)}${u.actualizadoPor ? ` por ${u.actualizadoPor}` : ''}.`;
  }

  /** Lo que se ve en el campo del aviso: lo escrito o lo guardado. */
  umbralTexto(p: ProveedorClaveVista): string {
    const escrito = this.umbralEscrito()[p.id];
    if (escrito !== undefined) return escrito;
    const v = p.umbralAviso?.valor;
    return v === null || v === undefined ? '' : String(v);
  }

  /** El saldo ya está por debajo del aviso guardado. */
  bajoUmbral(p: ProveedorClaveVista): boolean {
    if (p.bajoUmbral !== undefined) return p.bajoUmbral;
    const u = p.umbralAviso?.valor;
    return this.conSaldo(p) && u !== null && u !== undefined && (p.saldo!.valor as number) < u;
  }

  escribirUmbral(p: ProveedorClaveVista, evento: Event): void {
    const valor = (evento.target as HTMLInputElement).value;
    this.umbralEscrito.update(e => ({ ...e, [p.id]: valor }));
    this.errorUmbral.update(e => ({ ...e, [p.id]: undefined }));
  }

  /** Hay algo escrito distinto de lo guardado. */
  umbralCambiado(p: ProveedorClaveVista): boolean {
    const escrito = this.umbralEscrito()[p.id];
    if (escrito === undefined) return false;
    const guardado = p.umbralAviso?.valor;
    return escrito.trim() !== (guardado === null || guardado === undefined ? '' : String(guardado));
  }

  /** Guarda el aviso. Vacío lo quita. */
  guardarUmbral(p: ProveedorClaveVista): void {
    if (this.guardandoUmbral()) return;
    const texto = (this.umbralEscrito()[p.id] ?? '').trim().replace(',', '.');
    const valor = texto === '' ? null : Number(texto);
    if (valor !== null && (!Number.isFinite(valor) || valor < 0 || valor > 100000)) {
      this.errorUmbral.update(e => ({ ...e, [p.id]: `Escribe una cifra en ${this.moneda(p)}, por ejemplo 5. Vacío quita el aviso.` }));
      return;
    }
    this.guardandoUmbral.set(p.id);
    this.servicio.guardarUmbral(p.id, valor).subscribe({
      next: () => {
        this.guardandoUmbral.set(null);
        this.umbralEscrito.update(e => ({ ...e, [p.id]: undefined }));
        this.aviso.set(
          valor === null ? `Quitamos el aviso del saldo de ${p.nombre}.` : `Listo: te avisamos cuando el saldo de ${p.nombre} baje de ${valor} ${this.moneda(p)}.`,
        );
        this.cargar();
      },
      error: (error: unknown) => {
        this.guardandoUmbral.set(null);
        this.errorUmbral.update(e => ({ ...e, [p.id]: esErrorApi(error) ? error.mensaje : 'No pudimos guardar el aviso. Vuelve a intentarlo en un momento.' }));
      },
    });
  }

  nombreProveedor(id: ProveedorClave): string {
    return this.vista()?.proveedores.find(p => p.id === id)?.nombre ?? id;
  }

  /** «…ab12», o cómo está si el aplicador no la ha visto. */
  claveActual(p: ProveedorClaveVista): string {
    if (p.clavePresente === null) return 'Sin revisar: las claves se revisan solas cada pocos minutos.';
    if (!p.clavePresente) return 'Sin clave puesta.';
    return p.huellaActual ? `Termina en …${p.huellaActual}` : 'Hay una clave.';
  }

  /** Color de la insignia de una solicitud (la común del CRM, `app-badge-estado`). */
  tonoEstado(estado: EstadoSolicitudClave): TonoBadge {
    if (estado === 'aplicada') return 'exito';
    if (estado === 'rechazada' || estado === 'fallida') return 'error';
    if (estado === 'pendiente' || estado === 'aplicando') return 'aviso';
    return 'neutro';
  }

  private readonly alCambiarSesion = (evento: StorageEvent): void => {
    if (evento.key === 'crm.accessToken' && evento.newValue && this.estado() === 'sin_sesion') this.cargar();
  };
}
