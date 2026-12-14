import { opcionesDelSelector } from '../../../../core/shared/components/selector/selector.testing';
import { montar, texto } from '../ia-pruebas.spec';
import { ResponsablesIaComponent } from './responsables.component';

/** Responsables: los cinco iniciales, a quién llegan, uno nuevo y solo lectura. */
describe('ResponsablesIaComponent', () => {
  it('lista los cinco responsables con a quién llegan en Chatwoot', async () => {
    const m = await montar(ResponsablesIaComponent);
    expect(m.qs('[data-responsable]').length).toBe(5);
    expect(texto(m.q('[data-responsable="pagos"]'))).toContain('Solo deja la nota');
  });

  it('el equipo de Chatwoot se elige de la lista (no se escribe el número); sin horario propio', async () => {
    const m = await montar(ResponsablesIaComponent);
    await m.clic('[data-responsable="pagos"] .ia-boton-fila');
    expect(m.q('[data-horario-propio]')).toBeNull();
    expect(m.q('input#ia-resp-equipo')).toBeNull();
    expect(opcionesDelSelector(m.el(), '#ia-resp-equipo').map(o => o.texto)).toEqual(['Ninguno', 'Agenda [EJEMPLO]', 'Pagos [EJEMPLO]']);
    await m.elegir('#ia-resp-equipo', '7');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-responsable="pagos"]'))).toContain('Pagos [EJEMPLO]');
    let equipo: number | null = null;
    m.falso.lista('responsable').subscribe(l => (equipo = l.items.find(i => i.clave === 'pagos')!.efectivo.chatwootEquipoId));
    expect(equipo as number | null).toBe(7);
  });

  it('crea un responsable nuevo', async () => {
    const m = await montar(ResponsablesIaComponent);
    await m.clic('[data-agregar]');
    await m.escribir('#ia-resp-nombre', 'Coordinación comercial');
    await m.clic('[data-guardar]');
    expect(m.q('[data-responsable="coordinacion-comercial"]')).not.toBeNull();
  });

  it('sin el permiso del módulo (ia:gestionar) no se agrega ni se guarda', async () => {
    const m = await montar(ResponsablesIaComponent, { rol: 'ninguno' });
    expect(m.q('[data-agregar]')).toBeNull();
    await m.clic('[data-responsable="pagos"] .ia-boton-fila');
    expect(m.q('[data-guardar]')).toBeNull();
  });
});
