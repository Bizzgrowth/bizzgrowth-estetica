import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { MatDialog } from '@angular/material/dialog';
import { tap } from 'rxjs';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import {
  ConfirmarDialogComponent,
  type DatosConfirmar,
} from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import {
  AgenteService,
  PROVEEDORES_LLM,
  type AbusoAgente,
  type CambioOperacion,
  type ModoLlm,
  type OperacionAgente,
  type ProveedorLlm,
  type ProveedorModeloVista,
  type SenalTomaControl,
  type VistaAgente,
} from '../../../core/shared/services/agente.service';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { horaNegocio } from '../../../core/shared/utilidades/formato';
import { esRolPlataforma } from '../ia/permisos-ia';
import {
  ESPERA_MODELO,
  MAXIMO_RESPALDO,
  MODOS_LISTA,
  NOMBRE_PROVEEDOR,
  NUMEROS_ABUSO,
  PAUSA_MODELO,
  SENALES_TOMA_CONTROL,
  leerEspera,
  leerNumero,
  leerPausa,
  leerPesos,
  reparto,
  vistaPrevia,
  motivoNoDisponible,
  limpiarRespaldo,
  mover,
  operacionVacia,
  senalesParaGuardar,
  type CampoNumeroAbuso,
} from './modelo-agente';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

type Estado = 'cargando' | 'lista' | 'prohibido' | 'error';
type Cerebro = OperacionAgente['cerebro'];
/** La lista del modelo: autorizados, reparto, porcentajes, espera, pausa y modelo de cada servicio. */
type ListaModelo = Pick<CambioOperacion, 'llmModo' | 'llmPausaMin' | 'llmModelos' | 'llmAutorizados' | 'llmPesos' | 'llmEsperaSeg'>;
type Revisor = OperacionAgente['revisor'];

/** Un error de guardado listo para enseñar: qué pasó y, si el servidor lo dijo, en qué campos. */
interface ErrorGuardado {
  titulo: string;
  mensaje: string;
  detalles: string[];
}

/**
 * Qué parte se ve: `negocio` («Modelo y protección»: los servicios autorizados, el principal, el respaldo, el reparto
 * entre ellos, la espera, la pausa tras una falla, el modelo de cada uno y la protección contra abuso) o `plataforma`
 * («Avanzado (plataforma)»: cómo redacta, el revisor, la continuidad tras el traspaso y los límites de llamadas al
 * modelo). Cada ajuste vive en una sola de las dos.
 */
export type VistaModeloAgente = 'negocio' | 'plataforma';

/** Límites de la protección que son técnicos (llamadas al modelo): van en la vista de la plataforma. */
const NUMEROS_PLATAFORMA: ReadonlySet<CampoNumeroAbuso> = new Set(['llamadasConversacionDia', 'llamadasContactoDia']);

/** Texto de cada campo numérico, vacío si va a lo del servidor. */
function textosDe(abuso: AbusoAgente): Record<CampoNumeroAbuso, string> {
  const textos = {} as Record<CampoNumeroAbuso, string>;
  for (const def of NUMEROS_ABUSO) textos[def.clave] = abuso[def.clave] === null ? '' : String(abuso[def.clave]);
  return textos;
}

/**
 * «Modelo y protección» (`/panel/modelo-agente`): qué proveedor de modelo usa
 * el agente y en qué orden prueba los demás si falla, los dos interruptores
 * del agente y los límites de la protección contra abuso.
 *
 * Es una página propia y no una pestaña de «Agente IA» porque esa ruta enseña
 * a propósito «aún no está conectada» (`agente-no-conectado.component.ts`), y
 * esto sí lo lee el agente en cada turno.
 *
 * Todo campo vacío es `null`: «usar el del servidor». Por eso cada valor por
 * defecto se enseña como guía y no se rellena: rellenarlo lo fijaría y un
 * cambio futuro en el servidor ya no llegaría.
 *
 * Quién cambia qué lo decide el servidor; la pantalla solo lo anticipa para
 * no ofrecer lo que va a responder con 403: sin `ia:gestionar` todo es
 * de solo lectura; con él, el negocio elige los servicios, el respaldo y el
 * reparto, y los interruptores de redacción son solo de owner/admin.
 *
 * La lectura va por la caché común (`recurso()`): al volver se ve al instante
 * y se refresca sola cada 60 s. Un refresco solo se pone en el formulario si
 * no hay nada escrito sin guardar: nunca pisa lo que la persona está editando.
 */
