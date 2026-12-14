import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatNativeDateModule } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import type { ListaAccesosVista, RegistroAccesoVista } from '@bizzgrowth-crm/contratos';
import { TOPE_ACCESOS } from '@bizzgrowth-crm/contratos';
import { Observable } from 'rxjs';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { esDatoInterno } from './filtro-auditoria';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { ApiService } from '../../../core/shared/services/api.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { diaElegido } from './filtro-auditoria';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Qué pasó, en palabras. Lo que no esté aquí se enseña con su código sin guiones. */
export const ETIQUETA_EVENTO_ACCESO: Record<string, string> = {
  inicio_sesion: 'Inicio de sesión',
  inicio_fallido: 'Intento fallido',
  segundo_factor: 'Contraseña correcta, falta el código',
  cierre_sesion: 'Cierre de sesión',
  refresco: 'Sesión renovada',
  panel_abierto: 'Abrió Chatwoot',
  ia_linea_apagada: 'Apagó la IA de una línea',
  ia_linea_encendida: 'Encendió la IA de una línea',
  ia_linea_denegada: 'Intentó cambiar la IA de una línea (sin permiso)',
  ia_linea_fallida: 'Cambio de la IA de una línea que falló',
  ia_chat_apagada: 'Apagó la IA en una conversación',
  ia_chat_encendida: 'Encendió la IA en una conversación',
  ia_continua_desde_chatwoot: '«La IA continúa» en una conversación',
  kill_switch_activado: 'Apagó la IA (emergencia)',
  kill_switch_simulacro: 'Ensayo de apagado de la IA',
  kill_switch_reanudado: 'Volvió a encender la IA',
  meta_capi_panel: 'Cambió el envío a Meta',
  usuario_creado: 'Creó un usuario',
  usuario_actualizado: 'Cambió un usuario',
  usuario_eliminado: 'Eliminó un usuario',
  roles_asignados: 'Cambió el rol de un usuario',
  mfa_activado: 'Activó el código de seguridad',
  mfa_desactivado: 'Desactivó el código de seguridad',
  mfa_restablecido: 'Restableció el código de seguridad de otra persona',
  mfa_codigos_regenerados: 'Generó códigos de recuperación nuevos',
  mfa_equipos_olvidados: 'Olvidó los computadores recordados',
  politica_mfa_cambiada: 'Cambió quién debe tener el código de seguridad',
  promocion_creada: 'Creó una promoción',
  promocion_editada: 'Editó una promoción',
  promocion_encendida: 'Encendió una promoción',
  promocion_apagada: 'Apagó una promoción',
  lead_eliminado: 'Borró un lead',
  pipeline_eliminado: 'Eliminó un pipeline',
  pipeline_etapa_borrada: 'Borró una etapa',
  pipeline_accion_borrada: 'Borró una acción de etapa',
  ia_publicada: 'Publicó la configuración de la IA',
};

/** Por qué no entró. */
export const ETIQUETA_RESULTADO: Record<string, string> = {
  usuario_desconocido: 'correo que no existe',
  contrasena_incorrecta: 'contraseña incorrecta',
  bloqueado: 'cuenta bloqueada',
  inactivo: 'usuario inactivo',
  cuenta_archivada: 'negocio archivada',
  codigo_incorrecto: 'código de seguridad incorrecto',
  visto_en_base: 'visto en Chatwoot',
  sesion_desconocida: 'sesión ya cerrada',
};

const EQUIPO: Record<string, string> = { computador: 'Computador', celular: 'Celular', tableta: 'Tableta', desconocido: '' };

/**
 * TRAZABILIDAD: la pestaña «Accesos» de Auditoría. Inicios de sesión del CRM y de Chatwoot
 * (también los fallidos) y las acciones delicadas (la IA por línea y por chat, el apagado de emergencia, borrados,
 * usuarios y roles, el envío a Meta, promociones, la configuración de la IA), cada una con quién, cuándo, la IP, el
 * navegador y el equipo, y la marca del dispositivo. Solo lectura. La ven Dirección, Administración y Auditoría
 * (`auditoria:accesos`).
 *
 * Fechas, tipo y origen van al servidor al cambiar; persona e IP, al pulsar Enter o salir del campo (no en cada tecla).
 */
@Component({
  selector: 'app-accesos',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, MatButtonModule, MatDatepickerModule, MatNativeDateModule, EstadoVacioComponent, IconoComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './accesos.component.html',
  styleUrls: ['./auditoria.component.scss', './accesos.component.scss'],
})
export class AccesosComponent {
  private api = inject(ApiService);

