import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';

/**
 * ninguna pantalla del CRM ni de Chatwoot dice cuánto saldo queda, ni
 * tokens, ni consumo o gasto del modelo o de la voz, ni minutos frente a un cupo. Recorre lo que el negocio lee: las
 * plantillas del panel (.html), los textos de los .ts del panel, las traducciones y los scripts que se cargan en
 * Chatwoot (`public/chatwoot/*.js`). Los comentarios del código no cuentan; los textos que se ven, sí.
 *
 * Desde el segundo tampoco las cifras de dinero de Campañas: costo por mensaje, costo
 * estimado, rentabilidad, tarifa y presupuesto del mes (`DINERO`). Fuera, a propósito: órdenes y pagos de los clientes
 * (su saldo), el ingreso de pagos validados, los precios de servicios y el costo de la asesoría.
 *
 * el saldo y el consumo de cada proveedor de pago SÍ se muestran,
 * en su sitio («Proveedores y claves» y Conexiones › Voz) con su aviso «Avisarme cuando baje de X». Por eso «saldo» y
 * «consumo» ya no están en `PROHIBIDO`; siguen fuera los tokens, el gasto, los topes, los minutos frente a un cupo y el
 * dinero de Campañas.
 */

const FRONT = join(process.cwd(), '..', 'frontend-crm');

/** Lo que no puede leerse en una pantalla. */
const PROHIBIDO = /\btokens\b|\bgast(o|os|a|ar|ando)\b|\bUSD\b|minutos facturados|cuota del mes|minutos de voz|\bde tope\b|tope diario|\bvoz hoy\b/i;

/**
 * Dinero de campañas y del servicio: lo que cuesta un mensaje, su estimación, la rentabilidad y el presupuesto.
 * «por mensaje» solo cuenta junto a una cifra o a un verbo de precio: nombra al negocio los
 * «disparadores por mensaje» (lo que escribe el cliente dispara la regla), que no son dinero.
 */
const DINERO =
  /\bcostos? (por|de cada|del) mensaje|\bcostos? (estimado|aproximado|de la campaña|de las campañas|de la plantilla)|\d[^.]{0,20}\bpor mensaje\b|\b(cuesta|cuestan|cobra|cobran|vale|valen|pagar?|paga|precio|valor)\b[^.]{0,30}\bpor mensaje\b|\btarifas?\b|\bpresupuesto\b[^.]{0,40}\d|\d[^.]{0,20}\bpresupuesto\b|presupuesto del mes|rentabilidad|\bROI\b|\b(USD|COP)\s*(por|\/|x)\s*mensaje|cuesta más que|ir a pagar/i;

/** Carpetas cuyos números son de los clientes (su saldo), no nuestro consumo. */
const PERMITIDAS = [/\/ordenes\//, /\/pagos\//];

function archivos(dir: string, fin: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = join(dir, e.name);
    if (e.isDirectory()) return archivos(ruta, fin);
    return fin.test(e.name) ? [ruta] : [];
  });
}

const rel = (ruta: string) => relative(FRONT, ruta).replace(/\\/g, '/');
const permitida = (ruta: string) => PERMITIDAS.some((p) => p.test(`/${rel(ruta)}`));

