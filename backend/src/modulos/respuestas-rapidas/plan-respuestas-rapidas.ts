import { VARIABLE_NOMBRE_CHATWOOT, textoFinalRespuesta, type DatosRespuestasRapidas } from '../../comun/contratos';
import type { RespuestaPredefinidaChatwoot } from '../../integraciones/chatwoot';

/** Una respuesta del CRM tal como la necesita el plan. */
export interface FilaPlan {
  id: string;
  codigo: string;
  texto: string;
  activa: boolean;
  servicioId: string | null;
  /** Se borró en el CRM y falta quitarla de Chatwoot. */
  eliminada: boolean;
  chatwootId: number | null;
  codigoPublicado: string | null;
  textoPublicado: string | null;
  reemplazarAjena: boolean;
}

/** Lo que hay que hacer con cada respuesta. Las escrituras en Chatwoot son `crear`, `actualizar` y `quitar`. */
export type OperacionPlan =
  | { tipo: 'crear'; fila: FilaPlan; contenido: string }
  | { tipo: 'actualizar'; fila: FilaPlan; chatwootId: number; contenido: string; antes: RespuestaPredefinidaChatwoot }
  | { tipo: 'igual'; fila: FilaPlan; chatwootId: number; contenido: string }
  /** `queda`: en qué queda la fila después (la borrada desaparece). */
  | { tipo: 'quitar'; fila: FilaPlan; chatwootId: number; queda: 'eliminada' | 'apagada' | 'pendiente' | 'ajena'; motivo: string | null }
  | { tipo: 'olvidar'; fila: FilaPlan }
  | { tipo: 'apagada'; fila: FilaPlan }
  | { tipo: 'pendiente'; fila: FilaPlan; motivo: string }
  | { tipo: 'ajena'; fila: FilaPlan; motivo: string };

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * El texto con marcadores como patrón: lo que reconoce como nuestra una respuesta publicada con otro precio u otro enlace
 * (la que cargó el script del servidor antes de que existiera esta sección, o una publicada con un dato que ya cambió).
 * Pura.
 */
export function patronDeTexto(texto: string): RegExp {
  const comodines: [RegExp, string][] = [
    [/\\\{precio_asesoria\\\}/g, '[0-9]{1,3}(?:\\.[0-9]{3})*'],
    [/\\\{enlace:[a-z0-9-]+\\\}/g, 'https://\\S+'],
    [/\\\{(?:texto_enlace:[a-z0-9-]+|servicio|politica_datos)\\\}/g, '[^\\n]+'],
    [/\\\{nombre_cliente\\\}/g, escapar(VARIABLE_NOMBRE_CHATWOOT)],
  ];
  let patron = escapar(texto);
  for (const [buscado, comodin] of comodines) patron = patron.replace(buscado, comodin);
  return new RegExp(`^${patron}$`);
}

/**
 * Qué hacer con cada respuesta para que Chatwoot quede como dice el CRM. Pura.
 *
 * Una respuesta de Chatwoot es «nuestra» si tiene el id que el CRM guardó y sigue con el código y el texto que el CRM le
 * puso; o, si el CRM no tiene id (primera vez), si tiene el mismo código y el texto del CRM (con cualquier precio o
 * enlace). Todo lo demás es de alguien en Chatwoot y no se toca: si choca por código con una del CRM, esa queda «ajena»
 * hasta que el negocio pida reemplazarla.
 *
 * Una respuesta apagada, borrada o a la que le falta un dato se quita de Chatwoot (si la nuestra está allí): mejor sin
 * respuesta que con un precio o un enlace viejo.
 */
