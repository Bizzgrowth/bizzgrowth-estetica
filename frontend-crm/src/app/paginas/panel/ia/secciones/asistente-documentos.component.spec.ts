import { asistenteDocumentosActivo, validarSeccionIa } from '@bizzgrowth-crm/contratos';
import { montar } from '../ia-pruebas.spec';
import { entradaIa } from '../ia-secciones';
import { AsistenteDocumentosIaComponent } from './asistente-documentos.component';

/**
 * «Inteligencia artificial › Asistente de documentos»: el interruptor de «Preguntar a la IA» en Documentos. Apagado por
 * defecto; con borrador, aplica al publicar. Nada sale a la red (IaFalso).
 */
describe('AsistenteDocumentosIaComponent', () => {
  it('está en el menú de la IA, con borrador, y por defecto apagado', async () => {
    expect(entradaIa('asistente-de-documentos')?.modo).toBe('borrador');
    expect(entradaIa('asistente-de-documentos')?.claves).toEqual(['asistenteDocumentos']);
    expect(asistenteDocumentosActivo({})).toBeFalse();
    const m = await montar(AsistenteDocumentosIaComponent);
    expect(m.componente.encendido()).toBeFalse();
    expect(m.q('[data-interruptor-asistente]')).not.toBeNull();
  });

  it('encenderlo y guardar lo deja en el borrador', async () => {
    const m = await montar(AsistenteDocumentosIaComponent);
    m.componente.poner(true);
    await m.pintar();
    await m.clic('[data-guardar]');
    let valor: unknown;
    m.falso.seccion('asistenteDocumentos').subscribe(v => (valor = v.valor));
    expect(valor).toEqual({ activo: true });
    expect(asistenteDocumentosActivo({ asistenteDocumentos: { activo: true } })).toBeTrue();
  });

  it('el contrato solo acepta sí, no o vacío', () => {
    expect(validarSeccionIa('asistenteDocumentos', { activo: 'si' }).detalles.length).toBe(1);
    expect(validarSeccionIa('asistenteDocumentos', { activo: false }).valor).toEqual({ activo: false });
  });
});
