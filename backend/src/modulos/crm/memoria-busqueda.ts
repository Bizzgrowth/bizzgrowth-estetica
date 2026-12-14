/**
 * cuánto guarda la API, en su memoria, lo descifrado para buscar por nombre o celular
 * (Leads y Clientes). En la base todo sigue cifrado; esto es solo la copia en claro que la API arma para poder buscar.
 *
 * `CRM_BUSQUEDA_MEMORIA_MIN` (minutos sin uso, entero de 0 a 60; por defecto 15):
 *  - 15: la primera búsqueda descifra a todos (~0,2 s con los leads de producción) y las siguientes salen de la memoria
 *    (~70 ms). Tras 15 min sin que nadie mire la lista, la API la suelta;
 *  - 0: no se guarda nada: cada búsqueda descifra a todos otra vez (más lenta, sobre todo con muchos leads).
 * Un valor mal escrito deja los 15 por defecto (no tumba la API por esto). Se lee en cada petición: basta cambiar el
 * `.env` y recrear el contenedor de la API, sin desplegar código.
 */
export const VARIABLE_MEMORIA_BUSQUEDA = 'CRM_BUSQUEDA_MEMORIA_MIN';
export const MINUTOS_MEMORIA_POR_DEFECTO = 15;
export const MINUTOS_MEMORIA_MAXIMO = 60;

export function minutosMemoriaBusqueda(entorno: NodeJS.ProcessEnv = process.env): number {
  const texto = (entorno[VARIABLE_MEMORIA_BUSQUEDA] ?? '').trim();
  if (!texto) return MINUTOS_MEMORIA_POR_DEFECTO;
  const n = Number(texto);
  return Number.isInteger(n) && n >= 0 && n <= MINUTOS_MEMORIA_MAXIMO ? n : MINUTOS_MEMORIA_POR_DEFECTO;
}
