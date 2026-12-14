import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import type { CodigoPermiso, NombreRol } from '../src/comun/contratos';
import * as controladores from '../src/modulos/http/controladores';
import { CasosMfa } from '../src/modulos/identidad/casos-mfa';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorMfaRequerida, ErrorNoEncontrado, ErrorProhibido } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import {
  GuardiaAcceso,
  PERMISOS_SIN_MFA,
  VARIABLE_MFA_OBLIGATORIA,
  VARIABLE_MFA_OBLIGATORIA_DESDE,
  fechaMfaObligatoria,
  mfaObligatoriaEncendida,
  mfaObligatoriaPendiente,
  mfaObligatoriaVigente,
  reglaMfaObligatoria,
} from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * K-16: MFA obligatoria para los roles
 * administrativos, detrás de `CRM_MFA_OBLIGATORIA`.
 *
 * Apagada (por defecto) nada cambia. Encendida, owner y admin de plataforma y
 * quien tenga ADMIN, SUPERVISOR o AUDITORIA sin MFA activa solo usan su perfil
 * y el enrolamiento; todo lo demás responde 403 `mfa_requerida`. Con la guardia
 * real, los controladores reales y PostgreSQL (PGlite) con las migraciones.
 */

let pg: PGlite;
let cuentaId: string;
const valorOriginal = process.env[VARIABLE_MFA_OBLIGATORIA];
const desdeOriginal = process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  // la 160 enciende la política del panel desde. Aquí se prueba solo el piso del servidor
  // (`CRM_MFA_OBLIGATORIA*`), así que la política queda apagada como la crea la 137 (la cubre politica-mfa.test.ts).
  await pg.query(`UPDATE politica_mfa SET encendida = false, exigida_desde = NULL WHERE id = 1`);
  cuentaId = await crearCuenta(pg);
});

after(async () => {
  await pg.close();
});

afterEach(() => {
  if (valorOriginal === undefined) delete process.env[VARIABLE_MFA_OBLIGATORIA];
  else process.env[VARIABLE_MFA_OBLIGATORIA] = valorOriginal;
  if (desdeOriginal === undefined) delete process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];
  else process.env[VARIABLE_MFA_OBLIGATORIA_DESDE] = desdeOriginal;
});

/** Fija el interruptor (y la fecha) y construye la guardia real (los lee al construirse, como en el arranque). */
function guardia(usuarioId: string, rol: NombreRol, interruptor: string | undefined, desde?: string): GuardiaAcceso {
  if (interruptor === undefined) delete process.env[VARIABLE_MFA_OBLIGATORIA];
  else process.env[VARIABLE_MFA_OBLIGATORIA] = interruptor;
  if (desde === undefined) delete process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];
  else process.env[VARIABLE_MFA_OBLIGATORIA_DESDE] = desde;
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol }) };
  return new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
}

function peticionA(manejador: Function, clase: Function, metodo: 'GET' | 'POST' | 'PATCH' = 'GET') {
  const peticion = {
    method: metodo,
    header: (nombre: string) =>
      nombre === 'authorization' ? 'Bearer t' : nombre === 'x-cuenta-id' ? cuentaId : undefined,
  };
  return {
    getHandler: () => manejador,
    getClass: () => clase,
    switchToHttp: () => ({ getRequest: () => peticion }),
  } as never;
}

