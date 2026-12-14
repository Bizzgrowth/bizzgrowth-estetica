import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ColumnaTablero, EquipoPipeline, PipelineVista, ResultadoMovimiento, TableroPipeline, TarjetaPipeline } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { ErrorNoAutenticado, ErrorNoEncontrado } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { quienEnChatwoot, sesionDeCabeceras, type PersonaDeChatwoot } from '../chatwoot-botones/sesion-chatwoot';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { CasosPipelineAsesoras, type MiradaChatwoot } from '../pipeline-asesoras/casos-pipeline-asesoras';
import { ConversacionesDePersonas, claveDePersona, type FuenteConversaciones } from './conversaciones-de-personas';
import { EquiposDeChatwoot } from './equipos-chatwoot';
import { OPCIONES_PIPELINE_CHATWOOT, type CuentaChatwootPipeline, type OpcionesPipelineChatwoot } from './opciones';

/** Las cabeceras de la petición (las `X-Cw-*` de la sesión de Chatwoot). */
export type Cabeceras = Record<string, string | string[] | undefined>;

const ADMINISTRADOR = 'administrator';

/** Lo que pide el script al cargar Chatwoot. `activo: false` (apagado): no pone la entrada «Pipeline». */
export type EstadoPipelineChatwoot =
  | { activo: false }
  | {
      activo: true;
      /** Administrador de Chatwoot: ve todos los pipelines y los enlaces para editarlos en el CRM. */
      administrador: boolean;
      /** La cuenta de Chatwoot (para la ruta de cada conversación). */
      cuentaChatwoot: number;
      pipelines: PipelineVista[];
      /** Por qué un agente no ve ninguno, si es por sus equipos; si no, `null`. */
      aviso: string | null;
    };

/** Una tarjeta con su conversación de Chatwoot (`null`: no se conoce; la tarjeta lleva a la ficha del CRM). */
export type TarjetaChatwoot = TarjetaPipeline & { conversacion: number | null };
export type TableroChatwoot = Omit<TableroPipeline, 'columnas'> & { columnas: (Omit<ColumnaTablero, 'personas'> & { personas: TarjetaChatwoot[] })[] };

export const AVISO_SIN_EQUIPOS = 'Tus equipos de Chatwoot no tienen pipelines asignados. Pídeselo a quien administra.';

/**
 * el «Pipeline» del menú de Conversaciones de
 * Chatwoot (`frontend-crm/public/chatwoot/pipeline.js`).
 *
 * Quién es quien mira lo dice CHATWOOT, como en el script manda la
 * sesión de quien está conectado en `X-Cw-*` y aquí se comprueba contra
 * `GET /api/v1/profile` (`sesion-chatwoot.ts`, sin guardar ni registrar esas
 * cabeceras). El rol en la cuenta y los equipos también salen de Chatwoot,
 * nunca del navegador. Las reglas de mover son las del panel
 * (`CasosPipelineAsesoras.moverDesdeChatwootMenu` → `moverNucleo`), con
 * historial y auditoría a nombre del usuario de Chatwoot.
 *
 * La cuenta del CRM es la activa más antigua (la del negocio; la misma regla
 * que el receptor de etiquetas y el scoring).
 */
@Injectable()
export class ServicioPipelineChatwoot {
  private readonly registro = new Logger('PipelineChatwoot');
  private readonly equipos: EquiposDeChatwoot | null;
  private readonly conversaciones: ConversacionesDePersonas;
  private cuentaCrm: { id: string | null; hasta: number } | null = null;

  constructor(
    @Inject(OPCIONES_PIPELINE_CHATWOOT) private readonly opciones: OpcionesPipelineChatwoot,
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(CasosPipelineAsesoras) private readonly casos: CasosPipelineAsesoras,
    @Inject(SincronizadorChatwoot) fuente: FuenteConversaciones,
  ) {
    this.equipos = opciones.cuenta ? new EquiposDeChatwoot(opciones.cuenta) : null;
    this.conversaciones = new ConversacionesDePersonas(db, fuente);
  }

  get encendido(): boolean {
    return this.opciones.encendido;
  }

