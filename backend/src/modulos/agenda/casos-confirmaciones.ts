import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { AJUSTES_INICIALES_AGENDA_IA, IA_POR_DEFECTO, type EventoAvisoAgenda } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio } from '../../nucleo/errores-http';
import { ErrorEnvioNoIntentado, PROVEEDOR_MENSAJERIA, type ProveedorMensajeria } from '../../integraciones/puertos';
import { type MensajesEntrantes, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { primerNombre } from '../supervision/envio-campanas';
import { ambitoDeRuta, exigirVisible, filtroPropios } from '../../nucleo/ambito-propios';
import { nombreEstadoCita } from './nombres-cita';
import { bandejaDePlantilla } from '../plantillas-whatsapp/bandeja-de-plantilla';
import { leerDocumento } from '../modulo-ia/repositorio-ia';
import {
  CUERPO_CONFIRMACION_CITA,
  CUERPO_RECORDATORIO_CITA,
  conNombreDelNegocio,
  HORA_MINIMA_RECORDATORIOS,
  HORAS_VENTANA_CONFIRMACION,
  IDIOMA_PLANTILLAS_CITA,
  INTERRUPTOR_CONFIRMACION_CITA,
  INTERRUPTOR_RECORDATORIO_CITA,
  MINUTOS_ENTRE_RECORDATORIOS,
  MINUTOS_ESPERA_TRAS_CONFIRMACION,
  OPCIONES_AVISOS_CITA,
  PLANTILLA_CONFIRMACION_CITA,
  PLANTILLA_RECORDATORIO_CITA,
  RELOJ_AVISOS_CITA,
  TIPO_CITA_CON_PLANTILLA,
  caeAntesDeLaHoraMinima,
  cuerpoRelleno,
  direccionCita,
  horaCita,
  opcionesAvisosCitaDesdeEntorno,
  respuestaBoton,
  variablesConfirmacion,
  variablesRecordatorio,
  type OpcionesAvisosCita,
  type RelojAvisosCita,
  type RespuestaRecordatorio,
} from './reglas-avisos-cita';
import {
  TIPOS_RECORDATORIO,
  configuracionRecordatorios,
  horasDe,
  recordatoriosDeCita,
  saltaPorMadrugada,
  type RecordatorioProgramado,
} from './reglas-recordatorios-cita';

/**
 * Los tres tipos de recordatorio (`reglas-recordatorios-cita.ts`). La liberación por «tres sin respuesta» sigue
 * exigiendo tres enviados: con menos horas en `CRM_RECORDATORIO_HORAS` no se libera por esta regla, solo por las horas
 * de `agenda:liberar-vencidas`.
 */
export { TIPOS_RECORDATORIO };
/**
 * `cambio`: la cita cambió de profesional o de hora (al bloquear una agenda) y se le escribe al cliente la nueva
 * fecha y hora con la misma plantilla aprobada de la confirmación. Puede haber más de uno por cita (192).
 */
export type TipoAviso = 'confirmacion' | 'cambio' | (typeof TIPOS_RECORDATORIO)[number];

/**
 * Horas antes de la cita de cada recordatorio con la configuración de siempre. Las que valen son las de
 * `CRM_RECORDATORIO_HORAS` ({@link configuracionRecordatorios}).
 */
export const HORAS_ANTES: Record<(typeof TIPOS_RECORDATORIO)[number], number> = {
  recordatorio_1: 48,
  recordatorio_2: 24,
  recordatorio_3: 3,
};

/**
 * Condición SQL «el cliente pulsó «Necesito cambiarla» en algún recordatorio»
 * para la cita con alias `cita` (
 * «Parar recordatorios y avisar»): no se le manda otro recordatorio y no se
 * libera por «tres sin respuesta» (respondió); las 48 h de
 * `agenda:liberar-vencidas` siguen. `cita` es un alias escrito en el código,
 * nunca un dato de fuera.
 *
 * «Confirmo» no necesita una condición así: vive en la cita,
 * `citas.confirmo_cliente_en` (migración 054), y cada liberación automática
 * lo filtra en su propio UPDATE.
 */
export function sqlPidioCambio(cita: string): string {
  return `EXISTS (SELECT 1 FROM recordatorios_cita rc WHERE rc.cita_id = ${cita}.id AND rc.respuesta = 'pide_cambio')`;
}

export interface AvisoVista {
  id: string;
  citaId: string;
  tipo: TipoAviso;
  canal: string;
  estado: string;
  enviadoEn: string | null;
  respondidoEn: string | null;
}

interface FilaCita {
  id: string;
  cuenta_id: string;
  cliente_id: string;
  estado: string;
  tipo: string;
  inicio: Date;
  motivo: string;
  intentos_confirmacion: number;
  es_demo: boolean;
  creado_en: Date;
}

/** Una cita de la ronda de recordatorios, con lo que se sabe de sus avisos. */
interface FilaPendiente extends FilaCita {
  /** El cliente pulsó «Confirmo» (`citas.confirmo_cliente_en`): ni otro recordatorio ni liberación. */
  confirmo: boolean;
  /** El cliente pulsó «Necesito cambiarla» ({@link sqlPidioCambio}): ni otro recordatorio ni «tres sin respuesta». */
  pidio_cambio: boolean;
  /** Hay un aviso de la cita saliendo ahora (`encolado`), de esta pasada o de otra (V-10). */
  en_curso: boolean;
  confirmacion_en: Date | null;
}

/** Un recordatorio enviado al que responde un botón del cliente. */
interface RecordatorioRespondido {
  id: string;
  cuenta_id: string;
  cita_id: string;
  tipo: (typeof TIPOS_RECORDATORIO)[number];
}

/**
 * Qué pasó con un aviso:
 * - `apagado`: su interruptor está apagado; no se tocó nada.
 * - `omitido`: la cita o el cliente no admiten este aviso (no vigente, no es
 *   de asesoría, demostración, sin nombre usable, sin dirección) o es de
 *   noche (`franja_nocturna`, de 0:00 a 6:59); no queda rastro y se vuelve a
 *   mirar en la próxima pasada. El recordatorio de 3 h cuya hora prevista cae
 *   antes de las 7:00 (`madrugada`) tampoco deja fila en `recordatorios_cita`
 *   ni cuenta como intento, pero sí queda en la auditoría
 *   (`aviso_cita_omitido`, una vez por cita).
 * - `repetido`: ese aviso ya existía (idempotencia por cita y tipo). Con
 *   motivo `en_curso`, además, está saliendo ahora o salió hace menos de
 *   {@link MINUTOS_ENTRE_RECORDATORIOS} min: la pasada no sigue con el
 *   siguiente tipo de esa cita (V-10).
 * - `no_intentado`: el proveedor no escribió nada en el canal (configuración,
 *   plantilla no aprobada o no enviable); se borra el aviso para la próxima
 *   pasada y la pasada se detiene, porque el problema es del envío entero.
 * - `enviado` / `fallido`: salió, o falló sin saber si llegó (queda
 *   `fallido` y no se reintenta: nunca se reintenta para siempre).
 */
export type ResultadoAviso = 'apagado' | 'omitido' | 'repetido' | 'no_intentado' | 'enviado' | 'fallido';

/**
 * Confirmaciones y recordatorios de citas.
 *
 * Reglas de la operación que este módulo hace cumplir:
 *
 * **Tres mensajes sin respuesta liberan el hueco**. No se
 *   insiste más: el cupo vale más libre que bloqueado por alguien que no
 *   contesta. Solo cuentan los recordatorios que salieron: el de 3 h que no
 *   sale por la madrugada no suma, y sin él la cita no llega a tres
 * [: ¿una cita que solo recibe dos recordatorios por la franja se libera tras dos sin respuesta? Por defecto no].
 * **«Confirmo» frena la liberación** ( del
 * «Con «Confirmo» no se libera»): ni otro recordatorio, ni
 *   «tres sin respuesta», ni las 48 h de `agenda:liberar-vencidas`, ni el
 *   profesional sin respuesta (`casos-confirmacion-profesional.ts`). Vive
 *   en `citas.confirmo_cliente_en` (054), que solo escribe el botón. No
 * confirma la cita: lo hace recepción.
 * - **«Necesito cambiarla» para los recordatorios y avisa** (decisión del
 * responsable, «Parar recordatorios y avisar»): no le llega
 *   otro recordatorio de esa cita, la cita sigue `propuesta`, recepción recibe
 *   el aviso `cliente_pide_cambio` en el panel para reagendarla y, si nadie la
 *   mueve, se libera a las 48 h como cualquier propuesta.
 * - **Ningún recordatorio sale de 0:00 a 6:59** del negocio («Espera a las 7:00
 *   a. m.»): el que toque en ese rato sale desde las 7:00. **El de 3 h no sale
 *   si su hora prevista cae antes de las 7:00 a. m.** («Saltarlo antes de las
 *   7:00»). Las dos en `HORA_MINIMA_RECORDATORIOS`.
 * - **Quién atiende la respuesta.** El recordatorio pasa la conversación a
 *   Recepción («Recepción»); la confirmación al agendar la deja como estaba,
 *   con la IA si la tenía («Sigue con la IA»). Decisiones del equipo del
 * .
 * **La llegada la marca una persona**. No se deduce del sistema,
 *   porque la estadística de no-shows la usa la gerencia para decidir.
 * - Cada aviso se manda una sola vez por cita y tipo, con la restricción de
 *   unicidad en la base: si el trabajo se reintenta, no se duplica el envío.
 *
 * **Al cliente solo con plantilla aprobada** (por qué, en
 * `reglas-avisos-cita.ts`): la confirmación al agendar con
 * `confirmacion_cita_v1` y los tres recordatorios con
 * `recordatorio_cita_v1`, solo en citas de asesoría. Cada uno detrás de
 * su interruptor, **apagado por defecto** (`CRM_CONFIRMACION_CITA`,
 * `CRM_RECORDATORIO_CITA`): encenderlo es decisión del ADMIN del negocio
 * Salen por la bandeja de `CHATWOOT_INBOX_ID`, que tiene que ser la
 * de la línea donde están aprobadas las plantillas.
 */
@Injectable()
export class CasosConfirmaciones implements OnModuleInit {
  private readonly log = new Logger('Confirmaciones');
  private readonly opciones: OpcionesAvisosCita;
  private readonly reloj: RelojAvisosCita;
  /** Las respuestas con botón se registran en fila: el oyente del sincronizador no espera. */
  private cola: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
    @Inject(PROVEEDOR_MENSAJERIA) private readonly mensajeria: ProveedorMensajeria,
    // Sin proveedor registrado (así está en app.module.ts) se leen del entorno: los dos apagados por defecto.
    @Optional() @Inject(OPCIONES_AVISOS_CITA) opciones?: OpcionesAvisosCita | null,
    @Optional() @Inject(RELOJ_AVISOS_CITA) reloj?: RelojAvisosCita | null,
    // Solo emite en el proceso de la API; en el worker o sin Chatwoot no llega nada.
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: SincronizadorChatwoot | null,
  ) {
    this.opciones = opciones ?? opcionesAvisosCitaDesdeEntorno();
    this.reloj = reloj ?? (() => new Date());
  }

  onModuleInit(): void {
    for (const nombre of [INTERRUPTOR_RECORDATORIO_CITA, INTERRUPTOR_CONFIRMACION_CITA]) {
      const valor = (process.env[nombre] ?? '').trim().toLowerCase();
      if (valor !== '' && valor !== 'panel' && valor !== 'encendido' && valor !== 'apagado') {
        this.log.warn(`${nombre}=«${valor}» no se entiende: queda apagado (admite «encendido», «apagado» o «panel»).`);
      }
    }
    // Respuestas con los botones del recordatorio. Siempre escucha: solo casa
    // mensajes que responden a un recordatorio que este módulo envió con
    // plantilla, así que sin recordatorios enviados no hace nada.
    this.sincronizador?.alMensajesEntrantes(lectura => {
      if (!lectura.mensajes.some(m => (m.respondeA !== null || m.respondeAExterno !== null) && respuestaBoton(m.texto) !== null)) return;
      this.cola = this.cola
        .then(() => this.registrarRespuestas(lectura))
        .catch(error => this.log.warn(`No se pudo registrar la respuesta a un recordatorio: ${error instanceof Error ? error.message : String(error)}`));
    });
  }

  /** Espera a que se registre lo que ya llegó (pruebas y cierre ordenado). */
  async alDia(): Promise<void> {
    await this.cola;
  }

  /** Avisos enviados a propósito de una cita. */
  async historial(contexto: Contexto, citaId: string): Promise<{ items: AvisoVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cita', citaId);
    const consulta = await this.db.query<{
      id: string; cita_id: string; tipo: TipoAviso; canal: string; estado: string;
      enviado_en: Date | null; respondido_en: Date | null;
    }>(
      `SELECT id, cita_id, tipo, canal, estado, enviado_en, respondido_en
       FROM recordatorios_cita WHERE cita_id = $1 AND cuenta_id = $2 ORDER BY creado_en`,
      [citaId, cuentaId],
    );
    return {
      items: consulta.rows.map(fila => ({
        id: fila.id,
        citaId: fila.cita_id,
        tipo: fila.tipo,
        canal: fila.canal,
        estado: fila.estado,
        enviadoEn: fila.enviado_en ? fila.enviado_en.toISOString() : null,
        respondidoEn: fila.respondido_en ? fila.respondido_en.toISOString() : null,
      })),
    };
  }

  /**
   * Envía un aviso de la cita. Idempotente por (cita, tipo): reintentar no
   * vuelve a escribirle al cliente. `true` solo si salió.
   */
  async enviarAviso(cuentaId: string, citaId: string, tipo: TipoAviso): Promise<boolean> {
    return (await this.intentarAviso(cuentaId, citaId, tipo, randomUUID())).resultado === 'enviado';
  }

  /**
   * Si al cliente de esta cita se le puede escribir la nueva fecha y hora: la plantilla de la confirmación dice «cita
   * de asesoría» y sale detrás del mismo interruptor. Sin red ni escritura; `motivo` en palabras del negocio.
   */
  puedeAvisarCambio(cita: { tipo: string; es_demo?: boolean }): { posible: boolean; motivo: string | null; apagado: boolean } {
    if (!this.opciones.confirmacion) return { posible: false, motivo: 'El aviso por WhatsApp está apagado: avísale por teléfono o por el chat.', apagado: true };
    if (cita.tipo !== TIPO_CITA_CON_PLANTILLA) return { posible: false, motivo: 'El mensaje aprobado es solo para asesorías: avísale por teléfono o por el chat.', apagado: false };
    if (cita.es_demo) return { posible: false, motivo: 'Es una cita de demostración: no se le escribe a nadie.', apagado: false };
    return { posible: true, motivo: null, apagado: false };
  }

  /**
   * Le escribe al cliente la nueva fecha y hora de su cita (después de pasarla a otro profesional o de moverla), con
   * la plantilla aprobada de la confirmación. Cada cambio es un aviso propio.
   */
  async avisarCambio(cuentaId: string, citaId: string, solicitudId: string): Promise<{ resultado: ResultadoAviso; motivo?: string }> {
    return this.intentarAviso(cuentaId, citaId, 'cambio', solicitudId);
  }

  private async intentarAviso(
    cuentaId: string,
    citaId: string,
    tipo: TipoAviso,
    solicitudId: string,
  ): Promise<{ resultado: ResultadoAviso; motivo?: string }> {
    // El aviso de un cambio usa la plantilla y el interruptor de la confirmación.
    const esConfirmacion = tipo === 'confirmacion' || tipo === 'cambio';
    if (!(esConfirmacion ? this.opciones.confirmacion : this.opciones.recordatorio)) return { resultado: 'apagado' };
    const ahora = this.reloj();
    // «Espera a las 7:00 a. m.»: de 0:00 a 6:59 del negocio no sale ningún recordatorio. No deja
    // rastro: la primera pasada desde las 7:00 lo vuelve a mirar. La confirmación al agendar no es un recordatorio.
    if (!esConfirmacion && caeAntesDeLaHoraMinima(ahora)) return { resultado: 'omitido', motivo: 'franja_nocturna' };
    const cita = await this.citaEnCuenta(cuentaId, citaId);

    // La confirmación vale para una cita viva; el recordatorio, solo mientras nadie la confirmó.
    const vigente = esConfirmacion ? cita.estado === 'propuesta' || cita.estado === 'confirmada_local' : cita.estado === 'propuesta';
    if (!vigente || cita.inicio.getTime() <= ahora.getTime()) return { resultado: 'omitido', motivo: 'cita_no_vigente' };
    // La confirmación dice «cita de asesoría»; los recordatorios, a los tipos de `CRM_RECORDATORIO_TIPOS`.
    const config = configuracionRecordatorios();
    if (esConfirmacion ? cita.tipo !== TIPO_CITA_CON_PLANTILLA : !config.tiposCita.includes(cita.tipo)) {
      return { resultado: 'omitido', motivo: 'tipo_sin_plantilla' };
    }
    const horasRecordatorio = esConfirmacion ? null : horasDe(config, tipo);
    if (!esConfirmacion && horasRecordatorio === null) return { resultado: 'omitido', motivo: 'no_configurado' };

    const cliente = await this.db.query<{ nombres_cifrado: string; telefono_cifrado: string; es_demo: boolean }>(
      `SELECT nombres_cifrado, telefono_cifrado, es_demo FROM clientes WHERE id = $1`,
      [cita.cliente_id],
    );
    const fila = cliente.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos el cliente de la cita.');

    const nombres = this.cifrador.descifrar(fila.nombres_cifrado);
    const telefono = this.cifrador.descifrar(fila.telefono_cifrado);
    // {{1}} es el primer nombre, con la misma regla que las campañas: sin un
    // nombre usable no sale (un «Hola ,» o un «Hola 1» no se manda nunca).
    const nombre = primerNombre(nombres);
    if (!nombre) {
      this.log.warn(`Aviso ${tipo} de la cita ${citaId} no enviado: la ficha no tiene un primer nombre usable.`);
      return { resultado: 'omitido', motivo: 'sin_nombre' };
    }
    // («Saltarlo antes de las 7:00»): el de 3 h cuya hora prevista
    // cae antes de las 7:00 a. m. del negocio no sale, ni ahora ni en una pasada posterior. No deja fila ni
    // suma intento, así que no acerca la cita a la liberación por «tres sin respuesta».
    if (!esConfirmacion && saltaPorMadrugada(config, tipo, cita.inicio)) {
      const prevista = new Date(cita.inicio.getTime() - horasRecordatorio! * 3_600_000);
      if (caeAntesDeLaHoraMinima(prevista)) {
        // Si ya salió (la cita se movió después), no se anota como omitido.
        const yaExiste = await this.db.query(`SELECT 1 FROM recordatorios_cita WHERE cita_id = $1 AND tipo = $2`, [citaId, tipo]);
        if (yaExiste.rows.length > 0) return { resultado: 'repetido' };
        await this.auditarOmision(cita, tipo, 'madrugada', solicitudId, {
          horaPrevista: horaCita(prevista),
          horaMinima: `${HORA_MINIMA_RECORDATORIOS}:00 a. m.`,
        });
        return { resultado: 'omitido', motivo: 'madrugada' };
      }
    }
    let direccion: string | null = null;
    if (esConfirmacion) {
      direccion = await this.direccionDeCuenta(cuentaId);
      if (!direccion) {
        this.log.warn(`Confirmación de la cita ${citaId} no enviada: sin dirección en «Inteligencia artificial › Datos del negocio».`);
        return { resultado: 'omitido', motivo: 'sin_direccion' };
      }
    }

    const id = randomUUID();
    if (tipo === 'cambio') {
      // Cada cambio de la cita es un aviso propio: sin unicidad por (cita, tipo).
      await this.db.query(
        `INSERT INTO recordatorios_cita (id, cuenta_id, cita_id, tipo, canal, estado) VALUES ($1,$2,$3,'cambio','whatsapp','encolado')`,
        [id, cuentaId, citaId],
      );
    } else try {
      // La restricción de unicidad decide: si el aviso ya existe, se descarta
      // aquí y no se manda nada.
      const insertado = await this.db.query(
        `INSERT INTO recordatorios_cita (id, cuenta_id, cita_id, tipo, canal, estado)
         VALUES ($1,$2,$3,$4,'whatsapp','encolado')
         ON CONFLICT (cita_id, tipo) WHERE tipo <> 'cambio' DO NOTHING`,
        [id, cuentaId, citaId, tipo],
      );
      if ((insertado.rowCount ?? 0) === 0) return await this.yaExistia(citaId, tipo, ahora);
    } catch {
      return await this.yaExistia(citaId, tipo, ahora);
    }

    const plantilla = esConfirmacion ? PLANTILLA_CONFIRMACION_CITA : PLANTILLA_RECORDATORIO_CITA;
    const variables = esConfirmacion ? variablesConfirmacion(nombre, cita.inicio, direccion!) : variablesRecordatorio(nombre, cita.inicio);
    const referencia = `cita:${citaId}:${tipo}`;

    try {
      // por la bandeja de la WABA de la plantilla (hoy la línea de avisos); sin copia en el CRM, CHATWOOT_INBOX_ID.
      const bandeja = await bandejaDePlantilla(this.db, cuentaId, plantilla, IDIOMA_PLANTILLAS_CITA);
      const enviado = await this.mensajeria.enviar({
        destinatario: telefono,
        nombre: nombres,
        ...(bandeja ? { bandeja } : {}),
        // Lo que muestra la conversación de Chatwoot; al cliente le llega la plantilla aprobada.
        texto: conNombreDelNegocio(cuerpoRelleno(esConfirmacion ? CUERPO_CONFIRMACION_CITA : CUERPO_RECORDATORIO_CITA, variables), await this.nombreDeCuenta(cuentaId)),
        plantilla,
        plantillaIdioma: IDIOMA_PLANTILLAS_CITA,
        variables: { body: variables },
        // Decisiones del equipo. La respuesta a un
        // recordatorio («Confirmo», «Necesito cambiarla») la atiende Recepción
        // («Recepción»), que es quien confirma las citas [A3 00:00]: se abre y
        // pasa a su equipo. La confirmación al agendar deja la conversación
        // como estaba («Sigue con la IA»): si la llevaba el bot, sigue en
        // `pending` con él, y si la llevaba una persona, con ella.
        ...(esConfirmacion ? { conversacion: 'como_esta' as const } : { equipo: 'recepcion' as const }),
        etiqueta: 'recordatorio-cita',
        referencia,
      });
      await this.db.query(
        `UPDATE recordatorios_cita SET estado = 'enviado', id_externo = $2, enviado_en = $3 WHERE id = $1`,
        [id, enviado.idExterno, ahora],
      );
      // El contador de intentos es lo que dispara la liberación del hueco.
      if (!esConfirmacion) {
        await this.db.query(
          `UPDATE citas SET intentos_confirmacion = intentos_confirmacion + 1 WHERE id = $1`,
          [citaId],
        );
      }
      await this.auditor.registrar({
        cuentaId, actorId: null, accion: 'aviso_cita_enviado', recurso: 'cita', recursoId: citaId, solicitudId,
        despues: { tipo, plantilla, referencia, idExterno: enviado.idExterno },
      });
      return { resultado: 'enviado' };
    } catch (error) {
      const mensaje = String((error as Error)?.message ?? error).slice(0, 300);
      // El proveedor no llegó a escribir nada en el canal: falta configuración
      // (sin CHATWOOT_TOKEN_ENVIO, bandeja), o la plantilla no está aprobada o
      // no se puede armar. Se borra el aviso para que la próxima pasada lo
      // vuelva a intentar, en vez de dejarlo «fallido» para siempre.
      if (error instanceof ErrorEnvioNoIntentado || (error as { reintentable?: unknown }).reintentable === true) {
        await this.db.query(`DELETE FROM recordatorios_cita WHERE id = $1 AND estado = 'encolado'`, [id]);
        this.log.warn(`Aviso ${tipo} de la cita ${citaId} sin enviar (no se escribió nada); se reintenta en la próxima pasada: ${mensaje}`);
        return { resultado: 'no_intentado', motivo: mensaje };
      }
      await this.db.query(`UPDATE recordatorios_cita SET estado = 'fallido' WHERE id = $1`, [id]);
      await this.auditor.registrar({
        cuentaId, actorId: null, accion: 'aviso_cita_fallido', recurso: 'cita', recursoId: citaId, solicitudId,
        despues: { tipo, plantilla, referencia, error: mensaje },
      });
      this.log.warn(`No se pudo enviar ${tipo} de la cita ${citaId}: ${mensaje}`);
      return { resultado: 'fallido', motivo: mensaje };
    }
  }

  /**
   * El cliente confirmó. Se registra la vía porque no es lo mismo que
   * responda por WhatsApp a que lo confirme recepción por teléfono.
   *
   * No escribe `citas.confirmo_cliente_en`: esa marca es solo del botón
   * «Confirmo» (`registrarRespuestas`), así que deshacer esta confirmación no
   * deja a la cita con un «Confirmo» que el cliente no pulsó (V-6).
   */
  async confirmar(contexto: Contexto, citaId: string, via: string): Promise<{ confirmada: true }> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cita', citaId);
    const cita = await this.citaEnCuenta(cuentaId, citaId);
    if (cita.estado !== 'propuesta') {
      throw new ErrorReglaNegocio(`No se puede confirmar una cita ${nombreEstadoCita(cita.estado)}.`);
    }
    const viaValida = ['panel', 'whatsapp', 'voz', 'recepcion'].includes(via) ? via : 'panel';

    await this.db.transaccion(async clienteBd => {
      await clienteBd.query(
        `UPDATE citas SET estado = 'confirmada_local', confirmada_en = now(), confirmada_via = $2,
                          confirmada_por = $3 WHERE id = $1`,
        [citaId, viaValida, contexto.actor.id],
      );
      // Deja de tener sentido seguir insistiendo.
      await clienteBd.query(
        `UPDATE recordatorios_cita SET estado = 'respondido', respondido_en = now()
         WHERE cita_id = $1 AND estado IN ('encolado', 'enviado')`,
        [citaId],
      );
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'cita_confirmada',
      recurso: 'cita',
      recursoId: citaId,
      solicitudId: contexto.solicitudId,
      antes: { estado: cita.estado },
      despues: { estado: 'confirmada_local', via: viaValida },
    });
    return { confirmada: true };
  }

  /**
   * Check-in manual de recepción.
   *
   * `llego = false` marca el no-show. Se guarda quién lo registró porque de
   * aquí sale la estadística que mira la gerencia.
   */
  async registrarLlegada(contexto: Contexto, citaId: string, llego: boolean): Promise<{ estado: string }> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cita', citaId);
    const cita = await this.citaEnCuenta(cuentaId, citaId);
    if (cita.estado !== 'confirmada_local' && cita.estado !== 'propuesta') {
      throw new ErrorReglaNegocio(`No se registra la llegada de una cita ${nombreEstadoCita(cita.estado)}.`);
    }

    const nuevoEstado = llego ? 'asistio' : 'no_asistio';
    await this.db.query(
      `UPDATE citas SET estado = $2,
                        llegada_en = CASE WHEN $3 THEN now() ELSE NULL END,
                        llegada_registrada_por = $4
       WHERE id = $1`,
      [citaId, nuevoEstado, llego, contexto.actor.id],
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: llego ? 'cita_asistio' : 'cita_no_asistio',
      recurso: 'cita',
      recursoId: citaId,
      solicitudId: contexto.solicitudId,
      antes: { estado: cita.estado },
      despues: { estado: nuevoEstado },
    });
    return { estado: nuevoEstado };
  }

  /**
   * Cierra la atención de un cliente que ya llegó (calendario de Agenda,
   * fase 1; migración 067).
   *
   * Estados que ve recepción, decididos por el usuario: la llegada
   * (`registrarLlegada`) pasa la cita a `asistio` y queda «En atención»
   * mientras no tenga cierre; cerrarla la deja «Atendida». Lo hace recepción a
   * mano desde la agenda (este método) .
   *
   * - Solo una cita `asistio` con llegada registrada: cerrar la atención de
   *   quien no llegó, o de una cita sin check-in, inventaría una atención que
   * la estadística de la gerencia contaría.
   * - **No cambia el estado**: «Atendida» es `asistio` con cierre; así la
   *   máquina de citas, los no-shows y lo que ya lee `asistio` no cambian.
   * - Idempotente: si ya estaba cerrada (por recepción),
   *   devuelve la fecha que tenía, sin tocarla ni volver a auditar. Un doble
   *   clic o un reintento de red no mueven la hora del cierre.
   *
   * El UPDATE lleva todas las condiciones: si dos personas cierran a la vez,
   * solo una escribe y la otra recibe la misma fecha.
   */
  async cerrarAtencion(contexto: Contexto, citaId: string): Promise<{ citaId: string; atencionCerradaEn: string }> {
    const cuentaId = exigirCuenta(contexto);
    // Quien cierra desde el panel.
    const actorId = contexto.actor.id;

    // Ámbito «propios» de `cita:leer` (`ambito-propios.ts`): el profesional cierra solo las de su agenda. Se comprueba
    // antes de escribir: una cita ajena es 404 y no deja cierre ni auditoría.
    await exigirVisible(this.db, contexto, cuentaId, 'cita', citaId);

    const cerrada = await this.db.query<{ atencion_cerrada_en: Date; estado: string }>(
      `UPDATE citas SET atencion_cerrada_en = now(), atencion_cerrada_por = $3
        WHERE id = $1 AND cuenta_id = $2
          AND estado = 'asistio' AND llegada_en IS NOT NULL AND atencion_cerrada_en IS NULL
        RETURNING atencion_cerrada_en, estado`,
      [citaId, cuentaId, actorId],
    );
    const fila = cerrada.rows[0];
    if (fila) {
      const atencionCerradaEn = new Date(fila.atencion_cerrada_en).toISOString();
      await this.auditor.registrar({
        cuentaId,
        actorId,
        accion: 'cita_atencion_cerrada',
        recurso: 'cita',
        recursoId: citaId,
        solicitudId: contexto.solicitudId,
        antes: { estado: fila.estado, atencionCerrada: false },
        despues: { estado: fila.estado, atencionCerradaEn, origen: 'recepcion' },
      });
      return { citaId, atencionCerradaEn };
    }

    // No escribió: o ya estaba cerrada (se devuelve la fecha que tenía) o no se puede cerrar (y se dice por qué).
    const actual = (
      await this.db.query<{ estado: string; llegada_en: Date | null; atencion_cerrada_en: Date | null }>(
        `SELECT estado, llegada_en, atencion_cerrada_en FROM citas WHERE id = $1 AND cuenta_id = $2`,
        [citaId, cuentaId],
      )
    ).rows[0];
    if (!actual) throw new ErrorNoEncontrado('No encontramos esa cita.');
    if (actual.atencion_cerrada_en) {
      return { citaId, atencionCerradaEn: new Date(actual.atencion_cerrada_en).toISOString() };
    }
    if (actual.estado !== 'asistio') {
      throw new ErrorReglaNegocio(
        `Solo se cierra la atención de un cliente que llegó: esta cita está ${nombreEstadoCita(actual.estado)}. Registra primero su llegada.`,
      );
    }
    throw new ErrorReglaNegocio('Esta cita no tiene registrada la hora de llegada: registra la llegada antes de cerrar la atención.');
  }

  /**
   * Citas próximas que aún nadie ha confirmado. Es la cola que mira recepción
   * el día anterior, y la que alimenta el trabajo de recordatorios. Las de
   * demostración no salen (ni sus clientes): no son trabajo de nadie.
   *
   * `recordatoriosEncendidos` dice si los recordatorios salen por WhatsApp: si
   * no, el panel no ofrece «Enviar recordatorios ahora» (no mandaría nada).
   */
  async pendientesDeConfirmar(contexto: Contexto): Promise<{
    items: { citaId: string; inicio: string; motivo: string; intentos: number }[];
    recordatoriosEncendidos: boolean;
  }> {
    const cuentaId = exigirCuenta(contexto);
    const ambito = await ambitoDeRuta(this.db, contexto, ['cita:leer']);
    const consulta = await this.db.query<{ id: string; inicio: Date; motivo: string; intentos_confirmacion: number }>(
      `SELECT id, inicio, motivo, intentos_confirmacion FROM citas
       WHERE cuenta_id = $1 AND estado = 'propuesta' AND inicio > now()
         AND NOT es_demo AND NOT EXISTS (SELECT 1 FROM clientes p WHERE p.id = citas.cliente_id AND p.es_demo)${filtroPropios('cita', ambito, 'citas', '$1', '$2::uuid')}
       ORDER BY inicio LIMIT 200`,
      [cuentaId, contexto.actor.id],
    );
    return {
      items: consulta.rows.map(fila => ({
        citaId: fila.id,
        inicio: fila.inicio.toISOString(),
        motivo: fila.motivo,
        intentos: fila.intentos_confirmacion,
      })),
      recordatoriosEncendidos: this.opciones.recordatorio,
    };
  }

  /**
   * «Tres mensajes sin respuesta liberan el hueco»: la regla del trabajo de cada hora. Libera la cita solo si sigue `propuesta`sin «Confirmo» y sin «Necesito
   * cambiarla» (se miran en la misma sentencia), y lo deja en la auditoría sin actor. `true` si la liberó.
   */
  async liberarTresSinRespuesta(cita: { id: string; cuenta_id: string; intentos_confirmacion: number }, solicitudId: string): Promise<boolean> {
    if (cita.intentos_confirmacion < TIPOS_RECORDATORIO.length) return false;
    const resultado = await this.db.query(
      `UPDATE citas SET estado = 'liberada'
       WHERE id = $1 AND estado = 'propuesta' AND confirmo_cliente_en IS NULL AND NOT ${sqlPidioCambio('citas')}`,
      [cita.id],
    );
    if ((resultado.rowCount ?? 0) === 0) return false;
    await this.auditor.registrar({
      cuentaId: cita.cuenta_id,
      actorId: null,
      accion: 'cita_liberada_sin_respuesta',
      recurso: 'cita',
      recursoId: cita.id,
      solicitudId,
      antes: { estado: 'propuesta', intentos: cita.intentos_confirmacion },
      despues: { estado: 'liberada', motivo: 'tres mensajes sin respuesta' },
    });
    return true;
  }

  /**
   * Manda los recordatorios que toquen según cuánto falta para cada cita, y
   * libera los cupos de quienes ya recibieron los tres sin contestar (no a
   * quien pulsó «Confirmo» ni «Necesito cambiarla»).
   *
   * Lo ejecuta el worker cada hora. Es idempotente: los avisos no se repiten
   * por la restricción de unicidad, y la liberación solo toca lo que sigue en
   * `propuesta`. Dos pasadas a la vez (la de cada hora y
   * `POST /api/confirmaciones/procesar`) no mandan dos recordatorios seguidos a
   * la misma cita (V-10): una cita con un aviso saliendo, o con un
   * recordatorio enviado hace menos de {@link MINUTOS_ENTRE_RECORDATORIOS}
   * min, espera a la pasada siguiente.
   *
   * Con `CRM_RECORDATORIO_CITA` apagado no se escribe a nadie; la liberación
   * sigue igual, pero solo puede actuar sobre intentos que ya salieron.
   */
  async procesarPendientes(cuentaId?: string): Promise<{ avisados: number; liberadas: number; encendido: boolean; detenido: string | null }> {
    // Sin cuenta barre todas: así lo llama el trabajo programado, que no actúa
    // en nombre de nadie. Cuando lo dispara una persona desde el panel se
    // acota a su cuenta, para que no pueda provocar envíos ni liberar huecos
    // de otra.
    const ahora = this.reloj();
    const citas = await this.db.query<FilaPendiente>(
      `SELECT c.id, c.cuenta_id, c.cliente_id, c.estado, c.tipo, c.inicio, c.motivo, c.intentos_confirmacion, c.es_demo, c.creado_en,
              c.confirmo_cliente_en IS NOT NULL AS confirmo,
              ${sqlPidioCambio('c')} AS pidio_cambio,
              EXISTS (SELECT 1 FROM recordatorios_cita r WHERE r.cita_id = c.id AND r.estado = 'encolado' AND r.creado_en > now() - interval '15 minutes') AS en_curso,
              (SELECT max(r.enviado_en) FROM recordatorios_cita r WHERE r.cita_id = c.id AND r.tipo = 'confirmacion') AS confirmacion_en
       FROM citas c
       WHERE c.estado = 'propuesta' AND c.inicio > $2
         AND ($1::uuid IS NULL OR c.cuenta_id = $1)
         AND NOT c.es_demo
         AND NOT EXISTS (SELECT 1 FROM clientes p WHERE p.id = c.cliente_id AND p.es_demo)
       ORDER BY c.inicio LIMIT 200`,
      [cuentaId ?? null, ahora],
    );

    let avisados = 0;
    let liberadas = 0;
    let detenido: string | null = null;
    const solicitudId = randomUUID();
    const config = configuracionRecordatorios();
    const espera = MINUTOS_ESPERA_TRAS_CONFIRMACION * 60_000;

    for (const cita of citas.rows) {
      // Pulsó «Confirmo» («Con «Confirmo» no se libera»): ni otro recordatorio
      // ni liberación; la cita la confirma recepción. Pulsó «Necesito
      // cambiarla» («Parar recordatorios y avisar»): ni otro recordatorio ni
      // «tres sin respuesta», porque respondió; la reagenda recepción y, si
      // nadie la mueve, la liberan las 48 h (`agenda:liberar-vencidas`).
      if (cita.confirmo || cita.pidio_cambio) continue;

      // Tras los tres intentos sin respuesta, el cupo vuelve a la agenda. Se
      // vuelven a mirar los dos botones al escribir, en la misma sentencia:
      // pudieron llegar durante la pasada. «Confirmo» vive en la fila de la
      // cita y su bloqueo ordena esta escritura y la del botón; «Necesito
      // cambiarla» no escribe la cita, así que uno que llegue en el mismo
      // instante puede no verse (la cita se libera; recepción ya tiene el aviso).
      if (cita.intentos_confirmacion >= TIPOS_RECORDATORIO.length) {
        if (await this.liberarTresSinRespuesta(cita, solicitudId)) liberadas += 1;
        continue;
      }

      if (!this.opciones.recordatorio || detenido !== null) continue;
      if (!config.tiposCita.includes(cita.tipo)) continue;
      // Primero la confirmación y luego, con una hora de por medio, el recordatorio:
      // ni dos mensajes seguidos ni el recordatorio antes que el «quedó agendada».
      if (ahora.getTime() - new Date(cita.creado_en).getTime() < espera) continue;
      if (cita.confirmacion_en && ahora.getTime() - new Date(cita.confirmacion_en).getTime() < espera) continue;
      // Otra pasada (o el trabajo de la confirmación) está escribiendo a esta cita ahora mismo.
      if (cita.en_curso) continue;

      const horasFaltantes = (cita.inicio.getTime() - ahora.getTime()) / 3_600_000;
      // Se manda el primer recordatorio que corresponda y que todavía no se
      // haya enviado. Si ya existía (`repetido`) se pasa al siguiente en lugar
      // de cortar: si no, una cita que entra tarde al sistema se quedaría
      // atascada en el primer aviso. Uno por pasada: no se le mandan los tres
      // de golpe; y si uno falla o no aplica, nada más para esa cita esta vez.
      // Si el que ya existía está saliendo o acaba de salir (`en_curso`, otra
      // pasada a la vez), tampoco se sigue: serían dos seguidos (V-10).
      for (const { tipo, horasAntes } of config.recordatorios) {
        if (horasFaltantes > horasAntes) continue;
        const { resultado, motivo } = await this.intentarAviso(cita.cuenta_id, cita.id, tipo, solicitudId);
        if (resultado === 'repetido' && motivo !== 'en_curso') continue;
        if (resultado === 'enviado') avisados += 1;
        // El canal no está listo (plantilla sin aprobar, configuración): no
        // tiene sentido probar con las demás citas en esta pasada.
        if (resultado === 'no_intentado') detenido = motivo ?? 'no_intentado';
        break;
      }
    }

    if (avisados > 0 || liberadas > 0) {
      this.log.log(`Recordatorios enviados: ${avisados} · huecos liberados sin respuesta: ${liberadas}`);
    }
    if (detenido !== null) this.log.warn(`Recordatorios detenidos en esta pasada: ${detenido}`);
    return { avisados, liberadas, encendido: this.opciones.recordatorio, detenido };
  }

  /**
   * Confirmación al agendar (`confirmacion_cita_v1`): una por cita de
   * asesoría viva, por venir, creada en las últimas
   * {@link HORAS_VENTANA_CONFIRMACION} h. Lo ejecuta el worker cada 5 min.
   * Idempotente: una por cita (restricción de unicidad); una que quedó
   * `fallida` no se repite. Con `CRM_CONFIRMACION_CITA` apagado no hace nada.
   */
  async procesarConfirmaciones(cuentaId?: string): Promise<{ confirmadas: number; encendido: boolean; detenido: string | null }> {
    if (!this.opciones.confirmacion) return { confirmadas: 0, encendido: false, detenido: null };
    const ahora = this.reloj();
    const citas = await this.db.query<{ id: string; cuenta_id: string }>(
      `SELECT c.id, c.cuenta_id
       FROM citas c
       WHERE c.estado IN ('propuesta', 'confirmada_local') AND c.inicio > $1
         AND c.tipo = $2
         AND c.creado_en > $1::timestamptz - make_interval(hours => $3::int)
         AND ($4::uuid IS NULL OR c.cuenta_id = $4)
         AND NOT c.es_demo
         AND NOT EXISTS (SELECT 1 FROM clientes p WHERE p.id = c.cliente_id AND p.es_demo)
         AND NOT EXISTS (SELECT 1 FROM recordatorios_cita r WHERE r.cita_id = c.id AND r.tipo = 'confirmacion')
       ORDER BY c.creado_en LIMIT 200`,
      [ahora, TIPO_CITA_CON_PLANTILLA, HORAS_VENTANA_CONFIRMACION, cuentaId ?? null],
    );
    let confirmadas = 0;
    let detenido: string | null = null;
    const solicitudId = randomUUID();
    for (const cita of citas.rows) {
      const { resultado, motivo } = await this.intentarAviso(cita.cuenta_id, cita.id, 'confirmacion', solicitudId);
      if (resultado === 'enviado') confirmadas += 1;
      if (resultado === 'no_intentado') {
        detenido = motivo ?? 'no_intentado';
        break;
      }
    }
    if (confirmadas > 0) this.log.log(`Confirmaciones de cita enviadas: ${confirmadas}`);
    if (detenido !== null) this.log.warn(`Confirmaciones de cita detenidas en esta pasada: ${detenido}`);
    return { confirmadas, encendido: true, detenido };
  }

  /**
   * El cliente pulsó un botón del recordatorio («Confirmo» o «Necesito
   * cambiarla»). Llega como mensaje entrante con el texto del botón y el id
   * en Chatwoot del mensaje al que responde (`respondeA`), que es el
   * `id_externo` que se guardó al enviar; o, si la respuesta abrió otra
   * conversación, solo con el wamid citado (`respondeAExterno`).
   *
   * Lo que hace (decisiones del equipo):
   * - Guarda el botón en ese recordatorio (`respuesta`, migración 054) y lo
   *   deja `respondido`.
   * - «Confirmo»: marca la cita (`citas.confirmo_cliente_en`), solo si sigue
   *   `propuesta`: no sale otro recordatorio y ninguna liberación automática
   *   la toca. Si la cita ya estaba liberada o cancelada, nada de eso: queda
   *   en el log, en la auditoría con el estado de la cita y en un aviso a
   *   recepción (`confirmo_cita_no_vigente`) para que la reponga.
   * - «Necesito cambiarla»: no sale otro recordatorio de esa cita y recepción
   *   recibe el aviso `cliente_pide_cambio` para reagendarla. No frena las
   *   48 h de `agenda:liberar-vencidas`
   * [: si antes pulsó «Confirmo», ¿«Necesito cambiarla» quita esa marca para que las 48 h la liberen? Por defecto no: la marca se queda y el aviso no debe prometer la liberación].
   * **No cambia el estado de la cita**: confirmarla o moverla es de recepción
   * [A3 00:00], que ve el botón en la conversación (el recordatorio la
   * dejó en su equipo) y el aviso en el panel.
   *
   * Solo cuenta si la conversación es del teléfono del cliente de esa cita.
   * Idempotente: al arrancar se releen todos los mensajes, y cada efecto se
   * escribe una sola vez (el botón, si el recordatorio no tenía; la marca de
   * la cita, si no la tenía; el aviso, por su `referencia`). Un mensaje que no
   * escribe nada nuevo no se vuelve a auditar.
   */
  async registrarRespuestas(lectura: MensajesEntrantes): Promise<number> {
    if (!lectura.porTelefono || !lectura.identidadHash) return 0;
    const candidatos = lectura.mensajes
      .map(m => ({ m, respuesta: respuestaBoton(m.texto) }))
      .filter((c): c is { m: MensajesEntrantes['mensajes'][number]; respuesta: RespuestaRecordatorio } =>
        c.respuesta !== null && (c.m.respondeA !== null || c.m.respondeAExterno !== null))
      .sort((a, b) => a.m.en - b.m.en || a.m.id - b.m.id);
    let registradas = 0;
    for (const { m, respuesta } of candidatos) {
      const en = new Date(m.en);
      const recordatorio =
        m.respondeA !== null
          ? await this.recordatorioCitado(String(m.respondeA), lectura.identidadHash)
          : await this.recordatorioDelTelefono(lectura.identidadHash, en, lectura.conversacionId);
      if (!recordatorio) continue;
      const efecto = await this.aplicarRespuesta(recordatorio, respuesta, en);
      if (!efecto) continue;
      registradas += 1;
      if (efecto.aviso === 'confirmo_cita_no_vigente') {
        this.log.warn(
          `«Confirmo» al ${recordatorio.tipo} de la cita ${recordatorio.cita_id}, que ya está ${efecto.citaEstado}: aviso a recepción para reponerla.`,
        );
      }
      await this.auditor.registrar({
        cuentaId: recordatorio.cuenta_id,
        actorId: null,
        accion: 'recordatorio_cita_respondido',
        recurso: 'cita',
        recursoId: recordatorio.cita_id,
        solicitudId: randomUUID(),
        despues: {
          respuesta,
          recordatorio: recordatorio.tipo,
          via: 'whatsapp_boton',
          mensajeChatwoot: m.id,
          // Sin `in_reply_to`: atribuido a la única cita posible del teléfono (C-2, V-9).
          ...(m.respondeA === null ? { atribucion: 'unica_cita_del_telefono' } : {}),
          citaEstado: efecto.citaEstado,
          ...(efecto.confirmo ? { confirmoCliente: true } : {}),
          ...(efecto.aviso ? { avisoRecepcion: efecto.aviso } : {}),
        },
      });
    }
    return registradas;
  }

  /** El recordatorio que cita el botón (`in_reply_to`), si es de una cita del cliente de ese teléfono. */
  private async recordatorioCitado(idExterno: string, telefonoHash: string): Promise<RecordatorioRespondido | null> {
    const filas = await this.db.query<RecordatorioRespondido>(
      `SELECT r.id, r.cuenta_id, r.cita_id, r.tipo
       FROM recordatorios_cita r
       JOIN citas c ON c.id = r.cita_id
       JOIN clientes p ON p.id = c.cliente_id
       WHERE r.tipo NOT IN ('confirmacion', 'cambio') AND r.id_externo = $1 AND p.telefono_hash = $2
       LIMIT 1`,
      [idExterno, telefonoHash],
    );
    return filas.rows[0] ?? null;
  }

  /**
   * Botón sin `in_reply_to` (la conversación del recordatorio se resolvió y el
   * botón abrió otra; la bandeja tiene `lock_to_single_conversation=false`;
   * auditoría C-2): solo cuenta si ese teléfono tiene **exactamente una** cita
   * propuesta y por venir con un recordatorio enviado antes del mensaje
   * (auditoría V-9), y se atribuye al último de esos recordatorios. Con dos o
   * más no se sabe a cuál responde: no cuenta, y el cliente sigue en la
   * conversación con recepción. Un falso positivo de «Confirmo» detendría los
   * recordatorios y la liberación automática.
   */
  private async recordatorioDelTelefono(telefonoHash: string, en: Date, conversacionId: number): Promise<RecordatorioRespondido | null> {
    const filas = await this.db.query<RecordatorioRespondido & { citas: number }>(
      `WITH posibles AS (
         SELECT r.id, r.cuenta_id, r.cita_id, r.tipo, r.enviado_en
         FROM recordatorios_cita r
         JOIN citas c ON c.id = r.cita_id
         JOIN clientes p ON p.id = c.cliente_id
         WHERE r.tipo NOT IN ('confirmacion', 'cambio') AND p.telefono_hash = $1
           AND r.enviado_en IS NOT NULL AND r.enviado_en <= $2
           AND c.estado = 'propuesta' AND c.inicio > $2
       )
       SELECT id, cuenta_id, cita_id, tipo, (SELECT count(DISTINCT cita_id) FROM posibles)::int AS citas
       FROM posibles
       ORDER BY enviado_en DESC, id
       LIMIT 1`,
      [telefonoHash, en],
    );
    const fila = filas.rows[0];
    if (!fila) return null;
    if (Number(fila.citas) !== 1) {
      this.log.log(
        `Botón sin in_reply_to en la conversación ${conversacionId}: el teléfono tiene ${fila.citas} citas propuestas con recordatorio; no se sabe a cuál responde y no se registra.`,
      );
      return null;
    }
    return { id: fila.id, cuenta_id: fila.cuenta_id, cita_id: fila.cita_id, tipo: fila.tipo };
  }

  /**
   * Escribe lo que toca por un botón, en una transacción. Devuelve `null` si
   * no escribió nada nuevo (mensaje releído).
   *
   * La marca «Confirmo» se escribe con `estado = 'propuesta'` en el mismo
   * UPDATE: si una liberación automática ganó la fila antes, no la escribe y
   * la cita se ve liberada (aviso a recepción); si la ganó el botón, la
   * liberación, que filtra `confirmo_cliente_en IS NULL` en su UPDATE, no la
   * toca.
   */
  private async aplicarRespuesta(
    recordatorio: RecordatorioRespondido,
    respuesta: RespuestaRecordatorio,
    en: Date,
  ): Promise<{ citaEstado: string; confirmo: boolean; aviso: EventoAvisoAgenda | null } | null> {
    return this.db.transaccion(async clienteBd => {
      const marcado = await clienteBd.query(
        `UPDATE recordatorios_cita
         SET respuesta = $2, respondido_en = $3, estado = CASE WHEN estado = 'enviado' THEN 'respondido' ELSE estado END
         WHERE id = $1 AND respuesta IS NULL`,
        [recordatorio.id, respuesta, en],
      );
      let confirmo = false;
      if (respuesta === 'confirma') {
        const marcada = await clienteBd.query(
          `UPDATE citas SET confirmo_cliente_en = $2 WHERE id = $1 AND estado = 'propuesta' AND confirmo_cliente_en IS NULL`,
          [recordatorio.cita_id, en],
        );
        confirmo = (marcada.rowCount ?? 0) > 0;
      }
      const cita = (
        await clienteBd.query<{ estado: string; inicio: Date; profesional_id: string | null; es_demo: boolean; horas_liberar: number | null }>(
          `SELECT c.estado, c.inicio, c.profesional_id, c.es_demo, a.horas_liberar_citas AS horas_liberar
             FROM citas c LEFT JOIN agenda_ia_ajustes a ON a.cuenta_id = c.cuenta_id WHERE c.id = $1`,
          [recordatorio.cita_id],
        )
      ).rows[0];
      if (!cita) return null;

      const horas = horasDe(configuracionRecordatorios(), recordatorio.tipo) ?? HORAS_ANTES[recordatorio.tipo];
      const evento: EventoAvisoAgenda | null =
        respuesta === 'pide_cambio'
          ? 'cliente_pide_cambio'
          : cita.estado === 'liberada' || cita.estado === 'cancelada'
            ? 'confirmo_cita_no_vigente'
            : null;
      let aviso: EventoAvisoAgenda | null = null;
      if (evento && !cita.es_demo) {
        const detalle =
          evento === 'cliente_pide_cambio'
            ? `El cliente pulsó «Necesito cambiarla» en el recordatorio de ${horas} h: reagendar con ella. No recibirá más recordatorios de esta cita; si nadie la mueve, se libera al cumplir ${Number(cita.horas_liberar ?? AJUSTES_INICIALES_AGENDA_IA.horasLiberarCitas)} h desde que se creó, como cualquier propuesta sin confirmar.`
            : `El cliente pulsó «Confirmo» en el recordatorio de ${horas} h, pero la cita ya estaba ${cita.estado}: reponerla si hay cupo, o avisarle.`;
        const insertado = await clienteBd.query(
          `INSERT INTO avisos_agenda (id, cuenta_id, cita_id, profesional_id, evento, para, inicio, detalle, referencia)
           VALUES ($1, $2, $3, $4, $5, 'recepcion', $6, $7, $8)
           ON CONFLICT (referencia) WHERE referencia IS NOT NULL DO NOTHING`,
          [randomUUID(), recordatorio.cuenta_id, recordatorio.cita_id, cita.profesional_id, evento, cita.inicio, detalle.slice(0, 300), `${evento}:${recordatorio.id}`],
        );
        if ((insertado.rowCount ?? 0) > 0) aviso = evento;
      }
      if ((marcado.rowCount ?? 0) === 0 && !confirmo && aviso === null) return null;
      return { citaEstado: cita.estado, confirmo, aviso };
    });
  }

  /**
   * El aviso ya existía (`repetido`). Con motivo `en_curso` si está saliendo
   * ahora (`encolado`), si acaba de desaparecer (otra pasada lo borró porque
   * no se pudo intentar) o si salió hace menos de
   * {@link MINUTOS_ENTRE_RECORDATORIOS} min: quien llama no sigue con el
   * siguiente tipo de esa cita (V-10).
   */
  private async yaExistia(citaId: string, tipo: TipoAviso, ahora: Date): Promise<{ resultado: 'repetido'; motivo?: 'en_curso' }> {
    const fila = (
      await this.db.query<{ estado: string; enviado_en: Date | null; saliendo: boolean }>(
        // Un `encolado` de hace más de 15 min es un envío que se cayó a medias (despliegue, corte): no frena
        // los tipos siguientes.
        `SELECT estado, enviado_en, (estado = 'encolado' AND creado_en > now() - interval '15 minutes') AS saliendo FROM recordatorios_cita WHERE cita_id = $1 AND tipo = $2`,
        [citaId, tipo],
      )
    ).rows[0];
    const reciente = fila?.enviado_en ? ahora.getTime() - new Date(fila.enviado_en).getTime() < MINUTOS_ENTRE_RECORDATORIOS * 60_000 : false;
    return !fila || fila.saliendo || reciente ? { resultado: 'repetido', motivo: 'en_curso' } : { resultado: 'repetido' };
  }

  /**
   * Deja en la auditoría que un aviso no salió y por qué (`aviso_cita_omitido`),
   * una sola vez por cita y tipo: la regla se vuelve a evaluar en cada pasada
   * y daría una fila por hora. Dos pasadas a la vez podrían dejar dos filas; no
   * sale ningún mensaje por ello.
   */
  private async auditarOmision(cita: FilaCita, tipo: TipoAviso, motivo: string, solicitudId: string, detalle: Record<string, unknown>): Promise<void> {
    const ya = await this.db.query(
      `SELECT 1 FROM auditoria
       WHERE cuenta_id = $1 AND recurso = 'cita' AND recurso_id = $2 AND accion = 'aviso_cita_omitido' AND despues->>'tipo' = $3
       LIMIT 1`,
      [cita.cuenta_id, cita.id, tipo],
    );
    if (ya.rows.length > 0) return;
    this.log.log(`Aviso ${tipo} de la cita ${cita.id} omitido (${motivo}).`);
    await this.auditor.registrar({
      cuentaId: cita.cuenta_id, actorId: null, accion: 'aviso_cita_omitido', recurso: 'cita', recursoId: cita.id, solicitudId,
      despues: { tipo, motivo, ...detalle },
    });
  }

  private async citaEnCuenta(cuentaId: string, citaId: string): Promise<FilaCita> {
    const consulta = await this.db.query<FilaCita>(
      `SELECT id, cuenta_id, cliente_id, estado, tipo, inicio, motivo, intentos_confirmacion, es_demo, creado_en
       FROM citas WHERE id = $1 AND cuenta_id = $2`,
      [citaId, cuentaId],
    );
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa cita.');
    return fila;
  }

  /**
   * {{4}} de la confirmación. (un dato, un solo dueño): la dirección PUBLICADA en «Inteligencia artificial › Datos de
   * el negocio», la misma que dice la IA; sin valor, la de siempre (`IA_POR_DEFECTO.negocio.direccion`). Antes salía de
   * `cuentas.direccion` (y `ciudad`, 018), que el negocio no ve; esa columna ya no se usa para la plantilla.
   */
  /** `cuentas.nombre`, para el texto que se ve en la conversación de Chatwoot. */
  private async nombreDeCuenta(cuentaId: string): Promise<string | null> {
    const fila = await this.db.query<{ nombre: string | null }>(`SELECT nombre FROM cuentas WHERE id = $1`, [cuentaId]);
    return fila.rows[0]?.nombre ?? null;
  }

  /**
   * Los recordatorios de una cita para su detalle en la Agenda: lo que ya salió y, del resto, cuándo saldría o por qué
   * no saldrá (`reglas-recordatorios-cita.ts`). Solo lee.
   */
  async recordatoriosProgramados(contexto: Contexto, citaId: string): Promise<{ apagado: boolean; items: RecordatorioProgramado[] }> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cita', citaId);
    const cita = (
      await this.db.query<{ inicio: Date; tipo: string; estado: string; es_demo: boolean; confirmo: boolean; pidio_cambio: boolean }>(
        `SELECT c.inicio, c.tipo, c.estado,
                c.es_demo OR EXISTS (SELECT 1 FROM clientes p WHERE p.id = c.cliente_id AND p.es_demo) AS es_demo,
                c.confirmo_cliente_en IS NOT NULL AS confirmo,
                ${sqlPidioCambio('c')} AS pidio_cambio
           FROM citas c WHERE c.id = $1 AND c.cuenta_id = $2`,
        [citaId, cuentaId],
      )
    ).rows[0];
    if (!cita) throw new ErrorNoEncontrado('No encontramos la cita.');
    const registrados = await this.db.query<{ tipo: string; estado: string; enviado_en: Date | null; respondido_en: Date | null }>(
      `SELECT tipo, estado, enviado_en, respondido_en FROM recordatorios_cita
        WHERE cita_id = $1 AND cuenta_id = $2 AND tipo = ANY($3::text[])`,
      [citaId, cuentaId, [...TIPOS_RECORDATORIO]],
    );
    return recordatoriosDeCita(configuracionRecordatorios(), {
      inicio: cita.inicio,
      tipoCita: cita.tipo,
      estadoCita: cita.estado,
      esDemo: cita.es_demo,
      confirmo: cita.confirmo,
      pidioCambio: cita.pidio_cambio,
      encendido: this.opciones.recordatorio,
      ahora: this.reloj(),
      registrados: registrados.rows.map(r => ({ tipo: r.tipo, estado: r.estado, enviadoEn: r.enviado_en, respondidoEn: r.respondido_en })),
    });
  }

  private async direccionDeCuenta(cuentaId: string): Promise<string | null> {
    const doc = await leerDocumento(this.db, cuentaId, 'publicada');
    return direccionCita(doc.contenido.negocio?.direccion ?? IA_POR_DEFECTO.negocio.direccion, null);
  }
}
