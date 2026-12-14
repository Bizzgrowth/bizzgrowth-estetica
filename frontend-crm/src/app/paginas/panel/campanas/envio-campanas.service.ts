import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * El interruptor del envío real de campañas, como lo ve el servidor
 * (`backend/src/modulos/supervision/casos-envio-campanas.ts`,
 * `EstadoEnvioCampanasVista`;). Copia del tipo del servidor: no está
 * en `@bizzgrowth-crm/contratos` para no tocar archivos compartidos en esta ronda.
 */
export interface EstadoEnvioCampanas {
  estado: 'apagado' | 'sin_configurar' | 'encendido';
  encendido: boolean;
  configurado: boolean;
  motivo: string | null;
  variable: string;
  bandeja: string | null;
  topeDiario: number;
  lote: number;
  porMinuto: number;
  /** mensajes en curso a la vez y freno de la IA. Opcionales: un servidor anterior no los manda. */
  enParalelo?: number;
  frenoIa?: number;
  ventana: string;
  avisos: string[];
  proveedor: string;
  fueraDeVentana: string | null;
  /**
   * la lectura de Chatwoot está arrancando (primera pasada tras una actualización). No es una falta de
   * configuración: se dice en neutro. Opcional: un servidor anterior no lo manda.
   */
  conectando?: boolean;
  /** si hay límite de mensajes del mes.: sin tarifa, presupuesto en dinero ni moneda. */
  presupuesto?: { activo: boolean; motivo: string | null };
}

/**
 * el límite de mensajes del mes (`PresupuestoCampanasVista` de `casos-envio-campanas.ts`).: sin dinero
 * ni cifras de gasto.
 */
export interface PresupuestoCampanas {
  activo: boolean;
  motivo: string | null;
  mes: string;
  alerta: 80 | 100 | null;
  agotado: boolean;
  alertasRegistradas: { umbral: number; en: string }[];
}

/** una baja por WhatsApp (`BajaVista` de `campanas-baja.ts`). Sin teléfono: solo el primer nombre. */
export interface BajaCampanas {
  id: string;
  regla: string;
  escritoEn: string;
  registradaEn: string;
  conversacion: string;
  levantada: { en: string; por: string | null; motivo: string } | null;
  /** una persona revisó el mensaje y confirmó la baja. Opcional: un servidor anterior no lo manda. */
  confirmada?: { en: string; por: string | null } | null;
  personas: { tipo: 'cliente' | 'lead'; id: string; nombre: string | null }[];
}

/** las bajas de la cuenta y la lista que se usa (`VistaBajas`). */
export interface VistaBajasCampanas {
  activas: number;
  items: BajaCampanas[];
  /** la cuenta de Chatwoot, para el enlace al chat de cada baja. */
  cuentaChatwoot?: string | null;
  lecturaActiva: boolean;
  /** no lee todavía porque la lectura de Chatwoot está arrancando: se dice en neutro. */
  conectando?: boolean;
  lista: { mensajes: string[]; reglas: { id: string; descripcion: string }[]; frases: string[]; excepciones: string[] };
  avisos: string[];
}

/** Cómo va el envío de una campaña (`DetalleEnvioCampana`). */
export interface DetalleEnvioCampana {
  campanaId: string;
  estadoCampana: string;
  pendientes: number;
  enTransito: number;
  enviados: number;
  fallidos: number;
  excluidos: number;
  hoy: number;
  topeDiario: number;
  restantesHoy: number;
  fallidosPorMotivo: { motivo: string; total: number }[];
  ultimoEnvioEn: string | null;
  detenida: { en: string; por: string | null; motivo: string | null } | null;
  /** el envío en segundo plano («Enviar campaña»). Opcional: un servidor anterior no lo manda. */
  automatico?: { desde: string; por: string | null; terminadoEn: string | null; espera: string | null; revisadoEn: string | null } | null;
}

/** `/api/envio-campanas`. El envío en sí es `POST /api/campanas/:id/iniciar-envio`. */
@Injectable({ providedIn: 'root' })
export class EnvioCampanasService {
  private api = inject(ApiService);

  estado(): Observable<EstadoEnvioCampanas> {
    return this.api.get<EstadoEnvioCampanas>('envio-campanas/estado');
  }

  detalle(campanaId: string): Observable<DetalleEnvioCampana> {
    return this.api.get<DetalleEnvioCampana>(`envio-campanas/campanas/${encodeURIComponent(campanaId)}`);
  }

  detener(campanaId: string, motivo?: string): Observable<DetalleEnvioCampana> {
    return this.api.post<DetalleEnvioCampana>(`envio-campanas/campanas/${encodeURIComponent(campanaId)}/detener`, motivo ? { motivo } : {});
  }

  reanudar(campanaId: string): Observable<DetalleEnvioCampana> {
    return this.api.post<DetalleEnvioCampana>(`envio-campanas/campanas/${encodeURIComponent(campanaId)}/reanudar`);
  }

  // presupuesto (alerta 80/100 %) y bajas por WhatsApp.

  presupuesto(): Observable<PresupuestoCampanas> {
    return this.api.get<PresupuestoCampanas>('envio-campanas/presupuesto');
  }

  bajas(): Observable<VistaBajasCampanas> {
    return this.api.get<VistaBajasCampanas>('envio-campanas/bajas');
  }

  levantarBaja(id: string, motivo: string): Observable<BajaCampanas> {
    return this.api.post<BajaCampanas>(`envio-campanas/bajas/${encodeURIComponent(id)}/levantar`, { motivo });
  }

  /** confirmar la baja tras revisar el mensaje. */
  confirmarBaja(id: string): Observable<BajaCampanas> {
    return this.api.post<BajaCampanas>(`envio-campanas/bajas/${encodeURIComponent(id)}/confirmar`, {});
  }

  /** el texto del mensaje que disparó la baja (se lee de Chatwoot). */
  mensajeDeBaja(id: string): Observable<{ texto: string | null; disponible: boolean }> {
    return this.api.get<{ texto: string | null; disponible: boolean }>(`envio-campanas/bajas/${encodeURIComponent(id)}/mensaje`);
  }
}
