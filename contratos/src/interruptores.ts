import type { CodigoPermiso } from './permisos';

/**
 * Interruptores del negocio: funciones ya construidas que el negocio enciende y apaga sola desde la pantalla del
 * módulo al que pertenecen (migración 195), con la variable del servidor como freno de emergencia, igual que las
 * automatizaciones del pipeline (180):
 * - variable `apagado` (o un valor que no se entiende): apagado siempre; el CRM no lo puede encender;
 * - variable vacía o `panel`: manda el CRM; sin decisión guardada, apagado;
 * - variable `encendido`: manda el CRM; sin decisión guardada, encendido (lo de antes);
 * - un modo propio del servidor (`simular`, `sombra`): lo deja el servidor así y el CRM no lo cambia.
 * Desplegar no cambia lo que corre: no se crea ninguna decisión.
 *
 * Contrato entre `backend/src/modulos/interruptores/` y el componente del panel
 * (`frontend-crm/src/app/core/shared/components/interruptores/`).
 */

/** Las pantallas donde se ven. Cada una muestra solo los suyos, a quien puede leer su módulo; los cambia quien lo administra. */
export const PANTALLAS_INTERRUPTOR = [
  'leads-temperatura',
  'etiquetas-chatwoot',
  'etiquetas-listas',
  'clientes-posibles',
  'pipeline',
  'campanas',
  'campanas-plantillas',
  'campanas-cargar-base',
  'agenda-ia',
  'seguimiento',
  'documentos',
  'conexiones-meta',
  'ia',
] as const;
export type PantallaInterruptor = (typeof PANTALLAS_INTERRUPTOR)[number];

/**
 * Un ajuste del interruptor. `numero` (por defecto): un entero de `min` a `max`. `texto`: hasta `max` caracteres que
 * cumplan `patron`. `lista`: hasta `max` frases de 2 a 80 caracteres, una por línea.
 */
export interface DefinicionParametroInterruptor {
  clave: string;
  /** La variable del servidor que lo fijaba (se usa mientras el CRM no guarde uno). */
  variable: string;
  titulo: string;
  ayuda: string;
  tipo?: 'numero' | 'texto' | 'lista';
  min: number;
  max: number;
  /** El de siempre (solo números). */
  porDefecto: number;
  /** Cómo se lee el número: «minutos», «conversaciones», «%». */
  unidad: string;
  /** Solo en `texto`: la forma que tiene que tener (expresión regular). */
  patron?: string;
}

export interface DefinicionInterruptor {
  clave: string;
  /** La variable del servidor: el freno de emergencia (vacía en los que no tienen conmutador). */
  variable: string;
  pantalla: PantallaInterruptor;
  /** El permiso de administrar o configurar su módulo: el que lo cambia. */
  permiso: CodigoPermiso;
  /**
   * El permiso de leer su módulo: quien lo tiene ve el interruptor, sin poder cambiarlo si le falta `permiso`. Sin él,
   * lo ve solo quien lo cambia (módulos con un único permiso).
   */
  permisoVer?: CodigoPermiso;
  titulo: string;
  /** Una frase: qué hace encendido. */
  ayuda: string;
  /**
   * Si toca a clientes o saca datos del negocio, se confirma al encender y al apagar con estas frases (qué empieza
   * a pasar, qué deja de pasar y qué se conserva). Sin esto, solo se confirma apagar, con una frase general.
   */
  confirmar?: { encender: string; apagar: string };
  /** Valores del servidor que no son encendido ni apagado y lo dejan en un modo fijo, con su frase. */
  modos?: Readonly<Record<string, string>>;
  /** Otro interruptor que tiene que estar encendido para que este sirva. */
  requiere?: string;
  /** Solo ajustes, sin encender ni apagar (siempre en uso): la pantalla no muestra el conmutador. */
  sinInterruptor?: boolean;
  /**
   * Lo aplica el agente de IA: su variable vive en el servidor del agente, que la cuenta al CRM al pedir su configuración;
   * el CRM le pasa lo que decidió el negocio y el agente resuelve con su freno.
   */
  delAgente?: boolean;
  parametros?: readonly DefinicionParametroInterruptor[];
}


