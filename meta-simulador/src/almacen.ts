import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Configuracion } from './configuracion';
import type { EstadoMeta } from './meta/formato';
import type { Opcion } from './meta/envio';
import type { PlantillaRenderizada } from './meta/plantillas';
import { CLIENTES } from './clientes';

/**
 * Estado del simulador: en memoria y en `DATOS_DIR/estado.json` (volumen).
 * Solo datos sintéticos. Política de olvido: lo que pasa de `TTL_HORAS` se
 * borra al arrancar y cada 10 minutos (README ).
 */

export interface Cliente {
  /** Solo dígitos (wa_id). */
  telefono: string;
  nombre: string;
  creado: string;
  /** Siempre true: solo existen los clientes fijas de src/clientes.ts. */
  fija?: boolean;
}

export interface Medio {
  id: string;
  mime: string;
  /** sha256 en hex del archivo. `[VERIFICAR]` el formato de Meta. */
  sha256: string;
  tamano: number;
  nombre: string;
  /** `muestra:<archivo>` o `media/<id>` (relativo a DATOS_DIR). */
  ruta: string;
  creado: string;
}

export interface Entrega {
  estado: 'pendiente' | 'entregado' | 'error';
  intentos: number;
  codigo?: number | null;
  detalle?: string;
  en?: string;
}

export type TipoMensaje =
  | 'texto'
  | 'imagen'
  | 'audio'
  | 'video'
  | 'documento'
  | 'sticker'
  | 'boton'
  | 'respuesta_interactiva'
  | 'plantilla'
  | 'interactivo';

export interface Mensaje {
  wamid: string;
  /** Teléfono del cliente (dígitos), en las dos direcciones. */
  telefono: string;
  /** entrante = cliente → negocio (webhook a Chatwoot); saliente = negocio → cliente (llamada de Chatwoot). */
  direccion: 'entrante' | 'saliente';
  creado: string;
  tipo: TipoMensaje;
  texto?: string;
  pie?: string;
  mediaId?: string;
  link?: string;
  nombreArchivo?: string;
  voz?: boolean;
  plantilla?: PlantillaRenderizada;
  subtipo?: 'button' | 'list';
  opciones?: Opcion[];
  botonLista?: string;
  respondeA?: string | null;
  /** Mensajes del negocio ya respondidos con un botón: wamid de la respuesta. */
  respondidoCon?: string;
  // --- entrantes
  /** Bytes exactos enviados a Chatwoot: un reintento reenvía lo mismo (misma firma, mismo wamid). */
  cuerpoCrudo?: string;
  entrega?: Entrega;
  idempotencia?: string;
  // --- salientes
  estados?: Partial<Record<EstadoMeta, string>>;
  /** Último resultado de entregar un estado a Chatwoot. */
  entregaEstados?: Entrega;
  errorEstado?: { code: number; title: string; details: string };
}

export interface Traza {
  en: string;
  tipo: 'graph' | 'webhook' | 'media' | 'sistema';
  metodo?: string;
  ruta?: string;
  codigo?: number | null;
  wamid?: string;
  intentos?: number;
  detalle?: string;
}

export interface Estado {
  version: number;
  clientes: Cliente[];
  mensajes: Mensaje[];
  medios: Medio[];
  trazas: Traza[];
}

export const CLIENTES_FIJAS = CLIENTES;

const MAX_MENSAJES = 5000;
const MAX_TRAZAS = 1000;

export class Almacen {
  private estado: Estado = { version: 0, clientes: [], mensajes: [], medios: [], trazas: [] };
  private temporizador: NodeJS.Timeout | null = null;
  private readonly archivo: string;
  readonly dirMedia: string;

  constructor(
    private readonly conf: Configuracion,
    private readonly reloj: () => Date = () => new Date(),
    private readonly registrar: (linea: string) => void = (l) => console.log(l),
  ) {
    this.archivo = join(conf.datosDir, 'estado.json');
    this.dirMedia = join(conf.datosDir, 'media');
  }

  /** Carga el archivo; si está corrupto lo aparta y arranca vacío. */
  cargar(): void {
    mkdirSync(this.dirMedia, { recursive: true });
    if (existsSync(this.archivo)) {
      try {
        const leido = JSON.parse(readFileSync(this.archivo, 'utf8')) as Partial<Estado>;
        this.estado = {
          version: Number(leido.version) || 0,
          clientes: Array.isArray(leido.clientes) ? leido.clientes : [],
          mensajes: Array.isArray(leido.mensajes) ? leido.mensajes : [],
          medios: Array.isArray(leido.medios) ? leido.medios : [],
          trazas: Array.isArray(leido.trazas) ? leido.trazas : [],
        };
      } catch (error) {
        const apartado = `${this.archivo}.corrupto-${this.reloj().toISOString().replace(/[:.]/g, '-')}`;
        renameSync(this.archivo, apartado);
        this.registrar(`[sistema] estado.json ilegible (${(error as Error).message}); apartado en ${apartado}; se arranca vacío`);
      }
    }
    // Solo los clientes fijas, con su nombre fijo (también si el archivo traía otras).
    const ahora = this.reloj().toISOString();
    this.estado.clientes = CLIENTES_FIJAS.map((f) => ({
      ...f,
      creado: this.estado.clientes.find((p) => p.telefono === f.telefono)?.creado ?? ahora,
      fija: true,
    }));
    this.purgar();
    this.guardarYa();
  }

