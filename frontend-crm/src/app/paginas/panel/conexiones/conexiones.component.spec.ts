import { ApplicationRef, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import {
  PASOS_CONECTOR,
  type AppMetaConexion,
  type CodigoPermiso,
  type CuentaMetaConexion,
  type EstadoConexiones,
  type VistaConector,
  type VistaAvisosPlataforma,
  type VistaCopiaExterna,
} from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { ConectoresService, type ServicioConRuta } from './conectores.service';
import { ConexionesComponent } from './conexiones.component';
import { ConexionesService } from './conexiones.service';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { ReglasRedesComponent } from './reglas-redes/reglas-redes.component';
import { RedesSocialesService } from './redes-sociales/redes-sociales.service';
import type { EstadoRedesSociales, InterruptorVista, PantallaInterruptor, ReglaPalabraClave, VistaVozElevenlabs } from '@bizzgrowth-crm/contratos';

/** Los interruptores del negocio de «Anuncios». */
const INTERRUPTORES_CONEXIONES: Partial<Record<PantallaInterruptor, InterruptorVista[]>> = {
  'conexiones-meta': [
    { clave: 'atribucion_anuncios', titulo: 'Guardar de qué anuncio llegó cada lead', ayuda: 'Para medir qué anuncio trae clientes.', encendido: false, editable: true, origen: 'crm', motivo: null, confirmar: null, conInterruptor: true, parametros: [], cambiadoEn: null, cambiadoPor: null },
  ],
};

/**
 * «Conexiones». Cada conector es una fila a todo lo ancho, en seis grupos (WhatsApp, Redes, Voz, Cobros,
 * Agenda negocio y Copias y avisos). WhatsApp: las líneas de Chatwoot con su IA, la API oficial con su formulario de tres datos, el QR que
 * enlaza a Chatwoot, «Registrar en el CRM», «Quitar esta línea» y quién puede conectar números (compacto, con búsqueda).
 * Redes: la app de Meta (paso 1) y las páginas y cuentas (paso 2), sin «lo hace el equipo técnico». Ningún texto cita
 * anexos, artículos ni decisiones. Un rol que solo lee no ve nada que escriba. Datos [EJEMPLO].
 */

const CLAVE = `EAAPAGINA${'p'.repeat(40)}`;

function estadoBase(): EstadoConexiones {
  return {
    whatsapp: {
      chatwoot: 'conectado',
      lineas: [
        {
          bandejaId: 4,
          nombre: 'WhatsApp 304 [EJEMPLO]',
          numero: '+57 300 000 0304',
          tipo: 'oficial',
          conexion: { estado: 'conectada', motivo: 'Entró un mensaje en las últimas 24 h.' },
          ia: { disponible: true, encendida: true },
          crm: { entrada: 'fija', cambiable: false },
          quitar: { disponible: false, motivo: 'Es una de las líneas principales del negocio.' },
          editar: { disponible: false, motivo: 'Es una de las líneas principales del negocio.' },
          enlaceChatwoot: 'https://chat.ejemplo.co/app/accounts/1/settings/inboxes/4',
          meta: { activo: false, cambiadoEn: null, cambiadoPor: null, envioReal: false, falta: ['cuenta', 'linea'] },
        },
        {
          bandejaId: 7,
          nombre: 'WhatsApp QR · Sede [EJEMPLO]',
          numero: null,
          tipo: 'qr',
          conexion: { estado: 'sin-actividad', motivo: 'Ningún mensaje entrante en las últimas 24 h.' },
          ia: { disponible: false, encendida: null },
          crm: { entrada: 'no', cambiable: true },
          quitar: { disponible: true, motivo: null },
          editar: { disponible: false, motivo: 'Una línea por QR no cambia de nombre.' },
          enlaceChatwoot: 'https://chat.ejemplo.co/app/accounts/1/settings/inboxes/7',
          meta: { activo: false, cambiadoEn: null, cambiadoPor: null, envioReal: false, falta: ['cuenta', 'linea'] },
        },
      ],
      quienConecta: {
        personas: [
          { nombre: 'Gestión [EJEMPLO]', rol: 'Gestión del negocio', chatwoot: 'vinculada' },
          { nombre: 'Otra gestión [EJEMPLO]', rol: 'Gestión del negocio', chatwoot: 'sin_vincular' },
        ],
        respaldo: 1,
      },
      limites: { qr: { enUso: 1, maximo: 10 }, oficial: { enUso: 1 } },
      agregarOficial: { activo: true, motivo: null },
      puedeCambiarIa: true,
      enlaceChatwoot: 'https://chat.ejemplo.co/app/accounts/1/settings/inboxes/list',
      medidoEn: '2026-11-23T15:00:00.000Z',
      meta: {
        general: { estado: 'activo', paginaConfigurada: true, contactoPrueba: true },
        cuenta: { activo: false, cambiadoEn: null, cambiadoPor: null },
        codigoPrueba: 'TEST12345',
        avisosMarketing: 1,
      },
    },
    meta: metaNueva(false),
  };
}

/** `meta` de la API de Meta: la app (con si Chatwoot ya la tiene) y las cuentas. */
function metaNueva(configurada: boolean, cuentas: Partial<CuentaMetaConexion>[] = [], chatwoot: AppMetaConexion['chatwoot'] = 'pendiente'): EstadoConexiones['meta'] {
  const app: AppMetaConexion = configurada
    ? {
        configurada: true,
        appIdFinal: '4321',
        appNombre: 'App del negocio [EJEMPLO]',
        secretoTermina: 'abcd',
        guardadaEn: '2026-11-24T15:00:00.000Z',
        guardadaPor: 'Gestión [EJEMPLO]',
        chatwoot,
        webhook: { url: 'https://crm.ejemplo.co/api/webhooks/meta', tokenVerificacion: 'Verifica-EJEMPLO-0123456789abcdef' },
      }
    : { configurada: false, appIdFinal: null, appNombre: null, secretoTermina: null, guardadaEn: null, guardadaPor: null, chatwoot: 'sin_dato', webhook: null };
  return {
    pagina: null,
    paginas: [],
    bandejas: [],
    chatwoot: 'sin_bandejas',
    origen: null,
    faltaTecnico: [],
    app,
    cuentas: cuentas.map(c => ({
      id: 'x',
      canal: 'facebook',
      nombre: 'Cuenta [EJEMPLO]',
      bandejaId: null,
      paginaId: null,
      instagramId: null,
      instagramUsuario: null,
      estado: 'conectada',
      motivo: null,
      claveTermina: null,
      origen: 'crm',
      ia: { disponible: false, encendida: null },
      enlaceChatwoot: null,
      ...c,
    })),
  };
}

/** Los conectores recién instalados: Mercado Pago sin datos. */
function vistaConector(servicio: ServicioConRuta): VistaConector {
  const base = { estado: 'apagado' as const, resumen: 'Apagada.', encendido: false, origen: 'ninguno' as const, faltan: [], ultimaPrueba: null, actualizadoEn: null, actualizadoPor: null };
  if (servicio === 'mercadopago') {
    return {
      ...base,
      servicio,
      estado: 'pendiente',
      resumen: 'Cobros con enlace de pago. Hoy los enlaces son de prueba: no se cobra nada de verdad.',
      datos: { tokenGuardado: false, huellaToken: null, claveAvisosGuardada: false, huellaClaveAvisos: null, direccionAvisos: null, cobrosReales: false },
    };
  }
  if (servicio === 'google_ads') {
    return {
      ...base,
      servicio,
      estado: 'pendiente',
      resumen: 'Sin conectar: no se envía nada a Google Ads.',
      datos: {
        idCliente: null,
        acciones: { lead_calificado: null, asesoria_agendada: null, asesoria_asistida: null, compra: null },
        cuentaServicio: { guardada: false, correo: null },
        lineasApagadas: [],
        envios: [],
        ultimoFallo: null,
        enviosReales: false,
      },
    };
  }
  throw new Error(`Servicio sin vista de prueba: ${servicio}`);
}

const AVISOS: VistaAvisosPlataforma = { destinatarios: ['guardia@ejemplo.test'], actualizadoEn: '2026-11-25T15:00:00.000Z', actualizadoPor: 'Administración [EJEMPLO]', maximo: 10 };
/** La voz de la IA con su plan: 12.000 de 30.000 créditos usados y un aviso por debajo de 20.000 (cruzado). */
const VOZ: VistaVozElevenlabs = {
  estado: 'conectado' as const,
  resumen: '12.000 de 30.000 créditos usados en este periodo del plan.',
  huellaClave: 'YY34',
  rutaClave: '/panel/ia/proveedores-y-claves',
  saldo: {
    disponible: true,
    valor: 18000,
    moneda: 'créditos',
    leidoEn: '2026-11-28T15:00:00.000Z',
    motivo: null,
    consumo: { usado: 12000, limite: 30000, unidad: 'créditos', renuevaEn: '2026-12-01T05:00:00.000Z' },
    paginaFacturacion: 'https://elevenlabs.io/app/subscription',
  },
  umbralAviso: { valor: 20000, moneda: 'créditos', actualizadoEn: '2026-11-28T15:00:00.000Z', actualizadoPor: 'Gerencia [EJEMPLO]', destinatarios: 1 },
  bajoUmbral: true,
};
const COPIA: VistaCopiaExterna = { activa: false, bucket: null, cuentaServicio: { guardada: false, correo: null }, hora: '04:00', retencion: { diarias: 7, semanales: 4, mensuales: 6 }, ultima: null };

describe('ConexionesComponent', () => {
  let fixture: ComponentFixture<ConexionesComponent>;
  let servicio: Record<
    | 'leer'
    | 'cambiarIa'
    | 'cambiarCrm'
    | 'editarOficial'
    | 'resumenQuitar'
    | 'quitarLinea'
    | 'probarNumeroOficial'
    | 'conectarNumeroOficial'
    | 'guardarAppMeta'
    | 'probarAppMeta'
    | 'quitarAppMeta'
    | 'conectarCuentaMeta'
    | 'quitarCuentaMeta'
    | 'cambiarMetaLinea'
    | 'cambiarMetaCuenta'
    | 'probarMetaLinea',
    jasmine.Spy
  >;
  let notificador: { exito: jasmine.Spy; error: jasmine.Spy; aviso: jasmine.Spy };
  let dialogo: { open: jasmine.Spy };
  let servicioInterruptores: { dePantalla: jasmine.Spy; cambiar: jasmine.Spy };
  /** Lo que responde la voz (ElevenLabs); cada prueba arranca con `VOZ`. */
  let conectoresVoz: VistaVozElevenlabs = VOZ;
  afterEach(() => (conectoresVoz = VOZ));
  let conectores: Record<
    'vista' | 'guardar' | 'probar' | 'vistaCopiaExterna' | 'guardarCopiaExterna' | 'probarCopiaExterna' | 'vistaAvisosPlataforma' | 'guardarAvisosPlataforma' | 'vistaElevenlabs' | 'guardarUmbral',
    jasmine.Spy
  >;

  async function montar(opciones: { estado?: EstadoConexiones; permisos?: CodigoPermiso[]; soloLectura?: boolean } = {}): Promise<void> {
    const inicial = opciones.estado ?? estadoBase();
    const permisos = opciones.permisos ?? ['conexiones:administrar'];
    servicio = {
      leer: jasmine.createSpy('leer').and.returnValue(of(structuredClone(inicial))),
      cambiarIa: jasmine.createSpy('cambiarIa').and.returnValue(of(structuredClone(inicial))),
      cambiarCrm: jasmine.createSpy('cambiarCrm').and.callFake(() => {
        const e = structuredClone(inicial);
        e.whatsapp.lineas[1]!.crm = { entrada: 'si', cambiable: true };
        return of(e);
      }),
      resumenQuitar: jasmine.createSpy('resumenQuitar').and.returnValue(of({ bandejaId: 7, nombre: 'WhatsApp QR · Sede [EJEMPLO]', tipo: 'qr', conversaciones: 3, leads: 1, contactos: 2 })),
      quitarLinea: jasmine.createSpy('quitarLinea').and.returnValue(
        of({
          completo: true,
          pasos: [
            { paso: 'desconectar', estado: 'hecho', detalle: null },
            { paso: 'chatwoot', estado: 'hecho', detalle: null },
            { paso: 'crm', estado: 'hecho', detalle: null },
            { paso: 'evolution', estado: 'hecho', detalle: null },
          ],
          conteos: { conversaciones: 3, contactosBorrados: 2, contactosConservados: 0, leadsBorrados: 1, leadsConservados: 0 },
        }),
      ),
      probarNumeroOficial: jasmine.createSpy('probarNumeroOficial').and.returnValue(of({ numero: '+57 301 000 0020', nombreVerificado: 'Negocio', nombrePropuesto: 'WhatsApp +57 301 000 0020' })),
      conectarNumeroOficial: jasmine
        .createSpy('conectarNumeroOficial')
        .and.returnValue(of({ linea: { bandejaId: 20, nombre: 'WhatsApp +57 301 000 0020', numero: '+573010000020' }, estado: { conectado: true, motivo: null } })),
      editarOficial: jasmine.createSpy('editarOficial').and.callFake(() => of(structuredClone(inicial))),
      guardarAppMeta: jasmine.createSpy('guardarAppMeta').and.returnValue(of({})),
      probarAppMeta: jasmine.createSpy('probarAppMeta').and.returnValue(of({ appIdFinal: '4321', appNombre: 'App del negocio [EJEMPLO]' })),
      quitarAppMeta: jasmine.createSpy('quitarAppMeta').and.returnValue(of({})),
      conectarCuentaMeta: jasmine.createSpy('conectarCuentaMeta').and.returnValue(of({})),
      quitarCuentaMeta: jasmine.createSpy('quitarCuentaMeta').and.returnValue(of({})),
      // activar la línea 7 con la capa Negocio apagada: queda activa y «Falta activar: Negocio».
      cambiarMetaLinea: jasmine.createSpy('cambiarMetaLinea').and.callFake((bandeja: number, encendido: boolean) => {
        const e = structuredClone(inicial);
        const l = e.whatsapp.lineas.find(x => x.bandejaId === bandeja)!;
        l.meta = { ...l.meta, activo: encendido, falta: e.whatsapp.meta.cuenta.activo ? (encendido ? [] : ['linea']) : encendido ? ['cuenta'] : ['cuenta', 'linea'] };
        l.meta.envioReal = l.meta.falta.length === 0;
        return of(e);
      }),
      cambiarMetaCuenta: jasmine.createSpy('cambiarMetaCuenta').and.returnValue(of({})),
      probarMetaLinea: jasmine.createSpy('probarMetaLinea').and.returnValue(
        of({
          bandejaId: 7,
          codigoPrueba: 'TEST12345',
          pagina: { estado: 200, recibido: true, mensaje: 'La página del negocio recibió la prueba.' },
          meta: { encontrado: true, estado: 200, eventosRecibidos: 1, fbtraceId: 'AbC123', duplicado: false, error: null },
          probadoEn: '2026-11-24T15:00:00.000Z',
        }),
      ),
    };
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };
    conectores = {
      vista: jasmine.createSpy('vista').and.callFake((s: ServicioConRuta) => of(vistaConector(s))),
      guardar: jasmine.createSpy('guardar'),
      probar: jasmine.createSpy('probar'),
      vistaCopiaExterna: jasmine.createSpy('vistaCopiaExterna').and.returnValue(of(COPIA)),
      guardarCopiaExterna: jasmine.createSpy('guardarCopiaExterna'),
      probarCopiaExterna: jasmine.createSpy('probarCopiaExterna'),
      vistaAvisosPlataforma: jasmine.createSpy('vistaAvisosPlataforma').and.returnValue(of(AVISOS)),
      guardarAvisosPlataforma: jasmine.createSpy('guardarAvisosPlataforma'),
      vistaElevenlabs: jasmine.createSpy('vistaElevenlabs').and.callFake(() => of(conectoresVoz)),
      guardarUmbral: jasmine.createSpy('guardarUmbral').and.callFake((_s: string, valor: number | null) =>
        of({ ...VOZ, umbralAviso: { ...VOZ.umbralAviso, valor }, bajoUmbral: valor !== null && (VOZ.saldo.valor ?? 0) < valor }),
      ),
    };
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(true) })) };
    servicioInterruptores = {
      dePantalla: jasmine.createSpy('dePantalla').and.callFake((p: PantallaInterruptor) => of(INTERRUPTORES_CONEXIONES[p] ?? [])),
      cambiar: jasmine.createSpy('cambiar').and.callFake((clave: string) => of(INTERRUPTORES_CONEXIONES['conexiones-meta']!.map(i => (i.clave === clave ? { ...i, encendido: true } : i)))),
    };
    await TestBed.configureTestingModule({
      imports: [ConexionesComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ConexionesService, useValue: servicio },
        { provide: ConectoresService, useValue: conectores },
        { provide: NotificadorService, useValue: notificador },
        { provide: MatDialog, useValue: dialogo },
        { provide: InterruptoresService, useValue: servicioInterruptores },
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            soloLectura: () => opciones.soloLectura === true,
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    }).compileComponents();
    // Los conectores usan MatDialog desde su propio inyector (MatDialogModule): se reemplaza en el raíz y en cada uno.
    TestBed.overrideProvider(MatDialog, { useValue: dialogo });
    fixture = TestBed.createComponent(ConexionesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const todas = (p: string, dentro: ParentNode = raiz()) => Array.from(dentro.querySelectorAll<HTMLElement>(`[data-prueba="${p}"]`));
  const una = (p: string, dentro: ParentNode = raiz()) => dentro.querySelector<HTMLElement>(`[data-prueba="${p}"]`);
  const fila = (clave: string) => raiz().querySelector<HTMLElement>(`[data-conector="${clave}"]`)!;
  const texto = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const escribir = (el: HTMLElement, valor: string) => {
    (el as HTMLInputElement).value = valor;
    el.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const clic = (el: HTMLElement | null) => {
    el!.click();
    fixture.detectChanges();
  };

  it('seis grupos de filas a todo lo ancho, en orden; ningún texto cita anexos, decisiones ni al equipo técnico', async () => {
    await montar();
    const grupos = ['cx-whatsapp', 'cx-redes', 'cx-anuncios', 'cx-voz', 'cx-cobros', 'cx-copias'];
    expect(grupos.map(g => !!una(g))).toEqual([true, true, true, true, true, true]);
    expect(todas('fc').map(t => t.getAttribute('data-conector'))).toEqual([
      'whatsapp-oficial',
      'whatsapp-qr',
      'whatsapp-quien',
      'meta-app',
      'facebook',
      'instagram',
      'google_ads',
      'elevenlabs',
      'mercadopago',
      'copia-externa',
      'avisos-plataforma',
      'avisos-marketing',
    ]);
    for (const [grupo, claves] of [
      ['cx-anuncios', ['google_ads']],
      ['cx-voz', ['elevenlabs']],
      ['cx-cobros', ['mercadopago']],
      ['cx-copias', ['copia-externa', 'avisos-plataforma', 'avisos-marketing']],
    ] as const) {
      for (const c of claves) expect(fila(c).closest(`[data-prueba="${grupo}"]`)).withContext(c).not.toBeNull();
    }
    expect(conectores.vista.calls.allArgs().map(a => a[0]).sort()).toEqual(['google_ads', 'mercadopago']);
    expect(texto(una('fc-estado', fila('mercadopago')))).toBe('Sin conectar');
    expect(conectores.vistaCopiaExterna).toHaveBeenCalled();
    expect(conectores.vistaAvisosPlataforma.calls.allArgs()).toEqual([['plataforma'], ['marketing']]);
    expect(texto(una('fc-estado', fila('copia-externa')))).toBe('Sin conectar');
    expect(texto(una('fc-estado', fila('whatsapp-oficial')))).toBe('Conectado');
    expect(texto(una('fc-uso', fila('whatsapp-oficial')))).toBe('1 línea en uso');
    expect(texto(una('fc-uso', fila('whatsapp-qr')))).toBe('1 de 10 en uso');
    expect(texto(una('fc-resumen', fila('whatsapp-oficial')))).toBe('1 línea conectada por la API oficial de Meta.');
    expect(todas('cw-linea', fila('whatsapp-oficial')).length).toBe(1);
    expect(todas('cw-linea', fila('whatsapp-qr')).length).toBe(1);
    // Sin avisos amarillos ni textos internos.
    expect(raiz().querySelector('.lc-nota--aviso')).toBeNull();
    expect(raiz().textContent).not.toMatch(/equipo técnico|anexo|art[íi]culo|\bD-\d|\bP-\d|agentes|CRM_/i);
  });

  it('los anuncios de Facebook e Instagram en «Anuncios»', async () => {
    await montar();
    expect(servicioInterruptores.dePantalla.calls.allArgs().map(a => a[0]).sort()).toEqual(['conexiones-meta']);
    const anuncios = raiz().querySelector<HTMLElement>('[data-pantalla="conexiones-meta"]')!;
    expect(anuncios.closest('[data-prueba="cx-anuncios"]')).not.toBeNull();
    expect(texto(anuncios.querySelector('h2'))).toBe('Anuncios de Facebook e Instagram');
  });

  it('«¿Cómo se hace?»: plegado, de 3 a 5 pasos, y los de los proveedores llevan su enlace directo', async () => {
    await montar();
    const como = una('fc-como', fila('whatsapp-oficial')) as HTMLDetailsElement;
    expect(como.open).toBeFalse();
    expect(todas('fc-paso', fila('whatsapp-oficial')).map(p => texto(p.querySelector('strong')))).toEqual(PASOS_CONECTOR.whatsappOficial.map(p => p.titulo));
    const enlaces = todas('fc-paso-enlace', fila('whatsapp-oficial')) as HTMLAnchorElement[];
    expect(enlaces.map(a => a.href)).toContain('https://business.facebook.com/settings/system-users');
    expect(enlaces.every(a => a.target === '_blank' && a.rel.includes('noopener'))).toBeTrue();
    for (const [clave, pasos] of Object.entries(PASOS_CONECTOR)) {
      expect(pasos.length).withContext(clave).toBeGreaterThanOrEqual(3);
      expect(pasos.length).withContext(clave).toBeLessThanOrEqual(5);
      expect(JSON.stringify(pasos)).withContext(clave).not.toMatch(/anexo|art[íi]culo|equipo técnico|\bD-\d|\bP-\d/i);
    }
    // En una fila con configuración, la guía aparece al desplegarla.
    expect(una('fc-como', fila('mercadopago'))).toBeNull();
    clic(una('fc-abrir', fila('mercadopago')));
    expect((todas('fc-paso-enlace', fila('mercadopago')) as HTMLAnchorElement[])[0]!.href).toContain('mercadopago.com.co');
  });

  it('cada línea: nombre, número, tipo, conexión, IA y enlace a Chatwoot; el QR enlaza a Chatwoot', async () => {
    await montar();
    const [oficial, qr] = todas('cw-linea');
    expect(texto(oficial!)).toContain('WhatsApp 304 [EJEMPLO]');
    expect(texto(oficial!)).toContain('+57 300 000 0304');
    expect(texto(una('cw-tipo', oficial!))).toBe('API oficial');
    expect(texto(una('cw-conexion', oficial!))).toBe('Conectada');
    expect(una('cw-ia', oficial!)!.getAttribute('aria-checked')).toBe('true');
    expect((una('cw-enlace', oficial!) as HTMLAnchorElement).href).toContain('/settings/inboxes/4');
    expect(texto(una('cw-tipo', qr!))).toBe('QR');
    expect(texto(una('cw-sin-ia', qr!))).toBe('Sin IA: la atienden las asesoras');
    expect((una('fc-principal', fila('whatsapp-qr')) as HTMLAnchorElement).href).toBe('https://chat.ejemplo.co/app/accounts/1/settings/inboxes/list');
  });

  it('«Registrar en el CRM» solo en la que se puede, con confirmación', async () => {
    await montar();
    const [oficial, qr] = todas('cw-linea');
    expect(texto(una('cw-crm', oficial!))).toBe('Entra al CRM');
    expect(una('cw-crm-cambiar', oficial!)).toBeNull();
    clic(una('cw-crm-cambiar', qr!));
    expect(dialogo.open).toHaveBeenCalled();
    expect(servicio.cambiarCrm).toHaveBeenCalledWith(7, true);
    expect(texto(una('cw-crm-cambiar', todas('cw-linea')[1]!))).toBe('Dejar de registrar');
  });

  it('«Quitar esta línea» enseña lo que se borra y no deja confirmar hasta escribir el nombre', async () => {
    await montar();
    const [oficial, qr] = todas('cw-linea');
    expect(una('cw-quitar', oficial!)).toBeNull();
    clic(una('cw-quitar', qr!));
    expect(servicio.resumenQuitar).toHaveBeenCalledWith(7);
    expect(texto(una('cw-quitar-panel'))).toContain('Se borrarán 3 conversaciones, 2 contactos y 1 lead de esta línea. No se puede deshacer.');
    expect((una('cw-quitar-confirmar') as HTMLButtonElement).disabled).toBeTrue();
    escribir(una('cw-quitar-nombre')!, ' whatsapp qr · sede [ejemplo] ');
    // Si se cancela la confirmación, no se quita nada.
    dialogo.open.and.callFake(() => ({ afterClosed: () => of(false) }));
    clic(una('cw-quitar-confirmar'));
    expect(servicio.quitarLinea).not.toHaveBeenCalled();
    dialogo.open.and.callFake(() => ({ afterClosed: () => of(true) }));
    clic(una('cw-quitar-confirmar'));
    // Paso final: el overlay rojo (la confirmación compartida) repite lo que se borra y lo que se conserva.
    const ultimo = dialogo.open.calls.mostRecent().args[1].data as { mensaje: string; destructivo: boolean; textoConfirmar: string };
    expect(ultimo.destructivo).toBeTrue();
    expect(ultimo.textoConfirmar).toBe('Quitar la línea');
    expect(ultimo.mensaje).toContain('3 conversaciones, 2 contactos y 1 lead');
    expect(ultimo.mensaje).toContain('se conservan');
    expect(servicio.quitarLinea).toHaveBeenCalledWith(7, ' whatsapp qr · sede [ejemplo] ');
    expect(texto(una('cw-quitar-resultado'))).toBe('Línea quitada.');
    clic(una('cw-quitar-cerrar'));
    expect(una('cw-quitar-panel')).toBeNull();
    expect(servicio.leer).toHaveBeenCalledWith(true);
  });

  it('quién puede conectar: compacto (cuántas, caras, sin vincular); «Ver todas» abre la tabla con búsqueda y «Vincular»', async () => {
    await montar();
    const f = fila('whatsapp-quien');
    expect(texto(una('fc-resumen', f))).toBe('2 personas tienen el permiso «Conexiones».');
    expect(texto(una('fc-uso', f))).toBe('1 persona todavía no tiene cuenta en Chatwoot');
    expect(f.querySelectorAll('.qc-cara').length).toBe(2);
    expect(una('fc-panel', f)!.hidden).toBeTrue();
    clic(una('fc-abrir', f));
    expect(todas('qc-persona', f).map(p => p.getAttribute('data-chatwoot'))).toEqual(['vinculada', 'sin_vincular']);
    const vincular = una('qc-vincular', f) as HTMLAnchorElement;
    expect(vincular.getAttribute('href')).toBe('/panel/pipeline-asesoras?vista=equipos');
    escribir(una('qc-buscar', f)!, 'otra gestion');
    expect(todas('qc-persona', f).length).toBe(1);
    escribir(una('qc-buscar', f)!, 'nadie así');
    expect(una('qc-vacio', f)).not.toBeNull();
    expect(texto(una('qc-respaldo', f))).toContain('1 administrador de Chatwoot sin vincular');
  });

  it('con muchas personas, el resumen muestra 5 caras y «+N», y la tabla va por tandas', async () => {
    const e = estadoBase();
    e.whatsapp.quienConecta.personas = Array.from({ length: 45 }, (_, i) => ({ nombre: `Persona ${i} [EJEMPLO]`, rol: 'Gestión del negocio', chatwoot: 'vinculada' as const }));
    await montar({ estado: e });
    const f = fila('whatsapp-quien');
    expect(f.querySelectorAll('.qc-cara').length).toBe(5);
    expect(texto(una('qc-mas', f))).toBe('+40');
    clic(una('fc-abrir', f));
    expect(todas('qc-persona', f).length).toBe(20);
    clic(una('qc-ver-mas', f));
    expect(todas('qc-persona', f).length).toBe(40);
  });

  it('la IA en una sola línea: encender otra pide confirmar y dice cuál se apaga', async () => {
    const e = estadoBase();
    e.whatsapp.lineas.push({ ...structuredClone(e.whatsapp.lineas[0]!), bandejaId: 6, nombre: 'WhatsApp 300 [EJEMPLO]', ia: { disponible: true, encendida: false } });
    await montar({ estado: e });
    una('cw-ia', raiz().querySelector<HTMLElement>('[data-bandeja="6"]')!)!.click();
    const datos = dialogo.open.calls.mostRecent().args[1].data as { titulo: string; mensaje: string };
    expect(datos.titulo).toBe('Pasar la IA a esta línea');
    expect(datos.mensaje).toContain('Se apaga en «WhatsApp 304 [EJEMPLO]»');
    expect(servicio.cambiarIa).toHaveBeenCalledWith(6, true);
  });

  it('«Editar» solo en una oficial que se agregó después; el nombre nuevo va al servidor', async () => {
    const e = estadoBase();
    e.whatsapp.lineas.push({ ...structuredClone(e.whatsapp.lineas[0]!), bandejaId: 9, nombre: 'WhatsApp Sede [EJEMPLO]', ia: { disponible: false, encendida: null }, editar: { disponible: true, motivo: null } });
    await montar({ estado: e });
    expect(una('cw-editar', raiz().querySelector<HTMLElement>('[data-bandeja="4"]')!)).toBeNull();
    clic(una('cw-editar', raiz().querySelector<HTMLElement>('[data-bandeja="9"]')!));
    escribir(una('cw-editar-valor')!, 'WhatsApp Sede Norte [EJEMPLO]');
    clic(una('cw-editar-guardar'));
    expect(servicio.editarOficial).toHaveBeenCalledWith(9, { nombre: 'WhatsApp Sede Norte [EJEMPLO]' });
  });

  it('API oficial: tres datos; toma el número de un enlace, prueba sin crear y conecta; un error de Meta va a su campo', async () => {
    await montar();
    clic(una('fc-principal', fila('whatsapp-oficial')));
    const form = una('cw-form')!;
    expect(form.querySelectorAll('input').length).toBe(4);
    clic(una('fc-probar', fila('whatsapp-oficial')));
    expect(servicio.probarNumeroOficial).not.toHaveBeenCalled();
    expect(form.querySelectorAll('.campo__error').length).toBe(3);
    escribir(una('cw-numero')!, 'https://business.facebook.com/x/?phone_number_id=555000111222');
    escribir(una('cw-waba')!, '666000111222');
    escribir(una('cw-clave')!, `EAAWHATS${'w'.repeat(40)}`);
    clic(una('fc-probar', fila('whatsapp-oficial')));
    expect(servicio.probarNumeroOficial).toHaveBeenCalledWith({ nombre: null, phoneNumberId: '555000111222', wabaId: '666000111222', clave: `EAAWHATS${'w'.repeat(40)}` });
    expect(texto(una('fc-resultado', fila('whatsapp-oficial')))).toContain('Meta reconoce el +57 301 000 0020');
    const fallo: ErrorApi = { codigo: 'validacion', mensaje: 'Meta no acepta ese token', detalles: [{ campo: 'token', mensaje: 'Meta no acepta ese token.' }], solicitudId: null, estado: 422 };
    servicio.conectarNumeroOficial.and.returnValue(throwError(() => fallo));
    clic(una('cw-conectar'));
    expect(texto(una('cw-clave')!.closest('.campo')!.querySelector('.campo__error'))).toBe('Meta no acepta ese token.');
  });

  it('sin poder agregar líneas oficiales: «Apagado», sin el botón y sin hablar del equipo técnico', async () => {
    const e = estadoBase();
    e.whatsapp.agregarOficial = { activo: false, motivo: 'Lo tiene que encender el equipo técnico.' };
    e.whatsapp.lineas = e.whatsapp.lineas.filter(l => l.tipo !== 'oficial');
    await montar({ estado: e });
    expect(texto(una('fc-estado', fila('whatsapp-oficial')))).toBe('Apagado');
    expect(texto(una('fc-resumen', fila('whatsapp-oficial')))).not.toContain('equipo técnico');
    expect(una('fc-principal', fila('whatsapp-oficial'))).toBeNull();
  });

  it('Redes, paso 1: la app de Meta (App ID y clave secreta, con enlace a Mis apps); sin ella, «Conectar» de Facebook e Instagram está deshabilitado y dice por qué', async () => {
    await montar({ estado: { ...estadoBase(), meta: metaNueva(false) } });
    expect(texto(una('fc-estado', fila('meta-app')))).toBe('Sin conectar');
    expect(texto(una('fc-estado', fila('facebook')))).toBe('Sin conectar');
    expect((una('cx-reglas') as HTMLAnchorElement).getAttribute('href')).toBe('/panel/conexiones/reglas-redes');
    for (const red of ['facebook', 'instagram']) {
      const boton = una('fc-abrir', fila(red)) as HTMLButtonElement;
      expect(boton.disabled).withContext(red).toBeTrue();
      expect(texto(una('fc-razon', fila(red)))).toBe('Primero configura la app de Meta (paso 1).');
      expect(boton.getAttribute('aria-describedby')).toBe(una('fc-razon', fila(red))!.id);
      // Debajo del nombre, qué es (siempre); el aviso no se repite en el resumen.
      expect(texto(una('fc-que-es', fila(red)))).toContain('Mensajes y comentarios');
      expect(texto(una('fc-resumen', fila(red)))).not.toContain('Primero');
    }
    clic(una('fc-abrir', fila('meta-app')));
    expect(una('fc-panel', fila('meta-app'))!.hidden).toBeFalse();
    expect(texto(fila('meta-app').querySelector<HTMLElement>('.campo__pista'))).toBe('Se guarda cifrada y no se vuelve a mostrar.');
    expect(fila('meta-app').querySelector<HTMLAnchorElement>('a[href="https://developers.facebook.com/apps"]')).not.toBeNull();
    const guardar = una('cm-app-guardar') as HTMLButtonElement;
    expect(guardar.disabled).toBeTrue();
    escribir(una('cm-app-id')!, '123456789012345');
    escribir(fila('meta-app').querySelector<HTMLElement>('[data-campo="app-secret"]')!, 'secreto-de-ejemplo-0123456789');
    clic(guardar);
    expect(servicio.guardarAppMeta).toHaveBeenCalledWith('123456789012345', 'secreto-de-ejemplo-0123456789');
    expect(servicio.leer).toHaveBeenCalledTimes(2);
    expect(raiz().textContent).not.toContain('secreto-de-ejemplo');
  });

  it('Redes, paso 2: varias cuentas por red con su estado e IA; conectar con la clave de la página y quitar con confirmación', async () => {
    const cuentas: Partial<CuentaMetaConexion>[] = [
      { id: '10', canal: 'facebook', nombre: 'Negocio [EJEMPLO]', bandejaId: 10, claveTermina: 'pppp', ia: { disponible: true, encendida: true } },
      { id: 'pagina-1001', canal: 'facebook', nombre: 'Sede [EJEMPLO]', estado: 'solo_comentarios', motivo: 'Solo responde comentarios.' },
      { id: '11', canal: 'instagram', nombre: '@negocio_ejemplo', bandejaId: 11, origen: 'chatwoot', ia: { disponible: true, encendida: false } },
    ];
    await montar({ estado: { ...estadoBase(), meta: metaNueva(true, cuentas) } });
    expect(texto(una('fc-estado', fila('meta-app')))).toBe('Conectado');
    expect(texto(una('fc-resumen', fila('meta-app')))).toContain('••••4321');
    expect(texto(una('fc-uso', fila('facebook')))).toBe('2 páginas');
    expect(texto(una('fc-estado', fila('facebook')))).toBe('Falta un dato');
    expect(texto(una('fc-que-es', fila('mercadopago')))).toContain('Enlaces de pago');
    expect(texto(una('fc-estado', fila('instagram')))).toBe('Conectado');
    expect(todas('cm-ia', fila('facebook')).map(texto)).toEqual(['La atiende la IA', 'Sin IA']);
    expect(todas('cm-estado', fila('facebook')).map(texto)).toEqual(['Conectada', 'Solo comentarios']);
    expect(texto(una('cm-motivo', fila('facebook')))).toBe('Solo responde comentarios.');
    expect(texto(fila('facebook'))).toContain('Clave ••••pppp');
    expect(texto(fila('instagram'))).toContain('Conectada en Chatwoot');
    clic(una('fc-abrir', fila('instagram')));
    const form = una('cm-form', fila('instagram'))!;
    escribir(form.querySelector<HTMLElement>('[data-campo="token"]')!, CLAVE);
    clic(una('cm-conectar', form));
    expect(servicio.conectarCuentaMeta).toHaveBeenCalledWith('instagram', CLAVE);
    expect(raiz().textContent).not.toContain(CLAVE);
    clic(una('cm-quitar', fila('facebook')));
    expect(dialogo.open).toHaveBeenCalled();
    expect(servicio.quitarCuentaMeta).toHaveBeenCalledWith('10');
  });

  it('Redes, la app guardada: si Chatwoot ya la tiene (en neutro), lo que se pega en Meta, probar y desconectar', async () => {
    await montar({ estado: { ...estadoBase(), meta: metaNueva(true, [], 'pendiente') } });
    expect(texto(una('fc-resumen', fila('meta-app')))).toContain('Chatwoot la recibe en unos minutos.');
    expect(texto(fila('meta-app'))).not.toContain('equipo técnico');
    clic(una('fc-abrir', fila('meta-app')));
    expect(texto(una('cm-webhook-url', fila('meta-app')))).toBe('https://crm.ejemplo.co/api/webhooks/meta');
    expect(texto(una('cm-webhook-token', fila('meta-app')))).toBe('Verifica-EJEMPLO-0123456789abcdef');
    clic(una('fc-probar', fila('meta-app')));
    expect(servicio.probarAppMeta).toHaveBeenCalled();
    expect(texto(una('fc-resultado', fila('meta-app')))).toContain('App del negocio [EJEMPLO]');
    clic(una('cm-app-desconectar', fila('meta-app')));
    expect(dialogo.open).toHaveBeenCalled();
    expect(servicio.quitarAppMeta).toHaveBeenCalled();
    expect(servicio.leer).toHaveBeenCalledTimes(2);
  });

  it('Redes, la app ya en Chatwoot: «Chatwoot ya la tiene»', async () => {
    await montar({ estado: { ...estadoBase(), meta: metaNueva(true, [], 'aplicada') } });
    expect(texto(una('fc-resumen', fila('meta-app')))).toContain('Chatwoot ya la tiene.');
  });

  // ──: «Enviar citas a Meta» por línea ──────────────────────────────────

  /** Con el permiso de cambiar el envío a Meta (Dirección y Administración). */
  const DIRECCION: CodigoPermiso[] = ['conexiones:administrar', 'ajuste:cuenta'];
  const interruptorMeta = (linea: HTMLElement) => linea.querySelector<HTMLButtonElement>('[data-prueba="cw-meta-interruptor"] button');

  it('arriba, el estado real (General, Cuenta, Línea); en cada línea su interruptor y «Envío real: No» con lo que falta', async () => {
    await montar({ permisos: DIRECCION });
    expect(texto(una('em-general'))).toBe('Activo');
    expect(texto(una('em-cuenta'))).toBe('Inactivo');
    // El interruptor de la Cuenta está aquí mismo: sin enlace a otra pantalla.
    expect(una('em-enlace-cuenta')).toBeNull();
    expect(texto(una('em-linea'))).toBe('Ninguna activa');
    const [oficial, qr] = todas('cw-linea');
    for (const l of [oficial!, qr!]) {
      expect(interruptorMeta(l)!.getAttribute('aria-checked')).toBe('false');
      expect(interruptorMeta(l)!.disabled).toBeFalse();
      expect(texto(una('cw-meta-real', l))).toBe('No sale');
      expect(texto(una('cw-meta-falta', l))).toBe('Apagado en esta línea. Además falta activar Negocio.');
    }
  });

  it('con el General inactivo, «Envío real: No» aunque la Cuenta y la línea estén activas, y no deja activar otra', async () => {
    const e = estadoBase();
    e.whatsapp.meta.general.estado = 'inactivo';
    e.whatsapp.meta.cuenta.activo = true;
    e.whatsapp.lineas[1]!.meta = { activo: true, cambiadoEn: null, cambiadoPor: null, envioReal: false, falta: ['general'] };
    e.whatsapp.lineas[0]!.meta = { activo: false, cambiadoEn: null, cambiadoPor: null, envioReal: false, falta: ['general', 'linea'] };
    await montar({ estado: e, permisos: DIRECCION });
    expect(texto(una('em-general'))).toBe('Inactivo');
    expect(texto(una('em-estado')!.querySelector('[data-capa="general"]'))).toContain('Se activa cuando el negocio autoriza por escrito el envío a Meta.');
    expect(texto(una('em-estado'))).not.toMatch(/nosotros|av[ií]sanos|escr[ií]benos/i);
    expect(una('em-estado')!.querySelector('[data-capa="general"]')!.getAttribute('data-activa')).toBe('false');
    const [oficial, qr] = todas('cw-linea');
    // Encendido en la línea y sin salir: una frase que lo explica, sin contradecir el interruptor.
    expect(texto(una('cw-meta-real', qr!))).toBe('No sale');
    expect(texto(una('cw-meta-falta', qr!))).toBe('Encendido en esta línea, pero no sale nada hasta activar General, arriba en «Estado real del envío a Meta».');
    expect(interruptorMeta(qr!)!.disabled).withContext('desactivar siempre se puede').toBeFalse();
    expect(interruptorMeta(oficial!)!.disabled).withContext('activar no').toBeTrue();
    // Sin historia, sin nombres de empresa, sin fechas.
    expect(texto(una('em-estado'))).not.toMatch(/pidió|CRM_META/i);
  });

  it('el envío a Meta de todo el negocio se enciende aquí; apagarlo pide el motivo; sin el permiso no hay interruptor', async () => {
    await montar({ permisos: DIRECCION });
    const cuenta = () => una('cw-meta-cuenta-interruptor')!.querySelector<HTMLButtonElement>('button')!;
    expect(cuenta().getAttribute('aria-checked')).toBe('false');
    clic(cuenta());
    expect(servicio.cambiarMetaCuenta).toHaveBeenCalledOnceWith(true, null);
    expect(notificador.exito).toHaveBeenCalledWith('Envío a Meta encendido para el negocio.');
    // Encendida, apagarla pide el motivo.
    fixture.destroy();
    TestBed.resetTestingModule();
    const e = estadoBase();
    e.whatsapp.meta.cuenta = { activo: true, cambiadoEn: '2026-11-18T14:00:00.000Z', cambiadoPor: 'Ana [EJEMPLO]' };
    await montar({ estado: e, permisos: DIRECCION });
    expect(texto(una('cw-meta-cuenta-cambio'))).toContain('por Ana [EJEMPLO]');
    dialogo.open.and.callFake(() => ({ afterClosed: () => of('Campaña en pausa') }));
    clic(cuenta());
    expect(servicio.cambiarMetaCuenta).toHaveBeenCalledOnceWith(false, 'Campaña en pausa');
    fixture.destroy();
    TestBed.resetTestingModule();
    await montar();
    expect(una('cw-meta-cuenta')).toBeNull();
  });

  it('activar una línea con la capa Negocio apagada: queda activa y avisa al instante que no se envía', async () => {
    await montar({ permisos: DIRECCION });
    clic(interruptorMeta(todas('cw-linea')[1]!));
    expect(servicio.cambiarMetaLinea).toHaveBeenCalledOnceWith(7, true, null);
    expect(dialogo.open).withContext('activar no pide motivo').not.toHaveBeenCalled();
    const qr = todas('cw-linea')[1]!;
    expect(interruptorMeta(qr)!.getAttribute('aria-checked')).toBe('true');
    expect(texto(una('cw-meta-aviso', qr))).toBe('Quedó activo en esta línea. No se envía hasta activar: Negocio.');
    expect(notificador.aviso).toHaveBeenCalledWith('Quedó activo en esta línea. No se envía hasta activar: Negocio.');
    expect(texto(una('cw-meta-real', qr))).toBe('No sale');
    expect(texto(una('em-linea'))).toBe('1 línea activa');
  });

  it('desactivar una línea pide el motivo (avisa a marketing) y lo manda; si se cancela, la línea sigue activa', async () => {
    const e = estadoBase();
    e.whatsapp.lineas[1]!.meta = { activo: true, cambiadoEn: null, cambiadoPor: null, envioReal: false, falta: ['cuenta'] };
    await montar({ estado: e, permisos: DIRECCION });
    // Cancela: nada sale y el interruptor vuelve a activo.
    dialogo.open.and.callFake(() => ({ afterClosed: () => of(undefined) }));
    clic(interruptorMeta(todas('cw-linea')[1]!));
    const datos = dialogo.open.calls.mostRecent().args[1].data as { titulo: string; mensaje: string; textoConfirmar: string };
    expect(datos.titulo).toBe('Apagar el envío a Meta en «WhatsApp QR · Sede [EJEMPLO]»');
    expect(datos.mensaje).toBe('Las citas agendadas de esta línea dejarán de llegar a Meta. Le enviaremos un correo a marketing (1 correo) con el motivo.');
    expect(datos.textoConfirmar).toBe('Apagar');
    expect(servicio.cambiarMetaLinea).not.toHaveBeenCalled();
    expect(interruptorMeta(todas('cw-linea')[1]!)!.getAttribute('aria-checked')).toBe('true');
    // Escribe el motivo: se apaga con él.
    dialogo.open.and.callFake(() => ({ afterClosed: () => of('La sede cierra por obras') }));
    clic(interruptorMeta(todas('cw-linea')[1]!));
    expect(servicio.cambiarMetaLinea).toHaveBeenCalledOnceWith(7, false, 'La sede cierra por obras');
    expect(notificador.exito).toHaveBeenCalledWith('«WhatsApp QR · Sede [EJEMPLO]» ya no envía citas a Meta. Le avisamos a marketing por correo.');
  });

  it('con todo activo, «Envío real: Sí» y sin aviso', async () => {
    const e = estadoBase();
    e.whatsapp.meta.cuenta.activo = true;
    e.whatsapp.lineas[1]!.meta = { activo: true, cambiadoEn: null, cambiadoPor: null, envioReal: true, falta: [] };
    await montar({ estado: e, permisos: DIRECCION });
    const qr = todas('cw-linea')[1]!;
    expect(texto(una('cw-meta-real', qr))).toBe('Sale a Meta');
    expect(una('cw-meta-falta', qr)).toBeNull();
  });

  it('sin el permiso de Dirección (Gestión del negocio) lo ve sin interruptor y sin «Probar»', async () => {
    await montar();
    const qr = todas('cw-linea')[1]!;
    expect(interruptorMeta(qr)).toBeNull();
    expect(texto(una('cw-meta-estado', qr))).toBe('Inactivo');
    expect(texto(una('cw-meta-real', qr))).toBe('No sale');
    expect(una('cw-meta-probar', qr)).toBeNull();
  });

  it('«Probar» envía una prueba con el código guardado y enseña la respuesta de la página y de Meta', async () => {
    await montar({ permisos: DIRECCION });
    clic(una('cw-meta-probar', todas('cw-linea')[1]!));
    const panel = una('cw-meta-panel')!;
    expect((una('cw-meta-codigo', panel) as HTMLInputElement).value).toBe('TEST12345');
    expect(texto(panel)).toContain('nunca con un cliente');
    clic(una('cw-meta-enviar', panel));
    expect(servicio.probarMetaLinea).toHaveBeenCalledOnceWith(7, 'TEST12345');
    expect(texto(una('cw-meta-pagina'))).toBe('Página del negocio: recibido.');
    expect(texto(una('cw-meta-meta'))).toBe('Meta: recibido (1 evento).');
    expect(texto(una('cw-meta-traza'))).toBe('Referencia de Meta: AbC123');
  });

  it('«Probar» con el General inactivo explica por qué y no deja enviar; un código mal escrito no sale', async () => {
    const e = estadoBase();
    e.whatsapp.meta.general.estado = 'inactivo';
    await montar({ estado: e, permisos: DIRECCION });
    clic(una('cw-meta-probar', todas('cw-linea')[0]!));
    expect(texto(una('cw-meta-no-probar'))).toContain('Falta activar: General');
    expect((una('cw-meta-enviar') as HTMLButtonElement).disabled).toBeTrue();

    fixture.destroy();
    TestBed.resetTestingModule();
    await montar({ permisos: DIRECCION });
    clic(una('cw-meta-probar', todas('cw-linea')[0]!));
    escribir(una('cw-meta-codigo')!, 'TEST 1; x');
    clic(una('cw-meta-enviar'));
    expect(servicio.probarMetaLinea).not.toHaveBeenCalled();
    expect(texto(una('cw-meta-error'))).toContain('TEST12345');
  });

  it('un rol que solo lee: ve los estados, sin botones que cambien algo', async () => {
    await montar({ soloLectura: true, estado: { ...estadoBase(), meta: metaNueva(true, [{ id: '10', canal: 'facebook', nombre: 'Negocio [EJEMPLO]' }]) } });
    expect(una('cw-ia')).toBeNull();
    expect(una('fc-principal', fila('whatsapp-oficial'))).toBeNull();
    expect(una('fc-abrir', fila('meta-app'))).toBeNull();
    expect(una('fc-abrir', fila('facebook'))).toBeNull();
    expect(una('cm-quitar')).toBeNull();
    expect(una('cw-crm-cambiar')).toBeNull();
    expect(una('cw-quitar')).toBeNull();
    expect(una('cw-meta-interruptor')).toBeNull();
    expect(una('cw-meta-probar')).toBeNull();
    expect(todas('cw-linea').length).toBe(2);
  });

  it('las rutas: el módulo con su guarda; la ruta vieja de redes redirige', async () => {
    const { routes } = await import('../../../app.routes');
    const hijos = routes.find(r => r.path === 'panel')?.children ?? [];
    expect(hijos.find(h => h.path === 'conexiones')?.canActivate?.length ?? 0).toBe(1);
    expect(hijos.find(h => h.path === 'redes-sociales')?.redirectTo).toBeTruthy();
  });

  it('la voz de la IA (ElevenLabs): lo usado del plan, el aviso cruzado, la vista previa del aviso y guardarlo', async () => {
    await montar();
    const voz = fila('elevenlabs');
    expect(texto(una('fc-resumen', voz))).toBe('12.000 de 30.000 créditos usados en este periodo del plan.');
    una('fc-abrir', voz)!.click();
    fixture.detectChanges();
    expect(texto(voz.querySelector('[data-saldo-valor]'))).toContain('18.000 créditos');
    expect(texto(voz.querySelector('[data-saldo-consumo]'))).toContain('12.000 de 30.000 créditos usados');
    expect(voz.querySelector('[data-saldo-bajo]')).not.toBeNull();
    const campo = voz.querySelector<HTMLInputElement>('[data-campo="umbral"]')!;
    expect(campo.value).toBe('20000');
    campo.value = '10.000';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(texto(voz.querySelector('[data-saldo-previa]'))).toContain('Cuando queden menos de 10.000 créditos');
    voz.querySelector<HTMLButtonElement>('[data-guardar-umbral]')!.click();
    fixture.detectChanges();
    expect(conectores.guardarUmbral).toHaveBeenCalledWith('elevenlabs', 10000);
    expect(voz.querySelector('[data-saldo-bajo]')).toBeNull();
    expect(notificador.exito).toHaveBeenCalledWith('Aviso de saldo guardado.');
    // Vacío quita el aviso.
    campo.value = '';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(texto(voz.querySelector('[data-saldo-previa]'))).toContain('Sin aviso');
    expect(voz.querySelector('a[data-prueba="el-ir-claves"]')?.getAttribute('href')).toBe('/panel/ia/proveedores-y-claves');
  });

  it('el aviso de saldo dice la unidad, deja a la vista quién lo guardó y advierte si nadie recibirá el correo', async () => {
    conectoresVoz = { ...VOZ, saldo: { ...VOZ.saldo, valor: null, moneda: null, consumo: null, leidoEn: null, motivo: 'Todavía no se ha leído: aparece cuando la clave esté puesta y el servidor la revise.' }, umbralAviso: { ...VOZ.umbralAviso, destinatarios: 0 }, bajoUmbral: false };
    await montar();
    const voz = fila('elevenlabs');
    una('fc-abrir', voz)!.click();
    fixture.detectChanges();
    expect(texto(voz.querySelector('[data-saldo-unidad]'))).toBe('créditos');
    expect(texto(voz.querySelector('[data-saldo-guardado]'))).toContain('por Gerencia [EJEMPLO]');
    expect(texto(voz.querySelector('[data-saldo-sin-destinatarios]'))).toContain('Nadie recibirá este correo');
    expect(texto(voz)).not.toContain('cada 5 minutos');
  });

  it('si la API falla, lo dice y deja reintentar', async () => {
    await montar();
    servicio.leer.and.returnValue(throwError(() => ({ codigo: 'prohibido', mensaje: 'No tienes permiso.', detalles: [], solicitudId: null, estado: 403 })));
    fixture.componentInstance.estado.set(null);
    fixture.componentInstance.cargar();
    fixture.detectChanges();
    expect(una('cx-fallo')).not.toBeNull();
  });
});

