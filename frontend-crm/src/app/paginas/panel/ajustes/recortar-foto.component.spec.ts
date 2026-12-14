import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ZOOM_MAXIMO, ZOOM_MINIMO, abrirFoto, soltarFoto, type FotoAbierta } from './foto-perfil';
import { RecortarFotoComponent } from './recortar-foto.component';

/**
 * Encuadre de la foto de perfil: se mueve con el puntero y con
 * las flechas, se acerca con + y −, con la rueda y con los botones, nunca
 * baja del zoom que cubre el círculo y «Guardar foto» cierra con el data URL
 * ya recortado. La imagen es un rectángulo de color dibujado aquí.
 */
describe('RecortarFotoComponent · encuadre de la foto', () => {
  let foto: FotoAbierta;
  let cerrar: jasmine.Spy;

  async function pngApaisado(): Promise<File> {
    const lienzo = document.createElement('canvas');
    lienzo.width = 640;
    lienzo.height = 360;
    const contexto = lienzo.getContext('2d')!;
    contexto.fillStyle = '#2c4b86';
    contexto.fillRect(0, 0, 640, 360);
    const blob = await new Promise<Blob>(resolver => lienzo.toBlob(b => resolver(b!), 'image/png'));
    return new File([blob], 'prueba.png', { type: 'image/png' });
  }

  beforeEach(async () => {
    foto = await abrirFoto(await pngApaisado());
    cerrar = jasmine.createSpy('close');
    TestBed.configureTestingModule({
      imports: [RecortarFotoComponent],
      providers: [
        provideNoopAnimations(),
        { provide: MAT_DIALOG_DATA, useValue: { foto } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
      ],
    });
  });

  afterEach(() => soltarFoto(foto));

  function montar(): ComponentFixture<RecortarFotoComponent> {
    const fixture = TestBed.createComponent(RecortarFotoComponent);
    fixture.detectChanges();
    return fixture;
  }

  const escenario = (fixture: ComponentFixture<RecortarFotoComponent>) =>
    (fixture.nativeElement as HTMLElement).querySelector('[data-escenario]') as HTMLElement;

  function tecla(fixture: ComponentFixture<RecortarFotoComponent>, key: string, shiftKey = false): void {
    escenario(fixture).dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    fixture.detectChanges();
  }

  it('muestra la foto detrás del círculo, con zoom 1 y centrada', () => {
    const fixture = montar();
    const imagen = (fixture.nativeElement as HTMLElement).querySelector('[data-imagen-recorte]') as HTMLImageElement;
    expect(imagen.getAttribute('src')).toBe(foto.url);
    expect(fixture.componentInstance.encuadre()).toEqual({ zoom: 1, x: 0, y: 0 });
    // 640×360 con zoom 1: el alto mide el círculo (100 %) y el ancho, 640/360 de él.
    expect(imagen.style.height).toBe('100%');
    expect(parseFloat(imagen.style.width)).toBeCloseTo((640 / 360) * 100, 1);
  });

  it('las flechas mueven la foto y se detienen en su borde; + y − cambian el zoom', () => {
    const fixture = montar();
    const componente = fixture.componentInstance;

    tecla(fixture, 'ArrowRight');
    expect(componente.encuadre().x).toBeCloseTo(0.02, 6);
    // En alto no hay margen con zoom 1: la foto apaisada ya lo cubre justo.
    tecla(fixture, 'ArrowDown');
    expect(componente.encuadre().y).toBe(0);
    // Con Mayús muchas veces: se queda en el borde, sin huecos.
    for (let i = 0; i < 20; i++) tecla(fixture, 'ArrowRight', true);
    expect(componente.encuadre().x).toBeCloseTo((640 / 360 - 1) / 2, 6);

    tecla(fixture, '+');
    expect(componente.encuadre().zoom).toBeCloseTo(1.1, 6);
    tecla(fixture, '-');
    tecla(fixture, '-');
    expect(componente.encuadre().zoom).toBe(ZOOM_MINIMO);
  });

  it('el zoom no sale de sus márgenes con los botones ni con la rueda', () => {
    const fixture = montar();
    const componente = fixture.componentInstance;
    const html = fixture.nativeElement as HTMLElement;
    expect((html.querySelector('[data-alejar]') as HTMLButtonElement).disabled).toBeTrue();

    escenario(fixture).dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(componente.encuadre().zoom).toBeGreaterThan(1);

    for (let i = 0; i < 60; i++) (html.querySelector('[data-acercar]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(componente.encuadre().zoom).toBe(ZOOM_MAXIMO);
    expect((html.querySelector('[data-acercar]') as HTMLButtonElement).disabled).toBeTrue();
  });

  it('arrastrar con el puntero mueve la foto en proporción al círculo', () => {
    const fixture = montar();
    const html = fixture.nativeElement as HTMLElement;
    const diametro = (html.querySelector('.recortar__ventana') as HTMLElement).getBoundingClientRect().width;
    expect(diametro).toBeGreaterThan(0);
    const puntero = (tipo: string, x: number) =>
      escenario(fixture).dispatchEvent(
        new PointerEvent(tipo, { pointerId: 7, pointerType: 'mouse', button: 0, clientX: x, clientY: 100, bubbles: true, cancelable: true }),
      );

    puntero('pointerdown', 100);
    puntero('pointermove', 100 + diametro * 0.1);
    puntero('pointerup', 100 + diametro * 0.1);
    fixture.detectChanges();
    expect(fixture.componentInstance.encuadre().x).toBeCloseTo(0.1, 6);

    // Soltado el puntero, moverlo ya no arrastra.
    puntero('pointermove', 400);
    expect(fixture.componentInstance.encuadre().x).toBeCloseTo(0.1, 6);
  });

  it('«Guardar foto» cierra con el data URL recortado', () => {
    const fixture = montar();
    tecla(fixture, '+');
    ((fixture.nativeElement as HTMLElement).querySelector('[data-guardar-recorte]') as HTMLButtonElement).click();
    expect(cerrar).toHaveBeenCalledTimes(1);
    expect(cerrar.calls.mostRecent().args[0]).toMatch(/^data:image\/(webp|jpeg);base64,/);
  });

  it('«Cancelar» cierra sin foto', () => {
    const fixture = montar();
    ((fixture.nativeElement as HTMLElement).querySelector('[data-cancelar-recorte]') as HTMLButtonElement).click();
    expect(cerrar).toHaveBeenCalledOnceWith();
  });
});
