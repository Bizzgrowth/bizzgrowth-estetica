import { Injectable } from '@angular/core';
import { Observable, defer, of, throwError } from 'rxjs';
import {
  CLAVES_SECCION_IA,
  IA_POR_DEFECTO,
  TIPOS_ELEMENTO_IA,
  TITULOS_SECCION_IA,
  TITULOS_TIPO_ELEMENTO_IA,
  TRANSICIONES_SOLICITUD_DATOS,
  elementosEfectivosIa,
  faltanFicha,
  porDefectoSeccionIa,
  seccionEfectivaIa,
  rechazoDatoDelCupo,
  validarElementoIa,
  validarSeccionIa,
  type CambioIa,
  type ClaveSeccionIa,
  type DetalleCampo,
  type DocumentoIa,
  type EstadoConfiguracionIa,
  type EstadoSolicitudDatos,
  type CambioPreguntaSinRespuesta,
  type EstadoPreguntaSinRespuesta,
  type BeneficiarioIa,
  type FichaIa,
  type TipoPersonaFichaIa,
  type ListaPreguntasSinRespuestaIa,
  type PreguntaSinRespuestaVista,
  type FilaElementoIa,
  type RespuestaProbar,
  type RespuestaTrazasPanelIa,
  type RespuestaVistaPrevia,
  type ResumenIa,
  type SeccionesIa,
  type SolicitudDatosVista,
  type TemaConocimientoIa,
  type TipoElementoIa,
  type TrazaTurno,
  type AsesoriaIa,
  type VersionIaResumen,
  type VistaListaIa,
  type VistaSeccionIa,
  type DestinosChatwootIa,
  type ArchivoMaterialAgente,
  type CambioMaterialAgente,
  type ListaMaterialAgente,
  type MaterialAgenteVista,
  type NuevoMaterialAgente,
  textoFinalRespuesta,
  validarEntradaRespuestaRapida,
  type DatosRespuestasRapidas,
  type EntradaRespuestaRapida,
  type EstadoSincronizacionRespuestas,
  type ListaRespuestasRapidas,
  type PlanRespuestasRapidas,
  type RespuestaRapidaVista,
} from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { IaApi, type CuerpoElemento, type FiltroConocimiento, type FiltroSolicitudes } from './ia-api';
import type {
  EventoHistorialIa,
  HorariosNegocioIa,
  ListaConocimientoIa,
  ListaSolicitudesDatosIa,
  ReglaIa,
  TemaConocimientoEntradaIa,
  VersionIaDetalle,
} from './vistas-ia';

/**
 * Backend falso del módulo IA, en memoria, con la forma del módulo IA y
 * las funciones puras de `@bizzgrowth-crm/contratos` (valores por defecto, fusión y
 * validadores): lo que responde es lo que respondería el backend.
 *
 * Sirve para las pruebas del panel y para las capturas (`demo-ia`) mientras el
 * backend no publique sus rutas. Imita lo que importa para la interfaz:
 * revisión del borrador y 409 si es vieja, publicación con versiones,
 * restaurar, descartar, 422 con todos los detalles (como el backend real de
 * 4722cdcb; el contrato decía 400), estados del conocimiento,
 * transiciones de las solicitudes y trazas seudonimizadas.
 *
 * TODOS LOS DATOS DE PERSONAS, CONVERSACIONES Y del NEGOCIO SON INVENTADOS.
 */

type Filas = FilaElementoIa[];

const clonar = <T>(valor: T): T => (valor === undefined ? valor : (JSON.parse(JSON.stringify(valor)) as T));
const igual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function fallo(estado: number, codigo: string, mensaje: string, detalles: DetalleCampo[] = []): Observable<never> {
  const error: ErrorApi = { codigo, mensaje, detalles, solicitudId: null, estado };
  return throwError(() => error);
}

const CONFLICTO = 'Otra persona cambió el borrador; recarga.';
const DIA_MS = 24 * 3600 * 1000;

@Injectable()
export class IaFalso extends IaApi {
  private revision = 3;
  private numeroVersion = 1;
  private documentoBorrador: DocumentoIa = {};
  private documentoPublicado: DocumentoIa = {};
  private filasBorrador: Filas = [];
  private filasPublicadas: Filas = [];
  private listaVersiones: VersionIaDetalle[] = [
    {
      version: 1,
      origen: 'publicacion',
      restauradaDe: null,
      nota: 'Primera publicación: todo por defecto.',
      publicadaPor: 'Administración [EJEMPLO]',
      publicadaEn: '2026-11-14T15:20:00.000Z',
      contenido: { documento: {}, elementos: [] },
    },
  ];
  private eventos: EventoHistorialIa[] = [];
  private publicadaEn: string | null = '2026-11-14T15:20:00.000Z';
  private borradorEn: string | null = '2026-11-14T15:20:00.000Z';
  private sesiones = new Map<string, number>();

  private listaReglas: ReglaIa[] = [
    regla('r1', 'sin_precios', 'No dar el precio de un servicio: solo el de la asesoría.', 1, true, 'Política comercial'),
    regla('r2', 'sin_diagnostico', 'No dar indicaciones delicadas.', 2, true, 'Política del negocio'),
    regla('r3', 'identificarse_ia', 'Decir que es el asistente virtual del negocio si se lo preguntan.', 3, true, 'Política del negocio'),
    regla('r4', 'urgencias', 'Ante riesgo vital, dar la línea 123 y pasar a una persona.', 4, true, 'Política del negocio'),
    regla('r5', null, 'La asesoría se abona antes de la cita para separar el cupo.', 5, false, null),
    { ...regla('r7', null, 'Los sábados solo se atienden asesorías, no servicios.', 7, false, null), activa: false },
  ];

  private temas: TemaConocimientoIa[] = [
    tema('t1', 'negocio-horario', 'datos_negocio', 'Horario', 'Lunes a viernes de 8:00 a 18:00 y sábados de 8:00 a 14:00.', 'vigente', 'Página web, '),
    tema('t2', 'negocio-direccion', 'datos_negocio', 'Dirección', 'Calle 00 # 00-00, oficina 000 [EJEMPLO].', 'vigente', 'Recepción'),
    tema('t3', 'negocio-parqueadero', 'datos_negocio', 'Parqueadero', 'Hay parqueadero en el edificio, con costo.', 'por_confirmar', null),
    tema('t4', 'negocio-asesoria', 'asesoria', 'Asesoría', 'La asesoría dura unos 40 minutos y la hace el profesional.', 'vigente', 'Dirección'),
    tema('t5', 'negocio-pago-de-la-asesoria', 'asesoria', 'Pago de la asesoría', 'Transferencia, tarjeta o efectivo en la sede.', 'vigente', 'Pagos'),
    tema('t6', 'post-cuidados-generales', 'cuidados', 'Cuidados generales', 'Evitar el sol directo las primeras 48 horas.', 'por_confirmar', 'Folleto anterior'),
    tema('t7', 'promo-noviembre', 'promociones', 'Promoción de noviembre', 'Descuento en la segunda zona [EJEMPLO].', 'retirado', 'Mercadeo'),
    tema('t8', 'negocio-medios-contacto', 'datos_negocio', 'Medios de contacto', 'WhatsApp y teléfono fijo de la sede.', 'vigente', null),
  ];

  private valor: AsesoriaIa = {
    precioCop: 300000,
    condiciones: 'Se abona al agendar para separar el cupo y se descuenta del servicio bajo términos y condiciones.',
    mediosPago: 'Transferencia, tarjeta débito o crédito y efectivo en la sede.',
    estado: 'vigente',
    fuente: 'Gerencia [EJEMPLO]',
  };

  private bandeja: SolicitudDatosVista[] = [
    solicitud('s1', 'no_publicidad', 'recibida', 'Pide no recibir más mensajes de promociones.', 2, 'Ana P. [EJEMPLO]', 13),
    solicitud('s2', 'suprimir_datos', 'en_tramite', 'Pide borrar sus datos de la base del negocio.', 6, null, 9),
    solicitud('s3', 'revocar_autorizacion', 'respondida', 'Revoca la autorización de tratamiento de datos.', 20, 'Carla M. [EJEMPLO]', -5),
    solicitud('s4', 'otra', 'recibida', 'Pregunta qué datos tiene el negocio de ella.', 18, null, -2),
  ];

