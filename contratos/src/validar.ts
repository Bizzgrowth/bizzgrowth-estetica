import { aplanarDetalles, type DetalleCampo } from './errores';
import {
  CANALES,
  ESTADOS_CLIENTE,
  MODOS_COMUNICACION,
  NOTA_INTERACCION_MAX,
  RESULTADOS_INTERACCION,
  SEXOS,
  TIPOS_CITA,
  TIPOS_DOCUMENTO,
  TIPOS_INTERACCION,
  type Canal,
  type EditarLeadEntrada,
  type ResultadoInteraccion,
  type TipoInteraccion,
  type EstadoCliente,
  type ModoComunicacion,
  type SexoGenero,
  type TipoCita,
  type TipoDocumento,
} from './modelo';
import { esNombreRol, type CodigoRolNegocio, type NombreRol } from './permisos';
import { fechaTareaValida } from './tareas-contacto';
import { rolDeCuentaPorCodigo } from './roles-de-cuenta';

/**
 * Largo mínimo y máximo de los textos de un cliente. Una sola fuente: la API los exige (`ValidadorCliente`) y el
 * formulario del panel los pone en cada campo, así quien escribe de más lo ve en el campo y no al guardar.
 */
export const LIMITES_CLIENTE = {
  nombres: { min: 2, max: 80 },
  primerApellido: { min: 2, max: 80 },
  segundoApellido: { min: 2, max: 80 },
  direccion: { min: 4, max: 300 },
  notasComerciales: { min: 0, max: 2000 },
} as const;

/** Largo mínimo y máximo de los textos de un lead; misma regla que `LIMITES_CLIENTE` (`ValidadorLead`, `ValidadorEditarLead`). */
export const LIMITES_LEAD = {
  nombre: { min: 2, max: 160 },
  notas: { min: 0, max: 2000 },
  utm: { min: 0, max: 120 },
} as const;

export class TelefonoColombia {
  readonly e164: string;
  private constructor(e164: string) {
    this.e164 = e164;
  }
  static parse(entrada: string): TelefonoColombia | null {
    const limpio = entrada.trim();
    if (!/^\+?[\d\s()-]+$/.test(limpio)) return null;
    const digitos = limpio.replace(/\D/g, '');
    let nacional = digitos;
    if (nacional.startsWith('57') && nacional.length === 12) nacional = nacional.slice(2);
    if (nacional.length !== 10 || !nacional.startsWith('3')) return null;
    return new TelefonoColombia(`+57${nacional}`);
  }
}

export class DocumentoColombia {
  /**
   * CC, CE y TI: solo dígitos, de 6 a 10. Pasaporte (PA, «Sí, aceptar
   * letras en PA»): letras y números, de 5 a 20, sin espacios ni signos, guardado en MAYÚSCULA. Sin tipo, la regla
   * de los dígitos (la búsqueda por documento del CRM no sabe el tipo).
   */
  static parse(entrada: string, tipo: TipoDocumento | null = null): string | null {
    const limpio = entrada.trim();
    if (tipo === 'PA') return /^[A-Za-z0-9]{5,20}$/.test(limpio) ? limpio.toUpperCase() : null;
    if (!/^\d{6,10}$/.test(limpio)) return null;
    return limpio;
  }

  /** El mensaje para quien escribe un documento que `parse` no acepta. */
  static mensaje(tipo: TipoDocumento | null): string {
    return tipo === 'PA' ? 'Pasaporte: letras y números, entre 5 y 20, sin espacios ni signos.' : 'Solo dígitos, entre 6 y 10, sin puntos ni espacios.';
  }
}

export class Correo {
  static parse(entrada: string): string | null {
    const limpio = entrada.trim().toLowerCase();
    if (limpio.length < 6 || limpio.length > 200) return null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(limpio)) return null;
    return limpio;
  }
}

export class Contrasena {
  static parse(entrada: string): string | null {
    if (typeof entrada !== 'string') return null;
    if (entrada.length < 12 || entrada.length > 200) return null;
    return entrada;
  }
}

export class FechaNacimiento {
  static parse(entrada: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entrada)) return null;
    const fecha = new Date(`${entrada}T00:00:00.000Z`);
    if (Number.isNaN(fecha.getTime())) return null;
    if (fecha.toISOString().slice(0, 10) !== entrada) return null;
    if (entrada < '1900-01-01') return null;
    const hoy = new Date().toISOString().slice(0, 10);
    if (entrada > hoy) return null;
    return entrada;
  }
}

