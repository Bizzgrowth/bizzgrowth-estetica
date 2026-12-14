// MODO=campanas del detector de desbordes.
//
// Las pantallas de Campañas, Cargar base a Chatwoot, Plantillas de WhatsApp, Promociones y Bajas con datos como los
// de producción (captura, 1440 px): el envío encendido, una campaña aprobada con su avance en espera y
// su medición, otra esperando revisión con avisos y motivos de exclusión, plantillas de cuerpo largo y con nombres sin
// espacios, cargas con nombres de archivo largos, bajas y promociones. Se sirven en el navegador (Playwright) para no
// depender de la versión de la API local ni escribir nada en la base. Son datos inventados.
//
// Los textos que da el servidor (motivos, fórmulas, ventana) salen de `textosServidor`: con TEXTOS=antes, los de
// producción (capturas «antes»); sin él, los de esta rama (los mismos de `backend/src`, copiados aquí).

const HOY = new Date();
const hace = (h) => new Date(HOY.getTime() - h * 3_600_000).toISOString();

export function textosServidor(variante) {
  if (variante === 'antes') {
    return {
      ventana: 'lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, hora del negocio; nunca domingos ni festivos',
      costo: '[VERIFICAR] tarifa de Meta',
      fueraDeVentana: 'Fuera de la ventana de envío: lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, hora del negocio; nunca domingos ni festivos.',
      presupuestoMotivo:
        'Sin alerta del 80 % ni pausa al 100 %: falta la tarifa por mensaje (CRM_ENVIO_CAMPANAS_COSTO_MENSAJE, vacía hasta tener la tarifa descargada de Meta) o el presupuesto del mes (CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES).',
      aviso:
        'Son mediciones de desempeño, no garantías de resultados. «EL PROVEEDOR no garantiza ventas, ingresos, número de leads, clientes, conversiones ni reducción de personal.» El cierre contable lo hace el negocio.',
      regla:
        'Atribución por último contacto y ventana: una respuesta, una cita nueva, una cita reagendada o un pago validado de una persona cuenta para la campaña del último mensaje de campaña que esa persona recibió antes del evento, si ocurrió dentro de los 30 días (propuesta, [PENDIENTE CLIENTE]) siguientes a ese mensaje. Un evento cuenta para una sola campaña. Es coincidencia en el tiempo, no prueba de que la campaña lo causara.',
      formulaReactivacion:
        'Tasa de reactivación = destinatarios que respondieron por WhatsApp o agendaron (cita nueva o reagendada) dentro de la ventana ÷ mensajes enviados × 100.',
      formulaReagendadas:
        'Citas reagendadas = citas de los destinatarios que cambiaron de hora o volvieron a «propuesta» dentro de la ventana (aviso «cita reagendada» de la agenda, migración 045). Cada cita cuenta una vez.',
      formulaIngreso:
        'Ingreso atribuido = suma de los pagos validados por una persona (estado «validado_humano») de los destinatarios, registrados dentro de la ventana, en COP. No cuentan los pagos iniciados, pendientes, rechazados ni reintegrados, ni las órdenes sin pago.',
      formulaCosto:
        'Costo de la campaña = mensajes tomados para envío × tarifa por mensaje configurada (CRM_ENVIO_CAMPANAS_COSTO_MENSAJE). Se cuentan los tomados y no solo los enviados, como el presupuesto del mes: ante la duda, más.',
      estimacion:
        'ESTIMACIÓN: la tarifa es la que se configuró; la de Meta por mercado y categoría no está descargada en el repositorio [VERIFICAR]. Meta cobra «per message we deliver».',
      formulaRoi: 'ROI = (ingreso atribuido − costo de la campaña) ÷ costo de la campaña × 100.',
      sinEnvios: 'Sin dato: la campaña no ha enviado ningún mensaje (el envío de campañas está apagado o aún no ha salido nada).',
      entrega: 'Sin dato: el CRM sabe que Chatwoot aceptó el mensaje, no que Meta lo entregó (falta conciliar con el estado de entrega).',
      costoSinTarifa: 'Sin dato: falta la tarifa por mensaje (CRM_ENVIO_CAMPANAS_COSTO_MENSAJE), vacía hasta tener la tarifa de Meta descargada.',
    };
  }
  return {
    ventana: 'lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, hora del negocio; nunca domingos ni festivos',
    costo: 'Según la tarifa de Meta',
    fueraDeVentana: 'Fuera del horario de envío: lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, hora del negocio; nunca domingos ni festivos.',
    presupuestoMotivo:
      'Aún no hay presupuesto mensual de campañas: falta cargar la tarifa por mensaje de Meta y el tope del mes. Por eso no hay aviso al 80 % ni pausa al 100 %.',
    aviso: 'Son mediciones del desempeño, no garantías de resultados: muestran lo que pasó después de la campaña, no prueban que la campaña lo causara. Las cuentas finales las hace el negocio.',
    regla:
      'Cuenta lo que hizo cada persona (responder, agendar, mover su cita o pagar) en los 30 días siguientes a su último mensaje de campaña (plazo propuesto; el negocio puede cambiarlo). Cada cosa cuenta para una sola campaña.',
    formulaReactivacion: 'Personas que respondieron o agendaron en esos días ÷ mensajes enviados.',
    formulaReagendadas: 'Citas de estas personas que cambiaron de hora o se volvieron a proponer en esos días. Cada cita cuenta una vez.',
    formulaIngreso: 'Pagos de estas personas en esos días que alguien del equipo validó, en pesos. No cuentan los pagos sin validar, rechazados ni devueltos.',
    formulaCosto: 'Mensajes que salieron o están saliendo × tarifa por mensaje.',
    estimacion: 'Es un cálculo aproximado con la tarifa cargada en el CRM, que puede no ser exactamente la que cobra Meta.',
    formulaRoi: 'Rentabilidad = (ingreso − costo) ÷ costo.',
    sinEnvios: 'Sin dato: esta campaña aún no ha enviado mensajes.',
    entrega: 'Sin dato: sabemos que el mensaje salió, no si le llegó a la persona.',
    costoSinTarifa: 'Sin dato: aún no está cargada la tarifa por mensaje de Meta.',
  };
}

