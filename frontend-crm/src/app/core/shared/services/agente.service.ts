import { Injectable, inject } from '@angular/core';
import type { SenalTrasTraspaso } from '@bizzgrowth-crm/contratos';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

export interface ConfiguracionAgente {
  nombreAgente: string;
  textoIdentificacion: string;
  tono: 'formal' | 'calido' | 'cercano';
  instruccionesPropias: string;
  frasesPreferidas: string;
  frasesProhibidas: string;
  respuestaNoSe: string;
  insistenciasAntesDeEscalar: number;
  respondeFueraDeHorario: boolean;
  textoFueraDeHorario: string;
  actualizadoEn: string | null;
  actualizadoPor: string | null;
}

/** Proveedores del modelo de lenguaje que el agente sabe usar. */
export const PROVEEDORES_LLM = ['deepseek', 'anthropic', 'openai', 'gemini'] as const;
export type ProveedorLlm = (typeof PROVEEDORES_LLM)[number];

/**
 * Límites de la protección contra abuso. `null` en cualquiera es «usar el
 * valor del servidor»: así nada cambia hasta que alguien lo configure.
 */
export interface AbusoAgente {
  proteccion: boolean | null;
  mensajesConversacion: number | null;
  mensajesContacto: number | null;
  llamadasConversacionDia: number | null;
  llamadasContactoDia: number | null;
  intentos: number | null;
  pausaMin: number | null;
}

/** Cómo opera el agente: modelo, respaldo, abuso e interruptores. */
export interface OperacionAgente {
  llmProveedor: ProveedorLlm | null;
  /** Orden en que se prueban los demás si el principal falla; nunca incluye al principal. */
  llmRespaldo: ProveedorLlm[] | null;
  abuso: AbusoAgente;
  cerebro: 'apagado' | 'herramientas' | null;
  revisor: 'apagado' | 'encendido' | null;
  /**
   * Continuidad tras el traspaso. Siempre es un objeto; cada campo en
   * `null` es «lo del servidor». `senales` vacío viaja como `null`. Solo lo cambia el perfil de plataforma.
   */
  trasTraspaso: TrasTraspasoAgente;
  /**
   * (migración 115): «en orden» o «rotar», minutos de pausa del proveedor que falla, el modelo elegido de
   * cada proveedor y los proveedores autorizados por la institución. Opcionales: un backend anterior no los manda.
   */
  llmModo?: ModoLlm | null;
  llmPausaMin?: number | null;
  llmModelos?: Partial<Record<ProveedorLlm, string>> | null;
  llmAutorizados?: ProveedorLlm[];
  /** Migración 181: porcentaje de cada uno en el modo `porcentaje` (null = partes iguales) y segundos de espera a cada uno. */
  llmPesos?: Partial<Record<ProveedorLlm, number>> | null;
  llmEsperaSeg?: number | null;
}

export type ModoLlm = 'orden' | 'rotar' | 'porcentaje';

/** lo que el panel sabe de cada proveedor del modelo (sin claves). */
export interface ProveedorModeloVista {
  id: ProveedorLlm;
  conClave: boolean;
  autorizado: boolean;
  /**
   * 2.15 /: está en la lista de la configuración del servidor (`CRM_PROVEEDORES_PERMITIDOS`). Si no, la casilla no se puede
   * marcar y `avisoListaPermitida` dice por qué. Opcionales: una API anterior no los manda (entonces, como antes).
   */
  listaPermitida?: boolean;
  avisoListaPermitida?: string | null;
  /** Tiene un modelo que usa las herramientas del agente. */
  herramientas: boolean;
  /** Con clave, autorizado y con herramientas: se puede elegir. */
  disponible: boolean;
  modelos: { id: string; nombre: string }[];
}

/** Señales de «una asesora tomó el control». */
export type SenalTomaControl = SenalTrasTraspaso;

export interface TrasTraspasoAgente {
  /** Tras pasar a una persona, sigue respondiendo lo informativo mientras nadie toma el control. */
  responde: boolean | null;
  /** Qué cuenta como que una asesora tomó el control (entonces el agente deja de hablar). */
  senales: SenalTomaControl[] | null;
}

/**
 * Lo que se manda al cambiar la operación. Una clave ausente no se toca; una
 * clave con `null` vuelve a lo del servidor. Hace falta poder omitir: el modo de
 * redacción, el revisor y la continuidad tras el traspaso solo los cambia el
 * perfil de plataforma, así que un rol de negocio no los manda.
 */
export interface CambioOperacion {
  llmProveedor?: ProveedorLlm | null;
  llmRespaldo?: ProveedorLlm[] | null;
  abuso?: Partial<AbusoAgente>;
  cerebro?: OperacionAgente['cerebro'];
  revisor?: OperacionAgente['revisor'];
  trasTraspaso?: TrasTraspasoAgente;
  llmModo?: ModoLlm | null;
  llmPausaMin?: number | null;
  llmModelos?: Partial<Record<ProveedorLlm, string>> | null;
  llmAutorizados?: ProveedorLlm[];
  llmPesos?: Partial<Record<ProveedorLlm, number>> | null;
  llmEsperaSeg?: number | null;
}