  async estado(cabeceras: Cabeceras): Promise<EstadoPipelineChatwoot> {
    if (!this.opciones.encendido) return { activo: false };
    const { mirada, cuentaId } = await this.mirar(cabeceras);
    const pipelines = await this.casos.listarDesdeChatwoot(cuentaId, mirada);
    return {
      activo: true,
      administrador: mirada.administrador,
      cuentaChatwoot: Number(this.cuenta().accountId),
      pipelines,
      aviso: !mirada.administrador && mirada.areas.length === 0 ? AVISO_SIN_EQUIPOS : null,
    };
  }

  async tablero(cabeceras: Cabeceras, pipelineId: string): Promise<TableroChatwoot> {
    this.exigirEncendido();
    const { mirada, cuentaId } = await this.mirar(cabeceras);
    const tablero = await this.casos.tableroDesdeChatwoot(cuentaId, pipelineId, mirada);
    const personas = tablero.columnas.flatMap((c) => c.personas.map((p) => ({ tipo: p.tipo, id: p.id })));
    const conversaciones = await this.conversaciones.deTarjetas(cuentaId, personas);
    return {
      ...tablero,
      columnas: tablero.columnas.map((c) => ({
        ...c,
        personas: c.personas.map((p) => ({ ...p, conversacion: conversaciones.get(claveDePersona(p)) ?? null })),
      })),
    };
  }

  async mover(cabeceras: Cabeceras, pipelineId: string, cuerpo: unknown): Promise<ResultadoMovimiento> {
    this.exigirEncendido();
    const { mirada, cuentaId } = await this.mirar(cabeceras);
    const hecho = await this.casos.moverDesdeChatwootMenu(cuentaId, pipelineId, cuerpo, mirada, async (persona) => {
      return (await this.conversaciones.deTarjetas(cuentaId, [persona])).get(claveDePersona(persona)) ?? null;
    });
    if (hecho.cambio) {
      // Sin nombres ni teléfonos: el id del usuario de Chatwoot y los ids del CRM.
      this.registro.log(`movimiento desde el menú de Chatwoot por el usuario ${mirada.usuarioId} de Chatwoot: pipeline ${hecho.pipelineId}, etapa ${hecho.etapaId}`);
    }
    return hecho;
  }

  //****  Quién mira  ****//

  private cuenta(): CuentaChatwootPipeline {
    if (!this.opciones.cuenta) throw new ErrorChatwootNoDisponible('Chatwoot no está conectado al CRM.');
    return this.opciones.cuenta;
  }

  private exigirEncendido(): void {
    if (!this.opciones.encendido) throw new ErrorNoEncontrado();
  }

  /** La persona de Chatwoot (401 si la sesión no vale para esta cuenta; 502 si Chatwoot no contesta), lo que ve y la cuenta del CRM. */
  private async mirar(cabeceras: Cabeceras): Promise<{ persona: PersonaDeChatwoot; mirada: MiradaChatwoot; cuentaId: string }> {
    const cuenta = this.cuenta();
    let persona: PersonaDeChatwoot | null;
    try {
      persona = await quienEnChatwoot(cuenta.baseUrl, cuenta.accountId, sesionDeCabeceras((n) => cabeceras[n]));
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos comprobar la sesión en Chatwoot: ${(e as Error).message}`);
    }
    if (!persona) throw new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.');
    const administrador = persona.rol === ADMINISTRADOR;
    let areas: EquipoPipeline[] = [];
    if (!administrador && this.opciones.equipos.length > 0) {
      let suyos: Set<number>;
      try {
        suyos = await this.equipos!.deUsuario(persona.id, this.opciones.equipos.map((e) => e.equipo));
      } catch (e) {
        throw new ErrorChatwootNoDisponible(`No pudimos leer tus equipos en Chatwoot: ${(e as Error).message}`);
      }
      areas = [...new Set(this.opciones.equipos.filter((e) => suyos.has(e.equipo)).map((e) => e.area))];
    }
    const cuentaId = await this.cuentaDelCrm();
    return { persona, mirada: { usuarioId: persona.id, administrador, areas }, cuentaId };
  }

  /** La cuenta activa más antigua del CRM (la del negocio), un minuto en memoria. */
  private async cuentaDelCrm(): Promise<string> {
    const ahora = Date.now();
    if (!this.cuentaCrm || this.cuentaCrm.hasta <= ahora) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
      this.cuentaCrm = { id: fila.rows[0]?.id ?? null, hasta: ahora + 60_000 };
    }
    if (!this.cuentaCrm.id) throw new ErrorNoEncontrado('No hay ningún negocio activo en el CRM.');
    return this.cuentaCrm.id;
  }
}