export class MarcasPrecio {
  variantes(valor: number): string[] {
    if (!Number.isInteger(valor) || valor <= 0) return [];
    const plano = String(valor);
    const puntos = plano.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return [plano, puntos, `$${puntos}`, `$ ${puntos}`];
  }
}

abstract class ValidadorBase {
  protected readonly detalles: DetalleCampo[] = [];
  protected exigir(condicion: boolean, campo: string, mensaje: string): void {
    if (!condicion) this.detalles.push({ campo, mensaje });
  }
  protected texto(valor: unknown, campo: string, minimo: number, maximo: number, obligatorio: boolean): string {
    if (valor === undefined || valor === null || valor === '') {
      this.exigir(!obligatorio, campo, 'Campo obligatorio.');
      return '';
    }
    if (typeof valor !== 'string') {
      this.exigir(false, campo, 'Debe ser texto.');
      return '';
    }
    const limpio = valor.trim();
    this.exigir(limpio.length >= minimo && limpio.length <= maximo, campo, `Entre ${minimo} y ${maximo} caracteres.`);
    return limpio;
  }
  protected unoDe<T extends string>(valor: unknown, campo: string, opciones: readonly T[], obligatorio: boolean): T | null {
    if (valor === undefined || valor === null || valor === '') {
      this.exigir(!obligatorio, campo, 'Campo obligatorio.');
      return null;
    }
    if (typeof valor !== 'string' || !(opciones as readonly string[]).includes(valor)) {
      this.exigir(false, campo, `Valor no permitido. Usa: ${opciones.join(', ')}.`);
      return null;
    }
    return valor as T;
  }
}

export interface ClienteEntrada {
  nombres: string;
  primerApellido: string;
  segundoApellido: string | null;
  tipoDocumento: TipoDocumento | null;
  documento: string | null;
  telefono: string;
  email: string | null;
  fechaNacimiento: string | null;
  sexoGenero: SexoGenero | null;
  direccion: string | null;
  canalOrigen: Canal;
  notasComerciales: string | null;
  modoComunicacion: ModoComunicacion;
  estado: EstadoCliente;
}

