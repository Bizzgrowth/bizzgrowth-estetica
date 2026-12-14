import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filtrarLeads, leerConsultaLeads, nombreCortoLinea, type LeadFiltrable } from '../src/comun/contratos';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { conversacionesDePersona, indiceDeConversaciones, lineasDeConversaciones, lineasDelCrm, personasDeLinea } from '../src/modulos/crm/lineas-de-persona';
import { RepartoLineas, leerOpciones, lineasDeReferencia } from '../src/modulos/crm/reparto-lineas';
import { esNombreDePerfil } from '../src/modulos/interno/casos-agente-interno';

/**
 * la línea de WhatsApp visible y filtrable (Leads y tablero del Pipeline), las
 * líneas registradas en el mismo reparto que la línea B y el nombre del perfil cuando nadie lo confirmó. Reglas puras y el
 * reparto con dobles de Chatwoot y de la base (ninguna prueba sale a la red). Datos inventados ([EJEMPLO]).
 */

function conv(id: number, bandejaId: number, o: Partial<ConversacionDerivada> = {}): ConversacionDerivada {
  return {
    id,
    bandejaId,
    estado: 'open',
    creadaEn: 1_000,
    ultimaActividad: 1_000 + id,
    marca: `m${id}`,
    etiquetas: [],
    contactoId: id,
    identidadHash: `h${id}`,
    ficha: null,
    asignadaA: null,
    ultimoEntrante: 1_000 + id,
    ...o,
  } as ConversacionDerivada;
}

const NOMBRES: Record<number, string> = { 4: 'WhatsApp +57 310 111 2222', 6: 'WhatsApp 3203334444', 8: 'LINEA Ventas', 10: 'WhatsApp QR · Soporte', 11: 'yk' };
const nombreBandeja = (id: number) => NOMBRES[id] ?? `Bandeja ${id}`;

describe('el nombre corto de una línea', () => {
  it('quita «WhatsApp», «QR» y «Línea»; un teléfono se dice por su prefijo; lo demás, tal cual', () => {
    assert.deepEqual(
      [4, 6, 8, 10, 11].map(id => nombreCortoLinea(NOMBRES[id])),
      ['Línea 310', 'Línea 320', 'Ventas', 'Soporte', 'yk'],
    );
    assert.equal(nombreCortoLinea(''), 'WhatsApp');
    assert.equal(nombreCortoLinea('WhatsApp'), 'WhatsApp');
    assert.equal(nombreCortoLinea('Línea 320'), 'Línea 320');
    assert.equal(nombreCortoLinea('Wanda [EJEMPLO]'), 'Wanda [EJEMPLO]');
  });
});

describe('las líneas de cada persona, de la foto del sincronizador', () => {
  const foto = [
    conv(1, 6, { identidadHash: 'ana', ultimaActividad: 10 }),
    conv(2, 10, { identidadHash: 'ana', ultimaActividad: 30 }),
    conv(3, 6, { identidadHash: 'ana', ultimaActividad: 20 }),
    conv(4, 8, { identidadHash: null, ficha: { tipo: 'lead', id: 'LEAD-B' } }),
  ];

  it('sin repetir, la de la última conversación primero, con su nombre corto', () => {
    const indice = indiceDeConversaciones(foto);
    assert.deepEqual(lineasDeConversaciones(conversacionesDePersona(indice, [], 'ana'), nombreBandeja), [
      { id: 10, nombre: 'Soporte' },
      { id: 6, nombre: 'Línea 320' },
    ]);
    // Por la ficha (sin teléfono), sin importar mayúsculas.
    assert.deepEqual(lineasDeConversaciones(conversacionesDePersona(indice, ['lead-b'], null), nombreBandeja), [{ id: 8, nombre: 'Ventas' }]);
  });

  it('quién escribió por una línea (para filtrar en la base) y las del selector, por nombre', () => {
    assert.deepEqual(personasDeLinea(foto, 6), { hashes: ['ana'], fichas: [] });
    assert.deepEqual(personasDeLinea(foto, 8), { hashes: [], fichas: ['lead-b'] });
    assert.deepEqual(lineasDelCrm([{ id: 10, nombre: NOMBRES[10]! }, { id: 6, nombre: NOMBRES[6]! }, { id: 8, nombre: NOMBRES[8]! }]).map(l => l.nombre), [
      'Línea 320',
      'Soporte',
      'Ventas',
    ]);
  });
});

