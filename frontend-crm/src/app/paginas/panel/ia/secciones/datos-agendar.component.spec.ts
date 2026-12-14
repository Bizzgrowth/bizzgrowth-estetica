import { DATOS_AGENDAR_FIJOS } from '@bizzgrowth-crm/contratos';
import { montar, texto } from '../ia-pruebas.spec';
import { DatosAgendarIaComponent } from './datos-agendar.component';

/**
 * «Datos para agendar» es la única lista de lo que la IA pide antes de apartar o de pasar a una persona: arranca con los
 * fijos (los obligatorios, la edad y el servicio), que se redactan pero no se quitan, y el negocio suma los suyos. El
 * día y la hora no están: los trae el cupo.
 */
describe('DatosAgendarIaComponent', () => {
  it('muestra los fijos en orden, marcados, sin día ni hora', async () => {
    const m = await montar(DatosAgendarIaComponent);
    expect(m.qs('[data-dato]').map(e => e.getAttribute('data-dato'))).toEqual([...DATOS_AGENDAR_FIJOS]);
    expect(m.qs('[data-dato] [data-fijo]').length).toBe(DATOS_AGENDAR_FIJOS.length);
    expect(m.q('[data-dato="diaPreferido"]')).toBeNull();
  });

  it('un fijo no se quita ni deja de exigirse, pero su nombre sí se cambia', async () => {
    const m = await montar(DatosAgendarIaComponent);
    expect(m.q('[data-quitar="numeroDocumento"]')).toBeNull();
    await m.clic('[data-dato="numeroDocumento"] .ia-boton-fila');
    expect(m.q('[data-nota-fijo]')).not.toBeNull();
    expect(m.q<HTMLFieldSetElement>('[data-exigido]')!.disabled).toBeTrue();
    expect(m.q<HTMLInputElement>('[data-exigir-apartar]')!.checked).toBeTrue();
    await m.escribir('#ia-dato-etiqueta', 'Número de cédula');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-dato="numeroDocumento"]'))).toContain('Número de cédula');
  });

  it('agrega un dato del negocio, exigido solo para apartar, y lo quita', async () => {
    const m = await montar(DatosAgendarIaComponent);
    await m.clic('[data-agregar]');
    await m.escribir('#ia-dato-etiqueta', 'Ciudad de residencia');
    expect(texto(m.q('[data-clave-nueva]'))).toContain('ciudadDeResidencia');
    await m.escribir('#ia-dato-descripcion', 'La ciudad donde vive, para saber si puede venir a la sede.');
    const traspaso = m.q<HTMLInputElement>('[data-exigir-traspaso]')!;
    traspaso.checked = false;
    traspaso.dispatchEvent(new Event('change'));
    await m.pintar();
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-dato="ciudadDeResidencia"]'))).toContain('Solo para apartar un cupo');
    expect(texto(m.q('[data-dato="ciudadDeResidencia"]'))).toContain('Del negocio');
    // Quitar pregunta antes, en rojo, diciendo qué se pierde; si se cancela, el dato sigue.
    m.dialogo.respuesta = false;
    await m.clic('[data-quitar="ciudadDeResidencia"]');
    const datos = m.dialogo.open.calls.mostRecent().args[1].data;
    expect(datos.titulo).toBe('Quitar «Ciudad de residencia»');
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('hasta que publiques');
    expect(m.q('[data-dato="ciudadDeResidencia"]')).not.toBeNull();
    m.dialogo.respuesta = true;
    await m.clic('[data-quitar="ciudadDeResidencia"]');
    expect(m.q('[data-dato="ciudadDeResidencia"]')).toBeNull();
  });

  it('el día y la hora no se agregan: los trae el cupo', async () => {
    const m = await montar(DatosAgendarIaComponent);
    await m.clic('[data-agregar]');
    await m.escribir('#ia-dato-etiqueta', 'Dia preferido');
    await m.escribir('#ia-dato-descripcion', 'El día que prefiere para la cita.');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-errores]'))).toContain('trae el cupo');
  });
});
