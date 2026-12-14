import { montar, texto } from '../ia-pruebas.spec';
import { DatosPersonalesIaComponent } from './datos-personales.component';
import { HistorialIaComponent } from './historial.component';

/**
 * Solicitudes de datos: el plazo (con borrador) y la bandeja de solicitudes,
 * con lista, detalle y cambio de estado según las transiciones del contrato,
 * todo con el permiso del módulo (`ia:gestionar`). Y el historial.
 */
describe('DatosPersonalesIaComponent', () => {
  it('admin ve el plazo y la bandeja con sus cuentas', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    expect(m.q('[data-plazo]')).not.toBeNull();
    expect(m.q('[data-bandeja]')).not.toBeNull();
    expect(m.qs('[data-solicitud]').length).toBe(4);
    expect(texto(m.q('[data-filtro="vencidas"]'))).toContain('(1)');
  });

  it('el rol IA (un solo permiso) ve y atiende todo: el plazo y la bandeja', async () => {
    const m = await montar(DatosPersonalesIaComponent, { rol: 'ia' });
    expect(m.q('[data-plazo]')).not.toBeNull();
    expect(m.q('[data-bandeja]')).not.toBeNull();
    await m.clic('[data-solicitud="s1"] .ia-boton-fila');
    expect(m.q('[data-pasar-a]')).not.toBeNull();
  });

  it('sin plazo configurado, la solicitud dice «plazo sin configurar»', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    await m.clic('[data-solicitud="s1"] .ia-boton-fila');
    // s1 trae fecha de vencimiento; s4 (inventada) también. Se comprueba el texto de una sin `venceEn`.
    m.componente.solicitudes.update(l => l.map(s => (s.id === 's1' ? { ...s, venceEn: null } : s)));
    m.componente.elegir(m.componente.solicitudes()[0]);
    await m.pintar();
    expect(texto(m.q('[data-detalle-solicitud]'))).toContain('Plazo sin configurar');
  });

  it('pasa una recibida a «en trámite» y luego a «respondida» con nota obligatoria', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    await m.clic('[data-solicitud="s1"] .ia-boton-fila');
    expect(m.qs('[data-pasar-a]').map(b => b.getAttribute('data-pasar-a'))).toEqual(['en_tramite', 'respondida']);
    await m.clic('[data-pasar-a="en_tramite"]');
    expect(m.q('[data-solicitud="s1"] [data-estado="en_tramite"]')).not.toBeNull();
    expect(m.qs('[data-pasar-a]').map(b => b.getAttribute('data-pasar-a'))).toEqual(['respondida']);
    await m.clic('[data-pasar-a="respondida"]');
    expect(texto(m.q('[data-error-cambio]'))).toContain('nota de cierre');
    await m.escribir('#ia-dp-nota', 'Se le respondió por WhatsApp que ya no recibirá promociones.');
    await m.clic('[data-pasar-a="respondida"]');
    expect(m.q('[data-solicitud="s1"] [data-estado="respondida"]')).not.toBeNull();
    expect(m.q('[data-pasar-a]')).toBeNull();
  });

  it('una respondida no se reabre: no hay acciones', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    await m.clic('[data-solicitud="s3"] .ia-boton-fila');
    expect(m.q('[data-pasar-a]')).toBeNull();
    expect(texto(m.q('[data-detalle-solicitud]'))).toContain('Nota de cierre');
  });

  it('filtra por estado y por vencidas', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    await m.clic('[data-filtro="en_tramite"]');
    expect(m.qs('[data-solicitud]').map(e => e.getAttribute('data-solicitud'))).toEqual(['s2']);
    await m.clic('[data-filtro="vencidas"]');
    expect(m.qs('[data-solicitud]').map(e => e.getAttribute('data-solicitud'))).toEqual(['s4']);
  });

  it('guarda el plazo en el borrador', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    await m.escribir('[data-plazo-dias]', '15');
    await m.clic('[data-plazo] [data-guardar]');
    let plazo: number | null = null;
    m.falso.seccion('datosPersonales').subscribe(v => (plazo = v.valor?.plazoRespuestaDiasHabiles ?? null));
    expect(plazo as number | null).toBe(15);
  });
});