export const CATALOGO_INTERRUPTORES = [
  //****  Leads › Reglas de temperatura  ****//
  {
    clave: 'etiquetas_temperatura',
    variable: 'CRM_ETIQUETAS_TEMPERATURA',
    pantalla: 'leads-temperatura',
    permiso: 'routing:leer',
    titulo: 'Poner la temperatura en Chatwoot',
    ayuda: 'El CRM pone la etiqueta frio, tibio o caliente en cada conversación, según la temperatura del lead.',
    parametros: [
      {
        clave: 'freno_maximo',
        variable: 'CRM_ETIQUETAS_TEMPERATURA_FRENO_MAXIMO',
        titulo: 'Pedir confirmación si de una vez cambian más de',
        ayuda: 'Si un cambio de reglas movería más conversaciones que esto, se espera a que Supervisión lo confirme. 0: sin este límite.',
        min: 0,
        max: 1_000_000,
        porDefecto: 200,
        unidad: 'conversaciones',
      },
      {
        clave: 'freno_porcentaje',
        variable: 'CRM_ETIQUETAS_TEMPERATURA_FRENO_PORCENTAJE',
        titulo: 'O si cambian más del',
        ayuda: 'El mismo aviso, contado sobre todas las conversaciones con lead. 0: sin este límite.',
        min: 0,
        max: 100,
        porDefecto: 30,
        unidad: '%',
      },
    ],
  },
  {
    clave: 'recalculo_puntaje',
    variable: 'CRM_RECALCULO_PERIODICO',
    pantalla: 'leads-temperatura',
    permiso: 'routing:leer',
    titulo: 'Recalcular la temperatura cada hora',
    ayuda: 'Cada hora el CRM vuelve a calcular la temperatura de los leads abiertos, aunque nadie cambie las reglas.',
  },

  //****  Etiquetas de Chatwoot › Listas de las asesoras  ****//
  {
    clave: 'carpetas_bandeja',
    variable: 'CRM_BANDEJA_CARPETAS',
    pantalla: 'etiquetas-listas',
    permiso: 'etiqueta:administrar',
    titulo: 'Crear estas listas como carpetas en Chatwoot',
    ayuda: 'Cada asesora encuentra en Chatwoot las listas de varias condiciones ya armadas, sin hacerlas a mano.',
    modos: { simular: 'En prueba desde el servidor: dice qué carpetas crearía, sin crearlas.' },
  },
  {
    clave: 'aviso_traspasos',
    variable: 'CRM_VIGILANCIA_TRASPASOS',
    pantalla: 'etiquetas-listas',
    permiso: 'etiqueta:administrar',
    titulo: 'Avisar a supervisión cuando nadie responde',
    ayuda: 'Si la IA pasa una conversación a una persona y nadie le escribe a tiempo, el CRM deja una nota, pone «sin-respuesta» y avisa a supervisión.',
    parametros: [
      {
        clave: 'minutos',
        variable: 'CRM_VIGILANCIA_TRASPASOS_MINUTOS',
        titulo: 'Avisar a los',
        ayuda: 'Minutos sin respuesta de una persona desde que la IA pasó la conversación.',
        min: 1,
        max: 1440,
        porDefecto: 15,
        unidad: 'minutos',
      },
    ],
  },

  //****  Etiquetas de Chatwoot › En Chatwoot  ****//
  {
    clave: 'ficha_chatwoot',
    variable: 'CRM_FICHA_CHATWOOT',
    pantalla: 'etiquetas-chatwoot',
    permiso: 'etiqueta:administrar',
    titulo: 'Ficha del CRM en Chatwoot',
    ayuda: 'En el panel «Contacto» de cada conversación, la asesora ve y completa la ficha de la persona sin salir de Chatwoot.',
  },
  {
    clave: 'llenar_con_ia',
    variable: 'CRM_FICHA_LLENAR_IA',
    pantalla: 'etiquetas-chatwoot',
    permiso: 'etiqueta:administrar',
    titulo: '«Llenar con IA» en la ficha',
    ayuda: 'Un botón en la ficha que lee la conversación y propone los datos que faltan; la asesora los revisa antes de guardar.',
    requiere: 'ficha_chatwoot',
    confirmar: {
      encender:
        'Cada vez que una asesora pulse «Llenar con IA», los mensajes de esa conversación se envían al proveedor de IA autorizado para proponer los datos. Nada se guarda sin que la asesora lo revise.',
      apagar: 'El botón desaparece de la ficha. Los datos ya guardados se conservan.',
    },
  },
  {
    clave: 'ia_continua',
    variable: 'CRM_IA_CONTINUA',
    pantalla: 'etiquetas-chatwoot',
    permiso: 'etiqueta:administrar',
    titulo: 'Botón «La IA continúa»',
    ayuda: 'En una conversación que atiende una persona, la asesora se la devuelve a la IA con un clic para que siga respondiendo.',
  },
  {
    clave: 'etiqueta_datos_minimos',
    variable: 'CRM_ETIQUETA_DATOS_MINIMOS',
    pantalla: 'etiquetas-chatwoot',
    permiso: 'etiqueta:administrar',
    titulo: 'Etiqueta «datos-minimos»',
    ayuda: 'El CRM pone esta etiqueta cuando la ficha ya tiene lo necesario para agendar: nombres, primer apellido, documento y celular.',
  },
  {
    clave: 'alta_desde_chatwoot',
    variable: 'CRM_ALTA_DESDE_CHATWOOT',
    pantalla: 'etiquetas-chatwoot',
    permiso: 'etiqueta:administrar',
    titulo: 'Crear el lead de quien escribe',
    ayuda: 'Quien escribe por una línea del CRM queda como lead con su ficha, aunque la IA no atienda esa conversación.',
  },

  //****  Clientes › Posibles clientes  ****//
  // Clientes no tiene un permiso de administrar: lo cambia quien tiene su acción reservada (Gestión del negocio).
  {
    clave: 'posibles_clientes',
    variable: 'CRM_POSIBLES_CLIENTES',
    pantalla: 'clientes-posibles',
    permiso: 'cliente:eliminar',
    permisoVer: 'cliente:leer',
    titulo: 'Buscar posibles clientes',
    ayuda: 'Al leer las conversaciones, el CRM anota aquí a quien parece ser ya cliente (por ejemplo, habla de su control) para que alguien lo revise.',
  },

  //****  Pipeline › Automatizaciones  ****//
  {
    clave: 'pipeline_chatwoot',
    variable: 'CRM_PIPELINE_CHATWOOT',
    pantalla: 'pipeline',
    permiso: 'pipeline:administrar',
    permisoVer: 'pipeline:leer',
    titulo: 'Pipeline dentro de Chatwoot',
    ayuda: 'Las asesoras abren el tablero del pipeline desde el menú de Chatwoot y mueven a las personas sin salir de allí.',
  },
  {
    clave: 'acciones_etiqueta',
    variable: 'CRM_ACCIONES_ETIQUETA',
    pantalla: 'pipeline',
    permiso: 'pipeline:administrar',
    permisoVer: 'pipeline:leer',
    titulo: 'Acciones por etiqueta',
    ayuda: 'Cuando alguien pone una etiqueta en Chatwoot, la persona pasa a la etapa que diga su regla.',
  },

  //****  Campañas › Campañas  ****//
  {
    clave: 'envio_campanas',
    variable: 'CRM_ENVIO_CAMPANAS',
    pantalla: 'campanas',
    permiso: 'campana:enviar',
    permisoVer: 'campana:leer',
    titulo: 'Enviar las campañas por WhatsApp',
    ayuda: 'Las campañas aprobadas y puestas en marcha salen solas a los clientes, poco a poco y solo en el horario permitido.',
    confirmar: {
      encender:
        'Desde ahora, las campañas aprobadas que estén en marcha empiezan a llegar a los clientes por WhatsApp, solo en el horario permitido y sin pasar del tope y del presupuesto de abajo.',
      apagar: 'Ninguna campaña sale más. Lo que estaba en marcha queda pendiente y sigue cuando lo vuelvas a encender; nada se borra.',
    },
    parametros: [
      {
        clave: 'tope_diario',
        variable: 'CRM_ENVIO_CAMPANAS_TOPE_DIARIO',
        titulo: 'Como mucho, por campaña y por día',
        ayuda: 'Lo que pase de aquí sale al día siguiente.',
        min: 1,
        max: 1_000_000,
        porDefecto: 100_000,
        unidad: 'mensajes',
      },
      {
        clave: 'presupuesto_mes',
        variable: 'CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES',
        titulo: 'Presupuesto del mes',
        ayuda: 'Al 80 % avisamos; al llegar al 100 % las campañas se pausan solas. 0: sin presupuesto. Cuenta con la tarifa por mensaje que nos dio el negocio.',
        min: 0,
        max: 1_000_000_000,
        porDefecto: 0,
        unidad: 'en la moneda de la tarifa',
      },
    ],
  },
  {
    clave: 'respuestas_campanas',
    variable: 'CRM_METRICAS_CAMPANAS_RESPUESTAS',
    pantalla: 'campanas',
    permiso: 'campana:administrar',
    permisoVer: 'campana:leer',
    titulo: 'Contar quién responde a cada campaña',
    ayuda: 'Cada campaña muestra cuántas personas respondieron después de recibirla; no se guarda lo que escribieron.',
  },
  {
    clave: 'bajas_campanas',
    variable: '',
    pantalla: 'campanas',
    permiso: 'campana:administrar',
    permisoVer: 'campana:leer',
    titulo: 'Cómo reconocemos que alguien no quiere más campañas',
    ayuda: 'Además de «BAJA», «STOP» y «SALIR», que siempre cuentan. Quien lo pide no vuelve a recibir campañas.',
    sinInterruptor: true,
    parametros: [
      {
        clave: 'mensajes',
        variable: 'CRM_BAJA_CAMPANAS_MENSAJES',
        tipo: 'lista',
        titulo: 'Mensajes que, solos, piden la baja',
        ayuda: 'El mensaje entero es uno de estos. Uno por línea. Por ejemplo: no me interesa.',
        min: 0,
        max: 100,
        porDefecto: 0,
        unidad: '',
      },
      {
        clave: 'frases',
        variable: 'CRM_BAJA_CAMPANAS_FRASES',
        tipo: 'lista',
        titulo: 'Frases que piden la baja dentro de un mensaje',
        ayuda: 'No cuenta si va negada («no quiero que…»). Una por línea. Por ejemplo: no me escriban más.',
        min: 0,
        max: 100,
        porDefecto: 0,
        unidad: '',
      },
      {
        clave: 'excepciones',
        variable: 'CRM_BAJA_CAMPANAS_EXCEPCIONES',
        tipo: 'lista',
        titulo: 'Si el mensaje dice esto, no es una baja',
        ayuda: 'Por ejemplo: cancelar la cita. Una por línea.',
        min: 0,
        max: 100,
        porDefecto: 0,
        unidad: '',
      },
    ],
  },

  //****  Campañas › Plantillas: los mensajes automáticos de las citas  ****//
  {
    clave: 'confirmacion_cita',
    variable: 'CRM_CONFIRMACION_CITA',
    pantalla: 'campanas-plantillas',
    permiso: 'campana:administrar',
    permisoVer: 'campana:leer',
    titulo: 'Confirmación al agendar la asesoría',
    ayuda: 'Al quedar agendada una cita de asesoría, el cliente recibe por WhatsApp el día, la hora y la dirección.',
    confirmar: {
      encender: 'Desde ahora, cada cliente con una cita de asesoría nueva recibe por WhatsApp la confirmación con el día, la hora y la dirección.',
      apagar: 'Los clientes dejan de recibir la confirmación al agendar. Las citas y lo ya enviado se conservan.',
    },
  },
  {
    clave: 'recordatorio_cita',
    variable: 'CRM_RECORDATORIO_CITA',
    pantalla: 'campanas-plantillas',
    permiso: 'campana:administrar',
    permisoVer: 'campana:leer',
    titulo: 'Recordatorios de la asesoría',
    ayuda: 'El cliente recibe tres recordatorios (48 h, 24 h y 3 h antes) con los botones «Confirmo» y «Necesito cambiarla».',
    confirmar: {
      encender: 'Desde ahora, los clientes con cita de asesoría reciben los recordatorios por WhatsApp, nunca antes de las 7:00 a. m.',
      apagar: 'Los clientes dejan de recibir recordatorios. Lo que ya respondieron y las citas se conservan.',
    },
  },
  {
    clave: 'confirmacion_profesional',
    variable: 'CRM_CONFIRMACION_PROFESIONAL',
    pantalla: 'campanas-plantillas',
    permiso: 'campana:administrar',
    permisoVer: 'campana:leer',
    titulo: 'Pedir al profesional que confirme su agenda',
    ayuda: 'El profesional recibe por WhatsApp las citas que le agendaron, para confirmarlas.',
    confirmar: {
      encender: 'Desde ahora, cada profesional con celular registrado recibe por WhatsApp sus citas nuevas para confirmarlas.',
      apagar: 'Los profesionales dejan de recibir el aviso. Las citas y lo ya confirmado se conservan.',
    },
    parametros: [
      {
        clave: 'plantilla',
        variable: 'CRM_PLANTILLA_CONFIRMACION_PROFESIONAL',
        tipo: 'texto',
        titulo: 'Plantilla del aviso',
        ayuda: 'El nombre de la plantilla aprobada, tal como aparece arriba en «Plantillas de WhatsApp».',
        min: 0,
        max: 512,
        porDefecto: 0,
        unidad: '',
        patron: '^[a-z0-9_]{1,512}$',
      },
    ],
  },

  //****  Campañas › Cargar base  ****//
  {
    clave: 'carga_base',
    variable: 'CRM_CARGA_BASE',
    pantalla: 'campanas-cargar-base',
    permiso: 'campana:administrar',
    permisoVer: 'campana:leer',
    titulo: 'Cargar bases a Chatwoot',
    ayuda: 'Una lista de contactos (Excel o CSV) queda en Chatwoot con su etiqueta, lista para una campaña. No le escribe a nadie.',
  },

  //****  Agenda › Lo que agenda la IA  ****//
  {
    clave: 'agenda_ia_cita_agendada',
    variable: 'CRM_AGENDA_IA_CITA_AGENDADA',
    pantalla: 'agenda-ia',
    permiso: 'agenda-ia:administrar',
    permisoVer: 'agenda-ia:ver',
    titulo: 'Marcar «cita-agendada» en Chatwoot',
    ayuda: 'Cuando la IA deja una cita confirmada, la conversación recibe la etiqueta «cita-agendada».',
  },
  {
    clave: 'agenda_ia_llenar_ficha',
    variable: 'CRM_AGENDA_IA_LLENAR_FICHA',
    pantalla: 'agenda-ia',
    permiso: 'agenda-ia:administrar',
    permisoVer: 'agenda-ia:ver',
    titulo: 'Llenar los datos de la persona al confirmar',
    ayuda: 'Cuando la IA deja una cita confirmada, el CRM llena con la conversación los datos que faltan de la persona.',
    confirmar: {
      encender: 'Con cada cita que confirme la IA, los mensajes de esa conversación se envían al proveedor de IA autorizado para llenar los datos que faltan.',
      apagar: 'Los datos dejan de llenarse solos al confirmar. Lo ya guardado se conserva.',
    },
  },

  //****  Seguimiento (protocolos)  ****//
  {
    clave: 'protocolos_automaticos',
    variable: 'CRM_P4_AUTOMATICO',
    pantalla: 'seguimiento',
    permiso: 'protocolo:configurar',
    permisoVer: 'protocolo:leer',
    titulo: 'Abrir los seguimientos solos',
    ayuda: 'Al marcar como hecho un servicio de una orden se abre su protocolo de seguimiento, y cada hora se revisa qué toca.',
    confirmar: {
      encender: 'Desde ahora, cada servicio marcado como hecho abre su seguimiento solo, y cada hora se revisa a quién hay que escribirle o llamar.',
      apagar: 'Los seguimientos dejan de abrirse y revisarse solos; se pueden abrir a mano. Los ya abiertos y su historial se conservan.',
    },
  },

  //****  Documentos › Configuración  ****//
  {
    clave: 'alarmas_documentos',
    variable: 'CRM_ALARMAS_DOCUMENTALES',
    pantalla: 'documentos',
    permiso: 'documento:administrar',
    permisoVer: 'documento:leer',
    titulo: 'Avisar de los documentos por vencer',
    ayuda: 'Cada mañana el CRM avisa a los responsables de los documentos que están por vencer o ya vencieron.',
  },

  //****  Conexiones › Anuncios (Facebook e Instagram)  ****//
  {
    clave: 'atribucion_anuncios',
    variable: 'CRM_ATRIBUCION_ANUNCIOS',
    pantalla: 'conexiones-meta',
    permiso: 'conexiones:administrar',
    titulo: 'Guardar de qué anuncio llegó cada lead',
    ayuda: 'Cuando alguien escribe desde un anuncio de Facebook o Instagram, su ficha guarda cuál fue, para medir qué anuncio trae clientes.',
  },

  //****  Inteligencia artificial  ****//
  {
    clave: 'ia_seguimiento',
    variable: 'AGENTE_SEGUIMIENTO',
    pantalla: 'ia',
    permiso: 'ia:gestionar',
    titulo: 'La IA escribe a quien dejó de responder',
    ayuda: 'Si el cliente no contesta la última respuesta de la IA, la IA le escribe una vez, en horario de chat, con el texto de «Comportamiento».',
    modos: { sombra: 'En prueba desde el servidor: anota a quién le escribiría, sin escribirle.' },
    delAgente: true,
    confirmar: {
      encender: 'Desde ahora, la IA le escribe una vez a cada cliente que dejó de responder, en horario de chat.',
      apagar: 'La IA deja de escribir a quien no responde. Las conversaciones se conservan.',
    },
  },
  {
    clave: 'ia_seguimiento_agenda',
    variable: 'AGENTE_SEGUIMIENTO_AGENDA',
    pantalla: 'ia',
    permiso: 'ia:gestionar',
    titulo: 'La IA retoma una cita que quedó a medias',
    ayuda: 'Si el cliente dejó de responder mientras agendaba (horarios, datos o resumen), la IA le escribe una vez para retomarla.',
    modos: { sombra: 'En prueba desde el servidor: anota a quién le escribiría, sin escribirle.' },
    delAgente: true,
    confirmar: {
      encender: 'Desde ahora, la IA le escribe una vez al cliente que dejó una cita a medias, como mucho una vez al día.',
      apagar: 'La IA deja de retomar las citas a medias. Lo que esperaba sigue a la vista de las asesoras.',
    },
  },
  {
    clave: 'ia_que_siga',
    variable: 'AGENTE_QUE_SIGA_LA_IA',
    pantalla: 'ia',
    permiso: 'ia:gestionar',
    titulo: 'Al devolver la conversación, la IA responde en el acto',
    ayuda: 'Cuando una asesora devuelve la conversación a la IA y lo último es del cliente, la IA le responde sin esperar a que vuelva a escribir.',
    delAgente: true,
    confirmar: {
      encender: 'Desde ahora, al devolver una conversación a la IA, la IA le responde al cliente en ese momento si su último mensaje quedó sin respuesta.',
      apagar: 'Al devolver una conversación, la IA espera a que el cliente vuelva a escribir.',
    },
  },
] as const satisfies readonly DefinicionInterruptor[];