  readonly fechaDesde = signal<Date | null>(null);
  readonly fechaHasta = signal<Date | null>(null);
  readonly hoy = new Date();
  readonly tipo = signal<'' | 'acceso' | 'accion'>('');
  readonly origen = signal<'' | 'crm' | 'chatwoot'>('');
  /** Lo escrito (borrador) y lo aplicado (lo que viaja). */
  readonly personaEscrita = signal('');
  readonly persona = signal('');
  readonly ipEscrita = signal('');
  readonly ip = signal('');
  readonly abierto = signal<string | null>(null);

  readonly desde = computed(() => diaElegido(this.fechaDesde()));
  readonly hasta = computed(() => diaElegido(this.fechaHasta()));
  readonly rangoAlReves = computed(() => {
    const d = this.desde();
    const h = this.hasta();
    return d !== null && h !== null && d > h;
  });

  readonly registro = recurso(
    () => `auditoria:accesos:${this.desde() ?? ''}:${this.hasta() ?? ''}:${this.tipo()}:${this.origen()}:${this.persona()}:${this.ip()}`,
    () => this.pedir(),
    { cuando: () => !this.rangoAlReves() },
  );
  readonly items = computed<RegistroAccesoVista[]>(() => this.registro.datos()?.items ?? []);
  readonly cargando = computed(() => this.registro.primeraCarga());
  readonly fallo = computed(() => this.registro.error() !== null && !this.registro.tieneDatos());
  readonly enElTope = computed(() => this.items().length >= TOPE_ACCESOS);
  readonly hayFiltros = computed(() =>
    Boolean(this.fechaDesde() || this.fechaHasta() || this.tipo() || this.origen() || this.persona() || this.ip() || this.personaEscrita() || this.ipEscrita()),
  );

  private pedir(): Observable<ListaAccesosVista> {
    return this.api.get<ListaAccesosVista>('accesos', {
      desde: this.desde(),
      hasta: this.hasta(),
      tipo: this.tipo() || null,
      origen: this.origen() || null,
      persona: this.persona() || null,
      ip: this.ip() || null,
    });
  }

  aplicarPersona(): void {
    this.persona.set(this.personaEscrita().trim());
  }

  aplicarIp(): void {
    this.ip.set(this.ipEscrita().trim());
  }

  limpiarFiltros(): void {
    this.fechaDesde.set(null);
    this.fechaHasta.set(null);
    this.tipo.set('');
    this.origen.set('');
    this.personaEscrita.set('');
    this.persona.set('');
    this.ipEscrita.set('');
    this.ip.set('');
  }

  alternar(id: string): void {
    this.abierto.set(this.abierto() === id ? null : id);
  }

  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  evento(r: RegistroAccesoVista): string {
    const texto = ETIQUETA_EVENTO_ACCESO[r.evento] ?? r.evento.replace(/_/g, ' ');
    return r.resultado && ETIQUETA_RESULTADO[r.resultado] ? `${texto} · ${ETIQUETA_RESULTADO[r.resultado]}` : texto;
  }

  quien(r: RegistroAccesoVista): string {
    const p = r.persona;
    if (p.tipo === 'chatwoot') return `Chatwoot: ${p.nombre ?? 'sin nombre'}`;
    if (p.tipo === 'crm') {
      if (p.nombre && p.correo) return `${p.nombre} · ${p.correo}`;
      return p.nombre ?? p.correo ?? 'Persona eliminada';
    }
    return p.correo ? `Nadie con «${p.correo}»` : 'Sin identificar';
  }

  equipo(r: RegistroAccesoVista): string {
    const e = r.equipo;
    return [e.navegador, e.sistema, EQUIPO[e.equipo]].filter(Boolean).join(' · ') || '—';
  }


  esFallido(r: RegistroAccesoVista): boolean {
    return r.evento === 'inicio_fallido' || r.evento === 'ia_linea_denegada' || r.evento === 'ia_linea_fallida';
  }

  /** El detalle (qué cambió), una línea por dato. Sin datos de clientes: la auditoría ya los quita. */
  lineasDetalle(r: RegistroAccesoVista): { clave: string; valor: string }[] {
    const salida: { clave: string; valor: string }[] = [];
    const plano = (prefijo: string, valor: unknown): void => {
      if (valor && typeof valor === 'object' && !Array.isArray(valor)) {
        for (const [k, v] of Object.entries(valor as Record<string, unknown>)) plano(prefijo ? `${prefijo}.${k}` : k, v);
        return;
      }
      // Sin identificadores, huellas ni valores cifrados (la marca del equipo, la sesión de Chatwoot, los ids).
      if (esDatoInterno(prefijo.split('.').pop() ?? prefijo, valor) || /sesion/i.test(prefijo)) return;
      salida.push({ clave: prefijo, valor: valor === null || valor === undefined ? '—' : typeof valor === 'string' ? valor : JSON.stringify(valor) });
    };
    plano('', r.detalle ?? {});
    return salida.length ? salida : [{ clave: 'Detalle', valor: 'Sin datos de más' }];
  }
}
