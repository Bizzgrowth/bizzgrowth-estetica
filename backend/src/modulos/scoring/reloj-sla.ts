/**
 * «Ya le respondí»: detiene el reloj del SLA de primera respuesta de un lead
 * Una sola función para las tres rutas que lo hacen (plan «leads
 * y pipeline», T2):
 *
 * - el botón «respondido» del tablero (`CasosScoring.marcarPrimeraRespuesta`);
 * - una gestión en la que alguien habló con la persona
 *   (`CasosCrm.registrarInteraccion`, dentro de su transacción);
 * - la primera respuesta HUMANA que el agente trae de Chatwoot
 * (`CasosAgenteInterno.registrarPrimeraRespuesta`): con la hora del
 *   mensaje y sin asignar asesora (no se sabe quién del equipo fue).
 *
 * Guarda la hora (`respondidoEn`, o la de ahora si no llega) y, con
 * `asignarA`, si el lead no tenía asesora se lo asigna a esa persona. Solo la
 * primera vez: si ya tenía primera respuesta no cambia nada.
 *
 * `consulta` es la base (`BaseDatos`) o el cliente de una transacción: la
 * escritura va donde la ponga quien llama.
 *
 * Devuelve si detuvo el reloj (`false`: ya estaba detenido o el lead no es de
 * esta cuenta).
 */
export interface ConsultaSla {
  query(texto: string, parametros: unknown[]): Promise<{ rowCount: number | null }>;
}

export async function detenerRelojSla(
  consulta: ConsultaSla,
  leadId: string,
  cuentaId: string,
  opciones: { asignarA: string | null; respondidoEn?: string },
): Promise<boolean> {
  const resultado = await consulta.query(
    `UPDATE leads SET primera_respuesta_en = coalesce($4::timestamptz, now()), asignado_a = coalesce(asignado_a, $3::uuid)
     WHERE id = $1 AND cuenta_id = $2 AND primera_respuesta_en IS NULL`,
    [leadId, cuentaId, opciones.asignarA, opciones.respondidoEn ?? null],
  );
  return (resultado.rowCount ?? 0) > 0;
}
