import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import type { PaginaMetaConectada, PruebaPaginaMeta } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import { Migrador, tablaAusente } from '../../nucleo/migrador';
import type { PaginaMetaGuardada } from './entorno-redes';

/**
 * la página de Facebook que el negocio conecta en «Conexiones» (`conexiones_meta_pagina`, 140).
 *
 * La clave de acceso de la página se guarda CIFRADA con la llave del CRM (`Cifrador`, AES-256-GCM). A diferencia de las
 * claves de «Proveedores y claves» (que el CRM nunca lee porque las usa otro servicio del servidor), esta la usa
 * el propio CRM para responder comentarios, así que el CRM la descifra; lo que se conserva de aquel módulo: no sale nunca
 * al panel (solo sus 4 últimos caracteres), ni al registro, ni a la auditoría.
 *
 * El receptor de Meta y el cliente de la Graph API no tienen sesión ni cuenta: usan la página de la cuenta activa más
 * antigua (la misma regla que `CasosRedes.procesarComentarios`). Se lee al arrancar y después de cada cambio, y se
 * guarda en memoria para que `configMeta` siga siendo síncrona.
 *
 * (migración 146): puede haber VARIAS páginas por cuenta. Las respuestas a comentarios siguen usando una, la que
 * se conectó primero (`actual`), hasta que el módulo de redes lea por página. Cada página lleva `ia_activa` (la
 * IA en esa página), apagada y sin quien la cambie todavía: `iaActivaEn` la lee.
 *
 * (migración 150): las respuestas a comentarios usan la página DUEÑA del comentario (`deCuentaRed`: por el id de la
 * página o el de su Instagram), y cada página puede llevar la bandeja que el CRM creó en Chatwoot (`bandeja_id`) y con
 * qué red se conectó (`canal`).
 */