export type ClaveInterruptor = (typeof CATALOGO_INTERRUPTORES)[number]['clave'];

export const CLAVES_INTERRUPTOR: readonly ClaveInterruptor[] = CATALOGO_INTERRUPTORES.map(i => i.clave);

/** La definición de un interruptor, o `null` si no existe. */
export function definicionInterruptor(clave: string): DefinicionInterruptor | null {
  return (CATALOGO_INTERRUPTORES as readonly DefinicionInterruptor[]).find(i => i.clave === clave) ?? null;
}

/** Lo que vale la variable del servidor, ya normalizado. `modo`: uno de los modos propios del interruptor. */
export type ServidorDelInterruptor =
  | { tipo: 'crm' }
  | { tipo: 'encendido' }
  | { tipo: 'apagado' }
  | { tipo: 'modo'; modo: string }
  | { tipo: 'desconocido' };

export function leerServidorInterruptor(crudo: string | undefined, modos?: Readonly<Record<string, string>>): ServidorDelInterruptor {
  const v = (crudo ?? '').trim().toLowerCase();
  if (v === '' || v === 'panel') return { tipo: 'crm' };
  if (v === 'encendido') return { tipo: 'encendido' };
  if (v === 'apagado') return { tipo: 'apagado' };
  if (modos && Object.prototype.hasOwnProperty.call(modos, v)) return { tipo: 'modo', modo: v };
  return { tipo: 'desconocido' };
}