const { ControladorMfa, ControladorClientes, ControladorPerfil, ControladorSesion } = controladores;
const LISTAR_CLIENTES = () => peticionA(ControladorClientes.prototype.listar, ControladorClientes);
/** Las rutas del perfil y del enrolamiento: las únicas que quedan abiertas sin MFA. */
const RUTAS_PERFIL_Y_MFA = () => [
  peticionA(ControladorSesion.prototype.yo, ControladorSesion),
  peticionA(ControladorSesion.prototype.perfil, ControladorSesion, 'PATCH'),
  peticionA(ControladorPerfil.prototype.obtener, ControladorPerfil),
  peticionA(ControladorPerfil.prototype.actualizar, ControladorPerfil, 'PATCH'),
  peticionA(ControladorPerfil.prototype.contrasena, ControladorPerfil, 'POST'),
  // FOTO-PERFIL (066): poner o quitar la foto propia es editar el perfil, como el nombre.
  peticionA(ControladorPerfil.prototype.cambiarFoto, ControladorPerfil, 'POST'),
  peticionA(ControladorPerfil.prototype.quitarFoto, ControladorPerfil, 'DELETE'),
  peticionA(ControladorMfa.prototype.estado, ControladorMfa),
  peticionA(ControladorMfa.prototype.iniciar, ControladorMfa, 'POST'),
  peticionA(ControladorMfa.prototype.confirmar, ControladorMfa, 'POST'),
  peticionA(ControladorMfa.prototype.desactivar, ControladorMfa, 'POST'),
];

async function crearDePlataforma(rol: 'owner' | 'admin', nombre: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', $4, NULL)`,
    [id, nombre, `${id}@prueba.co`, rol],
  );
  return id;
}

async function ponerMfa(usuarioId: string, estado: 'pendiente' | 'activo'): Promise<void> {
  await pg.query(
    `INSERT INTO mfa_totp (usuario_id, secreto_cifrado, estado) VALUES ($1, 'secreto', $2)
     ON CONFLICT (usuario_id) DO UPDATE SET estado = EXCLUDED.estado`,
    [usuarioId, estado],
  );
}

describe('K-16 · interruptor CRM_MFA_OBLIGATORIA', () => {
  it('solo «encendido» lo enciende (vacío, apagado, mayúsculas con espacios y errores de tecleo)', () => {
    assert.equal(mfaObligatoriaEncendida({}), false);
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA: '' }), false);
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA: 'apagado' }), false);
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA: 'encendida' }), false);
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA: '1' }), false);
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA: ' Encendido ' }), true);
  });

  it('apagado (sin variable, «apagado» o un valor que no se entiende): owner, admin y ADMIN sin MFA pasan como antes', async () => {
    const owner = await crearDePlataforma('owner', 'Dirección');
    const admin = await crearDePlataforma('admin', 'Sistemas');
    const adminNegocio = await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']);
    for (const interruptor of [undefined, '', 'apagado', 'encendida']) {
      assert.equal(await guardia(owner, 'owner', interruptor).canActivate(LISTAR_CLIENTES()), true, `owner con ${interruptor}`);
      assert.equal(await guardia(admin, 'admin', interruptor).canActivate(LISTAR_CLIENTES()), true, `admin con ${interruptor}`);
      assert.equal(await guardia(adminNegocio, 'user', interruptor).canActivate(LISTAR_CLIENTES()), true, `ADMIN con ${interruptor}`);
    }
  });
});

