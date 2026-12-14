import { CasosInterruptores, ControladorInterruptores, Interruptores } from './interruptores';

/** Lo que `app.module.ts` registra de los interruptores del negocio (migración 195). */
export const CONTROLADORES_INTERRUPTORES = [ControladorInterruptores];
export const PROVEEDORES_INTERRUPTORES = [Interruptores, CasosInterruptores];
