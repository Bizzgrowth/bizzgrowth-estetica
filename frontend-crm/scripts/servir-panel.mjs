#!/usr/bin/env node
// sirve el panel COMPILADO (`dist/crm-negocio/browser`) como en producción, para medirlo con
// `rendimiento.mjs`: los archivos estáticos con la ruta de Angular de reserva (index.html), /api reenviado a la API
// (como `nginx.conf`) y, como el Caddy de producción (`ops/compose/prod/borde/Caddyfile`, `encode gzip`), gzip para
// quien lo acepte. Solo para medir en local: no es el servidor de producción.
//
// Uso: node frontend-crm/scripts/servir-panel.mjs   (PUERTO=4420, API=http://127.0.0.1:4410, DIST=…)

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

const AQUI = fileURLToPath(new URL('.', import.meta.url));
const DIST = resolve(process.env.DIST ?? join(AQUI, '..', 'dist', 'crm-negocio', 'browser'));
const PUERTO = Number(process.env.PUERTO ?? 4420);
const API = new URL(process.env.API ?? 'http://127.0.0.1:4410');
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webp': 'image/webp' };
const COMPRIMIBLE = /^(text\/|application\/json|image\/svg)/;

function conGzip(req, res, estado, cabeceras, origen) {
  const tipo = String(cabeceras['content-type'] ?? '');
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && COMPRIMIBLE.test(tipo) && !cabeceras['content-encoding']) {
    delete cabeceras['content-length'];
    res.writeHead(estado, { ...cabeceras, 'content-encoding': 'gzip', vary: 'Accept-Encoding' });
    origen.pipe(createGzip({ level: 5 })).pipe(res);
  } else {
    res.writeHead(estado, cabeceras);
    origen.pipe(res);
  }
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname.startsWith('/api/')) {
    const ida = request(
      { host: API.hostname, port: API.port, path: req.url, method: req.method, headers: { ...req.headers, host: API.host, 'accept-encoding': 'identity', 'x-forwarded-for': req.socket.remoteAddress ?? '' } },
      vuelta => conGzip(req, res, vuelta.statusCode ?? 502, { ...vuelta.headers }, vuelta),
    );
    ida.on('error', () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(ida);
    return;
  }
  let archivo = normalize(join(DIST, decodeURIComponent(url.pathname)));
  if (!archivo.startsWith(DIST) || !existsSync(archivo) || statSync(archivo).isDirectory()) archivo = join(DIST, 'index.html');
  const cabeceras = { 'content-type': TIPOS[extname(archivo)] ?? 'application/octet-stream' };
  conGzip(req, res, 200, cabeceras, createReadStream(archivo));
}).listen(PUERTO, '127.0.0.1', () => console.log(`Panel en http://127.0.0.1:${PUERTO} (dist ${DIST}, API ${API.origin})`));