  get version(): number {
    return this.estado.version;
  }

  instantanea(): Estado {
    return this.estado;
  }

  cliente(telefono: string): Cliente | undefined {
    return this.estado.clientes.find((p) => p.telefono === telefono);
  }

  mensaje(wamid: string): Mensaje | undefined {
    return this.estado.mensajes.find((m) => m.wamid === wamid);
  }

  mensajesDe(telefono: string): Mensaje[] {
    return this.estado.mensajes.filter((m) => m.telefono === telefono);
  }

  medio(id: string): Medio | undefined {
    return this.estado.medios.find((m) => m.id === id);
  }

  porIdempotencia(clave: string): Mensaje | undefined {
    return this.estado.mensajes.find((m) => m.idempotencia === clave);
  }

  /** Única forma de mutar: sube la versión (la página la sondea) y agenda el guardado. */
  cambiar<T>(fn: (estado: Estado) => T): T {
    const r = fn(this.estado);
    this.estado.version += 1;
    if (this.estado.mensajes.length > MAX_MENSAJES) this.estado.mensajes.splice(0, this.estado.mensajes.length - MAX_MENSAJES);
    this.agendarGuardado();
    return r;
  }

  traza(t: Omit<Traza, 'en'>): void {
    const linea: Traza = { en: this.reloj().toISOString(), ...t };
    this.estado.trazas.push(linea);
    if (this.estado.trazas.length > MAX_TRAZAS) this.estado.trazas.splice(0, this.estado.trazas.length - MAX_TRAZAS);
    this.registrar(
      `[${linea.tipo}] ${[linea.metodo, linea.ruta].filter(Boolean).join(' ')} → ${linea.codigo ?? '-'}` +
        `${linea.wamid ? ` wamid=${linea.wamid}` : ''}${linea.intentos ? ` intentos=${linea.intentos}` : ''}${linea.detalle ? ` · ${linea.detalle}` : ''}`,
    );
    this.agendarGuardado();
  }

  /** Borra lo que pasó del TTL (mensajes, medios con su archivo, trazas). */
  purgar(): number {
    const corte = this.reloj().getTime() - this.conf.ttlHoras * 3600_000;
    const viejo = (iso: string) => new Date(iso).getTime() < corte;
    const antes = this.estado.mensajes.length + this.estado.medios.length;
    this.estado.mensajes = this.estado.mensajes.filter((m) => !viejo(m.creado));
    for (const m of this.estado.medios.filter((x) => viejo(x.creado))) this.borrarArchivo(m);
    this.estado.medios = this.estado.medios.filter((m) => !viejo(m.creado));
    this.estado.trazas = this.estado.trazas.filter((t) => !viejo(t.en));
    const borrados = antes - (this.estado.mensajes.length + this.estado.medios.length);
    if (borrados > 0) {
      this.estado.version += 1;
      this.agendarGuardado();
    }
    return borrados;
  }

  /** «Borrar todo» de la página: conversaciones, adjuntos y trazas. Los clientes fijas quedan. */
  borrarTodo(): void {
    for (const m of this.estado.medios) this.borrarArchivo(m);
    this.cambiar((e) => {
      e.mensajes = [];
      e.medios = [];
      e.trazas = [];
    });
  }

  rutaMedio(m: Medio): string {
    return m.ruta.startsWith('muestra:') ? join(this.conf.muestrasDir, m.ruta.slice('muestra:'.length)) : join(this.conf.datosDir, m.ruta);
  }

  private borrarArchivo(m: Medio): void {
    if (m.ruta.startsWith('media/')) rmSync(join(this.conf.datosDir, m.ruta), { force: true });
  }

  private agendarGuardado(): void {
    if (this.temporizador) return;
    this.temporizador = setTimeout(() => {
      this.temporizador = null;
      this.guardarYa();
    }, 200);
    this.temporizador.unref();
  }

  /** Escritura atómica: archivo temporal y `rename`. */
  guardarYa(): void {
    if (this.temporizador) {
      clearTimeout(this.temporizador);
      this.temporizador = null;
    }
    const tmp = `${this.archivo}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.estado));
    renameSync(tmp, this.archivo);
  }
}