const LARGO_SIN_ESPACIOS = 'dd_reactivacion_asesoria_sin_costo_gran-venta_noviembre_2026_v3';
const CUERPO_LARGO =
  'Hola {{1}}, te escribimos de Negocio Ejemplo. Este mes tenemos la asesoría sin costo y un 30 % en ' +
  'tratamientos premium seleccionados (servicio avanzadoes, consultoría y plan anual) hasta el 30 de noviembre o hasta ' +
  'agotar cupos. Si quieres agendar, respóndenos por aquí y te mostramos los horarios disponibles. Si no quieres recibir ' +
  'más mensajes como este, responde BAJA y no te volvemos a escribir.';

export function fixturasCampanas(variante) {
  const t = textosServidor(variante);
  const estado = {
    estado: 'encendido',
    encendido: true,
    configurado: true,
    motivo: null,
    variable: 'CRM_ENVIO_CAMPANAS',
    bandeja: '6',
    topeDiario: 100000,
    lote: 10,
    porMinuto: 1200,
    enParalelo: 16,
    frenoIa: 150,
    ventana: t.ventana,
    costo: t.costo,
    avisos: [],
    proveedor: 'chatwoot',
    fueraDeVentana: t.fueraDeVentana,
    presupuesto: { costoMensaje: null, presupuestoMes: null, moneda: null, activo: false, motivo: t.presupuestoMotivo },
  };
  const presupuesto = {
    activo: false,
    motivo: t.presupuestoMotivo,
    moneda: null,
    costoMensaje: null,
    presupuestoMes: null,
    mes: '2026-11',
    mensajesMes: 0,
    consumo: null,
    porcentaje: null,
    alerta: null,
    agotado: false,
    restantes: null,
    alertasRegistradas: [],
  };
  const bajas = {
    activas: 2,
    items: [
      {
        id: 'b-1',
        regla: 'mensaje-baja',
        escritoEn: hace(30),
        registradaEn: hace(30),
        conversacion: '3812',
        levantada: null,
        personas: [{ tipo: 'lead', id: 'l-1', nombre: 'María de los Ángeles Fernández-Valderrama' }],
      },
      { id: 'b-2', regla: 'no-me-escriban', escritoEn: hace(52), registradaEn: hace(52), conversacion: '3790', levantada: null, personas: [] },
    ],
    lecturaActiva: true,
    lista: {
      mensajes: ['baja', 'stop', 'no más mensajes', 'darme de baja'],
      reglas: [{ id: 'no-me-escriban', descripcion: '«no me escriban más» o «no me manden más mensajes»' }],
      frases: [],
      excepciones: [],
    },
    avisos: [],
  };
  const campanaAprobada = {
    id: 'c-1',
    nombre: 'Prueba autorización ',
    segmento: 'lista',
    mensaje:
      'Hola {{1}}, te escribimos de Negocio Ejemplo.\n\n¿Nos autorizas a enviarte por este WhatsApp novedades y promociones del negocio? Es voluntario: si no aceptas, tu atención sigue igual.\n\nSi aceptas y luego cambias de opinión, responde BAJA cuando quieras y dejamos de enviártelas.',
    estado: 'aprobada',
    creadaPor: 'Prueba · Supervisión',
    creadaEn: hace(8),
    aprobadaPor: 'Prueba · Gestión del negocio',
    aprobadaEn: hace(7),
    motivoRechazo: null,
    destinatarios: 1,
    excluidosPorControl: 0,
    enviadaEn: null,
    segmentoGuardado: { id: 's-1', nombre: 'Prueba (línea 300 propia)' },
    plantilla: { id: 'p-1', nombre: 'dd_autorizacion_novedades_v1', categoria: 'marketing', categoriaMeta: 'marketing', estado: 'aprobada' },
    excluidos: 0,
    excluidosPorMotivo: [],
    exclusionEtapasPropia: false,
  };
  const campanaRevision = {
    id: 'c-2',
    nombre: 'Gran Venta noviembre · asesoría sin costo y 30 % en premium seleccionados',
    segmento: 'lista',
    mensaje: CUERPO_LARGO,
    estado: 'en_revision',
    creadaPor: 'Lina María Restrepo Villavicencio · Supervisión',
    creadaEn: hace(3),
    aprobadaPor: null,
    aprobadaEn: null,
    motivoRechazo: null,
    destinatarios: 1834,
    excluidosPorControl: 12,
    enviadaEn: null,
    segmentoGuardado: { id: 's-2', nombre: 'base_gran-venta_noviembre_2026_exportada-del-sistema.xlsx' },
    plantilla: { id: 'p-2', nombre: LARGO_SIN_ESPACIOS, categoria: 'marketing', categoriaMeta: 'marketing', estado: 'aprobada' },
    excluidos: 412,
    excluidosPorMotivo: [
      { clave: 'sinAutorizacionComercial', motivo: 'Sin autorización comercial', total: 301 },
      { clave: 'noContactar', motivo: 'Pidió no recibir mensajes', total: 2 },
      { clave: 'sinResponder', motivo: 'Espera respuesta', total: 97 },
      { clave: 'control', motivo: 'Control pendiente', total: 12 },
    ],
    exclusionEtapasPropia: false,
    avisos: [{ tipo: 'especializado', regla: 'promesa', fragmento: 'resultados garantizados', texto: 'Este texto menciona «resultados garantizados». Revísalo antes de aprobar: los mensajes de campaña no deberían prometer resultados.' }],
  };
  const campanaEnviada = {
    ...campanaAprobada,
    id: 'c-3',
    nombre: 'Reactivación de asesorías de octubre',
    estado: 'enviada',
    destinatarios: 842,
    enviadaEn: hace(200),
    segmentoGuardado: null,
    segmento: 'valorado_sin_servicio',
  };
  const detalle = (id) =>
    id === 'c-1'
      ? {
          campanaId: 'c-1', estadoCampana: 'aprobada', pendientes: 1, enTransito: 0, enviados: 0, fallidos: 0, excluidos: 0, hoy: 0,
          topeDiario: 100000, restantesHoy: 100000, fallidosPorMotivo: [], ultimoEnvioEn: null, detenida: null,
          automatico: { desde: hace(6), por: 'Prueba · Gestión del negocio', terminadoEn: null, espera: t.fueraDeVentana, revisadoEn: hace(1) },
        }
      : {
          campanaId: id, estadoCampana: 'enviada', pendientes: 0, enTransito: 0, enviados: 815, fallidos: 9, excluidos: 18, hoy: 0,
          topeDiario: 100000, restantesHoy: 100000,
          fallidosPorMotivo: [{ motivo: 'El número no tiene WhatsApp o Meta no lo aceptó (131026: mensaje no entregable)', total: 9 }],
          ultimoEnvioEn: hace(190), detenida: null,
          automatico: { desde: hace(200), por: 'Prueba · Gestión del negocio', terminadoEn: hace(190), espera: null, revisadoEn: hace(190) },
        };
  const metrica = (id, enviados) => ({
    campanaId: id,
    nombre: id,
    estado: 'aprobada',
    publico: 'lista',
    ventana: { primerEnvio: enviados ? hace(200) : null, ultimoEnvio: enviados ? hace(190) : null, hasta: enviados ? new Date(HOY.getTime() + 20 * 86_400_000).toISOString() : null, abierta: Boolean(enviados) },
    enviados,
    entregados: { valor: null, motivo: t.entrega },
    respuestas: { valor: enviados ? 214 : null, motivo: enviados ? null : t.sinEnvios },
    agendaron: enviados ? 37 : 0,
    reactivacion: { valor: enviados ? 27.1 : null, reactivados: enviados ? 228 : null, motivo: enviados ? null : t.sinEnvios, cotaInferior: null, formula: t.formulaReactivacion },
    citasReagendadas: { valor: enviados ? 6 : 0, formula: t.formulaReagendadas },
    ingreso: { valorCop: enviados ? 18_400_000 : 0, pagos: enviados ? 11 : 0, formula: t.formulaIngreso },
    costo: { millonesimas: null, texto: null, moneda: null, mensajes: enviados, motivo: t.costoSinTarifa, formula: t.formulaCosto, estimacion: t.estimacion },
    roi: { valor: null, motivo: enviados ? t.costoSinTarifa : t.sinEnvios, formula: t.formulaRoi },
  });
  const plantilla = (id, nombre, cuerpo, estado, extra = {}) => ({
    id, nombre, categoria: 'marketing', categoriaMeta: 'marketing', idioma: 'es', cuerpo, ejemplos: ['Mariana'], descripcion: null,
    estado, estadoMeta: estado === 'aprobada' ? 'APPROVED' : null, motivoMeta: null, metaId: estado === 'aprobada' ? '1234567890' : null,
    enviadaEn: null, sincronizadaEn: hace(2), creadaPor: 'Lina María Restrepo Villavicencio', creadaEn: hace(300), esEjemplo: false,
    costo: t.costo, origen: 'bandeja', activa: true, motivo: null, variable: 'MEJORAS_PLANTILLAS_META', ...extra,
  });
  const plantillas = {
    items: [
      plantilla('p-1', 'dd_autorizacion_novedades_v1', campanaAprobada.mensaje, 'aprobada'),
      plantilla('p-2', LARGO_SIN_ESPACIOS, CUERPO_LARGO, 'aprobada'),
      plantilla('p-3', 'dd_recordatorio_control_postventa_borrador', 'Hola {{1}}, ¿cómo sigues después de tu servicio? Recuerda que tu control es esta semana.', 'borrador', { origen: 'crm' }),
    ],
    meta: { encendido: true, configurado: true, motivo: null, variable: 'MEJORAS_PLANTILLAS_META' },
    bandejas: { campanas: '6', lectura: ['6', '4'] },
  };
  const opcionesCarga = {
    configurada: true,
    motivo: null,
    lineas: [
      { bandeja: '6', nombre: 'WhatsApp 3001110002', porDefecto: true },
      { bandeja: '4', nombre: 'WhatsApp principal del negocio (línea de atención y agendamiento)', porDefecto: false },
    ],
    maximoFilas: 10000,
    maximoTextoCampana: 4000,
    porMinuto: 120,
    conFotoChatwoot: true,
  };
  const cifras = (total, hechas) => ({
    total, pendientes: total - hechas, hechas, fallidas: 3, contactosCreados: hechas - 40, chatsCreados: hechas - 120, chatsExistentes: 120, notas: hechas, notasRepetidas: 4, leadsCreados: 80,
  });
  const cargas = {
    items: [
      {
        id: 'cb-1', nombre: 'base_gran-venta_noviembre_2026_exportada-del-sistema.xlsx', etiqueta: 'base-gran-venta-noviembre-2026-exportada-del-sistema',
        bandeja: '6', modo: 'cerradas', campana: { nombre: 'Gran Venta noviembre', fecha: '2026-11-18', texto: CUERPO_LARGO }, estado: 'en_curso',
        espera: 'Fuera del horario de carga: sigue mañana a las 7:00.', cifras: cifras(4823, 2391), ritmo: 120, creadaPor: 'Prueba · Supervisión', creadaEn: hace(5), terminadaEn: null,
      },
      {
        id: 'cb-2', nombre: 'Asesorías octubre', etiqueta: 'base-asesorías-octubre', bandeja: '4', modo: 'abiertas', campana: null, estado: 'terminada',
        espera: null, cifras: cifras(312, 312), ritmo: null, creadaPor: 'Prueba · Gestión del negocio', creadaEn: hace(90), terminadaEn: hace(88),
      },
    ],
  };
  const yaGestionado = {
    interruptor: 'encendido',
    variable: 'CRM_EXCLUSION_YA_GESTIONADO',
    vigentes: 2,
    revertidas: 0,
    items: [
      { id: 'y-1', tipo: 'lead', personaId: 'l-9', nombre: 'Paula Andrea Montenegro Villavicencio', origen: 'manual', evento: 'marcado', eventoEn: hace(20), estado: 'vigente', justificacion: 'Ya agendó por teléfono con la asesora y no quiere más mensajes por ahora.', marcadaPor: 'Lina María Restrepo Villavicencio', marcadaEn: hace(20), revertida: null },
    ],
    siguienteCursor: null,
    exportaciones: [],
  };
  const hoyIso = HOY.toISOString().slice(0, 10);
  const enDias = (d) => new Date(HOY.getTime() + d * 86_400_000).toISOString().slice(0, 10);
  const promo = (id, servicio, descripcion, estado, extra = {}) => ({
    id, servicioId: `pr-${id}`, servicio, servicioActivo: true, inicio: enDias(-5), fin: enDias(11), descripcion,
    habilitada: estado !== 'apagada', estado, laConoceElAsistente: estado === 'vigente', actualizadoEn: hace(10), conCodigo: false, codigoEnDescripcion: false, ...extra,
  });
  const promociones = {
    hoy: hoyIso,
    items: [
      promo('1', 'Servicio avanzado de colágeno con ácido poliláctico (tres sesiones)', 'Asesoría sin costo y 30 % de descuento en la segunda y tercera sesión. Válido para clientes nuevas y antiguas; no acumulable con otras promociones; cupos limitados por semana.', 'vigente'),
      promo('2', 'Consultoría estratégica (tercio superior)', '$1.700.000 (su valor es $2.300.000). Incluye control a los 15 días.', 'vigente', { conCodigo: true }),
      promo('3', 'Servicio básico profunda', 'Gran Venta: 2x1 en servicio básico.', 'programada', { inicio: enDias(3), fin: enDias(10), laConoceElAsistente: false }),
    ],
  };
  const opcionesSegmentacion = {
    temperaturas: ['frio', 'tibio', 'caliente'],
    origenes: ['whatsapp', 'meta_ads', 'organico'],
    servicios: [{ id: 'pr-1', nombre: 'Servicio avanzado de colágeno con ácido poliláctico', categoria: 'premium' }],
    categorias: ['premium'],
    pipelines: [],
    etiquetas: [],
    etiquetasDisponibles: false,
  };

  return {
    campanas: { items: [campanaRevision, campanaAprobada, campanaEnviada], total: 3 },
    estado,
    presupuesto,
    bajas,
    detalle,
    metricas: {
      aviso: t.aviso,
      regla: t.regla,
      ventanaDias: 30,
      ventanaPropuesta: true,
      respuestasRegistradas: true,
      avisos: [],
      generadoEn: HOY.toISOString(),
      items: [metrica('c-1', 0), metrica('c-3', 815)],
    },
    plantillas,
    opcionesCarga,
    cargas,
    yaGestionado,
    promociones,
    opcionesSegmentacion,
  };
}

