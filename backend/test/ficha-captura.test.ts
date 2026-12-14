import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosFichaIa, formaCampoNuevo, partirApellidos } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { Auditor } from '../src/nucleo/auditor';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, crearCuenta, crearLead, crearServicio } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (conversaciones 5290 y 5304 de producción): lo que la IA pone en la ficha del cliente pasa a la
 * ficha del lead del CRM (nombres, apellidos, documento, fecha de nacimiento, correo, celular, dirección y el servicio
 * de interés enlazado al catálogo), queda marcado como de la IA (fila de la ficha del agente con su fuente y la auditoría)
 * y NO pisa lo que una persona del equipo cambió a mano. PostgreSQL de verdad (PGlite); datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let fichas: CasosFichaIa;
let plan: string;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300000);
  const db = baseConTransaccion(pg);
  fichas = new CasosFichaIa(db as never, cifradorTransparente as never, new Auditor(db as never));
  plan = await crearServicio(pg, cuentaId, 'Servicio de ejemplo inventada');
  await crearServicio(pg, cuentaId, 'Servicio D inventado');
});

after(async () => {
  await pg?.close();
});

const campo = (campo: string, valor: string | null, fuente: 'cliente' | 'agente' = 'cliente') => ({ campo, valor, fuente, chatwootConversacionId: '5290', chatwootMensajeId: '1', turnoId: null });

async function lead(id: string) {
  return (
    await pg.query<Record<string, string | null>>(
      `SELECT nombre_cifrado, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, tipo_documento, documento_cifrado,
              to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fecha_nacimiento, email_cifrado, direccion_cifrado, celular_contacto_cifrado, servicio_interes_id
         FROM leads WHERE id = $1`,
      [id],
    )
  ).rows[0]!;
}

