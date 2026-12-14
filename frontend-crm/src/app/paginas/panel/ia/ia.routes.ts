import { inject } from '@angular/core';
import { Router, type CanActivateFn, type Routes } from '@angular/router';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { IaEstado, permisosIa } from './ia-estado.service';
import { PROVEEDOR_IA } from './ia-proveedor';
import { ENTRADAS_IA, entradaIa, primeraRutaIa, seccionAbierta } from './ia-secciones';
import { SECCIONES_IA_QUITADAS, SECCIONES_IA_RENOMBRADAS } from './rutas-viejas-ia';

/** Lo que se dice al abrir por enlace una sección que es solo de la plataforma. */
export const AVISO_SECCION_PLATAFORMA = 'Esa sección no está disponible para tu rol. Te llevamos a «Comportamiento».';

/**
 * Guarda de una sección: el único permiso del módulo (`ia:gestionar`), el
 * mismo que exige el backend en todas sus rutas. Sin él, al inicio del panel,
 * como si el módulo no existiera. «Avanzado (plataforma)» exige además un perfil de la plataforma: quien tiene el módulo
 * pero no ese perfil va a la primera sección, con un aviso que dice por qué (no al inicio sin decir nada).
 */
export const guardaSeccionIa = (ruta: string): CanActivateFn => () => {
  const sesion = inject(SesionService);
  const permisos = permisosIa(p => sesion.puede(p), sesion.usuario()?.rol ?? null);
  const entrada = entradaIa(ruta);
  if (seccionAbierta(entrada, permisos)) return true;
  const primera = primeraRutaIa(permisos);
  if (entrada?.soloPlataforma && primera) {
    inject(NotificadorService).aviso(AVISO_SECCION_PLATAFORMA);
    return inject(Router).parseUrl(`/panel/ia/${primera}`);
  }
  return inject(Router).parseUrl('/panel');
};

/** Entrar a la categoría exige el permiso del módulo. */
export const guardaCategoriaIa: CanActivateFn = () => {
  const permisos = permisosIa(p => inject(SesionService).puede(p));
  return primeraRutaIa(permisos) ? true : inject(Router).parseUrl('/panel');
};

/** `/panel/ia` sin sección: a la primera que el rol puede abrir; sin ninguna, al inicio del panel. */
export const irAPrimeraSeccionIa: CanActivateFn = () => {
  const primera = primeraRutaIa(permisosIa(p => inject(SesionService).puede(p)));
  return inject(Router).parseUrl(primera ? `/panel/ia/${primera}` : '/panel');
};

type Cargar = NonNullable<Routes[number]['loadComponent']>;

/** La pantalla de cada sección, por su ruta. */
export const CARGAR_SECCION_IA: Readonly<Record<string, Cargar>> = {
  comportamiento: () => import('./secciones/comportamiento.component').then(m => m.ComportamientoIaComponent),
  'protocolos-de-la-ia': () => import('./secciones/servicios.component').then(m => m.ServiciosIaComponent),
  responsables: () => import('./secciones/responsables.component').then(m => m.ResponsablesIaComponent),
  'datos-para-agendar': () => import('./secciones/datos-agendar.component').then(m => m.DatosAgendarIaComponent),
  'conocimiento-del-negocio': () => import('./secciones/conocimiento.component').then(m => m.ConocimientoIaComponent),
  asesoria: () => import('./secciones/asesoria.component').then(m => m.AsesoriaIaComponent),
  'preguntas-sin-respuesta': () => import('./secciones/preguntas.component').then(m => m.PreguntasIaComponent),
  'material-para-enviar': () => import('./secciones/material.component').then(m => m.MaterialIaComponent),
  'respuestas-rapidas-de-chatwoot': () => import('./secciones/respuestas-rapidas.component').then(m => m.RespuestasRapidasIaComponent),
  'datos-del-negocio': () => import('./secciones/negocio.component').then(m => m.NegocioIaComponent),
  'alertas-al-turno': () => import('./secciones/alertas-turno.component').then(m => m.AlertasTurnoIaComponent),
  'voz-y-fotos': () => import('./secciones/voz.component').then(m => m.VozIaComponent),
  'mensajes-fijos': () => import('./secciones/mensajes-fijos.component').then(m => m.MensajesFijosIaComponent),
  'asistente-de-documentos': () => import('./secciones/asistente-documentos.component').then(m => m.AsistenteDocumentosIaComponent),
  'solicitudes-de-datos': () => import('./secciones/datos-personales.component').then(m => m.DatosPersonalesIaComponent),
  // «Modelo y protección» es la pantalla de siempre (Alex), aquí como una sección más: no se duplica.
  'modelo-y-proteccion': () => import('../modelo-agente/modelo-agente.component').then(m => m.ModeloAgenteComponent),
  // «Proveedores y claves» es la pantalla de siempre de «Servicios y claves» (antes /panel/claves).
  'proveedores-y-claves': () => import('../claves/claves.component').then(m => m.ClavesComponent),
  // «Qué ve» y «Qué hizo» juntan, cada una, dos pantallas de antes (ver sus componentes).
  'que-ve-la-ia': () => import('./transparencia/que-ve-seccion.component').then(m => m.QueVeSeccionIaComponent),
  'que-hizo-la-ia': () => import('./transparencia/que-hizo-seccion.component').then(m => m.QueHizoSeccionIaComponent),
  probar: () => import('./transparencia/probar.component').then(m => m.ProbarIaComponent),
  'historial-de-versiones': () => import('./secciones/historial.component').then(m => m.HistorialIaComponent),
  // Los ajustes técnicos que solo maneja la plataforma: el negocio no los ve.
  'avanzado-plataforma': () => import('./secciones/avanzado-plataforma.component').then(m => m.AvanzadoPlataformaIaComponent),
};

const seccion = (ruta: string, cargar: Cargar | undefined): Routes[number] => ({
  path: ruta,
  canActivate: [guardaSeccionIa(ruta)],
  loadComponent: cargar,
});

export const RUTAS_IA: Routes = [
  {
    path: '',
    canActivate: [guardaCategoriaIa],
    // El backend del módulo y el estado del borrador son uno para toda la categoría.
    providers: [PROVEEDOR_IA, IaEstado],
    loadComponent: () => import('./ia.component').then(m => m.IaComponent),
    children: [
      // A la primera sección que el rol puede abrir. Es una guarda y no un
      // `redirectTo` con función a propósito: el `redirectTo` corre al reconocer
      // la ruta, antes de que `authGuard` cargue la sesión, y al abrir
      // /panel/ia en una pestaña nueva (o tras recargar) no veía ningún permiso
      // y mandaba al inicio. La guarda corre después de la del panel.
      { path: '', pathMatch: 'full', canActivate: [irAPrimeraSeccionIa], children: [] },
      // Una ruta por sección, en el orden del menú lateral (ENTRADAS_IA).
      ...ENTRADAS_IA.map(e => seccion(e.ruta, CARGAR_SECCION_IA[e.ruta])),
      // Las rutas de antes llevan a la de su título (rutas-viejas-ia.ts).
      ...Object.entries(SECCIONES_IA_RENOMBRADAS).map(([vieja, nueva]) => ({ path: vieja, redirectTo: nueva })),
      // las secciones quitadas llevan a la página donde vive ese dato.
      ...Object.entries(SECCIONES_IA_QUITADAS).map(([vieja, destino]) => ({ path: vieja, redirectTo: destino })),
      { path: '**', redirectTo: '' },
    ],
  },
];