describe('el filtro «Línea» de la lista de Leads (contratos)', () => {
  const lead = (id: string, lineas: number[] | null): LeadFiltrable => ({
    id,
    nombre: id,
    telefono: '+573000000000',
    notas: null,
    canal: 'whatsapp',
    estado: 'nuevo',
    utmCampana: null,
    creadoEn: '2026-11-20T12:00:00Z',
    pipeline: null,
    conversacion: lineas
      ? { tratamiento: null, responde: 'nadie', ultimaActividad: null, lineas: lineas.map(n => ({ id: n, nombre: nombreCortoLinea(nombreBandeja(n)) })) }
      : null,
  });
  const todos = [lead('a', [6]), lead('b', [10, 6]), lead('c', [10]), lead('d', null)];
  const opciones = { hoy: '2026-11-24', sincronizacionConfigurada: true };

  it('deja solo a quien escribió por esa línea (aunque también por otra) y ofrece las líneas que tienen leads', () => {
    const r = filtrarLeads(todos, { linea: '10' }, opciones);
    assert.deepEqual(r.items.map(l => l.id).sort(), ['b', 'c']);
    assert.deepEqual(r.opciones.lineas, [
      { id: 6, nombre: 'Línea 320' },
      { id: 10, nombre: 'Soporte' },
    ]);
    assert.equal(filtrarLeads(todos, {}, opciones).total, 4);
  });

  it('sin conversaciones (Chatwoot sin configurar) no filtra; la URL solo admite un número', () => {
    assert.equal(filtrarLeads(todos, { linea: '10' }, { ...opciones, sincronizacionConfigurada: false }).total, 4);
    assert.deepEqual(leerConsultaLeads({ linea: '10' }), { valor: { linea: '10' } });
    assert.ok('errores' in leerConsultaLeads({ linea: '10; drop' }));
  });
});

