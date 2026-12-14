/**
 * Lo que el panel necesita del módulo IA y que `contratos/src/modulo-ia.ts`
 * (v0.2, 770c9e4d) todavía no tipa: la forma de algunas respuestas del  que
 * el contrato solo describe en el documento (comprobada contra el backend de
 * 4722cdcb, `backend/src/modulos/modulo-ia/`).
 * Todo lo demás se importa de `@bizzgrowth-crm/contratos`. Cuando contratos los
 * publique, este archivo se reduce a reexportaciones y nada más cambia.
 */
import type { CodigoPermiso, ContenidoVersionIa, EstadoConocimientoIa, TemaConocimientoIa, VersionIaResumen } from '@bizzgrowth-crm/contratos';

// ── Permisos ─────────────────────────────────────────────

/**
 * El único permiso del módulo (migración 074): `ia:gestionar`
 * abre y deja editar todo «Inteligencia artificial». Sustituye a los doce
 * permisos por sección que había antes (ver la migración 074).
 */
export const PERMISO_IA = 'ia:gestionar' as const satisfies CodigoPermiso;

// ── Respuestas del  sin tipo en contratos ─────────────────────

/** `GET /api/ia/versiones/:version`. */
export interface VersionIaDetalle extends VersionIaResumen {
  contenido: ContenidoVersionIa;
}

/** `GET /api/ia/historial`. */
export interface EventoHistorialIa {
  accion: string;
  seccion: string | null;
  campos: { campo: string; antes: unknown; despues: unknown }[];
  actor: string | null;
  ocurridoEn: string;
}

/** `GET /api/ia/reglas`: la tabla `reglas_agente` (016). */
export interface ReglaIa {
  id: string;
  codigo: string | null;
  texto: string;
  orden: number;
  activa: boolean;
  bloqueada: boolean;
  fundamento: string | null;
}

export interface DiaLaboralIa {
  dia: number;
  activo: boolean;
  desde: string;
  hasta: string;
}

/** `GET /api/ia/horarios`. */
export interface HorariosNegocioIa {
  laboral: DiaLaboralIa[];
  laboralPorDefecto: DiaLaboralIa[];
  festivos: { nacionales: string[]; negocio: { id: string; fecha: string; motivo: string | null }[]; conocidosHasta: string | null };
  agendaActiva: boolean;
}

/** `GET /api/ia/conocimiento`. */
export interface ListaConocimientoIa {
  items: TemaConocimientoIa[];
  conteo: Record<EstadoConocimientoIa, number>;
}

/** `POST /api/ia/conocimiento`: `TemaNegocioEntrada` con `estado`. */
export interface TemaConocimientoEntradaIa {
  clave?: string;
  categoria: string;
  tema: string;
  valor: string;
  palabrasClave?: string[];
  visibleAgente?: boolean;
  estado: EstadoConocimientoIa;
  fuente: string | null;
}

/** `GET /api/ia/solicitudes-datos`. */
export interface ListaSolicitudesDatosIa<T> {
  items: T[];
  siguiente: string | null;
  conteo: { recibida: number; en_tramite: number; respondida: number; vencidas: number };
}

// ── Utilidades del panel ────────────────────────────────────────

/** Convierte un nombre visible en una clave estable («Pide factura» → `pide-factura`). */
export function claveDesde(nombre: string, camel = false): string {
  const base = nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!camel) return base.slice(0, 60);
  return base.replace(/^[^a-z]+/, '').replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase()).slice(0, 40);
}

/** Recorta y deja `null` lo vacío, como el backend. */
export function limpio(valor: string | null | undefined): string | null {
  const t = (valor ?? '').trim();
  return t === '' ? null : t;
}

export const NOMBRE_DIA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'] as const;
