/**
 * el prompt del agente se arma con lo publicado en el CRM («Inteligencia
 * artificial»). En el código quedan la estructura y las salvaguardas legales o de riesgo vital. Respaldo: la última versión
 * leída del CRM (en memoria y en la base del agente); los valores por defecto solo si nunca se leyó, con aviso en /salud.
 * Sin el modelo real: un CRM falso con la forma del contrato.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CAMPOS_EXIGIDOS_IA, DATOS_PERSONA, ETIQUETAS_EXIGIDOS_IA, IA_POR_DEFECTO, laIaLoPide } from '../src/comun/contratos';
import { armarPrompt, caracteresDelCodigo, horarioLegible, MAX_CARACTERES_CODIGO, MAX_CARACTERES_INSTRUCCIONES, MAX_PREFIJO_SIN_INDICE } from '../src/cerebro/instrucciones';
import type { MensajeModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { ConfiguracionIaEnCaliente, type AlmacenConfiguracionIa } from '../src/nucleo/config-ia';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const herramientaGuia = (clave: string) => herramienta(['consultar_guia', { clave }]);

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

/** La configuración publicada con la forma del contrato. */
const publicada = (version: number, cambios: { identidad?: string | null; nuncaHacer?: string | null; asesorar?: string | null; agendar?: string | null; precio?: number | null; laboral?: unknown[]; campos?: unknown[] } = {}) => ({
  version,
  estado: 'publicada',
  actualizadoEn: '2026-11-16T10:00:00Z',
  comportamiento: { tono: 'calido', identidad: cambios.identidad ?? null, asesorar: cambios.asesorar ?? null, agendar: cambios.agendar ?? null, nuncaHacer: cambios.nuncaHacer ?? null },
  horarios: { zonaHoraria: 'America/Bogota', laboral: cambios.laboral ?? [], festivos: [], festivosConocidosHasta: null, rafagaEsperaS: 8, atencionAgente: { modo: '24x7' } },
  asesoria: { precioCop: cambios.precio ?? null, condiciones: null, mediosPago: null, estado: 'vigente' },
  voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null },
  datosPersonales: { plazoRespuestaDiasHabiles: null },
  datosParaAgendar: { campos: cambios.campos ?? [], sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  herramientas: { servicios: [{ clave: 'queja', nombre: 'Queja' }], reglasActivas: 0, conocimientoVigente: 0, catalogoActivos: 0, profesionales: 0 },
});

/** Un CRM falso que publica versiones: responde 304 con el mismo ETag; puede caerse. */
function crmIa() {
  let actual = publicada(0);
  let caido = false;
  const pedidos: (string | null)[] = [];
  return {
    pedidos,
    publicar(c: ReturnType<typeof publicada>) {
      actual = c;
    },
    caer() {
      caido = true;
    },
    async configuracionIa(_estado: 'publicada' | 'borrador', etag: string | null) {
      pedidos.push(etag);
      if (caido) throw new Error('crm caído');
      const propio = `"ia-publicada-${actual.version}"`;
      return etag === propio ? { estado: 304 as const } : { estado: 200 as const, cuerpo: actual, etag: propio };
    },
    async iaServicios() {
      if (caido) throw new Error('crm caído');
      return { servicios: [{ clave: 'queja', nombre: 'Queja', cuandoAplica: 'Se queja de la atención o de un resultado.', urgente: false }], version: actual.version, estado: 'publicada' };
    },
  };
}

const fin = (t: string) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno' }));
const sistema = (m: readonly MensajeModelo[]) => String(m[0]?.content ?? '');