describe('K-16 · encendido: quién queda restringido', () => {
  it('owner y admin de plataforma sin MFA reciben 403 mfa_requerida fuera del perfil', async () => {
    const owner = await crearDePlataforma('owner', 'Dirección');
    const admin = await crearDePlataforma('admin', 'Sistemas');
    await assert.rejects(guardia(owner, 'owner', 'encendido').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
    await assert.rejects(guardia(admin, 'admin', 'encendido').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
  });

  it('los roles de negocio ADMIN, SUPERVISOR y AUDITORIA sin MFA quedan restringidos; ASESOR y RECEPCION no', async () => {
    for (const codigo of ['ADMIN', 'SUPERVISOR', 'AUDITORIA']) {
      const persona = await crearUsuario(pg, cuentaId, codigo, [codigo]);
      // AUDITORÍA no tiene Clientes desde la 080: se prueba con una ruta de su módulo.
      const ruta = codigo === 'AUDITORIA' ? peticionA(controladores.ControladorAuditoria.prototype.listar, controladores.ControladorAuditoria) : LISTAR_CLIENTES();
      await assert.rejects(
        guardia(persona, 'user', 'encendido').canActivate(ruta),
        ErrorMfaRequerida,
        `${codigo} sin MFA`,
      );
    }
    for (const codigo of ['ASESOR', 'RECEPCION']) {
      const persona = await crearUsuario(pg, cuentaId, codigo, [codigo]);
      assert.equal(await guardia(persona, 'user', 'encendido').canActivate(LISTAR_CLIENTES()), true, `${codigo} pasa`);
    }
  });

  it('con la MFA activa pasan; con la MFA pendiente (QR sin confirmar) siguen restringidos', async () => {
    const owner = await crearDePlataforma('owner', 'Dirección');
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);

    await ponerMfa(owner, 'pendiente');
    await ponerMfa(supervisora, 'pendiente');
    await assert.rejects(guardia(owner, 'owner', 'encendido').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
    await assert.rejects(guardia(supervisora, 'user', 'encendido').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);

    await ponerMfa(owner, 'activo');
    await ponerMfa(supervisora, 'activo');
    assert.equal(await guardia(owner, 'owner', 'encendido').canActivate(LISTAR_CLIENTES()), true);
    assert.equal(await guardia(supervisora, 'user', 'encendido').canActivate(LISTAR_CLIENTES()), true);
  });

  it('sin MFA, el perfil y el enrolamiento siguen abiertos (/sesion/yo, /sesion/perfil, /perfil, /perfil/contrasena, /mfa/*)', async () => {
    const owner = await crearDePlataforma('owner', 'Dirección');
    const auditora = await crearUsuario(pg, cuentaId, 'Auditoría', ['AUDITORIA']);
    for (const ruta of RUTAS_PERFIL_Y_MFA()) {
      assert.equal(await guardia(owner, 'owner', 'encendido').canActivate(ruta), true);
      assert.equal(await guardia(auditora, 'user', 'encendido').canActivate(ruta), true);
    }
  });

  it('una ruta sin permiso sigue dando 403 prohibido: la MFA no cambia qué permite cada rol', async () => {
    const auditora = await crearUsuario(pg, cuentaId, 'Auditoría', ['AUDITORIA']);
    const registrar = peticionA(ControladorClientes.prototype.registrarInteraccion, ControladorClientes, 'POST');
    await assert.rejects(guardia(auditora, 'user', 'encendido').canActivate(registrar), ErrorProhibido);
  });
});

describe('K-16 · encendido: barrido de todas las rutas de controladores.ts', () => {
  interface Ruta {
    nombre: string;
    clase: Function;
    manejador: Function;
    permiso: CodigoPermiso;
  }

  function rutas(): Ruta[] {
    const reflector = new Reflector();
    const lista: Ruta[] = [];
    for (const valor of Object.values(controladores)) {
      if (typeof valor !== 'function' || !valor.prototype) continue;
      for (const metodo of Object.getOwnPropertyNames(valor.prototype)) {
        if (metodo === 'constructor') continue;
        const manejador = valor.prototype[metodo];
        if (typeof manejador !== 'function') continue;
        const permiso = reflector.get<CodigoPermiso | undefined>(PERMISO, manejador);
        if (permiso) lista.push({ nombre: `${valor.name}.${metodo}`, clase: valor, manejador, permiso });
      }
    }
    return lista;
  }

  it('las rutas abiertas sin MFA son exactamente las del perfil y el enrolamiento', () => {
    const abiertas = rutas()
      .filter(ruta => PERMISOS_SIN_MFA.includes(ruta.permiso))
      .map(ruta => ruta.nombre)
      .sort();
    // Si alguien protege otra cosa con perfil:leer o perfil:editar, esta lista
    // cambia y la prueba obliga a decidir si debe quedar abierta sin MFA.
    // `ControladorConversaciones.estado` (080) solo dice la versión y la hora de la última sincronización con Chatwoot.
    assert.deepEqual(abiertas, [
      'ControladorConversaciones.estado',
      'ControladorMfa.confirmar',
      'ControladorMfa.desactivar',
      'ControladorMfa.estado',
      'ControladorMfa.iniciar',
      // códigos nuevos y olvidar los equipos recordados son de la propia persona, como activarla.
      'ControladorMfa.olvidarEquipos',
      'ControladorMfa.regenerarCodigos',
      'ControladorPerfil.actualizar',
      'ControladorPerfil.cambiarFoto',
      'ControladorPerfil.contrasena',
      'ControladorPerfil.obtener',
      'ControladorPerfil.quitarFoto',
      'ControladorSesion.perfil',
      'ControladorSesion.yo',
    ]);
  });

  it('el owner sin MFA no pasa ninguna otra ruta: cada una da mfa_requerida (o prohibido si el owner no tiene ese permiso, o no encontrado si la función no existe en la instalación)', async () => {
    const owner = await crearDePlataforma('owner', 'Dirección');
    let restringidas = 0;
    for (const ruta of rutas()) {
      const intento = guardia(owner, 'owner', 'encendido').canActivate(peticionA(ruta.manejador, ruta.clase, 'POST'));
      if (PERMISOS_SIN_MFA.includes(ruta.permiso)) {
        assert.equal(await intento, true, ruta.nombre);
        continue;
      }
      await assert.rejects(
        intento,
        (error: unknown) =>
          error instanceof ErrorMfaRequerida || error instanceof ErrorProhibido || error instanceof ErrorNoEncontrado,
        ruta.nombre,
      );
      restringidas += 1;
    }
    assert.ok(restringidas > 50, `rutas restringidas: ${restringidas}`);
  });
});

describe('K-16 · respuesta HTTP y estado que ve el panel', () => {
  it('el filtro de errores responde 403 con código mfa_requerida y el mensaje para la persona', () => {
    let estado = 0;
    let cuerpo: Record<string, unknown> = {};
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({
          status(codigo: number) {
            estado = codigo;
            return { json: (valor: Record<string, unknown>) => void (cuerpo = valor) };
          },
        }),
        getRequest: () => ({ solicitudId: 'sol-1' }),
      }),
    };
    new FiltroErrores().catch(new ErrorMfaRequerida(), host as never);
    assert.equal(estado, 403);
    assert.equal(cuerpo.codigo, 'mfa_requerida');
    assert.match(String(cuerpo.mensaje), /código de seguridad/);
    assert.equal(cuerpo.solicitudId, 'sol-1');
  });

  it('GET /mfa dice accesoRestringido solo con el interruptor encendido, el rol obligado y la MFA sin activar', async () => {
    const db = baseConTransaccion(pg);
    const casos = new CasosMfa(db as never, cifradorTransparente as never, new Auditor(db as never));
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const ctxSupervisora = contextoDe(cuentaId, supervisora);
    const ctxAsesora = contextoDe(cuentaId, asesora);

    delete process.env[VARIABLE_MFA_OBLIGATORIA];
    assert.equal((await casos.estado(ctxSupervisora)).accesoRestringido, false, 'apagado');

    process.env[VARIABLE_MFA_OBLIGATORIA] = 'encendido';
    const restringida = await casos.estado(ctxSupervisora);
    assert.equal(restringida.obligatorio, true);
    assert.equal(restringida.accesoRestringido, true);
    assert.equal((await casos.estado(ctxAsesora)).accesoRestringido, false, 'ASESOR no está obligada');

    await ponerMfa(supervisora, 'activo');
    assert.equal((await casos.estado(ctxSupervisora)).accesoRestringido, false, 'con MFA activa');
  });

  it('mfaObligatoriaPendiente: una sola consulta que combina rol de plataforma, roles de negocio y estado de la MFA', async () => {
    const db = comoBaseDatos(pg);
    const admin = await crearDePlataforma('admin', 'Sistemas');
    const profesional = await crearUsuario(pg, cuentaId, 'Profesional', ['PROFESIONAL']);
    assert.equal(await mfaObligatoriaPendiente(db as never, admin, 'admin'), true);
    assert.equal(await mfaObligatoriaPendiente(db as never, profesional, 'user'), false);
    await ponerMfa(admin, 'activo');
    assert.equal(await mfaObligatoriaPendiente(db as never, admin, 'admin'), false);
  });
});

