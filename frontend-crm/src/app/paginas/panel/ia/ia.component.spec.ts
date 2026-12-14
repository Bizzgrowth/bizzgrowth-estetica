import { opcionesDelSelector, valorDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { IaComponent } from './ia.component';
import { montar, texto } from './ia-pruebas.spec';
import { ENTRADAS_IA, GRUPOS_IA } from './ia-secciones';

/**
 * Marco de la categoría: el menú interno recortado al rol, la barra del
 * borrador («hay cambios sin publicar», Publicar, Descartar, Historial) y la
 * publicación con nota, incluido el 409 de una revisión vieja.
 */
describe('IaComponent (marco y publicación)', () => {
  it('el menú trae siete entradas llanas y cada una enseña sus secciones como pestañas (sin permisos por sección)', async () => {
    const m = await montar(IaComponent, { rol: 'ia' });
    const grupos = m.qs('[data-grupo-ia]').map(a => a.getAttribute('data-grupo-ia'));
    expect(grupos).toEqual(GRUPOS_IA.map(g => g.titulo));
    expect(grupos.length).toBeLessThanOrEqual(10);
    // Cada sección está en una entrada del menú.
    for (const e of ENTRADAS_IA) expect(GRUPOS_IA.some(g => g.titulo === e.grupo)).withContext(e.ruta).toBeTrue();
    m.componente.seccionActual.set('responsables');
    await m.pintar();
    expect(m.qs('[data-pestanas-ia] [data-entrada]').map(a => a.getAttribute('data-entrada'))).toEqual(['protocolos-de-la-ia', 'responsables', 'alertas-al-turno']);
    // QA (4): el grupo con pestañas solo va en negrita; el relleno es de la pestaña abierta.
    const grupo = m.q('[data-grupo-ia="Avisos al equipo"]')!;
    expect(grupo.classList).toContain('ia-menu__enlace--padre');
    expect(grupo.classList).not.toContain('ia-menu__enlace--activo');
    // «Horarios» ya no es una entrada del menú (el horario del negocio vive en «Agenda»).
    expect(m.q('[data-grupo-ia="Horarios"]')).toBeNull();
  });

  it('en pantalla estrecha, el selector de sección trae las mismas secciones y marca la abierta', async () => {
    const m = await montar(IaComponent, { rol: 'ia' });
    const opciones = opcionesDelSelector(m.el(), '[data-selector-seccion]');
    // «Avanzado (plataforma)» no es del negocio: no sale.
    expect(opciones.map(o => o.valor)).toEqual(ENTRADAS_IA.filter(e => !e.soloPlataforma).map(e => e.ruta));
    m.componente.seccionActual.set('voz-y-fotos');
    await m.pintar();
    expect(valorDelSelector(m.el(), '[data-selector-seccion]')).toBe('voz-y-fotos');
  });

  it('sin cambios: «Todo publicado» con la versión, y Publicar y Descartar apagados', async () => {
    const m = await montar(IaComponent);
    expect(m.q('[data-estado-borrador="al-dia"]')).not.toBeNull();
    expect(texto(m.q('[data-barra-borrador]'))).toContain('versión 1');
    expect(m.q<HTMLButtonElement>('[data-publicar]')!.disabled).toBeTrue();
    expect(m.q<HTMLButtonElement>('[data-descartar]')!.disabled).toBeTrue();
  });

  it('el rol IA (un solo permiso) tiene la barra entera: estado, Historial, Descartar y Publicar', async () => {
    const m = await montar(IaComponent, { rol: 'ia' });
    expect(m.q('[data-barra-borrador]')).not.toBeNull();
    expect(m.q('[data-ir-historial]')).not.toBeNull();
    expect(m.q('[data-publicar]')).not.toBeNull();
    expect(m.q('[data-descartar]')).not.toBeNull();
  });

  it('la barra de publicar solo sale en las secciones con borrador: donde todo aplica al instante no hay un segundo «Publicar…»', async () => {
    const m = await montar(IaComponent, { rol: 'ia' });
    for (const ruta of ['asesoria', 'modelo-y-proteccion', 'conocimiento-del-negocio', 'proveedores-y-claves']) {
      m.componente.seccionActual.set(ruta);
      await m.pintar();
      expect(m.q('[data-barra-borrador]')).withContext(ruta).toBeNull();
    }
    for (const ruta of ['voz-y-fotos', 'comportamiento', 'historial-de-versiones']) {
      m.componente.seccionActual.set(ruta);
      await m.pintar();
      expect(m.q('[data-barra-borrador]')).withContext(ruta).not.toBeNull();
    }
  });

  it('sin el permiso del módulo no hay menú ni barra (la guarda ya no lo deja entrar)', async () => {
    const m = await montar(IaComponent, { rol: 'ninguno' });
    expect(m.q('[data-barra-borrador]')).toBeNull();
    expect(m.qs('[data-grupo-ia]')).toEqual([]);
  });

  it('mientras se escribe en un campo de la sección, la barra se marca para esconderse en el celular', async () => {
    const m = await montar(IaComponent, { rol: 'ia' });
    const contenido = m.q('.ia-contenido')!;
    const campo = document.createElement('textarea');
    contenido.appendChild(campo);
    campo.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await m.pintar();
    expect(m.q('[data-barra-borrador]')!.classList).toContain('ia-barra--escribiendo');
    campo.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await m.pintar();
    expect(m.q('[data-barra-borrador]')!.classList).not.toContain('ia-barra--escribiendo');
  });

  it('con cambios guardados: avisa «hay cambios sin publicar», marca la sección y publica con nota', async () => {
    const m = await montar(IaComponent);
    m.falso.guardarSeccion('voz', { leerFotos: null, transcripcion: false, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null }, m.falso.revisionActual()).subscribe();
    m.estado.cargar();
    await m.pintar();
    expect(m.q('[data-estado-borrador="cambios"]')).not.toBeNull();
    expect(m.q('[data-grupo-ia="Comportamiento"] [data-cambiada]')).not.toBeNull();

    await m.clic('[data-publicar]');
    expect(texto(m.q('[data-lista-cambios]'))).toContain('Voz y fotos');
    expect(texto(m.q('[data-lista-cambios]'))).toContain('Escuchar notas de voz');
    await m.escribir('#ia-nota', 'Apaga la transcripción de las notas de voz');
    await m.clic('[data-confirmar-publicar]');

    expect(m.exito).toHaveBeenCalledWith(jasmine.stringContaining('Versión 2 publicada'));
    expect(m.q('[data-estado-borrador="al-dia"]')).not.toBeNull();
    const versiones: number[] = [];
    m.falso.versiones().subscribe(r => versiones.push(...r.items.map(v => v.version)));
    expect(versiones[0]).toBe(2);
  });

  it('«Publicar…» abre el panel en su sitio, después de la barra, y la barra deja de flotar (no tapa nada en el celular)', async () => {
    const m = await montar(IaComponent);
    m.falso.guardarSeccion('voz', { leerFotos: null, transcripcion: false, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null }, m.falso.revisionActual()).subscribe();
    m.estado.cargar();
    await m.pintar();
    expect(m.q('[data-barra-borrador]')!.classList).not.toContain('ia-barra--publicando');

    await m.clic('[data-publicar]');
    const barra = m.q('[data-barra-borrador]')!;
    const panel = m.q('[data-panel-publicar]')!;
    expect(barra.classList).toContain('ia-barra--publicando');
    // El panel es parte del contenido: ni fijo ni con capa propia.
    expect(barra.nextElementSibling).toBe(panel);
    expect(getComputedStyle(panel).position).toBe('static');
    expect(getComputedStyle(panel).zIndex).toBe('auto');
  });

  it('en una lista dice qué elemento y qué campos cambian, en palabras', async () => {
    const m = await montar(IaComponent);
    let lista: { items: { clave: string; orden: number }[] } | null = null;
    m.falso.lista('servicio').subscribe(l => (lista = l));
    const orden = lista!.items.find(i => i.clave === 'queja')!.orden;
    m.falso
      .guardarElemento('servicio', 'queja', { valor: { cuandoAplica: 'El cliente se queja de la atención o del resultado.' } as never, activo: true, orden, revision: m.falso.revisionActual() })
      .subscribe();
    m.estado.cargar();
    await m.pintar();
    await m.clic('[data-publicar]');
    expect(texto(m.q('[data-lista-cambios]'))).toContain('Queja: cambia cuándo aplica.');
  });

  it('si otra persona cambió el borrador al publicar (409), lo avisa y actualiza los cambios', async () => {
    const m = await montar(IaComponent);
    m.falso.guardarSeccion('voz', { leerFotos: null, transcripcion: false, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null }, m.falso.revisionActual()).subscribe();
    m.estado.cargar();
    await m.pintar();
    await m.clic('[data-publicar]');
    m.falso.simularCambioAjeno();
    await m.clic('[data-confirmar-publicar]');
    expect(texto(m.q('[data-error-publicar]'))).toContain('Otra persona cambió el borrador');
    expect(m.q('[data-panel-publicar]')).not.toBeNull();
    // Con la revisión ya actualizada, el segundo intento publica.
    await m.clic('[data-confirmar-publicar]');
    expect(m.exito).toHaveBeenCalled();
  });

  it('avisa si hay algo sin guardar en la sección abierta antes de publicar', async () => {
    const m = await montar(IaComponent);
    m.falso.guardarSeccion('voz', { leerFotos: null, transcripcion: false, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null }, m.falso.revisionActual()).subscribe();
    m.estado.cargar();
    m.estado.seccionSinGuardar.set('Comportamiento');
    await m.pintar();
    await m.clic('[data-publicar]');
    expect(texto(m.q('[data-aviso-sin-guardar]'))).toContain('«Comportamiento»');
  });

  it('Descartar pide confirmación y deja el borrador igual a lo publicado', async () => {
    const m = await montar(IaComponent);
    m.falso.guardarSeccion('voz', { leerFotos: null, transcripcion: false, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null }, m.falso.revisionActual()).subscribe();
    m.estado.cargar();
    await m.pintar();
    m.dialogo.respuesta = false;
    await m.clic('[data-descartar]');
    expect(m.q('[data-estado-borrador="cambios"]')).not.toBeNull();
    m.dialogo.respuesta = true;
    const recargaAntes = m.estado.recarga();
    await m.clic('[data-descartar]');
    expect(m.dialogo.open).toHaveBeenCalledTimes(2);
    expect(m.q('[data-estado-borrador="al-dia"]')).not.toBeNull();
    expect(m.estado.recarga()).toBe(recargaAntes + 1);
  });
});
