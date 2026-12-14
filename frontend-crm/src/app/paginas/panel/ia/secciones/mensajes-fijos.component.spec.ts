import { IA_POR_DEFECTO } from '@bizzgrowth-crm/contratos';
import { montar, texto, type Montaje } from '../ia-pruebas.spec';
import { ComportamientoIaComponent } from './comportamiento.component';
import { AgendarRespaldoIaComponent } from './avanzado-plataforma.component';
import { GRUPOS_MENSAJES_FIJOS, MensajesFijosIaComponent } from './mensajes-fijos.component';

/**
 * «Inteligencia artificial › Mensajes fijos» y lo que se sumó a «Comportamiento» (naturalidad, precio insistente, «Agendar»
 * del modo de respaldo): lo que la IA tenía escrito en su código, ahora editable con borrador. Cada campo trae escrito lo que
 * dice hoy la IA. Datos [EJEMPLO]; nada sale a la red (IaFalso).
 */
/** Abre un grupo de la lista (a la derecha se ven sus mensajes). */
async function grupo(m: Montaje<MensajesFijosIaComponent>, id: string): Promise<void> {
  await m.clic(`[data-elegir-grupo="${id}"]`);
}

describe('MensajesFijosIaComponent', () => {
  it('lista de grupos a la izquierda; nada abierto hasta elegir uno', async () => {
    const m = await montar(MensajesFijosIaComponent);
    expect(m.qs('[data-elegir-grupo]').map(b => b.getAttribute('data-elegir-grupo'))).toEqual([...GRUPOS_MENSAJES_FIJOS.map(g => g.id), 'datos']);
    expect(m.q('[data-mensaje-fijo]')).toBeNull();
    expect(m.q('[data-detalle-vacio]')).not.toBeNull();
    await grupo(m, 'agenda');
    expect(m.q('[data-grupo-mensajes="agenda"]')).not.toBeNull();
    expect(m.q('[data-grupo-mensajes="equipo"]')).toBeNull();
    await m.clic('[data-cerrar-detalle]');
    expect(m.q('[data-mensaje-fijo]')).toBeNull();
  });

  it('cada mensaje, con su ayuda, ya escrito con lo que dice hoy la IA; las plantillas dicen qué marcadores llevan', async () => {
    const m = await montar(MensajesFijosIaComponent);
    const claves: (string | null)[] = [];
    for (const g of GRUPOS_MENSAJES_FIJOS) {
      await grupo(m, g.id);
      claves.push(...m.qs('[data-mensaje-fijo]').map(f => f.getAttribute('data-mensaje-fijo')));
      for (const f of m.qs('[data-mensaje-fijo]')) expect(f.querySelector('[data-ayuda]')).withContext(f.getAttribute('data-mensaje-fijo')!).not.toBeNull();
    }
    for (const g of GRUPOS_MENSAJES_FIJOS) for (const c of g.campos) expect(claves).toContain(c.clave);
    expect(claves).toContain('graciasComprobante');
    await grupo(m, 'equipo');
    expect(m.q<HTMLTextAreaElement>('#ia-mf-acuseTraspaso')!.value).toBe(IA_POR_DEFECTO.mensajesFijos.acuseTraspaso);
    await grupo(m, 'archivos');
    expect(m.q<HTMLTextAreaElement>('#ia-mf-graciasComprobante')!.value.split('\n')).toEqual(IA_POR_DEFECTO.mensajesFijos.graciasComprobante);
    await grupo(m, 'agenda');
    expect(texto(m.q('[data-mensaje-fijo="cupoApartadoBeneficiario"] .campo__pista'))).toContain('{cuando} y {relacion}');
    await grupo(m, 'datos');
    expect(m.q<HTMLInputElement>('#ia-mf-edad-tu')!.value).toBe('tu edad');
    expect(m.qs('[data-pedir-dato]').length).toBe(6);
    for (const g of GRUPOS_MENSAJES_FIJOS) for (const c of g.campos) expect(c.ayuda).not.toMatch(/te (paso|comunico)|te (va|van) a (escribir|llamar|contactar)/i);
  });

  it('editar un mensaje y una frase (en grupos distintos) lo guarda en el borrador; igual al de siempre no cambia nada', async () => {
    const m = await montar(MensajesFijosIaComponent);
    await grupo(m, 'equipo');
    await m.escribir('#ia-mf-acuseTraspaso', IA_POR_DEFECTO.mensajesFijos.acuseTraspaso);
    expect(m.q<HTMLButtonElement>('[data-guardar]')!.disabled).toBeTrue();
    await m.escribir('#ia-mf-acuseTraspaso', 'Te leemos 🌸');
    // Un solo borrador: lo escrito en un grupo se conserva al pasar a otro.
    await grupo(m, 'datos');
    await m.escribir('#ia-mf-edad-tu', 'cuántos años tienes');
    await m.clic('[data-guardar]');
    let valor: any;
    m.falso.seccion('mensajesFijos').subscribe(v => (valor = v.valor));
    expect(valor.acuseTraspaso).toBe('Te leemos 🌸');
    expect(valor.graciasFoto).toBeNull();
    expect(valor.pedirDatos).toEqual({ edad: { tu: 'cuántos años tienes' } });
  });

  it('un cupo apartado sin {cuando} no se guarda: dice qué le falta', async () => {
    const m = await montar(MensajesFijosIaComponent);
    await grupo(m, 'agenda');
    await m.escribir('#ia-mf-cupoApartado', 'Te dejé el cupo apartado, falta que lo confirme el negocio');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-mensaje-fijo="cupoApartado"] .campo__error'))).toContain('{cuando}');
  });
});

