/**
 * Límite de frecuencia por ventana fija de un minuto (DoS). En memoria: si el
 * proceso se reinicia, la ventana empieza de cero, que es lo prudente aquí.
 */
export class Limitador {
  private readonly ventanas = new Map<string, { inicio: number; n: number }>();

  constructor(
    private readonly maximo: number,
    private readonly ventanaMs = 60_000,
    private readonly reloj: () => number = () => Date.now(),
  ) {}

  permitir(clave: string): boolean {
    const ahora = this.reloj();
    const v = this.ventanas.get(clave);
    if (!v || ahora - v.inicio >= this.ventanaMs) {
      this.ventanas.set(clave, { inicio: ahora, n: 1 });
      if (this.ventanas.size > 1000) {
        for (const [k, x] of this.ventanas) if (ahora - x.inicio >= this.ventanaMs) this.ventanas.delete(k);
      }
      return true;
    }
    if (v.n >= this.maximo) return false;
    v.n += 1;
    return true;
  }

  /** ¿Ya se gastó el cupo de la ventana? (sin gastar uno). */
  agotado(clave: string): boolean {
    const v = this.ventanas.get(clave);
    return !!v && this.reloj() - v.inicio < this.ventanaMs && v.n >= this.maximo;
  }
}