/**
 * «Respuestas y reglas» (reglas-redes): el panel de la regla se abre con MatDialog (la capa común, no un div fijo) y
 * apagar o borrar pide la confirmación compartida; sin confirmar no se toca nada. Datos [EJEMPLO].
 */
describe('ReglasRedesComponent · panel y confirmaciones', () => {
  const regla: ReglaPalabraClave = {
    id: 'r-1',
    nombre: 'Precio [EJEMPLO]',
    redes: ['instagram'],
    cuentas: [],
    palabras: ['precio'],
    publicaciones: [],
    exclusiones: [],
    respuestasPublicas: ['Te escribimos por privado.'],
    mensajesPrivados: [],
    porcentaje: 30,
    topeDiario: 20,
    esperaMinima: 60,
    esperaMaxima: 300,
    unaPorPersona: true,
    activa: true,
    orden: 0,
    actualizadoEn: '2026-11-20T15:00:00.000Z',
    actualizadoPor: null,
    respondidasHoy: 0,
  };
  const estado: EstadoRedesSociales = {
    redes: [
      {
        red: 'instagram',
        mensajes: { estado: 'conectada', bandejas: [], entranAlCrm: true },
        comentarios: { estado: 'listos', falta: [], activos: true },
      },
    ],
    tope: { mensajes: true, comentarios: 'encendido' },
    reglas: [regla],
    cuentas: [],
    registro: [],
    puedeCambiarIa: true,
    actualizado: null,
  };
  let servicio: Record<'leer' | 'cambiarInterruptor' | 'borrarRegla' | 'activarRegla', jasmine.Spy>;
  let confirma: boolean;
  let fixture: ComponentFixture<ReglasRedesComponent>;
  let abrir: jasmine.Spy;

  beforeEach(async () => {
    confirma = false;
    servicio = {
      leer: jasmine.createSpy('leer').and.returnValue(of(estado)),
      cambiarInterruptor: jasmine.createSpy('cambiarInterruptor').and.returnValue(of(estado)),
      borrarRegla: jasmine.createSpy('borrarRegla').and.returnValue(of({ ...estado, reglas: [] })),
      activarRegla: jasmine.createSpy('activarRegla').and.returnValue(of(estado)),
    };
    await TestBed.configureTestingModule({
      imports: [ReglasRedesComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: RedesSocialesService, useValue: servicio },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
        { provide: SesionService, useValue: { puede: () => true, soloLectura: () => false, usuario: signal({ id: 'u-1', permisos: [] }), cuentaActiva: signal(null), cuentaId: () => null } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ReglasRedesComponent);
    // La confirmación responde `confirma`; el panel (una plantilla) se abre de verdad en la capa de diálogos.
    const dialogo = fixture.debugElement.injector.get(MatDialog);
    const original = dialogo.open.bind(dialogo);
    abrir = spyOn(dialogo, 'open').and.callFake(((componente: unknown, config: unknown) =>
      componente === ConfirmarDialogComponent ? ({ afterClosed: () => of(confirma) } as never) : original(componente as never, config as never)) as never);
    fixture.detectChanges();
  });

  const pagina = () => fixture.nativeElement as HTMLElement;
  const una = (p: string) => pagina().querySelector<HTMLElement>(`[data-prueba="${p}"]`);
  const datosUltima = () => abrir.calls.mostRecent().args[1].data as { destructivo?: boolean; mensaje: string };

  it('«Nueva regla» abre el panel en la capa de diálogos (MatDialog, panel lateral), no dentro de la página', async () => {
    una('rr-nueva')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    TestBed.inject(ApplicationRef).tick();
    expect(abrir).toHaveBeenCalledTimes(1);
    expect(abrir.calls.mostRecent().args[1].panelClass).toBe('crm-panel-lateral');
    expect(pagina().querySelector('[data-prueba="rr-panel"]')).withContext('el panel no queda en el árbol de la página').toBeNull();
    const panel = document.querySelector<HTMLElement>('mat-dialog-container [data-prueba="rr-panel"]');
    expect(panel).withContext('el panel vive dentro del contenedor del diálogo').not.toBeNull();
    panel!.querySelector<HTMLButtonElement>('[data-prueba="rr-cancelar"]')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.formulario()).toBeNull();
  });

  it('borrar una regla: confirmación en rojo que dice qué se conserva; si se cancela, no se borra', () => {
    una('rr-borrar')!.click();
    expect(datosUltima().destructivo).toBeTrue();
    expect(datosUltima().mensaje).toContain('Las respuestas ya publicadas se quedan');
    expect(servicio.borrarRegla).not.toHaveBeenCalled();
    confirma = true;
    una('rr-borrar')!.click();
    expect(servicio.borrarRegla).toHaveBeenCalledOnceWith('r-1');
  });

  it('apagar una regla y apagar las respuestas a comentarios preguntan antes; sin confirmar no cambia nada', () => {
    una('rr-activa')!.click();
    expect(servicio.activarRegla).not.toHaveBeenCalled();
    una('rr-comentarios')!.click();
    expect(datosUltima().destructivo).toBeTrue();
    expect(servicio.cambiarInterruptor).not.toHaveBeenCalled();
    confirma = true;
    una('rr-activa')!.click();
    expect(servicio.activarRegla).toHaveBeenCalledOnceWith('r-1', false);
  });
});
