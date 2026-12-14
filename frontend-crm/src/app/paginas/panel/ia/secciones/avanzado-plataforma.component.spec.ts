import { of } from 'rxjs';
import { AgenteService, type VistaAgente } from '../../../../core/shared/services/agente.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { montar, ROLES, sesionFalsa, texto } from '../ia-pruebas.spec';
import { AvanzadoPlataformaIaComponent } from './avanzado-plataforma.component';

/**
 * «Avanzado (plataforma)»: solo lleva el modo de redacción, el revisor, la continuidad tras el traspaso, los límites de
 * llamadas al modelo y los textos «Agendar» del modo de reglas fijas. Los servicios, el reparto, la espera, la pausa y
 * el modelo de cada servicio son del negocio («Modelo y protección») y no salen aquí. Datos inventados.
 */
const VISTA: VistaAgente = {
  configuracion: {
    nombreAgente: 'Asistente virtual [EJEMPLO]',
    textoIdentificacion: 'Soy el asistente virtual del negocio [EJEMPLO].',
    tono: 'calido',
    instruccionesPropias: '',
    frasesPreferidas: '',
    frasesProhibidas: '',
    respuestaNoSe: 'No tengo esa información todavía.',
    insistenciasAntesDeEscalar: 2,
    respondeFueraDeHorario: true,
    textoFueraDeHorario: 'Te respondemos en el siguiente horario.',
    actualizadoEn: null,
    actualizadoPor: null,
  },
  guardasFijas: '',
  operacion: {
    llmProveedor: 'deepseek',
    llmRespaldo: ['openai'],
    abuso: {
      proteccion: true,
      mensajesConversacion: null,
      mensajesContacto: null,
      llamadasConversacionDia: null,
      llamadasContactoDia: null,
      intentos: null,
      pausaMin: null,
    },
    cerebro: null,
    revisor: null,
    trasTraspaso: { responde: null, senales: null },
    llmModo: 'porcentaje',
    llmPausaMin: null,
    llmModelos: null,
    llmAutorizados: ['deepseek', 'openai'],
    llmPesos: { deepseek: 70, openai: 30 },
    llmEsperaSeg: null,
  },
  proveedoresConClave: ['deepseek', 'openai'],
  proveedoresModelo: [
    { id: 'deepseek', conClave: true, autorizado: true, herramientas: true, disponible: true, modelos: [{ id: 'deepseek-flash', nombre: 'DeepSeek Flash' }] },
    { id: 'openai', conClave: true, autorizado: true, herramientas: true, disponible: true, modelos: [{ id: 'gpt-6-luna', nombre: 'GPT-6 Luna' }] },
  ],
};

describe('AvanzadoPlataformaIaComponent', () => {
  async function montarAvanzado() {
    const agente = jasmine.createSpyObj<AgenteService>('AgenteService', ['obtener', 'guardar']);
    agente.obtener.and.returnValue(of(VISTA));
    agente.guardar.and.returnValue(of(VISTA));
    const m = await montar(AvanzadoPlataformaIaComponent, {
      providers: [
        { provide: AgenteService, useValue: agente },
        { provide: SesionService, useValue: sesionFalsa(ROLES.admin, 'owner') },
      ],
    });
    await m.pintar();
    return { m, agente };
  }

  it('lleva solo lo de la plataforma: redacción, revisor, continuidad, límites de llamadas y «Agendar» con reglas fijas', async () => {
    const { m } = await montarAvanzado();
    expect(m.q('[data-prueba="interruptores"]')).not.toBeNull();
    expect(m.q('[data-cerebro="herramientas"]')).not.toBeNull();
    expect(m.q('[data-revisor="encendido"]')).not.toBeNull();
    expect(m.q('[data-prueba="tras-traspaso"]')).not.toBeNull();
    expect(m.q('[data-numero="llamadasConversacionDia"]')).not.toBeNull();
    expect(m.q('[data-numero="llamadasContactoDia"]')).not.toBeNull();
    expect(m.q('[data-prueba="agendar-respaldo"]')).not.toBeNull();
  });

  it('no enseña nada de lo que maneja el negocio: servicios, reparto, porcentajes, espera, pausa ni modelos', async () => {
    const { m } = await montarAvanzado();
    for (const selector of [
      '[data-prueba="proveedor"]',
      '[data-prueba="autorizados"]',
      '[data-prueba="reparto"]',
      '[data-prueba="modo-lista"]',
      '[data-prueba="pesos"]',
      '[data-prueba="espera-modelo"]',
      '[data-prueba="pausa-modelo"]',
      '[data-modelo]',
      '[data-prueba="vista-previa"]',
      '[data-proteccion]',
      '[data-numero="mensajesConversacion"]',
    ]) {
      expect(m.q(selector)).withContext(selector).toBeNull();
    }
    expect(texto(m.q('[data-prueba="avanzado-plataforma"]'))).not.toMatch(/reparto|porcentaje/i);
  });

  it('«Volver a lo de siempre» aquí no toca el reparto del negocio', async () => {
    const { m, agente } = await montarAvanzado();
    await m.clic('[data-prueba="restablecer"]');
    const enviado = agente.guardar.calls.mostRecent().args[0].operacion!;
    expect(enviado.llmModo).toBe('porcentaje');
    expect(enviado.llmPesos).toEqual({ deepseek: 70, openai: 30 });
    expect(enviado.cerebro).toBeNull();
  });
});
