import { entradaIa, seccionAbierta } from '../ia-secciones';
import { CARGAR_SECCION_IA } from '../ia.routes';
import { permisosIa } from '../permisos-ia';
import { montar, texto } from '../ia-pruebas.spec';
import { MaterialIaComponent } from './material.component';

/** «Material para enviar»: lo que mandaban las asesoras, por confirmar y apagado; encenderlo lo confirma. */
describe('MaterialIaComponent («Material para enviar»)', () => {
  it('muestra lo cargado con «Por confirmar», en cuántas conversaciones lo mandaron y su (?) junto a los campos', async () => {
    const m = await montar(MaterialIaComponent);
    const pdf = m.q('[data-material="pdf-terminos-asesoria"]')!;
    expect(texto(pdf)).toContain('Por confirmar');
    expect(texto(pdf)).toContain('593 conversaciones');
    // La explicación de «por confirmar», una sola vez arriba (no en cada tarjeta).
    expect(pdf.querySelector('[data-por-confirmar-ayuda]')).toBeNull();
    expect(m.qs('[data-por-confirmar-ayuda]').length).toBe(1);
    expect(pdf.querySelector('[data-ver-archivo]')!.classList).toContain('ia-boton');
    expect(pdf.querySelectorAll('app-ayuda').length).toBe(2);
    expect(texto(m.q('[data-material="enlace-politica-compra"]'))).toContain('La IA lo puede mandar');
    expect(texto(m.q('[data-resumen-material]'))).toContain('1 por confirmar · 1 encendido');
  });

  it('encenderlo con su interruptor lo confirma y lo enciende', async () => {
    const m = await montar(MaterialIaComponent);
    const cambiar = spyOn(m.falso, 'cambiarMaterial').and.callThrough();
    expect(m.q('[data-material="pdf-terminos-asesoria"] [data-interruptor]')!.tagName.toLowerCase()).toBe('mat-slide-toggle');
    await m.clic('[data-material="pdf-terminos-asesoria"] [data-interruptor] button');
    expect(cambiar).toHaveBeenCalledOnceWith('m1', { activo: true });
    const pdf = m.q('[data-material="pdf-terminos-asesoria"]')!;
    expect(pdf.querySelector('[data-por-confirmar]')).toBeNull();
    expect(pdf.querySelector('[data-encendido]')).not.toBeNull();
    expect(m.q('[data-material="pdf-terminos-asesoria"] [data-interruptor] button')!.getAttribute('aria-checked')).toBe('true');
    expect(m.exito).toHaveBeenCalled();
  });

  it('sin el permiso del módulo, la sección no abre; un rol de solo consulta la ve sin cambiar nada', async () => {
    expect(seccionAbierta(entradaIa('material-para-enviar'), permisosIa(() => false))).toBeFalse();
    expect(CARGAR_SECCION_IA['material-para-enviar']).toBeDefined();
    const m = await montar(MaterialIaComponent, { rol: 'ninguno' });
    const cambiar = spyOn(m.falso, 'cambiarMaterial').and.callThrough();
    for (const b of m.qs<HTMLButtonElement>('[data-interruptor] button')) expect(b.disabled).toBeTrue();
    for (const t of m.qs<HTMLTextAreaElement>('[data-cuando-enviar]')) expect(t.disabled).toBeTrue();
    expect(cambiar).not.toHaveBeenCalled();
  });
});
