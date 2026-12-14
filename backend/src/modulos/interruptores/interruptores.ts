import { Body, Controller, Get, Inject, Injectable, Logger, Optional, Param, Put, Req, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  CATALOGO_INTERRUPTORES,
  PANTALLAS_INTERRUPTOR,
  definicionInterruptor,
  listaParametroValida,
  parametroValido,
  textoParametroValido,
  type ClaveInterruptor,
  type DefinicionInterruptor,
  type InterruptorVista,
  type PantallaInterruptor,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Migrador } from '../../nucleo/migrador';
import type { Contexto } from '../../nucleo/contexto';
import { ExigeMfa, Permiso } from '../../nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { esDeSoloLectura, puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { estadoDelInterruptor, faltaParaInterruptor, fijarDecisionDelPanel, listaNegocio, parametroNegocio, textoNegocio } from './estado';

/** Cada cuánto se relee lo que decidió el negocio (así el worker se entera de un cambio hecho en la API). */
export const RELECTURA_INTERRUPTORES_MS = 30_000;

const SQL_CUENTA_NEGOCIO = `SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`;

/**
 * Tiene en memoria lo que decidió el negocio (`interruptores`, 195) para la cuenta del negocio: lo relee al
 * arrancar, a los pocos segundos (la tabla puede nacer a la vez que arranca) y cada {@link RELECTURA_INTERRUPTORES_MS}.
 */
@Injectable()
export class Interruptores implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Interruptores');
  private temporizador: NodeJS.Timeout | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Optional() @Inject(Migrador) private readonly migrador?: Pick<Migrador, 'listo'> | null,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.migrador?.listo.catch(() => undefined);
    await this.recargar();
    setTimeout(() => void this.recargar(), 5_000).unref?.();
    this.temporizador = setInterval(() => void this.recargar(), RELECTURA_INTERRUPTORES_MS);
    this.temporizador.unref?.();
  }

  onModuleDestroy(): void {
    if (this.temporizador) clearInterval(this.temporizador);
  }

  /** Relee lo que decidió el negocio. Si falla, se queda con lo que tenía. */
  async recargar(): Promise<void> {
    try {
      const r = await this.db.query<{ clave: string; encendido: boolean | null; parametros: Record<string, unknown> | null }>(
        `SELECT clave, encendido, parametros FROM interruptores WHERE cuenta_id = (${SQL_CUENTA_NEGOCIO})`,
      );
      for (const d of CATALOGO_INTERRUPTORES) {
        const fila = r.rows.find(f => f.clave === d.clave);
        fijarDecisionDelPanel(d.clave, fila?.encendido ?? null, fila?.parametros ?? {});
      }
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== '42P01') this.log.warn(`No se pudieron leer los interruptores del negocio: ${(error as Error).message}`);
    }
  }
}

const MOTIVO_FRENO = 'Apagado desde el servidor por seguridad.';
const MOTIVO_SIN_ADMINISTRAR = 'Lo cambia quien administra este módulo.';
const TITULOS = new Map<string, string>(CATALOGO_INTERRUPTORES.map(d => [d.clave, d.titulo]));

/**
 * Ver y cambiar los interruptores de una pantalla. Cada uno lo ve quien puede leer su módulo (`permisoVer`) y lo cambia
 * quien lo administra (`permiso`); cada cambio queda en la auditoría (`interruptor_cambiado`) con cuál, quién y
 * cuándo.
 */
@Injectable()
export class CasosInterruptores {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  /** El entorno que se mira (las pruebas lo cambian). */
  entorno: NodeJS.ProcessEnv = process.env;

  async deLaPantalla(contexto: Contexto, pantallaCruda: string): Promise<InterruptorVista[]> {
    const cuentaId = exigirCuenta(contexto);
    if (!(PANTALLAS_INTERRUPTOR as readonly string[]).includes(pantallaCruda)) throw new ErrorNoEncontrado('Esa pantalla no tiene interruptores.');
    const pantalla = pantallaCruda as PantallaInterruptor;
    const propias: DefinicionInterruptor[] = [];
    const cambiables = new Set<string>();
    for (const d of CATALOGO_INTERRUPTORES as readonly DefinicionInterruptor[]) {
      if (d.pantalla !== pantalla) continue;
      const cambia = await puedeEfectivo(this.db, contexto, d.permiso);
      if (cambia) cambiables.add(d.clave);
      if (cambia || (d.permisoVer && (await puedeEfectivo(this.db, contexto, d.permisoVer)))) propias.push(d);
    }
    if (propias.length === 0) return [];
    const soloConsulta = await esDeSoloLectura(this.db, contexto.actor.id);
    const filas = await this.db.query<{ clave: string; cambiado_en: Date | string; nombre: string | null }>(
      `SELECT i.clave, i.cambiado_en, u.nombre_completo AS nombre
       FROM interruptores i LEFT JOIN usuarios u ON u.id = i.cambiado_por
       WHERE i.cuenta_id = $1 AND i.clave = ANY($2::text[])`,
      [cuentaId, propias.map(d => d.clave)],
    );
    return propias.map(d => {
      const v = this.vista(d, filas.rows.find(f => f.clave === d.clave) ?? null);
      if (!v.editable) return v;
      if (soloConsulta) return { ...v, editable: false, motivo: v.motivo ?? 'Tu rol es de solo consulta: puedes ver, pero no cambiarlo.' };
      if (!cambiables.has(d.clave)) return { ...v, editable: false, motivo: v.motivo ?? MOTIVO_SIN_ADMINISTRAR };
      return v;
    });
  }

