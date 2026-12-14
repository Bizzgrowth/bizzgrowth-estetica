import { firstValueFrom } from 'rxjs';
import { entradaIa, seccionAbierta } from '../ia-secciones';
import { montar, texto } from '../ia-pruebas.spec';
import { PreguntasIaComponent } from './preguntas.component';

/** «Preguntas que el agente no supo responder»: bandeja por frecuencia y crear el dato de conocimiento. */
describe('PreguntasIaComponent («Preguntas sin respuesta»)', () => {
  it('muestra las pendientes por frecuencia, con cuántas veces y cuándo', async () => {
    const m = await montar(PreguntasIaComponent);
    const filas = m.qs('[data-pregunta]');
    expect(filas.length).toBe(4);
    const veces = m.qs('[data-veces]').map(v => Number(v.getAttribute('data-veces')));
    expect(veces).toEqual([...veces].sort((a, b) => b - a));
    expect(texto(filas[0])).toContain('¿El servicio de ejemplo también lo hacen?');
    expect(texto(filas[0])).toContain('7 veces');
    expect(texto(filas[0])).toContain('Primera vez');
    expect(texto(m.q('[data-filtro-pregunta="pendiente"]'))).toContain('(4)');
  });

  it('«Crear dato de conocimiento a partir de esta pregunta»: crea el dato vigente y resuelve la pregunta con su id', async () => {
    const m = await montar(PreguntasIaComponent);
    const crear = spyOn(m.falso, 'crearTema').and.callThrough();
    const cambiar = spyOn(m.falso, 'cambiarPregunta').and.callThrough();
    await m.clic('[data-pregunta="consultoría-sudor-axilas"] [data-crear-conocimiento]');
    expect(m.q('[data-editor-respuesta]')).not.toBeNull();
    expect(m.q<HTMLInputElement>('#ia-preg-tema')!.value).toBe('¿El servicio de ejemplo también lo hacen?');
    await m.escribir('#ia-preg-valor', 'Sí: la consultoría estratégica también se usa para el sudor de las axilas. Se define en la asesoría.');
    await m.clic('[data-guardar-respuesta]');
    expect(crear).toHaveBeenCalledTimes(1);
    const entrada = crear.calls.mostRecent().args[0];
    expect(entrada.estado).toBe('vigente');
    expect(entrada.categoria).toBe('pregunta_frecuente');
    const creado = await firstValueFrom(m.falso.conocimiento({ q: '' }));
    const tema = creado.items.find(t => t.tema === '¿El servicio de ejemplo también lo hacen?')!;
    expect(tema).toBeDefined();
    expect(cambiar).toHaveBeenCalledOnceWith('q1', { estado: 'resuelta', temaConocimientoId: tema.id });
    expect(m.q('[data-pregunta="consultoría-sudor-axilas"]')).withContext('sale de las pendientes').toBeNull();
    expect(m.exito).toHaveBeenCalled();
  });

  it('sin respuesta no guarda y dice por qué', async () => {
    const m = await montar(PreguntasIaComponent);
    const crear = spyOn(m.falso, 'crearTema').and.callThrough();
    await m.clic('[data-pregunta="parqueadero-motos"] [data-crear-conocimiento]');
    await m.clic('[data-guardar-respuesta]');
    expect(crear).not.toHaveBeenCalled();
    expect(texto(m.q('[data-errores-respuesta]'))).toContain('Respuesta');
  });

  // el botón no hace salto de línea y medía más que su tarjeta: en 1280 px se salía 90 px.
  it('«Crear dato de conocimiento…» no se sale de la tarjeta de la pregunta', async () => {
    const m = await montar(PreguntasIaComponent);
    m.el().style.display = 'block';
    m.el().style.width = '320px';
    await m.pintar();
    for (const boton of m.qs<HTMLElement>('[data-crear-conocimiento]')) {
      const fila = boton.closest('li')!.getBoundingClientRect();
      const r = boton.getBoundingClientRect();
      expect(r.left).toBeGreaterThanOrEqual(fila.left - 0.5);
      expect(r.right).toBeLessThanOrEqual(fila.right + 0.5);
    }
  });

  it('descartar y volver a pendiente', async () => {
    const m = await montar(PreguntasIaComponent);
    await m.clic('[data-pregunta="mascotas-sede"] [data-descartar]');
    expect(m.q('[data-pregunta="mascotas-sede"]')).toBeNull();
    await m.clic('[data-filtro-pregunta="descartada"]');
    expect(m.q('[data-pregunta="mascotas-sede"]')).not.toBeNull();
    await m.clic('[data-pregunta="mascotas-sede"] [data-reabrir]');
    await m.clic('[data-filtro-pregunta="pendiente"]');
    expect(m.q('[data-pregunta="mascotas-sede"]')).not.toBeNull();
  });

  it('las resueltas enlazan al conocimiento', async () => {
    const m = await montar(PreguntasIaComponent);
    await m.clic('[data-filtro-pregunta="resuelta"]');
    expect(m.q('[data-pregunta="horario-domingo"] [data-ver-conocimiento]')).not.toBeNull();
    expect(m.q('[data-pregunta="horario-domingo"] [data-crear-conocimiento]')).toBeNull();
  });

  it('sin el permiso del módulo la ve sin botones; la sección pide ia:gestionar', async () => {
    const m = await montar(PreguntasIaComponent, { rol: 'ninguno' });
    expect(m.qs('[data-pregunta]').length).toBe(4);
    expect(m.q('[data-crear-conocimiento]')).toBeNull();
    expect(m.q('[data-descartar]')).toBeNull();
    expect(m.q('[data-solo-lectura]')).not.toBeNull();
    const entrada = entradaIa('preguntas-sin-respuesta')!;
    expect(seccionAbierta(entrada, { gestionar: true } as never)).toBeTrue();
    expect(seccionAbierta(entrada, { gestionar: false } as never)).toBeFalse();
  });
});
