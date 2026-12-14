import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ASESORIA_POR_DEFECTO_COP } from '../comun/contratos';
import { BaseDatos } from './base-datos';
import { Cifrador, SelladorBusqueda } from './cifrador';
import { ZONA_HORARIA } from './zona';
import { Configuracion } from './configuracion';
import { HasherContrasena } from './hasher';
import { sembrarReglasAgente } from '../chatbot/sembrar-reglas';
import { sembrarProtocolos } from '../modulos/protocolos/sembrar-protocolos';
import { sembrarScoring } from '../modulos/scoring/criterios-iniciales';

/**
 * Contacto y lead de ejemplo de la semilla base: teléfonos del NDC 390, que
 * ningún operador tiene, un documento con letras, que no puede ser el de nadie,
 * y «(ejemplo)» en el nombre. Solo afecta instalaciones nuevas: la semilla base
 * corre si no existe el owner.
 */
export const TELEFONO_CLIENTE_EJEMPLO = '+573900009001';
export const TELEFONO_LEAD_EJEMPLO = '+573900009002';
export const DOCUMENTO_EJEMPLO = 'EJEMPLO-0001';
export const MARCA_EJEMPLO = '(ejemplo)';

const TEXTO_IA =
  'Soy el asistente virtual con inteligencia artificial de este negocio.';

@Injectable()
export class Semilla {
  constructor(
    private readonly db: BaseDatos,
    private readonly hasher: HasherContrasena,
    private readonly cifrador: Cifrador,
    private readonly sellador: SelladorBusqueda,
    private readonly configuracion: Configuracion,
  ) {}

