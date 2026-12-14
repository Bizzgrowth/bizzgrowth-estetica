import {
  ENCUADRE_INICIAL,
  ErrorFoto,
  FOTO_LADO,
  FOTO_MAXIMO_ORIGINAL_BYTES,
  ZOOM_MAXIMO,
  ZOOM_MINIMO,
  abrirFoto,
  bytesDeDataUrl,
  cambiarZoom,
  limitarEncuadre,
  limitarZoom,
  moverEncuadre,
  recortarFoto,
  recorteDeEncuadre,
  revisarArchivoFoto,
  soltarFoto,
  tamanoMostrado,
  type Recorte,
} from './foto-perfil';

/**
 * Foto de perfil preparada en el navegador (066) y encuadrada por la persona
 * solo JPG, PNG o WEBP, nada de más de 5 MB antes de abrirla,
 * nunca huecos dentro del círculo y 256×256 al guardar. Las imágenes son
 * rectángulos de color dibujados aquí, no fotos de nadie.
 */

/** Un PNG de `ancho`×`alto`: mitad izquierda roja y mitad derecha azul. */
async function pngDe(ancho: number, alto: number): Promise<File> {
  const lienzo = document.createElement('canvas');
  lienzo.width = ancho;
  lienzo.height = alto;
  const contexto = lienzo.getContext('2d')!;
  contexto.fillStyle = '#ff0000';
  contexto.fillRect(0, 0, ancho / 2, alto);
  contexto.fillStyle = '#0000ff';
  contexto.fillRect(ancho / 2, 0, ancho / 2, alto);
  const blob = await new Promise<Blob>(resolver => lienzo.toBlob(b => resolver(b!), 'image/png'));
  return new File([blob], 'prueba.png', { type: 'image/png' });
}

function abrirDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolver, rechazar) => {
    const imagen = new Image();
    imagen.onload = () => resolver(imagen);
    imagen.onerror = rechazar;
    imagen.src = dataUrl;
  });
}

/** Color del píxel central de un data URL. */
async function colorCentral(dataUrl: string): Promise<{ rojo: number; azul: number }> {
  const imagen = await abrirDataUrl(dataUrl);
  const lienzo = document.createElement('canvas');
  lienzo.width = imagen.naturalWidth;
  lienzo.height = imagen.naturalHeight;
  const contexto = lienzo.getContext('2d')!;
  contexto.drawImage(imagen, 0, 0);
  const [rojo, , azul] = contexto.getImageData(Math.floor(lienzo.width / 2), Math.floor(lienzo.height / 2), 1, 1).data;
  return { rojo, azul };
}

function esperarRecorte(real: Recorte, esperado: Recorte): void {
  expect(real.x).toBeCloseTo(esperado.x, 6);
  expect(real.y).toBeCloseTo(esperado.y, 6);
  expect(real.lado).toBeCloseTo(esperado.lado, 6);
}

