// Motor de reglas del agente. Viene de backend/src/chatbot/salida.ts (ADR-018, fase 1).
// Es la única copia: la del CRM se retiró en la fase 3.
export interface SalidaRegla {
  texto: string;
  escalar: boolean;
  motivoEscalado: string | null;
  consentimiento: 'aceptado' | 'rechazado' | null;
  flags: string[];
  marcarReferente: boolean;
}

export function salida(parcial: Partial<SalidaRegla> & { texto: string }): SalidaRegla {
  return {
    texto: parcial.texto,
    escalar: parcial.escalar ?? false,
    motivoEscalado: parcial.motivoEscalado ?? null,
    consentimiento: parcial.consentimiento ?? null,
    flags: parcial.flags ?? [],
    marcarReferente: parcial.marcarReferente ?? false,
  };
}

export interface ServicioTurno {
  nombre: string;
  descripcionPublica: string;
  precioReferenciaCop: number;
}

export interface Turno {
  textoNormalizado: string;
  /**
   * El mensaje actual con los entrantes recientes de la misma conversación
   *, unidos y normalizados. Solo lo miran los
   * detectores de riesgo (salud, menor de edad, datos, queja, urgencia). Sin
   * ráfaga (o si Redis no respondió), es igual a `textoNormalizado`.
   */
  rafagaNormalizada: string;
  consentimiento: 'pendiente' | 'aceptado' | 'rechazado';
  /**
   * Si el hilo ya recibió el texto de identificación, y con él la primera
   * petición de autorización de datos. Sirve para no repetirla: pedirla es
   * obligatorio, insistir en cada mensaje es acoso.
   */
  yaSePidioConsentimiento: boolean;
  recurrente: boolean;
  servicios: ServicioTurno[];
  costoAsesoriaCop: number;
  insistenciasPrecio: number;
  nombreReferente: string | null;
  /**
   * (`AGENTE_PIDE_PERSONA=ofrecer`): si pide una persona y
   * en esta conversación aún no se le ofreció que la ayude el agente, se le
   * ofrece primero (ReglaPideHumano); si insiste, pasa a personas.
   */
  ofrecerAntesDePasar?: boolean;
  /** el último turno del agente fue ese ofrecimiento: un «sí» corto la pasa a personas. */
  personaRecienOfrecida?: boolean;
}

export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

/**
 * R11 (AB09: «Sobre la recuperación del plan mensual CO2»): «de el» y «a el» que arma el código al juntar un texto con un nombre
 * que empieza por «el» se contraen («del», «al»). Solo con «el» en minúscula: «de El Salvador» es un nombre propio. Pura.
 */
export function contraerArticulos(texto: string): string {
  return texto.replace(/\b([Dd])e el\b/g, '$1el').replace(/\b([Aa]) el\b/g, '$1l');
}