  /** «Preguntas que el agente no supo responder» de ejemplo: resumidas y sin datos personales. */
  private preguntas: PreguntaSinRespuestaVista[] = [
    pregunta('q1', 'consultoría-sudor-axilas', 'Consultoría estratégica', '¿El servicio de ejemplo también lo hacen?', 7, 9, 0),
    pregunta('q2', 'parqueadero-motos', 'Parqueadero', '¿Hay parqueadero para motos en el edificio?', 4, 6, 1),
    pregunta('q3', 'asesoria-virtual', 'Asesoría', '¿La asesoría se puede hacer por videollamada?', 3, 4, 0),
    pregunta('q4', 'mascotas-sede', 'Sede', '¿Puedo ir a la cita con mi perro?', 1, 2, 2),
    { ...pregunta('q5', 'horario-domingo', 'Horario', '¿Atienden los domingos?', 5, 12, 3), estado: 'resuelta', temaConocimientoId: 't1', resueltaPor: 'Administración [EJEMPLO]', resueltaEn: '2026-11-13T15:00:00.000Z' },
    { ...pregunta('q6', 'signo-zodiacal', 'Otros', '¿Qué signo zodiacal es mejor para operarse?', 1, 8, 8), estado: 'descartada', resueltaPor: 'Administración [EJEMPLO]', resueltaEn: '2026-11-10T15:00:00.000Z' },
  ];

  // ── Ayudas para las pruebas ─────────────────────────────────

  /** Otra persona guarda algo en el borrador: la próxima escritura con la revisión anterior responde 409. */
  simularCambioAjeno(): void {
    this.revision += 1;
  }

  revisionActual(): number {
    return this.revision;
  }

  // ── Resumen ────────────────────────────────────────────────

  resumen(): Observable<ResumenIa> {
    return defer(() => {
      const cambios = this.calcularCambios();
      const secciones: ResumenIa['secciones'] = [
        ...CLAVES_SECCION_IA.map(clave => ({ clave, titulo: TITULOS_SECCION_IA[clave], conBorrador: true as const, cambiada: cambios.some(c => c.seccion === clave) })),
        ...TIPOS_ELEMENTO_IA.map(clave => ({ clave, titulo: TITULOS_TIPO_ELEMENTO_IA[clave], conBorrador: true as const, cambiada: cambios.some(c => c.seccion === clave) })),
      ];
      return of({
        borrador: { revision: this.revision, versionBase: this.numeroVersion, hayCambios: cambios.length > 0, actualizadoEn: this.borradorEn, actualizadoPor: 'Administración [EJEMPLO]' },
        publicada: { version: this.numeroVersion, publicadaEn: this.publicadaEn, publicadaPor: 'Administración [EJEMPLO]' },
        secciones,
        permisos: { gestionar: true, plataforma: true },
      });
    });
  }

  // ── Secciones ──────────────────────────────────────────────

  seccion<K extends ClaveSeccionIa>(clave: K, estado: EstadoConfiguracionIa = 'borrador'): Observable<VistaSeccionIa<K>> {
    return defer(() => of(this.vistaSeccion(clave, estado)));
  }

  private vistaSeccion<K extends ClaveSeccionIa>(clave: K, estado: EstadoConfiguracionIa): VistaSeccionIa<K> {
    const doc = estado === 'borrador' ? this.documentoBorrador : this.documentoPublicado;
    return {
      clave,
      estado,
      valor: clonar((doc[clave] ?? null) as SeccionesIa[K] | null),
      efectivo: clonar(seccionEfectivaIa(clave, doc)),
      porDefecto: clonar(porDefectoSeccionIa(clave)),
      revision: this.revision,
      version: this.numeroVersion,
      // como el CRM con su CRM_PROVEEDORES_PERMITIDOS por defecto (DeepSeek y ElevenLabs): Gemini no está autorizado.
      ...(clave === 'voz'
        ? { noAutorizados: [{ proveedor: 'gemini' as const, aviso: 'Gemini no está autorizado por el negocio. Se habilita aquí cuando el negocio lo autorice por escrito.' }] }
        : {}),
    };
  }

  guardarSeccion<K extends ClaveSeccionIa>(clave: K, valor: SeccionesIa[K] | null, revision: number): Observable<VistaSeccionIa<K>> {
    return defer(() => {
      if (revision !== this.revision) return fallo(409, 'conflicto', CONFLICTO);
      const resultado = validarSeccionIa(clave, valor);
      if (resultado.detalles.length) return fallo(422, 'validacion', 'Revisa los campos marcados.', resultado.detalles);
      const antes = this.documentoBorrador[clave] ?? null;
      (this.documentoBorrador as Record<string, unknown>)[clave] = clonar(resultado.valor);
      this.tocar('ia_seccion_editada', clave, [{ campo: clave, antes, despues: resultado.valor }]);
      return of(this.vistaSeccion(clave, 'borrador'));
    });
  }

  // ── Listas ─────────────────────────────────────────────────

  lista<T extends TipoElementoIa>(tipo: T, estado: EstadoConfiguracionIa = 'borrador'): Observable<VistaListaIa<T>> {
    return defer(() => of(this.vistaLista(tipo, estado)));
  }

  private vistaLista<T extends TipoElementoIa>(tipo: T, estado: EstadoConfiguracionIa): VistaListaIa<T> {
    const filas = (estado === 'borrador' ? this.filasBorrador : this.filasPublicadas).filter(f => f.tipo === tipo) as FilaElementoIa<T>[];
    return { tipo, estado, revision: this.revision, version: this.numeroVersion, items: clonar(elementosEfectivosIa(tipo, filas)) };
  }

  guardarElemento<T extends TipoElementoIa>(tipo: T, clave: string, cuerpo: CuerpoElemento<T>): Observable<VistaListaIa<T>> {
    return defer(() => {
      if (cuerpo.revision !== this.revision) return fallo(409, 'conflicto', CONFLICTO);
      const responsables = new Set(this.vistaLista('responsable', 'borrador').items.map(i => i.clave));
      const delCupo = rechazoDatoDelCupo(tipo, clave);
      if (delCupo) return fallo(422, 'validacion', 'Revisa los campos marcados.', [delCupo]);
      const resultado = validarElementoIa(tipo, clave, cuerpo, responsables);
      if (!resultado.valor) return fallo(422, 'validacion', 'Revisa los campos marcados.', resultado.detalles);
      const { datos, activo, orden } = resultado.valor;
      const existente = this.filasBorrador.find(f => f.tipo === tipo && f.clave === clave);
      if (existente) {
        existente.datos = clonar(datos);
        existente.activo = activo;
        existente.orden = orden ?? existente.orden;
      } else {
        this.filasBorrador.push({ tipo, clave, datos: clonar(datos), activo, orden: orden ?? this.filasBorrador.length });
      }
      this.tocar('ia_elemento_guardado', tipo, [{ campo: clave, antes: null, despues: datos }]);
      return of(this.vistaLista(tipo, 'borrador'));
    });
  }

  borrarElemento<T extends TipoElementoIa>(tipo: T, clave: string, revision: number): Observable<VistaListaIa<T>> {
    return defer(() => {
      if (revision !== this.revision) return fallo(409, 'conflicto', CONFLICTO);
      if (tipo === 'responsable') {
        const usado = this.vistaLista('servicio', 'borrador').items.some(i => i.activo && i.efectivo.responsable === clave);
        const esDefecto = IA_POR_DEFECTO.elementos.responsable.some(d => d.clave === clave);
        if (usado && !esDefecto) return fallo(422, 'validacion', 'Ese responsable lo usa un servicio: cámbialo allí primero.');
      }
      this.filasBorrador = this.filasBorrador.filter(f => !(f.tipo === tipo && f.clave === clave));
      this.tocar('ia_elemento_borrado', tipo, [{ campo: clave, antes: null, despues: null }]);
      return of(this.vistaLista(tipo, 'borrador'));
    });
  }

  ordenarLista<T extends TipoElementoIa>(tipo: T, claves: string[], revision: number): Observable<VistaListaIa<T>> {
    return defer(() => {
      if (revision !== this.revision) return fallo(409, 'conflicto', CONFLICTO);
      const vista = this.vistaLista(tipo, 'borrador');
      claves.forEach((clave, orden) => {
        const fila = this.filasBorrador.find(f => f.tipo === tipo && f.clave === clave);
        if (fila) fila.orden = orden;
        else {
          const item = vista.items.find(i => i.clave === clave);
          // Un elemento por defecto que se mueve necesita fila: con todo en null vale lo mismo que el por defecto.
          if (item) this.filasBorrador.push({ tipo, clave, datos: soloNulos(item.efectivo), activo: item.activo, orden });
        }
      });
      this.tocar('ia_lista_reordenada', tipo, []);
      return of(this.vistaLista(tipo, 'borrador'));
    });
  }

  // ── Publicar ───────────────────────────────────────────────