/** Sin comentarios de bloque ni de línea (aproximado: basta para el código del panel). */
function sinComentarios(codigo: string): string {
  return codigo.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

/** Literales de texto con al menos un espacio: lo que una persona puede leer (no rutas ni claves). */
function textosDe(codigo: string): string[] {
  const salida: string[] = [];
  for (const m of sinComentarios(codigo).matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    const t = m[1] ?? m[2] ?? m[3] ?? '';
    if (/\s/.test(t)) salida.push(t);
  }
  return salida;
}

/** Lo visible de una plantilla: el texto entre etiquetas y los atributos que se leen. */
function visiblesDeHtml(html: string): string[] {
  const limpio = html.replace(/<!--[\s\S]*?-->/g, ' ');
  const textos = [...limpio.matchAll(/>([^<]+)</g)].map((m) => m[1]!.replace(/\{\{[\s\S]*?\}\}/g, ' '));
  const atributos = [...limpio.matchAll(/\b(texto|title|descripcion|aria-label|placeholder|tema|etiqueta|ayuda|titulo|mensaje)="([^"]*)"/g)].map((m) => m[2]!);
  return [...textos, ...atributos];
}

function hallazgos(lista: { ruta: string; textos: string[] }[]): string[] {
  return lista.flatMap(({ ruta, textos }) =>
    textos.filter((t) => (PROHIBIDO.test(t) && !permitida(ruta)) || DINERO.test(t)).map((t) => `${rel(ruta)}: «${t.trim().slice(0, 120)}»`),
  );
}

describe('las pantallas no dicen saldo, tokens ni consumo', () => {
  it('plantillas del panel (.html)', () => {
    const lista = archivos(join(FRONT, 'src', 'app'), /\.html$/)
      .filter((r) => !permitida(r))
      .map((ruta) => ({ ruta, textos: visiblesDeHtml(readFileSync(ruta, 'utf8')) }));
    assert.ok(lista.length > 50, 'se leyeron las plantillas');
    assert.deepEqual(hallazgos(lista), []);
  });

  it('textos de los .ts del panel (plantillas en línea, ayudas, avisos)', () => {
    const lista = archivos(join(FRONT, 'src', 'app'), /\.ts$/)
      .filter((r) => !/\.spec\.ts$/.test(r) && !permitida(r))
      .map((ruta) => ({ ruta, textos: textosDe(readFileSync(ruta, 'utf8')) }));
    assert.deepEqual(hallazgos(lista), []);
  });

  it('scripts que se cargan en Chatwoot', () => {
    const lista = archivos(join(FRONT, 'public', 'chatwoot'), /\.js$/).map((ruta) => ({ ruta, textos: textosDe(readFileSync(ruta, 'utf8')) }));
    assert.ok(lista.length > 3, 'se leyeron los scripts');
    assert.deepEqual(hallazgos(lista), []);
  });

  it('traducciones: solo el saldo de las órdenes de los clientes', () => {
    const es = JSON.parse(readFileSync(join(FRONT, 'public', 'assets', 'i18n', 'es.json'), 'utf8')) as Record<string, unknown>;
    const malas: string[] = [];
    const recorrer = (o: unknown, camino: string) => {
      if (typeof o === 'string') {
        if (PROHIBIDO.test(o) && !/^ORDENES\./.test(camino) && !/_CON_SALDO$/.test(camino)) malas.push(`${camino}: «${o}»`);
      } else if (o && typeof o === 'object') {
        for (const [k, v] of Object.entries(o)) recorrer(v, camino ? `${camino}.${k}` : k);
      }
    };
    recorrer(es, '');
    assert.deepEqual(malas, []);
  });

  it('el patrón sí atrapa lo que se quitó (no pasa en blanco)', () => {
    for (const t of ['gastar el saldo del modelo', 'hoy 5 millones de tokens', '12.5 USD', 'hoy 5,2 millones de 20 millones de tope (26 %)', 'cuota del mes', 'tope diario']) {
      assert.match(t, PROHIBIDO, t);
    }
    assert.doesNotMatch('Costo de la asesoría', PROHIBIDO);
    // el saldo y el consumo de un proveedor se muestran en su sitio.
    for (const t of ['Saldo', 'El proveedor no informa el saldo.', 'Aviso de saldo guardado.']) {
      assert.doesNotMatch(t, PROHIBIDO, t);
    }
    // Campañas: lo que se quitó también lo atrapa.
    for (const t of [
      'Costo por mensaje: Según la tarifa de Meta.',
      'Categoría Marketing · costo por mensaje: 0,0125',
      'La de marketing cuesta más que la de utilidad.',
      'Presupuesto del mes al 85 %: quedan 3 mensajes',
      '0,0125 USD por mensaje',
      'Rentabilidad',
      'Costo: Mensajes que salieron × tarifa por mensaje.',
      'Ir a pagar',
      'Cada uno cuesta 50 pesos por mensaje.',
      'Meta cobra por mensaje enviado.',
    ]) {
      assert.match(t, DINERO, t);
    }
    for (const t of [
      'Costo de la asesoría',
      'Qué dice cuando le preguntan cuánto cuesta un servicio.',
      'Ingreso',
      'Saldo: 80.000 COP',
      'Se alcanzó el límite de mensajes de campaña de este mes; los envíos siguen el mes próximo.',
      // los disparadores por mensaje no son dinero.
      'Disparadores por mensaje o por situación',
      'Con ese texto no se cumple ningún disparador por mensaje ( 3 probados).',
    ]) {
      assert.doesNotMatch(t, DINERO, t);
    }
  });
});
