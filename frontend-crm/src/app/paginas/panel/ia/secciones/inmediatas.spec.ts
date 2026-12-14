import { opcionesDelSelector } from '../../../../core/shared/components/selector/selector.testing';
import { montar, texto } from '../ia-pruebas.spec';
import { ConocimientoIaComponent } from './conocimiento.component';
import { CuandoRespondeIaComponent } from './cuando-responde.component';
import { AsesoriaIaComponent } from './asesoria.component';
import { VozIaComponent } from './voz.component';

/** Conocimiento, asesoría, cuándo responde la IA y voz y fotos. */

describe('ConocimientoIaComponent', () => {
  it('filtra por estado con sus cuentas y por tema', async () => {
    const m = await montar(ConocimientoIaComponent);
    expect(texto(m.q('[data-filtro-estado="vigente"]'))).toContain('(5)');
    await m.clic('[data-filtro-estado="por_confirmar"]');
    expect(m.qs('[data-tema]').map(e => e.getAttribute('data-tema'))).toEqual(['negocio-parqueadero', 'post-cuidados-generales']);
    await m.clic('[data-filtro-estado=""]');
    await m.elegir('[data-filtro-categoria]', 'asesoria');
    expect(m.qs('[data-tema]').length).toBe(2);
  });

  it('QA: agrupa por tipo con su nombre y cuántos hay, y no repite el tipo en cada fila', async () => {
    const m = await montar(ConocimientoIaComponent);
    const grupos = m.qs('[data-grupo]');
    expect(grupos.map(g => g.getAttribute('data-grupo'))).toContain('datos_negocio');
    const datos = m.q('[data-grupo="datos_negocio"]')!;
    expect(texto(datos.querySelector('h3'))).toContain('Datos del negocio');
    expect(texto(m.q('[data-prueba="conocimiento"]'))).not.toContain('datos_negocio');
    expect(texto(m.q('[data-filtro-categoria]'))).not.toContain('datos_negocio');
    // QA (2): el estado de la mayoría va en el título; en la fila, solo el distinto.
    expect(texto(datos.querySelector('[data-estado-grupo="vigente"]'))).toBe('Vigentes: 3');
    expect(texto(datos.querySelector('[data-estado-grupo="por_confirmar"]'))).toBe('Por confirmar: 1');
    expect(datos.querySelectorAll('[data-estado]').length).toBe(1);
    expect(datos.querySelector('[data-tema="negocio-parqueadero"] [data-estado="por_confirmar"]')).not.toBeNull();
  });

  it('busca por texto', async () => {
    const m = await montar(ConocimientoIaComponent);
    await m.escribir('[data-buscar]', 'parqueadero');
    expect(m.qs('[data-tema]').map(e => e.getAttribute('data-tema'))).toEqual(['negocio-parqueadero']);
    await m.escribir('[data-buscar]', 'nada-que-coincida');
    expect(m.q('[data-sin-resultados]')).not.toBeNull();
  });

  it('cambiar el estado aplica al instante y lo dice', async () => {
    const m = await montar(ConocimientoIaComponent);
    await m.clic('[data-tema="negocio-parqueadero"] .ia-boton-fila');
    await m.clic('[data-estado-rapido="vigente"]');
    expect(m.exito).toHaveBeenCalledWith(jasmine.stringContaining('vigente'));
    // QA (2): todo el grupo quedó vigente: el estado se dice una vez, en el título, y no en cada fila.
    expect(texto(m.q('[data-grupo="datos_negocio"] [data-estado-grupo="vigente"]'))).toBe('Vigentes: 4');
    expect(m.q('[data-grupo="datos_negocio"] [data-estado-grupo="por_confirmar"]')).toBeNull();
    expect(m.q('[data-tema="negocio-parqueadero"] [data-estado]')).toBeNull();
    expect(m.q('[data-modo="consulta-inmediato"]')).not.toBeNull();
  });

  it('edita el dato con su fuente', async () => {
    const m = await montar(ConocimientoIaComponent);
    await m.clic('[data-tema="negocio-direccion"] .ia-boton-fila');
    await m.escribir('#ia-con-fuente', 'Recepción, 15-nov-2026');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-tema="negocio-direccion"]'))).toContain('Recepción, 15-nov-2026');
  });

  it('con 409 avisa y conserva lo escrito', async () => {
    const m = await montar(ConocimientoIaComponent);
    await m.clic('[data-tema="negocio-direccion"] .ia-boton-fila');
    await m.escribir('#ia-con-valor', 'Nueva dirección de la sede [EJEMPLO].');
    m.falso.simularEdicionTema('t2');
    await m.clic('[data-guardar]');
    expect(m.q('[data-conflicto]')).not.toBeNull();
    expect(m.q<HTMLTextAreaElement>('#ia-con-valor')!.value).toBe('Nueva dirección de la sede [EJEMPLO].');
    await m.clic('[data-guardar]');
    expect(m.exito).toHaveBeenCalled();
  });

  it('agrega un dato nuevo por confirmar', async () => {
    const m = await montar(ConocimientoIaComponent);
    await m.clic('[data-nuevo-tema]');
    await m.escribir('#ia-con-tema', 'Wifi para clientes');
    await m.escribir('#ia-con-valor', 'Hay wifi gratis en la sala de espera.');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-prueba="conocimiento"]'))).toContain('Wifi para clientes');
  });

  it('sin el permiso del módulo (ia:gestionar) no hay agregar ni cambio de estado', async () => {
    const m = await montar(ConocimientoIaComponent, { rol: 'ninguno' });
    expect(m.q('[data-nuevo-tema]')).toBeNull();
    await m.clic('[data-tema="negocio-direccion"] .ia-boton-fila');
    expect(m.q('[data-estado-rapido]')).toBeNull();
    expect(m.q('[data-guardar]')).toBeNull();
  });
});