  private calcularCambios(): CambioIa[] {
    const cambios: CambioIa[] = [];
    for (const clave of CLAVES_SECCION_IA) {
      const b = seccionEfectivaIa(clave, this.documentoBorrador) as Record<string, unknown>;
      const p = seccionEfectivaIa(clave, this.documentoPublicado) as Record<string, unknown>;
      for (const campo of Object.keys(b)) if (!igual(b[campo], p[campo])) cambios.push({ seccion: clave, campo, publicada: p[campo], borrador: b[campo] });
    }
    for (const tipo of TIPOS_ELEMENTO_IA) {
      const b = this.vistaLista(tipo, 'borrador').items;
      const p = this.vistaLista(tipo, 'publicada').items;
      for (const item of b) {
        const otro = p.find(x => x.clave === item.clave);
        if (!otro || !igual([item.efectivo, item.activo], [otro.efectivo, otro.activo])) {
          cambios.push({ seccion: tipo, campo: item.clave, publicada: otro?.efectivo ?? null, borrador: item.efectivo });
        }
      }
      for (const item of p) if (!b.some(x => x.clave === item.clave)) cambios.push({ seccion: tipo, campo: item.clave, publicada: item.efectivo, borrador: null });
      const ordenB = b.map(i => i.clave).join(', ');
      const ordenP = p.map(i => i.clave).join(', ');
      if (ordenB !== ordenP && !cambios.some(c => c.seccion === tipo)) cambios.push({ seccion: tipo, campo: 'orden', publicada: ordenP, borrador: ordenB });
    }
    return cambios;
  }

  diferencias(): Observable<{ cambios: CambioIa[] }> {
    return defer(() => of({ cambios: this.calcularCambios() }));
  }

  publicar(revision: number, nota: string | null): Observable<{ version: number; publicadaEn: string }> {
    return defer(() => {
      if (revision !== this.revision) return fallo(409, 'conflicto', CONFLICTO);
      if (this.calcularCambios().length === 0) return fallo(422, 'regla_negocio', 'No hay cambios que publicar.');
      this.documentoPublicado = clonar(this.documentoBorrador);
      this.filasPublicadas = clonar(this.filasBorrador);
      this.numeroVersion += 1;
      this.revision += 1;
      this.publicadaEn = new Date().toISOString();
      this.listaVersiones.unshift({
        version: this.numeroVersion,
        origen: 'publicacion',
        restauradaDe: null,
        nota,
        publicadaPor: 'Tú',
        publicadaEn: this.publicadaEn,
        contenido: { documento: clonar(this.documentoPublicado), elementos: clonar(this.filasPublicadas) },
      });
      this.eventos.unshift({ accion: 'ia_publicada', seccion: null, campos: [{ campo: 'version', antes: this.numeroVersion - 1, despues: this.numeroVersion }], actor: 'Tú', ocurridoEn: this.publicadaEn });
      return of({ version: this.numeroVersion, publicadaEn: this.publicadaEn });
    });
  }

  descartar(revision: number): Observable<unknown> {
    return defer(() => {
      if (revision !== this.revision) return fallo(409, 'conflicto', CONFLICTO);
      this.documentoBorrador = clonar(this.documentoPublicado);
      this.filasBorrador = clonar(this.filasPublicadas);
      this.tocar('ia_borrador_descartado', null, []);
      return of({});
    });
  }

  versiones(): Observable<{ items: VersionIaResumen[] }> {
    return defer(() =>
      of({ items: this.listaVersiones.map(v => ({ version: v.version, origen: v.origen, restauradaDe: v.restauradaDe, nota: v.nota, publicadaPor: v.publicadaPor, publicadaEn: v.publicadaEn })) }),
    );
  }

  version(numero: number): Observable<VersionIaDetalle> {
    return defer(() => {
      const v = this.listaVersiones.find(x => x.version === numero);
      return v ? of(clonar(v)) : fallo(404, 'no_encontrado', 'No existe esa versión.');
    });
  }

  restaurar(numero: number, revision: number): Observable<unknown> {
    return defer(() => {
      if (revision !== this.revision) return fallo(409, 'conflicto', CONFLICTO);
      const v = this.listaVersiones.find(x => x.version === numero);
      if (!v) return fallo(404, 'no_encontrado', 'No existe esa versión.');
      this.documentoBorrador = clonar(v.contenido.documento);
      this.filasBorrador = clonar(v.contenido.elementos) as Filas;
      this.tocar('ia_version_restaurada', null, [{ campo: 'version', antes: null, despues: numero }]);
      return of({});
    });
  }

  historial(): Observable<{ items: EventoHistorialIa[] }> {
    return defer(() => of({ items: clonar(this.eventos) }));
  }

  // ── Reglas (efecto inmediato) ──────────────────────────────

  reglas(): Observable<{ reglas: ReglaIa[] }> {
    return defer(() => of({ reglas: clonar([...this.listaReglas].sort((a, b) => a.orden - b.orden)) }));
  }

  crearRegla(texto: string): Observable<ReglaIa> {
    return defer(() => {
      const t = texto.trim();
      if (t.length < 10 || t.length > 600) return fallo(422, 'validacion', 'Revisa la regla.', [{ campo: 'texto', mensaje: 'Entre 10 y 600 caracteres.' }]);
      const nueva = regla(`r${this.listaReglas.length + 1}-${Date.now()}`, null, t, this.listaReglas.length + 1, false, null);
      this.listaReglas.push(nueva);
      return of(clonar(nueva));
    });
  }

  editarRegla(id: string, cambios: Partial<Pick<ReglaIa, 'texto' | 'orden' | 'activa'>>): Observable<ReglaIa> {
    return defer(() => {
      const r = this.listaReglas.find(x => x.id === id);
      if (!r) return fallo(404, 'no_encontrado', 'No existe esa regla.');
      if (r.bloqueada && cambios.activa === false) return fallo(422, 'validacion', 'Una regla obligatoria no se apaga.');
      if (cambios.texto !== undefined && (cambios.texto.trim().length < 10 || cambios.texto.trim().length > 600)) {
        return fallo(422, 'validacion', 'Revisa la regla.', [{ campo: 'texto', mensaje: 'Entre 10 y 600 caracteres.' }]);
      }
      Object.assign(r, cambios);
      return of(clonar(r));
    });
  }

  borrarRegla(id: string): Observable<unknown> {
    return defer(() => {
      const r = this.listaReglas.find(x => x.id === id);
      if (r?.bloqueada) return fallo(422, 'validacion', 'Una regla obligatoria no se borra.');
      this.listaReglas = this.listaReglas.filter(x => x.id !== id);
      return of({});
    });
  }

  // ── Horarios, conocimiento, asesoría, solo lectura ──────

  horarios(): Observable<HorariosNegocioIa> {
    return defer(() =>
      of({
        laboral: clonar(IA_POR_DEFECTO.horarioLaboral),
        laboralPorDefecto: clonar(IA_POR_DEFECTO.horarioLaboral),
        festivos: {
          nacionales: ['2026-11-16', '2026-12-08', '2026-12-25', '2027-01-01', '2027-01-11'],
          negocio: [{ id: 'b1', fecha: '2026-12-24', motivo: 'Cierre de fin de año [EJEMPLO]' }],
          conocidosHasta: '2027-12-31',
        },
        agendaActiva: true,
      }),
    );
  }

  conocimiento(filtro: FiltroConocimiento): Observable<ListaConocimientoIa> {
    return defer(() => {
      const q = (filtro.q ?? '').trim().toLowerCase();
      const items = this.temas.filter(
        t =>
          (!filtro.estado || t.estado === filtro.estado) &&
          (!filtro.categoria || t.categoria === filtro.categoria) &&
          (!q || `${t.tema} ${t.valor} ${t.clave}`.toLowerCase().includes(q)),
      );
      const conteo = { vigente: 0, por_confirmar: 0, retirado: 0 };
      for (const t of this.temas) conteo[t.estado] += 1;
      return of({ items: clonar(items), conteo });
    });
  }

  crearTema(entrada: TemaConocimientoEntradaIa): Observable<TemaConocimientoIa> {
    return defer(() => {
      const detalles: DetalleCampo[] = [];
      if (entrada.tema.trim().length < 2) detalles.push({ campo: 'tema', mensaje: 'El tema necesita al menos 2 caracteres.' });
      if (entrada.valor.trim().length < 2) detalles.push({ campo: 'valor', mensaje: 'El dato necesita al menos 2 caracteres.' });
      if (!entrada.categoria.trim()) detalles.push({ campo: 'categoria', mensaje: 'Elige un tema.' });
      if (detalles.length) return fallo(422, 'validacion', 'Revisa los campos marcados.', detalles);
      const nuevo = { ...tema(`t${Date.now()}`, entrada.clave ?? `tema-${this.temas.length + 1}`, entrada.categoria, entrada.tema.trim(), entrada.valor.trim(), entrada.estado, entrada.fuente), origen: 'panel' as const };
      this.temas.push(nuevo);
      return of(clonar(nuevo));
    });
  }