describe('foto-perfil (066)', () => {
  it('revisarArchivoFoto: acepta JPG, PNG y WEBP hasta 5 MB y explica lo demás', () => {
    expect(revisarArchivoFoto({ type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(revisarArchivoFoto({ type: 'image/png', size: FOTO_MAXIMO_ORIGINAL_BYTES })).toBeNull();
    expect(revisarArchivoFoto({ type: 'image/webp', size: 1 })).toBeNull();
    expect(revisarArchivoFoto({ type: 'image/gif', size: 1000 })).toContain('JPG, PNG o WEBP');
    expect(revisarArchivoFoto({ type: 'image/svg+xml', size: 1000 })).toContain('JPG, PNG o WEBP');
    expect(revisarArchivoFoto({ type: 'image/png', size: FOTO_MAXIMO_ORIGINAL_BYTES + 1 })).toContain('5 MB');
  });

  it('bytesDeDataUrl: cuenta los bytes decodificados con y sin relleno', () => {
    expect(bytesDeDataUrl(`data:image/png;base64,${btoa('abc')}`)).toBe(3);
    expect(bytesDeDataUrl(`data:image/png;base64,${btoa('abcd')}`)).toBe(4);
    expect(bytesDeDataUrl(`data:image/png;base64,${btoa('abcde')}`)).toBe(5);
  });

  describe('encuadre en el círculo', () => {
    it('limitarZoom: entre el mínimo (cubre el círculo) y el máximo; lo que no es número vuelve al mínimo', () => {
      expect(limitarZoom(0.5)).toBe(ZOOM_MINIMO);
      expect(limitarZoom(2.5)).toBe(2.5);
      expect(limitarZoom(99)).toBe(ZOOM_MAXIMO);
      expect(limitarZoom(Number.NaN)).toBe(ZOOM_MINIMO);
    });

    it('tamanoMostrado: con zoom 1 el lado corto mide justo el círculo', () => {
      expect(tamanoMostrado(400, 200, 1)).toEqual({ ancho: 2, alto: 1 });
      expect(tamanoMostrado(200, 500, 1)).toEqual({ ancho: 1, alto: 2.5 });
      expect(tamanoMostrado(300, 300, 2)).toEqual({ ancho: 2, alto: 2 });
    });

    it('limitarEncuadre: el arrastre se detiene en el borde de la foto', () => {
      // Apaisada con zoom 1: se mueve a lo ancho hasta medio diámetro; en alto, nada.
      expect(limitarEncuadre(400, 200, { zoom: 1, x: 5, y: 5 })).toEqual({ zoom: 1, x: 0.5, y: 0 });
      expect(limitarEncuadre(400, 200, { zoom: 1, x: -5, y: -5 })).toEqual({ zoom: 1, x: -0.5, y: 0 });
      // Con zoom 2 hay más margen en los dos ejes.
      expect(limitarEncuadre(400, 200, { zoom: 2, x: 5, y: -5 })).toEqual({ zoom: 2, x: 1.5, y: -0.5 });
      // Un zoom por debajo del mínimo sube al mínimo.
      expect(limitarEncuadre(300, 300, { zoom: 0.2, x: 0, y: 0 })).toEqual({ zoom: 1, x: 0, y: 0 });
    });

    it('moverEncuadre: una foto cuadrada sin zoom no se puede mover; con zoom, sí', () => {
      expect(moverEncuadre(300, 300, ENCUADRE_INICIAL, 0.3, -0.3)).toEqual({ zoom: 1, x: 0, y: 0 });
      expect(moverEncuadre(300, 300, { zoom: 2, x: 0, y: 0 }, 0.3, -0.3)).toEqual({ zoom: 2, x: 0.3, y: -0.3 });
    });

    it('cambiarZoom: acerca hacia el centro del círculo y, al alejar, vuelve a cubrirlo', () => {
      // Lo que estaba en el centro sigue en el centro: el corrimiento escala con el zoom.
      expect(cambiarZoom(400, 200, { zoom: 1, x: 0.25, y: 0 }, 2)).toEqual({ zoom: 2, x: 0.5, y: 0 });
      // Al alejar, el corrimiento que ya no cabe se acota al borde.
      expect(cambiarZoom(400, 200, { zoom: 2, x: 1.5, y: 0.5 }, 1)).toEqual({ zoom: 1, x: 0.5, y: 0 });
      expect(cambiarZoom(400, 200, ENCUADRE_INICIAL, 99).zoom).toBe(ZOOM_MAXIMO);
      expect(cambiarZoom(400, 200, ENCUADRE_INICIAL, 0).zoom).toBe(ZOOM_MINIMO);
    });

    it('recorteDeEncuadre: con el encuadre inicial es el cuadrado más grande, centrado', () => {
      esperarRecorte(recorteDeEncuadre(400, 200, ENCUADRE_INICIAL), { x: 100, y: 0, lado: 200 });
      esperarRecorte(recorteDeEncuadre(200, 500, ENCUADRE_INICIAL), { x: 0, y: 150, lado: 200 });
      esperarRecorte(recorteDeEncuadre(300, 300, ENCUADRE_INICIAL), { x: 0, y: 0, lado: 300 });
    });

    it('recorteDeEncuadre: sigue al arrastre y al zoom', () => {
      // Foto corrida a la derecha: el círculo ve su borde izquierdo.
      esperarRecorte(recorteDeEncuadre(400, 200, { zoom: 1, x: 0.5, y: 0 }), { x: 0, y: 0, lado: 200 });
      esperarRecorte(recorteDeEncuadre(400, 200, { zoom: 1, x: -0.5, y: 0 }), { x: 200, y: 0, lado: 200 });
      // Zoom 2 al centro: la mitad del lado, centrada.
      esperarRecorte(recorteDeEncuadre(300, 300, { zoom: 2, x: 0, y: 0 }), { x: 75, y: 75, lado: 150 });
      // Zoom 2 y arriba a la izquierda del todo.
      esperarRecorte(recorteDeEncuadre(300, 300, { zoom: 2, x: 0.5, y: 0.5 }), { x: 0, y: 0, lado: 150 });
    });

    it('recorteDeEncuadre: nunca se sale de la foto, ni con encuadres fuera de rango', () => {
      const medidas: Array<[number, number]> = [[640, 360], [360, 640], [500, 500], [4032, 3024]];
      for (const [ancho, alto] of medidas) {
        for (const zoom of [0, 1, 1.37, 2.5, 4, 10]) {
          for (const x of [-9, -0.6, 0, 0.42, 9]) {
            for (const y of [-9, -0.3, 0, 0.8, 9]) {
              const recorte = recorteDeEncuadre(ancho, alto, { zoom, x, y });
              expect(recorte.x).toBeGreaterThanOrEqual(0);
              expect(recorte.y).toBeGreaterThanOrEqual(0);
              expect(recorte.x + recorte.lado).toBeLessThanOrEqual(ancho + 1e-6);
              expect(recorte.y + recorte.lado).toBeLessThanOrEqual(alto + 1e-6);
              expect(recorte.lado).toBeGreaterThan(0);
            }
          }
        }
      }
    });
  });

  describe('abrir y recortar', () => {
    it('un archivo de más de 5 MB se rechaza antes de abrirlo', async () => {
      const grande = new File([new Uint8Array(FOTO_MAXIMO_ORIGINAL_BYTES + 1)], 'grande.png', { type: 'image/png' });
      await expectAsync(abrirFoto(grande)).toBeRejectedWith(jasmine.any(ErrorFoto));
    });

    it('un tipo no admitido se rechaza con un mensaje claro', async () => {
      const gif = new File([new Uint8Array(10)], 'animado.gif', { type: 'image/gif' });
      await expectAsync(abrirFoto(gif)).toBeRejectedWithError(ErrorFoto, /JPG, PNG o WEBP/);
    });

    it('un archivo dañado se rechaza sin romper nada', async () => {
      const roto = new File([new Uint8Array([1, 2, 3])], 'roto.png', { type: 'image/png' });
      await expectAsync(abrirFoto(roto)).toBeRejectedWith(jasmine.any(ErrorFoto));
    });

    it('abrirFoto da las medidas reales de la foto', async () => {
      const foto = await abrirFoto(await pngDe(640, 360));
      expect(foto.ancho).toBe(640);
      expect(foto.alto).toBe(360);
      expect(foto.url).toMatch(/^blob:/);
      soltarFoto(foto);
    });

    it('recortarFoto: sale cuadrada de 256×256, en WEBP o JPEG, y por debajo de 200 KB', async () => {
      const foto = await abrirFoto(await pngDe(640, 360));
      const resultado = recortarFoto(foto, ENCUADRE_INICIAL);
      soltarFoto(foto);
      expect(resultado).toMatch(/^data:image\/(webp|jpeg);base64,/);
      const imagen = await abrirDataUrl(resultado);
      expect({ ancho: imagen.naturalWidth, alto: imagen.naturalHeight }).toEqual({ ancho: FOTO_LADO, alto: FOTO_LADO });
      expect(bytesDeDataUrl(resultado)).toBeLessThanOrEqual(200 * 1024);
    });

    it('recortarFoto: guarda la parte que la persona dejó dentro del círculo', async () => {
      const foto = await abrirFoto(await pngDe(640, 360));
      // Corrida a la derecha del todo: el círculo ve la mitad izquierda (roja).
      const izquierda = await colorCentral(recortarFoto(foto, { zoom: 1, x: 9, y: 0 }));
      // Corrida a la izquierda del todo: el círculo ve la mitad derecha (azul).
      const derecha = await colorCentral(recortarFoto(foto, { zoom: 1, x: -9, y: 0 }));
      soltarFoto(foto);
      expect(izquierda.rojo).toBeGreaterThan(izquierda.azul);
      expect(derecha.azul).toBeGreaterThan(derecha.rojo);
    });
  });
});
