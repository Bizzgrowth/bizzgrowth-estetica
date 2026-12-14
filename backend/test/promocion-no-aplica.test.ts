import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  IA_POR_DEFECTO,
  RUTA_PROMOCION_NO_APLICA_AGENTE,
  notaPromocionNoAplicaValida,
  porQueNoLeAplica,
  promocionEnLaNota,
  promocionQueNombra,
  rellenarPlantillaIa,
  validarSeccionIa,
} from '../../contratos/src/index';
import { CasosPromociones } from '../src/modulos/promociones/casos-promociones';
import { ControladorPromocionesAgenteInterno } from '../src/modulos/promociones/controlador-promociones';
import { Auditor } from '../src/nucleo/auditor';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { baseConTransaccion, contextoDe, crearCuenta, crearLead, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { codigosDePrueba } from './apoyo-promociones-codigo';

/**
 * Pidió una promoción que no le aplica: el CRM busca en Promociones cuál nombró y dice por qué no le aplica (con la misma
 * regla de siempre, `elegibilidadPromocion`), para la nota del equipo. La plantilla de la nota la edita el negocio en
 * «Inteligencia artificial › Comportamiento» y lleva `{promocion}` y `{porque}`. Datos inventados.
 */

describe('contrato: cuál nombró y por qué no le aplica', () => {
  const candidatas = [
    { id: 'plan', servicios: ['Servicio de ejemplo'], categorias: [], descripcion: 'Plan al 30 % para clientes.' },
    { id: 'avanzado', servicios: ['Servicio avanzado'], categorias: [], descripcion: 'Temporada Alta: avanzado al 40 % en axilas.' },
    { id: 'faciales', servicios: ['Limpieza general', 'Servicio H'], categorias: ['Faciales'], descripcion: 'Faciales al 15 %.' },
  ];

  it('gana la que nombra su servicio o su categoría; una palabra suelta de la descripción no basta; sin tildes ni mayúsculas', () => {
    assert.equal(promocionQueNombra('quiero la promo de servicio AVANZADO', candidatas)?.id, 'avanzado');
    assert.equal(promocionQueNombra('la de la oferta, el servicio al 30', candidatas)?.id, 'plan');
    assert.equal(promocionQueNombra('hay algo en faciales?', candidatas)?.id, 'faciales');
    assert.equal(promocionQueNombra('lo de temporada alta en axilas', candidatas)?.id, 'avanzado', 'dos palabras de la descripción');
    assert.equal(promocionQueNombra('lo de black', candidatas), null, 'una sola palabra de la descripción');
    assert.equal(promocionQueNombra('hola, ¿tienen promociones o descuentos?', candidatas), null, 'solo palabras vacías');
  });

  it('el porqué, en palabras del negocio y sin fechas (la nota las taparía)', () => {
    const p = { publico: 'clientes', alcance: 'servicio' } as const;
    assert.equal(porQueNoLeAplica('publico', p), 'es solo para clientes y ella no está registrada en Clientes');
    assert.equal(porQueNoLeAplica('publico', { ...p, publico: 'nuevos' }), 'es solo para personas nuevas y ella ya está registrada en Clientes');
    assert.equal(porQueNoLeAplica('apagada', p), 'está apagada en Promociones');
    assert.match(porQueNoLeAplica('sin_servicios', { ...p, alcance: 'categorias' }), /ninguno de sus servicios/);
    for (const m of ['programada', 'terminada'] as const) assert.doesNotMatch(porQueNoLeAplica(m, p), /\d/);
    assert.equal(promocionEnLaNota('Plan [30 %] «para» clientes.', 'Servicio de ejemplo'), '«Plan (30 %) "para" clientes.» (Servicio de ejemplo)');
    assert.ok(promocionEnLaNota('x'.repeat(200), 'Todo el catálogo').length < 120);
  });

  it('la plantilla: la de siempre se arma bien; la del negocio tiene que llevar {promocion} y {porque} y ningún otro', () => {
    const d = IA_POR_DEFECTO.comportamiento.notaPromocionNoAplica;
    assert.equal(
      rellenarPlantillaIa(d, { promocion: '«Plan al 30 %» (Servicio de ejemplo)', porque: 'es solo para clientes y ella no está registrada en Clientes' }),
      'Pidió la promoción «Plan al 30 %» (Servicio de ejemplo), que no le aplica porque es solo para clientes y ella no está registrada en Clientes. No se le negó ni se le confirmó: revisa con ella las condiciones.',
    );
    assert.deepEqual(validarSeccionIa('comportamiento', { ...IA_POR_DEFECTO.comportamiento }).detalles, []);
    const campos = (v: Record<string, unknown>) => validarSeccionIa('comportamiento', v).detalles.map(x => x.campo);
    assert.deepEqual(campos({ notaPromocionNoAplica: 'Pidió {promocion} y no le aplica porque {porque}.' }), []);
    assert.deepEqual(campos({ notaPromocionNoAplica: 'Pidió {promocion}, revisar con ella por favor.' }), ['notaPromocionNoAplica'], 'sin {porque}');
    assert.deepEqual(campos({ notaPromocionNoAplica: 'Pidió {promocion} porque {porque}, {nombre}.' }), ['notaPromocionNoAplica'], 'un marcador que no existe');
    assert.equal(validarSeccionIa('comportamiento', {}).valor!.notaPromocionNoAplica, undefined, 'sin valor, el campo no va (vale la de siempre)');
    assert.equal(notaPromocionNoAplicaValida(d), true);
  });
});

describe('casos: POST interno/agente/promociones/no-aplica', () => {
  let pg: PGlite;
  let casos: CasosPromociones;
  let cuentaId: string;
  let adminId: string;
  const proc: Record<string, string> = {};
  const persona = { cliente: '', lead: '' };
  const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Gestión de prueba');
  const promo = (extra: Record<string, unknown>) => ({ servicioId: proc['plan'], inicio: '2026-11-18', fin: '2026-11-30', descripcion: 'Promoción de prueba suficiente.', habilitada: true, ...extra });

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    adminId = await crearUsuario(pg, cuentaId, 'Gestión de prueba', ['ADMIN']);
    proc['plan'] = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
    proc['avanzado'] = await crearServicio(pg, cuentaId, 'Servicio avanzado');
    proc['masaje'] = await crearServicio(pg, cuentaId, 'Masaje reductor');
    proc['peeling'] = await crearServicio(pg, cuentaId, 'Servicio H químico');
    persona.cliente = await crearCliente(pg, cuentaId);
    persona.lead = await crearLead(pg, cuentaId);
    const b = baseConTransaccion(pg);
    casos = new CasosPromociones(b as never, new Auditor(b as never), codigosDePrueba.cifrador, codigosDePrueba.sellador, { agenteTokenServicio: null });
    casos.reloj = () => new Date('2026-11-22T15:00:00Z');
    await casos.crear(ctx(), promo({ descripcion: 'Solo clientes: plan al 30 %.', publico: 'clientes' }));
    await casos.crear(ctx(), promo({ descripcion: 'Temporada Alta: servicio avanzado al 40 %, código TEMPORADA40.', servicioId: proc['avanzado'], inicio: '2026-11-01', fin: '2026-11-15' }));
    await casos.crear(ctx(), promo({ descripcion: 'Diciembre: masaje reductor al 20 %.', servicioId: proc['masaje'], inicio: '2026-12-01', fin: '2026-12-31' }));
    await casos.crear(ctx(), promo({ descripcion: 'Servicio H apagado por ahora.', servicioId: proc['peeling'], habilitada: false }));
  });
  after(async () => pg?.close());

  const lead = () => ({ tipo: 'lead', id: persona.lead });

  it('la de clientes a quien no lo es: cuál y por qué; al cliente, le aplica', async () => {
    const r = await casos.porQueNoAplica(cuentaId, { pedida: 'quiero la del servicio de ejemplo para clientes', persona: lead() });
    assert.deepEqual(r, { resultado: 'no_aplica', promocion: '«Solo clientes: plan al 30 %.» (Servicio de ejemplo)', motivo: 'publico', porque: 'es solo para clientes y ella no está registrada en Clientes' });
    const sinPersona = await casos.porQueNoAplica(cuentaId, { pedida: 'quiero la del servicio de ejemplo para clientes' });
    assert.equal(sinPersona.resultado === 'no_aplica' && sinPersona.motivo, 'publico', 'sin persona: alguien que no está en Clientes');
    assert.deepEqual(await casos.porQueNoAplica(cuentaId, { pedida: 'la del servicio de ejemplo', persona: { tipo: 'cliente', id: persona.cliente } }), { resultado: 'le_aplica' });
  });

  it('terminada, programada y apagada; el código de la descripción no sale', async () => {
    const avanzado = await casos.porQueNoAplica(cuentaId, { pedida: 'la promo de servicio avanzado del temporada alta', persona: lead() });
    assert.equal(avanzado.resultado === 'no_aplica' && avanzado.motivo, 'terminada');
    assert.doesNotMatch(JSON.stringify(avanzado), /TEMPORADA40/i);
    const masaje = await casos.porQueNoAplica(cuentaId, { pedida: 'el masaje reductor en descuento', persona: lead() });
    assert.equal(masaje.resultado === 'no_aplica' && masaje.motivo, 'programada');
    const peeling = await casos.porQueNoAplica(cuentaId, { pedida: 'y lo del peeling químico?', persona: lead() });
    assert.equal(peeling.resultado === 'no_aplica' && peeling.motivo, 'apagada');
  });

  it('lo que no nombra ninguna, «ninguna»; sin lo que pidió, error; una terminada hace más de 60 días ya no se busca', async () => {
    assert.deepEqual(await casos.porQueNoAplica(cuentaId, { pedida: 'hola, ¿tienen promociones?', persona: lead() }), { resultado: 'ninguna' });
    await assert.rejects(casos.porQueNoAplica(cuentaId, { pedida: '   ' }), /Falta lo que pidió/);
    casos.reloj = () => new Date('2027-02-20T15:00:00Z');
    try {
      assert.deepEqual(await casos.porQueNoAplica(cuentaId, { pedida: 'la de servicio avanzado', persona: lead() }), { resultado: 'ninguna' });
    } finally {
      casos.reloj = () => new Date('2026-11-22T15:00:00Z');
    }
  });

  it('la ruta es del agente: POST con el token de servicio, como las demás de interno/agente', () => {
    assert.equal(RUTA_PROMOCION_NO_APLICA_AGENTE, 'promociones/no-aplica');
    assert.equal(Reflect.getMetadata('path', ControladorPromocionesAgenteInterno.prototype.noAplica), RUTA_PROMOCION_NO_APLICA_AGENTE);
    assert.equal(Reflect.getMetadata('method', ControladorPromocionesAgenteInterno.prototype.noAplica), 1, 'POST');
    assert.deepEqual(Reflect.getMetadata('__guards__', ControladorPromocionesAgenteInterno), [GuardiaServicio]);
  });
});