export class ValidadorCliente extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: ClienteEntrada | null } {
    const origen = this.objeto(cuerpo);
    const nombres = this.texto(origen.nombres, 'nombres', LIMITES_CLIENTE.nombres.min, LIMITES_CLIENTE.nombres.max, true);
    const primerApellido = this.texto(origen.primerApellido, 'primerApellido', LIMITES_CLIENTE.primerApellido.min, LIMITES_CLIENTE.primerApellido.max, true);
    const segundo = this.texto(origen.segundoApellido, 'segundoApellido', LIMITES_CLIENTE.segundoApellido.min, LIMITES_CLIENTE.segundoApellido.max, false);
    const tipoDocumento = this.unoDe(origen.tipoDocumento, 'tipoDocumento', TIPOS_DOCUMENTO, false);
    const documento = this.documento(origen.documento, tipoDocumento);
    const telefono = this.telefono(origen.telefono, true);
    const email = this.correo(origen.email, false);
    const fechaNacimiento = this.fecha(origen.fechaNacimiento);
    const sexoGenero = this.unoDe(origen.sexoGenero, 'sexoGenero', SEXOS, false);
    const direccion = this.texto(origen.direccion, 'direccion', LIMITES_CLIENTE.direccion.min, LIMITES_CLIENTE.direccion.max, false);
    const canalOrigen = this.unoDe(origen.canalOrigen ?? 'local', 'canalOrigen', CANALES, true) ?? 'local';
    const notas = this.texto(origen.notasComerciales, 'notasComerciales', LIMITES_CLIENTE.notasComerciales.min, LIMITES_CLIENTE.notasComerciales.max, false);
    const modo = this.unoDe(origen.modoComunicacion ?? 'calido', 'modoComunicacion', MODOS_COMUNICACION, true) ?? 'calido';
    const estado = this.unoDe(origen.estado ?? 'activo', 'estado', ESTADOS_CLIENTE, true) ?? 'activo';
    if (this.detalles.length > 0) return { detalles: this.detalles, valor: null };
    return {
      detalles: [],
      valor: {
        nombres,
        primerApellido,
        segundoApellido: segundo || null,
        tipoDocumento,
        documento,
        telefono: telefono ?? '',
        email,
        fechaNacimiento,
        sexoGenero,
        direccion: direccion || null,
        canalOrigen,
        notasComerciales: notas || null,
        modoComunicacion: modo,
        estado,
      },
    };
  }
  protected objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      this.exigir(false, 'cuerpo', 'El cuerpo debe ser un objeto.');
      return {};
    }
    return cuerpo as Record<string, unknown>;
  }
  protected telefono(valor: unknown, obligatorio: boolean): string | null {
    if (valor === undefined || valor === null || valor === '') {
      this.exigir(!obligatorio, 'telefono', 'Campo obligatorio.');
      return null;
    }
    if (typeof valor !== 'string') {
      this.exigir(false, 'telefono', 'Debe ser texto.');
      return null;
    }
    const telefono = TelefonoColombia.parse(valor);
    this.exigir(telefono !== null, 'telefono', 'Celular colombiano de 10 dígitos, con o sin +57.');
    return telefono?.e164 ?? null;
  }
  protected documento(valor: unknown, tipo: TipoDocumento | null): string | null {
    if (valor === undefined || valor === null || valor === '') {
      this.exigir(tipo === null, 'documento', 'Si indicas el tipo de documento, escribe el número.');
      return null;
    }
    if (typeof valor !== 'string') {
      this.exigir(false, 'documento', 'Debe ser texto.');
      return null;
    }
    const documento = DocumentoColombia.parse(valor, tipo);
    this.exigir(documento !== null, 'documento', DocumentoColombia.mensaje(tipo));
    this.exigir(tipo !== null, 'tipoDocumento', 'Indica el tipo de documento.');
    return documento;
  }
  protected correo(valor: unknown, obligatorio: boolean): string | null {
    if (valor === undefined || valor === null || valor === '') {
      this.exigir(!obligatorio, 'email', 'Campo obligatorio.');
      return null;
    }
    if (typeof valor !== 'string') {
      this.exigir(false, 'email', 'Debe ser texto.');
      return null;
    }
    const correo = Correo.parse(valor);
    this.exigir(correo !== null, 'email', 'Correo no válido.');
    return correo;
  }
  protected fecha(valor: unknown): string | null {
    if (valor === undefined || valor === null || valor === '') return null;
    if (typeof valor !== 'string') {
      this.exigir(false, 'fechaNacimiento', 'Usa el formato AAAA-MM-DD.');
      return null;
    }
    const fecha = FechaNacimiento.parse(valor);
    this.exigir(fecha !== null, 'fechaNacimiento', 'Fecha real, entre 1900 y hoy, formato AAAA-MM-DD.');
    return fecha;
  }
}

export interface ClienteParcial extends Partial<ClienteEntrada> {}

