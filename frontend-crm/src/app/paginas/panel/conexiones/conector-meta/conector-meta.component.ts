import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import {
  AYUDAS_CONEXIONES,
  PASOS_CONECTOR,
  TEXTO_ESTADO_CUENTA_META,
  claveDeMeta,
  type CuentaMetaConexion,
  type EntradaCuentaMeta,
  type EstadoConector,
  type EstadoMetaConexion,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { LogoCanalComponent } from '../../../../core/shared/components/logo-canal/logo-canal.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { CampoSecretoComponent } from '../campos/campos';
import { ConexionesService } from '../conexiones.service';
import { FilaConectorComponent } from '../fila-conector/fila-conector.component';
import type { ResultadoPrueba } from '../fila-conector/fila-conector.component';
import { confirmar, erroresDeApi, mensajeDe } from '../utilidades';

type CanalMeta = EntradaCuentaMeta['canal'];

const NOMBRE: Readonly<Record<CanalMeta, { red: string; cuenta: string; cuentas: string; conectar: string }>> = {
  facebook: { red: 'Facebook', cuenta: 'página', cuentas: 'páginas', conectar: 'Conectar página' },
  instagram: { red: 'Instagram', cuenta: 'cuenta', cuentas: 'cuentas', conectar: 'Conectar cuenta' },
};

/**
 * «Redes» en «Conexiones»: tres filas.
 *  1. «App de Meta» (paso 1): el App ID y la clave secreta de la app del negocio, con enlace a Mis apps de Meta. La
 *     clave secreta solo se escribe («Guardada», «Cambiar»).
 *  2. «Facebook» y «Instagram» (paso 2): las páginas y cuentas conectadas (varias), cada una con su estado, si tiene
 *     mensajes en Chatwoot y si la atiende la IA, y «Quitar» (con confirmación); «Conectar página/cuenta» pide la clave
 *     de la página. Sin la app, «Conectar» queda deshabilitado y dice que primero va el paso 1.
 * Nada lo hace «el equipo técnico»: el negocio pega los datos que pide Meta. Qué responde la IA y las reglas de
 * comentarios están en «Respuestas y reglas» (enlace en la cabecera de la sección).
 *
 * usa el contrato de `@bizzgrowth-crm/contratos` (`meta.app`, `meta.cuentas`): la app con si Chatwoot ya la tiene y lo
 * que se pega en los avisos de Meta (dirección y texto de verificación, con «Copiar»), «Probar conexión» y «Desconectar»;
 * las cuentas salen de las bandejas de Chatwoot (también las conectadas allí). Tras cada cambio pide a la página que
 * vuelva a leer.
 */
@Component({
  selector: 'app-conector-meta',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, AyudaComponent, LogoCanalComponent, IconoComponent, FilaConectorComponent, CampoSecretoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './conector-meta.component.html',
  styleUrl: './conector-meta.component.scss',
})
export class ConectorMetaComponent {
  private servicio = inject(ConexionesService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  /** `meta` de `GET /api/conexiones`. */
  readonly meta = input.required<EstadoMetaConexion>();
  readonly puedeEditar = input(false);
  /** Pide a la página que vuelva a leer `GET /api/conexiones`. */
  readonly recargar = output<void>();

  readonly PASOS = PASOS_CONECTOR;
  readonly AYUDAS = AYUDAS_CONEXIONES;
  readonly NOMBRE = NOMBRE;
  readonly CANALES: readonly CanalMeta[] = ['facebook', 'instagram'];

  readonly TEXTO_ESTADO = TEXTO_ESTADO_CUENTA_META;
  readonly app = computed(() => this.meta().app);

  // ── Paso 1: la app ──
  readonly appAbierta = signal(false);
  readonly appId = signal('');
  readonly appSecret = signal('');
  readonly guardandoApp = signal(false);
  readonly erroresApp = signal<Record<string, string>>({});
  readonly appIdValido = computed(() => /^\d{5,25}$/.test(this.appId().trim()));
  readonly puedeGuardarApp = computed(() => this.puedeEditar() && !this.guardandoApp() && this.appIdValido() && this.appSecret().trim().length >= 16);

  readonly estadoApp = computed<EstadoConector>(() => (this.app().configurada ? 'conectado' : 'pendiente'));
  /** Si Chatwoot ya tiene la app, dicho en neutro (la recibe del CRM cada pocos minutos). */
  readonly textoChatwoot = computed(() => {
    const a = this.app();
    if (!a.configurada) return '';
    return a.chatwoot === 'aplicada' ? 'Chatwoot ya la tiene.' : a.chatwoot === 'pendiente' ? 'Chatwoot la recibe en unos minutos.' : 'No pudimos comprobar si Chatwoot ya la tiene.';
  });
  readonly resumenApp = computed(() =>
    this.app().configurada
      ? `App guardada${this.app().appIdFinal ? ` (identificador ••••${this.app().appIdFinal})` : ''}. ${this.textoChatwoot()} Ya puedes conectar páginas y cuentas.`
      : 'Pega el identificador y la clave secreta de la app de Meta del negocio.',
  );
  readonly probandoApp = signal(false);
  readonly resultadoApp = signal<ResultadoPrueba | null>(null);
  readonly quitandoApp = signal(false);

  // ── Paso 2: las cuentas ──
  readonly abierto = signal<CanalMeta | null>(null);
  readonly token = signal('');
  readonly errorToken = signal('');
  readonly conectando = signal(false);
  readonly quitando = signal<string | null>(null);

  cuentasDe(canal: CanalMeta): CuentaMetaConexion[] {
    return this.meta().cuentas.filter(c => c.canal === canal);
  }

  estadoDe(canal: CanalMeta): EstadoConector {
    const cuentas = this.cuentasDe(canal);
    if (!cuentas.length) return 'pendiente';
    // «Volver a conectar» o «No llega a Chatwoot»: algo que funcionaba dejó de hacerlo. «Solo comentarios»: falta un paso.
    if (cuentas.some(c => c.estado === 'revisar' || c.estado === 'sin_bandeja')) return 'falla';
    return cuentas.every(c => this.conectada(c)) ? 'conectado' : 'falta';
  }

  resumenDe(canal: CanalMeta): string {
    const n = NOMBRE[canal];
    const cuentas = this.cuentasDe(canal);
    if (cuentas.length === 1) return `${cuentas[0]!.nombre}.`;
    if (cuentas.length > 1) return `${cuentas.length} ${n.cuentas} conectadas.`;
    // Sin la app, el botón «Conectar» está deshabilitado y dice por qué; «qué es» lo dice la fila: nada más que añadir.
    return this.app().configurada ? `Ninguna ${n.cuenta} conectada.` : '';
  }

  usoDe(canal: CanalMeta): string {
    const n = this.cuentasDe(canal).length;
    return n ? `${n} ${n === 1 ? NOMBRE[canal].cuenta : NOMBRE[canal].cuentas}` : '';
  }

  textoIa(c: CuentaMetaConexion): string {
    if (!c.ia.disponible) return 'Sin IA';
    return c.ia.encendida ? 'La atiende la IA' : 'IA apagada';
  }

  conectada(c: CuentaMetaConexion): boolean {
    return c.estado === 'conectada';
  }

  /** Copia la dirección o el texto de verificación de los avisos (para pegarlo en Meta). */
  copiar(texto: string, que: string): void {
    const ok = () => this.notificador.exito(`${que} quedó copiado.`);
    const mal = () => this.notificador.error('No pudimos copiarlo: selecciónalo y cópialo a mano.');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(texto).then(ok, mal);
    else mal();
  }

  // ── Paso 1 ──

  guardarApp(): void {
    if (!this.puedeGuardarApp()) return;
    const appSecret = this.appSecret().trim();
    this.appSecret.set('');
    this.guardandoApp.set(true);
    this.erroresApp.set({});
    this.servicio.guardarAppMeta(this.appId().trim(), appSecret).subscribe({
      next: () => {
        this.guardandoApp.set(false);
        this.appId.set('');
        this.appAbierta.set(false);
        this.notificador.exito('La app de Meta quedó guardada.');
        this.recargar.emit();
      },
      error: (fallo: unknown) => {
        this.guardandoApp.set(false);
        this.erroresApp.set(erroresDeApi(fallo));
      },
    });
  }

  /** «Probar conexión»: Meta vuelve a comprobar la app guardada. */
  probarApp(): void {
    if (this.probandoApp()) return;
    this.probandoApp.set(true);
    this.resultadoApp.set(null);
    this.servicio.probarAppMeta().subscribe({
      next: r => {
        this.probandoApp.set(false);
        this.resultadoApp.set({ ok: true, mensaje: `Meta reconoce la app${r.appNombre ? ` «${r.appNombre}»` : ''}.` });
      },
      error: (fallo: unknown) => {
        this.probandoApp.set(false);
        const e = erroresDeApi(fallo);
        this.resultadoApp.set({ ok: false, mensaje: e['appSecret'] ?? e['appId'] ?? e['general'] ?? mensajeDe(fallo, 'Meta no respondió.') });
      },
    });
  }

  /** «Desconectar» la app, con confirmación. */
  desconectarApp(): void {
    if (!this.puedeEditar() || this.quitandoApp()) return;
    confirmar(this.dialogo, {
      titulo: 'Desconectar la app de Meta',
      mensaje: 'Las páginas y cuentas dejan de recibir mensajes y comentarios hasta que vuelvas a pegar la app.',
      textoConfirmar: 'Desconectar',
      destructivo: true,
    }).subscribe(ok => {
      if (!ok) return;
      this.quitandoApp.set(true);
      this.servicio.quitarAppMeta().subscribe({
        next: () => {
          this.quitandoApp.set(false);
          this.appAbierta.set(false);
          this.notificador.exito('La app de Meta quedó desconectada.');
          this.recargar.emit();
        },
        error: (fallo: unknown) => {
          this.quitandoApp.set(false);
          this.notificador.error(fallo, 'No pudimos desconectarla.');
        },
      });
    });
  }

  cancelarApp(): void {
    this.appId.set('');
    this.appSecret.set('');
    this.erroresApp.set({});
    this.appAbierta.set(false);
  }

  // ── Paso 2 ──

  alternar(canal: CanalMeta, abierta: boolean): void {
    this.abierto.set(abierta ? canal : this.abierto() === canal ? null : this.abierto());
    this.token.set('');
    this.errorToken.set('');
  }

  conectar(canal: CanalMeta): void {
    const clave = claveDeMeta(this.token());
    if (!clave) {
      this.errorToken.set('Pega la clave de acceso de la página completa, sin espacios.');
      return;
    }
    this.token.set('');
    this.conectando.set(true);
    this.servicio.conectarCuentaMeta(canal, clave).subscribe({
      next: () => {
        this.conectando.set(false);
        this.abierto.set(null);
        this.notificador.exito(canal === 'facebook' ? 'La página quedó conectada.' : 'La cuenta quedó conectada.');
        this.recargar.emit();
      },
      error: (fallo: unknown) => {
        this.conectando.set(false);
        const e = erroresDeApi(fallo);
        this.errorToken.set(e['tokenPagina'] ?? e['clave'] ?? e['general'] ?? 'No pudimos conectarla.');
      },
    });
  }

  quitar(c: CuentaMetaConexion): void {
    if (!this.puedeEditar() || this.quitando()) return;
    confirmar(this.dialogo, {
      titulo: c.canal === 'facebook' ? 'Quitar la página' : 'Quitar la cuenta',
      mensaje: 'Se borran sus conversaciones en Chatwoot y deja de recibir mensajes y de responder comentarios. Lo que ya entró al CRM (leads y clientes) se queda. Puedes volver a conectarla cuando quieras.',
      detalle: c.nombre,
      textoConfirmar: 'Quitar',
      destructivo: true,
    }).subscribe(ok => {
      if (!ok) return;
      this.quitando.set(c.id);
      this.servicio.quitarCuentaMeta(c.id).subscribe({
        next: () => {
          this.quitando.set(null);
          this.notificador.exito('Quitada.');
          this.recargar.emit();
        },
        error: (fallo: unknown) => {
          this.quitando.set(null);
          this.notificador.error(fallo, 'No pudimos quitarla.');
        },
      });
    });
  }
}
