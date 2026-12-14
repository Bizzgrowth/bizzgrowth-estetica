/**
 * la configuración de la biblioteca de audios aprobados de las asesoras. En su propio
 * archivo (sin importar `Configuracion`) para que `nucleo/configuracion.ts` la lea sin un ciclo de imports.
 *
 * `AGENTE_AUDIOS_BIBLIOTECA`: `apagado` (por defecto, o vacía: ningún audio de la biblioteca sale, el agente
 * se comporta como antes) o `encendido`. Otro valor hace fallar el arranque, como `AGENTE_VOZ`: un error de
 * escritura no puede dejarla encendida. `AGENTE_AUDIOS_MANIFIESTO`: la ruta del manifiesto DENTRO del
 * contenedor (p. ej. `/datos/biblioteca/manifiesto.json`); obligatoria con `encendido` (sin ella, el arranque falla).
 */
export interface ConfiguracionAudios {
  biblioteca: boolean;
  manifiesto: string | null;
}

/** Pura: se prueba sin tocar `process.env`. */
export function configuracionAudios(entorno: Record<string, string | undefined>): ConfiguracionAudios {
  const valor = (entorno['AGENTE_AUDIOS_BIBLIOTECA'] ?? '').trim().toLowerCase() || 'apagado';
  if (valor !== 'apagado' && valor !== 'encendido') {
    throw new Error(`AGENTE_AUDIOS_BIBLIOTECA debe ser «apagado» o «encendido», no «${valor.slice(0, 20)}».`);
  }
  const manifiesto = (entorno['AGENTE_AUDIOS_MANIFIESTO'] ?? '').trim() || null;
  // encendida sin manifiesto es un valor incoherente: el arranque falla (antes solo avisaba).
  if (valor === 'encendido' && !manifiesto) throw new Error('AGENTE_AUDIOS_BIBLIOTECA=encendido necesita AGENTE_AUDIOS_MANIFIESTO (la ruta del manifiesto en el contenedor).');
  return { biblioteca: valor === 'encendido', manifiesto };
}