export class ValidadorClienteParcial extends ValidadorCliente {
  override validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: ClienteEntrada | null } {
    const origen = this.objeto(cuerpo);
    if (this.detalles.length > 0) return { detalles: this.detalles, valor: null };
    const completo = {
      nombres: origen.nombres ?? 'Aa',
      primerApellido: origen.primerApellido ?? 'Aa',
      segundoApellido: origen.segundoApellido,
      tipoDocumento: origen.tipoDocumento,
      documento: origen.documento,
      telefono: origen.telefono ?? '3000000000',
      email: origen.email,
      fechaNacimiento: origen.fechaNacimiento,
      sexoGenero: origen.sexoGenero,
      direccion: origen.direccion,
      canalOrigen: origen.canalOrigen ?? 'local',
      notasComerciales: origen.notasComerciales,
      modoComunicacion: origen.modoComunicacion ?? 'calido',
      estado: origen.estado ?? 'activo',
    };
    const interno = new ValidadorCliente();
    const resultado = interno.validar(completo);
    const presentes = new Set(Object.keys(origen));
    const relacionados = new Set(presentes);
    if (presentes.has('documento')) relacionados.add('tipoDocumento');
    if (presentes.has('tipoDocumento')) relacionados.add('documento');
    const detalles = resultado.detalles.filter((detalle) => relacionados.has(detalle.campo));
    if (detalles.length > 0 || !resultado.valor) return { detalles, valor: null };
    const parcial: ClienteParcial = {};
    if (presentes.has('nombres')) parcial.nombres = resultado.valor.nombres;
    if (presentes.has('primerApellido')) parcial.primerApellido = resultado.valor.primerApellido;
    if (presentes.has('segundoApellido')) parcial.segundoApellido = resultado.valor.segundoApellido;
    if (presentes.has('tipoDocumento')) parcial.tipoDocumento = resultado.valor.tipoDocumento;
    if (presentes.has('documento')) parcial.documento = resultado.valor.documento;
    if (presentes.has('telefono')) parcial.telefono = resultado.valor.telefono;
    if (presentes.has('email')) parcial.email = resultado.valor.email;
    if (presentes.has('fechaNacimiento')) parcial.fechaNacimiento = resultado.valor.fechaNacimiento;
    if (presentes.has('sexoGenero')) parcial.sexoGenero = resultado.valor.sexoGenero;
    if (presentes.has('direccion')) parcial.direccion = resultado.valor.direccion;
    if (presentes.has('canalOrigen')) parcial.canalOrigen = resultado.valor.canalOrigen;
    if (presentes.has('notasComerciales')) parcial.notasComerciales = resultado.valor.notasComerciales;
    if (presentes.has('modoComunicacion')) parcial.modoComunicacion = resultado.valor.modoComunicacion;
    if (presentes.has('estado')) parcial.estado = resultado.valor.estado;
    if (Object.keys(parcial).length === 0) {
      return { detalles: [{ campo: 'cuerpo', mensaje: 'No hay campos para actualizar.' }], valor: null };
    }
    return { detalles: [], valor: parcial as ClienteEntrada };
  }
}

export interface LeadEntrada {
  nombre: string;
  telefono: string;
  canal: Canal;
  notas: string | null;
  /**
   * Atribución de origen. Se escribe en el primer contacto y ya no
   * cambia: si se pudiera reescribir, el reporte de conversión por origen
   * mediría lo que alguien decidió después, no de dónde vino el cliente.
   * Sin UTM, el origen es «organico».
   */
  utmOrigen: string;
  utmCampana: string | null;
}

export class ValidadorLead extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: LeadEntrada | null } {
    const origen = this.objeto(cuerpo);
    const nombre = this.texto(origen.nombre, 'nombre', LIMITES_LEAD.nombre.min, LIMITES_LEAD.nombre.max, true);
    const telefono = this.telefonoObligatorio(origen.telefono);
    const canal = this.unoDe(origen.canal ?? 'local', 'canal', CANALES, true) ?? 'local';
    const notas = this.texto(origen.notas, 'notas', LIMITES_LEAD.notas.min, LIMITES_LEAD.notas.max, false);
    // «orgánico» por defecto: un lead sin UTM tiene origen conocido —llegó por
    // su cuenta—, que no es lo mismo que origen desconocido.
    const utmOrigen = this.texto(origen.utmOrigen, 'utmOrigen', LIMITES_LEAD.utm.min, LIMITES_LEAD.utm.max, false) || 'organico';
    const utmCampana = this.texto(origen.utmCampana, 'utmCampana', LIMITES_LEAD.utm.min, LIMITES_LEAD.utm.max, false);
    if (this.detalles.length > 0 || !telefono) return { detalles: this.detalles, valor: null };
    return {
      detalles: [],
      valor: { nombre, telefono, canal, notas: notas || null, utmOrigen, utmCampana: utmCampana || null },
    };
  }
  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      this.exigir(false, 'cuerpo', 'El cuerpo debe ser un objeto.');
      return {};
    }
    return cuerpo as Record<string, unknown>;
  }
  private telefonoObligatorio(valor: unknown): string | null {
    if (typeof valor !== 'string') {
      this.exigir(false, 'telefono', 'Celular colombiano de 10 dígitos, con o sin +57.');
      return null;
    }
    const telefono = TelefonoColombia.parse(valor);
    this.exigir(telefono !== null, 'telefono', 'Celular colombiano de 10 dígitos, con o sin +57.');
    return telefono?.e164 ?? null;
  }
}

