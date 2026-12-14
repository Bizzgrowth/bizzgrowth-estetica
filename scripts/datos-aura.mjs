#!/usr/bin/env node
// Datos de «Aura Clínica Estética» (negocio ficticio) para la demo del CRM.
//
// Configura el negocio por la API pública (login y token Bearer): nombre, servicios con precio y duración, precios
// que la IA puede decir, profesionales con su horario, agenda de la IA con seña, pipeline, clientas, leads, una semana
// de citas, pagos de seña, paquetes de sesiones, protocolos de próxima sesión, promoción y campaña de reactivación.
// No manda mensajes de WhatsApp ni envía campañas. Todo es inventado: teléfonos +57390000xxxx, correos @ejemplo.test.
//
// Uso (desde la carpeta del .env):  node scripts/datos-aura.mjs [URL de la API]
// Es seguro repetirlo: si ya existe el servicio AURALAX no vuelve a crear los datos de ejemplo.

import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function leerEnv() {
  const salida = {};
  try {
    for (const linea of readFileSync('.env', 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linea);
      if (m) salida[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch { /* sin .env */ }
  return salida;
}
const env = leerEnv();
const URL_BASE = (process.argv[2] ?? process.env.CRM_URL ?? `http://localhost:${env.API_PUERTO ?? 4000}`).replace(/\/+$/, '');
const EMAIL = process.env.CRM_EMAIL ?? env.SEED_OWNER_EMAIL;
const CONTRASENA = process.env.CRM_CONTRASENA ?? env.SEED_OWNER_PASSWORD;

let token = '';
let cuentaId = '';
let fallos = 0;
const lista = (r) => (Array.isArray(r) ? r : (r?.items ?? r?.datos ?? r?.filas ?? []));

async function api(metodo, ruta, cuerpo) {
  const r = await fetch(`${URL_BASE}/api${ruta}`, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cuentaId ? { 'x-cuenta-id': cuentaId } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  let datos = null;
  try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; }
  if (!r.ok) throw new Error(`${metodo} ${ruta} -> ${r.status} ${typeof datos === 'string' ? datos : JSON.stringify(datos)}`.slice(0, 600));
  return datos;
}
async function intentar(que, fn) {
  try { return await fn(); } catch (e) { fallos += 1; console.warn(`  ! ${que}: ${e.message}`); return null; }
}

// ---------- fechas (Bogotá, UTC-5) ----------
const pad = (n) => String(n).padStart(2, '0');
const ahoraBog = () => new Date(Date.now() - 5 * 3600_000);
/** Lunes de la semana que viene (o de esta si hoy es lunes a sábado temprano) + desplazamiento en días. */
function lunesBase() {
  const a = ahoraBog();
  const dow = a.getUTCDay(); // 0 domingo
  const d = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + (dow === 0 ? 1 : 1 - dow + 7 * 0));
  return d;
}
function fechaHora(diasDesdeLunes, hhmm) {
  const d = lunesBase();
  d.setUTCDate(d.getUTCDate() + diasDesdeLunes);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${hhmm}:00-05:00`;
}
const mas = (iso, min) => new Date(new Date(iso).getTime() + min * 60_000).toISOString();
const fechaCorta = (dias) => { const d = new Date(ahoraBog().getTime() + dias * 86400_000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };

// ---------- catálogo ----------
// [código, nombre, categoría, descripción, precio sesión, sesiones paquete, precio paquete, duración, requiere valoración, profesional, sinónimos, sesiones recomendadas]
const SERVICIOS = [
  ['AURALAX', 'Depilación láser axilas', 'Depilación láser', 'Depilación con láser de diodo en axilas. Sesión corta, sin cera ni pinza entre sesiones.', 90000, 6, 480000, 20, false, 0, ['axilas', 'axila', 'laser axilas'], '6 a 8 sesiones, cada 4 a 6 semanas'],
  ['AURALPI', 'Depilación láser piernas completas', 'Depilación láser', 'Depilación con láser de diodo en piernas completas, de tobillo a ingle.', 320000, 6, 1650000, 60, false, 0, ['piernas', 'piernas completas', 'pierna'], '6 a 8 sesiones, cada 4 a 6 semanas'],
  ['AURALMP', 'Depilación láser media pierna', 'Depilación láser', 'Depilación con láser de diodo de rodilla a tobillo.', 190000, 6, 990000, 40, false, 0, ['media pierna', 'pantorrillas'], '6 a 8 sesiones, cada 4 a 6 semanas'],
  ['AURALBO', 'Depilación láser bozo', 'Depilación láser', 'Depilación con láser de diodo en el labio superior.', 70000, 6, 360000, 15, false, 0, ['bozo', 'bigote', 'labio superior'], '6 a 10 sesiones, cada 4 a 6 semanas'],
  ['AURALRO', 'Depilación láser rostro completo', 'Depilación láser', 'Depilación con láser de diodo en todo el rostro.', 150000, 6, 780000, 30, false, 0, ['rostro', 'cara', 'barba'], '6 a 10 sesiones, cada 4 a 6 semanas'],
  ['AURALBI', 'Depilación láser bikini', 'Depilación láser', 'Depilación con láser de diodo en zona de bikini o bikini completo.', 160000, 6, 830000, 30, false, 0, ['bikini', 'ingle', 'zona intima', 'brasilero'], '6 a 8 sesiones, cada 4 a 6 semanas'],
  ['AURALBR', 'Depilación láser brazos', 'Depilación láser', 'Depilación con láser de diodo en brazos completos.', 210000, 6, 1090000, 40, false, 0, ['brazos', 'antebrazos'], '6 a 8 sesiones, cada 4 a 6 semanas'],
  ['AURALES', 'Depilación láser espalda', 'Depilación láser', 'Depilación con láser de diodo en espalda completa.', 250000, 6, 1290000, 45, false, 0, ['espalda'], '6 a 8 sesiones, cada 4 a 6 semanas'],
  ['AURAFLI', 'Limpieza facial profunda', 'Faciales', 'Limpieza con extracción, exfoliación y mascarilla calmante según tu tipo de piel.', 160000, 4, 560000, 60, false, 2, ['limpieza facial', 'limpieza', 'puntos negros'], '1 sesión al mes como mantenimiento'],
  ['AURAFHI', 'Hidrafacial', 'Faciales', 'Limpieza, exfoliación e hidratación profunda con equipo de hidrodermoabrasión.', 290000, 4, 1020000, 60, false, 2, ['hidrafacial', 'hydrafacial', 'hidratacion facial'], '1 sesión al mes'],
  ['AURAFPE', 'Peeling químico superficial', 'Faciales', 'Renovación superficial de la piel con ácidos suaves, para textura y luminosidad.', 220000, 4, 760000, 45, false, 2, ['peeling', 'peeling quimico'], '3 a 4 sesiones, cada 15 a 21 días'],
  ['AURAVAL', 'Valoración médica estética', 'Medicina estética', 'Consulta con la médica para revisar tu caso, explicarte opciones y darte el precio final. Se descuenta si haces el tratamiento.', 100000, null, null, 30, false, 1, ['valoracion', 'consulta medica', 'consulta'], 'Consulta única'],
  ['AURATOX', 'Toxina botulínica', 'Medicina estética', 'Tratamiento médico para líneas de expresión. La dosis y el valor final se definen en la valoración.', 950000, null, null, 30, true, 1, ['botox', 'toxina', 'lineas de expresion'], 'Se define en la valoración'],
  ['AURAREL', 'Rellenos con ácido hialurónico', 'Medicina estética', 'Tratamiento médico para dar volumen o perfilar labios, pómulos o surcos. Se define en la valoración.', 1200000, null, null, 45, true, 1, ['rellenos', 'acido hialuronico', 'labios'], 'Se define en la valoración'],
  ['AURAPRP', 'Plasma rico en plaquetas', 'Medicina estética', 'Tratamiento médico de bioestimulación con plasma propio. Se define en la valoración.', 450000, 3, 1200000, 45, true, 1, ['prp', 'plasma'], 'Se define en la valoración'],
];

const PROFESIONALES = [
  // [nombre, color, horario: [diaSemana, desde, hasta][]]
  ['Laura Ríos · Cosmiatra', '#9A5B13', [[1, '09:00', '19:00'], [2, '09:00', '19:00'], [3, '09:00', '19:00'], [4, '09:00', '19:00'], [5, '09:00', '19:00'], [6, '09:00', '14:00']]],
  ['Dra. Paula Andrade · Médica estética', '#2C4B86', [[2, '10:00', '18:00'], [4, '10:00', '18:00'], [5, '14:00', '19:00']]],
  ['Camila Ortega · Esteticista', '#5D7597', [[1, '09:00', '18:00'], [3, '09:00', '18:00'], [5, '09:00', '18:00'], [6, '09:00', '14:00']]],
];

// [nombres, primerApellido, segundoApellido, documento, teléfono, canal, nota]
const CLIENTAS = [
  ['Valentina', 'Gómez', 'Restrepo', '1020304001', '3900001201', 'instagram', 'Paquete de 6 sesiones de láser piernas. Piel III. Prefiere sábados.'],
  ['Camila', 'Rodríguez', 'Díaz', '1020304002', '3900001202', 'whatsapp', 'Hidrafacial mensual. Le gusta la mascarilla calmante.'],
  ['Daniela', 'Martínez', 'Ospina', '1020304003', '3900001203', 'whatsapp', 'Paquete axilas, va en la sesión 4.'],
  ['Sofía', 'Hernández', 'Castro', '1020304004', '3900001204', 'referido', 'Llegó recomendada por Camila Rodríguez.'],
  ['Mariana', 'López', 'Vargas', '1020304005', '3900001205', 'instagram', 'Interesada en toxina; valoración con la Dra. Andrade.'],
  ['Isabella', 'Torres', 'Muñoz', '1020304006', '3900001206', 'whatsapp', 'Serie de 4 peelings, va en el 2.'],
  ['Natalia', 'Ramírez', 'Quintero', '1020304007', '3900001207', 'instagram', 'Láser bikini, primera sesión hecha.'],
  ['Juliana', 'Sánchez', 'Pineda', '1020304008', '3900001208', 'facebook', 'Limpieza facial cada mes.'],
  ['Gabriela', 'Moreno', 'Salazar', '1020304009', '3900001209', 'instagram', 'Pregunta por rellenos de labios; pidió valoración.'],
  ['Andrea', 'Jiménez', 'Cárdenas', '1020304010', '3900001210', 'whatsapp', 'Láser rostro completo.'],
  ['Paola', 'Castillo', 'Rincón', '1020304011', '3900001211', 'referido', 'PRP capilar en evaluación.'],
  ['Carolina', 'Rojas', 'Mejía', '1020304012', '3900001212', 'whatsapp', 'Última visita en septiembre (hidrafacial). Candidata a reactivación.'],
  ['Luciana', 'Vargas', 'Ortiz', '1020304013', '3900001213', 'instagram', 'Paquete media pierna cortado en la sesión 3 (agosto).'],
  ['Manuela', 'Herrera', 'Gil', '1020304014', '3900001214', 'whatsapp', 'Limpieza facial; piel mixta.'],
  ['Diego Alejandro', 'Suárez', 'Peña', '1020304015', '3900001215', 'instagram', 'Láser espalda, paquete de 6.'],
];

// Pipeline (orden de etapas)
const ETAPAS = [
  { nombre: 'Consulta', color: '#8C7B9E' },
  { nombre: 'Valoración / Seña pendiente', color: '#B98A5E' },
  { nombre: 'Cita confirmada', color: '#5E7D6B' },
  { nombre: 'Atendida', color: '#4F6F8F' },
  { nombre: 'Paquete en curso', color: '#9C6B74' },
  { nombre: 'No reservó', color: '#8A8F98', resultado: 'perdido' },
];
// [nombre, teléfono, canal, nota, utmOrigen, campaña, etapa]
const LEADS = [
  ['Antonella Pérez Silva', '3900001301', 'instagram', 'Preguntó precio de láser piernas a las 23:10 desde un anuncio.', 'instagram', 'promo-diciembre', 0],
  ['Renata Guzmán Aguilar', '3900001302', 'whatsapp', 'Quiere hidrafacial antes de Navidad.', 'organico', null, 0],
  ['Ximena Cruz Beltrán', '3900001303', 'instagram', 'Preguntó por la promo piernas + axilas.', 'instagram', 'promo-diciembre', 0],
  ['Fernanda Molina Reyes', '3900001304', 'whatsapp', 'Consulta por manchas; se le ofreció valoración médica.', 'facebook', 'valoracion-diciembre', 0],
  ['Valeria Ortega Navarro', '3900001305', 'whatsapp', 'Apartó sábado para láser axilas; seña pendiente.', 'instagram', 'promo-diciembre', 1],
  ['Lucía Medina Franco', '3900001306', 'instagram', 'Valoración de toxina con la Dra. Andrade; seña pendiente.', 'instagram', null, 1],
  ['Martina Vega Rosales', '3900001307', 'facebook', 'Envió comprobante de transferencia; recepción lo valida.', 'facebook', null, 1],
  ['Emilia Castro Fajardo', '3900001308', 'whatsapp', 'Seña pagada; limpieza facial el martes.', 'organico', null, 2],
  ['Salomé Ríos Patiño', '3900001309', 'referido', 'Seña pagada; peeling el jueves.', 'referido', null, 2],
  ['Juana Morales Cifuentes', '3900001310', 'whatsapp', 'Atendida: primera sesión de láser bikini.', 'organico', null, 3],
  ['Abril Duarte Londoño', '3900001311', 'instagram', 'Atendida en valoración; se le propuso paquete de hidrafacial.', 'instagram', null, 3],
  ['Catalina Peña Arango', '3900001312', 'whatsapp', 'Compró paquete de 6 sesiones de axilas; va en la 2.', 'organico', null, 4],
  ['Victoria Salas Montoya', '3900001313', 'instagram', 'Paquete de piernas, sesión 3 de 6.', 'instagram', 'promo-diciembre', 4],
  ['Agustina León Bravo', '3900001314', 'facebook', 'No respondió después de recibir el precio.', 'facebook', null, 5],
];

// Semana: [díasDesdeLunes, hora, clienta, profesional, código servicio, estado]  (negativo = semana pasada)
const CITAS = [
  // semana pasada (atendidas)
  [-7, '09:00', 0, 0, 'AURALPI', 'asistio'], [-7, '11:00', 1, 2, 'AURAFHI', 'asistio'], [-6, '10:00', 4, 1, 'AURAVAL', 'asistio'],
  [-6, '15:00', 2, 0, 'AURALAX', 'asistio'], [-5, '09:30', 5, 2, 'AURAFPE', 'asistio'], [-5, '16:00', 6, 0, 'AURALBI', 'asistio'],
  [-4, '11:00', 8, 1, 'AURAVAL', 'no_asistio'], [-3, '10:00', 9, 0, 'AURALRO', 'asistio'], [-3, '14:30', 13, 2, 'AURAFLI', 'asistio'],
  [-2, '09:00', 14, 0, 'AURALES', 'asistio'],
  // esta semana
  [0, '09:00', 3, 2, 'AURAFLI', 'confirmada_local'], [0, '10:30', 2, 0, 'AURALAX', 'confirmada_local'], [0, '12:00', 6, 0, 'AURALBI', 'confirmada_local'],
  [0, '15:00', 7, 2, 'AURAFLI', 'confirmada_local'], [0, '17:00', 9, 0, 'AURALRO', 'propuesta'],
  [1, '10:00', 4, 1, 'AURATOX', 'confirmada_local'], [1, '11:00', 1, 0, 'AURALMP', 'confirmada_local'], [1, '14:00', 10, 1, 'AURAPRP', 'confirmada_local'],
  [1, '16:00', 13, 0, 'AURALBO', 'propuesta'],
  [2, '09:30', 5, 2, 'AURAFPE', 'confirmada_local'], [2, '11:00', 14, 0, 'AURALES', 'confirmada_local'], [2, '15:00', 11, 2, 'AURAFHI', 'propuesta'],
  [3, '10:00', 8, 1, 'AURAVAL', 'confirmada_local'], [3, '12:00', 0, 0, 'AURALPI', 'confirmada_local'], [3, '15:30', 12, 0, 'AURALMP', 'propuesta'],
  [4, '09:00', 1, 2, 'AURAFHI', 'confirmada_local'], [4, '11:00', 3, 0, 'AURALAX', 'confirmada_local'], [4, '14:30', 9, 1, 'AURAVAL', 'propuesta'],
  [4, '16:00', 7, 2, 'AURAFLI', 'confirmada_local'],
  [5, '09:00', 0, 0, 'AURALPI', 'confirmada_local'], [5, '09:00', 13, 2, 'AURAFLI', 'confirmada_local'], [5, '11:00', 6, 0, 'AURALBI', 'propuesta'],
  [5, '12:00', 3, 2, 'AURAFHI', 'confirmada_local'],
];

// ---------- actividad de las dos últimas semanas (para que el Inicio tenga vida) ----------
// Citas de los 13 días anteriores (las de hoy ya están en la semana de ejemplo), 3 a 5 por día hábil; cerca de 2 de cada 3 las agendó el agente de IA
// (en la clínica real las crea su cuenta de servicio; aquí se marcan en la base, ver `marcarCitasDeLaIa`). Además,
// señas por validar y por pagar, seguimientos que tocan hoy y unos leads más por canal. Es seguro repetirlo: cada
// parte mira si ya está.
function fechaDia(diasDesdeHoy, hhmm) {
  const d = new Date(Date.UTC(ahoraBog().getUTCFullYear(), ahoraBog().getUTCMonth(), ahoraBog().getUTCDate()));
  d.setUTCDate(d.getUTCDate() + diasDesdeHoy);
  return { iso: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${hhmm}:00-05:00`, dow: d.getUTCDay() };
}
// Huecos que no pisan las citas de la semana del ejemplo: [profesional, hora, días de la semana en que trabaja].
const HUECOS = [[0, '11:30', [1, 2, 3, 4, 5, 6]], [0, '13:00', [1, 2, 3, 4, 5]], [2, '12:00', [1, 3, 5]], [0, '17:00', [1, 2, 3, 4, 5]], [1, '15:30', [2, 4]], [2, '16:30', [1, 3, 5]]];
const SERVICIOS_RECIENTES = ['AURALAX', 'AURAFLI', 'AURALPI', 'AURAFHI', 'AURALBI', 'AURAVAL', 'AURALAX', 'AURALRO', 'AURAFPE', 'AURALBO', 'AURAFLI', 'AURALMP'];
const LEADS_RECIENTES = [
  ['Mónica Arias Tovar', '3900001321', 'facebook', 'Vio el anuncio de diciembre; pregunta por láser piernas.', 'facebook', 'promo-diciembre'],
  ['Laura Ceballos Mejía', '3900001322', 'referido', 'Recomendada por Sofía Hernández; quiere hidrafacial.', 'referido', null],
  ['Pilar Restrepo Gaviria', '3900001323', 'facebook', 'Pregunta si el láser sirve en piel morena.', 'facebook', null],
  ['Sara Lozano Puentes', '3900001324', 'referido', 'Amiga de una clienta; valoración para manchas.', 'referido', null],
  ['Tatiana Ruiz Becerra', '3900001325', 'instagram', 'Preguntó por la promo piernas + axilas.', 'instagram', 'promo-diciembre'],
  ['Elena Varela Durán', '3900001326', 'whatsapp', 'Quiere limpieza facial este sábado.', 'organico', null],
];

/** SQL en la base del CRM de esta instalación (docker compose, desde la carpeta del .env). */
async function sqlCrm(consulta) {
  const { execFileSync } = await import('node:child_process');
  return execFileSync('docker', ['compose', 'exec', '-T', 'postgres', 'sh', '-c', 'psql -U "$POSTGRES_USER" -d crm -v ON_ERROR_STOP=1 -tA'], { input: consulta, encoding: 'utf8' });
}

/**
 * Cerca de 2 de cada 3 citas de cada día las agendó la IA (entre 55 y 75 %, según el día). Solo las de este negocio
 * que aún no tienen canal de la IA.
 */
async function marcarCitasDeLaIa() {
  const salida = await sqlCrm(`
    WITH por_dia AS (
      SELECT id, row_number() OVER (PARTITION BY (inicio AT TIME ZONE 'America/Bogota')::date ORDER BY inicio, id) AS n,
             count(*) OVER (PARTITION BY (inicio AT TIME ZONE 'America/Bogota')::date) AS total,
             extract(doy FROM (inicio AT TIME ZONE 'America/Bogota'))::int AS dia
        FROM citas WHERE cuenta_id = '${cuentaId}' AND estado NOT IN ('cancelada', 'liberada')
    )
    UPDATE citas c SET canal_creacion = 'agente_ia'
      FROM por_dia p
     WHERE c.id = p.id AND c.canal_creacion IS DISTINCT FROM 'agente_ia'
       AND p.n <= greatest(1, round(p.total * (0.55 + (p.dia % 5) * 0.05)))
    RETURNING c.id;`);
  return salida.split('\n').filter(Boolean).length;
}

async function actividadReciente() {
  console.log('Actividad de las dos últimas semanas…');
  const profesionales = lista((await intentar('profesionales', () => api('GET', '/agenda/profesionales'))) ?? []);
  const profsAura = PROFESIONALES.map(([nombre]) => profesionales.find((x) => x.nombre === nombre));
  const todas = lista((await intentar('clientas', () => api('GET', '/clientes?limite=50'))) ?? []);
  const clientasAura = CLIENTAS.map(([nombres, primerApellido, , documento]) => todas.find((c) => c.documento === documento || (c.nombres === nombres && c.primerApellido === primerApellido)));
  const duracion = Object.fromEntries(SERVICIOS.map((x) => [x[0], x[7]]));
  const nombre = Object.fromEntries(SERVICIOS.map((x) => [x[0], x[1]]));

  // Citas: si ya hay citas hace 8 a 13 días, esta parte ya corrió.
  const previas = lista((await intentar('citas previas', () => api('GET', `/agenda/citas?desde=${fechaCorta(-13)}&hasta=${fechaCorta(-7)}`))) ?? []);
  if (previas.length < 8) {
    let k = 0;
    for (let d = -13; d <= -1; d += 1) {
      const { dow } = fechaDia(d, '00:00');
      if (dow === 0) continue;
      const cuantas = 3 + ((d + 13) % 3);
      const huecos = HUECOS.filter(([, , dias]) => dias.includes(dow)).slice(0, cuantas);
      for (const [ip, hora] of huecos) {
        const c = clientasAura[(k * 4 + 3) % clientasAura.length]; const p = profsAura[ip]; const codigo = SERVICIOS_RECIENTES[k % SERVICIOS_RECIENTES.length];
        k += 1;
        if (!c || !p) continue;
        const inicio = fechaDia(d, hora).iso;
        const cita = await intentar(`cita reciente ${inicio}`, () => api('POST', '/agenda/citas', { clienteId: c.id, profesionalId: p.id, tipo: codigo === 'AURAVAL' ? 'asesoria' : 'servicio', motivo: nombre[codigo], inicio: mas(inicio, 0), fin: mas(inicio, duracion[codigo]) }));
        if (!cita) continue;
        await intentar('confirmar', () => api('POST', `/agenda/citas/${cita.id}/transicion`, { estado: 'confirmada_local' }));
        await intentar('cerrar', () => api('POST', `/agenda/citas/${cita.id}/transicion`, { estado: k % 9 === 0 ? 'no_asistio' : 'asistio' }));
      }
    }
    console.log(`  ${k} citas recientes`);
  }
  try { console.log(`  ${await marcarCitasDeLaIa()} citas marcadas como agendadas por la IA`); }
  catch (e) { fallos += 1; console.warn(`  ! marcar citas de la IA (hace falta docker compose con la base): ${String(e.message).slice(0, 200)}`); }

  // Señas: las citas apartadas de esta semana (aún sin seña) piden la suya; 3 ya mandaron el comprobante (por validar)
  // y las demás esperan el pago.
  const resumen = await intentar('resumen de pagos', () => api('GET', '/pagos/resumen'));
  if (resumen && resumen.porValidar.cantidad + resumen.esperandoPago.cantidad < 4) {
    const proximas = lista((await intentar('citas próximas', () => api('GET', `/agenda/citas?desde=${fechaCorta(0)}&hasta=${fechaCorta(7)}`))) ?? [])
      .filter((x) => x.estado === 'propuesta').slice(0, 5);
    for (const [i, cita] of proximas.entries()) {
      const pago = await intentar('seña reciente', () => api('POST', '/pagos', { clienteId: cita.clienteId, concepto: `Seña · ${cita.motivo}`, montoCop: 50000, citaId: cita.id }));
      if (pago && i < 3) await intentar('comprobante', () => api('POST', `/pagos/${pago.id}/comprobante`, { nombreArchivo: `comprobante-nequi-${i + 1}.png`, tipoMime: 'image/png', contenidoBase64: png(360, 640) }));
    }
  }

  // Seguimientos que tocan hoy: próximas sesiones de láser y el control del hidrafacial, dentro de su plazo.
  const agenda = lista((await intentar('seguimientos', () => api('GET', '/protocolos/agenda'))) ?? []);
  if (agenda.length < 6) {
    const protocolos = lista((await intentar('protocolos', () => api('GET', '/protocolos'))) ?? []);
    const de = (n) => protocolos.find((x) => x.nombre === n);
    for (const [prot, ic, hace] of [['Próxima sesión de láser', 6, 36], ['Próxima sesión de láser', 9, 37], ['Próxima sesión de láser axilas', 3, 35], ['Próxima sesión de láser axilas', 14, 38], ['Mantenimiento de hidrafacial', 7, 7], ['Mantenimiento de hidrafacial', 13, 8]]) {
      const pr = de(prot); const c = clientasAura[ic];
      if (!pr || !c) continue;
      await intentar('seguimiento reciente', () => api('POST', '/protocolos/instanciar', { protocoloId: pr.id, clienteId: c.id, profesionalId: profsAura[0]?.id, ejecutadoEn: fechaCorta(-hace) }));
    }
  }

  // Unos leads más, para que todos los canales tengan movimiento.
  const yaLeads = lista((await intentar('leads', () => api('GET', '/leads?limite=50'))) ?? []);
  for (const [nombreLead, telefono, canal, notas, utmOrigen, utmCampana] of LEADS_RECIENTES) {
    if (yaLeads.some((l) => l.nombre === nombreLead)) continue;
    await intentar(`lead ${nombreLead}`, () => api('POST', '/leads', { nombre: nombreLead, telefono, canal, notas, utmOrigen, ...(utmCampana ? { utmCampana } : {}) }));
  }
}

// ---------- ejecución ----------
console.log(`Conectando con ${URL_BASE} como ${EMAIL}…`);
const sesion = await api('POST', '/sesion', { email: EMAIL, contrasena: CONTRASENA });
token = sesion?.accessToken;
if (!token) { console.error('Sin accessToken:', JSON.stringify(sesion).slice(0, 200)); process.exit(1); }
cuentaId = sesion.usuario?.cuentaId ?? '';
if (!cuentaId) {
  const cuentas = lista(await api('GET', '/cuentas')).filter((c) => c.estado === 'activa');
  cuentaId = cuentas[0].id;
}
console.log(`Negocio ${cuentaId}`);

await intentar('nombre del negocio', () => api('PATCH', `/cuentas/${cuentaId}`, { nombre: 'Aura Clínica Estética', ciudad: 'Bogotá', departamento: 'Cundinamarca', emailContacto: 'hola@auraclinica.test' }));

const existentes = lista(await api('GET', '/servicios/catalogo'));
const yaCargado = existentes.some((s) => s.codigo === 'AURALAX');
if (yaCargado && !process.env.FORZAR) {
  console.log('Ya están los datos de Aura (AURALAX): solo se completa la actividad reciente.');
  await actividadReciente();
console.log(fallos === 0 ? '\nListo.' : `\nTerminó con ${fallos} aviso(s).`);
  process.exit(0);
}

// Servicios, precios y ficha para la IA
console.log('Servicios…');
const serv = {};
for (const [codigo, nombre, categoria, descripcionPublica, precio, nPaq, precioPaq, duracion, reqVal, , sinonimos, sesiones] of SERVICIOS) {
  const s = existentes.find((x) => x.codigo === codigo) ?? (await intentar(`servicio ${nombre}`, () => api('POST', '/servicios', { codigo, nombre, categoria, descripcionPublica, precioReferenciaCop: precio, requiereAsesoria: reqVal, activo: true })));
  if (!s) continue;
  serv[codigo] = s;
  if (!reqVal) {
    await intentar(`precio ${codigo}`, () => api('POST', '/precios-servicio', { servicioId: s.id, tipo: 'por_cantidad', cantidadDesde: 1, unidad: 'sesión', valorCop: precio, formaValor: 'total', vigenteDesde: '2026-12-01' }));
    if (nPaq) await intentar(`paquete ${codigo}`, () => api('POST', '/precios-servicio', { servicioId: s.id, tipo: 'por_cantidad', cantidadDesde: nPaq, unidad: 'sesión', valorCop: precioPaq, formaValor: 'total', vigenteDesde: '2026-12-01', nota: `Paquete de ${nPaq} sesiones` }));
  }
  await intentar(`ficha ${codigo}`, () => api('PUT', `/catalogo-agente/servicios/${s.id}/ficha`, {
    sinonimos, paraQuien: reqVal ? 'Mayores de 18 años, tras valoración médica.' : 'Mayores de 18 años.', sesiones, duracionServicio: `${duracion} minutos`,
    recuperacionCuidados: categoria === 'Depilación láser' ? 'Rasura la zona 24 h antes (sin cera ni pinza) y evita el sol dos semanas antes y después.' : categoria === 'Faciales' ? 'Ven sin maquillaje y evita exfoliantes los 3 días previos.' : 'La médica te explica los cuidados en la valoración.',
    resultados: null, duracionEfecto: null, contraindicaciones: null, ademas: reqVal ? 'El precio final lo da la médica en la valoración (desde el valor de referencia).' : null,
    precioDecible: !reqVal, codigosCatalogo: [], porConfirmar: [], pendientesNegocio: [], fuentes: {},
  }));
  await intentar(`regla agenda ${codigo}`, () => api('PUT', `/agenda-ia/servicios/${s.id}/regla`, { dias: null, desde: null, hasta: null, duracionMin: duracion, segunProfesionales: true }));
}
// Los servicios de ejemplo de la instalación se apagan.
for (const s of existentes.filter((x) => !String(x.codigo ?? '').startsWith('AURA') && x.activo !== false)) {
  await intentar(`apagar ${s.nombre}`, () => api('PATCH', `/servicios/${s.id}`, { nombre: s.nombre, categoria: s.categoria, descripcionPublica: s.descripcionPublica ?? s.descripcion_publica ?? 'Servicio de ejemplo de la instalación.', precioReferenciaCop: s.precioReferenciaCop ?? 0, requiereAsesoria: !!s.requiereAsesoria, activo: false }));
}

// Profesionales
console.log('Profesionales…');
const profs = [];
const actuales = lista((await intentar('profesionales', () => api('GET', '/agenda/profesionales'))) ?? []);
for (const [nombre, color, horario] of PROFESIONALES) {
  const p = actuales.find((x) => x.nombre === nombre) ?? (await intentar(`profesional ${nombre}`, () => api('POST', '/agenda/profesionales', { nombre, color })));
  if (!p) continue;
  profs.push(p);
  await intentar(`jornada ${nombre}`, () => api('PUT', `/profesionales/${p.id}/jornada`, { dias: horario.map(([diaSemana, horaInicio, horaFin]) => ({ diaSemana, horaInicio, horaFin })) }));
}
for (const p of actuales.filter((x) => !PROFESIONALES.some(([n]) => n === x.nombre) && x.activo !== false)) {
  await intentar(`apagar profesional ${p.nombre}`, () => api('PATCH', `/agenda/profesionales/${p.id}`, { activo: false }));
}

// Agenda de la IA: horario de la clínica, seña obligatoria y que la IA confirme cuando la seña está pagada.
console.log('Agenda de la IA…');
for (const [dia, activo, inicio, fin] of [[0, false, '09:00', '14:00'], [1, true, '09:00', '19:00'], [2, true, '09:00', '19:00'], [3, true, '09:00', '19:00'], [4, true, '09:00', '19:00'], [5, true, '09:00', '19:00'], [6, true, '09:00', '14:00']]) {
  await intentar(`horario ${dia}`, () => api('PUT', `/agenda-ia/horario/${dia}`, { activo, inicio, fin }));
}
await intentar('ajustes agenda IA', () => api('PATCH', '/agenda-ia/ajustes', { activo: true, iaConfirma: true, franjaMin: 30, horizonteDias: 21, capacidadFranja: 1, abonoActivo: true, abonoDias: 1, abonoTipo: 'monto', abonoValor: 50000 }));

// Pipeline
console.log('Pipeline…');
let pipelines = lista((await intentar('pipelines', () => api('GET', '/pipeline-asesoras/pipelines'))) ?? []);
let pipe = pipelines.find((p) => p.nombre === 'Recorrido de la clienta');
if (!pipe) pipe = await intentar('pipeline', () => api('POST', '/pipeline-asesoras/pipelines', { nombre: 'Recorrido de la clienta', descripcion: 'De la primera consulta por chat al paquete de sesiones.', equipo: 'contact_center', tipoPersona: 'lead', etapas: ETAPAS }));
const etapas = pipe?.etapas ?? [];

// Clientas
console.log('Clientas…');
const clientas = [];
const yaClientas = lista((await intentar('listar clientas', () => api('GET', '/clientes?limite=50'))) ?? []);
for (const [i, [nombres, primerApellido, segundoApellido, documento, telefono, canalOrigen, nota]] of CLIENTAS.entries()) {
  clientas[i] = yaClientas.find((c) => c.documento === documento || (c.nombres === nombres && c.primerApellido === primerApellido)) ?? await intentar(`clienta ${nombres}`, () => api('POST', '/clientes', {
    nombres, primerApellido, segundoApellido, tipoDocumento: 'CC', documento, telefono,
    email: `${nombres.split(' ')[0].toLowerCase()}.${primerApellido.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}@ejemplo.test`,
    canalOrigen, notasComerciales: nota,
  }));
}

// Leads
console.log('Leads…');
const yaLeads = lista((await intentar('listar leads', () => api('GET', '/leads?limite=50'))) ?? []);
for (const [nombre, telefono, canal, notas, utmOrigen, utmCampana, pos] of LEADS) {
  const lead = yaLeads.find((l) => l.nombre === nombre) ?? await intentar(`lead ${nombre}`, () => api('POST', '/leads', { nombre, telefono, canal, notas, utmOrigen, ...(utmCampana ? { utmCampana } : {}) }));
  if (lead && pipe && etapas[pos]) await intentar(`mover ${nombre}`, () => api('POST', `/pipeline-asesoras/pipelines/${pipe.id}/mover`, { persona: { tipo: 'lead', id: lead.id }, etapaId: etapas[pos].id }));
}

// Citas
console.log('Valoraciones previas…');
for (const [i, c] of clientas.entries()) {
  if (!c || !profs[0]) continue;
  const inicio = fechaHora(-21 - (i % 5) * 7 - 7 * Math.floor(i / 5), ['09:00', '10:00', '11:00', '15:00', '16:00'][i % 5]);
  const v = await intentar('valoración previa', () => api('POST', '/agenda/citas', { clienteId: c.id, profesionalId: profs[i % 3 === 1 ? 1 : 0].id, tipo: 'asesoria', motivo: 'Valoración inicial', inicio: mas(inicio, 0), fin: mas(inicio, 30) }));
  if (v) { await intentar('confirmar', () => api('POST', `/agenda/citas/${v.id}/transicion`, { estado: 'confirmada_local' })); await intentar('asistió', () => api('POST', `/agenda/citas/${v.id}/transicion`, { estado: 'asistio' })); }
}
console.log('Citas…');
const duracionDe = Object.fromEntries(SERVICIOS.map((s) => [s[0], s[7]]));
const nombreDe = Object.fromEntries(SERVICIOS.map((s) => [s[0], s[1]]));
const citas = [];
for (const [dia, hora, ic, ip, codigo, estado] of CITAS) {
  const c = clientas[ic]; const p = profs[ip];
  if (!c || !p) continue;
  const inicio = fechaHora(dia, hora);
  const tipo = codigo === 'AURAVAL' ? 'asesoria' : 'servicio';
  const cita = await intentar(`cita ${codigo} ${inicio}`, () => api('POST', '/agenda/citas', { clienteId: c.id, profesionalId: p.id, tipo, motivo: nombreDe[codigo], inicio: mas(inicio, 0), fin: mas(inicio, duracionDe[codigo]) }));
  if (!cita) continue;
  citas.push({ cita, ic, codigo, estado, dia });
  if (estado !== 'propuesta') await intentar('confirmar', () => api('POST', `/agenda/citas/${cita.id}/transicion`, { estado: 'confirmada_local' }));
  if (estado === 'asistio' || estado === 'no_asistio') await intentar(estado, () => api('POST', `/agenda/citas/${cita.id}/transicion`, { estado }));
}
console.log(`  ${citas.length} citas`);

// Señas: las citas confirmadas de esta semana tienen su seña; la primera queda por validar.
console.log('Señas…');
function png(w, h) { const crc = (b) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let x = 0xffffffff; for (const v of b) x = t[(x ^ v) & 0xff] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; }; const ch = (tipo, datos) => { const l = Buffer.alloc(4); l.writeUInt32BE(datos.length); const td = Buffer.concat([Buffer.from(tipo), datos]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); }; const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2; const filas = []; for (let y = 0; y < h; y++) { const f = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) { const v = (x * 7 + y * 3) % 256; f[1 + x * 3] = 240; f[2 + x * 3] = 240 - (y % 40 === 0 ? 120 : 0); f[3 + x * 3] = v > 250 ? 0 : 245; } filas.push(f); } return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', ih), ch('IDAT', deflateSync(Buffer.concat(filas))), ch('IEND', Buffer.alloc(0))]).toString('base64'); }
const PNG = png(360, 640);
let senas = 0;
for (const [k, { cita, ic, codigo, estado, dia }] of citas.entries()) {
  if (dia < 0 || estado !== 'confirmada_local') continue;
  const pago = await intentar('seña', () => api('POST', '/pagos', { clienteId: clientas[ic].id, concepto: `Seña · ${nombreDe[codigo]}`, montoCop: 50000, citaId: cita.id }));
  if (!pago) continue;
  await intentar('comprobante', () => api('POST', `/pagos/${pago.id}/comprobante`, { nombreArchivo: `comprobante-transferencia-${k + 1}.png`, tipoMime: 'image/png', contenidoBase64: PNG }));
  if (senas > 0) await intentar('validar seña', () => api('POST', `/pagos/${pago.id}/validar`, {}));
  senas += 1;
}
console.log(`  ${senas} señas`);

