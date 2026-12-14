import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Almacen } from './almacen';
import { Configuracion } from './configuracion';
import { Emisor, type Dormir, type Fetch } from './emisor';
import { ControladorGraph } from './http/graph';
import { basicAuth, protegerEscrituras, separarPuertos } from './http/intermedios';
import { ControladorPagina, FETCH } from './http/pagina';
import { Medios } from './medios';
import { Simulador } from './simulador';

export interface Dependencias {
  fetch?: Fetch;
  dormir?: Dormir;
  registrar?: (linea: string) => void;
}

export interface Aplicacion {
  puertoGraph: number;
  puertoPagina: number;
  almacen: Almacen;
  simulador: Simulador;
  cerrar(): Promise<void>;
}

@Module({})
class ModuloSimulador {
  static con(valores: { conf: Configuracion; almacen: Almacen; medios: Medios; simulador: Simulador; fetchFn: Fetch }): DynamicModule {
    return {
      module: ModuloSimulador,
      // La página primero: sus rutas fijas (`/api/…`) se registran antes que las de Graph.
      controllers: [ControladorPagina, ControladorGraph],
      providers: [
        { provide: Configuracion, useValue: valores.conf },
        { provide: Almacen, useValue: valores.almacen },
        { provide: Medios, useValue: valores.medios },
        { provide: Simulador, useValue: valores.simulador },
        { provide: FETCH, useValue: valores.fetchFn },
      ],
    };
  }
}

function escuchar(servidor: Server, puerto: number): Promise<number> {
  return new Promise((resolver, rechazar) => {
    servidor.once('error', rechazar);
    servidor.listen(puerto, '0.0.0.0', () => resolver((servidor.address() as AddressInfo).port));
  });
}

function cerrarServidor(servidor: Server): Promise<void> {
  return new Promise((resolver) => {
    servidor.closeAllConnections?.();
    servidor.close(() => resolver());
  });
}

/**
 * Un proceso, una aplicación Nest y dos servidores HTTP sobre el mismo
 * express: 4300 (Graph, red interna) y 4301 (página, túnel SSH). El intermedio
 * `separarPuertos` decide qué rutas existen en cada uno.
 */
export async function crearAplicacion(conf: Configuracion, dep: Dependencias = {}): Promise<Aplicacion> {
  const fetchFn = dep.fetch ?? fetch;
  const almacen = new Almacen(conf, undefined, dep.registrar);
  almacen.cargar();
  const emisor = new Emisor(conf, fetchFn, dep.dormir);
  const medios = new Medios(conf, almacen, fetchFn);
  const simulador = new Simulador(conf, almacen, emisor, medios, dep.dormir);

  const app = await NestFactory.create<NestExpressApplication>(ModuloSimulador.con({ conf, almacen, medios, simulador, fetchFn }), {
    logger: ['error', 'warn'],
  });
  let puertoGraph = conf.puertoGraph;
  app.use(separarPuertos(conf, almacen, () => puertoGraph));
  app.use(basicAuth(conf, () => puertoGraph));
  app.use(protegerEscrituras(() => puertoGraph));
  app.useStaticAssets(conf.publicoDir, { index: 'index.html' });
  await app.init();

  const express = app.getHttpAdapter().getInstance();
  const servidorGraph = createServer(express);
  const servidorPagina = createServer(express);
  puertoGraph = await escuchar(servidorGraph, conf.puertoGraph);
  const puertoPagina = await escuchar(servidorPagina, conf.puertoPagina);

  const purga = setInterval(() => almacen.purgar(), 10 * 60_000);
  purga.unref();
  const reanudados = simulador.reanudar();
  if (reanudados.length) almacen.traza({ tipo: 'sistema', detalle: `reanudados ${reanudados.length} envíos de estados pendientes` });

  return {
    puertoGraph,
    puertoPagina,
    almacen,
    simulador,
    async cerrar() {
      clearInterval(purga);
      await Promise.all([cerrarServidor(servidorGraph), cerrarServidor(servidorPagina)]);
      await app.close();
      almacen.guardarYa();
    },
  };
}
