import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorProhibido, ErrorValidacion, esViolacionUnica } from '../../nucleo/errores-http';
import { leerOperacionAgente, type ProveedorLlm } from '../agente/casos-agente';
import { CasosMfa } from '../identidad/casos-mfa';
import { ClienteAgenteModelo, mensajePruebaAgente } from './cliente-agente-modelo';
import { ProbadorClaves, type PruebaClave } from './probar-clave';
import { SaldosProveedores } from './saldos';
import type { SaldoYUmbralVista } from '../../comun/contratos';
import {
  DESCRIPCION_PROVEEDORES,
  FUERA_DE_ALCANCE_META,
  PROVEEDORES_CLAVES,
  VARIABLE_LLAVE_PUBLICA,
  cifrarParaElServidor,
  claveValida,
  esProveedorClave,
  huellaDe,
  textoProveedorNoAutorizado,
  type EntornoClavesApi,
  type ProveedorClave,
} from './claves-api';

/** Token de Nest del entorno leído al arrancar (`entornoClavesApiDesde(process.env)`). */
export const ENTORNO_CLAVES_API = 'ENTORNO_CLAVES_API';

/** Una solicitud que nadie aplicó en este plazo se cierra y se borra su cifrado. */
export const DIAS_CADUCIDAD = 7;
/** El cron corre cada 5 minutos: sin latido en este plazo, la pantalla avisa. */
export const MINUTOS_LATIDO = 15;
/**
 * Cada cuánto el servidor revisa las claves pedidas y las pone (`*\/5` en el cron que instala
 * `ops/compose/prod/claves/instalar-aplicador.sh`): lo que la pantalla dice que tarda en aplicarse una clave nueva.
 */
export const MINUTOS_APLICAR = 5;
/** Códigos del segundo factor fallidos antes de bloquear el cambio de claves un rato. */
export const INTENTOS_MFA = 5;
export const MINUTOS_BLOQUEO_MFA = 15;
/** «Probar» como mucho estas veces por persona en `MINUTOS_BLOQUEO_MFA` minutos: no sirve para tantear claves ni gastar el modelo. */
export const PRUEBAS_POR_RATO = 10;
const HISTORIAL = 20;

export type EstadoSolicitudClave =
  | 'pendiente'
  | 'aplicando'
  | 'aplicada'
  | 'rechazada'
  | 'fallida'
  | 'sustituida'
  | 'caducada';

export interface SolicitudClaveVista {
  id: string;
  proveedor: ProveedorClave;
  estado: EstadoSolicitudClave;
  /** Los 4 últimos caracteres de la clave pedida. */
  huella: string;
  solicitadaPor: string | null;
  solicitadaEn: string;
  procesadaEn: string | null;
  motivo: string | null;
}

export interface ProveedorClaveVista extends SaldoYUmbralVista {
  id: ProveedorClave;
  nombre: string;
  uso: string;
  servicio: string;
  /** null: el aplicador nunca leyó el servidor. */
  clavePresente: boolean | null;
  huellaActual: string | null;
  /**
   * Cómo está, en una palabra para la insignia: `conectado` (hay clave), `sin_credito` (hay clave, pero el proveedor dice
   * que la cuenta se quedó sin crédito), `falta_clave`, `en_espera` (hay una clave nueva
   * pedida que el servidor todavía no pone), `sin_revisar` (el servidor nunca revisó) o `no_autorizado`.
   */
  estado: 'conectado' | 'sin_credito' | 'falta_clave' | 'en_espera' | 'sin_revisar' | 'no_autorizado';
  /** Dónde se consigue la clave (pasos cortos) y la página del proveedor donde se crea, si la publica. */
  pasos: string[];
  paginaClaves: string | null;
  /** Es un modelo que puede escribir las respuestas (la prueba de la clave puesta lo hace responder). */
  esModelo: boolean;
  enCurso: SolicitudClaveVista | null;
  /** 2.15 /: está en la lista de la configuración (`CRM_PROVEEDORES_PERMITIDOS`). Si no, no se puede cargar su clave. */
  permitidoPorLista: boolean;
  /** Por qué no se puede cargar (texto para el negocio), o null. */
  avisoListaPermitida: string | null;
}

