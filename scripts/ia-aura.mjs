#!/usr/bin/env node
// Configura la IA de «Aura Clínica Estética» (negocio ficticio) por la API del panel: datos del negocio, tono,
// derivación médica estricta, seña, conocimiento del negocio y precio de la valoración. Publica al final.
// Uso (desde la carpeta del .env): node scripts/ia-aura.mjs
import { readFileSync } from 'node:fs';

const env = {};
for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
const URL_BASE = `http://localhost:${env.API_PUERTO ?? 4000}`;
let token = ''; let cuentaId = ''; let fallos = 0;
async function api(metodo, ruta, cuerpo) {
  const r = await fetch(`${URL_BASE}/api${ruta}`, { method: metodo, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cuentaId ? { 'x-cuenta-id': cuentaId } : {}) }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  if (!r.ok) throw new Error(`${metodo} ${ruta} -> ${r.status} ${typeof d === 'string' ? d : JSON.stringify(d)}`.slice(0, 700));
  return d;
}
async function intentar(que, fn) { try { return await fn(); } catch (e) { fallos += 1; console.warn(`  ! ${que}: ${e.message}`); return null; } }

const s = await api('POST', '/sesion', { email: env.SEED_OWNER_EMAIL, contrasena: env.SEED_OWNER_PASSWORD });
token = s.accessToken; cuentaId = s.usuario?.cuentaId ?? '';
if (!cuentaId) { const cs = await api('GET', '/cuentas'); cuentaId = (Array.isArray(cs) ? cs : cs.items).find((c) => c.estado === 'activa').id; }

const revision = async () => { const r = await api('GET', '/ia'); return r?.revision ?? r?.borrador?.revision ?? r?.version ?? 0; };
async function seccion(clave, cambio) {
  const actual = await api('GET', `/ia/secciones/${clave}?estado=borrador`).catch(() => null);
  const base = actual?.valor ?? {};
  return intentar(`sección ${clave}`, async () => api('PATCH', `/ia/secciones/${clave}`, { valor: { ...base, ...cambio }, revision: actual?.revision ?? (await revision()) }));
}

console.log('Datos del negocio…');
await seccion('negocio', { nombre: 'Aura Clínica Estética', direccion: 'Calle 93 # 13-45, consultorio 302, Chicó, Bogotá', comoLlegar: 'A una cuadra del Parque de la 93. Hay parqueadero público en la esquina.', telefono: '601 000 0000' });

console.log('Comportamiento…');
await seccion('comportamiento', {
  tono: 'calido',
  nombreAsistente: 'Clara',
  identidad: 'Eres Clara, la asistente virtual de Aura Clínica Estética en Bogotá. Hablas con calidez y profesionalismo, tuteas con respeto y escribes mensajes cortos, claros y sin tecnicismos. Atiendes de día y de noche: das el precio real del catálogo apenas te lo piden y ofreces horarios libres de la agenda.',
  asesorar: 'Cuando pregunten por un tratamiento, di primero el precio por sesión y el del paquete si existe (están en el catálogo), cuántas sesiones se suelen recomendar y cuánto dura. Si encaja, menciona la promoción vigente. Los tratamientos médicos (toxina, rellenos, PRP) se definen en una valoración con la médica: da el valor de referencia «desde» y ofrece la valoración.',
  agendar: 'Si muestra interés, ofrece dos o tres horarios libres reales del día que pidió y aparta el que elija. Para dejar la cita confirmada se paga una seña de $50.000 que se descuenta del tratamiento: explícalo con naturalidad y pide el comprobante por este chat. Recuerda las indicaciones previas (para láser: rasurar 24 h antes, sin cera ni sol).',
  nuncaHacer: 'Nunca das consejo médico ni dices si alguien puede o no hacerse un tratamiento. Nunca opinas sobre embarazo, lactancia, medicamentos (por ejemplo isotretinoína o Roacután, anticoagulantes, antibióticos, corticoides), alergias, enfermedades, cirugías recientes, lesiones, manchas, lunares ni reacciones después de un tratamiento: en esos casos pasas la conversación a la profesional sin dar indicaciones. Nunca prometes resultados («para siempre», «garantizado», «no duele nada», «sin riesgos»). Nunca inventas precios ni horarios: solo los del catálogo y la agenda. No pides antecedentes médicos.',
  motivosTraspaso: [
    'Embarazo, lactancia o búsqueda de embarazo',
    'Toma medicamentos (isotretinoína, Roacután, anticoagulantes, corticoides u otros)',
    'Reacción, irritación, quemadura, manchas o dolor después de un tratamiento',
    'Alergias, enfermedades, marcapasos, queloides o cirugía reciente',
    'Pide cambiar o cancelar una cita ya pagada',
    'Queja o reclamo',
  ],
  alPasarAPersona: 'Gracias por contarme. Como es un tema de salud, prefiero que lo vea la profesional para darte una respuesta segura: ya le pasé tu mensaje y te escribe por aquí en cuanto pueda. Si es urgente, acude a tu médico.',
  trasTraspaso: 'Ya está con la profesional; ella te responde por aquí.',
});