  private vista(d: DefinicionInterruptor, fila: { cambiado_en: Date | string; nombre: string | null } | null): InterruptorVista {
    const clave = d.clave as ClaveInterruptor;
    const estado = estadoDelInterruptor(clave, this.entorno);
    let motivo: string | null = null;
    if (d.sinInterruptor) motivo = faltaParaInterruptor(clave);
    else if (estado.origen === 'freno') motivo = MOTIVO_FRENO;
    else if (estado.origen === 'modo' && estado.modo) motivo = d.modos?.[estado.modo] ?? MOTIVO_FRENO;
    else if (d.requiere && !estadoDelInterruptor(d.requiere as ClaveInterruptor, this.entorno).encendido) {
      motivo = `Funciona cuando «${TITULOS.get(d.requiere) ?? d.requiere}» está encendido.`;
    } else motivo = faltaParaInterruptor(clave);
    return {
      clave,
      titulo: d.titulo,
      ayuda: d.ayuda,
      encendido: d.sinInterruptor ? true : estado.encendido,
      editable: d.sinInterruptor ? true : estado.editable,
      origen: d.sinInterruptor ? 'crm' : estado.origen,
      motivo,
      confirmar: d.confirmar ?? null,
      conInterruptor: !d.sinInterruptor,
      parametros: (d.parametros ?? []).map(p => ({
        clave: p.clave,
        titulo: p.titulo,
        ayuda: p.ayuda,
        tipo: p.tipo ?? 'numero',
        valor:
          p.tipo === 'texto'
            ? (textoNegocio(clave, p.clave, this.entorno) ?? '')
            : p.tipo === 'lista'
              ? (listaNegocio(clave, p.clave) ?? listaDelServidor(this.entorno[p.variable]))
              : parametroNegocio(clave, p.clave, this.entorno).valor,
        min: p.min,
        max: p.max,
        unidad: p.unidad,
      })),
      cambiadoEn: fila ? new Date(fila.cambiado_en).toISOString() : null,
      cambiadoPor: fila?.nombre ?? null,
    };
  }

  private valorActual(d: DefinicionInterruptor, parametro: string): number | string | string[] | null {
    const clave = d.clave as ClaveInterruptor;
    const p = d.parametros?.find(x => x.clave === parametro);
    if (p?.tipo === 'texto') return textoNegocio(clave, parametro, this.entorno);
    if (p?.tipo === 'lista') return listaNegocio(clave, parametro) ?? listaDelServidor(this.entorno[p.variable]);
    return parametroNegocio(clave, parametro, this.entorno).valor;
  }

