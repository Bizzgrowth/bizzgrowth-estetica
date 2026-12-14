import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ServiciosClavesComponent } from '../panel/claves/servicios-claves.component';

/**
 * «Servicios y claves» dentro de Chatwoot: la Dashboard
 * App que registra `ops/compose/prod/chatwoot/registrar-claves.sh` (apagada
 * hasta `MEJORAS_CLAVES=1`).
 *
 * Mismo patrón que «Respuestas de la IA» (`/chatwoot-respuestas-ia`): sin
 * `authGuard`, la sesión del CRM en `localStorage` y, si no hay, «inicia
 * sesión» en una pestaña aparte. No usa el contexto de la conversación: las
 * claves son del servidor. Chatwoot enseña la pestaña a todas las personas de
 * la cuenta; la API solo responde a quien tiene `ia:gestionar` y el
 * segundo factor activo, y a las demás la página les dice que no tienen
 * permiso. nginx solo deja enmarcarla a la bandeja de Chatwoot del mismo dominio.
 */
@Component({
  selector: 'app-chatwoot-claves',
  standalone: true,
  imports: [ServiciosClavesComponent],
  templateUrl: './chatwoot-claves.component.html',
  styleUrl: './chatwoot-claves.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatwootClavesComponent {}
