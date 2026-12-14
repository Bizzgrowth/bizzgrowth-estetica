import { parentPort } from 'node:worker_threads';
import { convertirArchivo, type FormatoArchivo } from './decodificar';

/*
 * el hilo de conversión. Decodificar un HEIC de 12 MP o leer un PDF tarda y bloquea: aquí no frena
 * los turnos de las demás conversaciones, y `convertir.ts` lo termina si pasa el plazo o la memoria. Un mensaje, una
 * respuesta; el hilo muere después. Nada de la imagen sale al log.
 */
interface Pedido {
  formato: FormatoArchivo;
  datos: Uint8Array;
  ladoMax: number;
}

parentPort?.once('message', (pedido: Pedido) => {
  convertirArchivo(pedido.formato, pedido.datos, pedido.ladoMax).then(
    (r) => (r.tipo === 'imagen' ? parentPort?.postMessage({ ok: true, ...r }, [r.datos.buffer as ArrayBuffer]) : parentPort?.postMessage({ ok: true, ...r })),
    // Solo el nombre del error: su mensaje podría traer algo del archivo.
    (error: unknown) => parentPort?.postMessage({ ok: false, error: String((error as Error)?.name ?? 'Error').slice(0, 40) }),
  );
});
