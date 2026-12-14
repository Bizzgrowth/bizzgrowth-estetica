import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IA_POR_DEFECTO } from '../src/comun/contratos';
import { ConfiguracionIaEnCaliente } from '../src/nucleo/config-ia';
import { reiniciarOperacionNegocio } from '../src/nucleo/operacion-negocio';
import { conTextosDelAgente, mensajeFijo, reiniciarTextosDelAgente, textosDelAgente, textosDelAgenteDe, TEXTOS_AGENTE_POR_DEFECTO } from '../src/nucleo/textos-agente';
import { TEXTO_ACUSE_TRASPASO, textoAcuseTraspaso } from '../src/turnos/acuse-traspaso';
import { TEXTO_GRACIAS_FOTO, textoGraciasAdjunto } from '../src/turnos/decidir';
import { TEXTO_GRACIAS_DOCUMENTO, TEXTO_REENVIAR_ARCHIVO, TEXTOS_GRACIAS_COMPROBANTE } from '../src/turnos/fotos';
import { TEXTO_SIN_EL_ANUNCIO, TEXTO_SIN_EL_ANUNCIO_SIN_NOTA } from '../src/turnos/sin-anunciar';
import { TEXTO_CITA_YA_CONFIRMADA, TEXTO_DATOS_RECIBIDOS, TEXTO_QUE_TRATAMIENTO, pideDatosParaAgendar } from '../src/llm/agente-llm';
import { REGLA_6_CORTA, regla6Corta } from '../src/llm/contexto-modular';
import { limiteDeLargo, LIMITE_INFORMACION, LIMITE_MENSAJE, LIMITE_PRIMER_MENSAJE } from '../src/turnos/naturalidad';
import { explicarFaltantes, faltantesParaElla, NOTA_ELIGE_ELLA, notaEligeElla } from '../src/cerebro/politica-datos';

/**
 * Lo que el agente tenía escrito en su código (mensajes fijos, cómo pide cada dato, la nota de cuando ella no eligió el
 * servicio, la regla 6 del modo de respaldo, los largos y la cadencia de la oferta, el conteo del precio insistente) se
 * lee del CRM en caliente: sin CRM, lo de siempre letra por letra; con una versión publicada, lo publicado; si el CRM se cae,
 * la última leída; «Probar» con el borrador no toca lo publicado; y lo que es protección (no anunciar el traspaso, los
 * marcadores del cupo) no se puede quitar desde el CRM.
 */

