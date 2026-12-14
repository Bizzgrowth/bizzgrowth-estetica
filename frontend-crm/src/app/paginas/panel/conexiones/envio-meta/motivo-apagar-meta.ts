import type { MatDialog } from '@angular/material/dialog';
import { map, type Observable } from 'rxjs';
import { MOTIVO_APAGAR_META_MAX, MOTIVO_APAGAR_META_MIN } from '@bizzgrowth-crm/contratos';
import { PedirTextoDialogComponent, type DatosPedirTexto } from '../../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';

/** Qué se apaga: toda la cuenta o una línea (por su nombre). */
export type QueSeApagaMeta = { cuenta: true } | { linea: string };

/** El párrafo del diálogo: qué deja de pasar y a quién se le avisa. */
export function textoApagarMeta(que: QueSeApagaMeta, avisosMarketing: number): string {
  const efecto =
    'cuenta' in que
      ? 'Ninguna línea enviará las citas agendadas a Meta y los anuncios dejarán de aprender de ellas.'
      : 'Las citas agendadas de esta línea dejarán de llegar a Meta.';
  const aviso =
    avisosMarketing > 0
      ? `Le enviaremos un correo a marketing (${avisosMarketing === 1 ? '1 correo' : `${avisosMarketing} correos`}) con el motivo.`
      : 'No hay correos de marketing en Conexiones › Avisos de marketing: avisa tú a marketing.';
  return `${efecto} ${aviso}`;
}

/**
 * Antes de apagar el envío a Meta (la Cuenta o una línea): pide el motivo, obligatorio, que va en el correo a marketing
 * y en el registro de cambios. Devuelve el motivo, o null si se canceló. Encender no lo pide.
 */
export function pedirMotivoApagarMeta(dialogo: MatDialog, que: QueSeApagaMeta, avisosMarketing: number): Observable<string | null> {
  const datos: DatosPedirTexto = {
    titulo: 'cuenta' in que ? 'Apagar el envío a Meta' : `Apagar el envío a Meta en «${que.linea}»`,
    mensaje: textoApagarMeta(que, avisosMarketing),
    etiqueta: 'Motivo',
    ayuda: 'Por qué se apaga y, si se sabe, hasta cuándo.',
    minimo: MOTIVO_APAGAR_META_MIN,
    maximo: MOTIVO_APAGAR_META_MAX,
    textoConfirmar: 'Apagar',
    destructivo: true,
  };
  return dialogo
    .open(PedirTextoDialogComponent, { data: datos, width: '32rem', maxWidth: '94vw' })
    .afterClosed()
    .pipe(map((r: unknown) => (typeof r === 'string' && r.trim() ? r.trim() : null)));
}