export type OrigenDelInterruptor = 'crm' | 'freno' | 'modo';

export interface EstadoDelInterruptor {
  encendido: boolean;
  editable: boolean;
  origen: OrigenDelInterruptor;
  /** El modo propio del servidor, si lo hay (`simular`, `sombra`). */
  modo: string | null;
}

/** Si está encendido (pura). `crm`: lo que decidió el negocio, `null` si nunca lo tocó. */
export function resolverElInterruptor(servidor: ServidorDelInterruptor, crm: boolean | null): EstadoDelInterruptor {
  if (servidor.tipo === 'apagado' || servidor.tipo === 'desconocido') return { encendido: false, editable: false, origen: 'freno', modo: null };
  if (servidor.tipo === 'modo') return { encendido: false, editable: false, origen: 'modo', modo: servidor.modo };
  if (servidor.tipo === 'encendido') return { encendido: crm ?? true, editable: true, origen: 'crm', modo: null };
  return { encendido: crm ?? false, editable: true, origen: 'crm', modo: null };
}

/** Un texto: dentro de su largo y con su forma; si no, `null`. Pura. */
export function textoParametroValido(def: Pick<DefinicionParametroInterruptor, 'max' | 'patron'>, valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const t = valor.trim();
  if (t === '' || t.length > def.max) return null;
  return !def.patron || new RegExp(def.patron).test(t) ? t : null;
}

