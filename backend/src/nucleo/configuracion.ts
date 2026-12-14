import { Injectable } from '@nestjs/common';

/**
 * Variables de entorno del CRM.
 *
 * No hay ninguna del modelo de lenguaje (`LLM_API_KEY`, `PROVEEDOR_LLM`,
 * `LLM_URL`, `LLM_MODELO`), a propósito: el CRM no llama a ningún modelo desde
 * la fase 1 de ADR-018, y la clave del proveedor vive solo en `llm-gateway`
 * (ADR-005).
 *
 * Los interruptores `CRM_*` de cada trabajo no viven aquí: los lee su propio
 * módulo, que es su dueño (así una prueba les pasa otro entorno sin
 * reconstruir esta clase). Uno de ellos:
 * - `CRM_RECALCULO_PERIODICO` — recálculo del puntaje de los leads cada hora,
 *   en la API. `encendido`: corre; vacío o `apagado` (por defecto): no. Su
 *   dueño y la explicación completa están en
 *   `modulos/scoring/recalculo-periodico.ts`.
 */
@Injectable()
export class Configuracion {
  readonly databaseUrl: string;
  /** Redis de las colas (ADR-011). Solo trabajo en tránsito, nunca fuente de verdad. */
  readonly redisUrl: string;
  readonly jwtSecreto: string;
  readonly cifradoClave: Buffer;
  readonly hmacClave: Buffer;
  readonly corsOrigen: string[];
  readonly puerto: number;
  readonly semilla: {
    ownerEmail: string;
    ownerPassword: string;
    adminEmail: string;
    adminPassword: string;
    asesoraEmail: string;
    asesoraPassword: string;
    profesionalEmail: string;
    profesionalPassword: string;
  };

  /**
   * Chatwoot, la bandeja de los asesores (ADR-015).
   *
   * `null` cuando faltan credenciales, y entonces el CRM usa el simulador. No
   * es un modo degradado silencioso: el semáforo del panel ejecutivo lo
   * reporta como «simulado», porque decir que todo va bien sin nada conectado
   * es peor que no tener semáforo.
   */
  readonly chatwoot: {
    url: string;
    token: string;
    cuentaId: string;
    /** Inbox por el que salen los avisos (el de WhatsApp). Sin él no se puede abrir conversación. */
    inboxId: string | null;
    /** Equipo «Recepción»: recibe las respuestas a los recordatorios (A3). Lo crea configurar-chatwoot.sh. */
    equipoRecepcionId: string | null;
  } | null;

  /**
   * Secreto con el que Chatwoot firma sus webhooks.
   *
   * Separado del `hmacClave` general: son dos confianzas distintas y rotar la
   * de Chatwoot no debería invalidar las demás.
   */
  readonly chatwootWebhookSecreto: string | null;

  /**
   * Qué hace este proceso (ADR-018). `api` atiende HTTP y encola, pero no
   * consume; `worker` consume las colas y no abre HTTP; `todo` hace las dos
   * cosas, que es lo que usa el entorno local para no levantar dos contenedores.
   * Por defecto `todo`: un despliegue que no declare la variable se comporta
   * como antes de separar el worker.
   */
  readonly modoProceso: ModoProceso;

  /**
   * Token con el que el servicio agente-ia llama a la API interna del CRM
   * (`/api/interno/*`, ADR-018). `null` si no está: entonces la API interna
   * rechaza todo, que es lo seguro para un entorno sin agente.
   */
  readonly agenteTokenServicio: string | null;

  constructor() {
    this.databaseUrl = exigir('DATABASE_URL');
    this.redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
    this.jwtSecreto = exigir('JWT_SECRETO');
    if (this.jwtSecreto.length < 16) throw new Error('JWT_SECRETO debe tener al menos 16 caracteres.');
    this.cifradoClave = claveHex('CIFRADO_CLAVE');
    this.hmacClave = claveHex('HMAC_CLAVE');
    this.corsOrigen = (process.env.CORS_ORIGEN ?? 'http://localhost:3000').split(',').map((o) => o.trim());
    this.puerto = Number(process.env.PORT ?? 4000);
    this.semilla = {
      ownerEmail: process.env.SEED_OWNER_EMAIL ?? 'owner@crm.local',
      ownerPassword: process.env.SEED_OWNER_PASSWORD ?? 'Cambiar-local-12',
      adminEmail: process.env.SEED_ADMIN_EMAIL ?? 'admin@crm.local',
      adminPassword: process.env.SEED_ADMIN_PASSWORD ?? 'Cambiar-local-12',
      asesoraEmail: process.env.SEED_ASESORA_EMAIL ?? 'asesora@crm.local',
      asesoraPassword: process.env.SEED_ASESORA_PASSWORD ?? 'Cambiar-local-12',
      profesionalEmail: process.env.SEED_PROFESIONAL_EMAIL ?? 'profesional@crm.local',
      profesionalPassword: process.env.SEED_PROFESIONAL_PASSWORD ?? 'Cambiar-local-12',
    };

    // Las tres variables van juntas o no va ninguna: con la URL pero sin token
    // el conector fallaría en el primer envío, y es mejor que se vea desde el
    // arranque que el canal está simulado.
    const url = (process.env.CHATWOOT_URL ?? '').trim().replace(/\/+$/, '');
    const token = (process.env.CHATWOOT_TOKEN ?? '').trim();
    const cuentaId = (process.env.CHATWOOT_CUENTA_ID ?? '').trim();
    const inboxId = (process.env.CHATWOOT_INBOX_ID ?? '').trim() || null;
    const equipoRecepcionId = (process.env.CHATWOOT_EQUIPO_RECEPCION_ID ?? '').trim() || null;
    this.chatwoot = url && token && cuentaId ? { url, token, cuentaId, inboxId, equipoRecepcionId } : null;

    const secretoWebhook = (process.env.CHATWOOT_WEBHOOK_SECRETO ?? '').trim();
    this.chatwootWebhookSecreto = secretoWebhook || null;

    this.modoProceso = leerModoProceso();

    const tokenAgente = (process.env.AGENTE_TOKEN_SERVICIO ?? '').trim();
    if (tokenAgente && tokenAgente.length < 32) {
      throw new Error('AGENTE_TOKEN_SERVICIO debe tener al menos 32 caracteres.');
    }
    this.agenteTokenServicio = tokenAgente || null;
  }
}

export type ModoProceso = 'todo' | 'api' | 'worker';

function leerModoProceso(): ModoProceso {
  const valor = (process.env.MODO_PROCESO ?? '').trim().toLowerCase() || 'todo';
  if (valor !== 'todo' && valor !== 'api' && valor !== 'worker') {
    // Un valor mal escrito no puede caer en `todo` en silencio: en producción
    // eso pondría a consumir las colas a dos procesos que se creen solos.
    throw new Error(`MODO_PROCESO debe ser «todo», «api» o «worker», no «${valor}».`);
  }
  return valor;
}

function exigir(nombre: string): string {
  const valor = process.env[nombre];
  if (!valor) throw new Error(`Falta la variable ${nombre}.`);
  return valor;
}

function claveHex(nombre: string): Buffer {
  const valor = exigir(nombre);
  if (!/^[0-9a-f]{64}$/i.test(valor)) throw new Error(`${nombre} debe ser 64 caracteres hexadecimales (32 bytes).`);
  return Buffer.from(valor, 'hex');
}