console.log('Mensajes fijos…');
await seccion('mensajesFijos', {
  pedirAbono: 'Para dejar tu cita del {cuando} confirmada pedimos una seña de {monto}, que se descuenta del valor del tratamiento. Puedes transferir a la cuenta de ahorros de Aura Clínica Estética (cuenta 457-238901-16) y enviarme aquí la foto del comprobante. Con eso queda lista.',
  graciasComprobante: ['¡Gracias! Recibí tu comprobante. Recepción lo valida y tu cita queda confirmada; te aviso por aquí.'],
});

console.log('Valoración…');
await intentar('precio de la valoración', async () => {
  const a = await api('GET', '/ia/asesoria').catch(() => ({}));
  const valor = a?.valor ?? a ?? {};
  return api('PATCH', '/ia/asesoria', { ...valor, costoCop: 100000, costoAsesoriaCop: 100000, revision: a?.revision });
});

console.log('Conocimiento…');
const TEMAS = [
  ['horario-atencion', 'datos_negocio', 'Horario de la clínica', 'Lunes a viernes de 9:00 a 19:00 y sábados de 9:00 a 14:00. Domingos y festivos cerrado. Por WhatsApp e Instagram respondemos las 24 horas.', ['horario', 'abren', 'atienden', 'sábado', 'domingo']],
  ['sena', 'criterio_negocio', 'Seña para confirmar la cita', 'Toda cita se confirma con una seña de $50.000 que se descuenta del valor del tratamiento. Se paga por transferencia y se envía el comprobante por el chat. Si se reprograma con 24 horas de anticipación, la seña se mantiene a favor.', ['seña', 'anticipo', 'abono', 'reservar', 'confirmar']],
  ['cancelacion', 'criterio_negocio', 'Cambios y cancelaciones', 'Se puede reprogramar o cancelar sin costo hasta 24 horas antes. Con menos de 24 horas o si no asiste, la seña no se devuelve.', ['cancelar', 'reprogramar', 'cambiar cita']],
  ['medios-pago', 'datos_negocio', 'Medios de pago', 'En la clínica aceptamos tarjeta débito y crédito, transferencia y efectivo. La seña se paga por transferencia.', ['tarjeta', 'efectivo', 'transferencia', 'cuotas', 'pago']],
  ['laser-indicaciones', 'reglas_servicios', 'Antes de la depilación láser', 'Rasurar la zona 24 horas antes (sin cera ni pinza desde un mes antes), venir sin cremas ni desodorante en la zona y evitar el sol dos semanas antes y después. Las sesiones son cada 4 a 6 semanas.', ['láser', 'rasurar', 'antes de la sesión', 'cuidados']],
  ['paquetes', 'reglas_servicios', 'Paquetes de sesiones', 'Los paquetes de láser son de 6 sesiones y los faciales de 4; se pagan al iniciar y no vencen mientras la clienta asista cada 4 a 8 semanas. La clínica avisa cuando toca la próxima sesión.', ['paquete', 'sesiones', 'promo', 'descuento']],
  ['edad', 'criterio_negocio', 'Edad mínima', 'Atendemos a mayores de 18 años. Menores solo con autorización y acompañados por su madre, padre o acudiente.', ['menor', 'edad', 'años']],
  ['salud-derivacion', 'criterio_negocio', 'Preguntas de salud', 'La asistente no responde preguntas médicas: embarazo, lactancia, medicamentos (isotretinoína y otros), alergias, enfermedades o reacciones se pasan a la profesional sin dar indicaciones.', ['embarazada', 'lactancia', 'medicamento', 'isotretinoína', 'roacután', 'alergia', 'reacción']],
];
const existentes = await api('GET', '/ia/conocimiento').catch(() => []);
const ya = new Set((Array.isArray(existentes) ? existentes : existentes?.items ?? []).map((e) => e.clave));
for (const [clave, categoria, tema, valor, palabrasClave] of TEMAS) {
  if (ya.has(clave)) continue;
  await intentar(`conocimiento ${clave}`, () => api('POST', '/ia/conocimiento', { clave, categoria, tema, valor, palabrasClave, visibleAgente: true, estado: 'vigente' }));
}

console.log('Publicar…');
await intentar('publicar', async () => api('POST', '/ia/publicar', { revision: await revision(), nota: 'Configuración de Aura Clínica Estética' }));
console.log(fallos ? `Terminó con ${fallos} aviso(s).` : 'Listo.');
