/**
 * Foto de perfil: se prepara en el navegador antes de mandarla (066).
 *
 * La persona elige la foto, la encuadra en un círculo (la mueve y la acerca)
 * y lo que queda dentro se recorta en un cuadrado, se reduce a 256×256 en un
 * `<canvas>` y se exporta a WEBP (o JPEG si el navegador no sabe hacer WEBP)
 * con calidad 0,85. Así lo que viaja y se guarda pesa unos 10–40 KB, muy por
 * debajo de los 200 KB que admite el servidor, y la foto original —que puede
 * traer la ubicación en sus metadatos EXIF— nunca sale del equipo: el canvas
 * solo copia los píxeles. El círculo lo pone el avatar al pintarla.
 *
 * El encuadre se mide en «diámetros del círculo» y no en píxeles de pantalla:
 * así el mismo cálculo sirve con el recuadro grande del escritorio y con el
 * pequeño del celular.
 */

/** Tipos que se aceptan al elegir el archivo (también va en el `accept` del input). */
export const TIPOS_FOTO_ACEPTADOS = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** Lo más pesado que se acepta elegir, antes de reducirlo. */
export const FOTO_MAXIMO_ORIGINAL_BYTES = 5 * 1024 * 1024;

/** Lado del cuadrado que se guarda. */
export const FOTO_LADO = 256;

/** Lo que admite el servidor, decodificado (`casos-perfil.ts`, FOTO_MAXIMO_BYTES). */
const FOTO_MAXIMO_SERVIDOR_BYTES = 200 * 1024;

const CALIDAD = 0.85;

/**
 * Zoom 1: el lado corto de la foto mide justo el círculo. Menos dejaría
 * huecos dentro del círculo; más de 4 ya solo enseña píxeles.
 */
export const ZOOM_MINIMO = 1;
export const ZOOM_MAXIMO = 4;

/** Error con un mensaje que se puede enseñar tal cual. */
export class ErrorFoto extends Error {}

/** Foto abierta y lista para encuadrar. `url` vive hasta que se llame a `soltarFoto`. */
export interface FotoAbierta {
  imagen: HTMLImageElement;
  url: string;
  ancho: number;
  alto: number;
}

/**
 * Cómo está puesta la foto detrás del círculo.
 * - `zoom`: 1 = el lado corto cubre el círculo justo.
 * - `x`, `y`: cuánto está corrido el centro de la foto respecto al centro del
 *   círculo, en diámetros (positivo = a la derecha / hacia abajo).
 */
export interface Encuadre {
  zoom: number;
  x: number;
  y: number;
}

/** Parte de la foto original que se queda, en sus píxeles. */
export interface Recorte {
  x: number;
  y: number;
  lado: number;
}

export const ENCUADRE_INICIAL: Encuadre = { zoom: ZOOM_MINIMO, x: 0, y: 0 };

/**
 * Comprueba el archivo elegido sin abrirlo: tipo y peso. Devuelve el mensaje
 * para la persona, o `null` si está bien.
 */
export function revisarArchivoFoto(archivo: Pick<File, 'type' | 'size'>): string | null {
  if (!(TIPOS_FOTO_ACEPTADOS as readonly string[]).includes(archivo.type)) {
    return 'Elige una foto JPG, PNG o WEBP.';
  }
  if (archivo.size > FOTO_MAXIMO_ORIGINAL_BYTES) {
    return 'La foto pesa más de 5 MB. Elige una más liviana.';
  }
  return null;
}

function acotar(valor: number, minimo: number, maximo: number): number {
  return Math.min(maximo, Math.max(minimo, valor));
}

/** El zoom dentro de sus márgenes; un valor que no es número vuelve al mínimo. */
export function limitarZoom(zoom: number): number {
  return Number.isFinite(zoom) ? acotar(zoom, ZOOM_MINIMO, ZOOM_MAXIMO) : ZOOM_MINIMO;
}

/** Lo que mide la foto en pantalla con ese zoom, en diámetros del círculo. */
export function tamanoMostrado(ancho: number, alto: number, zoom: number): { ancho: number; alto: number } {
  const corto = Math.min(ancho, alto);
  return { ancho: (ancho / corto) * zoom, alto: (alto / corto) * zoom };
}

/**
 * Lleva el encuadre a uno válido: zoom en sus márgenes y la foto sin dejar
 * huecos dentro del círculo (el borde de la foto nunca pasa del borde del
 * círculo). Se aplica después de cada gesto.
 */
export function limitarEncuadre(ancho: number, alto: number, encuadre: Encuadre): Encuadre {
  const zoom = limitarZoom(encuadre.zoom);
  const tamano = tamanoMostrado(ancho, alto, zoom);
  const maximoX = (tamano.ancho - 1) / 2;
  const maximoY = (tamano.alto - 1) / 2;
  const x = Number.isFinite(encuadre.x) ? acotar(encuadre.x, -maximoX, maximoX) : 0;
  const y = Number.isFinite(encuadre.y) ? acotar(encuadre.y, -maximoY, maximoY) : 0;
  // `+ 0` evita un `-0` que no cambia nada pero ensucia las comparaciones.
  return { zoom, x: x + 0, y: y + 0 };
}