@Component({
  selector: 'app-modelo-agente',
  standalone: true,
  imports: [NgTemplateOutlet, SELECTOR_CRM, AyudaComponent, CabeceraPaginaComponent, EstadoVacioComponent, IconoComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './modelo-agente.component.html',
  styleUrl: './modelo-agente.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ModeloAgenteComponent {
  private agente = inject(AgenteService);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private almacen = inject(AlmacenDatos);

  /** La parte que enseña esta pantalla (ver `VistaModeloAgente`). */
  readonly vista = input<VistaModeloAgente>('negocio');

  /**
   * Los servicios que se enseñan: los que el negocio autorizó. Uno que no autorizó no se puede usar ni habilitar desde
   * aquí, así que no sale (ni en la lista, ni en el principal, ni en el respaldo).
   */
  readonly proveedores = computed(() => PROVEEDORES_LLM.filter(p => !this.avisoListaPermitida(p)));
  readonly nombre = NOMBRE_PROVEEDOR;
  /** Los límites de la protección que enseña esta vista. */
  readonly numerosAbuso = computed(() => NUMEROS_ABUSO.filter(d => NUMEROS_PLATAFORMA.has(d.clave) === (this.vista() === 'plataforma')));
  readonly maximoRespaldo = MAXIMO_RESPALDO;

  // Los tres estados de cada interruptor. El primero ('') es `null`: con un
  // interruptor de dos posiciones no habría forma de volver a lo del servidor.
  readonly opcionesCerebro = [
    { v: '', t: 'El de siempre' },
    { v: 'apagado', t: 'Reglas y textos fijos' },
    { v: 'herramientas', t: 'Redacción libre' },
  ] as const;
  readonly opcionesRevisor = [
    { v: '', t: 'Lo de siempre' },
    { v: 'encendido', t: 'Encendido' },
    { v: 'apagado', t: 'Apagado' },
  ] as const;
  readonly opcionesProteccion = [
    { v: '', t: 'La de siempre' },
    { v: 'si', t: 'Encendida' },
    { v: 'no', t: 'Apagada' },
  ] as const;
  // «Continuidad tras el traspaso»: «Usar el del servidor», «Sí» y «No», y las tres señales.
  readonly opcionesTrasResponde = [
    { v: '', t: 'Lo de siempre' },
    { v: 'si', t: 'Sí' },
    { v: 'no', t: 'No' },
  ] as const;
  readonly senalesTomaControl = SENALES_TOMA_CONTROL;
  readonly modosLista = MODOS_LISTA;
  readonly pausaModelo = PAUSA_MODELO;
  readonly esperaModelo = ESPERA_MODELO;

  /** Código HTTP del último fallo al leer: «sin permiso» (403) no es lo mismo que «sin conexión». */
  private readonly estadoFallo = signal<number | null>(null);
  readonly lectura = recurso('agente:vista', () =>
    this.agente.obtener().pipe(
      tap({
        next: () => this.estadoFallo.set(null),
        error: (error: unknown) => this.estadoFallo.set(esErrorApi(error) ? error.estado : null),
      }),
    ),
  );
  /** Ya hay una respuesta del servidor en el formulario. */
  private readonly aplicada = signal(false);

  readonly estado = computed<Estado>(() => {
    if (this.aplicada()) return 'lista';
    if (this.lectura.error() && !this.lectura.tieneDatos()) return this.estadoFallo() === 403 ? 'prohibido' : 'error';
    return 'cargando';
  });
  readonly mensajeCarga = computed(() => this.lectura.error() ?? '');
  /** El servidor respondió sin `operacion`: todavía no tiene el contrato 3.2. */
  readonly sinSoporte = signal(false);
  readonly conClave = signal<readonly ProveedorLlm[]>(['deepseek']);
  /**
   * lo que el servidor dice de cada proveedor (clave, autorización de la configuración, herramientas y modelos).
   * `null` con un backend anterior: entonces solo cuenta la clave, como antes, y no se manda nada de lo nuevo.
   */
  readonly proveedoresModelo = signal<readonly ProveedorModeloVista[] | null>(null);
  readonly soportaLista = computed(() => this.proveedoresModelo() !== null);
  // Estado del formulario de lo nuevo: autorizados, modo, pausa (texto, como los límites) y modelo de cada uno.
  readonly autorizados = signal<ProveedorLlm[]>(['deepseek']);
  readonly modo = signal<ModoLlm | null>(null);
  readonly pausaTexto = signal('');
  readonly modelos = signal<Partial<Record<ProveedorLlm, string>>>({});
  /** Migración 181: los porcentajes (texto, por proveedor) y la espera a cada uno (texto). */
  readonly pesosTexto = signal<Partial<Record<ProveedorLlm, string>>>({});
  readonly esperaTexto = signal('');
  private readonly originalLista = signal('');
  /** La lista del modelo tal como la dijo el servidor, para contar qué cambió antes de pedir confirmación. */
  private readonly listaOriginal = signal<ListaModelo | null>(null);
  /** Lo último que dijo el servidor, para saber si hay algo por guardar. */
  private readonly original = signal<OperacionAgente>(operacionVacia());

  // Estado del formulario. Los números se guardan como texto: hace falta lo
  // escrito tal cual para decir qué está mal sin borrarlo.
  readonly proveedor = signal<ProveedorLlm | null>(null);
  readonly respaldo = signal<ProveedorLlm[]>([]);
  readonly cerebro = signal<Cerebro>(null);
  readonly revisor = signal<Revisor>(null);
  readonly proteccion = signal<boolean | null>(null);
  readonly trasResponde = signal<boolean | null>(null);
  readonly trasSenales = signal<SenalTomaControl[]>([]);
  readonly numeros = signal<Record<CampoNumeroAbuso, string>>(textosDe(operacionVacia().abuso));

  readonly guardando = signal(false);
  readonly errorGuardado = signal<ErrorGuardado | null>(null);
  /** Lo que se le dice al lector de pantalla al reordenar el respaldo. */
  readonly anuncio = signal('');

  readonly puedeConfigurar = puedeEscribir(this.sesion, 'ia:gestionar');
  readonly esPlataforma = computed(() => esRolPlataforma(this.sesion.usuario()?.rol));
  /** Los servicios, el respaldo y el reparto los maneja el negocio con el permiso del módulo. */
  readonly editaModelo = computed(() => this.puedeConfigurar);
  /** El modo de redacción, el revisor y lo de tras el traspaso: solo el perfil de plataforma. */
  readonly editaInterruptores = computed(() => this.puedeConfigurar && this.esPlataforma());
  readonly editaAbuso = this.puedeConfigurar;

  /** Los que pueden pasar al respaldo: ni el principal ni los que ya están. */
  readonly candidatosRespaldo = computed(() =>
    this.proveedores().filter(p => p !== this.proveedor() && !this.respaldo().includes(p)),
  );
  readonly respaldoLleno = computed(() => this.respaldo().length >= MAXIMO_RESPALDO);

  readonly erroresNumeros = computed(() => {
    const errores = {} as Record<CampoNumeroAbuso, string | null>;
    for (const def of NUMEROS_ABUSO) errores[def.clave] = leerNumero(this.numeros()[def.clave], def).error;
    return errores;
  });
  readonly errorPausa = computed(() => leerPausa(this.pausaTexto()).error);
  readonly errorEspera = computed(() => leerEspera(this.esperaTexto()).error);
  /** Los de la lista, en orden: el principal y el respaldo. */
  readonly enLista = computed<ProveedorLlm[]>(() => [...(this.proveedor() ? [this.proveedor()!] : []), ...this.respaldo()]);
  readonly errorPesos = computed(() => (this.modo() === 'porcentaje' ? leerPesos(this.pesosTexto(), this.enLista()).error : null));
  readonly hayErrores = computed(
    () =>
      Object.values(this.erroresNumeros()).some(e => e !== null) ||
      this.errorPausa() !== null ||
      this.errorEspera() !== null ||
      this.errorPesos() !== null,
  );
  /** La parte de cada uno en el modo «Por porcentaje», en proporción (para enseñarla junto a cada campo). */
  readonly repartoActual = computed(() => reparto(leerPesos(this.pesosTexto(), this.enLista()).valor, this.enLista()));
  /** «Cuando… entonces…»: lo que va a pasar con lo que hay en pantalla, antes de guardar. */
  readonly previa = computed(() =>
    vistaPrevia({
      lista: this.enLista().filter(p => this.autorizados().includes(p)),
      modo: this.modo() ?? 'orden',
      esperaSeg: leerEspera(this.esperaTexto()).valor ?? ESPERA_MODELO.defecto,
      pausaMin: leerPausa(this.pausaTexto()).valor ?? PAUSA_MODELO.defecto,
      pesos: leerPesos(this.pesosTexto(), this.enLista()).valor,
    })
      // Sin otro servicio que se pueda poner de respaldo, no se sugiere agregarlo.
      .map(l => (this.candidatosRespaldo().length === 0 ? l.replace(/ Agrega un servicio de respaldo para que la IA siga sola\.$/, '') : l)),
  );

  /** la lista nueva tal como está en pantalla (se manda solo si el servidor la conoce). */
  readonly lista = computed<ListaModelo>(() => {
    const enLista = new Set<ProveedorLlm>(this.enLista());
    const modelos = Object.fromEntries(Object.entries(this.modelos()).filter(([p, m]) => m && enLista.has(p as ProveedorLlm)));
    return {
      llmModo: this.modo(),
      llmPausaMin: leerPausa(this.pausaTexto()).valor,
      llmModelos: Object.keys(modelos).length > 0 ? modelos : null,
      llmAutorizados: PROVEEDORES_LLM.filter(p => this.autorizados().includes(p)),
      llmPesos: this.modo() === 'porcentaje' ? leerPesos(this.pesosTexto(), this.enLista()).valor : null,
      llmEsperaSeg: leerEspera(this.esperaTexto()).valor,
    };
  });

  /** Los de la lista (principal y respaldo) que tienen modelos para elegir. */
  readonly conModelos = computed(() => {
    const vista = this.proveedoresModelo() ?? [];
    const enLista = [...(this.proveedor() ? [this.proveedor()!] : []), ...this.respaldo()];
    return enLista.flatMap(p => {
      const datos = vista.find(v => v.id === p);
      return datos && datos.modelos.length > 0 ? [{ id: p, modelos: datos.modelos }] : [];
    });
  });

  /** «Usar el del servidor» con DeepSeek sin autorizar: el agente no tendría a quién preguntar. */
  readonly servidorSinAutorizar = computed(
    () => this.soportaLista() && this.proveedor() === null && this.respaldo().length === 0 && !this.autorizados().includes('deepseek'),
  );

  /** La operación tal como está en pantalla, con la misma forma que la del servidor. */
  readonly actual = computed<OperacionAgente>(() => {
    const abuso = { proteccion: this.proteccion() } as AbusoAgente;
    for (const def of NUMEROS_ABUSO) abuso[def.clave] = leerNumero(this.numeros()[def.clave], def).valor;
    const respaldo = limpiarRespaldo(this.respaldo(), this.proveedor());
    return {
      llmProveedor: this.proveedor(),
      // Vacío viaja como `null`: no es «ninguno», es «lo del servidor».
      llmRespaldo: respaldo.length > 0 ? respaldo : null,
      abuso,
      cerebro: this.cerebro(),
      revisor: this.revisor(),
      // Ninguna señal marcada viaja como `null`: «usar las del servidor».
      trasTraspaso: { responde: this.trasResponde(), senales: senalesParaGuardar(this.trasSenales()) },
    };
  });

  readonly hayCambios = computed(
    () => JSON.stringify(this.actual()) !== JSON.stringify(this.original()) || (this.soportaLista() && JSON.stringify(this.lista()) !== this.originalLista()),
  );

  constructor() {
    // Cada respuesta del servidor (la primera, la de la caché o un refresco)
    // va al formulario, salvo que haya algo escrito sin guardar o un guardado
    // en curso: eso no se pisa.
    effect(() => {
      const vista = this.lectura.datos();
      if (!vista) return;
      untracked(() => {
        if (this.aplicada() && (this.hayCambios() || this.guardando())) return;
        this.aplicar(vista);
        this.aplicada.set(true);
      });
    });
  }

  /** Hora de lo que se ve, para el aviso de refresco fallido. */
  horaLectura(): string {
    const fecha = this.lectura.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  /**
   * Se puede elegir: con el servidor de, con clave, autorizado y con herramientas; con uno anterior,
   * solo con clave (como antes).
   */
  tieneClave(proveedor: ProveedorLlm): boolean {
    const vista = this.proveedoresModelo();
    if (vista) {
      const datos = vista.find(v => v.id === proveedor);
      return !!datos && datos.conClave && this.autorizados().includes(proveedor) && datos.herramientas;
    }
    return this.conClave().includes(proveedor);
  }

  /** Por qué no se puede elegir (para la lista), o `null`. */
  motivo(proveedor: ProveedorLlm): string | null {
    const vista = this.proveedoresModelo();
    if (!vista) return this.conClave().includes(proveedor) ? null : 'sin clave';
    const datos = vista.find(v => v.id === proveedor);
    if (!datos) return 'sin clave';
    return motivoNoDisponible({ ...datos, autorizado: this.autorizados().includes(proveedor) });
  }

  proveedorConClave(proveedor: ProveedorLlm): boolean {
    return this.proveedoresModelo()?.find(v => v.id === proveedor)?.conClave ?? this.conClave().includes(proveedor);
  }

  //*****************************//
  //**** Lista del modelo    ****//
  //*****************************//

  estaAutorizado(proveedor: ProveedorLlm): boolean {
    return this.autorizados().includes(proveedor);
  }

  /** 2.15 /: por qué no se puede marcar (no está la configuración), o null. */
  avisoListaPermitida(proveedor: ProveedorLlm): string | null {
    const v = this.proveedoresModelo()?.find(x => x.id === proveedor);
    return v && v.listaPermitida === false ? (v.avisoListaPermitida ?? 'No lo ha autorizado el negocio.') : null;
  }

  /** Marca o desmarca un servicio en «Servicios que puede usar la IA». Al desmarcar, sale de la lista (como en el servidor). */
  alternarAutorizado(proveedor: ProveedorLlm, evento: Event): void {
    if (!this.editaModelo()) return;
    const marcado = (evento.target as HTMLInputElement).checked;
    this.autorizados.update(lista => PROVEEDORES_LLM.filter(p => (p === proveedor ? marcado : lista.includes(p))));
    if (marcado) return;
    const respaldo = this.respaldo().filter(p => p !== proveedor);
    if (this.proveedor() === proveedor) {
      this.proveedor.set(respaldo.shift() ?? null);
    }
    this.respaldo.set(respaldo);
    this.anuncio.set(`${NOMBRE_PROVEEDOR[proveedor]} deja de estar autorizado y sale de la lista.`);
  }

  elegirModo(valor: string): void {
    this.modo.set(valor === 'rotar' || valor === 'orden' || valor === 'porcentaje' ? valor : null);
  }

  /** La ayuda del modo elegido. */
  ayudaModo(): string {
    return (MODOS_LISTA.find(m => m.valor === (this.modo() ?? 'orden')) ?? MODOS_LISTA[0]!).ayuda;
  }

  pesoDe(proveedor: ProveedorLlm): string {
    return this.pesosTexto()[proveedor] ?? '';
  }

  escribirPeso(proveedor: ProveedorLlm, evento: Event): void {
    const texto = (evento.target as HTMLInputElement).value;
    this.pesosTexto.update(p => ({ ...p, [proveedor]: texto }));
  }

  parteDe(proveedor: ProveedorLlm): number {
    return this.repartoActual().find(r => r.id === proveedor)?.pct ?? 0;
  }

  escribirEspera(evento: Event): void {
    this.esperaTexto.set((evento.target as HTMLInputElement).value);
  }

  escribirPausa(evento: Event): void {
    this.pausaTexto.set((evento.target as HTMLInputElement).value);
  }

  modeloDe(proveedor: ProveedorLlm): string {
    return this.modelos()[proveedor] ?? '';
  }

  elegirModelo(proveedor: ProveedorLlm, valor: string): void {
    this.modelos.update(m => ({ ...m, [proveedor]: valor || undefined }));
  }

  //*****************************//
  //**** Modelo y respaldo   ****//
  //*****************************//

  elegirProveedor(valor: string): void {
    const proveedor = (PROVEEDORES_LLM as readonly string[]).includes(valor) ? (valor as ProveedorLlm) : null;
    this.proveedor.set(proveedor);
    // El principal no puede estar también en el respaldo: sale de ahí.
    this.respaldo.update(lista => limpiarRespaldo(lista, proveedor));
  }

  agregarRespaldo(proveedor: ProveedorLlm): void {
    if (!this.editaModelo() || !this.tieneClave(proveedor) || this.respaldoLleno()) return;
    this.respaldo.update(lista => limpiarRespaldo([...lista, proveedor], this.proveedor()));
    this.anuncio.set(`${NOMBRE_PROVEEDOR[proveedor]} queda de respaldo en el puesto ${this.respaldo().length}.`);
  }

  quitarRespaldo(proveedor: ProveedorLlm): void {
    if (!this.editaModelo()) return;
    this.respaldo.update(lista => lista.filter(p => p !== proveedor));
    this.anuncio.set(`${NOMBRE_PROVEEDOR[proveedor]} sale del respaldo.`);
  }

  moverRespaldo(indice: number, paso: -1 | 1): void {
    if (!this.editaModelo()) return;
    const proveedor = this.respaldo()[indice];
    if (!proveedor) return;
    this.respaldo.update(lista => mover(lista, indice, paso));
    const puesto = this.respaldo().indexOf(proveedor) + 1;
    this.anuncio.set(`${NOMBRE_PROVEEDOR[proveedor]} pasa al puesto ${puesto}.`);
    this.enfocarMover(proveedor, paso);
  }

  //*****************************//
  //**** Interruptores       ****//
  //*****************************//

  elegirCerebro(valor: string): void {
    this.cerebro.set(valor === 'apagado' || valor === 'herramientas' ? valor : null);
  }

  elegirRevisor(valor: string): void {
    this.revisor.set(valor === 'apagado' || valor === 'encendido' ? valor : null);
  }

  elegirTrasResponde(valor: string): void {
    this.trasResponde.set(valor === 'si' ? true : valor === 'no' ? false : null);
  }

  tieneSenal(senal: SenalTomaControl): boolean {
    return this.trasSenales().includes(senal);
  }

  alternarSenal(senal: SenalTomaControl, evento: Event): void {
    const marcada = (evento.target as HTMLInputElement).checked;
    this.trasSenales.update(lista => senalesParaGuardar(marcada ? [...lista, senal] : lista.filter(s => s !== senal)) ?? []);
  }

  elegirProteccion(valor: string): void {
    this.proteccion.set(valor === 'si' ? true : valor === 'no' ? false : null);
  }

  escribirNumero(clave: CampoNumeroAbuso, evento: Event): void {
    const texto = (evento.target as HTMLInputElement).value;
    this.numeros.update(actual => ({ ...actual, [clave]: texto }));
  }

  //*****************************//
  //**** Guardar             ****//
  //*****************************//

  guardar(): void {
    if (this.guardando() || !this.puedeConfigurar) return;
    if (this.hayErrores()) {
      // No se manda nada que el servidor vaya a rechazar: el campo ya dice qué falta.
      this.errorGuardado.set({
        titulo: 'Revisa los campos marcados',
        mensaje: 'Hay números fuera de rango. Corrígelos o déjalos vacíos para usar el valor de siempre.',
        detalles: [],
      });
      return;
    }
    const cambios = this.cambiosDelicados();
    if (cambios.length > 0) {
      // Cambiar el principal, el reparto o sacar un servicio cambia con qué escribe la IA a todos los clientes desde la
      // conversación siguiente: se confirma antes, en rojo, diciendo qué cambia.
      const antes = this.original().llmProveedor;
      const ahora = this.proveedor();
      const nombre = (p: ProveedorLlm | null) => (p ? NOMBRE_PROVEEDOR[p] : 'el servicio de siempre');
      const datos: DatosConfirmar =
        antes !== ahora
          ? {
              titulo: 'Cambiar el servicio principal',
              mensaje: `Desde la próxima conversación, la IA escribe con ${nombre(ahora)} en lugar de ${nombre(antes)}. Las respuestas pueden sonar un poco distinto. Puedes volver a cambiarlo cuando quieras.`,
              avisos: cambios,
              textoConfirmar: 'Guardar el cambio',
              destructivo: true,
            }
          : {
              titulo: 'Cambiar los servicios de la IA',
              mensaje: 'Desde la próxima conversación, la IA trabaja así. Las respuestas pueden sonar un poco distinto. Puedes volver a cambiarlo cuando quieras.',
              avisos: cambios,
              textoConfirmar: 'Guardar el cambio',
              destructivo: true,
            };
      this.dialogo
        .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
        .afterClosed()
        .subscribe(confirmado => {
          if (confirmado) this.enviar(this.cambioDesde(this.actual()), 'Cambios guardados.');
        });
      return;
    }
    this.enviar(this.cambioDesde(this.actual()), 'Cambios guardados.');
  }

  /**
   * Lo que cambia con qué escribe la IA y pide confirmación: el principal, el reparto (modo o porcentajes) y cada
   * servicio que sale de la lista o deja de estar autorizado. Una línea por cambio, en palabras.
   */
  cambiosDelicados(): string[] {
    if (!this.editaModelo()) return [];
    const nombre = (p: ProveedorLlm | null) => (p ? NOMBRE_PROVEEDOR[p] : 'El de siempre');
    const lineas: string[] = [];
    const antes = this.original();
    if (antes.llmProveedor !== this.proveedor()) {
      lineas.push(`Servicio principal: ${nombre(antes.llmProveedor)} → ${nombre(this.proveedor())}.`);
    }
    const original = this.listaOriginal();
    if (this.soportaLista() && original) {
      const titulo = (m: ModoLlm | null | undefined) => (MODOS_LISTA.find(o => o.valor === (m ?? 'orden')) ?? MODOS_LISTA[0]!).titulo;
      const modo = this.lista().llmModo;
      if ((original.llmModo ?? 'orden') !== (modo ?? 'orden')) {
        lineas.push(`Reparto: «${titulo(original.llmModo)}» → «${titulo(modo)}».`);
      } else if (modo === 'porcentaje' && JSON.stringify(original.llmPesos) !== JSON.stringify(this.lista().llmPesos)) {
        lineas.push(`Porcentajes: ${this.repartoActual().map(r => `${NOMBRE_PROVEEDOR[r.id]} ${r.pct} %`).join(', ')}.`);
      }
      for (const p of original.llmAutorizados ?? []) {
        if (!this.autorizados().includes(p)) lineas.push(`${NOMBRE_PROVEEDOR[p]} deja de estar autorizado: no recibe mensajes de clientes.`);
      }
    }
    const enLista = this.enLista();
    for (const p of [...(antes.llmProveedor ? [antes.llmProveedor] : []), ...(antes.llmRespaldo ?? [])]) {
      if (!enLista.includes(p) && this.autorizados().includes(p)) lineas.push(`${NOMBRE_PROVEEDOR[p]} sale de la lista: ya no escribe respuestas.`);
    }
    return lineas;
  }

  restablecer(): void {
    if (this.guardando() || !this.puedeConfigurar) return;
    // Cada vista vuelve a lo de siempre solo lo suyo. La autorización de la configuración no es «lo de siempre»: no se toca.
    const plataforma = this.vista() === 'plataforma';
    const actual = this.actual();
    const vacia = operacionVacia();
    const operacion: OperacionAgente = plataforma
      ? {
          ...actual,
          cerebro: null,
          revisor: null,
          trasTraspaso: vacia.trasTraspaso,
          abuso: { ...actual.abuso, llamadasConversacionDia: null, llamadasContactoDia: null },
        }
      : {
          ...actual,
          llmProveedor: null,
          llmRespaldo: null,
          abuso: { ...vacia.abuso, llamadasConversacionDia: actual.abuso.llamadasConversacionDia, llamadasContactoDia: actual.abuso.llamadasContactoDia },
        };
    const datos: DatosConfirmar = {
      titulo: 'Volver a los valores de siempre',
      mensaje: plataforma
        ? 'El modo de redacción, el revisor, la continuidad tras el traspaso y los límites de llamadas vuelven a los valores de siempre.'
        : 'El servicio principal, el respaldo, el reparto, la espera, la pausa, el modelo de cada servicio y la protección contra abuso vuelven a los valores de siempre. Los servicios autorizados no cambian.',
      detalle: 'Se borra lo que configuraste aquí. El cambio queda en el historial.',
      textoConfirmar: 'Volver a lo de siempre',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (confirmado) this.enviar(this.cambioDesde(operacion, !plataforma), 'Listo: la IA vuelve a usar los valores de siempre.');
      });
  }

  /**
   * Lo que se manda. Un rol de negocio no manda el modo de redacción, el revisor ni lo de tras el traspaso: si los
   * mandara aunque no los haya tocado, el servidor lo leería como un intento de cambiarlos y respondería 403.
   */
  private cambioDesde(operacion: OperacionAgente, restablecer = false): CambioOperacion {
    const base: CambioOperacion = { ...operacion };
    if (!this.editaInterruptores()) {
      delete base.cerebro;
      delete base.revisor;
      delete base.trasTraspaso;
    }
    // Con un servidor que la conoce, va también la lista del modelo. «Volver a lo de siempre» en «Modelo y protección»
    // deja el reparto, la pausa, los modelos, los porcentajes y la espera en null sin tocar los autorizados.
    if (!this.soportaLista()) return base;
    if (restablecer) return { ...base, llmModo: null, llmPausaMin: null, llmModelos: null, llmPesos: null, llmEsperaSeg: null };
    return { ...base, ...this.lista() };
  }

  private enviar(cambio: CambioOperacion, exito: string): void {
    this.guardando.set(true);
    this.errorGuardado.set(null);
    this.agente.guardar({ operacion: cambio }).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.aplicar(vista);
        this.notificador.exito(exito);
        // La caché aún tiene lo de antes: se vuelve a pedir aquí y en cualquier otra pantalla del agente.
        this.almacen.invalidar('agente');
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.errorGuardado.set(this.explicar(error));
      },
    });
  }

  private explicar(error: unknown): ErrorGuardado {
    if (esErrorApi(error) && error.estado === 403) {
      return {
        titulo: 'No tienes permiso para este cambio',
        mensaje: error.mensaje,
        detalles: [],
      };
    }
    // La validación del backend responde 422 (`ErrorValidacion`, código
    // `validacion`) con un detalle por campo; 400 se deja por si otra capa
    // (un proxy, un cuerpo mal formado) lo devuelve con la misma forma.
    if (esErrorApi(error) && (error.estado === 422 || error.estado === 400)) {
      return {
        titulo: 'No se guardó: revisa estos valores',
        mensaje: error.mensaje,
        detalles: error.detalles.map(d => `${this.nombreCampo(d.campo)}: ${d.mensaje}`),
      };
    }
    return {
      titulo: 'No pudimos guardar',
      mensaje: esErrorApi(error) ? error.mensaje : 'Revisa tu conexión y vuelve a intentarlo.',
      detalles: [],
    };
  }

  /** Nombre legible de un campo que señala el servidor (`operacion.abuso.intentos` → «Intentos antes de pausar»). */
  private nombreCampo(campo: string): string {
    const ultimo = campo.split('.').pop() ?? campo;
    const numero = NUMEROS_ABUSO.find(d => d.clave === ultimo);
    if (numero) return numero.etiqueta;
    const otros: Record<string, string> = {
      llmProveedor: 'Proveedor',
      llmRespaldo: 'Respaldo',
      llmModo: 'Cómo se reparte',
      llmPausaMin: 'Pausa tras una falla',
      llmModelos: 'Modelo',
      llmAutorizados: 'Autorizados por el negocio',
      llmPesos: 'Porcentaje',
      llmEsperaSeg: 'Espera máxima',
      proteccion: 'Protección contra abuso',
      cerebro: 'Modo de redacción',
      revisor: 'Revisor',
      trasTraspaso: 'Continuidad tras el traspaso',
      responde: 'Responder lo informativo mientras la asesora no toma el control',
      senales: 'Qué cuenta como que una asesora tomó el control',
    };
    return otros[ultimo] ?? campo;
  }

  /** Pone en pantalla lo que dijo el servidor y lo toma como punto de partida. */
  private aplicar(vista: VistaAgente): void {
    this.sinSoporte.set(!vista.operacion);
    const operacion = vista.operacion ?? operacionVacia();
    const respaldo = limpiarRespaldo(operacion.llmRespaldo ?? [], operacion.llmProveedor);
    // DeepSeek cuenta siempre como disponible, lo diga o no la lista.
    this.conClave.set(Array.from(new Set<ProveedorLlm>(['deepseek', ...(vista.proveedoresConClave ?? [])])));
    // solo con un servidor que manda los proveedores con su autorización.
    this.proveedoresModelo.set(vista.proveedoresModelo && operacion.llmAutorizados ? vista.proveedoresModelo : null);
    this.autorizados.set(PROVEEDORES_LLM.filter(p => (operacion.llmAutorizados ?? ['deepseek']).includes(p)));
    this.modo.set(operacion.llmModo ?? null);
    this.pausaTexto.set(operacion.llmPausaMin == null ? '' : String(operacion.llmPausaMin));
    this.modelos.set({ ...(operacion.llmModelos ?? {}) });
    this.pesosTexto.set(Object.fromEntries(Object.entries(operacion.llmPesos ?? {}).map(([p, n]) => [p, String(n)])));
    this.esperaTexto.set(operacion.llmEsperaSeg == null ? '' : String(operacion.llmEsperaSeg));
    this.proveedor.set(operacion.llmProveedor);
    this.respaldo.set(respaldo);
    this.cerebro.set(operacion.cerebro);
    this.revisor.set(operacion.revisor);
    this.proteccion.set(operacion.abuso.proteccion);
    // Un backend anterior a la 069 no manda `trasTraspaso`: es lo del servidor.
    const tras = operacion.trasTraspaso ?? operacionVacia().trasTraspaso;
    this.trasResponde.set(tras.responde);
    this.trasSenales.set(senalesParaGuardar(tras.senales ?? []) ?? []);
    this.numeros.set(textosDe(operacion.abuso));
    // Se toma de `actual` y no de la respuesta: misma forma y mismo orden de
    // claves, así «hay cambios» compara contenido y no cómo lo serializó el servidor.
    this.original.set(this.actual());
    this.originalLista.set(JSON.stringify(this.lista()));
    this.listaOriginal.set(this.lista());
  }

  /**
   * Tras mover con el teclado, el foco sigue al proveedor movido: si se
   * quedara en la fila de antes, la siguiente pulsación movería a otro.
   */
  private enfocarMover(proveedor: ProveedorLlm, paso: -1 | 1): void {
    setTimeout(() => {
      const raiz = this.host.nativeElement;
      const mismo = raiz.querySelector<HTMLButtonElement>(`[data-mover="${paso < 0 ? 'subir' : 'bajar'}-${proveedor}"]`);
      const otro = raiz.querySelector<HTMLButtonElement>(`[data-mover="${paso < 0 ? 'bajar' : 'subir'}-${proveedor}"]`);
      (mismo && !mismo.disabled ? mismo : otro)?.focus();
    });
  }
}