describe('AsesoriaIaComponent', () => {
  it('muestra el precio legible y lo guarda al instante', async () => {
    const m = await montar(AsesoriaIaComponent);
    expect(texto(m.q('[data-precio-legible]'))).toMatch(/300\.000/);
    await m.escribir('[data-precio]', '350000');
    await m.clic('[data-estado="por_confirmar"]');
    await m.clic('[data-guardar]');
    let precio: number | null = null;
    let estado = '';
    m.falso.asesoria().subscribe(v => ((precio = v.precioCop), (estado = v.estado)));
    expect(precio as number | null).toBe(350000);
    expect(estado).toBe('por_confirmar');
    expect(m.q('[data-modo="inmediato"]')).not.toBeNull();
  });

  it('un precio con decimales no se manda', async () => {
    const m = await montar(AsesoriaIaComponent);
    await m.escribir('[data-precio]', '300000.5');
    expect(m.q('[role="alert"]')).not.toBeNull();
    await m.clic('[data-guardar]');
    let precio: number | null = null;
    m.falso.asesoria().subscribe(v => (precio = v.precioCop));
    expect(precio as number | null).toBe(300000);
  });

  it('sin el permiso del módulo (ia:gestionar) es de solo lectura', async () => {
    const m = await montar(AsesoriaIaComponent, { rol: 'ninguno' });
    expect(m.q<HTMLInputElement>('[data-precio]')!.readOnly).toBeTrue();
    expect(m.q('[data-guardar]')).toBeNull();
  });
});

/**
 * «Cuándo responde la IA», la tarjeta de «Comportamiento» que quedó de la pantalla «Horarios»: solo lo que es
 * de la IA (a qué horas responde, la espera antes de responder y el seguimiento). El horario del negocio, sus festivos y
 * cuándo atiende el equipo ya no se repiten aquí: se enlaza a «Agenda». Datos del falso del módulo IA.
 */
describe('CuandoRespondeIaComponent', () => {
  it('guarda la espera antes de responder y rechaza un valor fuera de rango', async () => {
    const m = await montar(CuandoRespondeIaComponent);
    await m.escribir('[data-rafaga]', '200');
    await m.clic('[data-guardar]');
    expect(m.q('[data-errores]')).not.toBeNull();
    await m.escribir('[data-rafaga]', '12');
    await m.clic('[data-guardar]');
    let rafaga: number | null = null;
    m.falso.seccion('horarios').subscribe(v => (rafaga = v.valor?.rafagaEsperaS ?? null));
    expect(rafaga as number | null).toBe(12);
  });

  it('por franjas parte del horario del negocio', async () => {
    const m = await montar(CuandoRespondeIaComponent);
    await m.clic('[data-modo="franjas"]');
    expect(m.qs('[data-franja]').length).toBe(6);
  });

  it('el seguimiento: guarda espera y mensaje; una espera fuera de rango no se guarda y lo dice', async () => {
    const m = await montar(CuandoRespondeIaComponent);
    expect(m.q('[data-seg-espera]')?.getAttribute('placeholder')).toBe('180');
    await m.escribir('[data-seg-espera]', '10');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-seguimiento]'))).toMatch(/30/);
    await m.escribir('[data-seg-espera]', '45');
    await m.escribir('[data-seg-texto]', '¿Seguimos con tu asesoría? 🌸');
    await m.clic('[data-guardar]');
    let seguimiento: { esperaMin: number | null; texto: string | null } | null = null;
    m.falso.seccion('horarios').subscribe(v => (seguimiento = (v.valor?.seguimiento as never) ?? null));
    expect(seguimiento!).toEqual(jasmine.objectContaining({ esperaMin: 45, texto: '¿Seguimos con tu asesoría? 🌸' }));
  });

  it('no repite el horario del negocio ni el de las personas: enlaza a «Agenda» solo para quien lo edita', async () => {
    const m = await montar(CuandoRespondeIaComponent);
    expect(m.q('[data-dia-personas]')).toBeNull();
    expect(m.q('[data-dia]')).toBeNull();
    expect(m.q('[data-horario-negocio] [data-enlace-editar]')?.getAttribute('href')).toBe('/panel/agenda/ia?ver=reglas');
    const sin = await (async () => {
      const { TestBed } = await import('@angular/core/testing');
      TestBed.resetTestingModule();
      return montar(CuandoRespondeIaComponent, { rol: 'ia' });
    })();
    expect(sin.q('[data-horario-negocio] [data-enlace-editar]')).toBeNull();
    expect(texto(sin.q('[data-horario-negocio]'))).toContain('Agenda › Lo que agenda la IA');
  });

  it('guardar no borra el horario de las personas que ya estaba guardado (no se pierde nada)', async () => {
    const personas = { dias: [0, 1, 2, 3, 4, 5, 6].map(dia => ({ dia, activo: dia !== 0, desde: '08:00', hasta: '17:00' })), atiendeFestivos: false };
    const m = await montar(CuandoRespondeIaComponent, {
      antes: f => f.guardarSeccion('horarios', { rafagaEsperaS: null, atencionAgente: null, atencionPersonas: personas, seguimiento: null }, f.revisionActual()).subscribe(),
    });
    await m.escribir('[data-rafaga]', '10');
    await m.clic('[data-guardar]');
    let guardado: unknown = null;
    m.falso.seccion('horarios').subscribe(v => (guardado = v.valor?.atencionPersonas ?? null));
    expect(guardado).toEqual(personas);
  });
});

