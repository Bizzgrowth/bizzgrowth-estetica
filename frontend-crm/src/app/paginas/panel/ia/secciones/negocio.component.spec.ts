import { montar, texto } from '../ia-pruebas.spec';
import { CAMPOS_NEGOCIO_IA, NegocioIaComponent } from './negocio.component';

/**
 * «Inteligencia artificial › Datos del negocio»: el nombre, la dirección, cómo llegar y el teléfono que dice el
 * asistente, cada uno con su ayuda (?) y el valor de siempre como pista; con borrador, aplica al publicar. Datos
 * [EJEMPLO]; nada sale a la red (IaFalso).
 */
describe('NegocioIaComponent', () => {
  it('cuatro campos con su ayuda, ya escritos con lo que dice hoy el asistente para editarlos encima', async () => {
    const m = await montar(NegocioIaComponent);
    const filas = m.qs('[data-campo-negocio]');
    expect(filas.map(f => f.getAttribute('data-campo-negocio'))).toEqual(['nombre', 'direccion', 'comoLlegar', 'telefono']);
    expect(filas.map(f => texto(f.querySelector('.campo__etiqueta')))).toEqual(['Nombre del negocio', 'Dirección', 'Cómo llegar', 'Teléfono para llamar']);
    for (const f of filas) expect(f.querySelector('[data-ayuda]')).not.toBeNull();
    // «No deja editar»: el valor de siempre era un texto de ejemplo gris; ahora está escrito en el campo.
    expect(m.q<HTMLInputElement>('#ia-negocio-direccion')!.value).toContain('Calle 1 # 2-3');
    expect(m.q<HTMLInputElement>('#ia-negocio-nombre')!.value).toBe('Negocio Ejemplo');
    expect(m.q<HTMLInputElement>('#ia-negocio-nombre')!.placeholder).toBe('');
    expect(m.q<HTMLInputElement>('#ia-negocio-telefono')!.value).toBe('');
    for (const c of CAMPOS_NEGOCIO_IA) expect(c.ayuda).not.toMatch(/te (paso|comunico)|te (va|van) a (escribir|llamar|contactar)/i);
  });

  it('corregir una letra del nombre lo guarda; dejarlo igual al de siempre o vacío no cambia nada', async () => {
    const m = await montar(NegocioIaComponent);
    await m.escribir('#ia-negocio-nombre', 'Negocio Ejemplo');
    expect(m.q<HTMLButtonElement>('[data-guardar]')!.disabled).toBeTrue();
    await m.escribir('#ia-negocio-nombre', '');
    expect(m.q<HTMLButtonElement>('[data-guardar]')!.disabled).toBeTrue();
    expect(texto(m.q('[data-campo-negocio="nombre"] .campo__pista'))).toContain('Negocio Ejemplo');
    await m.escribir('#ia-negocio-nombre', 'Negocio Ejemplo SAS');
    await m.clic('[data-guardar]');
    let valor: unknown;
    m.falso.seccion('negocio').subscribe(v => (valor = v.valor));
    expect((valor as { nombre: string | null }).nombre).toBe('Negocio Ejemplo SAS');
  });

  it('guardar la dirección y el teléfono los deja en el borrador; vacío vuelve al de siempre', async () => {
    const m = await montar(NegocioIaComponent);
    await m.escribir('#ia-negocio-direccion', 'Calle 1 # 2-3, Barrio [EJEMPLO], el negocio');
    await m.escribir('#ia-negocio-telefono', '+57 601 000 0000');
    await m.clic('[data-guardar]');
    let valor: unknown;
    m.falso.seccion('negocio').subscribe(v => (valor = v.valor));
    expect(valor).toEqual({ nombre: null, direccion: 'Calle 1 # 2-3, Barrio [EJEMPLO], el negocio', comoLlegar: null, telefono: '+57 601 000 0000' });
    await m.escribir('#ia-negocio-telefono', '');
    await m.clic('[data-guardar]');
    m.falso.seccion('negocio').subscribe(v => (valor = v.valor));
    expect((valor as { telefono: string | null }).telefono).toBeNull();
  });

  it('un teléfono con letras no se guarda: dice cómo escribirlo', async () => {
    const m = await montar(NegocioIaComponent);
    await m.escribir('#ia-negocio-telefono', 'llamar al 300');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-campo-negocio="telefono"] .campo__error'))).toContain('Solo números');
  });
});
