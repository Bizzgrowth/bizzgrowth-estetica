import { TelefonoColombia } from '../../comun/contratos';

/**
 * El teléfono con el que el CRM identifica a una persona (v-07, control de
 * duplicados).
 *
 * El hash que busca leads y clientes (`telefono_hash`) se calcula sobre este
 * texto, así que tiene que salir igual escriba como escriba la persona o el
 * sistema de al lado. Regla, en este orden:
 *
 *  1. Solo dígitos, espacios, paréntesis, guiones, puntos y un «+» inicial; si
 *     no, no es un teléfono (`null`).
 *  2. Sin «+» y empezando por «00» (prefijo internacional marcado a mano), se
 *     quita el «00» y se trata como si llevara «+».
 *  3. Si no lleva «+», o lleva «+57», se le pasa **el mismo validador del alta
 *     manual** (`TelefonoColombia`, contratos/src/validar.ts): un celular
 *     colombiano queda `+57` + 10 dígitos. Así «300 123 4567»,
 *     «+57 300 123 4567», «573001234567» y «(300)1234567» dan lo mismo.
 *  4. Si no es un celular colombiano, se conserva en E.164 tal cual:
 *     `+<dígitos>`, sin empezar por 0: con «+», de 2 a 15 dígitos, lo mismo que
 *     admite Chatwoot (`contact.rb:56`, A14); sin «+», de 8 a 15, porque un
 *     número corto sin prefijo no dice de dónde es. Es determinista y no adivina
 *     el país: un E.164 de otro país que ya traía «+» no se reinterpreta como
 *     colombiano (Chatwoot siempre entrega E.164 con «+»,
 *     `app/models/contact.rb:54-56` de v4.17.1), y un fijo colombiano con
 *     «+57» (601…) queda igual que lo tiene Chatwoot.
 *
 * Lo que Chatwoot entrega ya está en esta forma: para los leads que abrió el
 * agente, normalizar no cambia el hash (lo comprueba el informe
 * de duplicados con `hashDistinto` antes de desplegar).
 */
export function normalizarTelefono(entrada: string): string | null {
  const limpio = entrada.trim();
  if (!limpio || !/^\+?[\d\s().-]+$/.test(limpio)) return null;
  let digitos = limpio.replace(/\D/g, '');
  let conMas = limpio.startsWith('+');
  if (!conMas && digitos.startsWith('00')) {
    digitos = digitos.slice(2);
    conMas = true;
  }
  if (!conMas || digitos.startsWith('57')) {
    const colombiano = TelefonoColombia.parse(conMas ? `+${digitos}` : digitos);
    if (colombiano) return colombiano.e164;
  }
  if (!(conMas ? /^[1-9]\d{1,14}$/ : /^[1-9]\d{7,14}$/).test(digitos)) return null;
  return `+${digitos}`;
}

/**
 * La identidad de quien escribe: su teléfono normalizado o, sin teléfono
 * (DM de Instagram o Facebook), `chatwoot:<id del contacto>`, que es estable.
 * La misma regla para el alta del agente (`interno/casos-agente-interno.ts`)
 * y para el cruce de conversaciones (`crm/conversaciones-derivadas.ts`): si
 * difirieran, la conversación no encontraría a su lead.
 */
export function identidadDeContacto(telefono: string | null | undefined, contactoId: string | number | null | undefined): string | null {
  const normalizado = telefono ? normalizarTelefono(telefono) : null;
  if (normalizado) return normalizado;
  if (contactoId === null || contactoId === undefined || String(contactoId).trim() === '') return null;
  return `chatwoot:${String(contactoId).trim()}`;
}
