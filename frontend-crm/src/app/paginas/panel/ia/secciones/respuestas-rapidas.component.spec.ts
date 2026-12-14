import { getTestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { ConfirmarDialogComponent } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import type { IaFalso } from '../ia-falso';
import { montar, texto } from '../ia-pruebas.spec';
import { EditorRespuestaRapidaComponent, type DatosEditorRespuesta } from './editor-respuesta-rapida.component';
import { RespuestasRapidasIaComponent } from './respuestas-rapidas.component';

/** «Respuestas rápidas de Chatwoot»: la lista que se publica, el interruptor con su confirmación y el editor. */
describe('RespuestasRapidasIaComponent («Respuestas rápidas de Chatwoot»)', () => {
  it('enseña cada respuesta con su texto como queda en Chatwoot, su estado y, si falta un dato, cuál; y la última actualización', async () => {
    const m = await montar(RespuestasRapidasIaComponent);
    const asesoria = m.q('[data-respuesta="asesoria"]')!;
    expect(texto(asesoria)).toContain('/asesoria');
    expect(texto(asesoria.querySelector('[data-texto-final]'))).toContain('150.000 pesos');
    expect(asesoria.querySelector('[data-estado]')!.getAttribute('data-estado')).toBe('en_chatwoot');
    expect(texto(m.q('[data-respuesta="despedida"] [data-texto-final]'))).toContain('Hola [Nombre del cliente]');
    const politica = m.q('[data-respuesta="politica"]')!;
    expect(texto(politica.querySelector('[data-motivo]'))).toContain('no tiene «texto al enviar»');
    expect(texto(politica.querySelector('[data-texto-final]'))).not.toContain('{');
    expect(m.q('[data-respuesta="premium"] [data-reemplazar]')).not.toBeNull();
    expect(texto(m.q('[data-estado-sinc]'))).toContain('Última actualización');
  });

  it('encender pide confirmar con lo que va a hacer en Chatwoot (crear, actualizar, iguales, las hechas a mano) y luego enciende', async () => {
    const m = await montar(RespuestasRapidasIaComponent, {
      antes: f => ((f as unknown as { sincronizacionRespuestas: { activa: boolean } }).sincronizacionRespuestas.activa = false),
    });
    const plan = spyOn(m.falso, 'planRespuestasRapidas').and.callThrough();
    const interruptor = spyOn(m.falso, 'interruptorRespuestasRapidas').and.callThrough();
    await m.clic('[data-interruptor] button');
    expect(plan).toHaveBeenCalled();
    const [componente, config] = m.dialogo.open.calls.mostRecent().args;
    expect(componente).toBe(ConfirmarDialogComponent);
    expect(config.data.mensaje).toContain('actualizar 1');
    expect(config.data.mensaje).toContain('no se tocan');
    expect((config.data.avisos as string[]).join(' ')).toContain('/premium');
    expect(interruptor).toHaveBeenCalledOnceWith(true);
  });

  it('el editor: vista previa con los datos del CRM; cambiar el código de una publicada pide confirmar encima y luego guarda', async () => {
    const lista = await montar(RespuestasRapidasIaComponent);
    const falso = lista.falso as IaFalso;
    const asesoria = (lista.componente as RespuestasRapidasIaComponent).items().find(r => r.codigo === 'asesoria')!;
    const datos: DatosEditorRespuesta = { respuesta: asesoria, datos: (lista.componente as RespuestasRapidasIaComponent).datos(), grupos: ['Secuencia del chat'], sincronizaActiva: true };
    const cerrar = jasmine.createSpy('close');
    // Otro montaje en la misma prueba: el editor con su diálogo.
    getTestBed().resetTestingModule();
    const m = await montar(EditorRespuestaRapidaComponent, {
      falso,
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: datos },
        { provide: MatDialogRef, useValue: { close: cerrar } },
      ],
    });
    expect(texto(m.q('[data-final]'))).toContain('150.000 pesos');
    await m.escribir('[data-campo="texto"]', 'Cuesta {enlace:no-existe}');
    expect(texto(m.q('[data-falta]'))).toContain('No existe el enlace');
    await m.escribir('[data-campo="texto"]', 'Hola {nombre_cliente}, cuesta {precio_asesoria}.');
    expect(texto(m.q('[data-final]'))).toBe('Hola [Nombre del cliente], cuesta 150.000.');

    const editar = spyOn(falso, 'editarRespuestaRapida').and.callThrough();
    await m.escribir('[data-campo="codigo"]', 'costo-asesoria');
    m.dialogo.respuesta = false;
    await m.clic('[data-guardar]');
    const [componente, config] = m.dialogo.open.calls.mostRecent().args;
    expect(componente).toBe(ConfirmarDialogComponent);
    expect(config.data.destructivo).toBeTrue();
    expect(config.data.titulo).toBe('Cambiar /asesoria por /costo-asesoria');
    expect(editar).not.toHaveBeenCalled();
    m.dialogo.respuesta = true;
    await m.clic('[data-guardar]');
    expect(editar).toHaveBeenCalledOnceWith(asesoria.id, jasmine.objectContaining({ codigo: 'costo-asesoria', version: asesoria.version }));
    expect(cerrar).toHaveBeenCalledWith(jasmine.objectContaining({ guardada: jasmine.objectContaining({ codigo: 'costo-asesoria' }) }));
  });
});
