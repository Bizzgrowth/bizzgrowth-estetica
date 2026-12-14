import { Injectable, signal, computed } from '@angular/core';

/**
 * Cuánto tiene que durar una petición para que aparezca el velo global.
 *
 * Antes el velo salía en el mismo instante de la petición: con las que
 * responden rápido (la mayoría) la pantalla se atenuaba y volvía en un
 * parpadeo, que se veía como un «flasheo» al entrar a Indicadores o a
 * Documentos. Con la espera, solo lo lento enseña la carga.
 */
export const ESPERA_VELO_MS = 400;

@Injectable({
  providedIn: 'root',
})
export class SpinnerService {
  private activeRequests = signal(0);
  private key = signal(0);
  private velo = signal(false);
  private temporizador: ReturnType<typeof setTimeout> | null = null;

  public readonly elementsReady = computed(() => this.activeRequests() === 0);

  /** Hay peticiones en vuelo (al instante; para quien necesite saberlo). */
  loading = computed(() => this.activeRequests() > 0);
  /** El velo se ve: hay peticiones en vuelo desde hace al menos {@link ESPERA_VELO_MS}. */
  readonly visible = this.velo.asReadonly();
  spinnerKey = computed(() => this.key());

  show() {
    this.activeRequests.update((count) => count + 1);
    this.key.update((k) => k + 1);
    if (this.temporizador === null && !this.velo()) {
      this.temporizador = setTimeout(() => {
        this.temporizador = null;
        if (this.activeRequests() > 0) this.velo.set(true);
      }, ESPERA_VELO_MS);
    }
  }

  hide() {
    this.activeRequests.update((count) => Math.max(0, count - 1));
    if (this.activeRequests() === 0) {
      if (this.temporizador !== null) clearTimeout(this.temporizador);
      this.temporizador = null;
      this.velo.set(false);
    }
  }
}