describe('VozIaComponent', () => {
  const VACIA = { leerFotos: null, transcripcion: null, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null };

  it('tres interruptores de verdad (no botones con texto), prendidos por defecto, cada uno con su ayuda en palabras simples', async () => {
    const m = await montar(VozIaComponent);
    const filas = m.qs('[data-interruptor-voz]');
    expect(filas.map(f => f.getAttribute('data-interruptor-voz'))).toEqual(['leerFotos', 'transcripcion', 'responderConVoz']);
    expect(filas.map(f => texto(f.querySelector('.ia-interruptores__etiqueta')))).toEqual(['Leer las fotos que envían', 'Escuchar notas de voz', 'Responder con notas de voz']);
    for (const f of filas) {
      expect(f.querySelector('[data-interruptor]')!.tagName.toLowerCase()).toBe('mat-slide-toggle');
      const boton = f.querySelector<HTMLButtonElement>('[data-interruptor] button')!;
      expect(boton.getAttribute('role')).toBe('switch');
      expect(boton.getAttribute('aria-checked')).toBe('true');
      expect(texto(f)).not.toMatch(/Prendido|Apagado/);
      expect(f.querySelector('[data-ayuda]')).not.toBeNull();
    }
    // La ayuda dice qué pasa al apagarlo, sin prometerle nada a la persona.
    const ayudas = m.componente.interruptores.map(i => i.ayuda);
    expect(ayudas[0]).toContain('pasa la conversación a una asesora con una nota interna');
    expect(ayudas[1]).toContain('no envía los audios a ningún servicio externo');
    expect(ayudas[2]).toContain('responde solo por escrito');
    for (const a of ayudas) expect(a).not.toMatch(/te (paso|comunico)|te (va|van) a (escribir|llamar|contactar)/i);
  });

  it('apagar «Leer fotos» lo guarda en el borrador; volver a prenderlo', async () => {
    const m = await montar(VozIaComponent);
    const fotos = '[data-interruptor-voz="leerFotos"] [data-interruptor] button';
    await m.clic(fotos);
    expect(m.q(fotos)!.getAttribute('aria-checked')).toBe('false');
    await m.clic('[data-interruptor-voz="responderConVoz"] [data-interruptor] button');
    await m.clic('[data-guardar]');
    let valor: unknown;
    m.falso.seccion('voz').subscribe(v => (valor = v.valor));
    expect(valor).toEqual({ ...VACIA, leerFotos: false, responderConVoz: false });
    await m.clic(fotos);
    expect(m.q(fotos)!.getAttribute('aria-checked')).toBe('true');
  });

  it('«no autorizado» se ve en la opción, sin citar anexos; la voz con que responde ya no se elige (el agente no la usaba)', async () => {
    const m = await montar(VozIaComponent);
    expect(m.q('#ia-voz-voz')).toBeNull();
    // el desplegable es el del panel; sus opciones se leen con la ayuda del selector.
    const opciones = opcionesDelSelector(document.body, '#ia-voz-transcripcion');
    const stt = opciones.find(o => o.valor === 'gemini')!;
    expect(stt.deshabilitada).toBeTrue();
    expect(stt.texto).toContain('(no autorizado)');
    expect(texto(m.q('[data-prueba="voz"]'))).not.toContain('Anexo');
    expect(opciones.find(o => o.valor === 'elevenlabs')!.deshabilitada).toBeFalse();
  });

  it('para entender la voz ofrece también «Whisper propio» (local)', async () => {
    const m = await montar(VozIaComponent);
    expect(opcionesDelSelector(document.body, '#ia-voz-transcripcion').some(o => o.valor === 'local')).toBeTrue();
    await m.elegir('#ia-voz-transcripcion', 'local');
    await m.clic('[data-guardar]');
    let valor: unknown;
    m.falso.seccion('voz').subscribe(v => (valor = v.valor));
    expect(valor).toEqual({ ...VACIA, proveedorTranscripcion: 'local' });
  });
});
