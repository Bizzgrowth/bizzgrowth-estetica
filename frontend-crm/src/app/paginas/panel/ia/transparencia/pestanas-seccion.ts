import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { map } from 'rxjs';

export interface PestanaSeccion<T extends string> {
  clave: T;
  titulo: string;
}

/**
 * Pestañas de una sección que junta dos pantallas («Qué ve la IA»,
 * «Qué hizo la IA»). Solo salen las que el rol puede abrir; la elegida va
 * en `?vista=` para que un enlace (o una ruta vieja que redirige) abra la
 * pestaña justa. Una `vista` que el rol no puede abrir cae en la primera que sí.
 */
export function pestanasSeccion<T extends string>(visibles: Signal<PestanaSeccion<T>[]>) {
  const router = inject(Router);
  const ruta = inject(ActivatedRoute);
  const pedida = toSignal(ruta.queryParamMap.pipe(map(q => q.get('vista'))), { initialValue: ruta.snapshot.queryParamMap.get('vista') });
  const actual = computed<T | null>(() => {
    const lista = visibles();
    return lista.find(p => p.clave === pedida())?.clave ?? lista[0]?.clave ?? null;
  });
  const elegir = (clave: T): void => {
    void router.navigate([], { relativeTo: ruta, queryParams: { vista: clave }, queryParamsHandling: 'merge' });
  };
  return { visibles, actual, elegir };
}

/** Estilos de las pestañas (los mismos rasgos que las de «Respuestas de la IA»). */
export const ESTILOS_PESTANAS = `
  :host { display: flex; flex-direction: column; gap: var(--crm-e3); }
  .sec-pestanas {
    display: inline-flex; flex-wrap: wrap; gap: 0.125rem; align-self: flex-start; max-width: 100%; padding: 0.25rem;
    border: 1px solid var(--crm-vidrio-borde); border-radius: 14px; background-color: var(--crm-vidrio-fuerte);
    -webkit-backdrop-filter: var(--crm-vidrio-desenfoque); backdrop-filter: var(--crm-vidrio-desenfoque);
    box-shadow: var(--crm-sombra-s); box-sizing: border-box;
  }
  .sec-pestana {
    display: inline-flex; align-items: center; min-height: 2.5rem; padding: 0 0.875rem; border: 0; border-radius: 10px;
    background: transparent; color: var(--crm-texto-suave); font: inherit; font-size: 0.875rem; font-weight: 600;
    cursor: pointer; transition: background-color var(--crm-transicion), color var(--crm-transicion);
  }
  .sec-pestana:hover { color: var(--crm-texto-titulo); background-color: var(--crm-acento-tenue); }
  .sec-pestana:focus-visible { outline: 2px solid var(--crm-acento); outline-offset: -2px; }
  .sec-pestana--activa, .sec-pestana--activa:hover {
    color: var(--crm-acento-fuerte); background-color: var(--crm-superficie);
    box-shadow: 0 1px 3px rgba(31, 36, 51, 0.08), 0 0 0 1px var(--crm-acento-borde);
  }
  .sec-nota { margin: 0; font-size: 0.8125rem; line-height: 1.55; color: var(--crm-texto-suave); }
`;