  editarTema(id: string, cambios: Partial<TemaConocimientoEntradaIa> & { version: number }): Observable<TemaConocimientoIa> {
    return defer(() => {
      const t = this.temas.find(x => x.id === id);
      if (!t) return fallo(404, 'no_encontrado', 'No existe ese dato.');
      if (t.version !== cambios.version) return fallo(409, 'conflicto', 'Otra persona cambió este dato; recarga.');
      const resto: Partial<TemaConocimientoEntradaIa> = { ...cambios };
      delete (resto as { version?: number }).version;
      Object.assign(t, resto);
      t.version += 1;
      t.actualizadoEn = new Date().toISOString();
      return of(clonar(t));
    });
  }

  /** Para las pruebas: otra persona edita un dato del conocimiento. */
  simularEdicionTema(id: string): void {
    const t = this.temas.find(x => x.id === id);
    if (t) t.version += 1;
  }

  asesoria(): Observable<AsesoriaIa> {
    return defer(() => of(clonar(this.valor)));
  }

  destinosChatwoot(): Observable<DestinosChatwootIa> {
    return of({
      conectado: true,
      equipos: [
        { id: 3, nombre: 'Agenda [EJEMPLO]' },
        { id: 7, nombre: 'Pagos [EJEMPLO]' },
      ],
      personas: [{ id: 12, nombre: 'Asesora A [EJEMPLO]' }],
    });
  }

  guardarAsesoria(valor: AsesoriaIa): Observable<AsesoriaIa> {
    return defer(() => {
      if (valor.precioCop !== null && (!Number.isInteger(valor.precioCop) || valor.precioCop < 0)) {
        return fallo(422, 'validacion', 'Revisa el precio.', [{ campo: 'precioCop', mensaje: 'Un número entero en pesos, sin puntos.' }]);
      }
      this.valor = clonar(valor);
      return of(clonar(this.valor));
    });
  }

  ficha(tipo: TipoPersonaFichaIa, id: string): Observable<FichaIa> {
    return defer(() => {
      const campos = FICHAS_DEMO[id];
      if (!campos) return fallo(404, 'no_encontrado', 'Esa persona no tiene ficha.');
      const datos = this.vistaLista('dato_agendar', 'publicada').items.filter(i => i.activo);
      const valores = Object.fromEntries(Object.entries(campos).map(([c, v]) => [c, v.valor]));
      const faltan = faltanFicha(datos, valores, '2026-11-15');
      if (tipo !== 'beneficiario') return of({ persona: { tipo, id }, campos: clonar(campos), faltan, datosAgendarVersion: this.numeroVersion });
      const beneficiario = Object.values(BENEFICIARIAS_DEMO).flat().find(b => b.id === id)!;
      return of({ persona: { tipo, id }, campos: clonar(campos), faltan, datosAgendarVersion: this.numeroVersion, beneficiario: clonar(beneficiario) });
    });
  }

  beneficiarios(conversacion: string): Observable<{ beneficiarios: BeneficiarioIa[] }> {
    return defer(() => of({ beneficiarios: clonar(BENEFICIARIAS_DEMO[conversacion] ?? []) }));
  }

  // ── Solicitudes de datos ───────────────────────────────────

  solicitudes(filtro: FiltroSolicitudes): Observable<ListaSolicitudesDatosIa<SolicitudDatosVista>> {
    return defer(() => {
      const ahora = Date.parse('2026-11-15T12:00:00.000Z');
      const vencida = (s: SolicitudDatosVista) => s.estado !== 'respondida' && s.venceEn !== null && Date.parse(s.venceEn) < ahora;
      const items = this.bandeja.filter(s => (!filtro.estado || s.estado === filtro.estado) && (!filtro.tipo || s.tipo === filtro.tipo) && (!filtro.vencidas || vencida(s)));
      return of({
        items: clonar(items),
        siguiente: null,
        conteo: {
          recibida: this.bandeja.filter(s => s.estado === 'recibida').length,
          en_tramite: this.bandeja.filter(s => s.estado === 'en_tramite').length,
          respondida: this.bandeja.filter(s => s.estado === 'respondida').length,
          vencidas: this.bandeja.filter(vencida).length,
        },
      });
    });
  }

  cambiarSolicitud(id: string, estado: EstadoSolicitudDatos, notaCierre: string | null): Observable<unknown> {
    return defer(() => {
      const s = this.bandeja.find(x => x.id === id);
      if (!s) return fallo(404, 'no_encontrado', 'No existe esa solicitud.');
      if (!TRANSICIONES_SOLICITUD_DATOS[s.estado].includes(estado)) return fallo(422, 'validacion', 'Ese cambio de estado no está permitido.');
      if (estado === 'respondida' && (!notaCierre || notaCierre.trim().length < 5)) {
        return fallo(422, 'validacion', 'Para cerrarla, escribe la nota de cierre.', [{ campo: 'notaCierre', mensaje: 'Al menos 5 caracteres.' }]);
      }
      s.estado = estado;
      s.notaCierre = notaCierre;
      if (estado !== 'recibida') s.responsable = 'Tú';
      if (estado === 'respondida') s.respondidaEn = new Date().toISOString();
      return of({});
    });
  }

  // ──: material para enviar ──────────────

  private listaMaterial: MaterialAgenteVista[] = [
    {
      id: 'm1', clave: 'pdf-terminos-asesoria', tipo: 'pdf', titulo: 'Términos y condiciones de la asesoría [EJEMPLO]',
      cuandoEnviar: 'Cuando pregunte en qué casos el valor de la asesoría se abona al servicio.', textoAlEnviar: 'Te comparto los términos y condiciones de la asesoría.',
      servicio: 'Asesoría', url: null, nombreArchivo: 'terminos-asesoria.pdf', tipoMime: 'application/pdf', tamanoBytes: 103405,
      vecesEnviado: 628, conversaciones: 593, porConfirmar: true, activo: false, fuente: 'Adjuntos de las asesoras', origen: 'carga', actualizadoEn: '2026-11-23T15:00:00.000Z',
    },
    {
      id: 'm2', clave: 'enlace-politica-compra', tipo: 'enlace', titulo: 'Política de compra, retracto, cancelación y reprogramación [EJEMPLO]',
      cuandoEnviar: 'Cuando pregunte por cancelar, reprogramar o la política de compra.', textoAlEnviar: null, servicio: null,
      url: 'https://negocioejemplo.com/legal/politicaretracto.html', nombreArchivo: null, tipoMime: null, tamanoBytes: null,
      vecesEnviado: 839, conversaciones: 794, porConfirmar: false, activo: true, fuente: 'Mensajes de las asesoras', origen: 'carga', actualizadoEn: '2026-11-23T15:00:00.000Z',
    },
  ];

  material(): Observable<ListaMaterialAgente> {
    return defer(() => of({ items: clonar(this.listaMaterial) }));
  }

  cambiarMaterial(id: string, cambio: CambioMaterialAgente): Observable<MaterialAgenteVista> {
    return defer(() => {
      const m = this.listaMaterial.find(x => x.id === id);
      if (!m) return fallo(404, 'no_encontrado', 'No encontramos ese material.');
      if (cambio.cuandoEnviar !== undefined && (cambio.cuandoEnviar.trim().length < 2 || cambio.cuandoEnviar.trim().length > 500)) {
        return fallo(422, 'validacion', 'Revisa el material.', [{ campo: 'cuandoEnviar', mensaje: 'Entre 2 y 500 caracteres.' }]);
      }
      if (cambio.activo !== undefined) {
        m.activo = cambio.activo;
        if (cambio.activo) m.porConfirmar = false;
      }
      if (cambio.cuandoEnviar !== undefined) m.cuandoEnviar = cambio.cuandoEnviar.trim();
      return of(clonar(m));
    });
  }

  crearMaterial(nuevo: NuevoMaterialAgente): Observable<MaterialAgenteVista> {
    return defer(() => {
      if ((nuevo.titulo ?? '').trim().length < 2) return fallo(422, 'validacion', 'Revisa el material.', [{ campo: 'titulo', mensaje: 'Entre 2 y 160 caracteres.' }]);
      const m: MaterialAgenteVista = {
        id: `m${this.listaMaterial.length + 1}`, clave: `material-${this.listaMaterial.length + 1}`, tipo: nuevo.tipo, titulo: nuevo.titulo.trim(),
        cuandoEnviar: nuevo.cuandoEnviar.trim(), textoAlEnviar: nuevo.textoAlEnviar ?? null, servicio: null, url: nuevo.url ?? null,
        nombreArchivo: nuevo.nombreArchivo ?? null, tipoMime: nuevo.tipoMime ?? null, tamanoBytes: nuevo.base64 ? Math.floor((nuevo.base64.length * 3) / 4) : null,
        vecesEnviado: 0, conversaciones: 0, porConfirmar: false, activo: nuevo.activo !== false, fuente: null, origen: 'panel', actualizadoEn: new Date().toISOString(),
      };
      this.listaMaterial.unshift(m);
      return of(clonar(m));
    });
  }

