import { randomUUID } from 'node:crypto';

/**
 * la autorización comercial por plantilla de una persona de prueba, por
 * el teléfono (hash) de su ficha, con la misma forma que deja
 * `campanas-autorizacion.ts` al leer un «Sí, acepto» (o «No, gracias»).
 *
 * Las pruebas de campañas anteriores al daban por hecho que el
 * consentimiento de datos bastaba para recibir una campaña; hace
 * falta, además, esta autorización. Sus ayudantes de «consentimiento» la dan
 * también, para que cada prueba siga probando lo que probaba.
 */
export async function autorizarComercial(
  pg: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  cuentaId: string,
  tipo: 'cliente' | 'lead',
  id: string,
  opciones: { decision?: 'aceptada' | 'rechazada'; haceMinutos?: number } = {},
): Promise<void> {
  const tabla = tipo === 'cliente' ? 'clientes' : 'leads';
  await pg.query(
    `INSERT INTO autorizaciones_comerciales
       (id, cuenta_id, canal, telefono_hash, decision, origen, plantilla_nombre, boton_texto, texto_sha256,
        conversacion_externa, mensaje_externo, respondida_en)
     SELECT $1::uuid, x.cuenta_id, 'whatsapp', x.telefono_hash, $4::varchar, 'boton_plantilla', 'autorizacion_novedades_v1',
            CASE WHEN $4::varchar = 'aceptada' THEN 'Sí, acepto' ELSE 'No, gracias' END, repeat('0', 64),
            'prueba', $6::varchar, now() - make_interval(mins => $5::int)
     FROM ${tabla} x WHERE x.id = $2 AND x.cuenta_id = $3 AND x.telefono_hash IS NOT NULL`,
    [randomUUID(), id, cuentaId, opciones.decision ?? 'aceptada', opciones.haceMinutos ?? 60, randomUUID().slice(0, 36)],
  );
}