/** `PATCH /api/leads/:id`. Solo valida lo que llega; vacío es 422. */
export class ValidadorEditarLead extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: EditarLeadEntrada | null } {
    const origen: Record<string, unknown> = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const valor: EditarLeadEntrada = {};
    if (origen.nombre !== undefined) valor.nombre = this.texto(origen.nombre, 'nombre', LIMITES_LEAD.nombre.min, LIMITES_LEAD.nombre.max, true);
    if (origen.telefono !== undefined) {
      const telefono = typeof origen.telefono === 'string' ? TelefonoColombia.parse(origen.telefono) : null;
      this.exigir(telefono !== null, 'telefono', 'Celular colombiano de 10 dígitos, con o sin +57.');
      if (telefono) valor.telefono = telefono.e164;
    }
    if (origen.correo !== undefined) {
      if (origen.correo === null || origen.correo === '') valor.correo = null;
      else {
        const correo = typeof origen.correo === 'string' ? Correo.parse(origen.correo) : null;
        this.exigir(correo !== null, 'correo', 'Correo no válido.');
        if (correo) valor.correo = correo;
      }
    }
    if (origen.servicioInteresId !== undefined) {
      if (origen.servicioInteresId === null || origen.servicioInteresId === '') valor.servicioInteresId = null;
      else {
        const id = origen.servicioInteresId;
        const valido = typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
        this.exigir(valido, 'servicioInteresId', 'Elige un servicio del catálogo.');
        if (valido) valor.servicioInteresId = (id as string).toLowerCase();
      }
    }
    if (origen.notas !== undefined) valor.notas = origen.notas === null ? null : this.texto(origen.notas, 'notas', LIMITES_LEAD.notas.min, LIMITES_LEAD.notas.max, false) || null;
    for (const campo of ['canal', 'utmOrigen', 'utmCampana']) {
      this.exigir(origen[campo] === undefined, campo, 'El canal y el origen no se cambian: son de dónde llegó el lead.');
    }
    this.exigir(Object.keys(valor).length > 0 || this.detalles.length > 0, 'cuerpo', 'No hay nada que cambiar.');
    if (this.detalles.length > 0) return { detalles: this.detalles, valor: null };
    return { detalles: [], valor };
  }
}

export interface UsuarioEntrada {
  nombreCompleto: string;
  email: string;
  contrasena: string;
  rol: NombreRol;
  cuentaId: string | null;
  /**
   * El único rol de negocio de una persona del equipo (`user`); `null` en
   * Dirección y Administración. Una cuenta, un rol.
   */
  rolNegocio: CodigoRolNegocio | null;
}

export class ValidadorUsuario extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: UsuarioEntrada | null } {
    const origen = this.objeto(cuerpo);
    const nombreCompleto = this.texto(origen.nombreCompleto, 'nombreCompleto', 3, 200, true);
    const email = typeof origen.email === 'string' ? Correo.parse(origen.email) : null;
    this.exigir(email !== null, 'email', 'Correo no válido.');
    const contrasena = typeof origen.contrasena === 'string' ? Contrasena.parse(origen.contrasena) : null;
    this.exigir(contrasena !== null, 'contrasena', 'Mínimo 12 caracteres.');
    const rol = esNombreRol(origen.rol) ? origen.rol : null;
    this.exigir(rol !== null, 'rol', 'Elige un rol de la lista.');
    const cuentaId = this.uuidOpcional(origen.cuentaId, 'cuentaId');
    if (rol === 'user') this.exigir(Boolean(cuentaId), 'cuentaId', 'Elige el negocio de este usuario.');
    if (rol === 'owner' || rol === 'admin') this.exigir(!cuentaId, 'cuentaId', 'Dirección y Administración trabajan en todos los negocios: no elijas una.');
    const rolNegocio = this.rolNegocio(origen.roles, rol);
    if (this.detalles.length > 0 || !email || !contrasena || !rol) return { detalles: this.detalles, valor: null };
    return { detalles: [], valor: { nombreCompleto, email, contrasena, rol, cuentaId, rolNegocio } };
  }
  /**
   * Una cuenta, un rol: el equipo (`user`) llega con `roles` de
   * exactamente un código de los que se ofrecen (`ROLES_DE_CUENTA`); Dirección
   * y Administración, sin `roles` o con la lista vacía. Dos o más, 422.
   */
  private rolNegocio(valor: unknown, rol: NombreRol | null): CodigoRolNegocio | null {
    const lista = valor === undefined || valor === null ? [] : valor;
    if (!Array.isArray(lista) || lista.some(codigo => typeof codigo !== 'string')) {
      this.exigir(false, 'roles', 'Debe ser una lista con el código del rol.');
      return null;
    }
    if (rol !== 'user') {
      if (rol) this.exigir(lista.length === 0, 'roles', 'Dirección y Administración no llevan otro rol.');
      return null;
    }
    if (lista.length !== 1) {
      this.exigir(false, 'roles', lista.length === 0 ? 'Elige el rol de la cuenta.' : 'Una cuenta lleva un solo rol.');
      return null;
    }
    const elegido = rolDeCuentaPorCodigo(lista[0]);
    if (!elegido || !elegido.negocio) {
      this.exigir(false, 'roles', 'Ese rol no se puede asignar.');
      return null;
    }
    return elegido.negocio;
  }
  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      this.exigir(false, 'cuerpo', 'El cuerpo debe ser un objeto.');
      return {};
    }
    return cuerpo as Record<string, unknown>;
  }
  private uuidOpcional(valor: unknown, campo: string): string | null {
    if (valor === undefined || valor === null || valor === '') return null;
    if (typeof valor !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(valor)) {
      this.exigir(false, campo, 'Identificador no válido.');
      return null;
    }
    return valor;
  }
}