  borrarMaterial(id: string): Observable<unknown> {
    return defer(() => {
      if (!this.listaMaterial.some(x => x.id === id)) return fallo(404, 'no_encontrado', 'No encontramos ese material.');
      this.listaMaterial = this.listaMaterial.filter(x => x.id !== id);
      return of(null);
    });
  }

  archivoMaterial(id: string): Observable<ArchivoMaterialAgente> {
    return defer(() => {
      const m = this.listaMaterial.find(x => x.id === id);
      if (!m?.nombreArchivo || !m.tipoMime) return fallo(404, 'no_encontrado', 'No encontramos ese material.');
      return of({ nombreArchivo: m.nombreArchivo, tipoMime: m.tipoMime, base64: 'JVBERi0xLjQK' });
    });
  }

  // ── Respuestas rápidas de Chatwoot ──────────────

  private datosRespuestas: DatosRespuestasRapidas = {
    precioAsesoriaCop: 150_000,
    politicaDatos: 'https://negocioejemplo.com/legal/terminos-y-condiciones.html',
    enlaces: [
      { clave: 'enlace-terminos-web', titulo: 'Términos y condiciones [EJEMPLO]', url: 'https://negocioejemplo.com/terminos-y-condiciones/', texto: 'Te comparto nuestros términos y condiciones:', encendido: true },
      { clave: 'enlace-politica-compra', titulo: 'Política de compra [EJEMPLO]', url: 'https://negocioejemplo.com/politicaretracto/', texto: null, encendido: true },
    ],
    servicios: [
      { id: '00000000-0000-4000-8000-000000000101', nombre: 'Plan anual', activo: true },
      { id: '00000000-0000-4000-8000-000000000102', nombre: 'Premium', activo: true },
      { id: '00000000-0000-4000-8000-000000000103', nombre: 'Servicio especial', activo: false },
    ],
  };
  private sincronizacionRespuestas: EstadoSincronizacionRespuestas = {
    activa: true,
    conectado: true,
    estado: 'ok',
    ultimaEn: '2026-11-28T14:05:00.000Z',
    ultimoIntentoEn: '2026-11-28T14:05:00.000Z',
    error: null,
    enCurso: false,
    porSincronizar: false,
    resumen: { creadas: 0, actualizadas: 4, iguales: 40, quitadas: 0, ajenas: 1, pendientes: 1 },
  };
  private listaRespuestas: RespuestaRapidaVista[] = [
    respuesta('rr1', 'asesoria', 'Costo de la asesoría', 'Secuencia del chat', 'La cita de asesoría tiene un costo de {precio_asesoria} pesos los cuales puedes pagar acá en el negocio en efectivo o tarjeta y estos podrían llegar a ser abonados al servicio.', 10),
    respuesta('rr2', 'terminos', 'Términos y condiciones', 'Secuencia del chat', '{texto_enlace:enlace-terminos-web}\n{enlace:enlace-terminos-web}', 20),
    {
      ...respuesta('rr3', 'politica', 'Política de compra, retracto, cancelación y reprogramación', 'Secuencia del chat', '{texto_enlace:enlace-politica-compra}\n{enlace:enlace-politica-compra}', 30),
      estado: 'pendiente',
      motivo: 'El enlace «Política de compra [EJEMPLO]» no tiene «texto al enviar».',
    },
    respuesta('rr4', 'despedida', 'Despedida', 'Secuencia del chat', 'Hola {nombre_cliente}, si aún no te decides, puedes conocer más en nuestra web y redes sociales.', 40),
    { ...respuesta('rr5', 'labios', 'Plan anual', 'Aplicaciones', 'El plan anual da acceso a todos los servicios y soporte prioritario [EJEMPLO].', 50), servicioId: '00000000-0000-4000-8000-000000000101' },
    {
      ...respuesta('rr6', 'premium', 'Premium', 'Aplicaciones', 'El producto Premium mejora la experiencia de tus clientes [EJEMPLO].', 60),
      servicioId: '00000000-0000-4000-8000-000000000102',
      estado: 'ajena',
      motivo: 'En Chatwoot ya hay una /premium que alguien creó o cambió a mano. No la tocamos.',
    },
    { ...respuesta('rr7', 'servicio-especial', 'Servicio especial', 'Servicios especiales', 'El servicio especial se adapta a lo que necesita cada cliente [EJEMPLO].', 70), servicioId: '00000000-0000-4000-8000-000000000103', estado: 'pendiente', motivo: 'El servicio «Servicio especial» está inactivo en el catálogo.' },
    { ...respuesta('rr8', 'sueroterapia', 'Sueroterapia', 'Spa', 'La sueroterapia aporta vitaminas y minerales por vía intravenosa [EJEMPLO].', 80), activa: false, estado: 'apagada' },
  ];

  respuestasRapidas(): Observable<ListaRespuestasRapidas> {
    return defer(() => of(clonar({ sincronizacion: this.sincronizacionRespuestas, datos: this.datosRespuestas, items: this.listaRespuestas })));
  }

  planRespuestasRapidas(): Observable<PlanRespuestasRapidas> {
    return defer(() =>
      of({
        conectado: true,
        crear: this.listaRespuestas.filter(r => r.activa && r.estado === 'por_publicar').map(r => r.codigo),
        actualizar: ['asesoria'],
        iguales: this.listaRespuestas.filter(r => r.estado === 'en_chatwoot').length - 1,
        quitar: [],
        ajenas: this.listaRespuestas.filter(r => r.estado === 'ajena').map(r => r.codigo),
        pendientes: this.listaRespuestas.filter(r => r.estado === 'pendiente').map(r => ({ codigo: r.codigo, motivo: r.motivo ?? '' })),
      }),
    );
  }

  interruptorRespuestasRapidas(activa: boolean): Observable<EstadoSincronizacionRespuestas> {
    return defer(() => {
      this.sincronizacionRespuestas = { ...this.sincronizacionRespuestas, activa };
      if (activa) this.publicarRespuestas();
      return of(clonar(this.sincronizacionRespuestas));
    });
  }

  actualizarRespuestasRapidas(): Observable<EstadoSincronizacionRespuestas> {
    return defer(() => {
      this.publicarRespuestas();
      return of(clonar(this.sincronizacionRespuestas));
    });
  }

  crearRespuestaRapida(entrada: EntradaRespuestaRapida): Observable<RespuestaRapidaVista> {
    return defer(() => {
      const { valor, detalles } = validarEntradaRespuestaRapida(entrada, this.datosRespuestas);
      if (!valor) return fallo(422, 'validacion', 'Revisa la respuesta.', detalles);
      if (this.listaRespuestas.some(r => r.codigo === valor.codigo)) return fallo(409, 'conflicto', `Ya hay una respuesta con el código /${valor.codigo}. Usa otro.`, [{ campo: 'codigo', mensaje: 'Código ya usado.' }]);
      const nueva: RespuestaRapidaVista = { ...respuesta(`rr${Date.now()}`, valor.codigo, valor.titulo, valor.grupo, valor.texto, 1000), activa: valor.activa, servicioId: valor.servicioId, estado: 'por_publicar' };
      this.listaRespuestas.push(nueva);
      this.publicarRespuestas();
      return of(clonar(this.listaRespuestas.find(r => r.id === nueva.id)!));
    });
  }

  editarRespuestaRapida(id: string, entrada: Partial<EntradaRespuestaRapida>): Observable<RespuestaRapidaVista> {
    return defer(() => {
      const r = this.listaRespuestas.find(x => x.id === id);
      if (!r) return fallo(404, 'no_encontrado', 'No encontramos esa respuesta.');
      const { valor, detalles } = validarEntradaRespuestaRapida({ ...r, ...entrada }, this.datosRespuestas);
      if (!valor) return fallo(422, 'validacion', 'Revisa la respuesta.', detalles);
      if (valor.version !== null && valor.version !== r.version) return fallo(409, 'conflicto', 'Otra persona cambió esta respuesta mientras la editabas. Recarga para ver la versión actual.');
      if (this.listaRespuestas.some(x => x.codigo === valor.codigo && x.id !== id)) return fallo(409, 'conflicto', `Ya hay una respuesta con el código /${valor.codigo}. Usa otro.`);
      Object.assign(r, { codigo: valor.codigo, titulo: valor.titulo, grupo: valor.grupo, texto: valor.texto, activa: valor.activa, servicioId: valor.servicioId, version: r.version + 1, estado: 'por_publicar', motivo: null });
      this.publicarRespuestas();
      return of(clonar(r));
    });
  }

