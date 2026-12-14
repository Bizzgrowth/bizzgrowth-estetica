import { CasosFichaIa } from './casos-ficha-ia';
import { CasosIa } from './casos-ia';
import { CasosIaAgente, CuentaDelAgente } from './casos-ia-agente';
import { CasosIaDatos } from './casos-ia-datos';
import { CasosPreguntasSinRespuesta } from './casos-preguntas-sin-respuesta';
import { CasosSolicitudesDatos } from './casos-solicitudes-datos';
import { CasosTransparenciaIa, ClienteAgenteIa } from './casos-transparencia-ia';
import { ControladorIa, ControladorIaAgenteInterno } from './controladores-ia';

/**
 * Lo que `app.module.ts` registra del módulo «Inteligencia artificial» (MODULO-IA). Contrato:
 *. Depende de `CasosReglasAgente` y `CasosCatalogoAgente`, que ya registra
 * la aplicación, y no envía nada fuera del CRM salvo las consultas al agente (red interna, token de servicio).
 */
export const CONTROLADORES_MODULO_IA = [ControladorIa, ControladorIaAgenteInterno];

export const PROVEEDORES_MODULO_IA = [
  CasosIa,
  CasosIaDatos,
  CasosIaAgente,
  CuentaDelAgente,
  CasosFichaIa,
  CasosSolicitudesDatos,
  CasosPreguntasSinRespuesta,
  ClienteAgenteIa,
  CasosTransparenciaIa,
];
