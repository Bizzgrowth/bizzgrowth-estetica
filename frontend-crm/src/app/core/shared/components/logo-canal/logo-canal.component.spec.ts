import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CANALES } from '@bizzgrowth-crm/contratos';
import { ETIQUETA_CANAL } from '../../utilidades/formato';
import { LogoCanalComponent } from './logo-canal.component';

/**
 * El logo dice por dónde llegó la persona. Lo que se comprueba: cada canal del
 * contrato tiene su dibujo y su nombre accesible, y un canal desconocido no
 * rompe la tarjeta (sale neutro y lo dice).
 */
describe('LogoCanalComponent', () => {
  let fixture: ComponentFixture<LogoCanalComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [LogoCanalComponent] }).compileComponents();
    fixture = TestBed.createComponent(LogoCanalComponent);
  });

  function pintar(canal: string | null): HTMLElement {
    fixture.componentRef.setInput('canal', canal);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('[role="img"]')!;
  }

  for (const canal of CANALES) {
    it(`«${canal}» se dibuja con su logo y un nombre accesible`, () => {
      const logo = pintar(canal);
      expect(logo.getAttribute('data-canal')).toBe(canal);
      expect(logo.getAttribute('aria-label')).toBe(`Canal: ${ETIQUETA_CANAL[canal]}`);
      expect(logo.querySelector('svg')).not.toBeNull();
      // El SVG es decorativo: el nombre lo pone el contenedor, no se lee dos veces.
      expect(logo.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    });
  }

  it('las tres marcas llevan glifo relleno; local y referido, pictograma de trazo', () => {
    for (const canal of ['whatsapp', 'instagram', 'facebook']) {
      expect(pintar(canal).querySelector('svg.trazo')).withContext(canal).toBeNull();
    }
    for (const canal of ['local', 'referido']) {
      expect(pintar(canal).querySelector('svg.trazo')).withContext(canal).not.toBeNull();
    }
  });

  it('un canal que el contrato no conoce sale neutro y lo dice', () => {
    const logo = pintar('tiktok');
    expect(logo.getAttribute('data-canal')).toBe('desconocido');
    expect(logo.getAttribute('aria-label')).toBe('Canal desconocido');
    expect(logo.querySelector('svg')).not.toBeNull();
  });

  it('sin canal también sale neutro', () => {
    expect(pintar(null).getAttribute('data-canal')).toBe('desconocido');
  });

  it('respeta el tamaño pedido', () => {
    fixture.componentRef.setInput('tamano', 40);
    const logo = pintar('whatsapp');
    expect(logo.style.width).toBe('40px');
    expect(logo.style.height).toBe('40px');
  });
});
