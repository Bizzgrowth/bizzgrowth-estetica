import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import type { CuentaVista, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { SesionService } from '../../shared/services/sesion.service';
import { MenuUsuarioComponent } from './menu-usuario.component';

/**
 * «Mi cuenta» se abre desde el avatar del pie del sidebar: el
 * encabezado del menú enlaza a /panel/ajustes, y los dos avatares muestran la
 * foto de la sesión si la hay (066). Datos inventados.
 */
describe('MenuUsuarioComponent · Mi cuenta y foto', () => {
  const FOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const usuario = signal<UsuarioVista | null>(null);

  function montar(foto: string | null) {
    usuario.set({
      id: 'u-1',
      nombreCompleto: 'Persona Inventada',
      nombreCorto: null,
      foto,
      email: 'persona@ejemplo.invalid',
      rol: 'user',
      cuentaId: 'c-1',
      estado: 'activo',
      permisos: ['perfil:leer'],
    });
    TestBed.configureTestingModule({
      imports: [MenuUsuarioComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: SesionService,
          useValue: { usuario, cuentaActiva: signal<CuentaVista | null>(null), salir: () => null, marcarSalida: () => undefined },
        },
      ],
    });
    const fixture = TestBed.createComponent(MenuUsuarioComponent);
    fixture.detectChanges();
    return fixture;
  }

  function abrir(fixture: ReturnType<typeof montar>): HTMLElement {
    (fixture.nativeElement.querySelector('button.usuario') as HTMLButtonElement).click();
    fixture.detectChanges();
    return document.querySelector('.mat-mdc-menu-panel') as HTMLElement;
  }

  it('el encabezado del menú lleva a «Mi cuenta» (/panel/ajustes) y dice que se puede tocar', () => {
    const panel = abrir(montar(null));
    const enlace = panel.querySelector('a[data-mi-cuenta]') as HTMLAnchorElement | null;
    expect(enlace).not.toBeNull();
    expect(enlace!.getAttribute('href')).toBe('/panel/ajustes');
    expect(enlace!.textContent).toContain('Ver mi cuenta');
    expect(enlace!.textContent).toContain('persona@ejemplo.invalid');
  });

  it('con foto en la sesión, el avatar del pie y el del menú la muestran', () => {
    const fixture = montar(FOTO);
    expect((fixture.nativeElement as HTMLElement).querySelector('img.avatar--foto')?.getAttribute('src')).toBe(FOTO);
    const panel = abrir(fixture);
    expect(panel.querySelector('img.avatar--foto')?.getAttribute('src')).toBe(FOTO);
  });

  it('al cambiar la foto en la sesión, el avatar cambia sin recargar', () => {
    const fixture = montar(null);
    expect((fixture.nativeElement as HTMLElement).querySelector('img')).toBeNull();
    usuario.update(u => (u ? { ...u, foto: FOTO } : u));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('img.avatar--foto')).not.toBeNull();
  });
});
