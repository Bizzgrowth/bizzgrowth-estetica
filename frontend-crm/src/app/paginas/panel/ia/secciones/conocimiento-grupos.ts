import type { EstadoConocimientoIa, TemaConocimientoIa } from '@bizzgrowth-crm/contratos';
import {
  limpiarTextoConocimiento,
  nombreCategoriaConocimiento,
  nombreFuenteConocimiento,
  resumenConocimiento,
} from '../comun/textos-conocimiento';

/**
 * QA 24-nov (2): la lista del conocimiento sin repeticiones. La carga inicial trajo el mismo texto en varios datos
 * (5 a 7 veces), «Por confirmar» en cada fila y «Fuente: Base de conocimiento» 50 veces. Aquí:
 *  - dentro de un tipo, los datos que se ven con el mismo texto son una sola fila con «Aparece N veces»; cada dato
 *    sigue a mano (se despliega y se edita uno por uno);
 *  - la fuente y el estado que comparte la mayoría se dicen una vez, en el título del grupo; una fila solo los muestra
 *    si son distintos.
 * Nada de esto cambia lo guardado.
 */

/** Desde cuántos caracteres el resumen puede pasar de tres líneas y lleva «Ver más». */
const RESUMEN_LARGO = 160;

export interface EntradaConocimiento {
  tema: TemaConocimientoIa;
  titulo: string;
  fuente: string;
  /** La fuente se muestra en la fila (o en el desplegable) solo si no es la del grupo. */
  fuentePropia: boolean;
  /** El estado se muestra solo si no es el del grupo. */
  estadoPropio: boolean;
}

export interface FilaConocimiento {
  /** El id del primer dato: identifica la fila («Ver más», desplegable). */
  clave: string;
  titulo: string;
  resumen: string;
  largo: boolean;
  /** Uno o varios datos con el mismo texto. */
  entradas: EntradaConocimiento[];
  /** Fuente en la fila: si todas sus entradas comparten una que no es la del grupo. */
  fuente: string | null;
  /** Estado en la fila: si todas sus entradas comparten uno que no es el del grupo. */
  estado: EstadoConocimientoIa | null;
  /** Alguna de sus entradas solo la ve el equipo. */
  soloEquipo: boolean;
  /** Todas retiradas: la fila va atenuada. */
  retirada: boolean;
}

export interface ConteoEstado {
  estado: EstadoConocimientoIa;
  cantidad: number;
}

export interface GrupoConocimiento {
  categoria: string;
  nombre: string;
  /** Cuántos datos tiene (no filas). */
  total: number;
  filas: FilaConocimiento[];
  /** La fuente de la mayoría, dicha una vez en el título. */
  fuenteComun: string | null;
  /** Si hay filas con otra fuente: «…, salvo donde se indica». */
  fuenteConExcepciones: boolean;
  /** Cuántos hay en cada estado, para el título del grupo. */
  estados: ConteoEstado[];
}

const ORDEN_ESTADOS: readonly EstadoConocimientoIa[] = ['vigente', 'por_confirmar', 'retirado'];

/** El valor que más se repite si cubre al menos la mitad (y hay más de uno); si no, null. */
function mayoria<T>(valores: readonly T[]): T | null {
  if (valores.length < 2) return null;
  const cuenta = new Map<T, number>();
  for (const v of valores) cuenta.set(v, (cuenta.get(v) ?? 0) + 1);
  let mejor: T | null = null;
  let max = 0;
  for (const [v, n] of cuenta) {
    if (n > max) {
      mejor = v;
      max = n;
    }
  }
  return max * 2 >= valores.length ? mejor : null;
}

/** Un solo valor si todos coinciden. */
function unico<T>(valores: readonly T[]): T | null {
  return valores.length && valores.every(v => v === valores[0]) ? valores[0]! : null;
}

/** Los datos por tipo, en el orden en que llegan, con los textos repetidos juntos. */
export function agruparConocimiento(items: readonly TemaConocimientoIa[]): GrupoConocimiento[] {
  const porCategoria = new Map<string, TemaConocimientoIa[]>();
  for (const t of items) {
    const lista = porCategoria.get(t.categoria);
    if (lista) lista.push(t);
    else porCategoria.set(t.categoria, [t]);
  }

  return [...porCategoria].map(([categoria, temas]) => {
    const fuentes = temas.map(t => nombreFuenteConocimiento(t.fuente));
    const fuenteComun = mayoria(fuentes);
    const estadoComun = mayoria(temas.map(t => t.estado));

    const porTexto = new Map<string, { resumen: string; entradas: EntradaConocimiento[] }>();
    temas.forEach((t, i) => {
      const resumen = resumenConocimiento(t.valor);
      const entrada: EntradaConocimiento = {
        tema: t,
        titulo: limpiarTextoConocimiento(t.tema) || t.tema,
        fuente: fuentes[i]!,
        fuentePropia: fuentes[i] !== fuenteComun,
        estadoPropio: t.estado !== estadoComun,
      };
      // Un texto vacío no junta datos distintos.
      const clave = resumen.trim().toLocaleLowerCase('es') || `\u0000${t.id}`;
      const fila = porTexto.get(clave);
      if (fila) fila.entradas.push(entrada);
      else porTexto.set(clave, { resumen, entradas: [entrada] });
    });

    const filas: FilaConocimiento[] = [...porTexto.values()].map(({ resumen, entradas }) => {
      const fuente = unico(entradas.map(e => e.fuente));
      const estado = unico(entradas.map(e => e.tema.estado));
      return {
        clave: entradas[0]!.tema.id,
        titulo: entradas[0]!.titulo,
        resumen,
        largo: resumen.length > RESUMEN_LARGO,
        entradas,
        fuente: fuente !== null && fuente !== fuenteComun ? fuente : null,
        estado: estado !== null && estado !== estadoComun ? estado : null,
        soloEquipo: entradas.some(e => !e.tema.visibleAgente),
        retirada: entradas.every(e => e.tema.estado === 'retirado'),
      };
    });

    const estados = ORDEN_ESTADOS.map(estado => ({ estado, cantidad: temas.filter(t => t.estado === estado).length })).filter(e => e.cantidad > 0);

    return {
      categoria,
      nombre: nombreCategoriaConocimiento(categoria),
      total: temas.length,
      filas,
      fuenteComun,
      fuenteConExcepciones: fuenteComun !== null && fuentes.some(f => f !== fuenteComun),
      estados,
    };
  });
}
