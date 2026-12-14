/**
 * (fotos, comprobante de pago y solicitudes sobre los datos): los servicios del agente (del CRM o los de por
 * defecto) los consulta y los aplica el modelo; el código ejecuta su efecto (nota y etiqueta para la persona responsable y,
 * si el protocolo lo dice, el paso a una persona). La solicitud de datos se registra en el CRM con la forma del contrato. La revocación que veía
 * una regex del motor ya no decide en este modo. Con dobles, sin el modelo real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { decisionParaElCerebro, paraElCerebro } from '../src/cerebro/enganche';
import { serviciosPorDefecto } from '../src/cerebro/servicios';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { avisoDeAdjunto } from '../src/turnos/casos-turno';
import { etiquetasDelPaso, type Decision } from '../src/turnos/decidir';
import { AHORA, conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'otro', ...extra }));
const FOTO_COMPROBANTE = '[El cliente envió una foto (comprobante de pago): captura de una transferencia al negocio]';

describe('servicios del agente', () => {
  it('los siete de por defecto (más la amenaza de demanda), con su responsable', () => {
    const p = serviciosPorDefecto();
    assert.deepEqual(p.map((x) => x.clave), ['comprobante-pago', 'solicitud-datos', 'crisis', 'sintoma-post-servicio', 'pide-persona', 'queja', 'amenaza-legal']);
    assert.equal(p[0]!.responsable?.nombre, 'Pagos');
    assert.equal(p[0]!.etiqueta, 'pago-por-verificar');
  });

  it('comprobante de pago: nota y etiqueta para Pagos, «lo recibí», pasa a una persona y sigue atendiendo otra duda', async () => {
    const conv = conversacion();
    let guia = '';
    const { r } = await conv.turno([FOTO_COMPROBANTE, '¿y qué días atienden?'], [
      herramienta(['consultar_servicio', { clave: 'comprobante-pago' }]),
      herramienta(['aplicar_servicio', { clave: 'comprobante-pago', resumen: 'Envió el comprobante de la asesoría.' }]),
      (m) => {
        guia = String(m.at(-1)?.content);
        return fin('Recibí tu comprobante 🌸 El equipo lo verifica. Atendemos de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de 8:00 a. m. a 2:00 p. m.', { afirmaciones: [{ tipo: 'horario', valor: 'lunes a sábado', fuente: 'H-HORARIO' }] });
      },
    ]);
    assert.match(guia, /sigueAtendiendo":true/);
    // (conversación 3464): el protocolo del comprobante pasa la conversación a una persona.
    assert.equal(r!.escalar, true, 'pasa a una persona para revisarlo');
    assert.match(r!.nota!, /Pagos/);
    assert.ok(r!.flags.includes('etiqueta:pago-por-verificar'));
    assert.ok(r!.flags.includes('cerebro:servicio=comprobante-pago'));
    assert.ok(etiquetasDelPaso(r!.motivo, r!.flags).includes('pago-por-verificar'));
    assert.equal(r!.traza.servicio, 'comprobante-pago');
  });

  it('el servicio editado en el CRM manda sobre el de por defecto', async () => {
    const crm = Object.assign(crmFalso(), {
      async iaServicio(clave: string) {
        return { clave, nombre: 'Comprobante', cuandoAplica: 'x', queHace: 'Agradece y avisa a Tesorería.', responsable: { clave: 'tesoreria', nombre: 'Tesorería', tipo: 'equipo', chatwootEquipoId: 9, chatwootUsuarioId: null, horario: null, notaHorario: null }, etiqueta: 'tesoreria', mensajeCliente: null, sigueAtendiendo: true, urgente: false, registra: null, pideDatos: false, palabrasClave: [], editado: true };
      },
    });
    const conv = conversacion({ crm });
    const { r } = await conv.turno(FOTO_COMPROBANTE, [herramienta(['aplicar_servicio', { clave: 'comprobante-pago', resumen: 'Comprobante.' }]), fin('Recibido 🌸 El equipo lo verifica.')]);
    assert.match(r!.nota!, /Tesorería/);
    assert.ok(r!.flags.includes('etiqueta:tesoreria'));
  });
});

describe('solicitud sobre los datos (protección de datos)', () => {
  it('se registra en el CRM con la forma del contrato, deja la nota a datos personales y dice el plazo configurado', async () => {
    const pedidos: Record<string, unknown>[] = [];
    const consentimientos: Record<string, unknown>[] = [];
    const crm = Object.assign(crmFalso(), {
      async registrarSolicitudDatos(p: Record<string, unknown>) {
        pedidos.push(p);
        return { id: 'sol-1', estado: 'recibida', recibidaEn: '2026-11-12T15:00:00Z', venceEn: null, plazoRespuestaDiasHabiles: 15, nueva: true };
      },
      async registrarConsentimiento(p: Record<string, unknown>) {
        consentimientos.push(p);
      },
    });
    const conv = conversacion({ crm });
    let resultado = '';
    const { r } = await conv.turno('no quiero que me sigan mandando publicidad', [
      herramienta(['registrar_solicitud_datos', { tipo: 'no_publicidad', resumen: 'No quiere recibir publicidad.' }]),
      (m) => {
        resultado = String(m.at(-1)?.content);
        return fin('Entendido: no te enviaremos publicidad. Tu solicitud quedó registrada y el negocio te responde en 15 días hábiles.');
      },
    ], { mensajeId: '777' });
    assert.equal(pedidos.length, 1);
    assert.deepEqual(Object.keys(pedidos[0]!).sort(), ['chatwootConversacionId', 'chatwootMensajeId', 'persona', 'resumen', 'tipo']);
    assert.equal(pedidos[0]!['tipo'], 'no_publicidad');
    assert.equal(pedidos[0]!['chatwootMensajeId'], '777');
    assert.match(resultado, /15 días hábiles/);
    assert.equal(consentimientos.length, 0, 'no publicidad no es revocar');
    assert.match(r!.nota!, /Datos personales/);
    assert.ok(r!.flags.includes('etiqueta:solicitud-datos'));
    const t2 = await conv.turno('y revoco la autorización de mis datos', [herramienta(['registrar_solicitud_datos', { tipo: 'revocar_autorizacion', resumen: 'Revoca la autorización.' }]), fin('Quedó registrada tu solicitud.')], { mensajeId: '778' });
    assert.equal(consentimientos.length, 1);
    assert.equal(consentimientos[0]!['estado'], 'rechazado');
    assert.ok(t2.r!.flags.includes('solicitud_datos:revocar_autorizacion'));
  });

  it('la revocación que reconocía la regex del motor ya no decide: el turno es del modelo y la autorización no se toca', () => {
    const decision: Decision = {
      respuesta: 'Entendido. Registro que no autorizas el tratamiento de tus datos…',
      escalar: true,
      marca: false,
      motivo: 'revocacion_datos',
      flags: ['consentimiento_rechazado', 'consentimiento_revocado'],
      consentimiento: 'rechazado',
      marcarReferente: false,
      siguiente: { consentimiento: 'rechazado', identificada: true, insistenciasPrecio: 0, estado: 'escalada' },
    } as Decision;
    assert.equal(paraElCerebro(decision, true), true);
    const neutra = decisionParaElCerebro(decision, 'bot', 'aceptado');
    assert.equal(neutra.consentimiento, null);
    assert.equal(neutra.siguiente.consentimiento, 'aceptado');
    assert.equal(neutra.siguiente.estado, 'bot');
    assert.ok(!neutra.flags.some((f) => f.startsWith('consentimiento_')));
  });
});

describe('fotos y archivos sin texto', () => {
  it('una foto que antes pasaba a una persona («ya te comunico») y un archivo sin abrir los atiende el modelo', () => {
    const base = { respuesta: '¡Gracias por la foto! 🌸', escalar: true, marca: false, flags: ['foto_leida', 'foto_comprobante_pago'], consentimiento: null, marcarReferente: false, siguiente: { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'escalada' } } as unknown as Decision;
    assert.equal(paraElCerebro({ ...base, motivo: 'foto_a_persona' }, true), true);
    assert.equal(paraElCerebro({ ...base, motivo: 'adjunto_archivo', flags: ['adjunto_sin_texto', 'adjunto_file'] }, true), true);
    assert.equal(paraElCerebro({ ...base, motivo: 'riesgo_vital' }, true), false, 'el riesgo vital sigue en la red del motor');
    // (E5): la nota de voz sin transcribir tiene su aviso propio (las demás sí llegan).
    assert.match(avisoDeAdjunto(['audio']), /nota de voz que esta vez no se pudo escuchar.*pídele con amabilidad que lo reenvíe o te lo escriba.*Nunca digas que no te llegan/);
  });
});
