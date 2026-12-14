import { TestBed } from '@angular/core/testing';
import { CargandoMarcaComponent } from './cargando-marca.component';

/**
 * El loader de la marca: lo que importa es que el texto se vea y lo anuncie
 * el lector de pantalla, que la variante de página sea una tarjeta con el logo
 * y la ruedita, y que la variante en línea se quede pequeña y sin tarjeta.
 */
describe('CargandoMarcaComponent', () => {
  function crear(entradas: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(CargandoMarcaComponent);
    Object.entries(entradas).forEach(([nombre, valor]) => fixture.componentRef.setInput(nombre, valor));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('se anuncia como estado con «Cargando…»', () => {
    const host = crear();
    expect(host.getAttribute('role')).toBe('status');
    expect(host.getAttribute('aria-live')).toBe('polite');
    expect(host.querySelector('.cargando-marca__texto')?.textContent?.trim()).toBe('Cargando…');
  });

  it('el texto se ve en pantalla por defecto', () => {
    const host = crear();
    const texto = host.querySelector('.cargando-marca__texto');
    expect(texto).not.toBeNull();
    expect(texto?.classList).not.toContain('cargando-marca__texto--oculto');
  });

  it('acepta otro mensaje y puede dejarlo solo para lectores de pantalla', () => {
    const host = crear({ texto: 'Abriendo la sección…', textoVisible: false });
    const texto = host.querySelector('.cargando-marca__texto');
    expect(texto?.textContent?.trim()).toBe('Abriendo la sección…');
    expect(texto?.classList).toContain('cargando-marca__texto--oculto');
  });

  it('en la variante página es una tarjeta con el logo, la ruedita y el texto', () => {
    const host = crear();
    const tarjeta = host.querySelector('.cargando-marca__tarjeta');
    expect(tarjeta).not.toBeNull();
    // El logo de la empresa, con el nombre.
    expect(tarjeta?.querySelector('app-logotipo svg')).not.toBeNull();
    expect(tarjeta?.querySelector('.logotipo__nombre')?.textContent?.trim()).toBe('Bizzgrowth');
    expect(tarjeta?.querySelector('.cargando-marca__rueda')).not.toBeNull();
    expect(tarjeta?.querySelector('.cargando-marca__texto')).not.toBeNull();
    // El dibujo no se lee: el lector anuncia solo el texto.
    expect(tarjeta?.querySelector('.cargando-marca__logo')?.getAttribute('aria-hidden')).toBe('true');
    expect(tarjeta?.querySelector('.cargando-marca__rueda')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('en la variante línea no hay tarjeta ni logo: solo la ruedita y el texto', () => {
    const host = crear({ variante: 'linea', texto: 'Cargando las reglas…' });
    expect(host.classList).toContain('cargando-marca--linea');
    expect(host.querySelector('.cargando-marca__tarjeta')).toBeNull();
    expect(host.querySelector('app-logotipo')).toBeNull();
    expect(host.querySelector('.cargando-marca__rueda')).not.toBeNull();
    expect(host.querySelector('.cargando-marca__texto')?.textContent?.trim()).toBe('Cargando las reglas…');
  });
});
