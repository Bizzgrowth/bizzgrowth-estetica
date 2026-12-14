#!/usr/bin/env node
// Datos de demostración para un Bizzgrowth CRM recién instalado.
//
// Llena una instancia en marcha con un negocio ficticio ("Estudio Demo", de servicios) para que el panel se vea vivo
// en capturas y en clase: servicios, leads repartidos por el pipeline, clientes, citas de esta semana y la próxima,
// promociones y una campaña en borrador. Usa SOLO la API pública (login y token Bearer). No manda mensajes de
// WhatsApp ni envía ni aprueba campañas.
//
// Uso:
//   CRM_CONTRASENA='...' node scripts/datos-demo.mjs [URL]
//
// Variables (o argumento posicional para la URL):
//   CRM_URL         por defecto http://localhost:4000
//   CRM_EMAIL       por defecto SEED_OWNER_EMAIL del .env, o owner@crm.local
//   CRM_CUENTA_ID   el negocio donde cargar (si el usuario es de plataforma); por defecto el primero activo
//   CRM_CONTRASENA  obligatoria; si falta se lee SEED_OWNER_PASSWORD del .env del directorio actual
//
// Es seguro repetirlo: si ya están los servicios DEMO01…DEMO08 no hace nada. Todo lo inventado lleva teléfonos
// +57390000xxxx y correos @ejemplo.test, y las notas marcadas "(demo)".

import { readFileSync } from 'node:fs';