/** Una lista: cada frase de 2 a 80 caracteres, sin repetir, como mucho `max`; si no es una lista, `null`. Pura. */
export function listaParametroValida(def: Pick<DefinicionParametroInterruptor, 'max'>, valor: unknown): string[] | null {
  if (!Array.isArray(valor) || valor.length > def.max || valor.some(v => typeof v !== 'string')) return null;
  const salida: string[] = [];
  for (const v of valor as string[]) {
    const t = v.trim().replace(/\s+/g, ' ');
    if (t.length < 2 || t.length > 80) return null;
    if (!salida.includes(t)) salida.push(t);
  }
  return salida;
}

/** Un parámetro guardado o escrito en el servidor: entero dentro de sus límites; si no, `null`. Pura. */
export function parametroValido(def: Pick<DefinicionParametroInterruptor, 'min' | 'max'>, valor: unknown): number | null {
  const n = typeof valor === 'string' ? (valor.trim() === '' ? NaN : Number(valor.trim())) : typeof valor === 'number' ? valor : NaN;
  return Number.isInteger(n) && n >= def.min && n <= def.max ? n : null;
}

export interface ParametroInterruptorVista {
  clave: string;
  titulo: string;
  ayuda: string;
  tipo: 'numero' | 'texto' | 'lista';
  /** Número, texto (vacío: sin valor) o lista de frases. */
  valor: number | string | string[];
  min: number;
  max: number;
  unidad: string;
}

export interface InterruptorVista {
  clave: ClaveInterruptor;
  titulo: string;
  ayuda: string;
  encendido: boolean;
  /** `false`: el CRM no lo puede cambiar (freno o modo del servidor). */
  editable: boolean;
  origen: OrigenDelInterruptor;
  /** Por qué no se puede cambiar, o qué falta para que sirva, en palabras del negocio. */
  motivo: string | null;
  confirmar: { encender: string; apagar: string } | null;
  /** `false`: solo ajustes, sin conmutador. */
  conInterruptor: boolean;
  parametros: ParametroInterruptorVista[];
  cambiadoEn: string | null;
  cambiadoPor: string | null;
}

export interface CambiarInterruptorDelPanelEntrada {
  encendido?: boolean;
  parametros?: Record<string, number | string | string[]>;
}
