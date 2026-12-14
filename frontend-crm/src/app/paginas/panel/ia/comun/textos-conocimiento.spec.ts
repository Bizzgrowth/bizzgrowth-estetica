import type { TemaConocimientoIa } from '@bizzgrowth-crm/contratos';
import { agruparConocimiento } from '../secciones/conocimiento-grupos';
import { cambiosHistorialIa, notaVersionIa, tramosPorActor } from '../secciones/historial-texto';
import type { EventoHistorialIa } from '../vistas-ia';
import {
  categoriaDesdeNombre,
  esFuenteDeCarga,
  limpiarTextoConocimiento,
  nombreCategoriaConocimiento,
  nombreFuenteConocimiento,
  resumenConocimiento,
} from './textos-conocimiento';

/** QA: lo que ve el negocio del conocimiento y del historial, sin códigos ni nombres de archivo. Textos de la carga. */
describe('Textos del conocimiento del negocio', () => {
  it('el tipo va en palabras y lo que se escribe con ese nombre vuelve a su tipo', () => {
    expect(nombreCategoriaConocimiento('criterio_negocio')).toBe('Criterio del negocio');
    expect(nombreCategoriaConocimiento('contradiccion')).toBe('Datos a aclarar');
    expect(nombreCategoriaConocimiento('otro_tipo_nuevo')).toBe('Otro tipo nuevo');
    expect(nombreCategoriaConocimiento('Parqueadero')).toBe('Parqueadero');
    expect(categoriaDesdeNombre('criterio del negocio', ['datos_negocio'])).toBe('criterio_negocio');
    expect(categoriaDesdeNombre('Wifi', ['datos_negocio'])).toBe('Wifi');
  });

  it('la fuente de la carga va en palabras; la que escribió el negocio, tal cual', () => {
    expect(nombreFuenteConocimiento('base:DRA')).toBe('Indicado por el negocio');
    expect(nombreFuenteConocimiento('base:contradicciones')).toBe('Base de conocimiento');
    expect(nombreFuenteConocimiento('cerebro:H-004 (CONTRADICTORIA)')).toBe('Base de conocimiento');
    expect(nombreFuenteConocimiento('web:consultoria-estrategica')).toBe('Página web del negocio');
    expect(nombreFuenteConocimiento('base:')).toBe('Base de conocimiento');
    expect(nombreFuenteConocimiento('Recepción')).toBe('Recepción');
    expect(nombreFuenteConocimiento(null)).toBe('Sin fuente');
  });

  // QA (2): fuentes vistas en producción. Nunca se muestra una ruta, un archivo, una línea, una página, una fila,
  // una hoja ni un código, y la fuente se dice una sola vez.
  it('una fuente con rutas, archivos, líneas, páginas, filas u hojas se dice en general, una sola vez', () => {
    const casos: [string, string][] = [
      ['negocio: Decisión registrada del proyecto (docs/auditoria/v3-externa/03-DECISIONES.md:5990) | respuesta escrita del negocio', 'Acordado con el negocio'],
      ['docs/auditoria/v3-externa/:5990', 'Documentos del negocio'],
      ['negocio: Guía de servicios 2.0 de las asesoras (contexto-negocio/SERVICIOS-plantillas-asesoras-2.md:374) | guía 2.0 de las asesoras', 'Documentos del negocio'],
      ['contexto-negocio/SERVICIOS-plantillas-asesoras-2.:374', 'Documentos del negocio'],
      ['negocio: Respuestas de las asesoras (base revisada con ellas) (agente-ia/conocimiento/hechos.json:67) | base revisada con las asesoras (fuente DOC, P20)', 'Documentos del negocio'],
      ['agente-ia/conocimiento/:67', 'Documentos del negocio'],
      ['negocio: Archivo «PREGUNTAS FRECUENTES» de las asesoras (docs-nuevos/PREGUNTAS FRECUENTES.xlsx hoja «Hoja 1» · fila 47)', 'Documentos del negocio'],
      ['docs-nuevos/PREGUNTAS FRECUENTES.xlsx hoja «Hoja 1» · fila 47', 'Documentos del negocio'],
      ['Mariana · Comportamiento completo 2.0 Hoja 1 (3).pdf, p. 4', 'Documentos del negocio'],
      ['base revisada con las asesoras (fuente DOC, P20)', 'Documentos del negocio'],
      ['negocio: Notas de la asesora Janeth (docs-nuevos/:61) | asesora Janeth', 'Documentos del negocio'],
      ['negocio: Visita al negocio  y reuniones (resumen con marca de tiempo) (contexto-negocio/:354 · DESC)', 'Documentos del negocio'],
      ['generar-propuesta.ts', 'Base de conocimiento'],
    ];
    for (const [fuente, esperado] of casos) {
      const visto = nombreFuenteConocimiento(fuente);
      expect(visto).withContext(fuente).toBe(esperado);
      expect(visto).not.toMatch(/\/|\.\w{2,4}\b|:\d|\bfila\b|\bhoja\b|\bp\.\s*\d|·/i);
      expect(visto).not.toMatch(/\bDOC\b|\bP20\b/);
      // En el editor tampoco se ve la referencia: va en palabras.
      expect(esFuenteDeCarga(fuente)).withContext(fuente).toBeTrue();
    }
    // Lo que escribió el negocio, con fecha u hora, sigue igual.
    expect(nombreFuenteConocimiento('Gerencia, 12/11/2026 a las 10:30')).toBe('Gerencia, 12/11/2026 a las 10:30');
    expect(esFuenteDeCarga('Recepción')).toBeFalse();
  });

  it('un dato a aclarar muestra lo que quedó, sin documentos ni decisiones', () => {
    const valor =
      'Versiones: J: 500.000, o 400.000 si agenda antes | XLSX/fichas: 240.000 tras ver una foto. Resuelto: : 350.000. Dato interno: no da precios (regla 2) salvo que el negocio pida otra cosa.';
    expect(resumenConocimiento(valor)).toBe('Quedó así: 350.000. Dato interno: no da precios salvo que el negocio pida otra cosa.');
    expect(resumenConocimiento('Versiones: SERVICIOS.md: no agendar. Resuelto: : lo decide el responsable.')).toBe('Quedó así: lo decide el responsable.');
  });

  it('quita citas de documentos, archivos y códigos; deja lo demás', () => {
    expect(limpiarTextoConocimiento('Suspender el anticoagulante (XLSX [191], [263]).')).toBe('Suspender el anticoagulante.');
    expect(limpiarTextoConocimiento('Espalda 280.000 [base:XLSX [62], [134]] · Drenaje [base:J,P20]')).toBe('Espalda 280.000 · Drenaje');
    expect(limpiarTextoConocimiento('«Comportamiento» y «Protocolos» (097)')).toBe('«Comportamiento» y «Protocolos»');
    expect(limpiarTextoConocimiento('Calle 00 # 00-00 [EJEMPLO].')).toBe('Calle 00 # 00-00 [EJEMPLO].');
  });
});

