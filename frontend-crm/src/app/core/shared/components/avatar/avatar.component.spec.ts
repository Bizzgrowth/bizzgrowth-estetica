import { TestBed } from '@angular/core/testing';
import { AvatarComponent } from './avatar.component';

/**
 * Avatar con foto (066): con foto se pinta la foto por `[src]`; sin foto, o si
 * la foto no carga, vuelve el dibujo generado del nombre. Nombre inventado.
 */
describe('AvatarComponent · foto de perfil', () => {
  /** PNG de 1×1 transparente: suficiente para que el `<img>` cargue. */
  const FOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

  function montar(foto: string | null) {
    const fixture = TestBed.createComponent(AvatarComponent);
    fixture.componentRef.setInput('nombre', 'Persona Inventada');
    fixture.componentRef.setInput('foto', foto);
    fixture.componentRef.setInput('tamano', 44);
    fixture.detectChanges();
    return fixture;
  }

  it('sin foto pinta el avatar generado', () => {
    const html = montar(null).nativeElement as HTMLElement;
    expect(html.querySelector('img')).toBeNull();
    expect(html.querySelector('svg.avatar, .avatar--iniciales')).not.toBeNull();
  });

  it('con foto la pinta tal cual, del tamaño pedido y sin texto alternativo (es decorativa)', () => {
    const html = montar(FOTO).nativeElement as HTMLElement;
    const imagen = html.querySelector('img.avatar--foto') as HTMLImageElement | null;
    expect(imagen).not.toBeNull();
    expect(imagen!.getAttribute('src')).toBe(FOTO);
    expect(imagen!.getAttribute('width')).toBe('44');
    expect(imagen!.alt).toBe('');
    expect(html.querySelector('svg.avatar')).toBeNull();
  });

  it('si la foto no carga, vuelve el generado; una foto nueva lo intenta otra vez', () => {
    const fixture = montar('data:image/png;base64,AAAA');
    const html = fixture.nativeElement as HTMLElement;
    html.querySelector('img')!.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(html.querySelector('img')).toBeNull();

    fixture.componentRef.setInput('foto', FOTO);
    fixture.detectChanges();
    expect(html.querySelector('img')).not.toBeNull();
  });
});