@Injectable()
export class AlmacenPaginaMeta implements OnModuleInit {
  private readonly log = new Logger('PaginaMeta');
  private guardada: PaginaMetaGuardada | null = null;
  private todas: PaginaMetaGuardada[] = [];

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'cifrar' | 'descifrar'>,
    @Optional() @Inject(Migrador) private readonly migrador?: Pick<Migrador, 'listo'> | null,
  ) {}

  async onModuleInit(): Promise<void> {
    // (adenda): primero el migrador (la misma carrera que la aplicación de Meta, `app-meta.ts`).
    await this.migrador?.listo.catch(() => undefined);
    await this.recargar().catch((e: unknown) => {
      // Sin la tabla todavía: no hay ninguna página conectada (sin configurar), no es un fallo.
      if (tablaAusente(e)) return;
      this.log.warn(`No se pudo leer la página de Facebook guardada: ${String((e as Error)?.message ?? e).slice(0, 160)}`);
    });
  }

  /** La página guardada (con su clave), o null. Síncrona: la usa `configMeta`. */
  actual(): PaginaMetaGuardada | null {
    return this.guardada;
  }

  /** la página dueña de una cuenta de Meta (el id de la página o el de su Instagram), o null. Síncrona. */
  deCuentaRed(id: string | null | undefined): PaginaMetaGuardada | null {
    if (!id) return null;
    return this.todas.find((p) => p.paginaId === id || p.instagramId === id) ?? null;
  }

  /**
   * Vuelve a leer las páginas de la cuenta activa más antigua (la primera conectada, primero). Las que no se pueden
   * descifrar se dejan fuera (y lo dice el log).
   */
  async recargar(): Promise<void> {
    const r = await this.db.query<{ pagina_id: string; instagram_id: string | null; clave_cifrada: string }>(
      `SELECT p.pagina_id, p.instagram_id, p.clave_cifrada
         FROM conexiones_meta_pagina p
        WHERE p.cuenta_id = (SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1)
        ORDER BY p.conectada_en, p.pagina_id`,
    );
    const todas: PaginaMetaGuardada[] = [];
    for (const f of r.rows) {
      try {
        todas.push({ paginaId: f.pagina_id, instagramId: f.instagram_id, clave: this.cifrador.descifrar(f.clave_cifrada) });
      } catch {
        this.log.error('La clave de una página guardada no se pudo descifrar (¿cambió CIFRADO_CLAVE?): hay que volver a conectarla en «Conexiones».');
      }
    }
    this.todas = todas;
    this.guardada = todas[0] ?? null;
  }

  /** la bandeja de Chatwoot y el canal de cada página de la cuenta (las que el CRM conectó con bandeja). */
  async bandejas(cuentaId: string): Promise<{ paginaId: string; bandejaId: number | null; canal: 'facebook' | 'instagram' | null }[]> {
    const r = await this.db.query<{ pagina_id: string; bandeja_id: number | null; canal: string | null }>(
      `SELECT pagina_id, bandeja_id, canal FROM conexiones_meta_pagina WHERE cuenta_id = $1`,
      [cuentaId],
    );
    return r.rows.map((f) => ({ paginaId: f.pagina_id, bandejaId: f.bandeja_id === null ? null : Number(f.bandeja_id), canal: f.canal === 'facebook' || f.canal === 'instagram' ? f.canal : null }));
  }

  /** anota la bandeja que el CRM creó en Chatwoot para esa página y con qué red se conectó. */
  async anotarBandeja(cuentaId: string, paginaId: string, bandejaId: number | null, canal: 'facebook' | 'instagram' | null): Promise<void> {
    await this.db.query(`UPDATE conexiones_meta_pagina SET bandeja_id = $3, canal = $4 WHERE cuenta_id = $1 AND pagina_id = $2`, [cuentaId, paginaId, bandejaId, canal]);
  }

  /** Lo que ve el panel de la primera página de una cuenta (la que usan los comentarios): nunca la clave. */
  async vista(cuentaId: string): Promise<PaginaMetaConectada | null> {
    return (await this.vistas(cuentaId))[0] ?? null;
  }

  /** TODAS las páginas de una cuenta, la primera conectada primero: nunca la clave. */
  async vistas(cuentaId: string): Promise<PaginaMetaConectada[]> {
    const r = await this.db.query<{
      pagina_id: string;
      pagina_nombre: string;
      instagram_id: string | null;
      instagram_usuario: string | null;
      clave_termina: string;
      conectada_en: Date | string;
      por: string | null;
    }>(
      `SELECT p.pagina_id, p.pagina_nombre, p.instagram_id, p.instagram_usuario, p.clave_termina, p.conectada_en, u.nombre_completo AS por
         FROM conexiones_meta_pagina p LEFT JOIN usuarios u ON u.id = p.conectada_por
        WHERE p.cuenta_id = $1
        ORDER BY p.conectada_en, p.pagina_id`,
      [cuentaId],
    );
    return r.rows.map((f) => ({
      paginaId: f.pagina_id,
      paginaNombre: f.pagina_nombre,
      instagramId: f.instagram_id,
      instagramUsuario: f.instagram_usuario,
      claveTermina: f.clave_termina,
      conectadaEn: new Date(f.conectada_en).toISOString(),
      conectadaPor: f.por,
    }));
  }

  /** si la IA atiende esa página (`ia_activa`, 146). Hoy siempre `false`: nadie la enciende todavía. */
  async iaActivaEn(cuentaId: string, paginaId: string): Promise<boolean> {
    const r = await this.db.query<{ ia_activa: boolean }>(`SELECT ia_activa FROM conexiones_meta_pagina WHERE cuenta_id = $1 AND pagina_id = $2`, [cuentaId, paginaId]);
    return r.rows[0]?.ia_activa === true;
  }

  /**
   * Guarda una página de la cuenta, con la clave cifrada, y recarga lo que usa el CRM.: si ya estaba esa página, la
   * actualiza (clave, nombre e Instagram) sin cambiar su orden; si es otra, se agrega.
   */
  async guardar(cuentaId: string, pagina: PruebaPaginaMeta, clave: string, actorId: string): Promise<void> {
    await this.db.query(
      `INSERT INTO conexiones_meta_pagina (cuenta_id, pagina_id, pagina_nombre, instagram_id, instagram_usuario, clave_cifrada, clave_termina, conectada_por, conectada_en)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (cuenta_id, pagina_id) DO UPDATE SET pagina_nombre = EXCLUDED.pagina_nombre,
         instagram_id = EXCLUDED.instagram_id, instagram_usuario = EXCLUDED.instagram_usuario, clave_cifrada = EXCLUDED.clave_cifrada,
         clave_termina = EXCLUDED.clave_termina, conectada_por = EXCLUDED.conectada_por`,
      [cuentaId, pagina.paginaId, pagina.paginaNombre.slice(0, 200), pagina.instagramId, pagina.instagramUsuario?.slice(0, 100) ?? null, this.cifrador.cifrar(clave), clave.slice(-4), actorId],
    );
    await this.recargar();
  }

  /** Quita una página de la cuenta o, sin `paginaId`, todas (la clave cifrada se borra con la fila). Devuelve si había. */
  async quitar(cuentaId: string, paginaId?: string): Promise<boolean> {
    const r = paginaId
      ? await this.db.query(`DELETE FROM conexiones_meta_pagina WHERE cuenta_id = $1 AND pagina_id = $2`, [cuentaId, paginaId])
      : await this.db.query(`DELETE FROM conexiones_meta_pagina WHERE cuenta_id = $1`, [cuentaId]);
    await this.recargar();
    return (r.rowCount ?? 0) > 0;
  }
}
