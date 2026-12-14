import { Controller, Get, Header, Inject, Injectable, Req } from '@nestjs/common';
import {
  SIN_ASIGNAR_MAX,
  TEXTO_MOTIVO_SIN_ASIGNAR,
  MOTIVOS_SIN_ASIGNAR,
  type ConversacionSinAsignar,
  type MotivoSinAsignar,
  type SinAsignarVista,
} from '../../comun/contratos';
import { AdministracionChatwoot, idsTecnicosChatwoot } from '../../integraciones/chatwoot';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';

/** Lo que se lee del sincronizador (las conversaciones en memoria) y de Chatwoot con el token de administración. */
/** «Chats sin una persona» mientras la lectura de Chatwoot arranca. */
export const CONECTANDO_CHATWOOT_CHATS = 'Conectando con Chatwoot… tarda unos minutos después de una actualización; los chats aparecen aquí cuando termine.';

export type PuertoLecturaSinAsignar = Pick<SincronizadorChatwoot, 'estado' | 'todas' | 'nombreBandeja'>;
export type PuertoChatwootSinAsignar = Pick<AdministracionChatwoot, 'configurada' | 'bandejasConReparto' | 'miembrosBandeja' | 'agentes'>;

/** Lo que sabe el CRM de cada línea: si reparte sola, quién está (sin las cuentas técnicas) y quién está conectado. */
export interface LineaReparto {
  repartoAutomatico: boolean;
  personas: number;
  conectadas: number;
}

/** Lo de Chatwoot se relee como mucho cada minuto (una llamada por línea): la pantalla se refresca sola. */
export const CACHE_REPARTO_MS = 60_000;

/**
 * El motivo de UNA conversación sin persona (pura). Con la IA (`pending`): `con_ia`. Abierta: la línea sin
 * personas, la línea que no reparte sola, nadie conectado o, si nada de eso, «debería repartirse» (`por_repartir`).
 * Sin datos de la línea (no se pudo leer), `por_repartir`.
 */
export function motivoSinAsignar(c: Pick<ConversacionDerivada, 'estado'>, linea: LineaReparto | undefined): MotivoSinAsignar {
  if (c.estado === 'pending') return 'con_ia';
  if (!linea) return 'por_repartir';
  if (linea.personas === 0) return 'linea_sin_personas';
  if (!linea.repartoAutomatico) return 'linea_no_reparte';
  if (linea.conectadas === 0) return 'nadie_conectado';
  return 'por_repartir';
}

/** La vista (pura): solo conversaciones abiertas o con la IA, sin persona; las que más esperan primero. */
export function vistaSinAsignar(
  conversaciones: readonly ConversacionDerivada[],
  lineas: ReadonlyMap<number, LineaReparto>,
  nombreLinea: (id: number) => string,
  ahora: Date,
  aviso: string | null,
): SinAsignarVista {
  const sin = conversaciones
    .filter(c => (c.estado === 'open' || c.estado === 'pending') && c.asignadaA === null)
    .map(c => ({ c, motivo: motivoSinAsignar(c, lineas.get(c.bandejaId)) }))
    .sort((a, b) => (a.c.ultimoEntrante ?? Number.POSITIVE_INFINITY) - (b.c.ultimoEntrante ?? Number.POSITIVE_INFINITY) || a.c.id - b.c.id);
  const cuenta = new Map<MotivoSinAsignar, number>();
  for (const { motivo } of sin) cuenta.set(motivo, (cuenta.get(motivo) ?? 0) + 1);
  const lista: ConversacionSinAsignar[] = sin.slice(0, SIN_ASIGNAR_MAX).map(({ c, motivo }) => ({
    conversacionId: c.id,
    lineaId: c.bandejaId,
    linea: nombreLinea(c.bandejaId),
    motivo,
    ultimoMensajeCliente: c.ultimoEntrante === null ? null : new Date(c.ultimoEntrante).toISOString(),
  }));
  return {
    disponible: true,
    aviso,
    total: sin.length,
    porMotivo: MOTIVOS_SIN_ASIGNAR.filter(m => cuenta.has(m)).map(m => ({ motivo: m, texto: TEXTO_MOTIVO_SIN_ASIGNAR[m], cantidad: cuenta.get(m)! })),
    conversaciones: lista,
    calculadoEn: ahora.toISOString(),
  };
}