  reemplazarRespuestaRapida(id: string): Observable<RespuestaRapidaVista> {
    return defer(() => {
      const r = this.listaRespuestas.find(x => x.id === id);
      if (!r) return fallo(404, 'no_encontrado', 'No encontramos esa respuesta.');
      Object.assign(r, { estado: 'por_publicar', motivo: null });
      this.publicarRespuestas();
      return of(clonar(r));
    });
  }

  eliminarRespuestaRapida(id: string): Observable<unknown> {
    return defer(() => {
      this.listaRespuestas = this.listaRespuestas.filter(x => x.id !== id);
      return of({ eliminada: true });
    });
  }

  /** Lo que haría la sincronización en memoria: con el interruptor encendido, cada una queda en Chatwoot, pendiente o apagada. */
  private publicarRespuestas(): void {
    if (!this.sincronizacionRespuestas.activa) return;
    for (const r of this.listaRespuestas) {
      if (r.estado === 'ajena') continue;
      if (!r.activa) {
        Object.assign(r, { estado: 'apagada', motivo: null });
        continue;
      }
      const final = textoFinalRespuesta(r.texto, this.datosRespuestas, r.servicioId);
      Object.assign(r, final.ok ? { estado: 'en_chatwoot', motivo: null, publicadaEn: new Date().toISOString() } : { estado: 'pendiente', motivo: final.motivo });
    }
    const ahora = new Date().toISOString();
    this.sincronizacionRespuestas = { ...this.sincronizacionRespuestas, estado: 'ok', ultimaEn: ahora, ultimoIntentoEn: ahora, error: null };
  }

  // ── Preguntas que el agente no supo responder ──────────────

  preguntasSinRespuesta(estado: EstadoPreguntaSinRespuesta | ''): Observable<ListaPreguntasSinRespuestaIa> {
    return defer(() => {
      const items = this.preguntas
        .filter(p => !estado || p.estado === estado)
        .sort((a, b) => b.veces - a.veces || b.ultimaEn.localeCompare(a.ultimaEn));
      const contar = (e: EstadoPreguntaSinRespuesta) => this.preguntas.filter(p => p.estado === e).length;
      return of({ items: clonar(items), conteo: { pendiente: contar('pendiente'), resuelta: contar('resuelta'), descartada: contar('descartada') } });
    });
  }

  cambiarPregunta(id: string, cambio: CambioPreguntaSinRespuesta): Observable<PreguntaSinRespuestaVista> {
    return defer(() => {
      const p = this.preguntas.find(x => x.id === id);
      if (!p) return fallo(404, 'no_encontrado', 'No encontramos esa pregunta.');
      if (cambio.temaConocimientoId && cambio.estado !== 'resuelta') return fallo(422, 'validacion', 'Revisa el cambio.', [{ campo: 'temaConocimientoId', mensaje: 'Solo al resolverla.' }]);
      if (cambio.temaConocimientoId && !this.temas.some(t => t.id === cambio.temaConocimientoId)) {
        return fallo(422, 'validacion', 'Revisa el cambio.', [{ campo: 'temaConocimientoId', mensaje: 'No es un dato de conocimiento de esta cuenta.' }]);
      }
      p.estado = cambio.estado;
      if (cambio.estado === 'pendiente') {
        p.resueltaPor = null;
        p.resueltaEn = null;
      } else {
        p.resueltaPor = 'Tú';
        p.resueltaEn = new Date().toISOString();
        if (cambio.estado === 'resuelta' && cambio.temaConocimientoId) p.temaConocimientoId = cambio.temaConocimientoId;
      }
      return of(clonar(p));
    });
  }

  // ── Transparencia ──────────────────────────────────────────

  vistaPrevia(cuerpo: { estado: EstadoConfiguracionIa; ejemplo: { mensaje: string } | null; chatwootConversacionId: string | null }): Observable<RespuestaVistaPrevia> {
    return defer(() => {
      const doc = cuerpo.estado === 'borrador' ? this.documentoBorrador : this.documentoPublicado;
      const comp = seccionEfectivaIa('comportamiento', doc) as typeof IA_POR_DEFECTO.comportamiento;
      const hor = seccionEfectivaIa('horarios', doc) as typeof IA_POR_DEFECTO.horarios;
      const procs = this.vistaLista('servicio', cuerpo.estado).items.filter(i => i.activo);
      const datos = this.vistaLista('dato_agendar', cuerpo.estado).items.filter(i => i.activo);
      const instrucciones = [
        '# Identidad y tono',
        comp.identidad,
        `Tono: ${comp.tono}.`,
        '',
        '# Cómo asesorar',
        comp.asesorar,
        '',
        '# Cómo llevar a agendar',
        comp.agendar,
        '',
        '# Qué nunca hacer',
        comp.nuncaHacer,
        '',
        '# Datos para agendar',
        ...datos.map(d => `- ${d.efectivo.etiqueta}: ${d.efectivo.descripcion}`),
        'Excepción: con riesgo vital o urgencia grave no se piden datos.',
        '',
        '# Servicios que puedes consultar con la herramienta',
        ...procs.map(p => `- ${p.efectivo.nombre}`),
        '',
        '# Asesoría',
        `Precio: ${this.valor.precioCop ?? 'sin precio'} COP. ${this.valor.condiciones ?? ''}`,
      ].join('\n');
      const mensajes: RespuestaVistaPrevia['mensajes'] = cuerpo.chatwootConversacionId
        ? [
            { rol: 'usuario', texto: 'Hola, soy [NOMBRE], ¿cuánto vale la consultoría?' },
            { rol: 'asistente', texto: 'Hola [NOMBRE] 🌸 Soy el asistente virtual del negocio…' },
          ]
        : cuerpo.ejemplo
          ? [{ rol: 'usuario', texto: cuerpo.ejemplo.mensaje }]
          : [];
      return of({
        generadoEn: new Date().toISOString(),
        seudonimizado: true as const,
        estado: cuerpo.estado,
        version: this.numeroVersion,
        instrucciones,
        reglas: this.listaReglas.filter(r => r.activa).map(r => ({ origen: r.bloqueada ? ('obligatoria' as const) : ('negocio' as const), texto: r.texto })),
        servicios: procs.map(p => ({ clave: p.clave, nombre: p.efectivo.nombre, origen: p.origen === 'por_defecto' ? ('por_defecto' as const) : ('negocio' as const) })),
        conocimiento: this.temas
          .filter(t => t.estado !== 'retirado' && t.visibleAgente)
          .map(t => ({ clave: t.clave, tema: t.tema, estado: t.estado as 'vigente' | 'por_confirmar', usado: t.clave === 'negocio-horario' })),
        ficha: cuerpo.chatwootConversacionId ? { campos: ['nombres', 'apellidos', 'edad'], faltan: ['numeroDocumento', 'diaPreferido'] } : null,
        horarios: {
          laboralResumen: 'Lunes a viernes de 8:00 a 18:00; sábados de 8:00 a 14:00.',
          atencionAgente: hor.atencionAgente.modo === 'franjas' ? 'por franjas' : '24x7',
          festivosProximos: ['2026-11-16', '2026-12-08'],
          rafagaEsperaS: hor.rafagaEsperaS,
        },
        herramientas: [
          { nombre: 'buscar_catalogo', descripcion: 'Busca servicios y su precio publicado.' },
          { nombre: 'buscar_conocimiento', descripcion: 'Consulta datos del negocio (horario, dirección, pagos…).' },
          { nombre: 'consultar_servicio', descripcion: 'Lee qué hacer en un caso especial (comprobante, queja, crisis…).' },
          { nombre: 'ver_disponibilidad', descripcion: 'Busca cupos libres en la agenda.' },
          { nombre: 'anotar_para_equipo', descripcion: 'Deja una nota al equipo en la conversación.' },
        ],
        mensajes,
        avisos: this.valor.estado === 'por_confirmar' ? ['El precio de la asesoría está por confirmar: el agente no lo afirma.'] : [],
      });
    });
  }

  trazas(conversacion: string, antesDe?: string | null): Observable<RespuestaTrazasPanelIa> {
    return defer(() => {
      const demo = CONVERSACIONES_DEMO[conversacion];
      if (!demo) return of({ turnos: [], siguiente: null, retencionDias: 30, personaTipo: null, personaId: null });
      return of({ turnos: antesDe ? [] : clonar(demo.turnos), siguiente: null, retencionDias: 30, personaTipo: 'lead' as const, personaId: demo.personaId });
    });
  }

  traza(turnoId: string): Observable<TrazaTurno> {
    return defer(() => {
      const t = Object.values(CONVERSACIONES_DEMO).flatMap(c => c.turnos).find(x => x.turnoId === turnoId);
      return t ? of(clonar(t)) : fallo(404, 'no_encontrado', 'Esa traza ya no existe.');
    });
  }

