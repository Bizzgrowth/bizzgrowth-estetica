/*
 * ─── (caso dorado en vivo): cuáles palabras de un nombre son de pila y cuáles apellidos ─────────────
 *
 * Con los nombres seudonimizados, el modelo ve «[NOMBRE_1] [NOMBRE_2] [NOMBRE_3]» y no puede saber si son
 * dos nombres y un apellido o uno y dos. En la corrida, 12 de 79 conversaciones guardaron mal los apellidos
 * («Carolina Ortiz Vela» → apellidos «Vela») y 5 le volvieron a preguntar al cliente lo que ya había dado («Andrea
 * Gómez» → «¿cuáles son tus apellidos?»). El CÓDIGO sí ve los valores: con una lista de nombres de pila frecuentes en
 * Colombia separa el nombre completo como se escribe (primero los nombres, después los apellidos) y se lo dice al modelo
 * por marcador, sin los valores; y corrige un registro que contradiga una separación segura.
 *
 * La lista solo decide cuando no hay duda: los nombres de pila van primero, y la primera palabra que no está en la lista es
 * el primer apellido. Si ninguna palabra o todas están en la lista, no decide (lo confirma el modelo con ella, como antes).
 * Las palabras que son nombre y apellido a la vez («Cruz», «León», «Rosa» como apellido) no están en la lista de pila.
 */
import { normalizar } from '../motor/salida';

const clave = (palabra: string) => normalizar(palabra).replace(/[^a-z]/g, '');

/** Nombres de pila frecuentes en Colombia (mujer y hombre), sin tildes y en minúscula. Pura. */
const DE_PILA: ReadonlySet<string> = new Set(
  `
adriana alejandra alexandra alicia alba amanda amparo ana andrea angela angelica antonia araceli aura aurora beatriz
belen bertha betty blanca brenda brigitte camila candelaria carla carlota carmen carolina catalina cecilia celeste
clara claudia constanza consuelo cristina daniela dayana deisy elena dora doris dulce edith elena eliana elizabeth elsa
emilia emily erika esperanza estefania estela esther eugenia eva fabiola fanny fernanda flor francy gabriela gina gisela
gladys gloria graciela guadalupe heidy helena ines ingrid irene isabel isabela jacqueline janeth jazmin jennifer jenny
jessica jimena johana jhoana yohana yoana joana julia juliana julieta karen karina katalina katherine katerine katerin
kateryn catherine katherin kelly laura leidy lady leticia lida liliana lina linda lizeth lisseth lorena lucia clara luz
magdalena maira mayra manuela marcela maria mariana maribel maricela marina marisol marlene marta martha
melissa mercedes milena miriam monica myriam nancy natalia nathalia nelly nidia nohora nora norma nubia olga paola
patricia paula piedad pilar raquel rocio rosario rosalba ruth sandra sara sarah silvia sofia sonia stella susana tatiana
teresa valentina valeria vanessa veronica victoria viviana wendy ximena yaneth yenny yesica yessica jessika yolanda
yuliana yulieth yuri zulma angeles socorro luciana antonella salome samantha mariajose isabella abigail allison sharon dahiana
alejandro andres antonio camilo carlos cesar cristian daniel david diego eduardo esteban fabian felipe fernando
francisco gabriel german gustavo hector hernan ivan jaime javier jhon john jorge jose juan julian julio leonardo luis
manuel mario martin mateo mauricio miguel nelson nicolas oscar pablo pedro rafael ricardo roberto rodrigo samuel santiago
sebastian sergio simon tomas victor wilson william yeison jhonatan jonathan brayan kevin alexander alberto alvaro
arturo edwin edgar emilio enrique ernesto fredy gilberto guillermo hugo ignacio jairo joaquin libardo lucas marco
orlando ramiro raul ruben saul
`
    .split(/\s+/)
    .filter(Boolean),
);

/** ¿Es un nombre de pila frecuente? («María», «JOHANA», «katerin»). Pura. */
export function esNombreDePila(palabra: string): boolean {
  return DE_PILA.has(clave(palabra));
}

/** Partículas de un apellido compuesto («de la Hoz», «del Valle»): van con el apellido. */
const PARTICULAS: ReadonlySet<string> = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'san', 'santa']);

/**
 * El nombre completo, como se escribe, separado en nombres y apellidos por la lista de pila, o `null` si no hay certeza:
 * 1 a 3 nombres de pila al empezar y, después, al menos un apellido que no esté en la lista. Pura.
 */
export function separarNombreCompleto(palabras: readonly string[]): { nombres: string[]; apellidos: string[] } | null {
  const ws = palabras.filter((w) => w.trim());
  if (ws.length < 2 || ws.length > 6) return null;
  let n = 0;
  while (n < ws.length && n < 3 && esNombreDePila(ws[n]!)) n += 1;
  if (n === 0 || n === ws.length) return null;
  const resto = ws.slice(n);
  const primero = resto.find((w) => !PARTICULAS.has(clave(w)));
  if (!primero || esNombreDePila(primero)) return null;
  return { nombres: ws.slice(0, n), apellidos: resto };
}

/**
 * Lo que el modelo registró (nombres y apellidos), corregido si la lista lo separa con certeza de otra forma. Solo mueve
 * palabras entre los dos campos, en el mismo orden: nunca cambia una palabra. `null`: no hay nada que corregir. Pura.
 */
export function corregirSeparacion(nombres: string | null | undefined, apellidos: string | null | undefined): { nombres: string; apellidos: string } | null {
  const n = (nombres ?? '').trim().split(/\s+/).filter(Boolean);
  const a = (apellidos ?? '').trim().split(/\s+/).filter(Boolean);
  const s = separarNombreCompleto([...n, ...a]);
  if (!s) return null;
  if (s.nombres.join(' ') === n.join(' ') && s.apellidos.join(' ') === a.join(' ')) return null;
  return { nombres: s.nombres.join(' '), apellidos: s.apellidos.join(' ') };
}

/** Una secuencia de marcadores de nombre seguidos («[NOMBRE_1] [NOMBRE_2] de la [NOMBRE_3]»). */
const SECUENCIA = /\[NOMBRE_\d+\](?:\s+(?:(?:de|del|la|las|los|y|san|santa)\s+)*\[NOMBRE_\d+\])+/g;

/**
 * Para el modelo, sin los valores: en cada secuencia de [NOMBRE_n] de lo que ella escribió que la lista separa con certeza,
 * cuáles son los nombres y cuáles los apellidos. `null` si ninguna. Pura.
 */
export function pistaDeNombres(textos: readonly string[], mapa: Readonly<Record<string, string>>): string | null {
  const vistas = new Set<string>();
  const lineas: string[] = [];
  for (const t of textos) {
    for (const m of t.matchAll(SECUENCIA)) {
      const secuencia = m[0].replace(/\s+/g, ' ');
      if (vistas.has(secuencia)) continue;
      vistas.add(secuencia);
      const piezas = secuencia.split(' ');
      const valores = piezas.map((p) => (/^\[NOMBRE_\d+\]$/.test(p) ? mapa[p] : p));
      if (valores.some((v) => v === undefined)) continue;
      const s = separarNombreCompleto(valores as string[]);
      if (!s) continue;
      lineas.push(`${piezas.slice(0, s.nombres.length).join(' ')} | ${piezas.slice(s.nombres.length).join(' ')}`);
    }
  }
  return lineas.length ? `[Aviso del sistema] Nombres | apellidos (así, sin preguntarle): ${lineas.join(' · ')}.` : null;
}