/**
 * (lista única fila 30): por qué un chat no tiene a una persona. Lee las conversaciones que ya tiene en
 * memoria el sincronizador y, de Chatwoot con el token de administración, si cada línea reparte sola
 * (`enable_auto_assignment`), quién es miembro (sin las cuentas técnicas, `CHATWOOT_USUARIOS_TECNICOS` o correo
 * `.invalid`) y quién está conectado. Nada de mensajes, nombres ni datos de salud.
 */
@Injectable()
export class CasosSinAsignar {
  private cache: { hasta: number; lineas: Map<number, LineaReparto> } | null = null;

  constructor(
    @Inject(SincronizadorChatwoot) private readonly lectura: PuertoLecturaSinAsignar,
    @Inject(AdministracionChatwoot) private readonly chatwoot: PuertoChatwootSinAsignar,
  ) {}

  async vista(contexto: Contexto, ahora: Date = new Date()): Promise<SinAsignarVista> {
    exigirCuenta(contexto);
    const lectura = this.lectura.estado();
    if (!lectura.disponible) {
      // mientras la lectura arranca, en neutro; la alarma, solo si está apagada o falló.
      const conectando = lectura.conectando === true;
      const aviso = conectando ? CONECTANDO_CHATWOOT_CHATS : 'El CRM no está leyendo Chatwoot en este momento.';
      return { disponible: false, conectando, aviso, total: 0, porMotivo: [], conversaciones: [], calculadoEn: ahora.toISOString() };
    }
    let aviso: string | null = null;
    let lineas = new Map<number, LineaReparto>();
    try {
      lineas = await this.lineas(ahora);
    } catch {
      aviso = 'No pudimos leer quién está en cada línea de Chatwoot: los motivos de los chats abiertos pueden ser menos precisos.';
    }
    return vistaSinAsignar(this.lectura.todas(), lineas, id => this.lectura.nombreBandeja(id), ahora, aviso);
  }

  private async lineas(ahora: Date): Promise<Map<number, LineaReparto>> {
    if (this.cache && this.cache.hasta > ahora.getTime()) return this.cache.lineas;
    if (!this.chatwoot.configurada()) throw new Error('Chatwoot no está configurado.');
    const [bandejas, agentes] = await Promise.all([this.chatwoot.bandejasConReparto(), this.chatwoot.agentes()]);
    const tecnicos = idsTecnicosChatwoot();
    const personas = new Map(agentes.filter(a => !a.tecnico && !tecnicos.has(a.id)).map(a => [a.id, a]));
    const lineas = new Map<number, LineaReparto>();
    for (const b of bandejas) {
      const miembros = (await this.chatwoot.miembrosBandeja(b.id)).filter(id => personas.has(id));
      lineas.set(b.id, {
        repartoAutomatico: b.repartoAutomatico,
        personas: miembros.length,
        conectadas: miembros.filter(id => personas.get(id)!.disponibilidad === 'online').length,
      });
    }
    this.cache = { hasta: ahora.getTime() + CACHE_REPARTO_MS, lineas };
    return lineas;
  }
}

type Peticion = { contexto: Contexto };

/** `GET /api/ejecutivo/sin-asignar`: lo ve quien ve Supervisión (`panel:ejecutivo`), como las conexiones. */
@Controller('ejecutivo/sin-asignar')
export class ControladorSinAsignar {
  constructor(@Inject(CasosSinAsignar) private readonly casos: CasosSinAsignar) {}

  @Get()
  @Permiso('panel:ejecutivo')
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion) {
    return this.casos.vista(p.contexto);
  }
}
