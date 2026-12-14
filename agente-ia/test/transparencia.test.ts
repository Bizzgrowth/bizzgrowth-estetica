/**
 *: la configuración corta con su
 * versión y su ETag, «Qué ve el agente» con el borrador y «Probar» sin efectos reales. Con dobles, sin el modelo real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CerebroHerramientas } from '../src/cerebro/cerebro';
import { MemoriaEstadoCerebro, MemoriaMensajesCerebro } from '../src/cerebro/estado';
import { ConocimientoDelCrm } from '../src/cerebro/catalogo';
import { conocimientoSembrado } from './apoyo-crm-sembrado';
import { MemoriaHistorial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { CONFIGURACION_IA_POR_DEFECTO, ConfiguracionIaEnCaliente, indicacionesDelNegocio, leerConfiguracionIa, versionIaDelContexto } from '../src/nucleo/config-ia';
import { armarVistaPrevia, crmDePrueba, ProbadorIa, validarPeticionProbar } from '../src/transparencia/ia-interno';
import { AHORA, crmFalso, herramienta, modeloGuion, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', ...extra }));
const configCrm = (version: number, identidad: string | null = null) => ({
  version,
  estado: 'publicada',
  actualizadoEn: null,
  comportamiento: { tono: null, identidad, asesorar: null, agendar: null, nuncaHacer: null },
  horarios: { zonaHoraria: 'America/Bogota', laboral: [], festivos: [], festivosConocidosHasta: null, rafagaEsperaS: 6, atencionAgente: null },
  asesoria: { precioCop: 300000, condiciones: null, mediosPago: null, estado: 'vigente' },
  voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null },
  datosPersonales: { plazoRespuestaDiasHabiles: 15 },
  datosParaAgendar: { campos: [], sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  herramientas: { servicios: [{ clave: 'comprobante-pago', nombre: 'Comprobante de pago' }, { clave: 'cumpleanos', nombre: 'Cumpleaños' }], reglasActivas: 4, conocimientoVigente: 10, catalogoActivos: 40, profesionales: 3 },
});

describe('configuración del módulo IA en caliente', () => {
  it('lo que falta o no vale queda por defecto (con un aviso); lo que vale se usa', () => {
    const avisos: string[] = [];
    // Sin nada publicado, todo queda por defecto (cada campo null o vacío: el agente usa los suyos).
    const vacia = leerConfiguracionIa(null);
    assert.equal(vacia.version, CONFIGURACION_IA_POR_DEFECTO.version);
    // R17 (081): también los textos de negocio que estaban en el código, null = el de IA_POR_DEFECTO.
    assert.deepEqual(vacia.comportamiento, {
      tono: null,
      identidad: null,
      asesorar: null,
      agendar: null,
      nuncaHacer: null,
      presentarOpciones: null,
      precioServicio: null,
      insistePrecio: null,
      motivosTraspaso: null,
      alPasarAPersona: null,
      trasTraspaso: null,
      alVolverDePersona: null,
      // «Si pide una promoción que no está vigente».
      promocionNoVigente: null,
      // La nota interna si pide una promoción que no le aplica.
      notaPromocionNoAplica: null,
      // el nombre de la asistente (sin él, sin nombre propio).
      nombreAsistente: null,
    });
    assert.deepEqual([vacia.servicios, vacia.horarioLaboral, vacia.datosParaAgendar], [[], [], []]);
    assert.equal(vacia.asesoria?.precioCop, null);
    const c = leerConfiguracionIa({ ...configCrm(3, '  Somos cálidas y cercanas.  '), horarios: { rafagaEsperaS: 500 } }, (a) => avisos.push(a));
    assert.equal(c.version, 3);
    assert.equal(c.rafagaEsperaS, null);
    assert.equal(c.comportamiento.identidad, 'Somos cálidas y cercanas.');
    assert.equal(c.plazoRespuestaDiasHabiles, 15);
    assert.equal(avisos.length, 1);
    assert.match(indicacionesDelNegocio(c.comportamiento)!, /Identidad y tono: Somos cálidas/);
    assert.equal(versionIaDelContexto({ ia: { version: 3, actualizadoEn: null } }), 3);
    assert.equal(versionIaDelContexto({}), null);
  });

  it('se relee solo cuando cambia la versión; con 304 o el CRM caído sigue la última', async () => {
    const pedidos: (string | null)[] = [];
    let respuesta: 'ok' | '304' | 'caido' = 'ok';
    let version = 1;
    const fuente = {
      async configuracionIa(_estado: 'publicada' | 'borrador', etag: string | null) {
        pedidos.push(etag);
        if (respuesta === 'caido') throw new Error('crm caído');
        if (respuesta === '304') return { estado: 304 as const };
        return { estado: 200 as const, cuerpo: configCrm(version, `v${version}`), etag: `"ia-${version}"` };
      },
    };
    const c = new ConfiguracionIaEnCaliente(fuente);
    assert.equal((await c.paraLaVersion(1)).comportamiento.identidad, 'v1');
    await c.paraLaVersion(1);
    assert.equal(pedidos.length, 1, 'la misma versión no se vuelve a pedir');
    version = 2;
    assert.equal((await c.paraLaVersion(2)).comportamiento.identidad, 'v2');
    assert.equal(pedidos[1], '"ia-1"', 'pide con If-None-Match');
    respuesta = 'caido';
    assert.equal((await c.paraLaVersion(3)).comportamiento.identidad, 'v2', 'con el CRM caído, la última válida');
    assert.equal((await new ConfiguracionIaEnCaliente(null).paraLaVersion(5)).version, 0, 'sin CRM: los valores por defecto');
  });
});

describe('«Qué ve el agente» y «Probar»', () => {
  it('la vista previa trae las instrucciones con las del negocio (borrador), las herramientas y el calendario, sin datos de nadie', async () => {
    const config = leerConfiguracionIa({ ...configCrm(4, 'Habla como asesora experta del negocio.'), estado: 'borrador' });
    const v = await armarVistaPrevia({ config, costoAsesoriaCop: 300_000, rafagaEsperaS: 8, ejemplo: 'Hola, soy Ana Pérez, ¿cuánto vale el plan premium?', conocimiento: new ConocimientoDelCrm(conocimientoSembrado()), ahora: AHORA });
    assert.equal(v.estado, 'borrador');
    assert.match(v.instrucciones, /Habla como asesora experta/);
    assert.match(v.instrucciones, /Respuesta final: SOLO un JSON/);
    assert.ok(v.herramientas.some((h) => h.nombre === 'ver_horarios'));
    assert.ok(v.reglas.some((r) => r.origen === 'negocio'));
    assert.deepEqual(v.servicios.map((p) => p.origen), ['por_defecto', 'negocio']);
    assert.equal(v.horarios.rafagaEsperaS, 6);
    assert.ok(!JSON.stringify(v.mensajes).includes('Ana Pérez'), 'el ejemplo va seudonimizado');
  });

  it('valida la petición de «Probar»', () => {
    assert.throws(() => validarPeticionProbar({ sesionId: 'x', mensaje: 'hola' }));
    assert.throws(() => validarPeticionProbar({ sesionId: 'sesion-12345', mensaje: '' }));
    assert.deepEqual(validarPeticionProbar({ sesionId: 'sesion-12345', mensaje: ' hola ', estado: 'borrador' }), { sesionId: 'sesion-12345', estado: 'borrador', mensaje: 'hola', reiniciar: false });
  });
});