/** Una versión publicada con estos campos (el resto, como lo manda un CRM sin nada editado). */
const publicada = (version: number, extra: { comportamiento?: Record<string, unknown>; mensajesFijos?: Record<string, unknown> }) => ({
  version,
  estado: 'publicada',
  actualizadoEn: null,
  comportamiento: { tono: null, identidad: null, asesorar: null, agendar: null, nuncaHacer: null, ...(extra.comportamiento ?? {}) },
  horarios: { zonaHoraria: 'America/Bogota', laboral: [], festivos: [], festivosConocidosHasta: null, rafagaEsperaS: null, atencionAgente: null },
  asesoria: { precioCop: null, condiciones: null, mediosPago: null, estado: 'vigente' },
  voz: { leerFotos: null, transcripcion: null, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null },
  datosPersonales: { plazoRespuestaDiasHabiles: null },
  datosParaAgendar: { campos: [], sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  herramientas: { servicios: [], reglasActivas: 0, conocimientoVigente: 0, catalogoActivos: 0, profesionales: 0 },
  ...(extra.mensajesFijos ? { mensajesFijos: extra.mensajesFijos } : {}),
});

/** Un CRM que responde la versión dada, o falla si `caido`. */
function crm(cuerpo: () => unknown, caido: { ahora: boolean } = { ahora: false }) {
  return {
    configuracionIa: async () => {
      if (caido.ahora) throw new Error('sin conexión');
      return { estado: 200 as const, cuerpo: cuerpo(), etag: null };
    },
  };
}

const DE_LA_NEGOCIO = {
  comportamiento: {
    eligeServicio: 'Nunca elijas por ella: muéstrale las opciones del catálogo y que ella diga cuál quiere.',
    reglaAgendarCorta: 'la agenda la lleva el sistema; si quiere agendar, anotar_para_equipo con motivo «agendar».',
    ofertaCadaMensajes: 6,
    largoMensaje: 280,
    largoPrimerMensaje: 400,
    largoInformacion: 700,
    precioOfreceAsesoraEn: 3,
    precioPasaEn: 5,
  },
  mensajesFijos: {
    acuseTraspaso: 'Te leemos 🌸',
    graciasFoto: '¡Qué buena foto, gracias! 🌸',
    graciasComprobante: ['¡Gracias! Ya lo estamos revisando 🌸'],
    sinElAnuncio: 'Perfecto, quedó anotado 🌸',
    datosRecibidos: '¡Gracias! Ya quedaron tus datos.',
    cupoApartado: 'Listo, te guardé {cuando}; falta que el negocio lo confirme',
    pedirDatos: { edad: { tu: 'cuántos años tienes', modelo: 'su edad (un número)' } },
  },
};

describe('Mensajes fijos y límites de la conversación, desde el CRM', () => {
  afterEach(() => {
    reiniciarTextosDelAgente();
    reiniciarOperacionNegocio();
  });

  it('sin CRM: los de siempre, letra por letra (los que tenía el código)', () => {
    assert.deepEqual(textosDelAgente(), TEXTOS_AGENTE_POR_DEFECTO);
    assert.equal(TEXTO_ACUSE_TRASPASO, 'Recibimos tu mensaje 🌸');
    assert.equal(textoAcuseTraspaso(null), 'Recibimos tu mensaje 🌸');
    assert.equal(TEXTO_GRACIAS_FOTO, '¡Gracias por la foto! 🌸');
    assert.equal(TEXTO_GRACIAS_DOCUMENTO, '¡Gracias! 🌸 Lo recibí y lo estamos revisando.');
    assert.equal(TEXTOS_GRACIAS_COMPROBANTE.length, 3);
    assert.equal(TEXTO_REENVIAR_ARCHIVO, 'No pude abrir el archivo que me enviaste 🌸 ¿Me lo reenvías como foto o captura de pantalla?');
    assert.equal(TEXTO_SIN_EL_ANUNCIO, 'Listo, quedó anotado 🌸');
    assert.equal(TEXTO_SIN_EL_ANUNCIO_SIN_NOTA, '¿En qué más puedo ayudar? 🌸');
    assert.equal(TEXTO_DATOS_RECIBIDOS, '¡Gracias! Ya tengo tus datos para la asesoría. La cita queda pendiente de confirmación según la agenda disponible.');
    assert.equal(TEXTO_CITA_YA_CONFIRMADA, 'Tu asesoría ya quedó agendada 🌸 Si necesitas algo más, aquí estoy.');
    assert.match(TEXTO_QUE_TRATAMIENTO, /^Con gusto 🌸 Cuéntame/);
    assert.equal(regla6Corta(), REGLA_6_CORTA);
    assert.match(REGLA_6_CORTA, /^6\. Agendar: no inventas días ni horas/);
    assert.deepEqual([LIMITE_PRIMER_MENSAJE, LIMITE_MENSAJE, LIMITE_INFORMACION], [350, 300, 600]);
    assert.equal(limiteDeLargo(false, false), 300);
    assert.equal(notaEligeElla(), NOTA_ELIGE_ELLA);
    assert.match(NOTA_ELIGE_ELLA, /^Ni tú ni el sistema eligen el servicio por ella.*eligioElla: true\. Nada quedó apartado ni pasado todavía: no digas que sí\.$/);
    assert.equal(explicarFaltantes([{ campo: 'edad', motivo: 'falta' }]), 'su edad en años (un número)');
    assert.equal(faltantesParaElla([{ campo: 'nombres', motivo: 'falta' }, { campo: 'edad', motivo: 'falta' }], 'formal'), 'su nombre y su edad');
    assert.deepEqual(textosDelAgente().precio, { ofreceAsesoraEn: 2, pasaEn: 3 });
  });

  it('con una versión publicada: lo del negocio, sin desplegar; lo que no editó, lo de siempre', async () => {
    const ia = new ConfiguracionIaEnCaliente(crm(() => publicada(7, DE_LA_NEGOCIO)));
    await ia.paraLaVersion(7);
    assert.equal(mensajeFijo('acuseTraspaso'), 'Te leemos 🌸');
    assert.equal(textoAcuseTraspaso(null), 'Te leemos 🌸');
    assert.equal(textoGraciasAdjunto(['image']), '¡Qué buena foto, gracias! 🌸');
    assert.deepEqual(textosDelAgente().mensajes.graciasComprobante, ['¡Gracias! Ya lo estamos revisando 🌸']);
    assert.equal(mensajeFijo('graciasDocumento'), IA_POR_DEFECTO.mensajesFijos.graciasDocumento, 'no lo editó');
    assert.equal(regla6Corta(), '6. Agendar: la agenda la lleva el sistema; si quiere agendar, anotar_para_equipo con motivo «agendar».');
    assert.equal(limiteDeLargo(true, false), 400);
    assert.equal(limiteDeLargo(false, false), 280);
    assert.equal(limiteDeLargo(false, true), 700);
    assert.equal(textosDelAgente().naturalidad.ofertaCadaMensajes, 6);
    assert.deepEqual(textosDelAgente().precio, { ofreceAsesoraEn: 3, pasaEn: 5 });
    // La parte de la herramienta y la verificación siguen en el código.
    assert.match(notaEligeElla(), /^Nunca elijas por ella: .* eligioElla: true\. Nada quedó apartado ni pasado todavía: no digas que sí\.$/);
    // Cómo pide cada dato: lo editado y, frase por frase, lo de siempre.
    assert.equal(faltantesParaElla([{ campo: 'nombres', motivo: 'falta' }, { campo: 'edad', motivo: 'falta' }], 'calido'), 'tu nombre y cuántos años tienes');
    assert.equal(faltantesParaElla([{ campo: 'edad', motivo: 'falta' }], 'formal'), 'su edad');
    assert.equal(explicarFaltantes([{ campo: 'edad', motivo: 'falta' }]), 'su edad (un número)');
    // «Ya tengo tus datos» no es pedirlos: ni el del negocio ni el de siempre (que puede seguir en el historial).
    assert.equal(pideDatosParaAgendar('¡Gracias! Ya quedaron tus datos.'), false);
    assert.equal(pideDatosParaAgendar(TEXTO_DATOS_RECIBIDOS), false);
  });

  it('el CRM se cae: sigue con la última publicada que leyó (nunca se queda sin texto)', async () => {
    const caido = { ahora: false };
    const ia = new ConfiguracionIaEnCaliente(crm(() => publicada(7, DE_LA_NEGOCIO), caido));
    await ia.paraLaVersion(7);
    caido.ahora = true;
    await ia.paraLaVersion(8);
    assert.equal(ia.actual.origen, 'cache');
    assert.equal(mensajeFijo('acuseTraspaso'), 'Te leemos 🌸');
    assert.equal(limiteDeLargo(false, false), 280);
  });

  it('lo que es protección no se puede quitar: un mensaje que anuncia el traspaso o un cupo sin {cuando} vale el de siempre', () => {
    const avisos: string[] = [];
    const t = textosDelAgenteDe(
      {
        origen: 'crm',
        mensajesFijos: { acuseTraspaso: 'Te paso con una asesora que te escribe ahora 🌸', cupoApartado: 'Te dejé el cupo apartado', graciasComprobante: ['Gracias, te paso con una asesora 🌸'] },
        comportamiento: { precioOfreceAsesoraEn: 4, precioPasaEn: 3 },
      },
      (a) => avisos.push(a),
    );
    assert.equal(t.mensajes.acuseTraspaso, IA_POR_DEFECTO.mensajesFijos.acuseTraspaso);
    assert.equal(t.mensajes.cupoApartado, IA_POR_DEFECTO.mensajesFijos.cupoApartado);
    assert.deepEqual(t.mensajes.graciasComprobante, IA_POR_DEFECTO.mensajesFijos.graciasComprobante);
    assert.deepEqual(t.precio, { ofreceAsesoraEn: 2, pasaEn: 3 }, 'pasarla antes de ofrecérsela no vale');
    assert.equal(avisos.length, 3);
  });

  it('«Probar» con el borrador usa sus textos solo en ese turno; lo publicado no cambia', async () => {
    const ia = new ConfiguracionIaEnCaliente(crm(() => publicada(7, DE_LA_NEGOCIO)));
    await ia.paraLaVersion(7);
    const borrador = { origen: 'crm' as const, mensajesFijos: { acuseTraspaso: 'Hola, te leemos 🌸' }, comportamiento: { largoMensaje: 500 } };
    const dentro = await conTextosDelAgente(borrador, async () => {
      await Promise.resolve();
      return { acuse: mensajeFijo('acuseTraspaso'), largo: limiteDeLargo(false, false) };
    });
    assert.deepEqual(dentro, { acuse: 'Hola, te leemos 🌸', largo: 500 });
    assert.equal(mensajeFijo('acuseTraspaso'), 'Te leemos 🌸');
    assert.equal(limiteDeLargo(false, false), 280);
  });
});
