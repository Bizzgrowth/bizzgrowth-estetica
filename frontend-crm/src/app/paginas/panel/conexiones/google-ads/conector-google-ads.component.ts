import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import {
  AYUDAS_GOOGLE_ADS,
  EVENTOS_GOOGLE_ADS,
  EVENTO_GOOGLE_ADS,
  PASOS_GOOGLE_ADS,
  PERMISO_CONEXIONES,
  idAccionConversionDesde,
  idClienteGoogleAdsDesde,
  leerCuentaServicio,
  type CambioConectorGoogleAds,
  type EventoGoogleAds,
  type LineaWhatsapp,
  type VistaConectorGoogleAds,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { CampoCodigoComponent, InterruptorComponent } from '../campos/campos';
import { ConectoresService } from '../conectores.service';
import { FilaConectorComponent } from '../fila-conector/fila-conector.component';
import { codigoValido, confirmar, mensajeDe } from '../utilidades';

/**
 * Google Ads: avisa a Google cuando un contacto avanza (lead calificado, asesoría agendada, asesoría asistida,
 * compra), para que la pauta busque personas parecidas. Lo que se pega: el ID de cliente, el archivo de la cuenta de
 * servicio (solo se escribe: «Guardada · correo», «Cambiar») y el número de la acción de conversión de cada evento.
 * «Probar conexión» le pide a Google que revise todo sin registrar nada. El interruptor va en la cabecera, pide
 * confirmación y solo se enciende con una prueba buena. Debajo, qué líneas de WhatsApp envían y cuánto salió en 30 días.
 *
 * Permiso: el del módulo «Conexiones» (`conexiones:administrar`), como su API; sin él, la fila no se dibuja.
 */
@Component({
  selector: 'app-conector-google-ads',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, AyudaComponent, IconoComponent, FilaConectorComponent, CampoCodigoComponent, InterruptorComponent],
  templateUrl: './conector-google-ads.component.html',
  styleUrl: './conector-google-ads.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConectorGoogleAdsComponent implements OnInit {
  private servicio = inject(ConectoresService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);

  /** Las líneas de WhatsApp del negocio (las que ya cargó «Conexiones»). */
  readonly lineas = input<readonly LineaWhatsapp[]>([]);

  readonly visible = this.sesion.puede(PERMISO_CONEXIONES);
  readonly editable = puedeEscribir(this.sesion, PERMISO_CONEXIONES);
  readonly PASOS = PASOS_GOOGLE_ADS;
  readonly AYUDAS = AYUDAS_GOOGLE_ADS;
  readonly EVENTOS = EVENTOS_GOOGLE_ADS;
  readonly EVENTO = EVENTO_GOOGLE_ADS;

  readonly vista = signal<VistaConectorGoogleAds | null>(null);
  readonly error = signal<string | null>(null);
  readonly abierta = signal(false);
  readonly guardando = signal(false);
  readonly probando = signal(false);
  readonly cambiandoLinea = signal<number | null>(null);

  readonly idCliente = signal('');
  readonly acciones = signal<Partial<Record<EventoGoogleAds, string>>>({});
  readonly archivo = signal('');
  readonly nombreArchivo = signal('');
  readonly cambiandoCuenta = signal(false);
  readonly codigoSegundoFactor = signal('');

  readonly cuentaLeida = computed(() => (this.archivo() ? leerCuentaServicio(this.archivo()) : null));
  readonly idClienteNormalizado = computed(() => (this.idCliente().trim() ? idClienteGoogleAdsDesde(this.idCliente()) : null));

  /** Lo que cambió respecto a lo guardado (solo eso viaja). */
  readonly cambio = computed<CambioConectorGoogleAds>(() => {
    const v = this.vista();
    const cambio: CambioConectorGoogleAds = {};
    if (!v) return cambio;
    const id = this.idCliente().trim();
    const guardado = v.datos.idCliente?.replace(/-/gu, '') ?? '';
    if (id && this.idClienteNormalizado() && this.idClienteNormalizado() !== guardado) cambio.idCliente = this.idClienteNormalizado();
    const acciones: Partial<Record<EventoGoogleAds, string | null>> = {};
    for (const e of EVENTOS_GOOGLE_ADS) {
      const escrito = this.acciones()[e];
      if (escrito === undefined) continue;
      const normal = escrito.trim() ? idAccionConversionDesde(escrito) : null;
      if (normal !== (v.datos.acciones[e] ?? null)) acciones[e] = normal;
    }
    if (Object.keys(acciones).length) cambio.acciones = acciones;
    if (this.cuentaLeida()?.ok) cambio.cuentaServicioJson = this.archivo();
    return cambio;
  });

  readonly accionesInvalidas = computed(() =>
    EVENTOS_GOOGLE_ADS.filter(e => {
      const escrito = this.acciones()[e]?.trim();
      return !!escrito && !idAccionConversionDesde(escrito);
    }),
  );
  readonly pideCodigo = computed(() => this.cambio().cuentaServicioJson !== undefined);
  readonly puedeGuardar = computed(
    () =>
      this.editable &&
      !this.guardando() &&
      Object.keys(this.cambio()).length > 0 &&
      !(this.idCliente().trim() && !this.idClienteNormalizado()) &&
      this.accionesInvalidas().length === 0 &&
      this.cuentaLeida()?.ok !== false &&
      (!this.pideCodigo() || codigoValido(this.codigoSegundoFactor())),
  );

  /** Por qué no se puede encender todavía (corto); vacío si se puede. */
  readonly razonApagada = computed(() => {
    const v = this.vista();
    if (!v || v.encendido) return '';
    if (v.faltan.some(f => !/probar/iu.test(f))) return 'Primero guarda el ID de cliente, la cuenta de servicio y una acción.';
    if (v.ultimaPrueba?.ok !== true) return 'Se enciende después de una prueba buena.';
    return '';
  });

  /** Las líneas de WhatsApp con su interruptor. */
  readonly filasLineas = computed(() => {
    const apagadas = new Set(this.vista()?.datos.lineasApagadas ?? []);
    return this.lineas().map(l => ({ id: l.bandejaId, nombre: l.nombre, numero: l.numero, activa: !apagadas.has(l.bandejaId) }));
  });

  /** Lo enviado en 30 días, solo los eventos con algo. */
  readonly envios = computed(() => {
    const lista = this.vista()?.datos.envios ?? [];
    const max = Math.max(1, ...lista.map(e => e.enviados + e.omitidos + e.fallidos + e.pendientes));
    return lista
      .filter(e => e.enviados + e.omitidos + e.fallidos + e.pendientes > 0)
      .map(e => ({ ...e, nombre: EVENTO_GOOGLE_ADS[e.evento].nombre, ancho: (n: number) => `${(n / max) * 100}%` }));
  });

  ngOnInit(): void {
    if (!this.visible) return;
    this.servicio.vista<VistaConectorGoogleAds>('google_ads').subscribe({
      next: v => this.aplicar(v),
      error: (e: unknown) => this.error.set(mensajeDe(e, 'No pudimos leer la conexión con Google Ads.')),
    });
  }

  escribirAccion(evento: EventoGoogleAds, valor: string): void {
    this.acciones.update(a => ({ ...a, [evento]: valor }));
  }

  valorAccion(evento: EventoGoogleAds): string {
    return this.acciones()[evento] ?? this.vista()?.datos.acciones[evento] ?? '';
  }

  /** Lee el archivo elegido en memoria (viaja solo al pulsar «Guardar»). */
  async elegirArchivo(evento: Event): Promise<void> {
    const entrada = evento.target as HTMLInputElement;
    const elegido = entrada.files?.[0];
    entrada.value = '';
    if (!elegido) return;
    if (elegido.size > 20_000) {
      this.notificador.aviso('Ese archivo es demasiado grande para ser la clave de una cuenta de servicio.');
      return;
    }
    this.nombreArchivo.set(elegido.name);
    this.archivo.set(await elegido.text());
  }

  cancelarCuenta(): void {
    this.archivo.set('');
    this.nombreArchivo.set('');
    this.cambiandoCuenta.set(false);
  }

  guardar(): void {
    if (!this.puedeGuardar()) return;
    const cuerpo: CambioConectorGoogleAds = { ...this.cambio() };
    if (cuerpo.cuentaServicioJson !== undefined) cuerpo.codigoSegundoFactor = this.codigoSegundoFactor();
    this.cancelarCuenta();
    this.enviar(cuerpo, 'Datos de Google Ads guardados.', true);
  }

  cancelar(): void {
    this.idCliente.set('');
    this.acciones.set({});
    this.cancelarCuenta();
    this.codigoSegundoFactor.set('');
    this.abierta.set(false);
  }

  cambiarEncendido(encendido: boolean): void {
    if (!this.editable || this.guardando()) return;
    const datos = encendido
      ? {
          titulo: 'Encender el envío a Google Ads',
          mensaje:
            'Desde ahora, cuando un contacto de una línea activa llegue a un evento con acción, se avisa a Google Ads. Lo que pasó antes de encenderlo no se envía.',
          textoConfirmar: 'Encender',
        }
      : {
          titulo: 'Apagar el envío a Google Ads',
          mensaje: 'Se deja de avisar a Google Ads y lo que estaba por salir no sale. Lo ya enviado se queda en Google. Los datos guardados no se borran.',
          textoConfirmar: 'Apagar',
          destructivo: true,
        };
    confirmar(this.dialogo, datos).subscribe(ok => {
      if (ok) this.enviar({ encendido }, encendido ? 'Envío a Google Ads encendido.' : 'Envío a Google Ads apagado.', false);
    });
  }

  desconectar(): void {
    if (!this.editable || this.guardando()) return;
    confirmar(this.dialogo, {
      titulo: 'Desconectar Google Ads',
      mensaje: 'Se borra el archivo de la cuenta de servicio y se apaga el envío. El ID de cliente y las acciones se conservan. Lo ya enviado se queda en Google.',
      textoConfirmar: 'Desconectar',
      destructivo: true,
    }).subscribe(ok => {
      if (ok) this.enviar({ cuentaServicioJson: null, encendido: false }, 'Google Ads quedó desconectado.', false);
    });
  }

  cambiarLinea(id: number, activo: boolean): void {
    if (!this.editable || this.cambiandoLinea() !== null) return;
    this.cambiandoLinea.set(id);
    this.servicio.lineaGoogleAds(id, activo).subscribe({
      next: v => {
        this.cambiandoLinea.set(null);
        this.aplicar(v);
      },
      error: (e: unknown) => {
        this.cambiandoLinea.set(null);
        this.notificador.error(e, 'No pudimos cambiar la línea.');
      },
    });
  }

  probar(): void {
    if (this.probando()) return;
    this.probando.set(true);
    this.servicio.probar<VistaConectorGoogleAds>('google_ads').subscribe({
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
    const ok = () => this.notificador.exito('El correo quedó copiado.');
    const mal = () => this.notificador.error('No pudimos copiarlo: selecciónalo y cópialo a mano.');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(texto).then(ok, mal);
    else mal();
  }

  private enviar(cuerpo: CambioConectorGoogleAds, exito: string, probarDespues: boolean): void {
    this.guardando.set(true);
    this.servicio.guardar<VistaConectorGoogleAds>('google_ads', cuerpo).subscribe({
      next: v => {
        this.guardando.set(false);
        this.codigoSegundoFactor.set('');
        this.idCliente.set('');
        this.acciones.set({});
        this.aplicar(v);
        this.notificador.exito(exito);
        if (probarDespues && v.faltan.every(f => /probar/iu.test(f))) this.probar();
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar.');
      },
    });
  }

  private aplicar(v: VistaConectorGoogleAds): void {
    this.error.set(null);
    this.vista.set(v);
  }
}