describe('Cambios recientes del historial', () => {
  const ev = (accion: string, seccion: string | null, campos: EventoHistorialIa['campos'] = [], actor: string | null = 'Ana'): EventoHistorialIa => ({
    accion,
    seccion,
    campos,
    actor,
    ocurridoEn: '2026-11-23T14:00:00.000Z',
  });

  it('en frases, sin consultas ni pruebas, y los iguales seguidos juntos', () => {
    const cambios = cambiosHistorialIa([
      ev('ia_trazas_consultadas', 'transparencia', [{ campo: 'turnos', antes: null, despues: 1 }]),
      ev('ia_prueba', 'probar'),
      ev('ia_pregunta_sin_respuesta_registrada', 'preguntasSinRespuesta', [{ campo: 'clave', antes: null, despues: 'x' }], null),
      ev('ia_publicada', 'publicacion', [
        { campo: 'version', antes: 15, despues: 16 },
        { campo: 'nota', antes: null, despues: '«Comportamiento»' },
      ], 'siembra inicial'),
      ev('ia_borrador_descartado', 'borrador', [{ campo: 'descartados', antes: 2, despues: null }]),
      ev('ia_borrador_descartado', 'borrador', [{ campo: 'descartados', antes: 1, despues: null }]),
      ev('accion_que_no_conocemos', 'seccionRara'),
    ]);
    expect(cambios.map(c => c.texto)).toEqual(['Publicó la versión 16', 'Descartó los cambios sin publicar', 'Hizo un cambio']);
    // La nota ya se lee en «Versiones publicadas»: aquí no se repite.
    expect(cambios[0]!.detalle).toBe('');
    expect(cambios[0]!.actor).toBe('Carga inicial');
    expect(cambios[1]!.veces).toBe(2);
    const todo = JSON.stringify(cambios);
    expect(todo).not.toMatch(/ia_|_|D-\d|publicacion|borrador"|seccionRara|descartados/);
  });
});

describe('Historial de versiones: notas y quién publicó', () => {
  it('la nota pierde marcadores, migraciones, identificadores, quién lo pidió y títulos internos usados de rótulo', () => {
    expect(
      notaVersionIa(
        'Siembra inicial (migración 071): el contenido con el que atendía el agente al, del código del agente, la base de conocimiento y las decisiones del equipo. Revisar los [VERIFICAR] y [PENDIENTE CLIENTE].',
      ),
    ).toBe('Configuración inicial.');
    expect(notaVersionIa('Corrección de la siembra (072): la identidad ya no fija el trato.')).toBe('Corrección de la carga inicial: la identidad ya no fija el trato.');
    expect(notaVersionIa('Quita de la identidad el párrafo del precio: ya aplica desde «Cómo llevar a agendar» (agente f42509ab)')).toBe(
      'Quita de la identidad el párrafo del precio: ya aplica desde «Cómo llevar a agendar»',
    );
    expect(notaVersionIa('Precio de la asesoría al ofrecer cupos (pedido de Jonathan)')).toBe('Precio de la asesoría al ofrecer cupos');
    expect(notaVersionIa('Precio al ofrecer cupos (pedido de Jonathan)')).toBe('Precio al ofrecer cupos');
    expect(notaVersionIa('Comportamiento: «Si pide una promoción que no está vigente»: la IA ya no la niega.')).toBe('Comportamiento: la IA ya no la niega.');
    const todas = [
      'Siembra inicial (migración 071): x. Revisar los [VERIFICAR] y [PENDIENTE CLIENTE].',
      'y (agente f42509ab)',
      'z (pedido de Jonathan)',
    ].map(notaVersionIa);
    expect(todas.join(' ')).not.toMatch(/\[|\]|migraci|f42509ab|Jonathan|siembra/i);
  });

  it('las versiones seguidas de quien las publicó van juntas, y en los cambios, una sola fila', () => {
    const v = (version: number, publicadaPor: string | null) => ({ version, publicadaPor });
    const tramos = tramosPorActor([v(16, 'siembra inicial'), v(15, 'siembra inicial'), v(6, 'Soporte'), v(5, 'Soporte'), v(3, 'siembra inicial')]);
    expect(tramos.map(t => [t.actor, t.versiones.map(x => x.version)])).toEqual([
      ['Carga inicial', [16, 15]],
      ['Soporte', [6, 5]],
      ['Carga inicial', [3]],
    ]);

    const pub = (version: number, actor: string): EventoHistorialIa => ({
      accion: 'ia_publicada',
      seccion: 'publicacion',
      campos: [{ campo: 'version', antes: version - 1, despues: version }, { campo: 'nota', antes: null, despues: 'Nota larga' }],
      actor,
      ocurridoEn: '2026-11-23T14:00:00.000Z',
    });
    const cambios = cambiosHistorialIa([pub(16, 'siembra inicial'), pub(15, 'siembra inicial'), pub(14, 'siembra inicial'), pub(6, 'Soporte')]);
    expect(cambios.map(c => [c.texto, c.actor, c.veces, c.detalle])).toEqual([
      ['Publicó las versiones 14 a 16', 'Carga inicial', 1, ''],
      ['Publicó la versión 6', 'Soporte', 1, ''],
    ]);
  });
});

describe('Lista del conocimiento sin repeticiones', () => {
  let n = 0;
  const tema = (parcial: Partial<TemaConocimientoIa>): TemaConocimientoIa => ({
    id: `t${++n}`,
    clave: `c${n}`,
    categoria: 'datos_negocio',
    tema: `Tema ${n}`,
    valor: 'Algo',
    palabrasClave: [],
    visibleAgente: true,
    estado: 'vigente',
    fuente: 'base:X',
    orden: n,
    version: 1,
    origen: 'carga',
    actualizadoEn: '2026-11-20T00:00:00.000Z',
    ...parcial,
  });

  it('el mismo texto en varios datos es una fila con «aparece N veces» y cada dato sigue a mano', () => {
    const repetido = 'La asesoría cuesta 300.000 [base:XLSX [62]]';
    const items = [
      tema({ valor: repetido, tema: 'Valor' }),
      tema({ valor: 'La asesoría cuesta 300.000', tema: 'Precio' }),
      tema({ valor: repetido, tema: 'Costo', estado: 'por_confirmar' }),
      tema({ valor: 'Otra cosa' }),
    ];
    const [g] = agruparConocimiento(items);
    expect(g!.total).toBe(4);
    expect(g!.filas.length).toBe(2);
    const fila = g!.filas[0]!;
    expect(fila.entradas.map(e => e.titulo)).toEqual(['Valor', 'Precio', 'Costo']);
    expect(fila.resumen).toBe('La asesoría cuesta 300.000');
    // Estados mezclados: la fila no lleva chip; el desplegable marca solo el distinto.
    expect(fila.estado).toBeNull();
    expect(fila.entradas.map(e => e.estadoPropio)).toEqual([false, false, true]);
  });

  it('la fuente y el estado de la mayoría van una vez en el título del grupo', () => {
    const items = [
      tema({ estado: 'por_confirmar', fuente: 'base:A', valor: 'uno' }),
      tema({ estado: 'por_confirmar', fuente: 'base:B', valor: 'dos' }),
      tema({ estado: 'por_confirmar', fuente: 'negocio: Archivo (docs-nuevos/x.xlsx hoja «Hoja 1» · fila 3)', valor: 'tres' }),
    ];
    const [g] = agruparConocimiento(items);
    // «base:A» y «base:B» se ven igual: «Base de conocimiento».
    expect(g!.fuenteComun).toBe('Base de conocimiento');
    expect(g!.fuenteConExcepciones).toBeTrue();
    expect(g!.filas.map(f => f.fuente)).toEqual([null, null, 'Documentos del negocio']);
    expect(g!.estados).toEqual([{ estado: 'por_confirmar', cantidad: 3 }]);
    expect(g!.filas.every(f => f.estado === null)).toBeTrue();
  });
});