describe('ComportamientoIaComponent: naturalidad y precio insistente («Agendar» con textos fijos va en «Avanzado (plataforma)»)', () => {
  it('los números traen el valor de siempre y se guardan; pasarla antes de ofrecerla no se guarda', async () => {
    const m = await montar(ComportamientoIaComponent);
    expect(m.q<HTMLInputElement>('#ia-comp-ofertaCadaMensajes')!.value).toBe('4');
    expect(m.q<HTMLInputElement>('#ia-comp-largoMensaje')!.value).toBe('300');
    expect(m.q<HTMLInputElement>('#ia-comp-precioPasaEn')!.value).toBe('3');
    // Los textos de «Agendar» del modo de reglas y textos fijos son de la plataforma: el negocio no los ve aquí.
    expect(m.q('#ia-comp-reglaAgendarCorta')).toBeNull();
    expect(m.q('#ia-comp-eligeServicio')).not.toBeNull();
    await m.escribir('#ia-comp-ofertaCadaMensajes', '6');
    await m.clic('[data-guardar]');
    let valor: any;
    m.falso.seccion('comportamiento').subscribe(v => (valor = v.valor));
    expect(valor.ofertaCadaMensajes).toBe(6);
    await m.escribir('#ia-comp-precioPasaEn', '2');
    await m.clic('[data-guardar]');
    expect(texto(m.q('[data-numero="precioPasaEn"] .campo__error'))).toContain('después de ofrecérsela');
  });
});

describe('AgendarRespaldoIaComponent («Avanzado (plataforma)»)', () => {
  it('los cuatro textos de «Agendar» con reglas y textos fijos, en el borrador de Comportamiento', async () => {
    const m = await montar(AgendarRespaldoIaComponent);
    expect(m.q('[data-prueba="agendar-respaldo"] #ia-comp-reglaAgendarCorta')).not.toBeNull();
    expect(m.qs('[data-prueba="agendar-respaldo"] app-campo-texto-ia').length).toBe(4);
    await m.escribir('#ia-comp-reglaAgendarCorta', 'Ofrece la asesoría y pide los datos para agendar.');
    await m.clic('[data-guardar]');
    let valor: any;
    m.falso.seccion('comportamiento').subscribe(v => (valor = v.valor));
    expect(valor.reglaAgendarCorta).toBe('Ofrece la asesoría y pide los datos para agendar.');
  });
});