describe('la ficha que llena la IA pasa al lead del CRM', () => {
  it('el «formulario lleno»: cada dato a su columna del lead; la ciudad, solo en la ficha; el servicio, enlazado al catálogo', async () => {
    const id = await crearLead(pg, cuentaId);
    const r = await fichas.actualizar(cuentaId, {
      persona: { tipo: 'lead', id },
      campos: [
        campo('nombres', 'Ana Inventada'),
        campo('apellidos', 'Prueba Ficticia'),
        campo('tipoDocumento', 'CC'),
        campo('numeroDocumento', '52987123'),
        campo('fechaNacimiento', '1990-03-12'),
        campo('edad', '36'),
        campo('correo', 'Ana.Inventada@Ejemplo.test'),
        campo('celular', '+57 300 123 4567'),
        campo('ciudad', 'zona del negocio'),
        campo('direccion', 'Calle 1 # 2-3 apto 4'),
        campo('servicioInteres', 'servicio de ejemplo inventada', 'agente'),
      ],
    });
    assert.deepEqual(r.rechazados, []);
    const fila = await lead(id);
    assert.equal(fila.nombre_cifrado, 'Lead Prueba', 'el nombre del perfil de WhatsApp no se toca');
    assert.equal(fila.nombres_cifrado, 'Ana Inventada');
    assert.equal(fila.primer_apellido_cifrado, 'Prueba');
    assert.equal(fila.segundo_apellido_cifrado, 'Ficticia');
    assert.equal(fila.tipo_documento, 'CC');
    assert.equal(fila.documento_cifrado, '52987123');
    assert.equal(fila.fecha_nacimiento, '1990-03-12');
    assert.equal(fila.email_cifrado, 'ana.inventada@ejemplo.test');
    assert.equal(fila.celular_contacto_cifrado, '3001234567');
    assert.equal(fila.direccion_cifrado, 'Calle 1 # 2-3 apto 4');
    assert.equal(fila.servicio_interes_id, plan);
    // La ficha del agente guarda todo, con su fuente (lo llenó la IA: «cliente» lo dijo ella, «agente» lo identificó la IA).
    assert.equal(r.campos['ciudad']?.valor, 'zona del negocio');
    assert.equal(r.campos['ciudad']?.fuente, 'cliente');
    assert.equal(r.campos['servicioInteres']?.fuente, 'agente');
    const [auditoria] = (await auditoriaDe(pg, 'ficha_ia_actualizada')).filter(a => a.recurso_id === id);
    assert.deepEqual(
      [...auditoria!.despues.enLead].sort(),
      ['apellidos', 'celular', 'correo', 'direccion', 'fechaNacimiento', 'nombres', 'numeroDocumento', 'servicioInteres', 'tipoDocumento'].sort(),
    );
    assert.equal(auditoria!.despues.protegidos, undefined);
    assert.ok(!JSON.stringify(auditoria!.despues).includes('Inventada'), 'la auditoría no lleva valores');
  });

  it('no pisa lo que una asesora cambió a mano; lo que solo escribió la IA sí se corrige', async () => {
    const id = await crearLead(pg, cuentaId);
    await fichas.actualizar(cuentaId, { persona: { tipo: 'lead', id }, campos: [campo('nombres', 'Ana'), campo('apellidos', 'Prueba'), campo('correo', 'ana@ejemplo.test')] });
    // La asesora corrige el nombre y el servicio en el CRM.
    const bio = (await pg.query<{ id: string }>(`SELECT id FROM servicios WHERE nombre = 'Servicio D inventado'`)).rows[0]!.id;
    await pg.query(`UPDATE leads SET nombres_cifrado = 'Ana María', servicio_interes_id = $2 WHERE id = $1`, [id, bio]);
    await fichas.actualizar(cuentaId, {
      persona: { tipo: 'lead', id },
      campos: [campo('nombres', 'Anita'), campo('apellidos', 'Prueba Ficticia'), campo('correo', 'ana2@ejemplo.test'), campo('servicioInteres', 'Servicio de ejemplo inventada', 'agente')],
    });
    const fila = await lead(id);
    assert.equal(fila.nombres_cifrado, 'Ana María', 'lo de la asesora se queda');
    assert.equal(fila.servicio_interes_id, bio, 'el servicio que puso la asesora se queda');
    assert.equal(fila.primer_apellido_cifrado, 'Prueba', 'lo que solo escribió la IA se corrige');
    assert.equal(fila.segundo_apellido_cifrado, 'Ficticia');
    assert.equal(fila.email_cifrado, 'ana2@ejemplo.test');
    const auditorias = (await auditoriaDe(pg, 'ficha_ia_actualizada')).filter(a => a.recurso_id === id);
    assert.deepEqual([...auditorias.at(-1)!.despues.protegidos].sort(), ['nombres', 'servicioInteres']);
  });

  it('el documento va en pareja: si una persona cambió el número, la IA no toca ni el tipo ni el número', async () => {
    const id = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET documento_cifrado = '1032456789' WHERE id = $1`, [id]);
    await fichas.actualizar(cuentaId, { persona: { tipo: 'lead', id }, campos: [campo('tipoDocumento', 'CE'), campo('numeroDocumento', '987654')] });
    const fila = await lead(id);
    assert.equal(fila.tipo_documento, null);
    assert.equal(fila.documento_cifrado, '1032456789');
  });

  it('un servicio sin coincidencia exacta en el catálogo no se enlaza (no se adivina)', async () => {
    const id = await crearLead(pg, cuentaId);
    await fichas.actualizar(cuentaId, { persona: { tipo: 'lead', id }, campos: [campo('servicioInteres', 'líneas de expresión', 'agente')] });
    assert.equal((await lead(id)).servicio_interes_id, null);
  });

  it('el correo, el celular y la fecha de nacimiento con forma exacta; lo que no la tiene se rechaza y no llega al lead', async () => {
    const id = await crearLead(pg, cuentaId);
    const r = await fichas.actualizar(cuentaId, {
      persona: { tipo: 'lead', id },
      campos: [campo('correo', 'ana arroba ejemplo'), campo('celular', '12345'), campo('fechaNacimiento', '2999-01-01')],
    });
    assert.deepEqual(r.rechazados.map(x => x.campo).sort(), ['celular', 'correo', 'fechaNacimiento']);
    const fila = await lead(id);
    assert.equal(fila.email_cifrado, null);
    assert.equal(fila.celular_contacto_cifrado, null);
    assert.equal(fila.fecha_nacimiento, null);
  });

  it('formas puras: apellidos con partículas y formas de los campos nuevos', () => {
    assert.deepEqual(partirApellidos('de la Hoz Pérez'), ['de la Hoz', 'Pérez']);
    assert.deepEqual(partirApellidos('Gómez'), ['Gómez', null]);
    assert.deepEqual(partirApellidos('Gómez del Valle'), ['Gómez', 'del Valle']);
    assert.deepEqual(formaCampoNuevo('celular', '300-123-4567', '2026-11-24'), { valor: '3001234567' });
    assert.deepEqual(formaCampoNuevo('ciudad', 'Cali', '2026-11-24'), null);
    assert.ok('error' in formaCampoNuevo('fechaNacimiento', '1890-01-01', '2026-11-24')!);
  });
});
