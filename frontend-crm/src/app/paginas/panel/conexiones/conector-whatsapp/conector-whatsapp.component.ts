import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSlideToggleModule, type MatSlideToggleChange } from '@angular/material/slide-toggle';
import {
  AYUDAS_CONEXIONES,
  PATRON_CODIGO_PRUEBA_META,
  TEXTO_ENVIAR_CITAS_META,
  TEXTO_INTERRUPTOR_META_CAPI,
  TEXTO_CAPA_META,
  textoFaltaActivar,
  NOMBRE_LINEA_MAX,
  PASOS_CONECTOR,
  TEXTO_CONEXION_LINEA,
  TEXTO_ENTRADA_CRM,
  TEXTO_PASO_QUITAR,
  TEXTO_TIPO_LINEA,
  claveDeMeta,
  validarEntradaNumeroOficial,
  type EstadoConector,
  type EstadoConexiones,
  type EstadoWhatsappConexiones,
  type InformeQuitarLinea,
  type LineaWhatsapp,
  type PruebaEnvioMeta,
  type ResumenQuitarLinea,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { type DatosConfirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { LogoCanalComponent } from '../../../../core/shared/components/logo-canal/logo-canal.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { EstadoEnvioMetaComponent } from '../envio-meta/estado-envio-meta.component';
import { pedirMotivoApagarMeta } from '../envio-meta/motivo-apagar-meta';
import { ConexionesService } from '../conexiones.service';
import { FilaConectorComponent, type ResultadoPrueba } from '../fila-conector/fila-conector.component';
import { QuienConectaComponent } from '../quien-conecta/quien-conecta.component';
import { confirmar, erroresDeApi } from '../utilidades';

/** El formulario del número oficial, tal como se escribe. */
interface FormularioOficial {
  nombre: string;
  phoneNumberId: string;
  wabaId: string;
  clave: string;
}

const VACIO: FormularioOficial = { nombre: '', phoneNumberId: '', wabaId: '', clave: '' };

/** «Quitar esta línea» abierto en una línea: el resumen de lo que se borra, lo escrito y el resultado. */
interface Quitando {
  linea: LineaWhatsapp;
  cargando: boolean;
  resumen: ResumenQuitarLinea | null;
  escrito: string;
  enviando: boolean;
  error: string;
  informe: InformeQuitarLinea | null;
}

/** «Editar» (el nombre) o «Cambiar la clave» abierto en una línea oficial. */
interface Editando {
  bandejaId: number;
  modo: 'nombre' | 'clave';
  valor: string;
  error: string;
  guardando: boolean;
}

/** «Probar» el envío a Meta abierto en una línea. */
interface ProbandoMeta {
  bandejaId: number;
  codigo: string;
  enviando: boolean;
  error: string;
  resultado: PruebaEnvioMeta | null;
}

/** Como compara el servidor (`clave` de `numeros-qr.ts`): sin mayúsculas ni espacios a los lados. */
const comoClave = (t: string) => t.normalize('NFC').trim().toLocaleLowerCase('es');

/** «3 líneas», «1 número»… */
function cuantos(n: number, uno: string, varios: string): string {
  return `${n} ${n === 1 ? uno : varios}`;
}

/**
 * WhatsApp en «Conexiones», con el modelo «ocupado / disponible» por canal.
 *  · «WhatsApp API oficial»: cada línea conectada (nombre, número, estado, si entra al CRM y si la atiende la IA) con
 *    Editar (nombre), Cambiar la clave y Quitar; y aparte «Agregar otra línea» (se pueden tener varias). Sin tope propio.
 *  · «WhatsApp por QR»: cada número con su estado, «Registrar en el CRM» y Quitar; «2 de 10 en uso» y «Agregar otra
 *    línea» (se escanea en Chatwoot) hasta el tope. Nunca llevan IA.
 *  · «Otras líneas»: la de pruebas y las de otro proveedor, si hay.
 * «Quién puede conectar números»: el permiso «Conexiones», compacto (`quien-conecta`).
 * cada canal es una fila a todo lo ancho (`fila-conector`), como pidió el negocio.
 * La IA: una sola línea a la vez (el servidor apaga la anterior); al encender otra se pide confirmar.
 */
@Component({
  selector: 'app-conector-whatsapp',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    MatButtonModule,
    MatDialogModule,
    MatSlideToggleModule,
    AyudaComponent,
    LogoCanalComponent,
    FilaConectorComponent,
    QuienConectaComponent,
    EstadoEnvioMetaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './conector-whatsapp.component.html',
  styleUrl: './conector-whatsapp.component.scss',
})
export class ConectorWhatsappComponent {
  private servicio = inject(ConexionesService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private sesion = inject(SesionService);

  /**
   * el envío a Meta de una línea lo cambian y lo prueban solo quienes cambian el de la cuenta (Dirección y
   * Administración, `ajuste:cuenta`; la API exige lo mismo). Los demás lo ven sin interruptor.
   */
  readonly puedeCambiarMeta = puedeEscribir(this.sesion, 'ajuste:cuenta');
  /** Qué implica el envío a Meta, en una línea (la misma frase de siempre). */
  readonly textoMetaCapi = TEXTO_INTERRUPTOR_META_CAPI;
  readonly TEXTO_META = TEXTO_ENVIAR_CITAS_META;

  readonly whatsapp = input.required<EstadoWhatsappConexiones>();
  readonly puedeEditar = input(false);
  /** El hub está volviendo a medir las líneas. */
  readonly midiendo = input(false);
  /** Lo que devolvió el servidor tras un cambio (la IA de una línea, editar, registrar). */
  readonly actualizado = output<EstadoConexiones>();
  /** Pide volver a leer (`true`: midiendo de nuevo en Chatwoot). */
  readonly recargar = output<boolean>();

  readonly PASOS = PASOS_CONECTOR;
  readonly AYUDAS = AYUDAS_CONEXIONES;
  readonly TIPO = TEXTO_TIPO_LINEA;
  readonly CONEXION = TEXTO_CONEXION_LINEA;
  readonly ENTRADA = TEXTO_ENTRADA_CRM;
  readonly PASO_QUITAR = TEXTO_PASO_QUITAR;
  readonly NOMBRE_MAX = NOMBRE_LINEA_MAX;

  readonly cambiandoIa = signal<number | null>(null);
  readonly cambiandoMeta = signal<number | null>(null);
  /** Mientras se cambia el envío a Meta de todo el negocio. */
  readonly cambiandoCuenta = signal(false);
  /** el aviso tras activar una línea con una capa de arriba sin activar. */
  readonly avisoMeta = signal<{ bandejaId: number; texto: string } | null>(null);
  readonly probandoMeta = signal<ProbandoMeta | null>(null);
  readonly cambiandoCrm = signal<number | null>(null);
  readonly quitando = signal<Quitando | null>(null);
  readonly editando = signal<Editando | null>(null);
  readonly formulario = signal<FormularioOficial | null>(null);
  readonly errores = signal<Record<string, string>>({});
  readonly probando = signal(false);
  readonly conectando = signal(false);
  readonly resultadoOficial = signal<ResultadoPrueba | null>(null);

  private readonly deTipo = (...tipos: LineaWhatsapp['tipo'][]) => computed(() => this.whatsapp().lineas.filter(l => tipos.includes(l.tipo)));
  readonly oficiales = this.deTipo('oficial');
  readonly qr = this.deTipo('qr');
  readonly otras = this.deTipo('pruebas', 'otro');

  readonly sinChatwoot = computed(() => {
    const w = this.whatsapp();
    if (w.chatwoot === 'sin_configurar') return 'El CRM no está conectado a Chatwoot, la bandeja de las asesoras: mientras tanto aquí no se ven ni se agregan líneas.';
    if (w.chatwoot === 'sin_respuesta') return 'Chatwoot no responde. Vuelve a intentarlo en un momento.';
    return null;
  });

  // Los textos de una fila (la fila es una plantilla: su `l` llega sin tipo, así que se pasa por aquí).
  textoTipo(l: LineaWhatsapp): string {
    return this.TIPO[l.tipo];
  }

  textoConexion(l: LineaWhatsapp): string {
    return this.CONEXION[l.conexion.estado];
  }

  textoEntrada(l: LineaWhatsapp): string {
    return this.ENTRADA[l.crm.entrada];
  }

  medir(): void {
    this.recargar.emit(true);
  }

  // ── La IA (una sola línea a la vez) ──────────────────────────────────────

  /** La línea de WhatsApp (no la de pruebas) que hoy tiene la IA, si hay. */
  private conIa(salvo: number): LineaWhatsapp | null {
    return this.whatsapp().lineas.find(l => l.bandejaId !== salvo && l.tipo !== 'pruebas' && l.ia.encendida === true) ?? null;
  }

  alternarIa(l: LineaWhatsapp): void {
    if (!this.puedeEditar() || !l.ia.disponible || l.ia.encendida === null || this.cambiandoIa() !== null) return;
    const encender = !l.ia.encendida;
    const enviar = () => {
      this.cambiandoIa.set(l.bandejaId);
      this.servicio.cambiarIa(l.bandejaId, encender).subscribe({
        next: e => {
          this.cambiandoIa.set(null);
          this.actualizado.emit(e);
          this.notificador.exito(encender ? `La IA atiende ahora «${l.nombre}».` : `La IA quedó apagada en «${l.nombre}».`);
        },
        error: fallo => {
          this.cambiandoIa.set(null);
          this.notificador.error(fallo, 'No pudimos cambiar la IA en esa línea.');
        },
      });
    };
    const anterior = encender && l.tipo !== 'pruebas' ? this.conIa(l.bandejaId) : null;
    if (encender && !anterior) return enviar();
    const datos: DatosConfirmar = anterior
      ? {
          titulo: 'Pasar la IA a esta línea',
          mensaje: `Solo una línea puede tener la IA. Se apaga en «${anterior.nombre}» (sus conversaciones pasan a las asesoras) y se enciende en esta.`,
          detalle: l.nombre,
          textoConfirmar: 'Pasar la IA',
          destructivo: true,
        }
      : {
          titulo: 'Apagar la IA en esta línea',
          mensaje: 'Las conversaciones que llevaba la IA pasan a las asesoras. La IA no vuelve sola: hay que encenderla de nuevo aquí.',
          detalle: l.nombre,
          textoConfirmar: 'Apagar',
          destructivo: true,
        };
    confirmar(this.dialogo, datos).subscribe(si => {
      if (si) enviar();
    });
  }

  /** Qué dice la fila de la IA cuando no tiene interruptor. */
  textoSinIa(l: LineaWhatsapp): string {
    if (l.tipo === 'qr') return 'Sin IA: la atienden las asesoras';
    return 'La IA no está disponible en esta línea';
  }

  // ── Enviar citas a Meta ──────────────────────────────────────────

  /** Cuántas líneas tienen el envío activo (la capa Línea del bloque de arriba). */
  readonly lineasMetaActivas = computed(() => this.whatsapp().lineas.filter(l => l.meta.activo).length);

  /**
   * Por qué no sale a Meta, en una frase que no contradice el interruptor de la línea: encendida aquí, lo que falta
   * arriba; apagada, que está apagada (y lo que además falta arriba).
   */
  textoFaltaMeta(l: LineaWhatsapp): string {
    const arriba = l.meta.falta.filter(c => c !== 'linea').map(c => TEXTO_CAPA_META[c]);
    const lista = arriba.length > 1 ? `${arriba.slice(0, -1).join(', ')} y ${arriba.at(-1)}` : (arriba[0] ?? '');
    if (l.meta.activo) return `Encendido en esta línea, pero no sale nada hasta activar ${lista}, arriba en «Estado real del envío a Meta».`;
    return arriba.length ? `Apagado en esta línea. Además falta activar ${lista}.` : 'Apagado en esta línea.';
  }

  /** Activar exige el nivel General no inactivo; desactivar, siempre se puede. */
  metaBloqueada(l: LineaWhatsapp): boolean {
    if (!this.puedeCambiarMeta || this.cambiandoMeta() !== null) return true;
    return !l.meta.activo && this.whatsapp().meta.general.estado === 'inactivo';
  }

  alternarMeta(l: LineaWhatsapp, cambio: MatSlideToggleChange): void {
    const encender = cambio.checked;
    if (this.metaBloqueada(l)) {
      cambio.source.checked = l.meta.activo;
      return;
    }
    if (encender) {
      this.enviarMeta(l, cambio, true, null);
      return;
    }
    // Apagar pide el motivo (va en el correo a marketing); si se cancela, la línea sigue activa.
    this.cambiandoMeta.set(l.bandejaId);
    pedirMotivoApagarMeta(this.dialogo, { linea: l.nombre }, this.whatsapp().meta.avisosMarketing ?? 0).subscribe(motivo => {
      this.cambiandoMeta.set(null);
      if (motivo) this.enviarMeta(l, cambio, false, motivo);
      else cambio.source.checked = l.meta.activo;
    });
  }

  private enviarMeta(l: LineaWhatsapp, cambio: MatSlideToggleChange, encender: boolean, motivo: string | null): void {
    this.cambiandoMeta.set(l.bandejaId);
    this.avisoMeta.set(null);
    this.servicio.cambiarMetaLinea(l.bandejaId, encender, motivo).subscribe({
      next: e => {
        this.cambiandoMeta.set(null);
        this.actualizado.emit(e);
        const nueva = e.whatsapp.lineas.find(x => x.bandejaId === l.bandejaId);
        const arriba = (nueva?.meta.falta ?? []).filter(c => c !== 'linea');
        if (encender && arriba.length) {
          // Nada oculto: activo aquí, pero una capa de arriba lo frena.
          const texto = `Quedó activo en esta línea. No se envía hasta ${textoFaltaActivar(arriba).replace('Falta activar', 'activar')}.`;
          this.avisoMeta.set({ bandejaId: l.bandejaId, texto });
          this.notificador.aviso(texto);
        } else {
          const avisados = encender || !e.whatsapp.meta.avisosMarketing ? '' : ' Le avisamos a marketing por correo.';
          this.notificador.exito(encender ? `«${l.nombre}» envía las citas a Meta.` : `«${l.nombre}» ya no envía citas a Meta.${avisados}`);
        }
      },
      error: fallo => {
        this.cambiandoMeta.set(null);
        cambio.source.checked = l.meta.activo;
        this.notificador.error(fallo, 'No pudimos cambiar el envío a Meta de esa línea.');
      },
    });
  }

  /** El interruptor de todo el negocio: encender exige el nivel General no inactivo; apagar, siempre se puede. */
  readonly cuentaMetaBloqueada = computed(() => {
    if (!this.puedeCambiarMeta || this.cambiandoCuenta()) return true;
    const m = this.whatsapp().meta;
    return !m.cuenta.activo && m.general.estado === 'inactivo';
  });

  /** «Último cambio: 18 nov, 9:00, por Ana.» o null si nunca se cambió. */
  readonly ultimoCambioCuenta = computed(() => {
    const c = this.whatsapp().meta.cuenta;
    if (!c.cambiadoEn) return null;
    return `Último cambio: ${fechaHoraNegocio(c.cambiadoEn)}${c.cambiadoPor ? `, por ${c.cambiadoPor}` : ''}.`;
  });

  alternarMetaCuenta(cambio: MatSlideToggleChange): void {
    const actual = this.whatsapp().meta.cuenta.activo;
    if (this.cuentaMetaBloqueada()) {
      cambio.source.checked = actual;
      return;
    }
    if (cambio.checked) {
      this.enviarMetaCuenta(cambio, true, null);
      return;
    }
    // Apagar pide el motivo (va en el correo a marketing); si se cancela, sigue encendido.
    this.cambiandoCuenta.set(true);
    pedirMotivoApagarMeta(this.dialogo, { cuenta: true }, this.whatsapp().meta.avisosMarketing ?? 0).subscribe(motivo => {
      this.cambiandoCuenta.set(false);
      if (motivo) this.enviarMetaCuenta(cambio, false, motivo);
      else cambio.source.checked = actual;
    });
  }

  private enviarMetaCuenta(cambio: MatSlideToggleChange, encender: boolean, motivo: string | null): void {
    this.cambiandoCuenta.set(true);
    this.servicio.cambiarMetaCuenta(encender, motivo).subscribe({
      next: () => {
        this.cambiandoCuenta.set(false);
        const avisados = encender || !this.whatsapp().meta.avisosMarketing ? '' : ' Le avisamos a marketing por correo.';
        this.notificador.exito(encender ? 'Envío a Meta encendido para el negocio.' : `Envío a Meta apagado para el negocio.${avisados}`);
        this.recargar.emit(false);
      },
      error: fallo => {
        this.cambiandoCuenta.set(false);
        cambio.source.checked = this.whatsapp().meta.cuenta.activo;
        this.notificador.error(fallo, 'No pudimos cambiar el envío a Meta del negocio.');
      },
    });
  }

  /** Lo que falta para poder probar (sin llamar al servidor); null si se puede. */
  readonly faltaParaProbar = computed(() => {
    const g = this.whatsapp().meta.general;
    if (g.estado === 'inactivo') return 'Falta activar: General. La prueba necesita el nivel General en «Activo» o «Solo pruebas».';
    if (!g.paginaConfigurada) return 'La conexión con la página del negocio no está configurada.';
    if (!g.contactoPrueba) return 'Falta el contacto de prueba del equipo.';
    return null;
  });

  abrirProbar(l: LineaWhatsapp): void {
    if (!this.puedeCambiarMeta) return;
    this.editando.set(null);
    this.quitando.set(null);
    this.probandoMeta.set({ bandejaId: l.bandejaId, codigo: this.whatsapp().meta.codigoPrueba ?? '', enviando: false, error: '', resultado: null });
  }

  escribirCodigo(evento: Event): void {
    const p = this.probandoMeta();
    if (p) this.probandoMeta.set({ ...p, codigo: (evento.target as HTMLInputElement).value, error: '' });
  }

  cerrarProbar(): void {
    if (!this.probandoMeta()?.enviando) this.probandoMeta.set(null);
  }

  enviarPrueba(): void {
    const p = this.probandoMeta();
    if (!p || p.enviando || this.faltaParaProbar()) return;
    const codigo = p.codigo.trim();
    if (!PATRON_CODIGO_PRUEBA_META.test(codigo)) {
      this.probandoMeta.set({ ...p, error: 'Copia el código tal cual aparece en Meta (por ejemplo TEST12345).' });
      return;
    }
    this.probandoMeta.set({ ...p, codigo, enviando: true, error: '', resultado: null });
    this.servicio.probarMetaLinea(p.bandejaId, codigo).subscribe({
      next: resultado => this.probandoMeta.update(x => (x && x.bandejaId === p.bandejaId ? { ...x, enviando: false, resultado } : x)),
      error: fallo => {
        const e = erroresDeApi(fallo);
        this.probandoMeta.update(x => (x && x.bandejaId === p.bandejaId ? { ...x, enviando: false, error: e['codigoPrueba'] || e['general'] || 'No pudimos enviar la prueba.' } : x));
      },
    });
  }

  /** El resultado de la página, en una línea. */
  textoPagina(r: PruebaEnvioMeta): string {
    return r.pagina.recibido ? 'Página del negocio: recibido.' : `Página del negocio: ${r.pagina.mensaje}`;
  }

  /** Lo que dijo Meta, según el registro de la página. */
  textoMeta(r: PruebaEnvioMeta): string {
    const m = r.meta;
    if (!r.pagina.recibido) return 'Meta: no se envió.';
    if (!m || !m.encontrado) return 'Meta: sin respuesta todavía. Revísalo en el Administrador de eventos › Probar eventos.';
    if (m.duplicado) return 'Meta: este contacto de prueba ya se probó hoy. Vuelve a probar mañana.';
    if (m.eventosRecibidos !== null && m.eventosRecibidos >= 1) return `Meta: recibido (${m.eventosRecibidos === 1 ? '1 evento' : `${m.eventosRecibidos} eventos`}).`;
    if (m.error) return `Meta: rechazado. ${m.error}`;
    return 'Meta respondió, pero sin confirmar el evento. Revísalo en el Administrador de eventos › Probar eventos.';
  }

  // ── Entra al CRM ──────────────────────────────────────────────────

  alternarCrm(l: LineaWhatsapp): void {
    if (!this.puedeEditar() || !l.crm.cambiable || this.cambiandoCrm() !== null) return;
    const incluir = l.crm.entrada === 'no';
    const datos: DatosConfirmar = incluir
      ? { titulo: 'Registrar esta línea en el CRM', mensaje: this.AYUDAS.registrarCrm, detalle: l.nombre, textoConfirmar: 'Registrar' }
      : { titulo: 'Dejar de registrar esta línea', mensaje: 'Las conversaciones nuevas de esta línea dejan de entrar al CRM. Lo que ya entró se queda.', detalle: l.nombre, textoConfirmar: 'Dejar de registrar', destructivo: true };
    confirmar(this.dialogo, datos).subscribe(si => {
      if (!si) return;
      this.cambiandoCrm.set(l.bandejaId);
      this.servicio.cambiarCrm(l.bandejaId, incluir).subscribe({
        next: e => {
          this.cambiandoCrm.set(null);
          this.actualizado.emit(e);
          this.notificador.exito(incluir ? `«${l.nombre}» ya entra al CRM. Sus conversaciones aparecen en unos minutos.` : `«${l.nombre}» dejó de entrar al CRM.`);
        },
        error: fallo => {
          this.cambiandoCrm.set(null);
          this.notificador.error(fallo, 'No pudimos cambiar si esa línea entra al CRM.');
        },
      });
    });
  }

  // ── Editar y cambiar la clave ────────────────────────────────────

  abrirEditar(l: LineaWhatsapp, modo: Editando['modo']): void {
    if (!this.puedeEditar() || !l.editar.disponible) return;
    this.quitando.set(null);
    this.editando.set({ bandejaId: l.bandejaId, modo, valor: modo === 'nombre' ? l.nombre : '', error: '', guardando: false });
  }

  escribirEditar(evento: Event): void {
    const e = this.editando();
    if (e) this.editando.set({ ...e, valor: (evento.target as HTMLInputElement).value, error: '' });
  }

  cerrarEditar(): void {
    if (!this.editando()?.guardando) this.editando.set(null);
  }

  guardarEditar(): void {
    const e = this.editando();
    if (!e || e.guardando) return;
    const valor = e.valor.trim();
    if (e.modo === 'nombre' && (valor.length < 3 || valor.length > NOMBRE_LINEA_MAX)) {
      this.editando.set({ ...e, error: `Entre 3 y ${NOMBRE_LINEA_MAX} caracteres.` });
      return;
    }
    if (e.modo === 'clave' && !claveDeMeta(valor)) {
      this.editando.set({ ...e, error: 'Pega la clave de acceso completa, sin espacios.' });
      return;
    }
    this.editando.set({ ...e, guardando: true, error: '' });
    this.servicio.editarOficial(e.bandejaId, e.modo === 'nombre' ? { nombre: valor } : { clave: valor }).subscribe({
      next: estado => {
        this.editando.set(null);
        this.actualizado.emit(estado);
        this.notificador.exito(e.modo === 'nombre' ? 'El nombre quedó cambiado.' : 'La clave quedó cambiada. Meta la reconoció.');
      },
      error: fallo => {
        const m = erroresDeApi(fallo);
        this.editando.set({ ...e, guardando: false, error: m['nombre'] || m['clave'] || m['general'] || 'No pudimos guardar el cambio.' });
      },
    });
  }

  // ── Quitar esta línea ─────────────────────────────────────────────

  abrirQuitar(l: LineaWhatsapp): void {
    if (!this.puedeEditar() || !l.quitar.disponible || this.quitando()?.enviando) return;
    this.editando.set(null);
    this.quitando.set({ linea: l, cargando: true, resumen: null, escrito: '', enviando: false, error: '', informe: null });
    this.servicio.resumenQuitar(l.bandejaId).subscribe({
      next: resumen => this.quitando.update(q => (q && q.linea.bandejaId === l.bandejaId ? { ...q, cargando: false, resumen } : q)),
      error: fallo => this.quitando.update(q => (q && q.linea.bandejaId === l.bandejaId ? { ...q, cargando: false, error: erroresDeApi(fallo)['general'] ?? 'No pudimos contar lo que se borra.' } : q)),
    });
  }

  cerrarQuitar(): void {
    const q = this.quitando();
    if (q?.enviando) return;
    this.quitando.set(null);
    if (q?.informe) this.recargar.emit(true);
  }

  escribirQuitar(evento: Event): void {
    const q = this.quitando();
    if (q) this.quitando.set({ ...q, escrito: (evento.target as HTMLInputElement).value, error: '' });
  }

  /** El nombre escrito coincide con el de la línea (como lo compara el servidor). */
  readonly nombreCoincide = computed(() => {
    const q = this.quitando();
    return !!q?.resumen && comoClave(q.escrito) === comoClave(q.resumen.nombre);
  });

  /** Último paso de «Quitar»: el panel ya contó lo que se borra y pidió el nombre; el overlay rojo lo repite antes de borrar. */
  confirmarQuitar(): void {
    const q = this.quitando();
    if (!q?.resumen || q.enviando || !this.nombreCoincide()) return;
    const r = q.resumen;
    const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
    confirmar(this.dialogo, {
      titulo: 'Quitar esta línea',
      mensaje: `Se borran ${plural(r.conversaciones, 'conversación', 'conversaciones')}, ${plural(r.contactos, 'contacto', 'contactos')} y ${plural(r.leads, 'lead', 'leads')} que solo eran de esta línea.${r.tipo === 'qr' ? ' El celular queda desconectado.' : ' La cuenta de WhatsApp Business en Meta no se toca.'} Los contactos que también escriben por otra línea se conservan. No se puede deshacer.`,
      detalle: r.nombre,
      textoConfirmar: 'Quitar la línea',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.quitarYa();
    });
  }

  private quitarYa(): void {
    const q = this.quitando();
    if (!q?.resumen || q.enviando) return;
    this.quitando.set({ ...q, enviando: true, error: '' });
    this.servicio.quitarLinea(q.linea.bandejaId, q.escrito).subscribe({
      next: informe => {
        this.quitando.update(x => (x ? { ...x, enviando: false, informe } : x));
        if (informe.completo) this.notificador.exito(`«${q.resumen?.nombre}» quedó quitada.`);
      },
      error: fallo => {
        const e = erroresDeApi(fallo);
        this.quitando.update(x => (x ? { ...x, enviando: false, error: e['confirmacion'] || e['general'] || 'No pudimos quitar la línea.' } : x));
      },
    });
  }

  // ── API oficial ───────────────────────────────────────────────────────────

  readonly estadoOficial = computed<EstadoConector>(() => {
    if (this.sinChatwoot()) return this.whatsapp().chatwoot === 'sin_respuesta' ? 'falla' : 'falta';
    if (!this.whatsapp().agregarOficial.activo && !this.oficiales().length) return 'apagado';
    return this.oficiales().length ? 'conectado' : 'pendiente';
  });

  readonly usoOficial = computed(() => cuantos(this.whatsapp().limites.oficial.enUso, 'línea en uso', 'líneas en uso'));

  readonly resumenOficial = computed(() => {
    const sin = this.sinChatwoot();
    if (sin) return sin;
    const a = this.whatsapp().agregarOficial;
    const n = this.oficiales().length;
    if (a.activo) return n ? `${cuantos(n, 'línea conectada', 'líneas conectadas')} por la API oficial de Meta.` : 'Ninguna línea conectada. Para agregar una se piden tres datos de Meta.';
    // Agregar una línea oficial depende de un interruptor del servidor: apagado, no se ofrece ni se manda a pedirlo.
    return n ? `${cuantos(n, 'línea conectada', 'líneas conectadas')} por la API oficial de Meta.` : 'Ninguna línea conectada por la API oficial de Meta.';
  });

  abrirFormulario(): void {
    this.formulario.set({ ...VACIO });
    this.errores.set({});
    this.resultadoOficial.set(null);
  }

  cancelar(): void {
    this.formulario.set(null);
    this.errores.set({});
    this.resultadoOficial.set(null);
  }

  escribir(campo: keyof FormularioOficial, evento: Event): void {
    const f = this.formulario();
    if (!f) return;
    this.formulario.set({ ...f, [campo]: (evento.target as HTMLInputElement).value });
    if (this.errores()[campo]) this.errores.set({ ...this.errores(), [campo]: '' });
    this.resultadoOficial.set(null);
  }

  /** Valida como el servidor; con errores, los enseña y no llama a nadie. */
  private entrada() {
    const f = this.formulario();
    if (!f) return null;
    const { valor, detalles } = validarEntradaNumeroOficial(f);
    if (!valor) {
      this.errores.set(Object.fromEntries(detalles.map(d => [d.campo, d.mensaje])));
      return null;
    }
    // Lo que se tomó del enlace o del texto, a la vista.
    this.formulario.set({ ...f, phoneNumberId: valor.phoneNumberId, wabaId: valor.wabaId });
    this.errores.set({});
    return valor;
  }

  probarOficial(): void {
    if (!this.formulario()) return this.medir();
    const valor = this.entrada();
    if (!valor) return;
    this.probando.set(true);
    this.resultadoOficial.set(null);
    this.servicio.probarNumeroOficial(valor).subscribe({
      next: p => {
        this.probando.set(false);
        this.resultadoOficial.set({ ok: true, mensaje: `Meta reconoce el ${p.numero}${p.nombreVerificado ? ` («${p.nombreVerificado}»)` : ''}. Se llamará «${p.nombrePropuesto}».` });
      },
      error: fallo => {
        this.probando.set(false);
        const e = erroresDeApi(fallo);
        this.errores.set(e);
        this.resultadoOficial.set({ ok: false, mensaje: e['general'] || 'Revisa los datos marcados.' });
      },
    });
  }

  conectarOficial(): void {
    const valor = this.entrada();
    if (!valor) return;
    this.conectando.set(true);
    this.servicio.conectarNumeroOficial(valor).subscribe({
      next: r => {
        this.conectando.set(false);
        this.formulario.set(null);
        this.resultadoOficial.set(
          r.estado.conectado
            ? { ok: true, mensaje: `«${r.linea.nombre}» quedó conectada. Agrega en Chatwoot a las asesoras que la van a atender.` }
            : { ok: false, mensaje: `«${r.linea.nombre}» quedó creada, pero falta algo: ${r.estado.motivo ?? 'revísala en Chatwoot.'}` },
        );
        this.recargar.emit(true);
      },
      error: fallo => {
        this.conectando.set(false);
        const e = erroresDeApi(fallo);
        this.errores.set(e);
        this.resultadoOficial.set({ ok: false, mensaje: e['general'] || 'Revisa los datos marcados.' });
      },
    });
  }

  // ── QR ────────────────────────────────────────────────────────────────────

  readonly qrLleno = computed(() => {
    const l = this.whatsapp().limites.qr;
    return l.enUso >= l.maximo;
  });
  readonly usoQr = computed(() => {
    const l = this.whatsapp().limites.qr;
    return `${l.enUso} de ${l.maximo} en uso`;
  });
  readonly estadoQr = computed<EstadoConector>(() => {
    if (this.sinChatwoot()) return this.whatsapp().chatwoot === 'sin_respuesta' ? 'falla' : 'falta';
    return this.qr().length ? 'conectado' : 'pendiente';
  });
  readonly resumenQr = computed(() => {
    const sin = this.sinChatwoot();
    if (sin) return sin;
    const n = this.qr().length;
    if (this.qrLleno()) return `${cuantos(n, 'número', 'números')} por QR: se llegó al tope. Para conectar otro, quita uno.`;
    return n ? `${cuantos(n, 'número conectado', 'números conectados')} con el WhatsApp del celular. Sin IA: los atienden las asesoras.` : 'Ningún número por QR. Se conectan escaneando un código con el celular.';
  });
}