export interface AplicadorVista {
  instalado: boolean;
  ultimaCorrida: string | null;
  version: string | null;
  resultado: 'ok' | 'con_errores' | null;
  retrasado: boolean;
  /** null: no hay aplicador o no hay llave pública con qué comparar. */
  llaveCoincide: boolean | null;
  aviso: string | null;
}

export interface VistaClavesApi {
  llavePublica: { estado: 'sin_configurar' | 'invalida' | 'lista'; huella: string | null; aviso: string | null };
  aplicador: AplicadorVista;
  formulario: { habilitado: boolean; motivo: string | null };
  proveedores: ProveedorClaveVista[];
  historial: SolicitudClaveVista[];
  fueraDeAlcance: string;
  /** Cuántos minutos tarda, como mucho, en aplicarse una clave nueva (lo dice la pantalla). */
  minutosAplicar: number;
  /**
   * La persona tiene el código de seguridad activo. Sin él ve el estado, el saldo y guarda el aviso de saldo, pero no
   * prueba ni cambia claves: la pantalla lo explica y lleva a activarlo.
   */
  segundoFactorActivo: boolean;
}

/** Lo que responde «Probar». Nunca lleva la clave. */
export interface ResultadoProbarVista {
  proveedor: ProveedorClave;
  /** Qué se probó: la clave pegada en el formulario o la que ya está puesta en el servidor. */
  que: 'clave_nueva' | 'clave_puesta';
  resultado: 'sirve' | 'sin_credito' | 'rechazada' | 'sin_respuesta' | 'dudosa' | 'falla';
  /** En palabras del negocio. La cifra del saldo está en la vista del proveedor (`saldo`), no aquí. */
  mensaje: string;
}

interface FilaSolicitud {
  id: string;
  proveedor: ProveedorClave;
  estado: EstadoSolicitudClave;
  huella: string;
  solicitada_por: string | null;
  solicitada_en: Date | string;
  procesada_en: Date | string | null;
  motivo: string | null;
}

interface FilaProveedor {
  proveedor: ProveedorClave;
  clave_presente: boolean;
  huella_actual: string | null;
  saldo_estado: string;
  saldo: string | number | null;
  moneda: string | null;
  leido_en: Date | string;
}

interface FilaAplicador {
  ultima_corrida: Date | string;
  version: string;
  llave_huella: string;
  resultado: 'ok' | 'con_errores';
  retrasado: boolean;
}

/**
 * La última revisión del servidor leyó que la cuenta del proveedor no tiene crédito (lo que queda es 0 o menos). Pura.
 */
function sinCredito(fila: FilaProveedor): boolean {
  const n = Number(fila.saldo);
  return fila.saldo_estado === 'ok' && fila.saldo !== null && Number.isFinite(n) && n <= 0;
}

/** El texto de «sin crédito», el mismo en la prueba de la clave pegada y en la de la puesta. */
export function textoSinCredito(nombre: string): string {
  return `${nombre}: sin saldo. Recarga en la página del proveedor; mientras tanto la IA sigue con el siguiente de la lista.`;
}

function iso(valor: Date | string | null): string | null {
  if (valor === null) return null;
  return (valor instanceof Date ? valor : new Date(valor)).toISOString();
}

/**
 * Las columnas que el CRM lee de una solicitud. **Nunca `cifrado`**: el CRM la
 * escribe al crear y la pone a NULL al sustituir o caducar, y no la vuelve a
 * leer (`claves-api.test.ts` lo vigila).
 */
const COLUMNAS_SOLICITUD = `s.id, s.proveedor, s.estado, s.huella, u.nombre_completo AS solicitada_por,
  s.solicitada_en, s.procesada_en, s.motivo`;

/**
 * Estado de las claves de API del servidor y pedido de cambio.
 *
 * Todo exige `ia:gestionar` (la guardia). Ver el estado y el saldo y guardar el aviso de saldo no piden más; probar
 * una clave y pedir un cambio exigen además el código de seguridad activo, y pedir un cambio, el código de ese
 * momento. La clave llega una sola vez, se valida, se cifra con la llave
 * pública del servidor y no se guarda, no se audita, no se registra en el log y
 * no vuelve en ninguna respuesta: solo sus 4 últimos caracteres.
 */
