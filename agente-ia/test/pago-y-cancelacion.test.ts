/**
 * Medido en producción (agente y CRM `9caec44b`/`eb8e4041`, bandeja de pruebas 5):
 *
 * 1. Comprobante de pago (conversación 3464): la nota y la etiqueta `pago-por-verificar` salieron, pero la conversación
 *    siguió con la IA y la nota decía «motivo «servicio:comprobante-pago»». Ahora el protocolo dice si pasa a una
 *    persona (`pasaAPersona`, del CRM; por defecto, el comprobante sí): pasa con la nota legible, la IA no lo da por
 *    pagado y la nota lleva lo que se lee en la imagen (monto, fecha y hora, medio, a quién, cuenta, referencia), por
 *    verificar.
 * 2. Cancelación de una cita apartada (conversación 3462): la IA liberó el cupo que ya había pasado al equipo para
 *    confirmar y no dejó nota (la única decía «confírmalo»). Ahora deja la nota de la cancelación, quita `agenda-asesora`
 *    y el paso de la agenda deja de ser «cita». Sin haberla pasado al equipo, ninguna nota de más.
 *
 * Con dobles (modelo con guion, CRM falso), sin el modelo real; datos inventados.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { serviciosPorDefecto } from '../src/cerebro/servicios';
import { FLAG_APARTADA, FLAG_LIBERADA_POR_ELLA, FLAG_LIBERADA_TRAS_ENTREGA, MOTIVO_CUPO_LIBERADO } from '../src/motor/agenda-ia';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { CasosTurno, notaFotoDelTrabajo } from '../src/turnos/casos-turno';
import { etiquetasDelPaso, notaDeEscalado, pasoAgendaDe } from '../src/turnos/decidir';
import { fotoDeLectura, fotoGuardada, notaDeFotos } from '../src/turnos/fotos';
import { INSTRUCCION_VISION, lecturaFinal, leerRespuestaModelo } from '../src/vision/lector-imagenes';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'otro', abuso: 'ninguno', ...extra }));
const PLAN_PREMIUM = 'Plan premium (tercio superior)';
const FOTO = '[El cliente envió una foto: captura de una transferencia de $300.000 al negocio por Bancolombia]';

/** Lo que devolvió el modelo de visión con la imagen medida en producción (conversación 3464), ya con la quinta clave. */
const VISION_3464 = JSON.stringify({
  tipo: 'comprobante_pago',
  descripcion: 'Captura de una transferencia por Bancolombia de $300.000.',
  requiere_persona: true,
  comprobante: { monto: '$300.000', fecha: '', hora: '7:52 p. m.', medio: 'Bancolombia', destinatario: 'NEGOCIO EJEMPLO', cuenta: '****1234', referencia: 'M8402771' },
});

describe('1. el comprobante de pago pasa a una persona, con lo leído y sin darlo por pagado', () => {
  it('por defecto pasan a una persona el comprobante y, la crisis y la amenaza de demanda; los demás no', () => {
    const p = serviciosPorDefecto();
    assert.deepEqual(p.filter((x) => x.pasaAPersona).map((x) => x.clave), ['comprobante-pago', 'crisis', 'amenaza-legal']);
  });

  it('aplicar el protocolo pasa la conversación a Pagos, con su etiqueta, sin pedir datos (pideDatos: no), y el «Por qué» se lee', async () => {
    const conv = conversacion({ exigirDatos: true });
    const t = await conv.turno(['ya hice el pago de la asesoría, te envío el comprobante', FOTO], [
      herramienta(['aplicar_servicio', { clave: 'comprobante-pago', resumen: 'El cliente dice que ya pagó la asesoría y envía el comprobante.' }]),
      fin('Comprobante recibido 🌸 Quedó con el equipo de pagos para que lo verifique.', { tema: 'pago' }),
    ]);
    const r = t.r!;
    assert.equal(r.escalar, true, 'pasa a una persona');
    assert.equal(r.motivo, 'servicio:comprobante-pago');
    assert.ok(r.flags.includes('etiqueta:pago-por-verificar'), r.flags.join(','));
    assert.ok(r.flags.includes('cerebro:protocolo=Comprobante de pago'));
    assert.ok(etiquetasDelPaso(r.motivo, r.flags).includes('pago-por-verificar'));
    assert.match(r.nota!, /Comprobante de pago \(protocolo del agente, para Pagos\): El cliente dice que ya pagó la asesoría/);
    assert.match(r.nota!, /^Agente de IA: URGENTE/);
    // Lo que se le dice al modelo: que una persona lo revisa y que no lo dé por pagado.
    const paso = resultadoDe(t.modelo.vistas, 'aplicar_servicio')!;
    assert.equal(paso['ok'], true);
    assert.match(String(paso['hecho']), /la conversación pasó a Pagos para revisarlo/);
    assert.match(String(paso['nota']), /no lo des por bueno, por pagado ni por confirmado/);
    // La nota del traspaso, como la escribe el turno: el motivo claro, no «motivo «servicio:…»».
    const nota = notaDeEscalado(r.motivo, r.nota, r.flags);
    assert.match(nota, /^Agente de IA: paso esta conversación a una persona\. Por qué: el protocolo del agente «Comprobante de pago» \(etiqueta pago-por-verificar\) pide que lo revise una persona: la IA no lo dio por bueno ni por resuelto, queda por verificar\./);
    assert.doesNotMatch(nota, /motivo «/);
  });

  it('si el protocolo dice que no pasa (el negocio lo cambió en el CRM), solo la nota y la etiqueta, como antes', async () => {
    const pagos = serviciosPorDefecto().find((p) => p.clave === 'comprobante-pago')!;
    const crm = Object.assign(crmFalso(), { async iaServicio() { return { ...pagos, pasaAPersona: false, editado: true }; } });
    const t = await conversacion({ crm }).turno(FOTO, [herramienta(['aplicar_servicio', { clave: 'comprobante-pago', resumen: 'Envió el comprobante.' }]), fin('Recibido 🌸 El equipo lo verifica.')]);
    assert.equal(t.r!.escalar, false);
    assert.equal(t.r!.marcar, true);
    assert.ok(t.r!.flags.includes('etiqueta:pago-por-verificar'));
  });

  it('si el protocolo pide los datos antes de pasarla y faltan, no pasa todavía: queda la nota y se le piden', async () => {
    const pagos = serviciosPorDefecto().find((p) => p.clave === 'comprobante-pago')!;
    const crm = Object.assign(crmFalso(), { async iaServicio() { return { ...pagos, pideDatos: true, editado: true }; } });
    const t = await conversacion({ crm, exigirDatos: true }).turno(FOTO, [
      herramienta(['aplicar_servicio', { clave: 'comprobante-pago', resumen: 'Envió el comprobante.' }]),
      fin('Recibido 🌸 Para pasarlo al equipo necesito tu nombre completo y tu documento.'),
    ]);
    assert.equal(t.r!.escalar, false);
    assert.equal(t.r!.marcar, true);
    assert.match(t.r!.nota!, /Comprobante de pago/);
    const paso = resultadoDe(t.modelo.vistas, 'aplicar_servicio')!;
    assert.equal(paso['ok'], false);
    assert.ok(Array.isArray(paso['faltan']) && (paso['faltan'] as string[]).includes('nombres'), JSON.stringify(paso));
  });
});