// Paquetes de sesiones (órdenes con cantidad) y sesiones ya hechas
console.log('Paquetes…');
for (const [ic, codigo, cantidad, hechas] of [[0, 'AURALPI', 6, 3], [2, 'AURALAX', 6, 4], [5, 'AURAFPE', 4, 2], [12, 'AURALMP', 6, 3], [14, 'AURALES', 6, 2]]) {
  const c = clientas[ic]; const s = serv[codigo];
  if (!c || !s) continue;
  const orden = await intentar(`paquete ${codigo}`, () => api('POST', '/ordenes', { clienteId: c.id, notas: `Paquete de ${cantidad} sesiones`, items: [{ servicioId: s.id, cantidad }] }));
  if (orden) await intentar('emitir paquete', () => api('POST', `/ordenes/${orden.id}/emitir`, {}));
  const item = orden?.items?.[0];
  if (!item) continue;
  for (let n = 0; n < hechas; n += 1) await intentar('sesión hecha', () => api('POST', `/ordenes/${orden.id}/items/${item.id}/ejecutar`, {}));
}

// Protocolos: próxima sesión del paquete y reactivación
if (!process.env.FORZAR) {
console.log('Protocolos…');
for (const [codigo, nombre, hitos] of [
  ['AURALPI', 'Próxima sesión de láser', [{ nombre: 'Agendar la próxima sesión del paquete', tipo: 'control', diasDesdeServicio: 35, ventanaDias: 10, pideFoto: false, guiaMensaje: 'Recuérdale con calidez que ya toca su siguiente sesión de láser (cada 4 a 6 semanas) y ofrécele dos horarios.', escalarA: 'recepcion' }]],
  ['AURALAX', 'Próxima sesión de láser axilas', [{ nombre: 'Agendar la próxima sesión del paquete', tipo: 'control', diasDesdeServicio: 35, ventanaDias: 10, pideFoto: false, guiaMensaje: 'Recuérdale que ya toca su siguiente sesión de axilas y ofrécele horarios.', escalarA: 'recepcion' }]],
  ['AURAFHI', 'Mantenimiento de hidrafacial', [{ nombre: 'Seguimiento a la semana', tipo: 'seguimiento', diasDesdeServicio: 7, ventanaDias: 3, pideFoto: false, guiaMensaje: 'Pregúntale cómo sintió la piel después del hidrafacial.', escalarA: 'profesional' }, { nombre: 'Volver a los 60 días', tipo: 'reactivacion', diasDesdeServicio: 60, ventanaDias: 15, pideFoto: false, guiaMensaje: 'Invítala a su sesión de mantenimiento mensual.', escalarA: 'recepcion' }]],
]) {
  const s = serv[codigo];
  if (!s) continue;
  const prot = await intentar(`protocolo ${nombre}`, () => api('POST', '/protocolos', { nombre, descripcion: 'Para que ninguna clienta deje su tratamiento a medias.', servicioId: s.id, confirmadoPorNegocio: true, hitos }));
  if (!prot) continue;
  for (const ic of codigo === 'AURALPI' ? [0] : codigo === 'AURALAX' ? [2] : [1, 11]) {
    await intentar('instanciar protocolo', () => api('POST', '/protocolos/instanciar', { protocoloId: prot.id, clienteId: clientas[ic].id, profesionalId: profs[0]?.id, ejecutadoEn: codigo === 'AURAFHI' && ic === 11 ? fechaCorta(-75) : fechaCorta(-30) }));
  }
}

// Promoción y campaña de reactivación (borrador; no se envía)
console.log('Promoción y campaña…');
if (serv['AURALPI'] && serv['AURALAX']) {
  await intentar('promoción', () => api('POST', '/promociones', { alcance: 'servicios', servicioId: null, servicioIds: [serv['AURALPI'].id, serv['AURALAX'].id], categorias: [], publico: 'todos', mencion: 'puede_ofrecer', inicio: fechaCorta(-10), fin: '2026-12-31', descripcion: 'Diciembre: piernas completas + axilas en la misma sesión por $360.000 (ahorras $50.000).', habilitada: true }));
}
await intentar('campaña', () => api('POST', '/campanas', { nombre: 'Te extrañamos: vuelve a tu tratamiento', segmento: 'reactivacion_vida_util', mensaje: 'Hola, te escribimos de Aura Clínica Estética. Hace un tiempo no te vemos y queremos ayudarte a retomar tu tratamiento donde lo dejaste. ¿Te reservamos un horario esta semana?' }));
await intentar('campaña 2', () => api('POST', '/campanas', { nombre: 'Paquetes a medias: próxima sesión', segmento: 'parcial_con_saldo', mensaje: 'Hola, en Aura Clínica Estética todavía tienes sesiones de tu paquete. Para que el resultado se mantenga, lo ideal es no dejar pasar más de 6 semanas. ¿Te apartamos tu próxima sesión?' }));

}
await actividadReciente();
console.log(fallos === 0 ? '\nListo.' : `\nTerminó con ${fallos} aviso(s).`);