/**
 * Un campo cambiado en una versión del historial (`operacion.abuso.pausaMin`,
 * con su valor anterior y el nuevo). Opcional: las versiones viejas no lo traen.
 */
export interface CambioHistorialAgente {
  campo: string;
  antes: unknown;
  despues: unknown;
}

export interface VistaAgente {
  configuracion: ConfiguracionAgente;
  /** Texto de arranque de las guardas, como referencia en pantalla. */
  guardasFijas: string;
  /**
   * Opcionales porque un backend anterior al contrato 3.2 no los devuelve, y
   * la pantalla de personalidad no los necesita.
   */
  operacion?: OperacionAgente;
  /** Proveedores con clave en el servidor; DeepSeek cuenta siempre. */
  proveedoresConClave?: ProveedorLlm[];
  /** cada proveedor con su clave, su autorización, sus herramientas y sus modelos. */
  proveedoresModelo?: ProveedorModeloVista[];
}

/** Una regla de negocio del agente. */
export interface ReglaAgente {
  id: string;
  codigo: string | null;
  texto: string;
  orden: number;
  activa: boolean;
  /**
   * No se puede apagar ni borrar: sostiene una obligación del contrato. El
   * texto sí se edita.
   */
  bloqueada: boolean;
  /** Artículo que la obliga, para explicar por qué está fija. */
  fundamento: string | null;
}

/** Una categoría del anti-jailbreak, con sus términos y su respuesta. */
export interface GuardaAgente {
  id: string;
  motivo: string;
  terminos: string[];
  respuesta: string;
  /** Si además de responder, pasa la conversación a una persona. */
  escala: boolean;
  activa: boolean;
  orden: number;
  bloqueada: boolean;
  fundamento: string | null;
}

/** Resultado de probar un mensaje contra las guardas, sin enviarlo a nadie. */
export interface ResultadoPrueba {
  bloqueado: boolean;
  motivo: string | null;
  respuesta: string | null;
  escala: boolean;
  /** Término concreto que saltó; sin él, ajustar la lista sería a ciegas. */
  termino: string | null;
}

/**
 * Configuración del asistente virtual.
 *
 * Los cambios surten efecto al instante: el motor lee la configuración en cada
 * conversación, así que no hay que desplegar ni reiniciar nada.
 *
 * La clave del modelo de lenguaje no se toca desde aquí: vive solo en
 * `llm-gateway`, en el servidor, y se cambia en «Servicios y claves». Lo que sí
 * viaja por `guardar` es qué proveedor usar (`operacion`), nunca su clave.
 */
@Injectable({ providedIn: 'root' })
export class AgenteService {
  private api = inject(ApiService);

  obtener(): Observable<VistaAgente> {
    return this.api.get<VistaAgente>('agente-ia');
  }

  /**
   * Mismo `PATCH /api/agente-ia` para la personalidad y para `operacion`: no
   * hay un método aparte porque el contrato 3.2 amplía este recurso, no crea
   * otro.
   */
  guardar(datos: Partial<ConfiguracionAgente> & { operacion?: CambioOperacion }): Observable<VistaAgente> {
    return this.api.patch<VistaAgente>('agente-ia', datos);
  }

  historial(): Observable<{
    items: { id: string; cambiadoPor: string | null; creadoEn: string; tono: string; cambios?: CambioHistorialAgente[] }[];
  }> {
    return this.api.get<{
      items: { id: string; cambiadoPor: string | null; creadoEn: string; tono: string; cambios?: CambioHistorialAgente[] }[];
    }>('agente-ia/historial');
  }

  //*****************************//
  //**** Reglas y guardas    ****//
  //*****************************//

  reglas(): Observable<{ reglas: ReglaAgente[]; guardas: GuardaAgente[] }> {
    return this.api.get<{ reglas: ReglaAgente[]; guardas: GuardaAgente[] }>('agente-ia/reglas');
  }

  crearRegla(texto: string): Observable<ReglaAgente> {
    return this.api.post<ReglaAgente>('agente-ia/reglas', { texto });
  }

  editarRegla(id: string, datos: { texto?: string; activa?: boolean }): Observable<ReglaAgente> {
    return this.api.patch<ReglaAgente>(`agente-ia/reglas/${id}`, datos);
  }

  eliminarRegla(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`agente-ia/reglas/${id}`);
  }

  editarGuarda(
    id: string,
    datos: { terminos?: string[]; respuesta?: string; escala?: boolean; activa?: boolean },
  ): Observable<GuardaAgente> {
    return this.api.patch<GuardaAgente>(`agente-ia/reglas/guardas/${id}`, datos);
  }

  /**
   * Prueba un mensaje contra las guardas sin enviarlo a nadie.
   *
   * Permite comprobar que un cambio hace lo que se espera antes de dejarlo
   * puesto; sin esto, la única forma de saberlo era esperar a que pasara.
   */
  probar(texto: string): Observable<ResultadoPrueba> {
    return this.api.post<ResultadoPrueba>('agente-ia/reglas/probar', { texto });
  }
}
