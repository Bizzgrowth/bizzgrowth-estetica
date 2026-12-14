/**
 * Los cinco protocolos semilla.
 *
 * Son un punto de partida genérico: cada negocio los ajusta a sus servicios.
 * Entran con `confirmadoPorNegocio: false`: se ejecutan —el negocio necesita
 * el seguimiento desde el primer día— pero el panel muestra que están
 * pendientes de confirmación, para que nadie los tome por definitivos.
 *
 * El seguimiento de días 1-3 es común a todos los servicios y se
 * añade a cada protocolo, porque se hace «al 100 % de los clientes».
 *
 * Cada paso dice **a quién se escala** (`escalarA`). Todo sigue «Propuesto:
 * por confirmar por el negocio» hasta que el negocio pulse «Confirmar» en
 * Seguimiento. Una prueba compara la migración con este archivo.
 */

import type { EscalarAProtocolo } from '../../comun/contratos';

export interface HitoSemilla {
  orden: number;
  nombre: string;
  tipo: 'seguimiento' | 'control' | 'reactivacion';
  diasDesdeServicio: number;
  ventanaDias: number;
  pideFoto: boolean;
  guiaMensaje: string;
  /**
   * A quién le llega la tarea si hay que escalarla. Propuesto: los
   * seguimientos y controles, al profesional que hizo el servicio (
   * ); los avisos de nueva aplicación, a la asesora comercial, que es quien
   * agenda la asesoría.
   */
  escalarA: EscalarAProtocolo;
}

export interface ProtocoloSemilla {
  codigo: string;
  nombre: string;
  descripcion: string;
  /**
   * Nombres del servicio del catálogo al que se engancha, en orden de
   * preferencia: se usa el primero que exista activo. Vacío = no se abre solo.
   * Propuesto.
   */
  servicios: string[];
  fuente: string;
  hitos: HitoSemilla[];
}

/**
 * Seguimiento de los tres primeros días.
 *
 * «Seguimiento los 3 primeros días tras el servicio, al 100 % de los
 * clientes: ¿cómo estás?, regálame una foto; la foto se muestra al
 * profesional; si algo no está bien, se cita. Se hace también en días no
 * laborales.»
 *
 * La ventana es 0: el día 1 es el día 1. Un seguimiento del primer día que
 * llega al tercero no es un seguimiento del primer día.
 */
const SEGUIMIENTO_DIAS_1_3: HitoSemilla[] = [1, 2, 3].map(dia => ({
  orden: dia,
  nombre: `Seguimiento día ${dia}`,
  tipo: 'seguimiento' as const,
  diasDesdeServicio: dia,
  ventanaDias: 0,
  pideFoto: true,
  guiaMensaje:
    'Preguntar cómo sigue y pedir una foto. La foto la mira el profesional: ' +
    'el sistema no la interpreta. Ante cualquier problema, escalar a una persona.',
  escalarA: 'profesional' as const,
}));

/** Desplaza los hitos de control para que no choquen con el seguimiento. */
function conSeguimiento(hitos: Omit<HitoSemilla, 'orden'>[]): HitoSemilla[] {
  return [
    ...SEGUIMIENTO_DIAS_1_3,
    ...hitos.map((hito, indice) => ({ ...hito, orden: SEGUIMIENTO_DIAS_1_3.length + indice + 1 })),
  ];
}