export function planSincronizacion(filas: readonly FilaPlan[], chatwoot: readonly RespuestaPredefinidaChatwoot[], datos: DatosRespuestasRapidas): OperacionPlan[] {
  const porId = new Map(chatwoot.map(c => [c.id, c]));
  const porCodigo = new Map(chatwoot.map(c => [c.codigo, c]));
  const reclamadas = new Set<number>();
  const ops: OperacionPlan[] = [];
  const publicadaTalCual = (f: FilaPlan) => {
    const c = f.chatwootId ? porId.get(f.chatwootId) : undefined;
    return c && c.codigo === f.codigoPublicado && c.contenido === f.textoPublicado ? c : undefined;
  };

  // Primero las borradas: liberan su código antes de que otra lo pida.
  for (const f of filas.filter(x => x.eliminada)) {
    const c = publicadaTalCual(f);
    if (c) {
      reclamadas.add(c.id);
      ops.push({ tipo: 'quitar', fila: f, chatwootId: c.id, queda: 'eliminada', motivo: null });
    } else ops.push({ tipo: 'olvidar', fila: f });
  }

  for (const f of filas.filter(x => !x.eliminada)) {
    const final = textoFinalRespuesta(f.texto, datos, f.servicioId);
    const libre = (c: RespuestaPredefinidaChatwoot | undefined) => (c && !reclamadas.has(c.id) ? c : undefined);
    let nuestra = libre(publicadaTalCual(f));
    const cambiadaAMano = !nuestra && f.chatwootId !== null && porId.has(f.chatwootId);
    if (!nuestra) {
      const c = libre(porCodigo.get(f.codigo));
      if (c && ((final.ok && c.contenido === final.texto) || patronDeTexto(f.texto).test(c.contenido))) nuestra = c;
    }
    if (nuestra) reclamadas.add(nuestra.id);

    if (!f.activa) {
      ops.push(nuestra ? { tipo: 'quitar', fila: f, chatwootId: nuestra.id, queda: 'apagada', motivo: null } : { tipo: 'apagada', fila: f });
      continue;
    }
    if (!final.ok) {
      ops.push(nuestra ? { tipo: 'quitar', fila: f, chatwootId: nuestra.id, queda: 'pendiente', motivo: final.motivo } : { tipo: 'pendiente', fila: f, motivo: final.motivo });
      continue;
    }
    // Otra respuesta (hecha a mano) con el código que pide el CRM.
    const otra = libre(porCodigo.get(f.codigo));
    const otraDistinta = otra && otra.id !== nuestra?.id ? otra : undefined;
    if (otraDistinta && !f.reemplazarAjena) {
      const motivo = `En Chatwoot ya hay una /${f.codigo} que alguien creó o cambió a mano. No la tocamos.`;
      ops.push(nuestra ? { tipo: 'quitar', fila: f, chatwootId: nuestra.id, queda: 'ajena', motivo } : { tipo: 'ajena', fila: f, motivo });
      continue;
    }
    if (otraDistinta) {
      // El negocio pidió poner la del CRM: se escribe sobre la de Chatwoot y la nuestra vieja (si había, con otro código) se quita.
      reclamadas.add(otraDistinta.id);
      if (nuestra) ops.push({ tipo: 'quitar', fila: f, chatwootId: nuestra.id, queda: 'apagada', motivo: null });
      ops.push({ tipo: 'actualizar', fila: f, chatwootId: otraDistinta.id, contenido: final.texto, antes: otraDistinta });
      continue;
    }
    if (!nuestra) {
      if (cambiadaAMano && f.textoPublicado !== null) {
        // La que publicamos sigue en Chatwoot con otro texto o código: alguien la cambió a mano y ya no es nuestra.
        const c = porId.get(f.chatwootId!)!;
        if (c.codigo === f.codigo) {
          ops.push({ tipo: 'ajena', fila: f, motivo: `Alguien cambió /${f.codigo} a mano en Chatwoot. No la tocamos.` });
          continue;
        }
      }
      ops.push({ tipo: 'crear', fila: f, contenido: final.texto });
    } else if (nuestra.codigo !== f.codigo || nuestra.contenido !== final.texto) {
      ops.push({ tipo: 'actualizar', fila: f, chatwootId: nuestra.id, contenido: final.texto, antes: nuestra });
    } else {
      ops.push({ tipo: 'igual', fila: f, chatwootId: nuestra.id, contenido: final.texto });
    }
  }
  return ops;
}

/** Cuántas de cada clase. Pura. */
export function resumenPlan(ops: readonly OperacionPlan[]) {
  const r = { creadas: 0, actualizadas: 0, iguales: 0, quitadas: 0, ajenas: 0, pendientes: 0 };
  for (const o of ops) {
    if (o.tipo === 'crear') r.creadas++;
    else if (o.tipo === 'actualizar') r.actualizadas++;
    else if (o.tipo === 'igual') r.iguales++;
    else if (o.tipo === 'quitar') {
      r.quitadas++;
      if (o.queda === 'ajena') r.ajenas++;
      if (o.queda === 'pendiente') r.pendientes++;
    } else if (o.tipo === 'ajena') r.ajenas++;
    else if (o.tipo === 'pendiente') r.pendientes++;
  }
  return r;
}
