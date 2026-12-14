import type { NombreRol, Rol } from '../comun/contratos';

export interface Actor {
  id: string;
  rol: NombreRol;
  cuentaId: string | null;
  email: string;
  nombreCompleto: string;
  estado: string;
}

export interface Contexto {
  solicitudId: string;
  actor: Actor;
  cuentaId: string | null;
  rol: Rol;
}

export interface RequestConContexto {
  contexto: Contexto;
  headers: Record<string, string | string[] | undefined>;
}
