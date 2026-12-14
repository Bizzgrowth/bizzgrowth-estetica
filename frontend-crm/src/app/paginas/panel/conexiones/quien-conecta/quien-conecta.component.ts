import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { PASOS_CONECTOR, type PersonaQueConecta, type QuienConectaNumeros } from '@bizzgrowth-crm/contratos';
import { AvatarComponent } from '../../../../core/shared/components/avatar/avatar.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { FilaConectorComponent } from '../fila-conector/fila-conector.component';

/** Cuántas caras se ven en el resumen y cuántas filas por tanda en la tabla. */
const CARAS = 5;
const POR_TANDA = 20;

const TEXTO_CHATWOOT: Readonly<Record<PersonaQueConecta['chatwoot'], string>> = {
  vinculada: 'Vinculada',
  sin_vincular: 'Sin vincular',
  plataforma: 'Usuario de la plataforma',
};

/** Sin tildes ni mayúsculas, para buscar «gestion» y encontrar «Gestión». */
const normal = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');

/**
 * «Quién puede conectar números», compacto. Se calcula en cada lectura de los usuarios reales con el permiso
 * «Conexiones» (`quienConecta` de `GET /api/conexiones`), así que crece solo con la cuenta.
 *  · Plegado: «5 personas», sus caras (hasta 5 y «+N») y cuántas faltan por vincular a Chatwoot.
 *  · «Ver todas»: una tabla con búsqueda (nombre o rol), el rol, si está vinculada a Chatwoot y «Vincular», que lleva a
 *    Pipeline › Equipos › «Asesoras en Chatwoot». Por tandas de 20 («Ver más»), para que no sea una lista eterna.
 */
@Component({
  selector: 'app-quien-conecta',
  standalone: true,
  imports: [MatButtonModule, RouterLink, AvatarComponent, IconoComponent, FilaConectorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './quien-conecta.component.html',
  styleUrl: './quien-conecta.component.scss',
})
export class QuienConectaComponent {
  readonly quien = input.required<QuienConectaNumeros>();

  readonly PASOS = PASOS_CONECTOR.quienConecta;
  readonly TEXTO = TEXTO_CHATWOOT;
  readonly rutaVincular = '/panel/pipeline-asesoras';
  readonly consultaVincular = { vista: 'equipos' };

  readonly abierta = signal(false);
  readonly busqueda = signal('');
  readonly visibles = signal(POR_TANDA);

  readonly personas = computed(() => this.quien().personas);
  readonly caras = computed(() => this.personas().slice(0, CARAS));
  readonly mas = computed(() => Math.max(0, this.personas().length - CARAS));
  readonly sinVincular = computed(() => this.personas().filter(p => p.chatwoot === 'sin_vincular').length);

  readonly resumen = computed(() => {
    const n = this.personas().length;
    if (!n) return 'Nadie tiene el permiso «Conexiones».';
    return `${n} ${n === 1 ? 'persona tiene' : 'personas tienen'} el permiso «Conexiones».`;
  });

  readonly uso = computed(() => {
    const n = this.sinVincular();
    return n ? (n === 1 ? '1 persona todavía no tiene cuenta en Chatwoot' : `${n} personas todavía no tienen cuenta en Chatwoot`) : '';
  });

  readonly filtradas = computed(() => {
    const q = normal(this.busqueda().trim());
    return q ? this.personas().filter(p => normal(`${p.nombre} ${p.rol}`).includes(q)) : this.personas();
  });

  readonly enPantalla = computed(() => this.filtradas().slice(0, this.visibles()));

  buscar(evento: Event): void {
    this.busqueda.set((evento.target as HTMLInputElement).value);
    this.visibles.set(POR_TANDA);
  }

  verMas(): void {
    this.visibles.update(n => n + POR_TANDA);
  }
}