describe('2. cancelar el cupo que ya se le había pasado al equipo', () => {
  /** con los datos completos, apartar pasa la cita al equipo. */
  async function citaConElEquipo(conv: ReturnType<typeof conversacion>) {
    await conv.turno('quiero plan premium; soy Paula Gómez, cc 1099000101, 34 años', [
      herramienta(['registrar_datos', { nombres: 'Paula', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '1099000101', edad: 34 }], ['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
      fin('Tengo estos horarios: 1) …', { tema: 'agenda' }),
    ]);
    const t = await conv.turno('mañana a las 9, la 2', [
      herramienta(['apartar_horario', { opcion: 2, servicio: PLAN_PREMIUM, eligioElla: true }]),
      fin('Te dejé apartado el cupo; queda pendiente de confirmación del negocio.', { afirmaCupoApartado: true, tema: 'agenda' }),
    ]);
    assert.equal(t.r!.escalar, true, 'la cita pasó al equipo');
    assert.ok(t.r!.flags.includes(FLAG_APARTADA));
    return t;
  }

  it('si en el mismo turno la vuelve a pasar con otro cupo, la etiqueta se queda', async () => {
    const quitadas: string[] = [];
    const casos = Object.assign(Object.create(CasosTurno.prototype) as object, {
      chatwoot: { quitarEtiqueta: async (_c: string, e: string) => void quitadas.push(e) },
      log: { warn: () => undefined },
    }) as unknown as { quitarAgendaAsesoraSiSeLibero(c: string, f: readonly string[], e: readonly string[]): Promise<void> };
    await casos.quitarAgendaAsesoraSiSeLibero('3462', [FLAG_LIBERADA_TRAS_ENTREGA], ['agenda-asesora']);
    await casos.quitarAgendaAsesoraSiSeLibero('3462', [FLAG_LIBERADA_POR_ELLA], []);
    assert.deepEqual(quitadas, []);
  });

  it('sin haberla pasado al equipo: libera el cupo sin ninguna nota de más', async () => {
    const conv = conversacion({ exigirDatos: false, iaConfirma: true });
    await conv.turno('quiero una asesoría, ¿qué horarios hay?', [herramienta(['ver_horarios', {}]), fin('Tengo estos horarios: 1) …', { tema: 'agenda' })]);
    const ap = await conv.turno('la 2', [herramienta(['apartar_horario', { opcion: 2 }]), fin('Te aparté el cupo.', { afirmaCupoApartado: true, tema: 'agenda' })]);
    assert.equal(ap.r!.escalar, false);
    const t = await conv.turno('mejor cancélalo, ya no puedo', [herramienta(['liberar_horario', {}]), fin('Listo, ya liberé el cupo. ¿Te busco otro día?', { tema: 'agenda' })]);
    const r = t.r!;
    assert.deepEqual(conv.crm.llamadas.liberar, ['reserva-1']);
    assert.equal(r.escalar, false);
    assert.equal(r.marcar, false);
    assert.equal(r.nota, null);
    assert.ok(!r.flags.includes(FLAG_LIBERADA_TRAS_ENTREGA));
    assert.equal(resultadoDe(t.modelo.vistas, 'liberar_horario')!['equipoAvisado'], undefined);
  });
});
