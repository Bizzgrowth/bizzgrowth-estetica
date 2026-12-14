/**
 * («El de la revisión»): el texto institucional aprobado por el negocio es el
 * hecho VIGENTE H-038 del cerebro (`conocimiento/cerebro/hechos.json`, su único sitio). Lo lee el motor
 * (ReglaInstitucional) para responder cuando preguntan por el profesional o el negocio. Si el archivo falta o el hecho no
 * está VIGENTE, `null`: la regla no aplica y el turno sigue como antes. Leído una vez.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const HECHO_INSTITUCIONAL = 'H-038';

let cache: { texto: string | null } | null = null;

export function textoInstitucional(): string | null {
  if (cache) return cache.texto;
  const candidatas = [join(process.cwd(), 'conocimiento', 'cerebro', 'hechos.json'), join(__dirname, '..', '..', 'conocimiento', 'cerebro', 'hechos.json')];
  let texto: string | null = null;
  try {
    const ruta = candidatas.find((r) => existsSync(r));
    if (ruta) {
      const hechos = JSON.parse(readFileSync(ruta, 'utf8')) as { id: string; valor: string; estado: string }[];
      const h = hechos.find((x) => x.id === HECHO_INSTITUCIONAL);
      texto = h && h.estado === 'VIGENTE' && h.valor.trim() ? h.valor.trim() : null;
    }
  } catch {
    texto = null;
  }
  cache = { texto };
  return texto;
}
