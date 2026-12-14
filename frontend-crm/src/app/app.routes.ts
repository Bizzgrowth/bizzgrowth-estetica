import { Routes } from '@angular/router';
import { MainLayoutComponent } from './core/layout/main-layout/main-layout.component';
import { NotFoundComponent } from './core/layout/not-found/not-found.component';
import { authGuard } from './core/guards/auth.guard';
import { inicioGuard, permisoGuard } from './core/guards/permiso.guard';
import { invitadoGuard } from './core/guards/invitado.guard';
import { PERMISO_CONEXIONES, PERMISO_ETIQUETAS, PERMISO_PIPELINE } from '@bizzgrowth-crm/contratos';
import { RUTAS_VIEJAS_IA } from './paginas/panel/ia/rutas-viejas-ia';

export const routes: Routes = [
  {
    path: 'entrar',
    // Con la sesión abierta, volver al login lleva al panel: si no, parecía
    // que el CRM hubiera cerrado la sesión por su cuenta.
    canActivate: [invitadoGuard],
    loadComponent: () =>
      import('./paginas/entrar/entrar.component').then(m => m.EntrarComponent),
  },
  {
    // Pública a propósito: quien va a fijar su contraseña no puede entrar.
    // Lo que la protege es el token del enlace, no la sesión.
    path: 'restablecer',
    loadComponent: () =>
      import('./paginas/restablecer/restablecer.component').then(m => m.RestablecerComponent),
  },
  {
    // activar el código de seguridad, fuera del panel y sin menú. Aquí llega quien ya lo tiene obligatorio y no
    // lo activó (la API responde `mfa_requerida` en todo lo demás) y quien sigue el aviso previo.
    path: 'activar-codigo',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./paginas/activar-codigo/activar-codigo.component').then(m => m.ActivarCodigoComponent),
  },
  {
    // La contraseña que puso otra persona sirve solo para entrar y cambiarla: fuera del panel y sin menú. La guarda de
    // sesión trae aquí a quien tiene la marca, y lleva al panel a quien no (la API responde `contrasena_por_cambiar`).
    path: 'cambiar-contrasena',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./paginas/cambiar-contrasena/cambiar-contrasena.component').then(m => m.CambiarContrasenaComponent),
  },
  {
    path: 'panel',
    component: MainLayoutComponent,
    canActivate: [authGuard],
    children: [
      {
        // El Inicio no es un módulo: la portada de la sesión. Quien tiene un solo módulo entra directo a él.
        path: '',
        canActivate: [inicioGuard],
        loadComponent: () =>
          import('./paginas/panel/inicio/inicio.component').then(m => m.InicioComponent),
      },
      {
        path: 'ejecutivo',
        // Solo quien tiene panel:ejecutivo (la API exige lo mismo): ver permiso.guard.ts.
        canActivate: [permisoGuard('panel:ejecutivo')],
        loadComponent: () =>
          import('./paginas/panel/ejecutivo/ejecutivo.component').then(m => m.EjecutivoComponent),
      },
      {
        path: 'clientes',
        canActivate: [permisoGuard('cliente:leer')],
        loadComponent: () =>
          import('./paginas/panel/clientes/clientes.component').then(m => m.ClientesComponent),
      },
      {
        // Tres vistas por `?vista=`: lista, temperatura y respuesta,
        // todas con el permiso del módulo (`lead:leer`), igual que su API.
        path: 'leads',
        canActivate: [permisoGuard('lead:leer')],
        loadComponent: () => import('./paginas/panel/leads/leads.component').then(m => m.LeadsComponent),
      },
      // Las tareas de hoy y vencidas están en «Tu día», arriba del Inicio: un enlace guardado lleva allí.
      { path: 'para-hoy', redirectTo: '', pathMatch: 'full' },
      // El tablero por temperatura es desde la vista «Por
      // temperatura» de Leads: la ruta vieja lleva allí (un enlace guardado no
      // se rompe). Una redirección no admite guarda; la vista la protege Leads.
      { path: 'pipeline', redirectTo: '/panel/leads?vista=temperatura' },
      {
        // Pipeline: mismo permiso que su API. Desde el
        // es un solo módulo: el tablero y, para quien tiene
        // `pipeline:administrar`, crear y editar pipelines, etapas y
        // disparadores, y las vistas «Equipos» y «Automatizaciones» (`?vista=`).
        path: 'pipeline-asesoras',
        canActivate: [permisoGuard(PERMISO_PIPELINE.leer)],
        loadComponent: () =>
          import('./paginas/pipeline-asesoras/pipeline-asesoras.component').then(
            m => m.PipelineAsesorasComponent,
          ),
      },
      // «Configuración del pipeline» era una página aparte; desde
      // vive en el Pipeline: la ruta vieja lleva allí (un enlace
      // guardado no se rompe). Una redirección no admite guarda; la protege la
      // ruta del Pipeline, y sus vistas de configuración, su permiso.
      { path: 'equipos', redirectTo: '/panel/pipeline-asesoras' },
      // «Asignación y calificación» ya no es una página: quién hace cada servicio se edita en la ficha del
      // servicio y las reglas de temperatura en «Leads › Por temperatura». La ruta vieja lleva a Servicios.
      { path: 'routing', redirectTo: 'servicios', pathMatch: 'full' },
      {
        path: 'seguimiento',
        canActivate: [permisoGuard('protocolo:leer')],
        loadComponent: () =>
          import('./paginas/panel/seguimiento/seguimiento.component').then(
            m => m.SeguimientoComponent,
          ),
      },
      {
        path: 'campanas',
        canActivate: [permisoGuard('campana:leer')],
        loadComponent: () =>
          import('./paginas/panel/campanas/campanas.component').then(m => m.CampanasComponent),
      },
      {
        path: 'agenda',
        canActivate: [permisoGuard('cita:leer')],
        loadComponent: () =>
          import('./paginas/panel/agenda/agenda.component').then(m => m.AgendaComponent),
      },
      {
        // la pestaña «Lo que agenda la IA» del módulo «Agenda» (reglas, cupos, franjas, reservas e historial). La
        // ruta abre con el permiso del módulo; la pestaña pide además `agenda-ia:ver` (su API, lo mismo) y, sin él, vuelve
        // a «Citas». Cambiar las reglas pide `agenda-ia:administrar`.
        path: 'agenda/ia',
        canActivate: [permisoGuard('cita:leer')],
        loadComponent: () => import('./paginas/panel/agenda-ia/agenda-ia.component').then(m => m.AgendaIaComponent),
      },
      {
        // el horario habitual de cada profesional (antes solo por la API). Parte de «Agenda y confirmaciones».
        path: 'agenda/horario-profesionales',
        canActivate: [permisoGuard('cita:leer')],
        loadComponent: () =>
          import('./paginas/panel/agenda/horario-profesionales.component').then(m => m.HorarioProfesionalesComponent),
      },
      {
        // La pestaña «Por confirmar» de la Agenda: citas sin confirmar, recordatorios, llegada y lo que pide el cliente.
        path: 'agenda/por-confirmar',
        canActivate: [permisoGuard('cita:leer')],
        loadComponent: () =>
          import('./paginas/panel/confirmaciones/confirmaciones.component').then(m => m.ConfirmacionesComponent),
      },
      // Ruta anterior de la pestaña «Por confirmar»: un enlace guardado lleva a la pestaña.
      { path: 'confirmaciones', redirectTo: 'agenda/por-confirmar', pathMatch: 'full' },
      {
        path: 'pagos',
        canActivate: [permisoGuard('pago:leer')],
        loadComponent: () =>
          import('./paginas/panel/pagos/pagos.component').then(m => m.PagosComponent),
      },
      {
        path: 'ordenes',
        canActivate: [permisoGuard('orden:leer')],
        loadComponent: () =>
          import('./paginas/panel/ordenes/ordenes.component').then(m => m.OrdenesComponent),
      },
      // Un solo módulo: verlo con `servicio:leer`; crear, editar, borrar y los precios,
      // con `servicio:administrar` (la acción reservada), que la pantalla consulta sin otra ruta.
      {
        path: 'servicios',
        canActivate: [permisoGuard('servicio:leer')],
        loadComponent: () =>
          import('./paginas/panel/servicios/servicios.component').then(
            m => m.ServiciosComponent,
          ),
      },
      // «Catálogo y precios» era un módulo aparte hasta: un enlace guardado lleva a Servicios.
      { path: 'catalogo-precios', redirectTo: 'servicios', pathMatch: 'full' },
      {
        path: 'usuarios',
        canActivate: [permisoGuard('usuario:leer')],
        loadComponent: () =>
          import('./paginas/panel/usuarios/usuarios.component').then(m => m.UsuariosComponent),
      },
      {
        path: 'cuentas',
        canActivate: [permisoGuard('cuenta:leer')],
        loadComponent: () =>
          import('./paginas/panel/cuentas/cuentas.component').then(m => m.CuentasComponent),
      },
      {
        path: 'auditoria',
        canActivate: [permisoGuard('auditoria:leer')],
        loadComponent: () =>
          import('./paginas/panel/auditoria/auditoria.component').then(m => m.AuditoriaComponent),
      },
      // Lo del asistente se ajusta en «Inteligencia artificial»: un enlace guardado a la pantalla vieja lleva allí (una
      // redirección no admite guarda; la protege la categoría).
      { path: 'agente', redirectTo: '/panel/ia', pathMatch: 'full' },
      {
        path: 'ajustes',
        loadComponent: () =>
          import('./paginas/panel/ajustes/ajustes.component').then(m => m.AjustesComponent),
      },
      // Rutas viejas de lo que desde vive en «Inteligencia artificial»
      // (RUTAS_VIEJAS_IA): llevan a la sección y pestaña nuevas, para que ningún
      // enlace guardado quede roto. La sección exige el mismo permiso de siempre.
      // Entre ellas /panel/modelo-agente: «Modelo y protección» es desde el
      // una sección de la categoría, con la misma pantalla y el
      // permiso del módulo (`ia:gestionar`).
      ...RUTAS_VIEJAS_IA.map(r => ({ path: r.ruta, redirectTo: r.destino })),
      // MODULO-IA (contrato 21, v0.2): la categoría «Inteligencia artificial».
      // Cada sección exige el mismo permiso que su ruta del backend (ia-secciones.ts).
      {
        path: 'ia',
        loadChildren: () => import('./paginas/panel/ia/ia.routes').then(m => m.RUTAS_IA),
      },
      // Requerimiento 02 del negocio: catálogo de etiquetas de Chatwoot; mismo permiso que su API (etiqueta:administrar).
      {
        path: 'etiquetas',
        canActivate: [permisoGuard(PERMISO_ETIQUETAS)],
        loadComponent: () => import('./paginas/panel/etiquetas/etiquetas.component').then(m => m.EtiquetasComponent),
      },
      // «Conexiones», una tarjeta por conector (WhatsApp, Facebook, Instagram y los demás); mismo
      // permiso que su API (conexiones:administrar). Las respuestas de Instagram y Facebook viven dentro; la ruta
      // vieja, /panel/redes-sociales, lleva allí.
      {
        path: 'conexiones',
        canActivate: [permisoGuard(PERMISO_CONEXIONES)],
        loadComponent: () => import('./paginas/panel/conexiones/conexiones.component').then(m => m.ConexionesComponent),
      },
      // «Respuestas y reglas» de Instagram y Facebook, con el mismo permiso. La ruta anterior
      // (/panel/conexiones/instagram-facebook) abre la misma pantalla, con la misma guarda, para los enlaces guardados.
      {
        path: 'conexiones/reglas-redes',
        canActivate: [permisoGuard(PERMISO_CONEXIONES)],
        loadComponent: () => import('./paginas/panel/conexiones/reglas-redes/reglas-redes.component').then(m => m.ReglasRedesComponent),
      },
      {
        path: 'conexiones/instagram-facebook',
        canActivate: [permisoGuard(PERMISO_CONEXIONES)],
        loadComponent: () => import('./paginas/panel/conexiones/reglas-redes/reglas-redes.component').then(m => m.ReglasRedesComponent),
      },
      { path: 'redes-sociales', redirectTo: 'conexiones/instagram-facebook', pathMatch: 'full' },
      // F-PRECIOS: los precios por cantidad o zona se editan en la ficha de cada servicio; la ruta vieja lleva allí.
      { path: 'precios', redirectTo: 'servicios', pathMatch: 'full' },
      // «Cotización interna» se eliminó por decisión del
      // usuario: un enlace guardado lleva al Dashboard.
      { path: 'cotizador', redirectTo: '', pathMatch: 'full' },
      // «Agenda de la IA» y «Reglas de la agenda de la IA» eran dos módulos con la misma pantalla; ahora son la
      // pestaña «Lo que agenda la IA» de «Agenda». Los enlaces guardados llevan allí (una redirección no admite guarda;
      // la protege la ruta de destino).
      { path: 'agenda-ia/reglas', redirectTo: '/panel/agenda/ia?ver=reglas', pathMatch: 'full' },
      { path: 'agenda-ia', redirectTo: '/panel/agenda/ia', pathMatch: 'full' },
      // E-P7 (P7): documentos y vencimientos (semáforo, búsqueda, carga, check); mismo permiso que su API.
      {
        path: 'documentos',
        canActivate: [permisoGuard('documento:leer')],
        loadComponent: () => import('./paginas/panel/documentos/documentos.component').then(m => m.DocumentosComponent),
      },
      // La pestaña «Configuración» de Documentos (qué rol ve cada categoría, alarmas, lectura del texto); su permiso.
      {
        path: 'documentos/configuracion',
        canActivate: [permisoGuard('documento:administrar')],
        loadComponent: () =>
          import('./paginas/panel/documentos/configuracion-documental.component').then(m => m.ConfiguracionDocumentalComponent),
      },
      // La ficha de un documento (a ella llevan las fuentes de «Preguntar a la IA»); después de «configuracion».
      {
        path: 'documentos/:id',
        canActivate: [permisoGuard('documento:leer')],
        loadComponent: () => import('./paginas/panel/documentos/ficha-documento.component').then(m => m.FichaDocumentoComponent),
      },
      // E-P3L: leads por temperatura, antigüedad y tiempo
      // de respuesta (solo lectura). Desde es la vista «Por
      // tiempo de respuesta» de Leads: la ruta vieja lleva allí.
      { path: 'leads-sla', redirectTo: '/panel/leads?vista=respuesta' },
      // Promociones: un solo módulo; crear y cambiar es su acción reservada (promociones:administrar).
      {
        path: 'promociones',
        canActivate: [permisoGuard('promociones:ver')],
        loadComponent: () => import('./paginas/panel/promociones/promociones.component').then(m => m.PromocionesComponent),
      },
      // Inventario: productos e insumos por bodega y lote; aprobar ajustes es su acción reservada.
      {
        path: 'inventario',
        canActivate: [permisoGuard('inventario:gestionar')],
        loadComponent: () => import('./paginas/panel/inventario/inventario.component').then(m => m.InventarioComponent),
      },
      // Exportar datos: pantalla propia con su permiso (077).
      {
        path: 'exportar',
        canActivate: [permisoGuard('exportar:gestionar')],
        loadComponent: () => import('./paginas/panel/ajustes/exportar-datos.component').then(m => m.ExportarDatosComponent),
      },
    ],
  },
  {
    // Pipeline de las asesoras dentro de una conversación de Chatwoot
    // (Dashboard App «Pipeline asesoras»). Sin authGuard a
    // propósito: dentro del iframe no se puede mandar a /entrar; la página pide
    // la sesión ella misma. La protegen la sesión del CRM en la API y la
    // cabecera frame-ancestors de nginx.conf.
    path: 'chatwoot-pipeline',
    loadComponent: () =>
      import('./paginas/chatwoot-pipeline/chatwoot-pipeline.component').then(
        m => m.ChatwootPipelineComponent,
      ),
  },
  // «Respuestas de la IA» dentro de una conversación de Chatwoot
  // (Dashboard App). Mismo patrón que /chatwoot-pipeline: sin
  // authGuard, sesión del CRM en la API y frame-ancestors en nginx.conf.
  {
    path: 'chatwoot-respuestas-ia',
    loadComponent: () =>
      import('./paginas/chatwoot-respuestas-ia/chatwoot-respuestas-ia.component').then(
        m => m.ChatwootRespuestasIaComponent,
      ),
  },
  // «Instrucciones de la IA» dentro de Chatwoot (Dashboard App, solo
  // lectura). Mismo patrón que /chatwoot-respuestas-ia: sin authGuard, sesión
  // del CRM en la API (`ia:gestionar`) y frame-ancestors en nginx.conf.
  {
    path: 'chatwoot-prompt-ia',
    loadComponent: () =>
      import('./paginas/chatwoot-prompt-ia/chatwoot-prompt-ia.component').then(m => m.ChatwootPromptIaComponent),
  },
  // «Servicios y claves» dentro de Chatwoot (Dashboard App). Mismo patrón que
  // /chatwoot-respuestas-ia: sin authGuard, sesión del CRM en la API y frame-ancestors en nginx.conf.
  {
    path: 'chatwoot-claves',
    loadComponent: () =>
      import('./paginas/chatwoot-claves/chatwoot-claves.component').then(m => m.ChatwootClavesComponent),
  },
  // R3 F-CW-CAMP: «Campañas» dentro de Chatwoot (Dashboard App): campañas, segmentos y
  // plantillas del CRM. Mismo patrón que /chatwoot-claves: sin authGuard, sesión del CRM en la API
  // (campana:leer) y frame-ancestors en nginx.conf.
  {
    path: 'chatwoot-campanas',
    loadComponent: () =>
      import('./paginas/chatwoot-campanas/chatwoot-campanas.component').then(m => m.ChatwootCampanasComponent),
  },
  { path: '', redirectTo: 'panel', pathMatch: 'full' },
  { path: '**', component: NotFoundComponent },
];