@Injectable()
export class CasosClavesApi {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly mfa: CasosMfa,
    @Inject(ENTORNO_CLAVES_API) private readonly entorno: EntornoClavesApi,
    /** Prueba la clave pegada antes de guardarla. Sin él (pruebas), no se prueba antes de guardar. */
    @Optional() @Inject(ProbadorClaves) private readonly probador?: ProbadorClaves,
    /** Prueba la clave puesta, de punta a punta, a través de la IA. */
    @Optional() @Inject(ClienteAgenteModelo) private readonly agente?: ClienteAgenteModelo,
    /** El saldo y el umbral de aviso de cada proveedor. Sin él (pruebas viejas), uno vacío sobre la misma base. */
    @Optional() @Inject(SaldosProveedores) private readonly saldosInyectados?: SaldosProveedores,
  ) {}

  private get saldos(): SaldosProveedores {
    return this.saldosInyectados ?? new SaldosProveedores(this.db, this.auditor);
  }

  async vista(contexto: Contexto): Promise<VistaClavesApi> {
    await this.caducarPendientes(contexto);
    const segundoFactorActivo = (await this.mfa.estado(contexto)).estado === 'activo';

    const aplicador = await this.aplicador();
    const llave = this.entorno.llavePublica;
    const formulario = this.formulario(aplicador);

    const filasProveedor = await this.db.query<FilaProveedor>(
      `SELECT proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda, leido_en FROM claves_api_proveedores`,
    );
    const historial = await this.db.query<FilaSolicitud>(
      `SELECT ${COLUMNAS_SOLICITUD}
       FROM claves_api_solicitudes s LEFT JOIN usuarios u ON u.id = s.solicitada_por
       ORDER BY s.solicitada_en DESC, s.id
       LIMIT ${HISTORIAL}`,
    );
    const enCurso = await this.db.query<FilaSolicitud>(
      `SELECT ${COLUMNAS_SOLICITUD}
       FROM claves_api_solicitudes s LEFT JOIN usuarios u ON u.id = s.solicitada_por
       WHERE s.estado IN ('pendiente', 'aplicando')`,
    );
    const [saldos, umbrales, destinatarios] = await Promise.all([this.saldos.filas(), this.saldos.umbrales(), this.saldos.destinatariosAvisos()]);

    return {
      llavePublica: {
        estado: llave.estado,
        huella: llave.estado === 'lista' ? llave.llave.huella : null,
        aviso: this.avisoLlave(),
      },
      aplicador: this.vistaAplicador(aplicador),
      formulario,
      proveedores: PROVEEDORES_CLAVES.map(id => {
        const descripcion = DESCRIPCION_PROVEEDORES[id];
        const fila = filasProveedor.rows.find(f => f.proveedor === id) ?? null;
        const curso = enCurso.rows.find(f => f.proveedor === id) ?? null;
        const autorizado = this.entorno.listaPermitida.has(id);
        const saldo = this.saldos.vistaDe(id, saldos.get(id) ?? null, umbrales.get(id) ?? null, destinatarios);
        const estado: ProveedorClaveVista['estado'] = !autorizado
          ? 'no_autorizado'
          : curso
            ? 'en_espera'
            : fila === null
              ? 'sin_revisar'
              : !fila.clave_presente
                ? 'falta_clave'
                : sinCredito(fila)
                  ? 'sin_credito'
                  : 'conectado';
        return {
          id,
          nombre: descripcion.nombre,
          uso: descripcion.uso,
          servicio: descripcion.servicio,
          clavePresente: fila ? fila.clave_presente : null,
          huellaActual: fila?.huella_actual ?? null,
          estado,
          pasos: [...descripcion.pasos],
          paginaClaves: descripcion.paginaClaves,
          esModelo: descripcion.esModelo,
          enCurso: curso ? this.solicitudVista(curso) : null,
          permitidoPorLista: autorizado,
          avisoListaPermitida: autorizado ? null : textoProveedorNoAutorizado(id),
          ...saldo,
        };
      }),
      historial: historial.rows.map(fila => this.solicitudVista(fila)),
      fueraDeAlcance: FUERA_DE_ALCANCE_META,
      minutosAplicar: MINUTOS_APLICAR,
      segundoFactorActivo,
    };
  }

  /**
   * «Avisarme cuando baje de X» de un modelo de IA. Cuerpo `{ valor: number | null }` (null quita el aviso), en la moneda
   * de su saldo. Devuelve la vista del proveedor. La voz (ElevenLabs) tiene su umbral en Conexiones › Voz: aquí, 409.
   */
  async guardarUmbral(contexto: Contexto, proveedor: unknown, cuerpo: unknown): Promise<ProveedorClaveVista> {
    if (!esProveedorClave(proveedor)) {
      throw new ErrorValidacion('Proveedor desconocido.', [{ campo: 'proveedor', mensaje: `Uno de: ${PROVEEDORES_CLAVES.join(', ')}.` }]);
    }
    if (!DESCRIPCION_PROVEEDORES[proveedor].esModelo) {
      throw new ErrorConflicto(`El aviso de ${DESCRIPCION_PROVEEDORES[proveedor].nombre} se cambia en Conexiones, en el grupo Voz.`);
    }
    if (!this.entorno.listaPermitida.has(proveedor)) throw new ErrorProhibido(textoProveedorNoAutorizado(proveedor));
    await this.saldos.guardarUmbral(contexto, proveedor, cuerpo);
    const vista = (await this.vista(contexto)).proveedores.find(p => p.id === proveedor);
    if (!vista) throw new Error('el proveedor recién guardado no está en la vista');
    return vista;
  }

  /**
   * «Probar». Cuerpo `{ proveedor, clave? }`. Con `clave`: prueba la clave pegada contra el proveedor, sin guardarla
   * (y dice si la cuenta se quedó sin crédito, si el proveedor lo publica). Sin `clave`: prueba la
   * que ya está puesta, de punta a punta, a través de la IA. La clave no se guarda, no se registra y no vuelve; la auditoría lleva el proveedor, el resultado y, si se
   * pegó una, sus 4 últimos caracteres.
   */
  async probar(contexto: Contexto, cuerpo: unknown): Promise<ResultadoProbarVista> {
    await this.exigirMfaActivo(contexto);
    await this.exigirSinBloqueo(contexto);
    const hechas = await this.db.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM auditoria
       WHERE actor_id = $1 AND accion = 'claves_api_probada'
         AND ocurrido_en > now() - make_interval(mins => $2::int)`,
      [contexto.actor.id, MINUTOS_BLOQUEO_MFA],
    );
    if (Number(hechas.rows[0]?.total ?? 0) >= PRUEBAS_POR_RATO) {
      throw new ErrorProhibido(`Hiciste muchas pruebas seguidas. Espera ${MINUTOS_BLOQUEO_MFA} minutos y vuelve a probar.`);
    }
    const origen = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const proveedor = origen.proveedor;
    if (!esProveedorClave(proveedor)) {
      throw new ErrorValidacion('Proveedor desconocido.', [{ campo: 'proveedor', mensaje: `Uno de: ${PROVEEDORES_CLAVES.join(', ')}.` }]);
    }
    if (!this.entorno.listaPermitida.has(proveedor)) throw new ErrorProhibido(textoProveedorNoAutorizado(proveedor));
    const nombre = DESCRIPCION_PROVEEDORES[proveedor].nombre;
    let resultado: ResultadoProbarVista;
    let huella: string | null = null;

    if (origen.clave !== undefined && origen.clave !== null && origen.clave !== '') {
      if (!claveValida(origen.clave)) {
        throw new ErrorValidacion('La clave no tiene un formato aceptable.', [
          { campo: 'clave', mensaje: 'Entre 16 y 200 caracteres: letras, números y . _ ~ : + / = -, sin espacios ni comillas.' },
        ]);
      }
      huella = huellaDe(origen.clave);
      if (!this.probador) throw new ErrorConflicto('La prueba de claves no está disponible ahora. Puedes guardarla igual.');
      const prueba: PruebaClave = await this.probador.probar(proveedor, nombre, origen.clave);
      resultado = { proveedor, que: 'clave_nueva', resultado: prueba.resultado, mensaje: prueba.mensaje };
    } else {
      resultado = await this.probarPuesta(contexto, proveedor);
    }

    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'claves_api_probada',
      recurso: 'claves_api',
      recursoId: null,
      despues: { proveedor, que: resultado.que, resultado: resultado.resultado, ...(huella ? { huella } : {}) },
      solicitudId: contexto.solicitudId,
    });
    return resultado;
  }

  /** La clave puesta: un modelo responde a través de la IA; la voz, la última revisión del servidor. */
  private async probarPuesta(contexto: Contexto, proveedor: ProveedorClave): Promise<ResultadoProbarVista> {
    const descripcion = DESCRIPCION_PROVEEDORES[proveedor];
    const fila = (
      await this.db.query<FilaProveedor>(
        `SELECT proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda, leido_en FROM claves_api_proveedores WHERE proveedor = $1`,
        [proveedor],
      )
    ).rows[0];
    if (fila && !fila.clave_presente) {
      return { proveedor, que: 'clave_puesta', resultado: 'falla', mensaje: `No hay clave de ${descripcion.nombre}. Pégala con «Cambiar clave».` };
    }
    if (!descripcion.esModelo || !this.agente) {
      if (fila && sinCredito(fila)) {
        return { proveedor, que: 'clave_puesta', resultado: 'sin_credito', mensaje: textoSinCredito(descripcion.nombre) };
      }
      const mensaje = fila
        ? `El servidor encontró la clave de ${descripcion.nombre} en su última revisión.`
        : `El servidor todavía no ha revisado la clave de ${descripcion.nombre}.`;
      return { proveedor, que: 'clave_puesta', resultado: fila ? 'sirve' : 'dudosa', mensaje };
    }
    const modelo = contexto.cuentaId
      ? ((await leerOperacionAgente(this.db, contexto.cuentaId)).operacion.llmModelos?.[proveedor as ProveedorLlm] ?? null)
      : null;
    const r = await this.agente.probar(proveedor, modelo);
    return {
      proveedor,
      que: 'clave_puesta',
      resultado: r.ok ? 'sirve' : r.motivo === 'clave' ? 'rechazada' : r.motivo === 'saldo' ? 'sin_credito' : 'falla',
      mensaje: mensajePruebaAgente(descripcion.nombre, r),
    };
  }

  /**
   * Pide el cambio. Cuerpo `{ proveedor, clave, codigo }`. Devuelve la
   * solicitud pendiente (sin la clave). Si ya había una pendiente del mismo
   * proveedor, queda sustituida y se borra su cifrado; si hay una aplicándose,
   * 409.
   */
  async solicitar(contexto: Contexto, cuerpo: unknown): Promise<{ solicitud: SolicitudClaveVista }> {
    await this.exigirMfaActivo(contexto);
    await this.exigirSinBloqueo(contexto);

    const llave = this.entorno.llavePublica;
    if (llave.estado !== 'lista') throw new ErrorConflicto(this.avisoLlave() ?? 'Cambiar claves desde aquí todavía no está disponible: falta activar la protección de claves en el servidor.');
    const formulario = this.formulario(await this.aplicador());
    if (!formulario.habilitado) throw new ErrorConflicto(formulario.motivo ?? 'No se pueden pedir cambios de clave ahora.');

    const origen = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
    if (!origen) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
    }
    const proveedor = origen.proveedor;
    if (!esProveedorClave(proveedor)) {
      throw new ErrorValidacion('Proveedor desconocido.', [
        { campo: 'proveedor', mensaje: `Uno de: ${PROVEEDORES_CLAVES.join(', ')}.` },
      ]);
    }
    // 2.15 /: solo proveedores autorizados en la lista. Antes que el código del segundo factor: no se gasta
    // un intento en algo que no se puede hacer.
    if (!this.entorno.listaPermitida.has(proveedor)) {
      throw new ErrorProhibido(textoProveedorNoAutorizado(proveedor));
    }
    // El mensaje nunca repite lo que llegó: podría ser la clave con un espacio de más.
    if (!claveValida(origen.clave)) {
      throw new ErrorValidacion('La clave no tiene un formato aceptable.', [
        {
          campo: 'clave',
          mensaje: 'Entre 16 y 200 caracteres: letras, números y . _ ~ : + / = -, sin espacios ni comillas.',
        },
      ]);
    }
    const clave = origen.clave;

    // «Pegar una clave y listo»: antes de pedir el código, se prueba con el proveedor. Si la rechaza, no se guarda nada y
    // se dice en el momento (no cinco minutos después). Si no responde o responde algo raro, se guarda igual: el servidor
    // la vuelve a probar antes de ponerla.
    if (this.probador) {
      const prueba = await this.probador.probar(proveedor, DESCRIPCION_PROVEEDORES[proveedor].nombre, clave);
      if (prueba.resultado === 'rechazada') {
        throw new ErrorValidacion(prueba.mensaje, [{ campo: 'clave', mensaje: prueba.mensaje }]);
      }
    }

    await this.verificarCodigo(contexto, origen.codigo);

    const id = randomUUID();
    const huella = huellaDe(clave);
    const cifrado = cifrarParaElServidor(llave.llave, proveedor, id, clave);

    let sustituidas: string[] = [];
    try {
      sustituidas = await this.db.transaccion(async cliente => {
        const aplicando = await cliente.query<{ id: string }>(
          `SELECT id FROM claves_api_solicitudes WHERE proveedor = $1 AND estado = 'aplicando'`,
          [proveedor],
        );
        if ((aplicando.rowCount ?? 0) > 0) {
          throw new ErrorConflicto(
            `El servidor está aplicando ahora otra clave de ${DESCRIPCION_PROVEEDORES[proveedor].nombre}. Espera a que termine y vuelve a intentarlo.`,
          );
        }
        const previas = await cliente.query<{ id: string }>(
          `UPDATE claves_api_solicitudes
           SET estado = 'sustituida', cifrado = NULL, procesada_en = now(), motivo = $2
           WHERE proveedor = $1 AND estado = 'pendiente'
           RETURNING id`,
          [proveedor, `Sustituida por la solicitud ${id.slice(0, 8)} antes de aplicarse.`],
        );
        await cliente.query(
          `INSERT INTO claves_api_solicitudes (id, proveedor, estado, cifrado, llave_huella, huella, solicitada_por)
           VALUES ($1, $2, 'pendiente', $3, $4, $5, $6)`,
          [id, proveedor, cifrado, llave.llave.huella, huella, contexto.actor.id],
        );
        return previas.rows.map(fila => fila.id);
      });
    } catch (error) {
      if (esViolacionUnica(error)) {
        throw new ErrorConflicto('Otra persona acaba de pedir un cambio para este proveedor. Recarga y vuelve a intentarlo.');
      }
      throw error;
    }

    // Sin la clave: proveedor, sus 4 últimos caracteres y qué sustituyó.
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'claves_api_solicitada',
      recurso: 'claves_api',
      recursoId: id,
      despues: { proveedor, huella, sustituidas },
      solicitudId: contexto.solicitudId,
    });

    const fila = await this.db.query<FilaSolicitud>(
      `SELECT ${COLUMNAS_SOLICITUD}
       FROM claves_api_solicitudes s LEFT JOIN usuarios u ON u.id = s.solicitada_por
       WHERE s.id = $1`,
      [id],
    );
    const creada = fila.rows[0];
    if (!creada) throw new Error('la solicitud recién creada no se encontró');
    return { solicitud: this.solicitudVista(creada) };
  }

  //*********************************************//
  //****  Segundo factor                      ****//
  //*********************************************//

  /** Sin el código de seguridad activo no se prueba ni se cambia una clave: 403. Ver y el aviso de saldo, sí. */
  private async exigirMfaActivo(contexto: Contexto): Promise<void> {
    const estado = await this.mfa.estado(contexto);
    if (estado.estado !== 'activo') {
      throw new ErrorProhibido('Para probar o cambiar una clave necesitas el código de seguridad activo. Actívalo en «Mi cuenta» y vuelve.');
    }
  }

  private async exigirSinBloqueo(contexto: Contexto): Promise<void> {
    const fallos = await this.db.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM auditoria
       WHERE actor_id = $1 AND accion = 'claves_api_mfa_fallido'
         AND ocurrido_en > now() - make_interval(mins => $2::int)`,
      [contexto.actor.id, MINUTOS_BLOQUEO_MFA],
    );
    if (Number(fallos.rows[0]?.total ?? 0) >= INTENTOS_MFA) {
      throw new ErrorProhibido(
        `Demasiados códigos del segundo factor fallidos. Espera ${MINUTOS_BLOQUEO_MFA} minutos antes de volver a intentarlo.`,
      );
    }
  }

  /** El código en el momento (como el kill switch). Si falla, 403 y queda auditado. */
  private async verificarCodigo(contexto: Contexto, codigo: unknown): Promise<void> {
    try {
      await this.mfa.exigirSegundoFactor(contexto, codigo);
    } catch {
      await this.auditor.registrar({
        cuentaId: contexto.cuentaId,
        actorId: contexto.actor.id,
        accion: 'claves_api_mfa_fallido',
        recurso: 'claves_api',
        recursoId: null,
        solicitudId: contexto.solicitudId,
      });
      throw new ErrorProhibido('El código de seguridad no es válido. Escribe el que muestra tu aplicación en este momento.');
    }
  }

  //*********************************************//
  //****  Lectura                             ****//
  //*********************************************//

  private async aplicador(): Promise<FilaAplicador | null> {
    const consulta = await this.db.query<FilaAplicador>(
      `SELECT ultima_corrida, version, llave_huella, resultado,
              ultima_corrida < now() - make_interval(mins => $1::int) AS retrasado
       FROM claves_api_aplicador WHERE id = 1`,
      [MINUTOS_LATIDO],
    );
    return consulta.rows[0] ?? null;
  }

  private formulario(aplicador: FilaAplicador | null): VistaClavesApi['formulario'] {
    const llave = this.entorno.llavePublica;
    if (llave.estado !== 'lista') return { habilitado: false, motivo: this.avisoLlave() };
    if (aplicador && aplicador.llave_huella.trim() !== llave.llave.huella) {
      return {
        habilitado: false,
        motivo:
          'Todavía no se pueden cambiar claves desde aquí: la protección de claves del CRM no corresponde a la del servidor.',
      };
    }
    return { habilitado: true, motivo: null };
  }

  private avisoLlave(): string | null {
    const llave = this.entorno.llavePublica;
    if (llave.estado === 'sin_configurar') {
      return 'Cambiar claves desde aquí todavía no está disponible: falta activar la protección de claves en el servidor.';
    }
    if (llave.estado === 'invalida') return 'Cambiar claves desde aquí todavía no está disponible: la protección de claves del servidor está mal configurada.';
    return null;
  }

  private vistaAplicador(fila: FilaAplicador | null): AplicadorVista {
    const llave = this.entorno.llavePublica;
    if (!fila) {
      return {
        instalado: false,
        ultimaCorrida: null,
        version: null,
        resultado: null,
        retrasado: false,
        llaveCoincide: null,
        aviso: 'Falta instalar en el servidor la tarea que pone las claves nuevas: las que guardes quedan en espera hasta entonces.',
      };
    }
    const llaveCoincide = llave.estado === 'lista' ? fila.llave_huella.trim() === llave.llave.huella : null;
    let aviso: string | null = null;
    if (fila.retrasado) {
      aviso = `El servidor no revisa las claves desde hace más de ${MINUTOS_LATIDO} minutos: las claves nuevas quedan en espera.`;
    } else if (fila.resultado === 'con_errores') {
      aviso = 'La última revisión de claves en el servidor tuvo un problema. Mira el detalle en el historial.';
    }
    return {
      instalado: true,
      ultimaCorrida: iso(fila.ultima_corrida),
      version: fila.version,
      resultado: fila.resultado,
      retrasado: fila.retrasado,
      llaveCoincide,
      aviso,
    };
  }

  private solicitudVista(fila: FilaSolicitud): SolicitudClaveVista {
    return {
      id: fila.id,
      proveedor: fila.proveedor,
      estado: fila.estado,
      huella: fila.huella,
      solicitadaPor: fila.solicitada_por,
      solicitadaEn: iso(fila.solicitada_en) ?? '',
      procesadaEn: iso(fila.procesada_en),
      motivo: fila.motivo,
    };
  }

  /** Política de olvido: lo que nadie aplicó en 7 días se cierra y su cifrado se borra. */
  private async caducarPendientes(contexto: Contexto): Promise<void> {
    const caducadas = await this.db.query<{ id: string; proveedor: string }>(
      `UPDATE claves_api_solicitudes
       SET estado = 'caducada', cifrado = NULL, procesada_en = now(), motivo = $1
       WHERE estado = 'pendiente' AND solicitada_en < now() - make_interval(days => $2::int)
       RETURNING id, proveedor`,
      [`Nadie la aplicó en ${DIAS_CADUCIDAD} días: se borró la clave cifrada. Si hace falta, pedirla otra vez.`, DIAS_CADUCIDAD],
    );
    for (const fila of caducadas.rows) {
      await this.auditor.registrar({
        cuentaId: contexto.cuentaId,
        actorId: null,
        accion: 'claves_api_caducada',
        recurso: 'claves_api',
        recursoId: fila.id,
        despues: { proveedor: fila.proveedor },
        solicitudId: contexto.solicitudId,
      });
    }
  }
}