  async aplicar(): Promise<void> {
    const existe = await this.db.query(`SELECT id FROM usuarios WHERE email = $1`, [this.configuracion.semilla.ownerEmail]);
    if ((existe.rowCount ?? 0) > 0) return;
    const cuentaId = randomUUID();
    const ownerId = randomUUID();
    const adminId = randomUUID();
    const asesoraId = randomUUID();
    const profesionalId = randomUUID();
    const profesionalPerfilId = randomUUID();
    await this.db.query(`INSERT INTO cuentas (id, nombre, zona_horaria) VALUES ($1, $2, $3)`, [cuentaId, 'Negocio de ejemplo', ZONA_HORARIA]);
    // Precio de la consulta inicial por defecto: la cifra viene del contrato compartido, no se escribe aquí.
    await this.db.query(
      `INSERT INTO ajustes_cuenta (cuenta_id, tono, costo_asesoria_cop, texto_identificacion, capacidad_dia)
       VALUES ($1, 'calido', $3, $2, 40)`,
      [cuentaId, TEXTO_IA, ASESORIA_POR_DEFECTO_COP],
    );
    await this.db.query(`INSERT INTO ajustes_plataforma (id, bot_pausado_global) VALUES (1, false)`);
    await this.usuario(ownerId, 'Dirección general', this.configuracion.semilla.ownerEmail, this.configuracion.semilla.ownerPassword, 'owner', null, 'Dirección');
    await this.usuario(adminId, 'Administración de plataforma', this.configuracion.semilla.adminEmail, this.configuracion.semilla.adminPassword, 'admin', null, 'Admin');
    await this.usuario(asesoraId, 'Asesor de ejemplo', this.configuracion.semilla.asesoraEmail, this.configuracion.semilla.asesoraPassword, 'user', cuentaId, 'Asesor');
    // El asesor opera con su rol de negocio: sin él no vería las gestiones.
    await this.db.query(
      `INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'ASESOR' ON CONFLICT DO NOTHING`,
      [asesoraId],
    );
    await this.usuario(profesionalId, 'Profesional de ejemplo', this.configuracion.semilla.profesionalEmail, this.configuracion.semilla.profesionalPassword, 'user', cuentaId, 'Profesional');
    // Desde la 079 el rol `user` solo trae el perfil: cada módulo llega por su rol de negocio.
    await this.db.query(
      `INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'PROFESIONAL' ON CONFLICT DO NOTHING`,
      [profesionalId],
    );
    await this.db.query(
      `INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible, registro_profesional, especialidades, preferencias_agenda, es_referente)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,true)`,
      [
        profesionalPerfilId,
        cuentaId,
        profesionalId,
        'Profesional de ejemplo',
        null,
        ['general'],
        JSON.stringify({}),
      ],
    );
    // Lunes a viernes jornada completa y sábado hasta las 15:00; domingo nunca.
    for (const dia of [1, 2, 3, 4, 5, 6]) {
      const franjas: string[][] =
        dia === 6
          ? [
              ['08:00', '12:00'],
              ['12:00', '15:00'],
            ]
          : [
              ['08:00', '09:00'],
              ['09:00', '13:00'],
              ['14:00', '18:00'],
            ];
      for (const franja of franjas) {
        const inicio = franja[0];
        const fin = franja[1];
        if (!inicio || !fin) continue;
        await this.db.query(
          `INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin, tipo)
           VALUES ($1,$2,$3,$4,$5,$6,'habitual')`,
          [randomUUID(), cuentaId, profesionalPerfilId, dia, inicio, fin],
        );
      }
    }
    await this.servicio(cuentaId, 'VAL', 'Consulta inicial', 'consulta', 'Consulta previa para conocer lo que necesitas.', 0, true);
    await this.servicio(cuentaId, 'SRV1', 'Servicio de ejemplo A', 'general', 'Servicio de ejemplo. Edítalo o bórralo desde el catálogo.', 100_000, true);
    await this.servicio(cuentaId, 'SRV2', 'Servicio de ejemplo B', 'general', 'Servicio de ejemplo. Edítalo o bórralo desde el catálogo.', 250_000, true);
    const telefonoCliente = TELEFONO_CLIENTE_EJEMPLO;
    await this.db.query(
      `INSERT INTO clientes (
         id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado,
         tipo_documento, documento_cifrado, documento_hash, telefono_cifrado, telefono_hash,
         email_cifrado, canal_origen, modo_comunicacion, estado
       ) VALUES ($1,$2,$3,$4,$5,'CC',$6,$7,$8,$9,$10,'local','calido','activo')`,
      [
        randomUUID(),
        cuentaId,
        this.cifrador.cifrar('Ana'),
        this.cifrador.cifrar('Ejemplo'),
        this.cifrador.cifrar(MARCA_EJEMPLO),
        this.cifrador.cifrar(DOCUMENTO_EJEMPLO),
        this.sellador.hash(DOCUMENTO_EJEMPLO),
        this.cifrador.cifrar(telefonoCliente),
        this.sellador.hash(telefonoCliente),
        this.cifrador.cifrar('ana@ejemplo.local'),
      ],
    );
    const telefonoLead = TELEFONO_LEAD_EJEMPLO;
    await this.db.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado)
       VALUES ($1,$2,$3,$4,$5,'local','nuevo')`,
      [
        randomUUID(),
        cuentaId,
        this.cifrador.cifrar(`Carlos ${MARCA_EJEMPLO}`),
        this.cifrador.cifrar(telefonoLead),
        this.sellador.hash(telefonoLead),
      ],
    );

    // El scoring se siembra aquí y no en la migración: el migrador corre antes
    // que la semilla, así que un `INSERT ... SELECT FROM cuentas` dentro del
    // SQL no encuentra ninguna cuenta y el negocio arrancaba sin criterios,
    // con todos los leads empatados en «tibio».
    await sembrarScoring(this.db, cuentaId);

    // Los protocolos de arranque. Van después del catálogo porque se enganchan a él por nombre.
    await sembrarProtocolos(this.db, cuentaId);

    // Reglas y anti-jailbreak del agente, por el mismo motivo que el scoring:
    // el migrador corre antes que la semilla y no encontraría cuentas.
    await sembrarReglasAgente(this.db, cuentaId);
  }

  /**
   * `corto` es con lo que el panel saluda. Sin él, los nombres de la semilla
   * —que describen el rol, no a una persona— producían saludos como «Hola,
   * Administración».
   */
  private async usuario(
    id: string,
    nombre: string,
    email: string,
    contrasena: string,
    rol: string,
    cuentaId: string | null,
    corto: string | null = null,
  ) {
    await this.db.query(
      `INSERT INTO usuarios (id, nombre_completo, nombre_corto, email, password_hash, rol, cuenta_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, nombre, corto, email, await this.hasher.hash(contrasena), rol, cuentaId],
    );
  }

  private async servicio(
    cuentaId: string,
    codigo: string,
    nombre: string,
    categoria: string,
    descripcion: string,
    precio: number,
    requiere: boolean,
  ) {
    await this.db.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, requiere_asesoria)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), cuentaId, codigo, nombre, categoria, descripcion, precio, requiere],
    );
  }
}