/** La respuesta para una ruta GET de la API, o `undefined` si esta ruta no es de estas pantallas. */
export function respuestaCampanas(ruta, variante) {
  const f = fixturasCampanas(variante);
  const p = ruta.replace(/^.*\/api\//, '').replace(/\?.*$/, '');
  if (p === 'campanas') return f.campanas;
  if (p === 'envio-campanas/estado') return f.estado;
  if (p === 'envio-campanas/presupuesto') return f.presupuesto;
  if (p === 'envio-campanas/bajas') return f.bajas;
  const m = /^envio-campanas\/campanas\/([^/]+)$/.exec(p);
  if (m) return f.detalle(decodeURIComponent(m[1]));
  if (p === 'metricas-campanas') return f.metricas;
  if (p === 'plantillas-whatsapp') return f.plantillas;
  if (p === 'carga-base/opciones') return f.opcionesCarga;
  if (p === 'carga-base') return f.cargas;
  if (p === 'exclusiones/ya-gestionado') return f.yaGestionado;
  if (p === 'exclusiones/ya-gestionado/candidatos') return { items: [] };
  if (p === 'promociones') return f.promociones;
  if (p === 'promociones/configuracion') return { ...f.promociones, servicios: [{ id: 'pr-1', nombre: 'Servicio avanzado de colágeno con ácido poliláctico (tres sesiones)' }] };
  if (p === 'segmentacion-campanas/opciones') return f.opcionesSegmentacion;
  if (p === 'segmentacion-campanas/segmentos') return { items: [] };
  if (p === 'segmentacion-campanas/leads') return { items: [], limite: 50 };
  if (/^segmentacion-campanas\/campanas\/[^/]+\/etapas-excluidas$/.test(p)) return { propia: false, etapas: [] };
  return undefined;
}

/** Permisos que la API local (más antigua) no da todavía y estas pantallas necesitan. */
export const PERMISOS_CAMPANAS = ['campana:leer', 'campana:administrar', 'campana:enviar', 'promociones:ver', 'promociones:administrar'];
