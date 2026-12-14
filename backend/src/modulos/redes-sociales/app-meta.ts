import { randomBytes } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import { Migrador, tablaAusente } from '../../nucleo/migrador';

/**
 * la aplicación de Meta que el negocio pega en «Conexiones» (`conexiones_meta_app`, 150).
 *
 * El App ID se guarda en claro (no es secreto: Chatwoot lo publica en su página de entrada); la clave secreta y los textos
 * de verificación, CIFRADOS con la llave del CRM (`Cifrador`, AES-256-GCM). El CRM la descifra porque la usa: comprueba la
 * firma de los avisos de Meta (`X-Hub-Signature-256`) y la pasa a Chatwoot (`exportar-app-meta.ts`, que corre la tarea
 * del servidor). Nunca sale al panel (solo sus 4 últimos caracteres), ni al registro, ni a la auditoría.
 *
 * Los textos de verificación los genera el CRM al guardar por primera vez (o al cambiar de App ID): `crm` es el que pega la
 * negocio en Meta › Webhooks (con la dirección del CRM); `fb` e `ig` son los que se cargan en Chatwoot (`FB_VERIFY_TOKEN`,
 * `IG_VERIFY_TOKEN`), que solo tienen que existir porque los avisos de Meta llegan al CRM y el CRM le reenvía a Chatwoot
 * los de mensajes (`CasosRedes.reenviarAChatwoot`): Meta deja UNA dirección por objeto (página, Instagram) y app.
 *
 * Como `AlmacenPaginaMeta`: el receptor de Meta no tiene sesión, así que se usa la app de la cuenta activa más antigua, en
 * memoria, leída al arrancar y después de cada cambio.
 */
export interface AppMetaGuardada {
  appId: string;
  secreto: string;
  verificacion: { crm: string; fb: string; ig: string };
  version: number;
}

/** Lo que ve el panel: nunca la clave secreta. El texto de verificación del CRM sí: el negocio lo pega en Meta. */
export interface VistaAppMeta {
  appId: string;
  appNombre: string | null;
  secretoTermina: string;
  guardadaEn: string;
  guardadaPor: string | null;
  tokenVerificacion: string;
  version: number;
}

/** Un texto de verificación nuevo: 32 caracteres de base64url (cabe en el formato que pide `configurar-meta.rb`). */
export function textoVerificacion(): string {
  return randomBytes(24).toString('base64url');
}

/** `{ crm, fb, ig }` desde el JSON descifrado, o null si no tiene la forma. Pura. */
function leerVerificacion(json: string): AppMetaGuardada['verificacion'] | null {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const ok = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9._~-]{24,128}$/.test(x);
    return ok(v['crm']) && ok(v['fb']) && ok(v['ig']) ? { crm: v['crm'], fb: v['fb'], ig: v['ig'] } : null;
  } catch {
    return null;
  }
}

/** La versión de la Graph API que se carga en Chatwoot (`FACEBOOK_API_VERSION`, formato `v24.0`). */
export const VERSION_GRAPH_CHATWOOT = 'v24.0';

/**
 * Lo que la tarea del servidor pasa a Chatwoot (`configurar-meta.rb`, líneas CLAVE=valor), o `SIN_APP=1` si el negocio no
 * tiene ninguna guardada. `VERSION_CRM` va primero: el script la compara con la última que aplicó y solo arranca Rails si
 * cambió. Pura.
 */
export function lineasParaChatwoot(app: AppMetaGuardada | null): string {
  if (!app) return 'SIN_APP=1\n';
  return [
    `VERSION_CRM=${app.version}:${app.appId}`,
    `FB_APP_ID=${app.appId}`,
    `FB_APP_SECRET=${app.secreto}`,
    `FB_VERIFY_TOKEN=${app.verificacion.fb}`,
    `IG_VERIFY_TOKEN=${app.verificacion.ig}`,
    `FACEBOOK_API_VERSION=${VERSION_GRAPH_CHATWOOT}`,
    '',
  ].join('\n');
}

