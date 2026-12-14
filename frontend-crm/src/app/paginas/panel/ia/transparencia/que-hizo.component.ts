import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import type { CampoFichaVista, FichaIa, TrazaTurno } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { horaNegocio } from '../../../../core/shared/utilidades/formato';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { ParaQuienIaComponent } from './para-quien.component';
import { TrazaIaComponent } from './traza.component';

const CLAVE_RECIENTES = 'crm.ia.conversaciones-recientes';

/** Nombres llanos de los campos estándar de la ficha, por si «Datos para agendar» no los trae. */
const NOMBRES_ESTANDAR: Record<string, string> = {
  nombres: 'Nombres',
  apellidos: 'Apellidos',
  tipoDocumento: 'Tipo de documento',
  numeroDocumento: 'Número de documento',
  edad: 'Edad',
  servicioInteres: 'Servicio',
  diaPreferido: 'Día',
  horaPreferida: 'Hora',
  paraQuien: 'Para quién es la cita',
  notas: 'Notas',
  // el resumen del caso que deja el agente al cerrar cada tramo.
  resumenCaso: 'Resumen del caso',
  // lo que el cliente da en un mensaje con varios datos («formulario lleno»).
  fechaNacimiento: 'Fecha de nacimiento',
  correo: 'Correo',
  celular: 'Celular',
  ciudad: 'Ciudad',
  direccion: 'Dirección',
};

const FUENTE: Record<CampoFichaVista['fuente'], string> = {
  cliente: 'Lo dijo el cliente',
  agente: 'Lo dedujo la IA',
  equipo: 'Lo escribió el equipo',
  crm: 'Ya estaba en el CRM',
};

export type EstadoCampoFicha = 'tiene' | 'falta' | 'no_valido';

export interface FilaFicha {
  campo: string;
  nombre: string;
  estado: EstadoCampoFicha;
  /** El valor, o null si está oculto (sin permiso) o falta. */
  valor: string | null;
  mensaje: string | null;
  origen: string | null;
  turnoId: string | null;
}

/**
 * Ficha sin valores, solo con lo que dicen las trazas (para quien no puede ver
 * los datos de la persona, o si no se sabe de qué persona es la conversación).
 */
export function fichaDesdeTrazas(turnos: TrazaTurno[], campos: { clave: string; nombre: string }[]): FilaFicha[] {
  const escritos = new Map<string, string>();
  let faltan: string[] = [];
  for (const t of [...turnos].sort((a, b) => a.inicio.localeCompare(b.inicio))) {
    if (!t.ficha) continue;
    for (const c of t.ficha.escritos) escritos.set(c, t.turnoId);
    faltan = t.ficha.faltan;
  }
  const claves = [...new Set([...campos.map(c => c.clave), ...escritos.keys()])];
  return claves.map(campo => {
    const nombre = campos.find(c => c.clave === campo)?.nombre ?? NOMBRES_ESTANDAR[campo] ?? campo;
    const turno = escritos.get(campo) ?? null;
    const estado: EstadoCampoFicha = turno && !faltan.includes(campo) ? 'tiene' : 'falta';
    return { campo, nombre, estado, valor: null, mensaje: null, origen: turno ? 'Lo guardó la IA' : null, turnoId: turno };
  });
}

/** Ficha con valores (`GET /api/ia/fichas/…`): «tiene», «falta» o «no válido», con su origen. */
export function fichaDesdeApi(ficha: FichaIa, campos: { clave: string; nombre: string }[]): FilaFicha[] {
  const noCumple = new Map<string, string | null>();
  const falta = new Set<string>();
  for (const f of [...ficha.faltan.apartar, ...ficha.faltan.traspaso]) {
    if (f.motivo === 'no_cumple') noCumple.set(f.campo, f.mensaje);
    else falta.add(f.campo);
  }
  const claves = [...new Set([...campos.map(c => c.clave), ...Object.keys(ficha.campos)])];
  return claves.map(campo => {
    const nombre = campos.find(c => c.clave === campo)?.nombre ?? NOMBRES_ESTANDAR[campo] ?? campo;
    const v = ficha.campos[campo];
    const estado: EstadoCampoFicha = noCumple.has(campo) ? 'no_valido' : v ? 'tiene' : 'falta';
    return { campo, nombre, estado, valor: v?.valor ?? null, mensaje: noCumple.get(campo) ?? null, origen: v ? FUENTE[v.fuente] : null, turnoId: v?.turnoId ?? null };
  });
}

/**
 * «Qué hizo la IA»: se elige una conversación y se ven sus
 * turnos, contados en llano, y la ficha del cliente: qué datos para agendar
 * tiene, cuáles faltan o no son válidos y de qué turno salió cada uno. Los
 * valores solo los ve quien tiene permiso sobre leads o clientes; los demás,
 * enmascarados.
 */
