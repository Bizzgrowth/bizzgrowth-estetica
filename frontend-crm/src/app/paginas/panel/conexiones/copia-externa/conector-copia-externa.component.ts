import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import {
  AYUDAS_CONEXIONES,
  MINIMOS_RETENCION_COPIA,
  PASOS_CONECTOR,
  PERMISO_CONEXIONES,
  TOPES_RETENCION_COPIA,
  bucketDesde,
  leerCuentaServicio,
  type CambioCopiaExterna,
  type EstadoConector,
  type RetencionCopiaExterna,
  type VistaCopiaExterna,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { CampoCodigoComponent, InterruptorComponent } from '../campos/campos';
import { ConectoresService } from '../conectores.service';
import { FilaConectorComponent, type ResultadoPrueba } from '../fila-conector/fila-conector.component';
import { codigoValido, confirmar, esNoEncontrado, mensajeDe, tamanoLegible } from '../utilidades';

const CAMPOS_RETENCION: readonly { campo: keyof RetencionCopiaExterna; nombre: string }[] = [
  { campo: 'diarias', nombre: 'Diarias' },
  { campo: 'semanales', nombre: 'Semanales' },
  { campo: 'mensuales', nombre: 'Mensuales' },
];

const TEXTO_ULTIMA: Readonly<Record<'ok' | 'error' | 'en-curso', string>> = { ok: 'Subió bien', error: 'No subió', 'en-curso': 'Subiendo' };

/**
 * Copia externa en Google Cloud (en fila). Cada noche, a la hora elegida, el servidor sube la copia cifrada
 * a un bucket del negocio y borra las viejas según la retención (diarias, semanales y mensuales).
 *
 * La fila: el interruptor en la cabecera (se enciende solo con cuenta, bucket y una prueba buena, y lo dice), «Probar
 * conexión» y la última copia (fecha, estado, tamaño y mensaje). Al desplegar: el archivo JSON de la cuenta de
 * servicio (solo escritura: «Guardado · correo», «Cambiar»; botón de archivo con el estilo del panel), el bucket, la hora
 * y la retención. Cambiar la cuenta o el bucket pide el código del segundo factor; «Desconectar» borra la cuenta (y la
 * apaga). Si la ruta no existe en el servidor (404), la fila dice «Sin conectar».
 *
 * Permiso: el del módulo «Conexiones» (`conexiones:administrar`), como su API; sin él, la fila no se dibuja.
 */
@Component({
  selector: 'app-conector-copia-externa',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, AyudaComponent, IconoComponent, FilaConectorComponent, CampoCodigoComponent, InterruptorComponent],
  templateUrl: './conector-copia-externa.component.html',
  styleUrl: './conector-copia-externa.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConectorCopiaExternaComponent implements OnInit {
  private servicio = inject(ConectoresService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);

  readonly visible = this.sesion.puede(PERMISO_CONEXIONES);
  readonly editable = puedeEscribir(this.sesion, PERMISO_CONEXIONES);
  readonly PASOS = PASOS_CONECTOR.copiaExterna;
  readonly AYUDAS = AYUDAS_CONEXIONES;
  readonly RETENCION = CAMPOS_RETENCION;
  readonly TOPES = TOPES_RETENCION_COPIA;
  readonly MINIMOS = MINIMOS_RETENCION_COPIA;

  readonly vista = signal<VistaCopiaExterna | null>(null);
  /** La ruta no existe en este servidor: «Sin conectar», sin acciones. */
  readonly sinServidor = signal(false);
  readonly error = signal<string | null>(null);
  readonly abierta = signal(false);
  readonly guardando = signal(false);
  readonly probando = signal(false);
  /** La última prueba de esta sesión (la API no la devuelve en la vista). Encender exige una buena con este destino. */
  readonly resultado = signal<ResultadoPrueba | null>(null);

  /** El contenido del archivo elegido, solo hasta guardarlo. */
  readonly archivo = signal('');
  readonly nombreArchivo = signal('');
  readonly cambiandoCuenta = signal(false);
  readonly bucket = signal('');
  readonly hora = signal('');
  readonly retencion = signal<RetencionCopiaExterna>({ diarias: 7, semanales: 4, mensuales: 6 });
  readonly codigoSegundoFactor = signal('');

  readonly cuentaLeida = computed(() => (this.archivo() ? leerCuentaServicio(this.archivo()) : null));
  readonly bucketNormalizado = computed(() => (this.bucket().trim() ? bucketDesde(this.bucket()) : null));
  readonly horaValida = computed(() => /^([01]\d|2[0-3]):[0-5]\d$/.test(this.hora()));
  readonly retencionValida = computed(() =>
    CAMPOS_RETENCION.every(({ campo }) => {
      const n = this.retencion()[campo];
      return Number.isInteger(n) && n >= MINIMOS_RETENCION_COPIA[campo] && n <= TOPES_RETENCION_COPIA[campo];
    }),
  );

  readonly cambiaCuenta = computed(() => this.cuentaLeida()?.ok === true);
  readonly cambiaBucket = computed(() => this.bucketNormalizado() !== null && this.bucketNormalizado() !== (this.vista()?.bucket ?? null));
  readonly cambiaHora = computed(() => this.horaValida() && this.hora() !== this.vista()?.hora);
  readonly cambiaRetencion = computed(() => {
    const r = this.vista()?.retencion;
    return !!r && CAMPOS_RETENCION.some(({ campo }) => this.retencion()[campo] !== r[campo]);
  });
  readonly pideCodigo = computed(() => this.cambiaCuenta() || this.cambiaBucket());
  readonly puedeGuardar = computed(
    () =>
      this.editable &&
      !this.guardando() &&
      (this.cambiaCuenta() || this.cambiaBucket() || this.cambiaHora() || this.cambiaRetencion()) &&
      this.cuentaLeida()?.ok !== false &&
      (this.bucket().trim() === '' || this.bucketNormalizado() !== null) &&
      this.horaValida() &&
      this.retencionValida() &&
      (!this.pideCodigo() || codigoValido(this.codigoSegundoFactor())),
  );

  readonly completa = computed(() => !!this.vista()?.cuentaServicio.guardada && !!this.vista()?.bucket);

  readonly estado = computed<EstadoConector | null>(() => {
    if (this.sinServidor()) return 'pendiente';
    const v = this.vista();
    if (!v) return null;
    if (v.activa) return v.ultima?.estado === 'error' ? 'falla' : 'conectado';
    if (this.completa()) return 'apagado';
    return v.cuentaServicio.guardada || v.bucket ? 'falta' : 'pendiente';
  });

  readonly resumen = computed(() => {
    // «Qué es» lo dice la fila (QUE_ES_CONECTOR); aquí, el estado de ahora o el primer paso.
    if (this.sinServidor()) return 'La copia en Google Cloud no está instalada en este servidor: aquí no hay nada que configurar. La copia de cada noche en el propio servidor sigue igual.';
    const v = this.vista();
    if (!v) return '';
    if (v.activa && v.ultima?.estado === 'error') return `La última copia no subió: ${v.ultima.mensaje} Pulsa «Probar conexión» para ver qué pasa.`;
    if (v.activa) return `Cada noche a las ${v.hora} sube la copia cifrada a «${v.bucket}».`;
    if (this.completa()) return 'Apagada: las copias se guardan solo en el servidor.';
    const faltan = [!v.cuentaServicio.guardada && 'la cuenta de servicio', !v.bucket && 'el bucket'].filter(Boolean);
    return v.cuentaServicio.guardada || v.bucket ? `Falta ${faltan.join(' y ')}.` : 'Para empezar, sube la clave de la cuenta de servicio y escribe el nombre del bucket.';
  });

  /** Por qué no se puede encender todavía; vacío si se puede (o ya está encendida). */
  readonly razonApagada = computed(() => {
    const v = this.vista();
    if (!v || v.activa) return '';
    if (!this.completa()) return 'Primero guarda la cuenta y el bucket.';
    if (this.resultado()?.ok !== true) return 'Se enciende después de una prueba buena.';
    return '';
  });

  readonly ultima = computed(() => {
    const u = this.vista()?.ultima;
    if (!u) return null;
    return { fecha: fechaHoraNegocio(u.fecha), estado: TEXTO_ULTIMA[u.estado], ok: u.estado === 'ok', tamano: tamanoLegible(u.tamanoBytes), mensaje: u.mensaje };
  });

  ngOnInit(): void {
    if (!this.visible) return;
    this.servicio.vistaCopiaExterna().subscribe({
      next: v => this.aplicar(v),
      error: (e: unknown) => {
        if (esNoEncontrado(e)) this.sinServidor.set(true);
        else this.error.set(mensajeDe(e, 'No pudimos leer la copia externa.'));
      },
    });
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

  cambiarCuenta(): void {
    this.cambiandoCuenta.set(true);
  }

  cancelarCuenta(): void {
    this.archivo.set('');
    this.nombreArchivo.set('');
    this.cambiandoCuenta.set(false);
  }

  ponerRetencion(campo: keyof RetencionCopiaExterna, evento: Event): void {
    const n = Number((evento.target as HTMLInputElement).value);
    this.retencion.update(r => ({ ...r, [campo]: n }));
  }

  guardar(): void {
    if (!this.puedeGuardar()) return;
    const cambio: CambioCopiaExterna = {};
    if (this.cambiaCuenta()) cambio.cuentaServicioJson = this.archivo();
    if (this.cambiaBucket()) cambio.bucket = this.bucketNormalizado();
    if (this.cambiaHora()) cambio.hora = this.hora();
    if (this.cambiaRetencion()) cambio.retencion = { ...this.retencion() };
    if (this.pideCodigo()) cambio.codigoSegundoFactor = this.codigoSegundoFactor();
    const probarDespues = this.pideCodigo();
    // El archivo sale del componente en el acto.
    this.archivo.set('');
    this.nombreArchivo.set('');
    this.enviar(cambio, 'Copia externa guardada.', probarDespues);
  }

  cancelar(): void {
    const v = this.vista();
    if (v) this.aplicar(v);
    this.cancelarCuenta();
    this.codigoSegundoFactor.set('');
    this.abierta.set(false);
  }

  cambiarActiva(activa: boolean): void {
    if (!this.editable || this.guardando()) return;
    if (activa) return this.enviar({ activa }, 'Copia externa encendida: desde esta noche sube la copia cifrada.', false);
    confirmar(this.dialogo, {
      titulo: 'Apagar la copia en Google Cloud',
      mensaje: 'Desde esta noche la copia de seguridad deja de subir a Google Cloud hasta que la vuelvas a encender. Las copias que ya están allá no se borran.',
      detalle: this.vista()?.bucket ?? undefined,
      textoConfirmar: 'Apagar',
      destructivo: true,
    }).subscribe(ok => {
      if (ok) this.enviar({ activa: false }, 'Copia externa apagada.', false);
    });
  }

  desconectar(): void {
    if (!this.editable || this.guardando()) return;
    confirmar(this.dialogo, {
      titulo: 'Desconectar la copia en Google Cloud',
      mensaje: 'Se borra la clave de la cuenta de servicio y la copia queda apagada. Las copias que ya están en la carpeta no se tocan.',
      detalle: this.vista()?.bucket ?? undefined,
      textoConfirmar: 'Desconectar',
      destructivo: true,
    }).subscribe(ok => {
      if (ok) this.enviar({ cuentaServicioJson: null }, 'La copia externa quedó desconectada.', false);
    });
  }

  probar(): void {
    if (this.probando()) return;
    this.probando.set(true);
    this.servicio.probarCopiaExterna().subscribe({
      next: r => {
        this.probando.set(false);
        this.resultado.set({ ok: r.ok, mensaje: r.mensaje, en: new Date().toISOString() });
      },
      error: (e: unknown) => {
        this.probando.set(false);
        this.resultado.set({ ok: false, mensaje: mensajeDe(e, 'No pudimos probar la conexión. Vuelve a intentarlo en un momento.') });
      },
    });
  }

  private enviar(cambio: CambioCopiaExterna, exito: string, probarDespues: boolean): void {
    this.guardando.set(true);
    const cambiaDestino = cambio.cuentaServicioJson !== undefined || cambio.bucket !== undefined;
    this.servicio.guardarCopiaExterna(cambio).subscribe({
      next: v => {
        this.guardando.set(false);
        this.codigoSegundoFactor.set('');
        // Con otra cuenta u otro bucket, la prueba anterior ya no vale.
        if (cambiaDestino) this.resultado.set(null);
        this.cancelarCuenta();
        this.aplicar(v);
        this.notificador.exito(exito);
        if (probarDespues && v.cuentaServicio.guardada && v.bucket) this.probar();
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private aplicar(v: VistaCopiaExterna): void {
    this.error.set(null);
    this.sinServidor.set(false);
    this.vista.set(v);
    this.bucket.set(v.bucket ?? '');
    this.hora.set(v.hora);
    this.retencion.set({ ...v.retencion });
  }
}
