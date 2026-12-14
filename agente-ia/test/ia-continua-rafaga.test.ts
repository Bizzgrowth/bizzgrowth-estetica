import assert from 'node:assert/strict';
import { it } from 'node:test';
import { trabajoDeRetoma } from '../src/turnos/evento';
import { decidirIaContinua } from '../src/turnos/ia-continua';
import { montar, webhook } from './e-buf-escenario';

// Auditoría CHATWOOT-UI, U-1: reproducción del auditor convertida en prueba de regresión.
it('«La IA continúa» pulsado mientras el mensaje espera el silencio de la ráfaga: una sola respuesta (U-1)', async () => {
  const t = await montar('produccion', {
    extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [], tokenLectura: 'lectura' }, rafaga: { esperaMs: 8_000, topeMs: 15_000 } },
    modelo: () => 'La asesoría dura unos 30 minutos 🌸',
  });
  try {
    const base = Date.now();
    const propio = { ...t.trabajo({ conversacion: '9283', texto: '¿cuánto dura la asesoría?', enS: 0 }, '8001'), creadoEn: new Date(base - 1_000).toISOString() };
    await webhook(t, propio);
    let primero: unknown;
    try { primero = await t.casos.procesar(propio); } catch (e) { primero = (e as Error).constructor.name; }
    // Lo que ve el botón: el turno del propio mensaje (no hay fila mientras espera la ráfaga).
    const fila = await t.db.query<{ estado: string }>(`SELECT estado FROM turnos WHERE chatwoot_mensaje_id = 8001`);
    const boton = decidirIaContinua([{ id: 8001, tipo: 0, privado: false, texto: propio.texto, creadoEnMs: base - 1_000, remitenteTipo: 'contact', remitenteId: '77', estado: 'sent', adjuntos: [] } as never], { propio: fila.rows[0]?.estado ?? null, retoma: null }, base);
    const retoma = trabajoDeRetoma({ conversacionId: '9283', mensaje: { id: 8001, texto: propio.texto, creadoEn: propio.creadoEn }, inboxId: 3, meta: { sender: { id: 77 } }, iaApagada: false });
    const r2 = await t.casos.procesar(retoma);
    // Pasa el silencio de la ráfaga: el trabajo del propio mensaje se reintenta.
    t.casos.ahoraMs = () => base + 20_000;
    let r3: unknown;
    try { r3 = await t.casos.procesar(propio); } catch (e) { r3 = (e as Error).constructor.name + ': ' + (e as Error).message; }
    const enviados = t.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));
    assert.equal(enviados.length, 1, `una sola respuesta al mismo mensaje: ${JSON.stringify({ primero, filaPropia: fila.rows[0]?.estado ?? null, boton: boton.resultado, retoma: r2, propioTrasEspera: r3, enviados })}`);
  } finally {
    await t.cerrar();
  }
});
