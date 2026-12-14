/*
 * Comprobantes en cualquier formato: las declaraciones de las dos librerías de conversión que no
 * traen tipos que este proyecto resuelva (`moduleResolution: node`). Solo lo que usa `vision/decodificar.ts`.
 */

/** heic-decode 2.1.0 (libheif-js 1.23.5, WebAssembly; JS puro, sin binarios nativos). */
declare module 'heic-decode' {
  interface ImagenHeic {
    width: number;
    height: number;
    decode(): Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  }
  function decodificar(entrada: { buffer: Uint8Array }): Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  namespace decodificar {
    function all(entrada: { buffer: Uint8Array }): Promise<ImagenHeic[] & { dispose(): void }>;
  }
  export = decodificar;
}

/** unpdf 2.2.1 (PDF.js sin servidor, empaquetado; solo ESM, que Node 24 carga con `require`). Sin el lienzo nativo. */
declare module 'unpdf' {
  interface DocumentoPdf {
    numPages: number;
    destroy?(): Promise<void>;
    cleanup?(): Promise<void>;
  }
  export function getDocumentProxy(datos: Uint8Array, opciones?: Record<string, unknown>): Promise<DocumentoPdf>;
  export function extractText(documento: DocumentoPdf, opciones: { mergePages: false }): Promise<{ totalPages: number; text: string[] }>;
  export function extractImages(documento: DocumentoPdf, pagina: number): Promise<{ data: Uint8Array | Uint8ClampedArray; width: number; height: number; channels?: number }[]>;
}
