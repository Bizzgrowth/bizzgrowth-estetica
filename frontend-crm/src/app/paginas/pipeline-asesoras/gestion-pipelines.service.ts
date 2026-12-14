import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { EMPTY, Observable, catchError, map, of, switchMap } from 'rxjs';
import type { EtapaPipelineVista, PipelineEliminadoVista, PipelineVista } from '@bizzgrowth-crm/contratos';
import {
  ConfirmarDialogComponent,
  type DatosConfirmar,
} from '../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { esErrorApi } from '../../core/shared/services/api.service';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import {
  DisparadoresEtapaComponent,
  type DatosDisparadoresEtapa,
} from './disparadores-etapa/disparadores-etapa.component';
import { DetalleEtapaComponent, type DatosDetalleEtapa } from './detalle-etapa/detalle-etapa.component';
import { EliminarPipelineDialogComponent, type DatosEliminarPipeline } from './eliminar-pipeline-dialog.component';
import { ModalPipelineComponent, type DatosModalPipeline, type FocoModalPipeline } from './modal-pipeline/modal-pipeline.component';
import { PipelineAsesorasService } from './pipeline-asesoras.service';

/**
 * Lo que pasó al ocultar o mostrar un pipeline: se guardó, o el motivo por el
 * que no (p. ej. 409: lo usa el pipeline automático), que la página deja a la
 * vista junto al selector (un aviso que se va solo no basta para eso).
 */
export type ResultadoActivo = { cambio: true; vista: PipelineVista } | { cambio: false; aviso: string };

/**
 * Configurar los pipelines desde el tablero (
 * `pipeline:administrar`). Antes era el componente «Pipelines y etapas» de
 * «Configuración del pipeline» (`/panel/equipos`); ahora lo usa el menú «⋯»
 * del Pipeline y el de cada columna. Abre los mismos diálogos de siempre:
 *
 * - Crear y editar (con sus etapas y quién lo ve): `ModalPipelineComponent`.
 * Eliminar (confirmando el nombre y eligiendo a dónde pasan sus
 *   personas): `EliminarPipelineDialogComponent`.
 * - Ocultar (se confirma: el equipo deja de verlo) o mostrar: `PATCH activo`.
 * - Lo que pasa al llegar a una etapa: `DisparadoresEtapaComponent`.
 * - El detalle de una etapa con sus reglas: `DetalleEtapaComponent`.
 *
 * Cada método devuelve un observable que emite cuando hay algo que recargar
 * (y termina sin emitir si se canceló). Los avisos de éxito los da aquí.
 */
