import { signal } from '@angular/core';
import { of } from 'rxjs';
import { IA_POR_DEFECTO, type InterruptorVista } from '@bizzgrowth-crm/contratos';
import { InterruptoresService } from '../../../../core/shared/components/interruptores/interruptores.component';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { puedeAbrirRuta } from '../../../../core/shared/utilidades/modulos-panel';
import { montar, ROLES, sesionFalsa, texto } from '../ia-pruebas.spec';
import { ComportamientoIaComponent } from './comportamiento.component';
import { ConocimientoIaComponent } from './conocimiento.component';

/**
 * Comportamiento: tono y los cuatro textos largos con contador, guía del valor
 * por defecto, validación del contrato antes de guardar, el 409 que conserva
 * lo escrito, solo lectura sin permiso, y las reglas de negocio al instante.
 */
describe('ComportamientoIaComponent', () => {
  it('muestra los cuatro textos vacíos con su guía por defecto y cuántos caracteres quedan', async () => {
    const m = await montar(ComportamientoIaComponent);
    expect(m.qs('app-campo-texto-ia').length).toBeGreaterThanOrEqual(4);
    expect(m.q('[data-defecto="ia-comp-identidad"]')).not.toBeNull();
    expect(texto(m.q('[data-contador="ia-comp-identidad"]'))).toBe('Quedan 4.000 de 4.000');
    await m.escribir('#ia-comp-identidad', 'Eres la asesora virtual del negocio.');
    expect(texto(m.q('[data-contador="ia-comp-identidad"]'))).toBe('Quedan 3.964 de 4.000');
    expect(m.q('[data-defecto="ia-comp-identidad"]')).toBeNull();
  });

  // en 360 px el contador («Quedan 3.826 de 4.000») pisaba el «?» de la ayuda del rótulo.
  it('con poco ancho el contador baja de línea y no pisa la ayuda del rótulo', async () => {
    const m = await montar(ComportamientoIaComponent);
    m.el().style.display = 'block';
    m.el().style.width = '240px';
    await m.pintar();
    const filas = m.qs<HTMLElement>('app-campo-texto-ia .campo__fila').filter(f => f.querySelector('.campo__contador') && f.querySelector('app-ayuda'));
    expect(filas.length).toBeGreaterThan(0);
    for (const fila of filas) {
      const a = fila.querySelector('app-ayuda')!.getBoundingClientRect();
      const c = fila.querySelector('.campo__contador')!.getBoundingClientRect();
      const pisa = a.left < c.right && c.left < a.right && a.top < c.bottom && c.top < a.bottom;
      expect(pisa).toBeFalse();
    }
  });

  it('«Partir del valor por defecto» copia el texto del agente para editarlo', async () => {
    const m = await montar(ComportamientoIaComponent);
    await m.clic('[data-partir="ia-comp-nuncaHacer"]');
    expect(m.q<HTMLTextAreaElement>('#ia-comp-nuncaHacer')!.value).toBe(IA_POR_DEFECTO.comportamiento.nuncaHacer);
    expect(m.q('[data-sin-guardar]')).not.toBeNull();
    // con cambios, la barra de guardar queda pegada al pie de la pantalla.: «Publicar…» va junto a
    // «Guardar» y se habilita al guardar.
    expect(m.q('[data-pie-edicion]')!.classList).toContain('ia-acciones--fija');
    expect(getComputedStyle(m.q('app-pie-edicion-ia')!).position).toBe('sticky');
    expect(m.q<HTMLButtonElement>('[data-pie-edicion] [data-publicar-pie]')!.disabled).toBeTrue();
  });

  it('guarda en el borrador, avisa y el estado pasa a «hay cambios»', async () => {
    const m = await montar(ComportamientoIaComponent);
    await m.clic('[data-tono="formal"]');
    await m.escribir('#ia-comp-asesorar', 'Primero escucha lo que quiere el cliente y luego explica.');
    await m.clic('[data-guardar]');
    expect(m.exito).toHaveBeenCalledWith(jasmine.stringContaining('borrador'));
    expect(m.estado.hayCambios()).toBeTrue();
    let guardado: unknown;
    m.falso.seccion('comportamiento').subscribe(v => (guardado = v.valor));
    expect(guardado).toEqual(jasmine.objectContaining({ tono: 'formal', asesorar: 'Primero escucha lo que quiere el cliente y luego explica.', identidad: null }));
    expect(m.q('[data-sin-guardar]')).toBeNull();
    // guardado, «Publicar…» junto a «Guardar» queda listo y pide al marco abrir el panel de publicar.
    const publicar = m.q<HTMLButtonElement>('[data-publicar-pie]')!;
    expect(publicar.disabled).toBeFalse();
    await m.clic('[data-publicar-pie]');
    expect(m.estado.pedirPublicar()).toBe(1);
  });

  // el nombre propio de la asistente, sin nombre fijo en el código.
  it('«Nombre de la asistente» vacío por defecto; guarda «Clara» y no deja un cargo como nombre', async () => {
    const m = await montar(ComportamientoIaComponent);
    expect(m.q<HTMLTextAreaElement>('#ia-comp-nombreAsistente')!.value).toBe('');
    expect(m.q('[data-partir="ia-comp-nombreAsistente"]')).toBeNull();
    await m.escribir('#ia-comp-nombreAsistente', 'Asesora Clara');
    await m.clic('[data-guardar]');
    expect(m.q('[data-errores]')).not.toBeNull();
    await m.escribir('#ia-comp-nombreAsistente', 'Clara');
    await m.clic('[data-guardar]');
    let guardado: unknown;
    m.falso.seccion('comportamiento').subscribe(v => (guardado = v.valor));
    expect(guardado).toEqual(jasmine.objectContaining({ nombreAsistente: 'Clara' }));
  });

  it('no manda un texto más corto que el mínimo: lo marca en el campo', async () => {
    const m = await montar(ComportamientoIaComponent);
    await m.escribir('#ia-comp-agendar', 'Muy corto');
    expect(texto(m.q('[data-error="ia-comp-agendar"]'))).toContain('al menos 20');
    const antes = m.falso.revisionActual();
    await m.clic('[data-guardar]');
    expect(m.falso.revisionActual()).toBe(antes);
    expect(m.q('[data-errores]')).not.toBeNull();
  });

  it('con 409 (otra persona guardó), avisa, recarga y conserva lo escrito; el segundo intento guarda', async () => {
    const m = await montar(ComportamientoIaComponent);
    await m.escribir('#ia-comp-identidad', 'Eres la asesora virtual del negocio, cálida y breve.');
    m.falso.simularCambioAjeno();
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-conflicto]'))).toContain('Otra persona guardó cambios');
    expect(m.q<HTMLTextAreaElement>('#ia-comp-identidad')!.value).toBe('Eres la asesora virtual del negocio, cálida y breve.');
    await m.clic('[data-guardar]');
    expect(m.q('[data-conflicto]')).toBeNull();
    expect(m.exito).toHaveBeenCalled();
  });

  describe('precios y paso a una persona (lo que antes estaba escrito en el agente)', () => {
    it('en la misma tarjeta: cada texto con su guía por defecto y su tope corto, la lista una por línea y los enlaces a Asesoría y Servicios', async () => {
      const m = await montar(ComportamientoIaComponent);
      const grupo = m.q('[data-prueba="precios-y-persona"]')!;
      expect(grupo).not.toBeNull();
      expect(grupo.closest('section')).toBe(m.q('[data-guardar]')!.closest('section'));
      for (const clave of ['precioServicio', 'insistePrecio', 'alPasarAPersona', 'trasTraspaso', 'alVolverDePersona', 'promocionNoVigente']) {
        expect(m.q(`[data-defecto="ia-comp-${clave}"]`)).withContext(clave).not.toBeNull();
        expect(texto(m.q(`[data-contador="ia-comp-${clave}"]`))).toBe('Quedan 600 de 600');
      }
      expect(m.q('[data-defecto="ia-comp-presentarOpciones"]')).not.toBeNull();
      expect(texto(m.q('[data-defecto="ia-comp-motivosTraspaso"]'))).toContain(IA_POR_DEFECTO.comportamiento.motivosTraspaso[0]);
      const enlaces = Array.from(grupo.querySelectorAll('a')).map(a => a.getAttribute('href'));
      expect(enlaces).toContain('/panel/servicios');
      expect(enlaces.some(h => h?.endsWith('/asesoria'))).toBeTrue();
      expect(texto(grupo)).toContain('Una urgencia pasa siempre');
    });

    it('guarda «Cuándo pasa a una persona» como lista (una por línea, sin vacías) y el texto de «Si insiste en un precio»', async () => {
      const m = await montar(ComportamientoIaComponent);
      await m.escribir('#ia-comp-motivosTraspaso', 'pide una persona\n\n  pide un descuento que no se puede dar  \n');
      expect(m.q<HTMLTextAreaElement>('#ia-comp-motivosTraspaso')!.value).toBe('pide una persona\n\n  pide un descuento que no se puede dar  \n');
      // la lista no tiene tope de caracteres en el campo; salía en rojo con «Máximo 0 caracteres».
      expect(m.q('[data-error="ia-comp-motivosTraspaso"]')).toBeNull();
      await m.escribir('#ia-comp-insistePrecio', 'explícale que cada caso es distinto y ofrécele una asesora');
      await m.clic('[data-guardar]');
      expect(m.exito).toHaveBeenCalledWith(jasmine.stringContaining('borrador'));
      let guardado: unknown;
      m.falso.seccion('comportamiento').subscribe(v => (guardado = v.valor));
      expect(guardado).toEqual(
        jasmine.objectContaining({ motivosTraspaso: ['pide una persona', 'pide un descuento que no se puede dar'], insistePrecio: 'explícale que cada caso es distinto y ofrécele una asesora' }),
      );
    });

    it('no manda un texto corto de menos del mínimo', async () => {
      const m = await montar(ComportamientoIaComponent);
      await m.escribir('#ia-comp-alPasarAPersona', 'Muy corto');
      expect(texto(m.q('[data-error="ia-comp-alPasarAPersona"]'))).toContain('al menos 20');
    });
  });

  it('«Nota si pide una promoción que no le aplica»: vista previa con un ejemplo; sin {porque} no se guarda', async () => {
    const m = await montar(ComportamientoIaComponent);
    expect(m.q('[data-defecto="ia-comp-notaPromocionNoAplica"]')).not.toBeNull();
    // Vacía: la de siempre, con el ejemplo puesto.
    expect(texto(m.q('[data-vista-nota-promocion]'))).toContain('2x1 en labios');
    await m.escribir('#ia-comp-notaPromocionNoAplica', 'Pidió {promocion} y no le aplica porque {porque}. Revísalo con ella.');
    expect(texto(m.q('[data-vista-nota-promocion]'))).toContain('Pidió 2x1 en labios y no le aplica porque es solo para clientes nuevas');
    await m.escribir('#ia-comp-notaPromocionNoAplica', 'Pidió {promocion} y no le aplica. Revísalo con ella.');
    expect(texto(m.q('[data-vista-nota-promocion]'))).toContain('{promocion} y {porque}');
    await m.clic('[data-guardar]');
    expect(m.q('[data-errores]')).not.toBeNull();
  });

  it('Deshacer vuelve a lo guardado', async () => {
    const m = await montar(ComportamientoIaComponent);
    await m.escribir('#ia-comp-identidad', 'Un texto que luego se deshace porque no convence.');
    await m.clic('[data-deshacer]');
    expect(m.q<HTMLTextAreaElement>('#ia-comp-identidad')!.value).toBe('');
  });

  it('cuando el cliente deja de responder: los dos seguimientos y «que siga la IA», encima de «Cuándo responde la IA»', async () => {
    const fila = (clave: InterruptorVista['clave'], titulo: string): InterruptorVista => ({
      clave, titulo, ayuda: 'Ayuda.', encendido: false, editable: true, origen: 'crm', motivo: null,
      confirmar: { encender: 'Desde ahora.', apagar: 'Deja de hacerlo.' }, conInterruptor: true, parametros: [], cambiadoEn: null, cambiadoPor: null,
    });
    const lista = [
      fila('ia_seguimiento', 'La IA escribe a quien dejó de responder'),
      fila('ia_seguimiento_agenda', 'La IA retoma una cita que quedó a medias'),
      fila('ia_que_siga', 'Al devolver la conversación, la IA responde en el acto'),
    ];
    const dePantalla = jasmine.createSpy('dePantalla').and.returnValue(of(lista));
    const m = await montar(ComportamientoIaComponent, { providers: [{ provide: InterruptoresService, useValue: { dePantalla, cambiar: () => of(lista) } }] });
    expect(dePantalla).toHaveBeenCalledWith('ia');
    const tarjeta = m.q('[data-pantalla="ia"]')!;
    expect(texto(tarjeta.querySelector('h2'))).toBe('Cuando el cliente deja de responder');
    expect(m.qs<HTMLElement>('[data-pantalla="ia"] [data-prueba="interruptor-panel"]').map(f => f.dataset['clave'])).toEqual(['ia_seguimiento', 'ia_seguimiento_agenda', 'ia_que_siga']);
    // En la misma columna, justo encima de «Cuándo responde la IA» (donde se ajustan los minutos y el texto del seguimiento).
    expect(tarjeta.closest('app-interruptores')!.nextElementSibling?.tagName.toLowerCase()).toBe('app-cuando-responde-ia');
    expect(texto(tarjeta)).not.toContain('AGENTE_');
  });

  it('sin el permiso del módulo (ia:gestionar) todo es de solo lectura y no hay botones de guardar', async () => {
    const m = await montar(ComportamientoIaComponent, { rol: 'ninguno' });
    expect(m.q('app-solo-lectura-ia')).not.toBeNull();
    expect(m.q<HTMLTextAreaElement>('#ia-comp-identidad')!.readOnly).toBeTrue();
    expect(m.q('[data-guardar]')).toBeNull();
    expect(m.q('[data-partir]')).toBeNull();
    expect(m.q('[data-agregar-regla]')).toBeNull();
    expect(m.q('[data-alternar-regla]')).toBeNull();
  });

  describe('reglas de negocio (al instante)', () => {
    it('muestra las obligatorias sin botón de apagar ni borrar', async () => {
      const m = await montar(ComportamientoIaComponent);
      const obligatoria = m.q('[data-regla="r1"]')!;
      expect(obligatoria.querySelector('[data-obligatoria]')).not.toBeNull();
      expect(obligatoria.querySelector('[data-alternar-regla]')).toBeNull();
      expect(obligatoria.querySelector('[data-borrar-regla]')).toBeNull();
      expect(m.q('[data-modo="consulta-inmediato"]')).not.toBeNull();
    });

    it('agrega, apaga y borra una regla del negocio', async () => {
      const m = await montar(ComportamientoIaComponent);
      await m.escribir('#ia-regla-nueva', 'No se agenda los domingos.');
      await m.clic('[data-agregar-regla]');
      expect(m.exito).toHaveBeenCalledWith(jasmine.stringContaining('siguiente respuesta'));
      expect(texto(m.q('[data-prueba="reglas"]'))).toContain('No se agenda los domingos.');

      // Apagar pregunta antes (sin rojo: se deshace con «Encender»); si se cancela, sigue encendida.
      m.dialogo.respuesta = false;
      await m.clic('[data-alternar-regla="r5"]');
      expect(m.dialogo.open.calls.mostRecent().args[1].data.titulo).toBe('Apagar la regla');
      expect(m.dialogo.open.calls.mostRecent().args[1].data.destructivo).toBeFalsy();
      expect(texto(m.q('[data-regla="r5"]'))).not.toContain('Apagada');
      m.dialogo.respuesta = true;
      await m.clic('[data-alternar-regla="r5"]');
      expect(texto(m.q('[data-regla="r5"]'))).toContain('Apagada');

      // Borrar, en rojo; cancelado no borra.
      m.dialogo.respuesta = false;
      await m.clic('[data-borrar-regla="r7"]');
      expect(m.dialogo.open.calls.mostRecent().args[1].data.destructivo).toBeTrue();
      expect(m.q('[data-regla="r7"]')).not.toBeNull();
      m.dialogo.respuesta = true;
      await m.clic('[data-borrar-regla="r7"]');
      expect(m.q('[data-regla="r7"]')).toBeNull();
    });
  });
});

