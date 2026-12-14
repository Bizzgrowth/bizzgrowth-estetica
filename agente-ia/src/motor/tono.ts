// Motor de reglas del agente. Viene de backend/src/chatbot/tono.ts (ADR-018, fase 1).
// Es la única copia: la del CRM se retiró en la fase 3.
import type { TonoAgente } from '../comun/contratos';

export abstract class Tono {
  abstract envolver(texto: string, nombre: string | null): string;
}

export class TonoFormal extends Tono {
  envolver(texto: string, nombre: string | null): string {
    const trato = nombre ? `Estimado/a ${nombre}` : 'Estimado/a';
    return `${trato}: ${texto}`;
  }
}

export class TonoCalido extends Tono {
  envolver(texto: string, _nombre: string | null): string {
    return texto;
  }
}

export class TonoPersonalizado extends TonoCalido {
  override envolver(texto: string, nombre: string | null): string {
    const base = super.envolver(texto, nombre);
    return nombre ? `${nombre}, ${base}` : base;
  }
}

export class FabricaTono {
  static desde(tono: TonoAgente): Tono {
    if (tono === 'formal') return new TonoFormal();
    if (tono === 'personalizado') return new TonoPersonalizado();
    return new TonoCalido();
  }
}
