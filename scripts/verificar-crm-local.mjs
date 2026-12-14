// Humo del CRM levantado con ./instalar.sh: entra con los tres usuarios de la semilla (credenciales de .env o del entorno).
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ENV = Object.fromEntries(
  (existsSync(fileURLToPath(new URL('../.env', import.meta.url))) ? readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8') : '')
    .split('\n').filter((l) => /^[A-Z_0-9]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const dato = (clave, defecto) => process.env[clave] ?? ENV[clave] ?? defecto;
const base = process.env.API_URL ?? `http://127.0.0.1:${dato('API_PUERTO', '4000')}`;

async function llamar(ruta, { token, cuenta, metodo = 'GET', cuerpo } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cuenta) headers['X-Cuenta-Id'] = cuenta;
  const respuesta = await fetch(`${base}${ruta}`, { method: metodo, headers, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const texto = await respuesta.text();
  const json = texto ? JSON.parse(texto) : {};
  return { estado: respuesta.status, json };
}

async function entrar(rol) {
  const email = dato(`SEED_${rol}_EMAIL`, { OWNER: 'owner@crm.local', ADMIN: 'admin@crm.local', ASESORA: 'asesora@crm.local' }[rol]);
  const respuesta = await llamar('/api/sesion', { metodo: 'POST', cuerpo: { email, contrasena: dato(`SEED_${rol}_PASSWORD`, 'Cambiar-local-12') } });
  if (respuesta.estado !== 201 && respuesta.estado !== 200) throw new Error(`login ${email} ${respuesta.estado} ${JSON.stringify(respuesta.json)}`);
  return respuesta.json;
}

function exigir(condicion, mensaje) {
  if (!condicion) throw new Error(mensaje);
}

const asesora = await entrar('ASESORA');
const admin = await entrar('ADMIN');
const owner = await entrar('OWNER');
const cuenta = asesora.usuario.cuentaId;
exigir(asesora.usuario.rol === 'user', 'la asesora no es user');
exigir(admin.usuario.rol === 'admin', 'admin no es admin');
exigir(owner.usuario.rol === 'owner', 'owner no es owner');

const cuentasAsesora = await llamar('/api/cuentas', { token: asesora.accessToken });
exigir(cuentasAsesora.estado === 403 && cuentasAsesora.json.codigo === 'prohibido', 'user no debe listar cuentas');

const procsUser = await llamar('/api/servicios', { token: asesora.accessToken, cuenta });
exigir(procsUser.estado === 200, 'user no lista servicios');
exigir(procsUser.json.items.every((item) => !Object.hasOwn(item, 'precioReferenciaCop')), 'el user recibió un precio');
const procsAdmin = await llamar('/api/servicios', { token: admin.accessToken, cuenta });
exigir(procsAdmin.json.items.some((item) => item.precioReferenciaCop === 4500000), 'el admin no ve el precio interno');

const ajusteUser = await llamar('/api/ajustes/cuenta', { token: asesora.accessToken, cuenta, metodo: 'PATCH', cuerpo: { tono: 'formal', costoAsesoriaCop: 1, textoIdentificacion: 'Soy inteligencia artificial de prueba local.', botPausado: false, umbralRecurrenteMeses: 12, capacidadDia: 40 } });
exigir(ajusteUser.estado === 403, 'user no debe editar ajustes');

const ajena = await llamar('/api/cuentas', { token: owner.accessToken, metodo: 'POST', cuerpo: { nombre: `Cuenta ajena ${Date.now()}` } });
exigir(ajena.estado === 201 || ajena.estado === 200, `owner no creó cuenta ${ajena.estado}`);
const clienteAjeno = await llamar('/api/clientes', {
  token: owner.accessToken,
  cuenta: ajena.json.id,
  metodo: 'POST',
  cuerpo: { nombres: 'Otra', primerApellido: 'Cuenta', telefono: '3009998877', canalOrigen: 'local', modoComunicacion: 'calido', estado: 'activo' },
});
exigir(clienteAjeno.estado === 201 || clienteAjeno.estado === 200, `no creó cliente ajeno ${clienteAjeno.estado} ${JSON.stringify(clienteAjeno.json)}`);
const cruce = await llamar(`/api/clientes/${clienteAjeno.json.id}`, { token: asesora.accessToken, cuenta });
exigir(cruce.estado === 404 && cruce.json.codigo === 'no_encontrado', `el aislamiento falló ${cruce.estado}`);

const lead = await llamar('/api/leads', { token: asesora.accessToken, cuenta });
const hilo = await llamar('/api/conversaciones', { token: asesora.accessToken, cuenta, metodo: 'POST', cuerpo: { leadId: lead.json.items[0].id, texto: '¿cuánto vale el servicio básico?' } });
exigir(hilo.estado === 201 || hilo.estado === 200, `hilo ${hilo.estado} ${JSON.stringify(hilo.json)}`);
const respuesta = hilo.json.respuesta.contenido;
exigir(respuesta.includes('inteligencia artificial'), 'no se identificó como IA');
exigir(!respuesta.includes('4500000') && !respuesta.includes('4.500.000'), 'se filtró el precio del servicio');
exigir(respuesta.includes('150000'), 'no dijo el valor de la asesoría');
const negocio = await llamar(`/api/conversaciones/${hilo.json.conversacion.id}/mensajes`, { token: asesora.accessToken, cuenta, metodo: 'POST', cuerpo: { texto: 'ACEPTO, pero tengo mucho dolor y sangrado' } });
exigir(negocio.json.conversacion.estado === 'escalada', 'no escaló el síntoma');
exigir(!/diagn[oó]stico|ibuprofeno/i.test(negocio.json.respuesta.contenido), 'dio una conducta negocio');

console.log('CRM local verificado');