function leerEnv() {
  try {
    const salida = {};
    for (const linea of readFileSync('.env', 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
      if (m) salida[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
    return salida;
  } catch {
    return {};
  }
}

const env = leerEnv();
const URL_BASE = (process.argv[2] ?? process.env.CRM_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
const EMAIL = process.env.CRM_EMAIL ?? env.SEED_OWNER_EMAIL ?? 'owner@crm.local';
const CONTRASENA = process.env.CRM_CONTRASENA ?? env.SEED_OWNER_PASSWORD;
if (!CONTRASENA) {
  console.error('Falta la contraseña: define CRM_CONTRASENA o SEED_OWNER_PASSWORD en el .env del directorio actual.');
  process.exit(2);
}

let token = '';
let cuentaId = '';
let fallos = 0;

async function api(metodo, ruta, cuerpo) {
  const respuesta = await fetch(`${URL_BASE}/api${ruta}`, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cuentaId ? { 'x-cuenta-id': cuentaId } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await respuesta.text();
  let datos = null;
  try {
    datos = texto ? JSON.parse(texto) : null;
  } catch {
    datos = texto;
  }
  if (!respuesta.ok) {
    const error = new Error(`${metodo} ${ruta} -> ${respuesta.status} ${typeof datos === 'string' ? datos : JSON.stringify(datos)}`.slice(0, 400));
    error.estado = respuesta.status;
    throw error;
  }
  return datos;
}

/** Un paso que no debe tumbar a los demás: se anota y se sigue. */
async function intentar(que, fn) {
  try {
    return await fn();
  } catch (e) {
    fallos += 1;
    console.warn(`  ! ${que}: ${e.message}`);
    return null;
  }
}

const lista = (r) => (Array.isArray(r) ? r : (r?.items ?? r?.datos ?? []));

// ---------- fechas (hora de Bogotá, UTC-5 todo el año) ----------
const pad = (n) => String(n).padStart(2, '0');
function diaHabil(semana, diaSemana, hora, minuto = 0) {
  // semana 0 = esta, 1 = la próxima; diaSemana 1 = lunes … 5 = viernes.
  const ahoraBogota = new Date(Date.now() - 5 * 3600_000);
  const hoy = ahoraBogota.getUTCDay() || 7; // 1..7
  const d = new Date(Date.UTC(ahoraBogota.getUTCFullYear(), ahoraBogota.getUTCMonth(), ahoraBogota.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - (hoy - 1) + semana * 7 + (diaSemana - 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hora)}:${pad(minuto)}:00-05:00`;
}
const fechaCorta = (dias) => {
  const d = new Date(Date.now() - 5 * 3600_000 + dias * 86400_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const mas = (iso, minutos) => {
  const d = new Date(new Date(iso).getTime() + minutos * 60_000);
  return d.toISOString();
};

// ---------- datos inventados ----------
const SERVICIOS = [
  ['DEMO01', 'Asesoría inicial', 'Asesorías', 'Una primera conversación de 45 minutos para entender tu negocio, tus metas y por dónde conviene empezar.', 80000, true],
  ['DEMO02', 'Plan básico mensual', 'Planes', 'Acompañamiento mensual con una reunión de seguimiento, revisión de tus indicadores y recomendaciones por escrito.', 450000, false],
  ['DEMO03', 'Plan premium mensual', 'Planes', 'Acompañamiento completo: reuniones semanales, plan de contenidos, revisión de campañas y soporte prioritario por chat.', 1200000, false],
  ['DEMO04', 'Taller grupal', 'Formación', 'Taller práctico de media jornada para equipos pequeños, con ejercicios y plantillas para llevarte a casa.', 150000, false],
  ['DEMO05', 'Auditoría de marca', 'Consultoría', 'Revisión de tu identidad, tus mensajes y tus canales, con un informe de hallazgos y un plan de mejoras priorizado.', 650000, true],
  ['DEMO06', 'Sesión de seguimiento', 'Asesorías', 'Sesión de 30 minutos para revisar avances, resolver dudas y ajustar el plan acordado.', 60000, false],
  ['DEMO07', 'Curso de redes sociales', 'Formación', 'Curso en línea de cuatro semanas para planear, publicar y medir contenido en las redes que usa tu público.', 320000, false],
  ['DEMO08', 'Estrategia de lanzamiento', 'Consultoría', 'Diseñamos contigo el calendario, los mensajes y las piezas para lanzar un producto o servicio nuevo.', 900000, true],
];

// [nombre, teléfono, canal, notas, utmOrigen, utmCampana, posición en el pipeline (0 = primera etapa)]
const LEADS = [
  ['Valentina Rojas Mora', '3900000101', 'whatsapp', 'Pregunta por el plan básico para su tienda de ropa. (demo)', 'facebook', 'lanzamiento-primavera', 0],
  ['Camilo Herrera Díaz', '3900000102', 'instagram', 'Escribió por un anuncio; quiere conocer precios. (demo)', 'instagram', 'lanzamiento-primavera', 0],
  ['Daniela Ospina Vega', '3900000103', 'whatsapp', 'Interesada en el taller grupal para su equipo de cinco personas. (demo)', 'organico', null, 1],
  ['Sebastián Cárdenas Ruiz', '3900000104', 'facebook', 'Pidió información de la auditoría de marca. (demo)', 'facebook', 'auditorias-octubre', 1],
  ['Mariana Gutiérrez Peña', '3900000105', 'referido', 'Lo recomendó una clienta. Quiere asesoría inicial. (demo)', 'referido', null, 1],
  ['Julián Arango Salazar', '3900000106', 'whatsapp', 'Compara con otra agencia; pide una propuesta. (demo)', 'organico', null, 2],
  ['Paula Andrea Montoya', '3900000107', 'local', 'Pasó por la oficina y dejó sus datos. (demo)', 'organico', null, 2],
  ['Esteban Londoño Cruz', '3900000108', 'instagram', 'Quiere el curso de redes sociales para su emprendimiento. (demo)', 'instagram', 'curso-redes', 2],
  ['Natalia Bermúdez Soto', '3900000109', 'whatsapp', 'Pidió cotización del plan premium. (demo)', 'organico', null, 3],
  ['Andrés Felipe Ríos', '3900000110', 'facebook', 'Asesoría inicial hecha; evalúa el plan mensual. (demo)', 'facebook', 'lanzamiento-primavera', 3],
  ['Carolina Muñoz Pardo', '3900000111', 'referido', 'Va a decidir esta semana. (demo)', 'referido', null, 3],
  ['Mateo Villegas Torres', '3900000112', 'whatsapp', 'Dijo que lo piensa después de las fiestas. (demo)', 'organico', null, 4],
  ['Isabela Cortés Franco', '3900000113', 'instagram', 'Preguntó por el taller grupal y no volvió a responder. (demo)', 'instagram', null, 4],
  ['Santiago Pineda Lara', '3900000114', 'local', 'Llamó para preguntar por la estrategia de lanzamiento. (demo)', 'organico', null, 0],
  ['Laura Sofía Acosta', '3900000115', 'whatsapp', 'Quiere reunirse con alguien del equipo antes de decidir. (demo)', 'organico', null, 1],
];

// [nombres, primerApellido, segundoApellido, documento, teléfono, correo]
const CLIENTES = [
  ['Clara Fernanda', 'Castaño', 'Gil', '1090000001', '3900000201', 'clara.castano@ejemplo.test'],
  ['Ricardo', 'Mejía', 'Orozco', '1090000002', '3900000202', 'ricardo.mejia@ejemplo.test'],
  ['Alejandra', 'Navarro', 'Prieto', '1090000003', '3900000203', 'alejandra.navarro@ejemplo.test'],
  ['Felipe', 'Quintero', 'Beltrán', '1090000004', '3900000204', 'felipe.quintero@ejemplo.test'],
  ['Catalina', 'Duarte', 'Salgado', '1090000005', '3900000205', 'catalina.duarte@ejemplo.test'],
  ['Oscar', 'Zapata', 'Henao', '1090000006', '3900000206', 'oscar.zapata@ejemplo.test'],
  ['Juliana', 'Escobar', 'Marín', '1090000007', '3900000207', 'juliana.escobar@ejemplo.test'],
  ['Tomás', 'Valencia', 'Restrepo', '1090000008', '3900000208', 'tomas.valencia@ejemplo.test'],
  ['Sara', 'Patiño', 'Giraldo', '1090000009', '3900000209', 'sara.patino@ejemplo.test'],
  ['Diego Armando', 'Lozano', 'Cuesta', '1090000010', '3900000210', 'diego.lozano@ejemplo.test'],
];

// [semana, díaSemana, hora, minutos de duración, índice de cliente, profesional, tipo, motivo, estado final]
const CITAS = [
  [0, 1, 9, 45, 0, 0, 'asesoria', 'Asesoría inicial', 'confirmada_local'],
  [0, 1, 11, 30, 1, 1, 'control', 'Sesión de seguimiento', 'confirmada_local'],
  [0, 2, 10, 45, 2, 0, 'asesoria', 'Auditoría de marca: presentación de hallazgos', 'propuesta'],
  [0, 3, 9, 60, 3, 1, 'asesoria', 'Taller grupal con el equipo comercial', 'confirmada_local'],
  [0, 4, 15, 30, 4, 0, 'control', 'Sesión de seguimiento', 'propuesta'],
  [0, 5, 10, 45, 5, 1, 'asesoria', 'Asesoría inicial', 'propuesta'],
  [1, 1, 9, 45, 6, 0, 'asesoria', 'Estrategia de lanzamiento: primera reunión', 'confirmada_local'],
  [1, 2, 14, 30, 7, 1, 'control', 'Sesión de seguimiento del plan mensual', 'propuesta'],
  [1, 3, 11, 45, 8, 0, 'asesoria', 'Asesoría inicial', 'propuesta'],
  [1, 4, 16, 30, 9, 1, 'control', 'Revisión de campañas del plan premium', 'confirmada_local'],
];

const PROFESIONALES = [
  ['Marcela Restrepo (demo)', '#3B82C4'],
  ['Javier Ortiz (demo)', '#B7791F'],
];

// ---------- ejecución ----------
console.log(`Conectando con ${URL_BASE} como ${EMAIL}…`);
const sesion = await api('POST', '/sesion', { email: EMAIL, contrasena: CONTRASENA });
token = sesion?.accessToken;
if (!token) {
  console.error(`El login no devolvió accessToken (¿MFA activa o cambio de contraseña pendiente?): ${JSON.stringify(sesion).slice(0, 200)}`);
  process.exit(1);
}

// El owner de plataforma no pertenece a un negocio: hay que decir en cuál se trabaja (cabecera x-cuenta-id).
cuentaId = sesion.usuario?.cuentaId ?? process.env.CRM_CUENTA_ID ?? '';
if (!cuentaId) {
  const cuentas = lista(await api('GET', '/cuentas')).filter((c) => c.estado === 'activa');
  if (cuentas.length === 0) {
    console.error('No hay ningún negocio activo donde cargar los datos.');
    process.exit(1);
  }
  cuentaId = cuentas[0].id;
  console.log(`Negocio: ${cuentas[0].nombre}${cuentas.length > 1 ? ' (hay más; usa CRM_CUENTA_ID para elegir otro)' : ''}`);
}

const existentes = lista(await api('GET', '/servicios/catalogo'));
if (existentes.some((s) => /^DEMO\d+$/.test(s.codigo ?? ''))) {
  console.log('Ya hay datos de demostración (servicios DEMO01…). No se crea nada.');
  process.exit(0);
}

// Servicios
console.log('Servicios…');
const servicios = [];
for (const [codigo, nombre, categoria, descripcionPublica, precioReferenciaCop, requiereAsesoria] of SERVICIOS) {
  const s = await intentar(`servicio ${nombre}`, () =>
    api('POST', '/servicios', { codigo, nombre, categoria, descripcionPublica, precioReferenciaCop, requiereAsesoria, activo: true }),
  );
  if (s) servicios.push(s);
}
console.log(`  ${servicios.length} servicios`);

// Pipeline de leads: una instalación nueva no trae ninguno. Se crea uno sencillo si falta.
const PIPELINE_DEMO = {
  nombre: 'Embudo de ventas',
  descripcion: 'Del primer mensaje a la decisión.',
  equipo: 'contact_center',
  tipoPersona: 'lead',
  etapas: [
    { nombre: 'Nuevo contacto', color: '#3B82C4' },
    { nombre: 'En conversación', color: '#2C4B86' },
    { nombre: 'Propuesta enviada', color: '#5D7597' },
    { nombre: 'En decisión', color: '#B7791F' },
    { nombre: 'Perdido', color: '#6B7F99', resultado: 'perdido' },
  ],
};
let pipelines = lista((await intentar('pipelines', () => api('GET', '/pipeline-asesoras/pipelines'))) ?? []);
let pipelineLeads = pipelines.find((p) => p.tipoPersona === 'lead' && p.activo !== false);
if (!pipelineLeads) {
  pipelineLeads = await intentar('pipeline de leads', () => api('POST', '/pipeline-asesoras/pipelines', PIPELINE_DEMO));
}
const etapas = pipelineLeads?.etapas ?? [];

// Leads
console.log('Leads…');
let leadsCreados = 0;
const leadsConId = [];
for (const [nombre, telefono, canal, notas, utmOrigen, utmCampana, pos] of LEADS) {
  const lead = await intentar(`lead ${nombre}`, () =>
    api('POST', '/leads', { nombre, telefono, canal, notas, utmOrigen, ...(utmCampana ? { utmCampana } : {}) }),
  );
  if (!lead) continue;
  leadsCreados += 1;
  leadsConId.push(lead);
  if (pipelineLeads && etapas.length > 0) {
    const etapa = etapas[Math.min(pos, etapas.length - 1)];
    await intentar(`mover ${nombre}`, () =>
      api('POST', `/pipeline-asesoras/pipelines/${pipelineLeads.id}/mover`, { persona: { tipo: 'lead', id: lead.id }, etapaId: etapa.id }),
    );
  }
}
console.log(`  ${leadsCreados} leads repartidos en ${etapas.length} etapas`);
for (const [i, nota] of [
  [0, 'Se le envió el catálogo de servicios y quedó en responder el jueves.'],
  [5, 'Pidió propuesta por escrito. Se la mandamos el lunes.'],
  [8, 'Preguntó si el plan premium incluye talleres. Aclarado.'],
]) {
  if (leadsConId[i]) {
    await intentar('nota de lead', () => api('POST', `/leads/${leadsConId[i].id}/interacciones`, { tipo: 'llamada_saliente', resultado: 'contesto', nota }));
  }
}

// Clientes
console.log('Clientes…');
const clientes = [];
for (const [i, [nombres, primerApellido, segundoApellido, documento, telefono, email]] of CLIENTES.entries()) {
  const c = await intentar(`cliente ${nombres}`, () =>
    api('POST', '/clientes', {
      nombres,
      primerApellido,
      segundoApellido,
      tipoDocumento: 'CC',
      documento,
      telefono,
      email,
      canalOrigen: ['whatsapp', 'instagram', 'facebook', 'referido', 'local'][i % 5],
      notasComerciales: i % 3 === 0 ? 'Cliente del plan mensual. (demo)' : 'Cliente de demostración. (demo)',
    }),
  );
  clientes[i] = c;
}
console.log(`  ${clientes.filter(Boolean).length} clientes`);
if (clientes[0]) {
  await intentar('nota de cliente', () =>
    api('POST', `/clientes/${clientes[0].id}/interacciones`, { tipo: 'llamada_entrante', resultado: 'contesto', nota: 'Llamó para confirmar su reunión de la semana.' }),
  );
}

// Profesionales (se reutilizan los que ya existan)
console.log('Agenda…');
let profesionales = lista(await intentar('profesionales', () => api('GET', '/agenda/profesionales')) ?? []).filter((p) => p.activo !== false);
if (profesionales.length < 2) {
  for (const [nombre, color] of PROFESIONALES.slice(profesionales.length)) {
    const p = await intentar(`profesional ${nombre}`, () => api('POST', '/agenda/profesionales', { nombre, color }));
    if (p) {
      profesionales.push(p);
      const dias = [1, 2, 3, 4, 5].flatMap((diaSemana) => [
        { diaSemana, horaInicio: '08:00', horaFin: '12:00' },
        { diaSemana, horaInicio: '14:00', horaFin: '18:00' },
      ]);
      await intentar(`jornada de ${nombre}`, () => api('PUT', `/profesionales/${p.id}/jornada`, { dias }));
    }
  }
}
let citasCreadas = 0;
if (profesionales.length > 0) {
  for (const [semana, dia, hora, minutos, iCliente, iProf, tipo, motivo, estado] of CITAS) {
    const cliente = clientes[iCliente];
    const profesional = profesionales[iProf % profesionales.length];
    if (!cliente) continue;
    const inicio = diaHabil(semana, dia, hora);
    const cita = await intentar(`cita ${motivo}`, () =>
      api('POST', '/agenda/citas', { clienteId: cliente.id, profesionalId: profesional.id, tipo, motivo, inicio: mas(inicio, 0), fin: mas(inicio, minutos) }),
    );
    if (!cita) continue;
    citasCreadas += 1;
    if (estado !== 'propuesta') {
      await intentar(`confirmar cita`, () => api('POST', `/agenda/citas/${cita.id}/transicion`, { estado }));
    }
  }
}
console.log(`  ${citasCreadas} citas`);

// Promociones
console.log('Promociones…');
const porCodigo = (codigo) => servicios.find((s) => s.codigo === codigo);
let promos = 0;
const basico = porCodigo('DEMO02');
if (basico) {
  const p = await intentar('promoción plan básico', () =>
    api('POST', '/promociones', {
      alcance: 'servicio',
      servicioId: basico.id,
      servicioIds: [],
      categorias: [],
      publico: 'todos',
      mencion: 'si_pregunta',
      inicio: fechaCorta(-3),
      fin: fechaCorta(25),
      descripcion: 'El primer mes del plan básico mensual tiene 20 % de descuento para quien se inscriba este mes.',
      habilitada: true,
    }),
  );
  if (p) promos += 1;
}
const p2 = await intentar('promoción bienvenida', () =>
  api('POST', '/promociones', {
    alcance: 'categorias',
    servicioId: null,
    servicioIds: [],
    categorias: ['Formación'],
    publico: 'nuevos',
    mencion: 'puede_ofrecer',
    inicio: fechaCorta(0),
    fin: fechaCorta(45),
    descripcion: 'Las personas nuevas tienen 10 % de descuento en cualquier taller o curso de formación durante las próximas semanas.',
    habilitada: true,
  }),
);
if (p2) promos += 1;
console.log(`  ${promos} promociones`);

// Campaña: solo borrador. No se prepara, no se aprueba, no se envía.
console.log('Campaña (borrador)…');
const campana = await intentar('campaña', () =>
  api('POST', '/campanas', {
    nombre: 'Reactivación de clientes (demo)',
    segmento: 'control_vencido',
    mensaje: 'Hola, te escribimos de Estudio Demo. Hace un tiempo no tenemos una sesión de seguimiento y nos gustaría saber cómo vas. ¿Te agendamos una?',
  }),
);
console.log(`  ${campana ? '1 campaña en borrador' : 'sin campaña'}`);

console.log(fallos === 0 ? '\nListo: datos de demostración creados.' : `\nTerminó con ${fallos} aviso(s); revisa las líneas con "!" de arriba.`);
process.exit(fallos === 0 ? 0 : 1);
