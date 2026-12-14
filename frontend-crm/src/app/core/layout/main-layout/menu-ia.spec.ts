import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TranslateModule } from '@ngx-translate/core';
import { InactivityService } from '../../shared/services/inactivity.service';
import { SesionService } from '../../shared/services/sesion.service';
import { MainLayoutComponent } from './main-layout.component';

@Component({ standalone: true, template: '' })
class PantallaVacia {}

/**
 * Menú «Inteligencia artificial» por rol: una sola entrada, `/panel/ia`, para quien
 * tiene el único permiso del módulo, `ia:gestionar`. Ya no hay entradas
 * sueltas para «Respuestas de la IA», «Prompt de la IA», «Servicios y claves»,
 * los atajos ni «Agente IA». «Lo que agenda la IA» es una pestaña de «Agenda», en Atención. Datos inventados.
 */
describe('MainLayoutComponent · menú de Inteligencia artificial por rol', () => {
  /** Los enlaces del menú (todos), en orden. */
  async function abrirLayout(permisos: string[], url = '/panel'): Promise<{ layout: MainLayoutComponent; pintados: string[]; raiz: HTMLElement }> {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([{ path: 'panel', component: MainLayoutComponent, children: [{ path: '', component: PantallaVacia }, { path: 'ia', children: [{ path: '**', component: PantallaVacia }] }] }]),
        {
          provide: SesionService,
          useValue: {
            usuario: signal({ id: 'u-1', nombreCompleto: 'Persona Inventada', nombreCorto: null, rol: 'user', permisos, foto: null }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
            recienEntrado: signal(false),
            saliendo: signal(false),
            puede: (permiso: string) => permisos.includes(permiso),
            bienvenidaVista: () => undefined,
            salidaVista: () => undefined,
            salir: () => null,
            marcarSalida: () => undefined,
          },
        },
        { provide: InactivityService, useValue: { iniciar: () => undefined, detener: () => undefined } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    const raiz = harness.fixture.nativeElement as HTMLElement;
    const pintados = Array.from(raiz.querySelectorAll<HTMLAnchorElement>('a.barra__enlace')).map(a => a.getAttribute('href') ?? '');
    // El grupo de cada entrada sale de la misma lista que pinta la barra (con la
    // barra plegada o en cajón el rótulo del grupo no se pinta).
    const layout = harness.fixture.debugElement.query(By.directive(MainLayoutComponent)).componentInstance as MainLayoutComponent;
    return { layout, pintados, raiz };
  }

  async function enlaces(permisos: string[]): Promise<{ href: string; texto: string; grupo: string }[]> {
    const { layout, pintados } = await abrirLayout(permisos);
    const lista = layout.gruposVisibles().flatMap(g => g.secciones.map(s => ({ href: s.ruta, texto: s.texto ?? s.clave, grupo: g.clave })));
    // Lo que dice la lista es lo que hay en la barra.
    for (const e of lista) if (!e.href.startsWith('chatwoot')) expect(pintados).toContain(e.href);
    return lista;
  }

  it('la miga dice «Inteligencia artificial › <entrada del menú> › <pestaña>»: el nombre del menú y el título se leen juntos', async () => {
    const { layout } = await abrirLayout(ADMIN, '/panel/ia/que-ve-la-ia?vista=prompt');
    expect(layout.migas()).toEqual([
      { clave: 'PANEL.INICIO', ruta: '/panel' },
      { texto: 'Inteligencia artificial', ruta: '/panel/ia' },
      { texto: 'Probar y revisar', ruta: '/panel/ia/probar' },
      { texto: 'Qué ve la IA' },
    ]);
    TestBed.resetTestingModule();
    const protocolos = await abrirLayout(['ia:gestionar'], '/panel/ia/protocolos-de-la-ia');
    expect(protocolos.layout.migas().map(m => m.texto ?? m.clave)).toEqual(['PANEL.INICIO', 'Inteligencia artificial', 'Avisos al equipo', 'Protocolos de la IA']);
  });

  it('dentro de «Inteligencia artificial» su entrada se enciende como cualquier otra, y es la única encendida', async () => {
    const { raiz } = await abrirLayout(ADMIN, '/panel/ia/comportamiento');
    const ia = raiz.querySelector('a.barra__enlace[href="/panel/ia"]')!;
    expect(ia.classList).toContain('barra__enlace--activo');
    expect(ia.getAttribute('aria-current')).toBe('page');
    expect(raiz.querySelectorAll('.barra__enlace--activo').length).toBe(1);
  });

  /** Solo los enlaces pintados que van a algo de IA (la categoría o una ruta vieja). */
  async function menu(permisos: string[]): Promise<string[]> {
    return (await enlaces(permisos))
      .map(e => e.href)
      .filter(h => h.startsWith('/panel/ia') || VIEJAS.includes(h) || h === '/panel/modelo-agente');
  }

  const VIEJAS = ['/panel/respuestas-ia', '/panel/prompt-ia', '/panel/claves'];

  const ADMIN = ['ia:gestionar', 'agenda-ia:ver', 'cita:leer', 'lead:leer', 'cliente:leer'];

  it('Administración: una sola entrada «Inteligencia artificial» en «Asistente de IA», sin las pantallas sueltas de antes', async () => {
    const todos = await enlaces(ADMIN);
    const ia = todos.filter(e => e.grupo === 'PANEL.GRUPO_IA');
    expect(ia.map(e => [e.href, e.texto])).toEqual([['/panel/ia', 'Inteligencia artificial']]);
    for (const vieja of VIEJAS) expect(todos.map(e => e.href)).not.toContain(vieja);
    expect(todos.map(e => e.texto)).not.toContain('Respuestas de la IA');
    expect(todos.map(e => e.texto)).not.toContain('Prompt de la IA');
    expect(todos.map(e => e.texto)).not.toContain('Servicios y claves');
  });

  it('lo que agenda la IA no tiene entrada propia; es una pestaña de «Agenda», en el grupo del día a día', async () => {
    const todos = await enlaces(ADMIN);
    expect(todos.find(e => e.href === '/panel/agenda')?.grupo).toBe('PANEL.GRUPO_ATENCION');
    expect(todos.filter(e => e.href.startsWith('/panel/agenda-ia'))).toEqual([]);
  });

  it('con ia:gestionar (el único permiso del módulo): la entrada «Inteligencia artificial»', async () => {
    expect(await menu(['ia:gestionar'])).toEqual(['/panel/ia']);
  });

  it('sin ia:gestionar, el módulo no aparece aunque tenga otros permisos (ni «Agente IA»)', async () => {
    const { layout } = await abrirLayout(['lead:leer', 'cliente:leer', 'agenda-ia:ver', 'conversacion:leer', 'auditoria:leer']);
    const todas = layout.gruposVisibles().flatMap(g => g.secciones.map(s => s.ruta));
    expect(todas.filter(r => r.startsWith('/panel/ia') || r === '/panel/agente' || VIEJAS.includes(r))).toEqual([]);
  });

  it('con ia:gestionar no hay ninguna otra entrada de IA en el menú', async () => {
    const { layout } = await abrirLayout(['ia:gestionar']);
    const todas = layout.gruposVisibles().flatMap(g => g.secciones.map(s => s.ruta));
    expect(todas.filter(r => r.startsWith('/panel/ia'))).toEqual(['/panel/ia']);
    expect(todas.filter(r => ['/panel/agente', '/panel/modelo-agente', ...VIEJAS].includes(r))).toEqual([]);
  });
});
