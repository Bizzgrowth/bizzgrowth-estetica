/**
 * `Content-Disposition: attachment` que aguanta cualquier nombre: una cabecera
 * HTTP no admite caracteres fuera de latin1 (Node lanza ERR_INVALID_CHAR), así
 * que `filename` va en ASCII y el nombre real en `filename*=UTF-8''…` (RFC 6266
 * / RFC 5987), que es el que prefiere Down 5.4.0 (down/net_http.rb:382-384 y
 * utils.rb:8-18) y los navegadores.
 */
export function adjunto(nombre: string): string {
  const ascii = nombre.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'archivo';
  const utf8 = encodeURIComponent(nombre).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