describe('el reparto de las líneas registradas', () => {
  it('la referencia es la línea de IA que lee el CRM; sin ella, las de CHATWOOT_BANDEJAS_CRM', () => {
    assert.deepEqual(lineasDeReferencia({ CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: '5,6' }), [6]);
    assert.deepEqual(lineasDeReferencia({ CHATWOOT_BANDEJAS_CRM: '4,6' }), [4, 6]);
    assert.deepEqual(lineasDeReferencia({ CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: 'mal' }), [4, 6]);
    assert.deepEqual(lineasDeReferencia({}), []);
  });

  /** Chatwoot: 21 y 22 son asesoras de la 6 (21 en línea), 90 es la cuenta técnica (miembro de la 10). */
  function montar(foto: ConversacionDerivada[], leads: { telefono_hash: string; chatwoot_user_id: number | null }[] = []) {
    const llamadas: string[] = [];
    const chatwoot = {
      configurada: () => true,
      agentes: async () => [
        { id: 21, nombre: 'A', rol: 'agent', disponibilidad: 'online', autoOffline: false, tecnico: false },
        { id: 22, nombre: 'B', rol: 'agent', disponibilidad: 'offline', autoOffline: true, tecnico: false },
        { id: 90, nombre: 'CRM', rol: 'administrator', disponibilidad: 'online', autoOffline: false, tecnico: true },
      ],
      bandejasConReparto: async () => [
        { id: 6, nombre: NOMBRES[6]!, repartoAutomatico: true },
        { id: 10, nombre: NOMBRES[10]!, repartoAutomatico: false },
      ],
      miembrosBandeja: async (id: number) => (id === 6 ? [21, 22, 90] : [90]),
      agregarMiembrosBandeja: async (id: number, usuarios: readonly number[]) => void llamadas.push(`miembros ${id} ${usuarios.join(',')}`),
      activarRepartoBandeja: async (id: number) => void llamadas.push(`reparto ${id}`),
      asignarConversacion: async (c: number, u: number | null) => void llamadas.push(`asignar ${c} ${u}`),
    };
    const lectura = {
      estado: () => ({ disponible: true }),
      todas: () => foto,
      bandejasQr: () => new Set([10]),
      bandejasOficiales: () => new Set<number>(),
      nombreBandeja,
    };
    const auditoria: unknown[] = [];
    const db = {
      query: async (sql: string) => {
        if (sql.includes('FROM cuentas')) return { rows: [{ id: 'cuenta-1' }] };
        if (sql.includes('usuarios_chatwoot')) return { rows: leads.map((l, i) => ({ id: `lead-${i}`, ...l })) };
        return { rows: [] };
      },
    };
    const reparto = new RepartoLineas(db as never, lectura as never, chatwoot as never, { registrar: async (r: unknown) => void auditoria.push(r) } as never);
    return { reparto, llamadas, auditoria };
  }

  const ENTORNO = { CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: '5,6' };
  async function conEntorno<T>(f: () => Promise<T>): Promise<T> {
    const previo = { ...process.env };
    Object.assign(process.env, ENTORNO);
    try {
      return await f();
    } finally {
      for (const k of Object.keys(ENTORNO)) {
        if (previo[k] === undefined) delete process.env[k];
        else process.env[k] = previo[k];
      }
    }
  }

  const foto = [
    // Ya tiene asesora en el CRM (vinculada: 22) y escribe por Soporte: va a ella aunque no esté en turno.
    conv(101, 10, { identidadHash: 'con-asesora' }),
    // Escribió antes por la línea B y allí la atendió 21: va a 21.
    conv(102, 10, { identidadHash: 'de-la-304' }),
    conv(50, 6, { identidadHash: 'de-la-304', asignadaA: 21 }),
    // Nadie la atendía: en rueda entre quienes están en turno (21).
    conv(103, 10, { identidadHash: 'nueva' }),
    // Tiene asesora en el CRM sin usuario de Chatwoot: no se toca.
    conv(104, 10, { identidadHash: 'sin-vinculo' }),
    // Ya asignada, resuelta o de otra línea: fuera.
    conv(105, 10, { identidadHash: 'x', asignadaA: 22 }),
    conv(106, 10, { identidadHash: 'y', estado: 'resolved' }),
  ];
  const leads = [
    { telefono_hash: 'con-asesora', chatwoot_user_id: 22 },
    { telefono_hash: 'sin-vinculo', chatwoot_user_id: null },
  ];

  it('simular solo cuenta: personas que faltan, reparto, a quién va cada chat; no toca Chatwoot', async () => {
    const { reparto, llamadas } = montar(foto, leads);
    const r = await conEntorno(() => reparto.repartir());
    assert.equal(r.estado, 'simulado');
    assert.deepEqual(r.referencia, [6]);
    assert.deepEqual(r.lineas, [
      {
        bandejaId: 10,
        nombre: 'Soporte',
        repartoAutomatico: false,
        encenderReparto: true,
        personasQueFaltan: 2,
        sinPersona: 4,
        aSuAsesora: 2,
        enRueda: 1,
        conAsesoraSinVinculo: 1,
        sinQuien: 0,
      },
    ]);
    assert.equal(r.asignables, 3);
    assert.deepEqual(llamadas, []);
  });

  it('aplicar exige el número de la simulación; con él, suma las personas, enciende el reparto, asigna y lo audita', async () => {
    const { reparto, llamadas, auditoria } = montar(foto, leads);
    const distinto = await conEntorno(() => reparto.repartir({ aplicar: true, esperados: 99 }));
    assert.equal(distinto.estado, 'cambio');
    assert.deepEqual(llamadas, []);

    const r = await conEntorno(() => reparto.repartir({ aplicar: true, esperados: 3 }));
    assert.deepEqual([r.estado, r.asignadas, r.fallidas], ['aplicado', 3, 0]);
    assert.deepEqual(llamadas, ['miembros 10 21,22', 'reparto 10', 'asignar 101 22', 'asignar 102 21', 'asignar 103 21']);
    assert.equal(auditoria.length, 1);
    assert.equal((auditoria[0] as { accion: string }).accion, 'lineas_reparto_una_vez');
  });

  it('la rueda va entre quien está en turno; con «incluirFueraDeTurno», entre todas las personas de la línea', async () => {
    const soloNuevas = [conv(201, 10, { identidadHash: 'n1' }), conv(202, 10, { identidadHash: 'n2' })];
    const enTurno = montar(soloNuevas);
    await conEntorno(() => enTurno.reparto.repartir({ aplicar: true, esperados: 2 }));
    assert.deepEqual(enTurno.llamadas.filter(l => l.startsWith('asignar')), ['asignar 201 21', 'asignar 202 21']);
    const todas = montar(soloNuevas);
    await conEntorno(() => todas.reparto.repartir({ aplicar: true, esperados: 2, incluirFueraDeTurno: true }));
    assert.deepEqual(todas.llamadas.filter(l => l.startsWith('asignar')), ['asignar 201 21', 'asignar 202 22']);
  });

  it('al registrar una línea copia las personas y el reparto de la referencia', async () => {
    const { reparto, llamadas, auditoria } = montar([]);
    const plan = await conEntorno(() => reparto.igualarLinea(10, 'cuenta-1', 'actor-1'));
    assert.equal(plan?.personasQueFaltan, 2);
    assert.deepEqual(llamadas, ['miembros 10 21,22', 'reparto 10']);
    assert.equal((auditoria[0] as { accion: string }).accion, 'linea_reparto_igualado');
    // La de referencia no se iguala consigo misma.
    assert.equal(await conEntorno(() => reparto.igualarLinea(6, 'cuenta-1', null)), null);
  });

  it('las opciones de la herramienta se validan', () => {
    assert.deepEqual(leerOpciones({}), {});
    assert.deepEqual(leerOpciones({ aplicar: true, esperados: 3, bandejaId: 10 }), { aplicar: true, esperados: 3, bandejaId: 10 });
    assert.throws(() => leerOpciones({ aplicar: true }));
    assert.throws(() => leerOpciones({ aplicar: 'sí' }));
  });
});

describe('el nombre del perfil de WhatsApp', () => {
  it('sirve si tiene letras; no un número, vacío o el de relleno', () => {
    assert.deepEqual(
      ['Ana María [EJEMPLO]', '+57 300 000 0000', '', 'John Doe', 'Contacto de WhatsApp', 'A'].map(esNombreDePerfil),
      [true, false, false, false, false, false],
    );
  });
});