describe('CRM_MFA_OBLIGATORIA_DESDE: encenderla  con un solo cambio', () => {
  it('la fecha vale desde las 00:00 del negocio (05:00 UTC) de ese día; fechas que no existen o mal escritas no programan nada', () => {
    assert.equal(fechaMfaObligatoria('2026-11-24')?.instante.toISOString(), '2026-11-24T05:00:00.000Z');
    assert.equal(fechaMfaObligatoria(' 2026-11-24 ')?.dia, '2026-11-24');
    for (const mala of [undefined, '', '24-11-2026', '2026-11-31', '2026-02-30', '2026-1-4', 'mañana', '2026-11-24T00:00']) {
      assert.equal(fechaMfaObligatoria(mala), null, String(mala));
    }
  });

  it('antes de la fecha no se exige; desde el primer instante del día, sí; «encendido» la exige sin fecha', () => {
    const regla = reglaMfaObligatoria({ CRM_MFA_OBLIGATORIA_DESDE: '2026-11-24' });
    assert.equal(mfaObligatoriaVigente(regla, new Date('2026-11-24T04:59:59.999Z')), false, '23:59:59  en la zona del negocio');
    assert.equal(mfaObligatoriaVigente(regla, new Date('2026-11-24T05:00:00.000Z')), true, '00:00  en la zona del negocio');
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA: 'apagado', CRM_MFA_OBLIGATORIA_DESDE: '2026-11-24' }, new Date('2026-11-25T00:00:00Z')), true, 'la fecha manda aunque el .env diga «apagado» (el valor de crm.env.example)');
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA: 'encendido' }, new Date('2000-01-01T00:00:00Z')), true);
    assert.equal(mfaObligatoriaEncendida({ CRM_MFA_OBLIGATORIA_DESDE: 'no-es-fecha' }, new Date('2999-01-01T00:00:00Z')), false);
  });

  it('la guardia real: con la fecha ya pasada restringe a owner y ADMIN sin MFA; con la fecha futura los deja pasar', async () => {
    const owner = await crearDePlataforma('owner', 'Dirección');
    const adminNegocio = await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']);
    await assert.rejects(guardia(owner, 'owner', 'apagado', '2020-01-01').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
    await assert.rejects(guardia(adminNegocio, 'user', undefined, '2020-01-01').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
    assert.equal(await guardia(owner, 'owner', 'apagado', '2999-01-01').canActivate(LISTAR_CLIENTES()), true);
    assert.equal(await guardia(adminNegocio, 'user', undefined, '2999-01-01').canActivate(LISTAR_CLIENTES()), true);
    await ponerMfa(adminNegocio, 'activo');
    assert.equal(await guardia(adminNegocio, 'user', undefined, '2020-01-01').canActivate(LISTAR_CLIENTES()), true, 'con MFA activa pasa');
  });

  it('GET /mfa: exigidaDesde solo mientras la fecha no llega; después, accesoRestringido', async () => {
    const db = baseConTransaccion(pg);
    const casos = new CasosMfa(db as never, cifradorTransparente as never, new Auditor(db as never));
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    const ctx = contextoDe(cuentaId, supervisora);

    delete process.env[VARIABLE_MFA_OBLIGATORIA];
    delete process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];
    assert.equal((await casos.estado(ctx)).exigidaDesde, null, 'sin fecha');

    process.env[VARIABLE_MFA_OBLIGATORIA_DESDE] = '2999-01-01';
    const antes = await casos.estado(ctx);
    assert.equal(antes.exigidaDesde, '2999-01-01');
    assert.equal(antes.accesoRestringido, false);

    process.env[VARIABLE_MFA_OBLIGATORIA_DESDE] = '2020-01-01';
    const despues = await casos.estado(ctx);
    assert.equal(despues.exigidaDesde, null);
    assert.equal(despues.accesoRestringido, true);
  });
});
