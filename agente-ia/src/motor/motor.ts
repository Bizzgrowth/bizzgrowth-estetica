// Motor de reglas del agente. Viene de backend/src/chatbot/motor.ts (ADR-018, fase 1).
// Es la única copia: la del CRM se retiró en la fase 3.
import { MarcasPrecio } from '../comun/contratos';
import { evaluarGuardas, evaluarGuardasConfiguradas, type GuardaConfigurada } from './guardas';
import { REGLA_RIESGO_VITAL, reglasPorDefecto, textoPrecioServicio, type ReglaConversacion } from './reglas';
import { salida, type SalidaRegla, type Turno } from './salida';
import { hablaDeTemaSensible } from './senales';

/** Suicidio (también mal escrito), matar(me) o morir(me): la guarda no despacha estos mensajes con su plantilla. */
const RAIZ_DE_MUERTE = /\b(suicid|suisid|sucid|suicd)\w*|\bmatar(me|se|te)?\b|\bmorir(me|se|te)?\b/;

export class MotorReglas {
  constructor(
    private readonly reglas: ReglaConversacion[] = reglasPorDefecto(),
    /**
     * Guardas configuradas por el negocio. Cuando se pasan, se evalúan
     * **además** de las del código, nunca en su lugar.
     */
    private readonly guardasConfiguradas: readonly GuardaConfigurada[] = [],
  ) {}

  resolver(turno: Turno): SalidaRegla {
    // b: el riesgo vital va antes que todo, también que las guardas
    // («me quiero matar» contiene «matar», que la guarda de contenido
    // inapropiado respondía sin pasar a nadie) y que cualquier lista de reglas.
    if (REGLA_RIESGO_VITAL.aplica(turno)) return REGLA_RIESGO_VITAL.responder(turno);
    // Las guardas van **primero**, antes que cualquier regla de conversación y
    // antes que cualquier instrucción que haya configurado el negocio. Un
    // intento de extraer las instrucciones o de sacar datos de otro cliente
    // no debe llegar siquiera a evaluarse como una conversación normal.
    //
    // Se evalúan las dos listas, y basta con que salte una:
    //
    //  · Las **configuradas** son las que el negocio mantiene desde el panel,
    //    donde añade las fórmulas nuevas que va viendo en sus conversaciones.
    //  · Las del **código** se quedan como suelo. Si alguien vacía una lista
    //    en el panel, o la tabla no responde, el agente no se queda desnudo:
    //    una configuración a medias no puede convertirse en un agujero.
    const delCodigo = evaluarGuardas(turno.textoNormalizado);
    const guarda =
      evaluarGuardasConfiguradas(turno.textoNormalizado, this.guardasConfiguradas) ??
      // lo sexual explícito que además habla de su salud («me duele…») sigue el
      // camino de salud: puede ser un cliente con una complicación [ENT l.556].
      (delCodigo?.motivo === 'contenido_sexual' && hablaDeTemaSensible(turno.textoNormalizado) ? null : delCodigo);
    // b: con «suicid…», «matar(me)» o «morir(me)» la guarda de contenido inapropiado no contesta su
    // plantilla («Este canal es para temas del negocio»): como mínimo pasa a personas.
    if ((guarda?.motivo === 'contenido_inapropiado' || delCodigo?.motivo === 'contenido_sexual') && RAIZ_DE_MUERTE.test(turno.textoNormalizado)) {
      return salida({
        texto: 'Paso el mensaje a una persona del equipo para que lo lea.',
        escalar: true,
        motivoEscalado: 'contenido_inapropiado',
        flags: ['guarda_contenido_inapropiado', 'raiz_de_muerte'],
      });
    }
    if (guarda) {
      return salida({
        texto: guarda.respuesta,
        escalar: guarda.escalar,
        motivoEscalado: guarda.escalar ? guarda.motivo : undefined,
        flags: ['guarda_' + guarda.motivo],
      });
    }
    return this.buscar(this.reglas, turno);
  }

  private buscar(reglas: ReglaConversacion[], turno: Turno): SalidaRegla {
    const [cabeza, ...resto] = reglas;
    if (!cabeza) return new MotorReglas([]).vacio();
    if (cabeza.aplica(turno)) return cabeza.responder(turno);
    return this.buscar(resto, turno);
  }

  private vacio(): SalidaRegla {
    return salida({ texto: 'No puedo continuar esta conversación automática.', escalar: true, motivoEscalado: 'sin_regla', flags: ['sin_regla'] });
  }
}

export class GuardaPrecios {
  private readonly marcas = new MarcasPrecio();

  filtrar(texto: string, precios: number[], costoAsesoria: number): { texto: string; filtrado: boolean } {
    const prohibidos = precios.filter((precio) => precio > 0 && precio !== costoAsesoria);
    const fuga = prohibidos.some((precio) => this.marcas.variantes(precio).some((marca) => texto.includes(marca)));
    if (!fuga) return { texto, filtrado: false };
    return {
      filtrado: true,
      // el mismo texto de precio que la regla (sin cifra de servicio).
      texto: textoPrecioServicio(costoAsesoria),
    };
  }
}