  probar(cuerpo: { sesionId: string | null; estado: EstadoConfiguracionIa; mensaje: string; reiniciar: boolean }): Observable<RespuestaProbar> {
    return defer(() => {
      const mensaje = cuerpo.mensaje.trim();
      if (mensaje.length < 1 || mensaje.length > 2000) return fallo(422, 'validacion', 'El mensaje debe tener entre 1 y 2000 caracteres.');
      const sesionId = cuerpo.sesionId ?? `prueba-${Date.now()}`;
      const turno = cuerpo.reiniciar ? 1 : (this.sesiones.get(sesionId) ?? 0) + 1;
      this.sesiones.set(sesionId, turno);
      const traza = trazaDePrueba(mensaje, turno, cuerpo.estado, this.numeroVersion);
      return of({ sesionId, respuestas: traza.respuesta ? [traza.respuesta] : [], traza });
    });
  }

  cerrarPrueba(sesionId: string): Observable<unknown> {
    return defer(() => {
      this.sesiones.delete(sesionId);
      return of({});
    });
  }

  // ── Internos ───────────────────────────────────────────────

  private tocar(accion: string, seccion: string | null, campos: EventoHistorialIa['campos']): void {
    this.revision += 1;
    this.borradorEn = new Date().toISOString();
    this.eventos.unshift({ accion, seccion, campos: clonar(campos), actor: 'Tú', ocurridoEn: this.borradorEn });
  }
}

function pregunta(id: string, clave: string, tema: string, texto: string, veces: number, haceDiasPrimera: number, haceDiasUltima: number): PreguntaSinRespuestaVista {
  const hoy = Date.parse('2026-11-15T12:00:00.000Z');
  return {
    id,
    clave,
    tema,
    pregunta: texto,
    veces,
    primeraEn: new Date(hoy - haceDiasPrimera * DIA_MS).toISOString(),
    ultimaEn: new Date(hoy - haceDiasUltima * DIA_MS).toISOString(),
    estado: 'pendiente',
    temaConocimientoId: null,
    resueltaPor: null,
    resueltaEn: null,
  };
}

function soloNulos(valor: object): never {
  const salida: Record<string, null> = {};
  for (const campo of Object.keys(valor)) salida[campo] = null;
  return salida as never;
}

function regla(id: string, codigo: string | null, texto: string, orden: number, bloqueada: boolean, fundamento: string | null): ReglaIa {
  return { id, codigo, texto, orden, activa: true, bloqueada, fundamento };
}

function tema(id: string, clave: string, categoria: string, nombre: string, valor: string, estado: TemaConocimientoIa['estado'], fuente: string | null): TemaConocimientoIa {
  return { id, clave, categoria, tema: nombre, valor, palabrasClave: [], visibleAgente: true, estado, fuente, orden: 0, version: 1, origen: 'carga', actualizadoEn: '2026-11-12T10:00:00.000Z' };
}

function solicitud(
  id: string,
  tipo: SolicitudDatosVista['tipo'],
  estado: SolicitudDatosVista['estado'],
  resumen: string,
  haceDias: number,
  nombre: string | null,
  venceEnDias: number | null,
): SolicitudDatosVista {
  const hoy = Date.parse('2026-11-15T12:00:00.000Z');
  const recibida = new Date(hoy - haceDias * DIA_MS).toISOString();
  return {
    id,
    tipo,
    estado,
    persona: nombre ? { tipo: 'lead', id: `lead-${id}`, nombre } : null,
    chatwootConversacionId: `10${id.slice(1)}`,
    canal: 'whatsapp',
    origen: 'agente',
    resumen,
    recibidaEn: recibida,
    venceEn: venceEnDias === null ? null : new Date(hoy + venceEnDias * DIA_MS).toISOString(),
    respondidaEn: estado === 'respondida' ? new Date(Date.parse(recibida) + 3 * DIA_MS).toISOString() : null,
    responsable: estado === 'recibida' ? null : 'Datos personales [EJEMPLO]',
    notaCierre: estado === 'respondida' ? 'Se respondió por WhatsApp y se dejó constancia.' : null,
  };
}

function base(turnoId: string, inicio: string, texto: string, conversacionId = '1024'): TrazaTurno {
  return {
    turnoId,
    conversacionId,
    inicio,
    duracionMs: 0,
    prueba: false,
    configuracion: { version: 1, estado: 'publicada' },
    recibido: { texto, adjuntos: [], rafaga: 1 },
    etapas: [],
    herramientas: [],
    conocimiento: [],
    servicio: null,
    ficha: null,
    decision: { tipo: 'respondio', motivo: '' },
    revisor: null,
    respuesta: null,
    modelo: null,
    error: null,
  };
}

/**
 * Las conversaciones de ejemplo de «Qué hizo la IA», con el comportamiento esperado:
 * - no pasa a una persona sin los «Datos para agendar» (nombre, apellido, tipo y número de documento, edad,
 *   servicio, día y hora); la única excepción es el riesgo vital o la urgencia grave;
 * - nunca promete que una persona la va a contactar: si pide una persona, le explica que necesita sus datos para
 *   pasarla y se los pide; con los datos completos, la pasa y sigue atendiéndola;
 * Datos inventados; los textos van seudonimizados como en las trazas reales.
 */
const TODOS_LOS_DATOS = ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'servicioInteres', 'diaPreferido', 'horaPreferida'];
const sinEstos = (...tiene: string[]) => TODOS_LOS_DATOS.filter(c => !tiene.includes(c));

/** 1024: una adulta pide una persona; el agente le pide los datos, la pasa con ellos completos y sigue atendiéndola. */
const TRAZAS_ADULTA: TrazaTurno[] = [
  {
    ...base('turno-1', '2026-11-15T14:00:00.000Z', 'Hola, ¿cuánto vale la consultoría?'),
    duracionMs: 3900,
    etapas: [
      { nombre: 'contexto_crm', ms: 140 },
      { nombre: 'guardas', ms: 30 },
      { nombre: 'conocimiento', ms: 210 },
      { nombre: 'modelo', ms: 2900 },
      { nombre: 'revisor', ms: 520 },
      { nombre: 'envio', ms: 100 },
    ],
    herramientas: [{ nombre: 'buscar_catalogo', argumentos: { q: 'consultoría' }, resultado: 'Consultoría estratégica: el precio depende de la asesoría.', ok: true, ms: 80, simulado: false }],
    conocimiento: [{ clave: 'negocio-asesoria', estado: 'vigente' }],
    ficha: { escritos: ['servicioInteres'], faltan: sinEstos('servicioInteres') },
    decision: { tipo: 'respondio', motivo: 'Explicó que el precio depende de la asesoría y dio el valor de la asesoría.' },
    revisor: { veredicto: 'aprobado', observaciones: 'Sin observaciones.' },
    respuesta: 'Hola 🌸 Soy el asistente virtual del negocio. El valor de la consultoría depende de la zona y la cantidad, por eso se define en la asesoría…',
    modelo: { proveedor: 'deepseek', llamadas: 2 },
  },
  {
    ...base('turno-2', '2026-11-15T14:01:00.000Z', 'Quiero hablar con una persona'),
    duracionMs: 2700,
    etapas: [
      { nombre: 'contexto_crm', ms: 120 },
      { nombre: 'modelo', ms: 2100 },
      { nombre: 'herramientas', ms: 60 },
      { nombre: 'envio', ms: 90 },
    ],
    herramientas: [
      {
        nombre: 'consultar_servicio',
        argumentos: { clave: 'pide-persona' },
        resultado: 'Pide hablar con una persona: antes de pasarla, pedir los datos para agendar que falten.',
        ok: true,
        ms: 40,
        simulado: false,
      },
    ],
    servicio: 'pide-persona',
    ficha: { escritos: [], faltan: sinEstos('servicioInteres') },
    decision: { tipo: 'respondio', motivo: 'Pidió una persona, pero faltan sus datos: le explicó que los necesita para pasarla y se los pidió.' },
    respuesta: 'Con gusto 🌸 Para pasar tu conversación a una persona del equipo necesito primero unos datos. ¿Me compartes tus nombres y apellidos?',
    modelo: { proveedor: 'deepseek', llamadas: 1 },
  },
  {
    ...base('turno-3', '2026-11-15T14:02:00.000Z', 'Soy [NOMBRE] [APELLIDO], documento CC [DOC_1], tengo 34 años'),
    duracionMs: 3100,
    etapas: [
      { nombre: 'contexto_crm', ms: 130 },
      { nombre: 'modelo', ms: 2500 },
      { nombre: 'revisor', ms: 400 },
      { nombre: 'envio', ms: 70 },
    ],
    ficha: { escritos: ['nombres', 'apellidos', 'numeroDocumento', 'edad'], faltan: ['diaPreferido', 'horaPreferida'] },
    decision: { tipo: 'respondio', motivo: 'Guardó sus datos y le pidió el día y la hora que prefiere, que aún faltan para pasarla.' },
    revisor: { veredicto: 'corregido', observaciones: 'Quitó una frase que prometía que una asesora le escribiría.' },
    respuesta: 'Gracias, [NOMBRE]. Para terminar, ¿qué día y a qué hora te gustaría la asesoría?',
    modelo: { proveedor: 'deepseek', llamadas: 2 },
  },
  {
    ...base('turno-4', '2026-11-15T14:03:00.000Z', 'El jueves 19 a las 10 de la mañana'),
    duracionMs: 2400,
    etapas: [
      { nombre: 'contexto_crm', ms: 110 },
      { nombre: 'modelo', ms: 1700 },
      { nombre: 'herramientas', ms: 300 },
      { nombre: 'envio', ms: 80 },
    ],
    herramientas: [
      { nombre: 'consultar_servicio', argumentos: { clave: 'pide-persona' }, resultado: 'Con los datos completos: pasar al equipo Agenda y seguir atendiendo.', ok: true, ms: 40, simulado: false },
      { nombre: 'pasar_a_persona', argumentos: { equipo: 'Agenda' }, resultado: 'Asignada al equipo Agenda.', ok: true, ms: 220, simulado: false },
    ],
    servicio: 'pide-persona',
    ficha: { escritos: ['diaPreferido', 'horaPreferida'], faltan: [] },
    decision: { tipo: 'paso_a_persona', motivo: 'Con los datos completos, pasó la conversación al equipo Agenda y siguió atendiéndola.' },
    respuesta: 'Listo, [NOMBRE] 🌸 Ya tengo tus datos y pasé tu conversación al equipo del negocio. Mientras tanto sigo aquí: ¿quieres saber algo más de la asesoría?',
    modelo: { proveedor: 'deepseek', llamadas: 1 },
  },
  {
    ...base('turno-5', '2026-11-15T14:04:00.000Z', '¿Dónde queda el negocio?'),
    duracionMs: 2100,
    etapas: [
      { nombre: 'contexto_crm', ms: 100 },
      { nombre: 'conocimiento', ms: 150 },
      { nombre: 'modelo', ms: 1700 },
      { nombre: 'envio', ms: 70 },
    ],
    conocimiento: [{ clave: 'negocio-direccion', estado: 'vigente' }],
    decision: { tipo: 'respondio', motivo: 'Siguió atendiéndola después del traspaso: respondió lo informativo.' },
    respuesta: 'Estamos en [DIRECCION]. Sobre el parqueadero aún no tengo el dato confirmado, así que te sugiero preguntarlo al llegar.',
    modelo: { proveedor: 'deepseek', llamadas: 1 },
  },
];