export interface CredencialesEntrada {
  email: string;
  contrasena: string;
}

export class ValidadorCredenciales extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: CredencialesEntrada | null } {
    const origen = !cuerpo || typeof cuerpo !== 'object' ? {} : (cuerpo as Record<string, unknown>);
    const email = typeof origen.email === 'string' ? Correo.parse(origen.email) : null;
    this.exigir(email !== null, 'email', 'Correo no válido.');
    this.exigir(typeof origen.contrasena === 'string' && origen.contrasena.length > 0, 'contrasena', 'Campo obligatorio.');
    if (!email || typeof origen.contrasena !== 'string') return { detalles: this.detalles, valor: null };
    return { detalles: [], valor: { email, contrasena: origen.contrasena } };
  }
}

/**
 * Datos del agente que «Ajustes de la cuenta» ya no escribe ( del plan de
 * duplicación del módulo IA): cada uno tiene un solo escritor, y
 * no es `PATCH /api/ajustes/cuenta`. La columna sigue en `ajustes_cuenta`
 * porque de ahí la leen el agente (`/contexto`) y el CRM; quien la escribe es:
 * - `tono`: publicar el módulo («Comportamiento», `POST /api/ia/publicar`);
 * - `costoAsesoriaCop`: «Asesoría» (`PATCH /api/ia/asesoria`);
 * `textoIdentificacion`: el módulo (`PATCH /api/agente-ia`;, su campo en «Comportamiento»);
 * - `botPausado`: el corte del agente (`POST /api/agente/cortar` y su reanudación).
 *
 * Si llegan en el cuerpo, la petición responde 422 con este mensaje: ignorarlos
 * en silencio haría creer a quien llama que se guardaron.
 */
export const AJUSTE_CUENTA_DEL_AGENTE = {
  tono: 'El tono se edita en Inteligencia artificial › Comportamiento y aplica al publicar.',
  costoAsesoriaCop: 'El precio de la asesoría se edita en Inteligencia artificial › Asesoría.',
  textoIdentificacion: 'El texto de identificación se edita en Inteligencia artificial.',
  botPausado: 'Para pausar la IA usa Supervisión › Apagar la IA (pide motivo y código de verificación).',
} as const;

/** Lo único que escribe `PATCH /api/ajustes/cuenta`: datos de la operación, no del agente. */
export interface AjusteCuentaEntrada {
  umbralRecurrenteMeses: number;
  capacidadDia: number;
}