@Component({
  selector: 'app-que-hizo-ia',
  standalone: true,
  imports: [IconoComponent, TrazaIaComponent, ParaQuienIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './transparencia-ia.scss',
  templateUrl: './que-hizo.component.html',
})
export class QueHizoIaComponent {
  private api = inject(IaApi);
  private permisos = inject(IaEstado).permisos;
  private router = inject(Router);
  private ruta = inject(ActivatedRoute);

  readonly hora = horaNegocio;
  readonly conversacion = signal('');
  readonly abierta = signal<string | null>(null);
  readonly turnos = signal<TrazaTurno[]>([]);
  readonly siguiente = signal<string | null>(null);
  readonly retencion = signal(30);
  readonly persona = signal<{ tipo: 'lead' | 'cliente'; id: string } | null>(null);
  readonly ficha = signal<FichaIa | null>(null);
  readonly errorFicha = signal<string | null>(null);
  readonly campos = signal<{ clave: string; nombre: string }[]>([]);
  readonly cargando = signal(false);
  readonly error = signal<string | null>(null);
  readonly elegido = signal<string | null>(null);
  readonly recientes = signal<string[]>(this.leerRecientes());

  /** ¿Puede ver los valores de la ficha? `ia:gestionar` y además `lead:leer` o `cliente:leer`, según la persona (datos de una persona). */
  readonly veValores = computed(() => {
    const p = this.persona();
    if (!p) return false;
    return p.tipo === 'lead' ? this.permisos().leadLeer : this.permisos().clienteLeer;
  });

  readonly filasFicha = computed<FilaFicha[]>(() => {
    const f = this.ficha();
    return f && this.veValores() ? fichaDesdeApi(f, this.campos()) : fichaDesdeTrazas(this.turnos(), this.campos());
  });

  readonly nombresCampos = computed<Record<string, string>>(() => {
    const nombres: Record<string, string> = { ...NOMBRES_ESTANDAR };
    for (const c of this.campos()) nombres[c.clave] = c.nombre;
    return nombres;
  });

  readonly turnosOrdenados = computed(() => [...this.turnos()].sort((a, b) => a.inicio.localeCompare(b.inicio)));

  constructor() {
    // Los nombres de los «Datos para agendar» publicados: los mismos que exige el agente.
    this.api.lista('dato_agendar', 'publicada').subscribe({
      next: l => this.campos.set(l.items.filter(i => i.activo).map(i => ({ clave: i.clave, nombre: i.efectivo.etiqueta }))),
      error: () => undefined,
    });
    const inicial = this.ruta.snapshot.queryParamMap.get('conversacion');
    if (inicial) {
      this.conversacion.set(inicial);
      this.ver();
    }
  }

  escribir(evento: Event): void {
    this.conversacion.set((evento.target as HTMLInputElement).value);
  }

  ver(numero: string = this.conversacion()): void {
    const conversacion = numero.trim();
    if (!conversacion || this.cargando()) return;
    this.conversacion.set(conversacion);
    this.cargando.set(true);
    this.error.set(null);
    this.ficha.set(null);
    this.errorFicha.set(null);
    this.api.trazas(conversacion).subscribe({
      next: r => {
        this.cargando.set(false);
        this.abierta.set(conversacion);
        this.turnos.set(r.turnos);
        this.siguiente.set(r.siguiente);
        this.retencion.set(r.retencionDias);
        // La persona del CRM de esa conversación. Solo llega a quien puede ver leads o clientes.
        const persona = r.personaTipo && r.personaId ? { tipo: r.personaTipo, id: r.personaId } : null;
        this.persona.set(persona);
        this.elegido.set(null);
        this.recordar(conversacion);
        // `merge`: la pestaña elegida en la sección (`?vista=`) se queda.
        void this.router.navigate([], { relativeTo: this.ruta, queryParams: { conversacion }, queryParamsHandling: 'merge', replaceUrl: true });
        if (persona && this.veValores()) this.cargarFicha(persona);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.error.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar lo que hizo la IA en esa conversación. Vuelve a intentarlo en un momento.');
      },
    });
  }

  verAnteriores(): void {
    const antes = this.siguiente();
    const conversacion = this.abierta();
    if (!antes || !conversacion) return;
    this.api.trazas(conversacion, antes).subscribe({
      next: r => {
        this.turnos.update(t => [...t, ...r.turnos]);
        this.siguiente.set(r.siguiente);
      },
      error: (e: unknown) => this.error.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar los turnos anteriores. Vuelve a intentarlo en un momento.'),
    });
  }

  private cargarFicha(persona: { tipo: 'lead' | 'cliente'; id: string }): void {
    this.api.ficha(persona.tipo, persona.id).subscribe({
      next: f => this.ficha.set(f),
      error: (e: unknown) => this.errorFicha.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar la ficha. Vuelve a intentarlo en un momento.'),
    });
  }

  irATurno(turnoId: string | null): void {
    if (!turnoId) return;
    this.elegido.set(turnoId);
    setTimeout(() => document.querySelector(`[data-traza="${turnoId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  horaDe(turnoId: string | null): string {
    const t = this.turnos().find(x => x.turnoId === turnoId);
    return t ? horaNegocio(t.inicio) : '';
  }

  textoEstado(e: EstadoCampoFicha): string {
    return e === 'tiene' ? 'Lo tiene' : e === 'falta' ? 'Falta' : 'No válido';
  }

  private recordar(conversacion: string): void {
    const lista = [conversacion, ...this.recientes().filter(c => c !== conversacion)].slice(0, 6);
    this.recientes.set(lista);
    try {
      localStorage.setItem(CLAVE_RECIENTES, JSON.stringify(lista));
    } catch {
      // Sin almacenamiento sigue funcionando; solo no se recuerda.
    }
  }

  private leerRecientes(): string[] {
    try {
      const crudo = localStorage.getItem(CLAVE_RECIENTES);
      const lista: unknown = crudo ? JSON.parse(crudo) : [];
      return Array.isArray(lista) ? lista.filter((x): x is string => typeof x === 'string').slice(0, 6) : [];
    } catch {
      return [];
    }
  }
}
