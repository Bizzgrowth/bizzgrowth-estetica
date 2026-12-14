import { botonDelSelector, opcionesDelSelector } from '../../../../core/shared/components/selector/selector.testing';
import { montar, texto } from '../ia-pruebas.spec';
import { ServiciosIaComponent } from './servicios.component';

/**
 * Protocolos de la IA (skills): los seis iniciales, obligatorios que no
 * se desactivan, editar cuándo aplica / qué hace / a quién avisa / etiqueta /
 * mensaje, crear uno nuevo con sus campos obligatorios, volver al valor por
 * defecto, reordenar, y la banda de «consulta en vivo».
 */
describe('ServiciosIaComponent', () => {
  it('lista los siete iniciales (con la amenaza de demanda) y dice que el agente los consulta en vivo', async () => {
    const m = await montar(ServiciosIaComponent);
    expect(m.qs('[data-servicio]').map(e => e.getAttribute('data-servicio'))).toEqual([
      'comprobante-pago',
      'solicitud-datos',
      'crisis',
      'sintoma-post-servicio',
      'pide-persona',
      'queja',
      'amenaza-legal',
    ]);
    expect(texto(m.q('[data-modo="consulta-borrador"]'))).toContain('Se aplica al publicar');
    expect(texto(m.q('[data-servicio="crisis"]'))).toContain('Obligatorio');
  });

  // con el cambio de: por defecto la IA avisa y sigue; con «No» y la
  // conversación pasada a una persona, deja de responder en ella. El panel dice las dos cosas y el negocio lo cambia.
  it('la ayuda de «Después, sigue atendiendo» explica el Sí y el No; por defecto, pasa a una persona y sigue', async () => {
    const m = await montar(ServiciosIaComponent);
    await m.clic('[data-servicio="amenaza-legal"] .ia-boton-fila');
    const pista = texto(m.q('[data-pista-detiene]'));
    expect(pista).toContain('Sí: la IA avisa al equipo y sigue respondiendo');
    expect(pista).toContain('la IA deja de responder en esa conversación hasta que alguien del equipo pulse «La IA continúa» en Chatwoot');
    expect(pista).not.toContain('Que siga la IA');
    expect(opcionesDelSelector(m.el(), '#ia-proc-persona')[0]!.texto).toContain('Por defecto (Sí)');
    expect(opcionesDelSelector(m.el(), '#ia-proc-sigue')[0]!.texto).toContain('Por defecto (Sí)');
    expect(botonDelSelector(m.el(), '#ia-proc-sigue').disabled).toBeFalse();
    // El negocio lo cambia a «No» y lo guarda en el borrador (se aplica al publicar).
    await m.elegir('#ia-proc-sigue', 'no');
    await m.clic('[data-guardar]');
    expect(m.exito).toHaveBeenCalled();
    let fila: unknown;
    m.falso.lista('servicio').subscribe(l => (fila = l.items.find(i => i.clave === 'amenaza-legal')));
    expect((fila as { efectivo: { sigueAtendiendo: boolean; pasaAPersona: boolean } }).efectivo).toEqual(jasmine.objectContaining({ sigueAtendiendo: false, pasaAPersona: true }));
  });

  it('un obligatorio se edita, pero su casilla «Activo» no se puede apagar', async () => {
    const m = await montar(ServiciosIaComponent);
    await m.clic('[data-servicio="crisis"] .ia-boton-fila');
    expect(m.q<HTMLInputElement>('[data-activo]')!.disabled).toBeTrue();
    expect(m.q<HTMLTextAreaElement>('#ia-proc-cuando')!.readOnly).toBeFalse();
  });

  it('edita cuándo aplica, a quién avisa y la etiqueta, y lo guarda en el borrador', async () => {
    const m = await montar(ServiciosIaComponent);
    await m.clic('[data-servicio="comprobante-pago"] .ia-boton-fila');
    expect(m.q('[data-defecto="ia-proc-cuando"]')).not.toBeNull();
    await m.escribir('#ia-proc-cuando', 'El cliente manda la foto de una transferencia o de un pago con tarjeta.');
    await m.elegir('[data-responsable]', 'agenda');
    await m.escribir('#ia-proc-etiqueta', 'pago-recibido');
    await m.clic('[data-guardar]');
    expect(m.exito).toHaveBeenCalled();
    let fila: unknown;
    m.falso.lista('servicio').subscribe(l => (fila = l.items.find(i => i.clave === 'comprobante-pago')));
    expect(fila).toEqual(jasmine.objectContaining({ origen: 'editado' }));
    expect((fila as { efectivo: { responsable: string; etiqueta: string } }).efectivo.responsable).toBe('agenda');
    expect((fila as { efectivo: { etiqueta: string } }).efectivo.etiqueta).toBe('pago-recibido');
    expect(texto(m.q('[data-servicio="comprobante-pago"]'))).toContain('Editado');
  });

  it('una etiqueta con mayúsculas o espacios no se manda', async () => {
    const m = await montar(ServiciosIaComponent);
    await m.clic('[data-servicio="queja"] .ia-boton-fila');
    await m.escribir('#ia-proc-etiqueta', 'Queja Grave');
    const antes = m.falso.revisionActual();
    await m.clic('[data-guardar]');
    expect(m.falso.revisionActual()).toBe(antes);
    expect(texto(m.q('[data-errores]'))).toContain('Etiqueta');
  });

  it('uno nuevo exige nombre, cuándo aplica y qué hace; con ellos se crea con su clave', async () => {
    const m = await montar(ServiciosIaComponent);
    await m.clic('[data-agregar]');
    await m.escribir('#ia-proc-nombre', 'Pide factura');
    expect(texto(m.q('[data-clave-nueva]'))).toContain('pide-factura');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-errores]'))).toContain('Cuándo aplica');
    await m.escribir('#ia-proc-cuando', 'El cliente pide la factura electrónica de un pago.');
    await m.escribir('#ia-proc-hace', 'Deja una nota a pagos con el pedido y le dice que se la envían por correo.');
    await m.clic('[data-guardar]');
    expect(m.q('[data-servicio="pide-factura"]')).not.toBeNull();
    expect(texto(m.q('[data-servicio="pide-factura"]'))).toContain('Del negocio');
  });

  it('«Volver al valor por defecto» borra lo editado del borrador', async () => {
    const m = await montar(ServiciosIaComponent);
    await m.clic('[data-servicio="queja"] .ia-boton-fila');
    await m.escribir('#ia-proc-mensaje', 'Lamento lo ocurrido; ya le paso tu mensaje a la persona encargada.');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-servicio="queja"]'))).toContain('Editado');
    await m.clic('[data-secundario]');
    expect(texto(m.q('[data-servicio="queja"]'))).toContain('Por defecto');
  });

  it('reordena con las flechas', async () => {
    const m = await montar(ServiciosIaComponent);
    const bajar = m.q<HTMLButtonElement>('[data-servicio="comprobante-pago"] .ia-icono-boton--abajo')!;
    bajar.click();
    await m.pintar();
    expect(m.qs('[data-servicio]')[0].getAttribute('data-servicio')).toBe('solicitud-datos');
  });

  it('sin el permiso del módulo (ia:gestionar): solo lectura, sin agregar ni reordenar', async () => {
    const m = await montar(ServiciosIaComponent, { rol: 'ninguno' });
    expect(m.q('[data-agregar]')).toBeNull();
    expect(m.q('[data-servicio] .ia-icono-boton')).toBeNull();
    await m.clic('[data-servicio="queja"] .ia-boton-fila');
    expect(m.q<HTMLTextAreaElement>('#ia-proc-hace')!.readOnly).toBeTrue();
    expect(m.q('[data-guardar]')).toBeNull();
  });

  it('con 409 conserva lo escrito en el servicio', async () => {
    const m = await montar(ServiciosIaComponent);
    await m.clic('[data-servicio="queja"] .ia-boton-fila');
    await m.escribir('#ia-proc-hace', 'Escucha, no discute y pasa la queja a quien corresponde.');
    m.falso.simularCambioAjeno();
    await m.clic('[data-guardar]');
    expect(m.q('[data-conflicto]')).not.toBeNull();
    expect(m.q<HTMLTextAreaElement>('#ia-proc-hace')!.value).toBe('Escucha, no discute y pasa la queja a quien corresponde.');
  });
});