describe('DatosPersonalesIaComponent · aviso de datos', () => {
  it('muestra el aviso de siempre como pista y la vista previa; guarda las palabras y el enlace en el borrador', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    expect(m.q('[data-aviso]')?.getAttribute('placeholder')).toBe('Al escribir por este chat se acepta la política de datos de {{nombreNegocio}}:');
    expect(texto(m.q('[data-vista-aviso]'))).toContain('Al escribir por este chat se acepta la política de datos de Negocio Ejemplo: https://ejemplo.com/politica-de-datos');
    await m.escribir('[data-aviso]', 'Si nos escribes, aceptas la política de datos:');
    await m.escribir('[data-enlace]', 'https://negocio.example/politica');
    expect(texto(m.q('[data-vista-aviso]'))).toContain('Si nos escribes, aceptas la política de datos: https://negocio.example/politica');
    await m.clic('[data-plazo] [data-guardar]');
    let guardado: unknown = null;
    m.falso.seccion('datosPersonales').subscribe(v => (guardado = v.valor));
    expect(guardado as object).toEqual(jasmine.objectContaining({ avisoDatos: 'Si nos escribes, aceptas la política de datos:', enlacePolitica: 'https://negocio.example/politica' }));
  });

  it('un enlace que no es https no se guarda y lo dice', async () => {
    const m = await montar(DatosPersonalesIaComponent);
    await m.escribir('[data-enlace]', 'http://inseguro.example');
    await m.clic('[data-plazo] [data-guardar]');
    expect(texto(m.q('[data-plazo]'))).toContain('https://');
  });
});

describe('HistorialIaComponent', () => {
  it('lista las versiones, abre una y la copia al borrador tras confirmar', async () => {
    const m = await montar(HistorialIaComponent);
    expect(m.qs('[data-version]').length).toBe(1);
    await m.clic('[data-version="1"] .ia-boton-fila');
    expect(texto(m.q('[data-detalle-version]'))).toContain('Comportamiento');
    const recarga = m.estado.recarga();
    await m.clic('[data-restaurar]');
    expect(m.dialogo.open).toHaveBeenCalled();
    expect(m.estado.recarga()).toBe(recarga + 1);
    expect(m.exito).toHaveBeenCalledWith(jasmine.stringContaining('Publícala'));
  });

  it('marca la versión publicada por restauración con «restaurada de la versión N»', async () => {
    const m = await montar(HistorialIaComponent);
    m.componente.versiones.set([{ version: 3, origen: 'restauracion', restauradaDe: 1, nota: null, publicadaPor: 'Tú', publicadaEn: '2026-11-16T10:00:00.000Z' }]);
    await m.pintar();
    expect(texto(m.q('[data-restaurada]'))).toBe('Restaurada de la versión 1');
  });

  it('QA (3): la nota sale una sola vez, limpia, y las versiones seguidas de la carga inicial van bajo un rótulo', async () => {
    const m = await montar(HistorialIaComponent);
    const nota = 'Siembra inicial (migración 071): el contenido inicial. Revisar los [VERIFICAR] y [PENDIENTE CLIENTE].';
    m.componente.versiones.set([
      { version: 2, origen: 'publicacion', restauradaDe: null, nota: 'Ajuste (pedido de Jonathan)', publicadaPor: 'siembra inicial', publicadaEn: '2026-11-16T11:00:00.000Z' },
      { version: 1, origen: 'publicacion', restauradaDe: null, nota, publicadaPor: 'siembra inicial', publicadaEn: '2026-11-16T10:00:00.000Z' },
    ]);
    m.componente.eventos.set([
      { accion: 'ia_publicada', seccion: 'publicacion', campos: [{ campo: 'version', antes: 1, despues: 2 }, { campo: 'nota', antes: null, despues: 'Ajuste' }], actor: 'siembra inicial', ocurridoEn: '2026-11-16T11:00:00.000Z' },
      { accion: 'ia_publicada', seccion: 'publicacion', campos: [{ campo: 'version', antes: 0, despues: 1 }, { campo: 'nota', antes: null, despues: nota }], actor: 'siembra inicial', ocurridoEn: '2026-11-16T10:00:00.000Z' },
    ]);
    await m.pintar();
    expect(m.qs('[data-tramo]').map(t => texto(t))).toEqual(['Carga inicial · versiones 1 a 2']);
    expect(m.qs('[data-nota]').map(n => texto(n))).toEqual(['Nota: Ajuste', 'Nota: Configuración inicial.']);
    expect(m.qs('[data-cambio]').map(c => texto(c))).toEqual([jasmine.stringContaining('Publicó las versiones 1 a 2')]);
    expect(m.q('[data-detalle-cambio]')).toBeNull();
    const todo = texto(m.q('[data-prueba="historial"]'));
    expect(todo).not.toMatch(/VERIFICAR|PENDIENTE|migraci|Jonathan|siembra/i);
  });

  it('sin el permiso del módulo no se puede restaurar', async () => {
    const m = await montar(HistorialIaComponent, { rol: 'ninguno' });
    await m.clic('[data-version="1"] .ia-boton-fila');
    expect(m.q('[data-restaurar]')).toBeNull();
  });
});