/** Los enlaces a otros módulos solo para quien los abre: el rol IA solo tiene «Inteligencia artificial». */
describe('Enlaces de las páginas de IA a otros módulos, según permiso', () => {
  const conPermisos = (permisos: readonly string[]) => ({
    providers: [{ provide: SesionService, useValue: { ...sesionFalsa(permisos), permisos: signal(permisos) } }],
  });

  it('la ruta se abre con el permiso de su módulo (el prefijo más largo); lo que no es de un módulo no se limita', () => {
    expect(puedeAbrirRuta(['ia:gestionar'], '/panel/servicios')).toBeFalse();
    expect(puedeAbrirRuta(['servicio:leer'], '/panel/servicios')).toBeTrue();
    expect(puedeAbrirRuta(['ia:gestionar'], '/panel/agenda/ia?ver=reglas')).toBeFalse();
    expect(puedeAbrirRuta(['cita:leer'], '/panel/agenda/ia?ver=reglas')).toBeTrue();
    expect(puedeAbrirRuta(['documento:leer'], '/panel/documentos/configuracion')).toBeFalse();
    expect(puedeAbrirRuta([], '/panel/ajustes')).toBeTrue();
  });

  it('Comportamiento: con el rol IA, «Servicios» es texto; con el módulo, es enlace', async () => {
    const ia = await montar(ComportamientoIaComponent, conPermisos(ROLES.ia));
    const grupoIa = ia.q('[data-prueba="precios-y-persona"]')!;
    expect(grupoIa.querySelector('a[href="/panel/servicios"]')).toBeNull();
    expect(texto(grupoIa)).toContain('«Servicios»');
  });

  it('Comportamiento: con el módulo Servicios, es enlace', async () => {
    const conModulo = await montar(ComportamientoIaComponent, conPermisos([...ROLES.ia, 'servicio:leer']));
    expect(conModulo.q('[data-prueba="precios-y-persona"] a[href="/panel/servicios"]')).not.toBeNull();
  });

  it('Conocimiento: la cabecera no enseña «Ir a Servicios» ni «Ir a Promociones» al rol IA', async () => {
    const ia = await montar(ConocimientoIaComponent, conPermisos(ROLES.ia));
    expect(ia.qs('.cabecera-pagina__enlace').length).toBe(0);
  });

  it('Conocimiento: con los dos módulos, la cabecera enseña los dos enlaces', async () => {
    const gestion = await montar(ConocimientoIaComponent, conPermisos([...ROLES.ia, 'servicio:leer', 'promociones:ver']));
    expect(gestion.qs<HTMLAnchorElement>('.cabecera-pagina__enlace').map(a => a.getAttribute('href'))).toEqual([
      '/panel/servicios',
      '/panel/promociones',
    ]);
  });
});