@Injectable({ providedIn: 'root' })
export class GestionPipelinesService {
  private servicio = inject(PipelineAsesorasService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  /** Emite el pipeline creado; nada si se canceló. */
  crear(): Observable<PipelineVista> {
    return this.abrirModal({ pipeline: null }).pipe(
      switchMap(creado => {
        if (!creado) return EMPTY;
        const n = creado.etapas.length;
        this.notificador.exito(`Pipeline «${creado.nombre}» creado con ${n} ${n === 1 ? 'etapa' : 'etapas'}.`);
        return of(creado);
      }),
    );
  }

  /** En editar, cada cambio ya se guardó dentro del modal: al cerrarlo (con «Listo» o con Esc) se recarga. */
  editar(pipeline: PipelineVista, foco?: FocoModalPipeline): Observable<void> {
    return this.abrirModal({ pipeline, foco }).pipe(map(() => undefined));
  }

  /** el diálogo pide el nombre y, si tiene personas, a dónde pasan; al eliminarse, avisa. */
  eliminar(pipeline: PipelineVista): Observable<PipelineEliminadoVista> {
    return this.dialogo
      .open<EliminarPipelineDialogComponent, DatosEliminarPipeline, PipelineEliminadoVista>(EliminarPipelineDialogComponent, {
        data: { pipeline },
        width: '32rem',
        maxWidth: '96vw',
        autoFocus: false,
      })
      .afterClosed()
      .pipe(
        switchMap(hecho => {
          if (!hecho) return EMPTY;
          const n = hecho.personasMovidas;
          const quien = n === 1 ? 'Su persona pasó' : `Sus ${n} personas pasaron`;
          const destino = hecho.destino ? ` ${quien} a «${hecho.destino.pipelineNombre} › ${hecho.destino.etapaNombre}».` : '';
          this.notificador.exito(`Pipeline «${hecho.nombre}» eliminado.${destino}`);
          return of(hecho);
        }),
      );
  }

  /** Lo oculta o lo muestra al equipo (ocultar no borra nada; eliminar es `eliminar`). Ocultar se confirma: el equipo deja de verlo. */
  alternarActivo(pipeline: PipelineVista): Observable<ResultadoActivo> {
    if (!pipeline.activo) return this.guardarActivo(pipeline, true);
    const datos: DatosConfirmar = {
      titulo: 'Ocultar el pipeline',
      mensaje:
        'El equipo deja de verlo en el tablero y en Chatwoot. No se borra nada: las personas que están en él se quedan donde están, y puedes volver a mostrarlo cuando quieras.',
      detalle: pipeline.nombre,
      textoConfirmar: 'Ocultar',
    };
    return this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: '94vw' })
      .afterClosed()
      .pipe(switchMap(confirmado => (confirmado ? this.guardarActivo(pipeline, false) : EMPTY)));
  }

  /** Los disparadores de una etapa; emite al cerrar (para recontar los de cada columna). */
  disparadores(pipeline: PipelineVista, etapa: EtapaPipelineVista): Observable<void> {
    return this.dialogo
      .open<DisparadoresEtapaComponent, DatosDisparadoresEtapa>(DisparadoresEtapaComponent, {
        data: { pipeline, etapa },
        width: '40rem',
        maxWidth: '96vw',
        autoFocus: false,
      })
      .afterClosed()
      .pipe(map(() => undefined));
  }

  /** El detalle de una etapa: cómo llega alguien y qué pasa al llegar, con sus reglas. Emite al cerrar. */
  detalleEtapa(datos: DatosDetalleEtapa): Observable<void> {
    return this.dialogo
      .open<DetalleEtapaComponent, DatosDetalleEtapa>(DetalleEtapaComponent, {
        data: datos,
        width: '44rem',
        maxWidth: 'calc(100vw - 2rem)',
        autoFocus: false,
      })
      .afterClosed()
      .pipe(map(() => undefined));
  }

  private abrirModal(datos: DatosModalPipeline): Observable<PipelineVista | undefined> {
    return this.dialogo
      .open<ModalPipelineComponent, DatosModalPipeline, PipelineVista>(ModalPipelineComponent, {
        data: datos,
        width: '46rem',
        maxWidth: '96vw',
        // Desde una columna, el modal lleva el foco a su etapa; si no, al nombre del pipeline.
        autoFocus: datos.foco ? false : '#mp-nombre',
      })
      .afterClosed();
  }

  private guardarActivo(pipeline: PipelineVista, activo: boolean): Observable<ResultadoActivo> {
    return this.servicio.editarPipeline(pipeline.id, { activo }).pipe(
      map((vista): ResultadoActivo => {
        this.notificador.exito(`«${vista.nombre}» ${vista.activo ? 'vuelve a estar visible para el equipo' : 'quedó oculto para el equipo'}.`);
        return { cambio: true, vista };
      }),
      // El mensaje del servidor (409: lo usa el pipeline automático) se queda a la vista, junto al selector.
      catchError((error: unknown) => {
        const respaldo = activo ? 'No pudimos mostrar el pipeline.' : 'No pudimos ocultar el pipeline.';
        return of<ResultadoActivo>({ cambio: false, aviso: `«${pipeline.nombre}»: ${esErrorApi(error) ? error.mensaje : respaldo}` });
      }),
    );
  }
}