export class ValidadorAjusteCuenta extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: AjusteCuentaEntrada | null } {
    const origen = !cuerpo || typeof cuerpo !== 'object' ? {} : (cuerpo as Record<string, unknown>);
    for (const [campo, mensaje] of Object.entries(AJUSTE_CUENTA_DEL_AGENTE)) {
      this.exigir(origen[campo] === undefined, campo, mensaje);
    }
    const umbral = this.entero(origen.umbralRecurrenteMeses, 'umbralRecurrenteMeses', 1, 36);
    const capacidad = this.entero(origen.capacidadDia, 'capacidadDia', 1, 500);
    if (this.detalles.length > 0 || umbral === null || capacidad === null) {
      return { detalles: this.detalles, valor: null };
    }
    return { detalles: [], valor: { umbralRecurrenteMeses: umbral, capacidadDia: capacidad } };
  }
  private entero(valor: unknown, campo: string, minimo: number, maximo: number): number | null {
    if (typeof valor !== 'number' || !Number.isInteger(valor)) {
      this.exigir(false, campo, 'Debe ser un entero.');
      return null;
    }
    this.exigir(valor >= minimo && valor <= maximo, campo, `Entre ${minimo} y ${maximo}.`);
    return valor;
  }
}

export interface CitaEntrada {
  clienteId: string;
  profesionalId: string;
  tipo: TipoCita;
  motivo: string;
  inicio: string;
  fin: string;
}

export class ValidadorCita extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: CitaEntrada | null } {
    const origen = !cuerpo || typeof cuerpo !== 'object' ? {} : (cuerpo as Record<string, unknown>);
    const clienteId = this.uuid(origen.clienteId, 'clienteId');
    const profesionalId = this.uuid(origen.profesionalId, 'profesionalId');
    const tipo = this.unoDe(origen.tipo, 'tipo', TIPOS_CITA, true);
    const motivo = this.texto(origen.motivo, 'motivo', 3, 200, true);
    const inicio = this.instante(origen.inicio, 'inicio');
    const fin = this.instante(origen.fin, 'fin');
    if (inicio && fin) this.exigir(fin > inicio, 'fin', 'La hora de fin debe ser posterior al inicio.');
    if (this.detalles.length > 0 || !clienteId || !profesionalId || !tipo || !inicio || !fin) {
      return { detalles: this.detalles, valor: null };
    }
    return { detalles: [], valor: { clienteId, profesionalId, tipo, motivo, inicio, fin } };
  }
  private uuid(valor: unknown, campo: string): string | null {
    if (typeof valor !== 'string' || !/^[0-9a-f-]{36}$/i.test(valor)) {
      this.exigir(false, campo, 'Identificador no válido.');
      return null;
    }
    return valor;
  }
  private instante(valor: unknown, campo: string): string | null {
    if (typeof valor !== 'string' || Number.isNaN(Date.parse(valor))) {
      this.exigir(false, campo, 'Fecha y hora no válidas.');
      return null;
    }
    return new Date(valor).toISOString();
  }
}

export interface ServicioEntrada {
  codigo: string;
  nombre: string;
  categoria: string;
  descripcionPublica: string;
  precioReferenciaCop: number;
  requiereAsesoria: boolean;
  activo: boolean;
}

/**
 * Servicio tal como lo guarda el panel: el código ya no se
 * pide en el formulario. `null` quiere decir «no llegó»: al crear lo genera el
 * servidor (`PROC0001`, siguiente libre de la cuenta) y al editar se conserva
 * el que había.
 */
export interface ServicioEntradaPanel extends Omit<ServicioEntrada, 'codigo'> {
  codigo: string | null;
}

