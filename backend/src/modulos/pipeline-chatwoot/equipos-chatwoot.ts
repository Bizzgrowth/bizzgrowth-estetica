import type { CuentaChatwootPipeline } from './opciones';

/** Cuánto vale lo leído de un equipo: un cambio de miembros en Chatwoot se nota en un minuto. */
const VIGENCIA_MS = 60_000;

type Obj = Record<string, unknown>;

/**
 * a qué equipos de Chatwoot pertenece una persona, de los que
 * `CRM_PIPELINE_CHATWOOT_EQUIPOS` nombra. Se le pregunta a Chatwoot
 * (`GET /teams/:id/team_members`, v4.17.1 `TeamMemberPolicy#index?`) con el
 * token de administración del CRM, en el servidor: el navegador nunca dice a
 * qué equipo pertenece nadie. Un equipo que no existe (404) no abre nada (falla
 * cerrado); Chatwoot caído lanza (el controlador responde 502).
 */
export class EquiposDeChatwoot {
  private readonly leidos = new Map<number, { hasta: number; miembros: Set<number> }>();

  constructor(
    private readonly cuenta: CuentaChatwootPipeline,
    private readonly ahora: () => number = Date.now,
  ) {}

  /** Los equipos de `equipos` en los que está el usuario `usuarioId` de Chatwoot. */
  async deUsuario(usuarioId: number, equipos: readonly number[]): Promise<Set<number>> {
    const suyos = new Set<number>();
    for (const equipo of [...new Set(equipos)]) {
      if ((await this.miembros(equipo)).has(usuarioId)) suyos.add(equipo);
    }
    return suyos;
  }

  private async miembros(equipo: number): Promise<Set<number>> {
    const guardado = this.leidos.get(equipo);
    if (guardado && guardado.hasta > this.ahora()) return guardado.miembros;
    const r = await fetch(`${this.cuenta.baseUrl}/api/v1/accounts/${this.cuenta.accountId}/teams/${equipo}/team_members`, {
      headers: { 'api-access-token': this.cuenta.token, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    let miembros = new Set<number>();
    if (r.status !== 404) {
      if (!r.ok) throw new Error(`Chatwoot respondió ${r.status} al leer el equipo ${equipo}`);
      const cuerpo: unknown = await r.json();
      if (!Array.isArray(cuerpo)) throw new Error(`Chatwoot devolvió algo que no es la lista del equipo ${equipo}`);
      miembros = new Set(
        (cuerpo as Obj[]).map((u) => Number(u && typeof u === 'object' ? u.id : NaN)).filter((id) => Number.isSafeInteger(id) && id > 0),
      );
    }
    this.leidos.set(equipo, { hasta: this.ahora() + VIGENCIA_MS, miembros });
    return miembros;
  }
}