@Injectable()
export class AlmacenAppMeta implements OnModuleInit {
  private readonly log = new Logger('AppMeta');
  private guardada: AppMetaGuardada | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'cifrar' | 'descifrar'>,
    @Optional() @Inject(Migrador) private readonly migrador?: Pick<Migrador, 'listo'> | null,
  ) {}

  async onModuleInit(): Promise<void> {
    // (adenda): primero el migrador; si no, al estrenar la 150 se leía la tabla antes de que existiera.
    await this.migrador?.listo.catch(() => undefined);
    await this.recargar().catch((e: unknown) => this.log.warn(`No se pudo leer la aplicación de Meta guardada: ${String((e as Error)?.message ?? e).slice(0, 160)}`));
  }

  /** La aplicación guardada (con su clave), o null. Síncrona: la usa `configMeta`. */
  actual(): AppMetaGuardada | null {
    return this.guardada;
  }

  /** Lee la aplicación de la cuenta activa más antigua (la usan el receptor de Meta y la tarea del servidor). */
  async leerDeLaBase(): Promise<AppMetaGuardada | null> {
    const r = await this.db.query<{ app_id: string; secreto_cifrado: string; verificacion_cifrada: string; version: number }>(
      `SELECT a.app_id, a.secreto_cifrado, a.verificacion_cifrada, a.version
         FROM conexiones_meta_app a
        WHERE a.cuenta_id = (SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1)`,
    );
    const f = r.rows[0];
    if (!f) return null;
    const secreto = this.cifrador.descifrar(f.secreto_cifrado);
    const verificacion = leerVerificacion(this.cifrador.descifrar(f.verificacion_cifrada));
    if (!verificacion) throw new Error('los textos de verificación guardados no tienen la forma esperada');
    return { appId: f.app_id, secreto, verificacion, version: Number(f.version) };
  }

  async recargar(): Promise<void> {
    try {
      this.guardada = await this.leerDeLaBase();
    } catch (e) {
      this.guardada = null;
      // Sin la tabla todavía (la 150 sin aplicar): es «sin configurar», no una clave que no se pudo descifrar.
      if (tablaAusente(e)) return;
      this.log.error(`La aplicación de Meta guardada no se pudo descifrar (${(e as Error).message.slice(0, 120)}): hay que volver a pegarla en «Conexiones».`);
    }
  }

  async vista(cuentaId: string): Promise<VistaAppMeta | null> {
    const r = await this.db.query<{
      app_id: string;
      app_nombre: string | null;
      secreto_termina: string;
      verificacion_cifrada: string;
      version: number;
      guardada_en: Date | string;
      por: string | null;
    }>(
      `SELECT a.app_id, a.app_nombre, a.secreto_termina, a.verificacion_cifrada, a.version, a.guardada_en, u.nombre_completo AS por
         FROM conexiones_meta_app a LEFT JOIN usuarios u ON u.id = a.guardada_por
        WHERE a.cuenta_id = $1`,
      [cuentaId],
    );
    const f = r.rows[0];
    if (!f) return null;
    let token = '';
    try {
      token = leerVerificacion(this.cifrador.descifrar(f.verificacion_cifrada))?.crm ?? '';
    } catch {
      token = '';
    }
    return {
      appId: f.app_id,
      appNombre: f.app_nombre,
      secretoTermina: f.secreto_termina,
      guardadaEn: new Date(f.guardada_en).toISOString(),
      guardadaPor: f.por,
      tokenVerificacion: token,
      version: Number(f.version),
    };
  }

  /**
   * Guarda la aplicación de la cuenta (clave cifrada) y recarga lo que usa el CRM. Los textos de verificación se generan
   * la primera vez y se conservan mientras no cambie el App ID (así el negocio no tiene que volver a pegarlos en Meta al
   * cambiar solo la clave secreta). `version` sube siempre: la tarea del servidor vuelve a cargarla en Chatwoot.
   */
  async guardar(cuentaId: string, app: { appId: string; appSecret: string; appNombre: string | null }, actorId: string): Promise<void> {
    const antes = await this.db.query<{ app_id: string; verificacion_cifrada: string }>(`SELECT app_id, verificacion_cifrada FROM conexiones_meta_app WHERE cuenta_id = $1`, [cuentaId]);
    const previa = antes.rows[0];
    let verificacion: AppMetaGuardada['verificacion'] | null = null;
    if (previa && previa.app_id === app.appId) {
      try {
        verificacion = leerVerificacion(this.cifrador.descifrar(previa.verificacion_cifrada));
      } catch {
        verificacion = null;
      }
    }
    verificacion ??= { crm: textoVerificacion(), fb: textoVerificacion(), ig: textoVerificacion() };
    await this.db.query(
      `INSERT INTO conexiones_meta_app (cuenta_id, app_id, app_nombre, secreto_cifrado, secreto_termina, verificacion_cifrada, version, guardada_por, guardada_en)
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, now())
       ON CONFLICT (cuenta_id) DO UPDATE SET app_id = EXCLUDED.app_id, app_nombre = EXCLUDED.app_nombre, secreto_cifrado = EXCLUDED.secreto_cifrado,
         secreto_termina = EXCLUDED.secreto_termina, verificacion_cifrada = EXCLUDED.verificacion_cifrada,
         version = conexiones_meta_app.version + 1, guardada_por = EXCLUDED.guardada_por, guardada_en = now()`,
      [cuentaId, app.appId, app.appNombre?.slice(0, 200) ?? null, this.cifrador.cifrar(app.appSecret), app.appSecret.slice(-4), this.cifrador.cifrar(JSON.stringify(verificacion)), actorId],
    );
    await this.recargar();
  }

  /** «Desconectar»: borra la aplicación de la cuenta (la tarea del servidor la vacía en Chatwoot). Devuelve si había. */
  async quitar(cuentaId: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM conexiones_meta_app WHERE cuenta_id = $1`, [cuentaId]);
    await this.recargar();
    return (r.rowCount ?? 0) > 0;
  }
}