export class ValidadorServicio extends ValidadorBase {
  /** Código obligatorio, solo letras y números (la carga del catálogo del agente). */
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: ServicioEntrada | null } {
    const resultado = this.revisar(cuerpo, true);
    if (!resultado.valor || resultado.valor.codigo === null) return { detalles: resultado.detalles, valor: null };
    return { detalles: [], valor: { ...resultado.valor, codigo: resultado.valor.codigo } };
  }

  /**
   * Código opcional (panel y `POST/PATCH /servicios`). Si llega, se valida
   * igual: solo letras y números. El que genera el servidor (`PROC0001`) ya
   * cumple, así que reenviar un servicio tal cual se lee no da error.
   */
  validarCodigoOpcional(cuerpo: unknown): { detalles: DetalleCampo[]; valor: ServicioEntradaPanel | null } {
    return this.revisar(cuerpo, false);
  }

  private revisar(cuerpo: unknown, codigoObligatorio: boolean): { detalles: DetalleCampo[]; valor: ServicioEntradaPanel | null } {
    const origen = !cuerpo || typeof cuerpo !== 'object' ? {} : (cuerpo as Record<string, unknown>);
    const sinCodigo = origen.codigo === undefined || origen.codigo === null || origen.codigo === '';
    let codigo: string | null = null;
    if (codigoObligatorio || !sinCodigo) {
      codigo = this.texto(origen.codigo, 'codigo', 2, 30, true).toUpperCase();
      this.exigir(/^[A-Z0-9]{2,30}$/.test(codigo), 'codigo', 'Solo letras y números, entre 2 y 30.');
    }
    const nombre = this.texto(origen.nombre, 'nombre', 2, 120, true);
    const categoria = this.texto(origen.categoria, 'categoria', 2, 50, true);
    const descripcionPublica = this.texto(origen.descripcionPublica, 'descripcionPublica', 10, 2000, true);
    const precio = typeof origen.precioReferenciaCop === 'number' && Number.isInteger(origen.precioReferenciaCop) ? origen.precioReferenciaCop : null;
    this.exigir(precio !== null && precio >= 0 && precio <= 50_000_000, 'precioReferenciaCop', 'Entero entre 0 y 50000000.');
    this.exigir(typeof origen.requiereAsesoria === 'boolean', 'requiereAsesoria', 'Debe ser verdadero o falso.');
    this.exigir(typeof origen.activo === 'boolean', 'activo', 'Debe ser verdadero o falso.');
    if (precio && precio > 0 && new MarcasPrecio().variantes(precio).some((marca) => descripcionPublica.includes(marca))) {
      this.exigir(false, 'descripcionPublica', 'La descripción pública no puede incluir el precio.');
    }
    if (this.detalles.length > 0 || precio === null) return { detalles: this.detalles, valor: null };
    return {
      detalles: [],
      valor: {
        codigo,
        nombre,
        categoria,
        descripcionPublica,
        precioReferenciaCop: precio,
        requiereAsesoria: origen.requiereAsesoria === true,
        activo: origen.activo === true,
      },
    };
  }
}

export interface InteraccionEntrada {
  tipo: TipoInteraccion;
  resultado: ResultadoInteraccion;
  nota: string | null;
  /** Cita a la que se refiere la llamada; el servidor comprueba que sea de esa persona. */
  citaId: string | null;
  /** Con «volver a llamar»: el día (AAAA-MM-DD) de la tarea de llamar; el servidor revisa que no sea pasado. */
  volverEl: string | null;
}

/**
 * Gestión manual del contact center. A quién pertenece (lead o
 * cliente) lo dice la ruta, no el cuerpo: así no se puede colgar una llamada
 * de otra persona cambiando un campo.
 */
export class ValidadorInteraccion extends ValidadorBase {
  validar(cuerpo: unknown): { detalles: DetalleCampo[]; valor: InteraccionEntrada | null } {
    const origen = !cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo) ? {} : (cuerpo as Record<string, unknown>);
    const tipo = this.unoDe(origen.tipo, 'tipo', TIPOS_INTERACCION, true);
    const resultado = this.unoDe(origen.resultado, 'resultado', RESULTADOS_INTERACCION, true);
    const nota = this.texto(origen.nota, 'nota', 0, NOTA_INTERACCION_MAX, false);
    let citaId: string | null = null;
    if (origen.citaId !== undefined && origen.citaId !== null && origen.citaId !== '') {
      const valido =
        typeof origen.citaId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(origen.citaId);
      this.exigir(valido, 'citaId', 'Identificador de cita no válido.');
      if (valido) citaId = origen.citaId as string;
    }
    let volverEl: string | null = null;
    if (origen.volverEl !== undefined && origen.volverEl !== null && origen.volverEl !== '') {
      const valido = fechaTareaValida(origen.volverEl) !== null;
      this.exigir(valido, 'volverEl', 'Elige el día en que hay que volver a llamar.');
      this.exigir(!valido || resultado === 'volver_a_llamar', 'volverEl', 'El día solo va con «Volver a llamar».');
      if (valido) volverEl = origen.volverEl as string;
    }
    if (this.detalles.length > 0 || !tipo || !resultado) return { detalles: this.detalles, valor: null };
    return { detalles: [], valor: { tipo, resultado, nota: nota || null, citaId, volverEl } };
  }
}

export class ValidadorCompuesto {
  constructor(private readonly partes: DetalleCampo[][]) {}
  detalles(): DetalleCampo[] {
    return aplanarDetalles(this.partes);
  }
}