  /**
   * `{ encendido?, parametros? }`. Encender o apagar con el freno del servidor puesto: 422 con el motivo. Un parámetro
   * fuera de sus límites: 422. Queda en la auditoría y aplica al instante en este proceso (los demás lo releen solos).
   */
  async cambiar(contexto: Contexto, claveCruda: string, cuerpo: unknown): Promise<InterruptorVista[]> {
    const cuentaId = exigirCuenta(contexto);
    const d = definicionInterruptor(claveCruda);
    if (!d) throw new ErrorNoEncontrado('Ese interruptor no existe.');
    if (!(await puedeEfectivo(this.db, contexto, d.permiso))) {
      if (d.permisoVer && (await puedeEfectivo(this.db, contexto, d.permisoVer))) throw new ErrorProhibido(`«${d.titulo}» lo cambia quien administra este módulo.`);
      throw new ErrorProhibido();
    }
    const clave = d.clave as ClaveInterruptor;
    const o = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const encendido = o['encendido'];
    const crudos = o['parametros'];
    if (encendido !== undefined && typeof encendido !== 'boolean') throw new ErrorValidacion('Di si queda encendido o apagado.', [{ campo: 'encendido', mensaje: 'Sí o no.' }]);
    if (crudos !== undefined && (crudos === null || typeof crudos !== 'object' || Array.isArray(crudos))) {
      throw new ErrorValidacion('Los valores no se entienden.', [{ campo: 'parametros', mensaje: 'Números por nombre.' }]);
    }
    if (encendido === undefined && crudos === undefined) throw new ErrorValidacion('No hay nada que cambiar.', [{ campo: 'encendido', mensaje: 'Sí o no.' }]);

    if (encendido !== undefined && d.sinInterruptor) throw new ErrorValidacion('Esto no se enciende ni se apaga: solo se ajusta.', [{ campo: 'encendido', mensaje: 'No aplica.' }]);
    const parametros: Record<string, number | string | string[]> = {};
    for (const [nombre, valor] of Object.entries((crudos ?? {}) as Record<string, unknown>)) {
      const p = d.parametros?.find(x => x.clave === nombre);
      if (!p) throw new ErrorValidacion('Ese valor no existe.', [{ campo: `parametros.${nombre}`, mensaje: 'No existe.' }]);
      if (p.tipo === 'lista') {
        const lista = listaParametroValida(p, valor);
        if (lista === null) {
          throw new ErrorValidacion(`Cada frase va de 2 a 80 caracteres, y caben hasta ${p.max}.`, [{ campo: `parametros.${nombre}`, mensaje: 'Una frase por línea.' }]);
        }
        parametros[nombre] = lista;
        continue;
      }
      if (p.tipo === 'texto') {
        const texto = textoParametroValido(p, valor);
        if (texto === null) throw new ErrorValidacion(`«${p.titulo}» no tiene la forma esperada.`, [{ campo: `parametros.${nombre}`, mensaje: p.ayuda }]);
        parametros[nombre] = texto;
        continue;
      }
      const n = parametroValido(p, valor);
      if (n === null) {
        throw new ErrorValidacion(`Escribe un número entero de ${p.min.toLocaleString('es-CO')} a ${p.max.toLocaleString('es-CO')} ${p.unidad}.`, [
          { campo: `parametros.${nombre}`, mensaje: `Un número entero de ${p.min} a ${p.max}.` },
        ]);
      }
      parametros[nombre] = n;
    }

    const antes = estadoDelInterruptor(clave, this.entorno);
    if (encendido !== undefined && !antes.editable) {
      const motivo = antes.origen === 'modo' && antes.modo ? (d.modos?.[antes.modo] ?? MOTIVO_FRENO) : MOTIVO_FRENO;
      throw new ErrorValidacion(motivo, [{ campo: 'encendido', mensaje: d.variable }]);
    }
    const parametrosAntes = Object.fromEntries(Object.keys(parametros).map(k => [k, this.valorActual(d, k)]));

    const guardada = await this.db.query<{ encendido: boolean | null; parametros: Record<string, unknown> }>(
      `INSERT INTO interruptores (cuenta_id, clave, encendido, parametros, cambiado_en, cambiado_por)
       VALUES ($1, $2, $3, $4::jsonb, now(), $5)
       ON CONFLICT (cuenta_id, clave) DO UPDATE SET
         encendido = CASE WHEN $6::boolean THEN EXCLUDED.encendido ELSE interruptores.encendido END,
         parametros = interruptores.parametros || EXCLUDED.parametros,
         cambiado_en = now(), cambiado_por = EXCLUDED.cambiado_por
       RETURNING encendido, parametros`,
      [cuentaId, clave, encendido ?? null, JSON.stringify(parametros), contexto.actor.id, encendido !== undefined],
    );
    const negocio = await this.db.query<{ id: string }>(SQL_CUENTA_NEGOCIO);
    const fila = guardada.rows[0];
    if (negocio.rows[0]?.id === cuentaId && fila) fijarDecisionDelPanel(clave, fila.encendido, fila.parametros ?? {});

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'interruptor_cambiado',
      recurso: 'interruptor',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { clave, encendido: antes.encendido, ...(Object.keys(parametros).length ? { parametros: parametrosAntes } : {}) },
      despues: {
        clave,
        encendido: encendido ?? antes.encendido,
        ...(Object.keys(parametros).length ? { parametros } : {}),
      },
    });
    return this.deLaPantalla(contexto, d.pantalla);
  }
}

/** Una lista escrita en una variable del servidor: separada por «|» o por saltos de línea. */
function listaDelServidor(crudo: string | undefined): string[] {
  return (crudo ?? '')
    .split(/[|\n]/)
    .map(x => x.trim())
    .filter(Boolean);
}

type Peticion = { contexto: Contexto };

/**
 * Los interruptores viven dentro de varios módulos, así que las dos rutas van con el permiso de la sesión (y el segundo
 * factor cuando es obligatorio) y el control fino lo hace el caso de uso, interruptor por interruptor: verlo, con el
 * permiso de leer su módulo; cambiarlo, con el de administrarlo. Sin ninguno, la pantalla sale vacía y cambiar da 403.
 * Los roles de solo consulta no escriben: la guardia les niega el PUT.
 */
@Controller('interruptores')
export class ControladorInterruptores {
  constructor(@Inject(CasosInterruptores) private readonly casos: CasosInterruptores) {}

  @Get(':pantalla')
  @Permiso('perfil:leer')
  @ExigeMfa()
  deLaPantalla(@Req() p: Peticion, @Param('pantalla') pantalla: string) {
    return this.casos.deLaPantalla(p.contexto, pantalla);
  }

  /** `{ encendido?, parametros? }`. */
  @Put(':clave')
  @Permiso('perfil:leer')
  @ExigeMfa()
  cambiar(@Req() p: Peticion, @Param('clave') clave: string, @Body() cuerpo: unknown) {
    return this.casos.cambiar(p.contexto, clave, cuerpo);
  }
}