describe('el prompt se arma con lo publicado en el CRM', () => {
  it('lo publicado reemplaza al texto por defecto, sección por sección, y cada sección dice de dónde sale', async () => {
    const fuente = crmIa();
    fuente.publicar(publicada(3, { identidad: 'Eres Lumi, la asistente virtual del negocio; hablas pausado [V3].', precio: 280_000, laboral: [{ dia: 1, activo: true, desde: '09:00', hasta: '17:00' }, { dia: 2, activo: true, desde: '09:00', hasta: '17:00' }] }));
    const config = await new ConfiguracionIaEnCaliente(fuente).paraLaVersion(3);
    const p = armarPrompt({ config, costoAsesoriaCop: 300_000 });
    assert.equal(p.origenConfiguracion, 'crm');
    assert.equal(p.version, 3);
    const por = (titulo: string) => p.secciones.find((s) => s.titulo === titulo)!;
    assert.equal(por('Identidad y tono').origen, 'crm');
    assert.match(por('Identidad y tono').texto, /hablas pausado \[V3\]/);
    const indice = por('Índice (consulta lo que necesites)');
    assert.equal(indice.origen, 'crm');
    assert.match(indice.texto, /Asesoría: \$280\.000/);
    assert.doesNotMatch(p.texto, /\$300\.000/, 'el valor publicado manda sobre el de los ajustes');
    assert.match(indice.texto, /lunes y martes de 9:00 a\. m\. a 5:00 p\. m\./);
    assert.match(indice.texto, /- queja: Queja \(Se queja de la atención/);
    // Lo no publicado: el texto por defecto del agente (el de IA_POR_DEFECTO, el mismo del panel), en el prefijo.
    assert.equal(por('Cómo asesorar').origen, 'por_defecto');
    assert.equal(por('Cómo asesorar').texto, IA_POR_DEFECTO.comportamiento.asesorar);
    assert.equal(por('Cómo llevar a agendar').texto, IA_POR_DEFECTO.comportamiento.agendar);
  });

  it('en el código solo quedan la estructura y las salvaguardas (legales y de riesgo vital), con su tope', () => {
    const p = armarPrompt({ config: null, costoAsesoriaCop: 300_000 });
    const codigo = p.secciones.filter((s) => s.origen === 'codigo');
    assert.deepEqual(codigo.map((s) => s.titulo), ['Salvaguardas (no se negocian)', 'Herramientas y estado (estructura)']);
    assert.ok(caracteresDelCodigo(p) < MAX_CARACTERES_CODIGO, `código: ${caracteresDelCodigo(p)}`);
    assert.ok(p.texto.length < MAX_CARACTERES_INSTRUCCIONES, `total: ${p.texto.length}`);
    const enCodigo = codigo.map((s) => s.texto).join('\n');
    assert.match(enCodigo, /Línea 106/);
    assert.match(enCodigo, /protección de datos/);
    // El comportamiento comercial (asesorar, ofrecer la asesoría, quejas, pedir una persona, el estilo) ya no está en el código.
    for (const comportamiento of [/objeción|está caro/i, /Ofrece la asesoría/i, /discúlpate/i, /emoji/i, /Saluda/i]) {
      assert.doesNotMatch(enCodigo, comportamiento, String(comportamiento));
    }
  });

  it('un cambio publicado en el CRM lo usa el turno siguiente, sin reiniciar el agente', async () => {
    const fuente = crmIa();
    const caliente = new ConfiguracionIaEnCaliente(fuente);
    fuente.publicar(publicada(1, { identidad: 'Eres el asistente virtual del negocio [V1].' }));
    const conv = conversacion();
    let visto = '';
    await conv.turno('hola', [(m) => ((visto = sistema(m)), fin('Hola 🌸'))], { configuracionIa: await caliente.paraLaVersion(1) });
    assert.match(visto, /\[V1\]/);
    fuente.publicar(publicada(2, { identidad: 'Eres el asistente virtual del negocio [V2].' }));
    await conv.turno('¿y cuánto vale?', [(m) => ((visto = sistema(m)), fin('La asesoría cuesta $300.000.'))], { configuracionIa: await caliente.paraLaVersion(2) });
    assert.match(visto, /\[V2\]/);
    assert.doesNotMatch(visto, /\[V1\]/);
    // La misma versión no se vuelve a pedir; si cambia, con su ETag.
    await caliente.paraLaVersion(2);
    assert.deepEqual(fuente.pedidos, [null, '"ia-publicada-1"']);
  });

  it('si el CRM no responde: la última versión leída (también tras un reinicio, desde la base del agente)', async () => {
    const guardado: { valor: { cuerpo: unknown; indice: unknown; etag: string | null } | null } = { valor: null };
    const almacen: AlmacenConfiguracionIa = { leer: async () => guardado.valor, guardar: async (v) => void (guardado.valor = v) };
    const fuente = crmIa();
    fuente.publicar(publicada(4, { identidad: 'Identidad publicada [V4].' }));
    await new ConfiguracionIaEnCaliente(fuente, undefined, almacen).paraLaVersion(4);
    assert.ok(guardado.valor, 'la publicada queda guardada');
    // «Reinicio»: un proceso nuevo con el CRM caído arranca con la última guardada.
    fuente.caer();
    const tras = new ConfiguracionIaEnCaliente(fuente, { warn: () => undefined }, almacen);
    const config = await tras.paraLaVersion(5);
    assert.equal(config.origen, 'cache');
    assert.match(armarPrompt({ config, costoAsesoriaCop: 300_000 }).texto, /Identidad publicada \[V4\]/);
    assert.equal(tras.estado.origen, 'cache');
    assert.match(tras.estado.aviso ?? '', /última configuración/);
  });

  it('si nunca se leyó: los valores por defecto del agente, y /salud lo avisa', async () => {
    const fuente = crmIa();
    fuente.caer();
    const nunca = new ConfiguracionIaEnCaliente(fuente, { warn: () => undefined });
    const config = await nunca.paraLaVersion(1);
    assert.equal(config.origen, 'por_defecto');
    assert.equal(nunca.estado.origen, 'por_defecto');
    assert.match(nunca.estado.aviso ?? '', /nunca leyó la configuración publicada/);
    const p = armarPrompt({ config, costoAsesoriaCop: 300_000 });
    assert.ok(p.secciones.filter((s) => s.origen !== 'codigo').every((s) => s.origen === 'por_defecto'));
  });

  it('los datos para agendar salen del CRM: los fijos siempre, con el nombre del negocio, y después los que ella sumó', () => {
    const p = armarPrompt({
      config: {
        ...armarConfig(),
        datosParaAgendar: [
          { clave: 'nombres', etiqueta: 'Nombre completo', apartar: true, traspaso: true, mensaje: null },
          { clave: 'ciudad', etiqueta: 'Ciudad', apartar: true, traspaso: false, mensaje: null },
          { clave: 'diaPreferido', etiqueta: 'Día', apartar: true, traspaso: true, mensaje: null },
        ],
      },
      costoAsesoriaCop: 300_000,
    });
    const indice = p.secciones.find((s) => s.titulo.startsWith('Índice'))!;
    const fijos = CAMPOS_EXIGIDOS_IA.map((c) => (c === 'nombres' ? 'nombre completo' : ETIQUETAS_EXIGIDOS_IA[c].toLowerCase())).join(', ');
    assert.ok(indice.texto.includes(`Datos para agendar: antes de apartar, ${fijos}, ciudad; antes de pasar a una persona, ${fijos}.`), indice.texto);
    // El día y la hora los trae el cupo: no se piden aunque lleguen en la lista.
    assert.doesNotMatch(indice.texto, /\bdía\b, /i);
    // Los obligatorios están todos en lo que exige el agente (la misma lista que la ficha de Chatwoot).
    for (const d of DATOS_PERSONA.filter((x) => x.obligatorio)) assert.ok(laIaLoPide(d), d.clave);
    // Y los datos con que el CRM valida la ficha por defecto son los fijos, sin día ni hora.
    const delCrm = IA_POR_DEFECTO.elementos.dato_agendar.map((d) => (d.clave === 'servicioInteres' ? 'servicio' : d.clave));
    assert.deepEqual(delCrm, [...CAMPOS_EXIGIDOS_IA]);
  });

  it('sin lista del CRM, los fijos con su nombre por defecto', () => {
    const p = armarPrompt({ config: armarConfig(), costoAsesoriaCop: 300_000 });
    const indice = p.secciones.find((s) => s.titulo.startsWith('Índice'))!;
    const esperados = CAMPOS_EXIGIDOS_IA.map((c) => ETIQUETAS_EXIGIDOS_IA[c].toLowerCase()).join(', ');
    assert.ok(indice.texto.includes(`Datos para agendar (antes de apartar o de pasar a una persona): ${esperados}.`));
  });

  it('el horario legible agrupa los días seguidos', () => {
    const l = [1, 2, 3, 4, 5].map((dia) => ({ dia, activo: true, desde: '08:00', hasta: '18:00' }));
    assert.equal(horarioLegible([...l, { dia: 6, activo: true, desde: '08:00', hasta: '14:00' }, { dia: 0, activo: false, desde: '08:00', hasta: '18:00' }]), 'lunes a viernes de 8:00 a. m. a 6:00 p. m.; sábado de 8:00 a. m. a 2:00 p. m.');
  });
});

function armarConfig() {
  return { version: 1, estado: 'publicada' as const, comportamiento: { identidad: null, asesorar: null, agendar: null, nuncaHacer: null }, rafagaEsperaS: null, voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null }, plazoRespuestaDiasHabiles: null, sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true, servicios: [], origen: 'crm' as const };
}