export const PROTOCOLOS_SEMILLA: ProtocoloSemilla[] = [
  {
    codigo: 'mantenimiento',
    nombre: 'Servicio con mantenimiento periódico',
    descripcion:
      'Control a los 21 días y aviso de nueva visita en los meses 4, 8, 12 y 16. ' +
      'El rango de reactivación depende del ritmo de cada cliente.',
    servicios: ['Servicio con mantenimiento'],
    fuente: ' (control 21 días) (meses 4, 8, 12 y 16). Propuesto: por confirmar por el negocio',
    hitos: conSeguimiento([
      {
        nombre: 'Control a los 21 días',
        tipo: 'control',
        diasDesdeServicio: 21,
        // el cliente negocia la fecha ±2 días.
        ventanaDias: 2,
        pideFoto: false,
        guiaMensaje:
          'Control con el mismo profesional que atendió. Ofrecer 2-3 opciones ' +
          'de su agenda, nunca la agenda completa.',
        escalarA: 'profesional',
      },
      {
        nombre: 'Aviso de nueva visita (mes 4)',
        tipo: 'reactivacion',
        // El hito base es el mes 4; el profesional lo ajusta caso a caso.
        diasDesdeServicio: 120,
        ventanaDias: 15,
        pideFoto: false,
        guiaMensaje:
          'Recordar que se acerca el momento de una nueva visita. Sin precios ' +
          'por canal automático: solo el costo de la asesoría.',
        escalarA: 'asesor',
      },
      // Calendario de mantenimiento: meses 8, 12 y 16. Misma ventana que el mes 4.
      ...[8, 12, 16].map(mes => ({
        nombre: `Aviso de nueva visita (mes ${mes})`,
        tipo: 'reactivacion' as const,
        diasDesdeServicio: mes * 30,
        ventanaDias: 15,
        pideFoto: false,
        guiaMensaje:
          'Recordar que se acerca el momento de una nueva visita. Sin precios ' +
          'por canal automático: solo el costo de la asesoría.',
        escalarA: 'asesor' as const,
      })),
    ]),
  },
  {
    codigo: 'renovacion',
    nombre: 'Servicio con renovación anual',
    descripcion: 'Reactivación por vida útil del servicio entre los meses 10 y 12.',
    servicios: ['Servicio con renovación'],
    fuente: ' (renovación: 10-12 meses)',
    hitos: conSeguimiento([
      {
        nombre: 'Aviso de renovación (mes 10)',
        tipo: 'reactivacion',
        // Se avisa al inicio del rango y la ventana cubre hasta el mes 12.
        diasDesdeServicio: 300,
        ventanaDias: 60,
        pideFoto: false,
        guiaMensaje:
          'Se acerca el fin de la vigencia del servicio. Sin precios por canal ' +
          'automático.',
        escalarA: 'asesor',
      },
    ]),
  },
  {
    codigo: 'controles',
    nombre: 'Servicio con seis controles',
    descripcion:
      'Seis controles. En el segundo se concentra la mayor parte de las decisiones ' +
      'sobre servicios adicionales, así que es el control que no conviene perder.',
    servicios: ['Servicio con seis controles'],
    fuente: ' (≈ 6 controles; el 2.º concentra los servicios adicionales)',
    hitos: conSeguimiento(
      // Se dejan repartidos en semanas crecientes como punto de partida; el
      // negocio ajusta las fechas y confirma el protocolo.
      [7, 15, 30, 60, 90, 180].map((dias, indice) => ({
        nombre: `Control ${indice + 1} de 6`,
        tipo: 'control' as const,
        diasDesdeServicio: dias,
        ventanaDias: 2,
        pideFoto: indice < 2,
        guiaMensaje:
          indice === 1
            ? 'Control 2: es donde se deciden la mayoría de los servicios ' +
              'adicionales. No perderlo. Guía interna, no se comunica así al cliente.'
            : 'Control con el mismo profesional.',
        escalarA: 'profesional' as const,
      })),
    ),
  },
  {
    codigo: 'dos_controles',
    nombre: 'Servicio con dos controles',
    descripcion: 'Controles al mes y a los dos meses.',
    servicios: ['Servicio con dos controles'],
    fuente: 'Controles a 1 y 2 meses',
    hitos: conSeguimiento([
      {
        nombre: 'Control al mes',
        tipo: 'control',
        diasDesdeServicio: 30,
        ventanaDias: 2,
        pideFoto: true,
        guiaMensaje: 'Control con el mismo profesional.',
        escalarA: 'profesional',
      },
      {
        nombre: 'Control a los dos meses',
        tipo: 'control',
        diasDesdeServicio: 60,
        ventanaDias: 2,
        pideFoto: true,
        guiaMensaje: 'Control con el mismo profesional.',
        escalarA: 'profesional',
      },
    ]),
  },
  {
    codigo: 'calendario_largo',
    nombre: 'Calendario de cliente constante',
    descripcion:
      'Calendario de mantenimiento a 16 meses. No cuelga de un servicio concreto: ' +
      'es el ciclo de quien sostiene el servicio en el tiempo.',
    servicios: [],
    fuente: ' (ejemplo de calendario: mes 4, 8, 12 y 16)',
    hitos: [
      {
        orden: 1,
        nombre: 'Mes 4 · mantenimiento',
        tipo: 'reactivacion',
        diasDesdeServicio: 120,
        ventanaDias: 15,
        pideFoto: false,
        guiaMensaje: 'Visita de mantenimiento según el calendario.',
        escalarA: 'asesor',
      },
      {
        orden: 2,
        nombre: 'Mes 8 · mantenimiento',
        tipo: 'reactivacion',
        diasDesdeServicio: 240,
        ventanaDias: 15,
        pideFoto: false,
        guiaMensaje: 'Visita de mantenimiento según el calendario.',
        escalarA: 'asesor',
      },
      {
        orden: 3,
        nombre: 'Mes 12 · mantenimiento y renovación',
        tipo: 'reactivacion',
        diasDesdeServicio: 360,
        ventanaDias: 15,
        pideFoto: false,
        guiaMensaje: 'Mantenimiento y renovación según el calendario.',
        escalarA: 'asesor',
      },
      {
        orden: 4,
        nombre: 'Mes 16 · renovación y mantenimiento',
        tipo: 'reactivacion',
        diasDesdeServicio: 480,
        ventanaDias: 15,
        pideFoto: false,
        guiaMensaje: 'Renovación y mantenimiento según el calendario.',
        escalarA: 'asesor',
      },
    ],
  },
];

/** Código del protocolo general de los días 1-3 (083). */
export const CODIGO_SEGUIMIENTO_GENERAL = 'seguimiento_general';

/**
 * Seguimiento de los tres primeros días para el servicio que todavía no
 * tiene protocolo propio («servicio sin plantilla»: «el
 * cliente no queda sin seguimiento: se aplica el hito genérico de seguimiento
 * días 1-3»). Es tal cual, sin ninguna cifra nueva. No cuelga de un
 * servicio: lo abre `instanciarPorItemEjecutado` cuando el servicio
 * del ítem no tiene ninguno. Va aparte de `PROTOCOLOS_SEMILLA` porque no es
 * uno de los cinco protocolos del backlog. La 083 lo siembra en
 * las cuentas que ya existían; `sembrarProtocolos`, en las nuevas.
 */
export const PROTOCOLO_SEGUIMIENTO_GENERAL: ProtocoloSemilla = {
  codigo: CODIGO_SEGUIMIENTO_GENERAL,
  nombre: 'Seguimiento de los tres primeros días',
  descripcion: 'Para el servicio que todavía no tiene protocolo propio: el cliente no se queda sin seguimiento.',
  servicios: [],
  fuente: ' (seguimiento días 1-3 al 100 % de los clientes)',
  hitos: SEGUIMIENTO_DIAS_1_3,
};