/** Mueve la foto `dx`, `dy` diámetros y la deja dentro de sus límites. */
export function moverEncuadre(ancho: number, alto: number, encuadre: Encuadre, dx: number, dy: number): Encuadre {
  return limitarEncuadre(ancho, alto, { ...encuadre, x: encuadre.x + dx, y: encuadre.y + dy });
}

/**
 * Cambia el zoom acercando hacia el centro del círculo: lo que está en el
 * centro sigue en el centro. Luego se acota, porque al alejar la foto puede
 * dejar de cubrir el círculo por un lado.
 */
export function cambiarZoom(ancho: number, alto: number, encuadre: Encuadre, zoom: number): Encuadre {
  const nuevo = limitarZoom(zoom);
  const factor = nuevo / limitarZoom(encuadre.zoom);
  return limitarEncuadre(ancho, alto, { zoom: nuevo, x: encuadre.x * factor, y: encuadre.y * factor });
}

/**
 * Qué cuadrado de la foto original queda dentro del círculo con ese encuadre.
 * Con el encuadre inicial es el cuadrado más grande, centrado.
 */
export function recorteDeEncuadre(ancho: number, alto: number, encuadre: Encuadre): Recorte {
  const { zoom, x, y } = limitarEncuadre(ancho, alto, encuadre);
  const tamano = tamanoMostrado(ancho, alto, zoom);
  // Diámetros por cada píxel de la foto original.
  const escala = zoom / Math.min(ancho, alto);
  const lado = Math.min(1 / escala, ancho, alto);
  const izquierda = (tamano.ancho / 2 - x - 0.5) / escala;
  const arriba = (tamano.alto / 2 - y - 0.5) / escala;
  return {
    x: acotar(izquierda, 0, ancho - lado),
    y: acotar(arriba, 0, alto - lado),
    lado,
  };
}

/** Bytes que ocupa un data URL en base64 una vez decodificado. */
export function bytesDeDataUrl(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const relleno = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - relleno;
}

/**
 * Revisa el archivo elegido y lo abre para encuadrarlo. Lanza `ErrorFoto`
 * con un mensaje claro si algo no cuadra. Quien la abre la suelta con
 * `soltarFoto` cuando ya no la necesita.
 */
export async function abrirFoto(archivo: File): Promise<FotoAbierta> {
  const problema = revisarArchivoFoto(archivo);
  if (problema) throw new ErrorFoto(problema);

  const url = URL.createObjectURL(archivo);
  const imagen = await new Promise<HTMLImageElement>((resolver, rechazar) => {
    const elemento = new Image();
    elemento.decoding = 'async';
    // El navegador aplica la orientación EXIF al dibujarla.
    elemento.onload = () => resolver(elemento);
    elemento.onerror = () => {
      URL.revokeObjectURL(url);
      rechazar(new ErrorFoto('No pudimos abrir esa foto. Puede estar dañada; prueba con otra.'));
    };
    elemento.src = url;
  });

  const ancho = imagen.naturalWidth;
  const alto = imagen.naturalHeight;
  if (!ancho || !alto) {
    URL.revokeObjectURL(url);
    throw new ErrorFoto('No pudimos leer esa foto. Prueba con otra.');
  }
  return { imagen, url, ancho, alto };
}

/** Libera la foto abierta (el enlace interno al archivo). */
export function soltarFoto(foto: FotoAbierta): void {
  URL.revokeObjectURL(foto.url);
}

/**
 * Del encuadre elegido al data URL que se manda a `POST /api/perfil/foto`.
 * Lanza `ErrorFoto` si el navegador no puede prepararla o no baja de 200 KB.
 */
export function recortarFoto(foto: FotoAbierta, encuadre: Encuadre): string {
  const lienzo = document.createElement('canvas');
  lienzo.width = FOTO_LADO;
  lienzo.height = FOTO_LADO;
  const contexto = lienzo.getContext('2d');
  if (!contexto) throw new ErrorFoto('Tu navegador no pudo preparar la foto. Prueba con otro.');

  // Fondo blanco: un PNG con transparencia pasado a JPEG quedaría con fondo negro.
  contexto.fillStyle = '#ffffff';
  contexto.fillRect(0, 0, FOTO_LADO, FOTO_LADO);
  contexto.imageSmoothingEnabled = true;
  contexto.imageSmoothingQuality = 'high';
  const { x, y, lado } = recorteDeEncuadre(foto.ancho, foto.alto, encuadre);
  contexto.drawImage(foto.imagen, x, y, lado, lado, 0, 0, FOTO_LADO, FOTO_LADO);

  // `toDataURL` devuelve PNG si no sabe hacer el tipo pedido: se mira el
  // prefijo para saber si salió WEBP y, si no, se pide JPEG.
  let resultado = lienzo.toDataURL('image/webp', CALIDAD);
  if (!resultado.startsWith('data:image/webp')) resultado = lienzo.toDataURL('image/jpeg', CALIDAD);
  if (bytesDeDataUrl(resultado) > FOTO_MAXIMO_SERVIDOR_BYTES) resultado = lienzo.toDataURL('image/jpeg', 0.7);
  if (bytesDeDataUrl(resultado) > FOTO_MAXIMO_SERVIDOR_BYTES) {
    throw new ErrorFoto('No pudimos reducir la foto lo suficiente. Prueba con otra.');
  }
  return resultado;
}