describe('prefijo corto: el modelo consulta lo que necesita', () => {
  const p = armarPrompt({ config: null, costoAsesoriaCop: 300_000 });
  const indice = p.secciones.find((s) => s.titulo.startsWith('Índice'))!;

  it('el prefijo sin el índice (identidad y tono, «nunca hagas», salvaguardas y estructura) no pasa del tope', () => {
    const sinIndice = p.secciones.filter((s) => s !== indice).reduce((n, s) => n + s.texto.length, 0);
    assert.ok(sinIndice <= MAX_PREFIJO_SIN_INDICE, `prefijo sin índice: ${sinIndice}`);
  });

  it('consultar_guia trae la guía de la asesoría cuando el modelo la necesita; «asesorar» y «agendar» ya no son guías', async () => {
    const fuente = crmIa();
    fuente.publicar(publicada(6, { nuncaHacer: 'Nunca prometes resultados [NUNCA-V6].' }));
    const config = await new ConfiguracionIaEnCaliente(fuente).paraLaVersion(6);
    const conv = conversacion();
    let prefijo = '';
    let guia = '';
    let vieja = '';
    await conv.turno('¿y cómo se paga la asesoría?', [
      (m) => ((prefijo = sistema(m)), herramientaGuia('asesoria')),
      (m) => ((guia = String(m.at(-1)?.content ?? '')), herramientaGuia('agendar')),
      (m) => ((vieja = String(m.at(-1)?.content ?? '')), fin('Te cuento cómo se paga 🌸')),
    ], { configuracionIa: config });
    // «Nunca hagas» va siempre en el prefijo; la guía de la asesoría, solo cuando el modelo la consulta.
    assert.match(prefijo, /\[NUNCA-V6\]/);
    assert.match(guia, /Se abona al servicio/);
    assert.ok(!prefijo.includes('Precios de servicios: solo el precioDecible'), 'la guía de la asesoría no va en el prefijo');
    // Si el modelo pide «agendar» por costumbre: se le dice que ya está en sus instrucciones.
    assert.match(vieja, /ya está en tus instrucciones \(CÓMO LLEVAR A AGENDAR\)/);
  });

  it('lo publicado en «Cómo llevar a agendar» y «Cómo asesorar» va en el prefijo del primer turno, sin llamar a ninguna herramienta', async () => {
    // Producción: el negocio publicó que al ofrecer cupos se diga el precio de la asesoría y el modelo no lo
    // aplicó, porque «agendar» era una guía que en el primer mensaje no consultaba.
    const fuente = crmIa();
    fuente.publicar(
      publicada(7, {
        agendar: 'Al ofrecer cupos de asesoría, di siempre su precio [AGENDAR-V7].',
        asesorar: 'Antes de recomendar, pregunta qué zona quiere mejorar [ASESORAR-V7].',
      }),
    );
    const config = await new ConfiguracionIaEnCaliente(fuente).paraLaVersion(7);
    const conv = conversacion();
    const prefijos: string[] = [];
    const t = await conv.turno('hola, quiero una asesoría', [(m) => (prefijos.push(sistema(m)), fin('¡Hola! 🌸 Con gusto te ayudo con tu asesoría.'))], { configuracionIa: config });
    assert.equal(prefijos.length, 1, 'una sola llamada al modelo');
    assert.match(prefijos[0]!, /CÓMO LLEVAR A AGENDAR:\nAl ofrecer cupos de asesoría, di siempre su precio \[AGENDAR-V7\]\./);
    assert.match(prefijos[0]!, /CÓMO ASESORAR:\nAntes de recomendar, pregunta qué zona quiere mejorar \[ASESORAR-V7\]\./);
    assert.ok(!t.r!.flags.some((f) => f.startsWith('cerebro:herramienta=')), t.r!.flags.join(','));
    // Lo publicado reemplaza al texto por defecto: el de por defecto ya no está.
    assert.ok(!prefijos[0]!.includes(IA_POR_DEFECTO.comportamiento.agendar!.slice(0, 60)));
    // Y ya no se manda a consultarlas.
    assert.doesNotMatch(prefijos[0]!, /- (asesorar|agendar): /);
    const p = armarPrompt({ config, costoAsesoriaCop: 300_000 });
    assert.equal(p.secciones.find((s) => s.titulo === 'Cómo llevar a agendar')!.origen, 'crm');
    assert.deepEqual(Object.keys(p.guias), ['asesoria']);
  });
});