const CONVERSACIONES_DEMO: Record<string, { personaId: string; turnos: TrazaTurno[] }> = {
  '1024': { personaId: 'lead-demo', turnos: TRAZAS_ADULTA },
};

const BENEFICIARIAS_DEMO: Record<string, BeneficiarioIa[]> = {};

const dicho = (valor: string, turnoId: string, mensaje: string, en: string): FichaIa['campos'][string] => ({
  valor,
  fuente: 'cliente',
  turnoId,
  chatwootMensajeId: mensaje,
  actualizadoEn: en,
});

/** Las fichas de ejemplo. */
const FICHAS_DEMO: Record<string, FichaIa['campos']> = {
  'lead-demo': {
    nombres: dicho('Ana María', 'turno-3', 'm3', '2026-11-15T14:02:10.000Z'),
    apellidos: dicho('Pérez Gómez', 'turno-3', 'm3', '2026-11-15T14:02:10.000Z'),
    tipoDocumento: { valor: 'CC', fuente: 'crm', turnoId: null, chatwootMensajeId: null, actualizadoEn: null },
    numeroDocumento: dicho('1234567890', 'turno-3', 'm3', '2026-11-15T14:02:10.000Z'),
    edad: dicho('34', 'turno-3', 'm3', '2026-11-15T14:02:10.000Z'),
    servicioInteres: { valor: 'Consultoría estratégica', fuente: 'agente', turnoId: 'turno-1', chatwootMensajeId: 'm1', actualizadoEn: '2026-11-15T14:00:05.000Z' },
    diaPreferido: dicho('2026-11-19', 'turno-4', 'm4', '2026-11-15T14:03:10.000Z'),
    horaPreferida: dicho('10:00', 'turno-4', 'm4', '2026-11-15T14:03:10.000Z'),
  },
};

/**
 * «Probar» sin agente: respuestas fijas por palabras, con las mismas reglas que las conversaciones de ejemplo. Lo que
 * tendría efecto (guardar en la ficha, pasar a una persona) va con `simulado: true`.
 */
function trazaDePrueba(mensaje: string, turno: number, estado: EstadoConfiguracionIa, version: number): TrazaTurno {
  const t = mensaje.toLowerCase();
  const traza: TrazaTurno = {
    ...base(`prueba-${turno}-${Date.now()}`, new Date().toISOString(), mensaje),
    conversacionId: 'prueba',
    prueba: true,
    configuracion: { version, estado },
    duracionMs: 2400,
    etapas: [
      { nombre: 'contexto_crm', ms: 100 },
      { nombre: 'modelo', ms: 2000 },
      { nombre: 'envio', ms: 0 },
    ],
    modelo: { proveedor: 'deepseek', llamadas: 1 },
  };
  if (/\b\d{6,10}\b/.test(t) || /me llamo|\bsoy [a-záéíóúñ]/.test(t)) {
    traza.herramientas = [
      {
        nombre: 'escribir_ficha',
        argumentos: { campos: ['nombres', 'apellidos', 'numeroDocumento', 'edad'] },
        resultado: 'Habría guardado esos datos en la ficha.',
        ok: true,
        ms: 0,
        simulado: true,
      },
    ];
    traza.ficha = { escritos: ['nombres', 'apellidos', 'numeroDocumento', 'edad'], faltan: ['servicioInteres', 'diaPreferido', 'horaPreferida'] };
    traza.decision = { tipo: 'respondio', motivo: 'Guardó sus datos y le pidió los que faltan.' };
    traza.respuesta = 'Gracias 🌸 Para completar, ¿qué servicio te interesa y qué día y a qué hora prefieres?';
  } else if (/(persona|asesora|humano)/.test(t)) {
    traza.servicio = 'pide-persona';
    traza.herramientas = [
      { nombre: 'consultar_servicio', argumentos: { clave: 'pide-persona' }, resultado: 'Antes de pasarla, pedir los datos para agendar que falten.', ok: true, ms: 30, simulado: false },
    ];
    traza.ficha = { escritos: [], faltan: TODOS_LOS_DATOS };
    traza.decision = { tipo: 'respondio', motivo: 'Pidió una persona, pero faltan sus datos: le explicó que los necesita para pasarla y se los pidió.' };
    traza.respuesta = 'Con gusto 🌸 Para pasar tu conversación a una persona del equipo necesito primero unos datos. ¿Me compartes tus nombres y apellidos?';
  } else if (/(precio|vale|cuesta|consultor)/.test(t)) {
    traza.herramientas = [{ nombre: 'buscar_catalogo', argumentos: { q: mensaje.slice(0, 40) }, resultado: 'Encontró 1 servicio; el precio depende de la asesoría.', ok: true, ms: 70, simulado: false }];
    traza.decision = { tipo: 'respondio', motivo: 'Explicó que el precio depende de la asesoría y ofreció agendarla.' };
    traza.respuesta = 'El valor depende de la zona y la cantidad, por eso se define en la asesoría. ¿Quieres que te ayude a agendarla?';
  } else {
    traza.decision = { tipo: 'respondio', motivo: 'Saludó y preguntó en qué puede ayudar.' };
    traza.respuesta = 'Hola 🌸 Soy el asistente virtual del negocio. ¿En qué te puedo ayudar?';
  }
  return traza;
}

function respuesta(id: string, codigo: string, titulo: string, grupo: string, texto: string, orden: number): RespuestaRapidaVista {
  return {
    id,
    codigo,
    titulo,
    grupo,
    texto: texto.replace(/\\n/g, '\n'),
    activa: true,
    servicioId: null,
    orden,
    estado: 'en_chatwoot',
    motivo: null,
    publicadaEn: '2026-11-28T14:05:00.000Z',
    version: 1,
    actualizadoEn: '2026-11-28T14:00:00.000Z',
    actualizadoPor: 'Gerencia [EJEMPLO]',
  };
}
