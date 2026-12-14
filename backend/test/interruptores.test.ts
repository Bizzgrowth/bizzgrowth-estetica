import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CATALOGO_INTERRUPTORES, leerServidorInterruptor, resolverElInterruptor } from '../../contratos/src/index';
import { minutosDelAviso, modoCarpetas, temperaturaEncendida } from '../src/modulos/bandeja-asesoras/catalogo-vistas';
import { opcionesPanelChatwoot } from '../src/modulos/chatwoot-botones/panel-comun';
import { limitesFreno } from '../src/modulos/crm/etiquetas-temperatura';
import {
  fijarDecisionDelPanel,
  interruptorDelPanelEncendido,
  olvidarDecisionesNegocio,
  parametroNegocio,
} from '../src/modulos/interruptores/estado';
import { CasosInterruptores, Interruptores } from '../src/modulos/interruptores/interruptores';
import { accionesEtiquetaEncendidas } from '../src/modulos/pipeline-asesoras/acciones-etiqueta';
import { pipelineChatwootEncendido } from '../src/modulos/pipeline-chatwoot/opciones';
import { busquedaPosiblesEncendida } from '../src/modulos/posibles-clientes/reglas-posibles-clientes';
import { interruptorRecalculoPeriodico } from '../src/modulos/scoring/recalculo-periodico';
import { minutosDe } from '../src/modulos/vigilancia-traspasos/regla-traspasos';
import { opcionesAvisosCitaDesdeEntorno } from '../src/modulos/agenda/reglas-avisos-cita';
import { opcionesConfirmacionProfesionalDesdeEntorno } from '../src/modulos/agenda/reglas-confirmacion-profesional';
import { interruptoresEfectosAgendaIa } from '../src/modulos/agenda-ia/efectos-confirmacion-agenda-ia';
import { configuracionCargaBase } from '../src/modulos/carga-base/reglas-carga-base';
import { listaBajaDesdeEntorno } from '../src/modulos/supervision/campanas-baja';
import { opcionesMetricasDesdeEntorno } from '../src/modulos/supervision/campanas-metricas';
import { ENVIO_VIVO, estadoEnvioDesdeEntorno, opcionesVigentes } from '../src/modulos/supervision/envio-campanas';
import { interruptoresParaAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { p4Automatico } from '../src/modulos/protocolos/trabajos-protocolos';
import { estadoDelInterruptor, fijarServidorAgente, leerCabeceraServidorAgente } from '../src/modulos/interruptores/estado';
import { sobreEventos } from '../src/modulos/ajustes/sobre-auditoria';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Interruptores del negocio (migración 195), contra PostgreSQL real (PGlite) y sin red. Datos inventados ([EJEMPLO]).
 * Lo que se fija: el negocio manda, la variable del servidor frena; sin decisión, todo como antes de poder cambiarlo en el
 * CRM; los motores lo ven al instante; cada cambio queda con quién y cuándo; los números van dentro de sus límites.
 */

afterEach(() => olvidarDecisionesNegocio());

describe('Interruptores del negocio · el CRM manda, el servidor frena', () => {
  it('matriz: vacío o «panel» manda el CRM; «encendido», el CRM (sin decisión, encendido); «apagado» o mal escrito, freno; los modos los pone el servidor', () => {
    assert.deepEqual(leerServidorInterruptor(' Panel '), { tipo: 'crm' });
    assert.deepEqual(leerServidorInterruptor('simular', { simular: 'x' }), { tipo: 'modo', modo: 'simular' });
    assert.deepEqual(leerServidorInterruptor('simular'), { tipo: 'desconocido' });
    assert.deepEqual(resolverElInterruptor({ tipo: 'crm' }, null), { encendido: false, editable: true, origen: 'crm', modo: null });
    assert.deepEqual(resolverElInterruptor({ tipo: 'encendido' }, null), { encendido: true, editable: true, origen: 'crm', modo: null });
    assert.deepEqual(resolverElInterruptor({ tipo: 'encendido' }, false), { encendido: false, editable: true, origen: 'crm', modo: null });
    assert.deepEqual(resolverElInterruptor({ tipo: 'apagado' }, true), { encendido: false, editable: false, origen: 'freno', modo: null });
    assert.deepEqual(resolverElInterruptor({ tipo: 'desconocido' }, true), { encendido: false, editable: false, origen: 'freno', modo: null });
    assert.deepEqual(resolverElInterruptor({ tipo: 'modo', modo: 'simular' }, true), { encendido: false, editable: false, origen: 'modo', modo: 'simular' });
    // Cada interruptor nombra una variable distinta y tiene texto para la pantalla.
    assert.equal(new Set(CATALOGO_INTERRUPTORES.map(i => i.variable)).size, CATALOGO_INTERRUPTORES.length);
    for (const i of CATALOGO_INTERRUPTORES) assert.ok(i.titulo && i.ayuda.endsWith('.'), i.clave);
  });

  it('sin decisión del CRM, cada función hace lo de antes con su variable; con decisión, la ven al instante', () => {
    const casos: [boolean, (e: NodeJS.ProcessEnv) => boolean, string, Parameters<typeof fijarDecisionDelPanel>[0]][] = [
      [false, temperaturaEncendida, 'CRM_ETIQUETAS_TEMPERATURA', 'etiquetas_temperatura'],
      [false, e => opcionesPanelChatwoot(null, e).ficha, 'CRM_FICHA_CHATWOOT', 'ficha_chatwoot'],
      [false, e => opcionesPanelChatwoot(null, e).iaContinua, 'CRM_IA_CONTINUA', 'ia_continua'],
      [false, e => opcionesPanelChatwoot(null, e).llenarIa === true, 'CRM_FICHA_LLENAR_IA', 'llenar_con_ia'],
      [false, pipelineChatwootEncendido, 'CRM_PIPELINE_CHATWOOT', 'pipeline_chatwoot'],
      [false, busquedaPosiblesEncendida, 'CRM_POSIBLES_CLIENTES', 'posibles_clientes'],
      [false, accionesEtiquetaEncendidas, 'CRM_ACCIONES_ETIQUETA', 'acciones_etiqueta'],
      [false, e => interruptorRecalculoPeriodico(e) === 'encendido', 'CRM_RECALCULO_PERIODICO', 'recalculo_puntaje'],
    ];
    for (const [, leer, variable, clave] of casos) {
      assert.equal(leer({}), false, `${clave}: vacío y sin decisión, apagado`);
      assert.equal(leer({ [variable]: 'encendido' }), true, `${clave}: «encendido» y sin decisión, como antes`);
      fijarDecisionDelPanel(clave, true);
      assert.equal(leer({}), true, `${clave}: el negocio lo enciende`);
      assert.equal(leer({ [variable]: 'apagado' }), false, `${clave}: el servidor frena`);
      fijarDecisionDelPanel(clave, false);
      assert.equal(leer({ [variable]: 'encendido' }), false, `${clave}: el negocio lo apaga aunque el servidor diga encendido`);
    }
    // Las carpetas: `simular` sigue siendo del servidor.
    assert.equal(modoCarpetas({ CRM_BANDEJA_CARPETAS: 'simular' }), 'simular');
    fijarDecisionDelPanel('carpetas_bandeja', true);
    assert.equal(modoCarpetas({}), 'encendido');
  });

  it('los números: el del negocio; sin él, el del servidor; sin él o mal escrito, el de siempre', () => {
    assert.deepEqual(minutosDe({}), { minutos: 15, valido: true });
    assert.deepEqual(minutosDe({ CRM_VIGILANCIA_TRASPASOS_MINUTOS: '30' }), { minutos: 30, valido: true });
    assert.deepEqual(minutosDe({ CRM_VIGILANCIA_TRASPASOS_MINUTOS: 'quince' }), { minutos: 15, valido: false });
    fijarDecisionDelPanel('aviso_traspasos', null, { minutos: 45 });
    assert.deepEqual(minutosDe({ CRM_VIGILANCIA_TRASPASOS_MINUTOS: '30' }), { minutos: 45, valido: true });
    assert.equal(minutosDelAviso({}), null, 'cambiar los minutos no enciende el aviso');
    fijarDecisionDelPanel('aviso_traspasos', true, { minutos: 45 });
    assert.equal(minutosDelAviso({}), 45);
    fijarDecisionDelPanel('etiquetas_temperatura', null, { freno_maximo: 0, freno_porcentaje: 999 });
    assert.deepEqual(limitesFreno({ CRM_ETIQUETAS_TEMPERATURA_FRENO_PORCENTAJE: '10' }), { maximo: 0, porcentaje: 10 }, 'un número fuera de límites no cuenta');
    assert.equal(parametroNegocio('etiquetas_temperatura', 'freno_maximo', {}).origen, 'crm');
  });
});

describe('Interruptores del negocio · mensajes automáticos (bloque 2)', () => {
  it('confirmación, recordatorios, profesional, efectos de la IA, respuestas y carga de bases: el negocio manda, el servidor frena', () => {
    const casos: [(e: NodeJS.ProcessEnv) => boolean, string, Parameters<typeof fijarDecisionDelPanel>[0]][] = [
      [e => opcionesAvisosCitaDesdeEntorno(e).confirmacion, 'CRM_CONFIRMACION_CITA', 'confirmacion_cita'],
      [e => opcionesAvisosCitaDesdeEntorno(e).recordatorio, 'CRM_RECORDATORIO_CITA', 'recordatorio_cita'],
      [e => opcionesConfirmacionProfesionalDesdeEntorno(e).encendido, 'CRM_CONFIRMACION_PROFESIONAL', 'confirmacion_profesional'],
      [e => interruptoresEfectosAgendaIa(e).citaAgendada, 'CRM_AGENDA_IA_CITA_AGENDADA', 'agenda_ia_cita_agendada'],
      [e => interruptoresEfectosAgendaIa(e).llenarFicha, 'CRM_AGENDA_IA_LLENAR_FICHA', 'agenda_ia_llenar_ficha'],
      [e => opcionesMetricasDesdeEntorno(e).respuestas, 'CRM_METRICAS_CAMPANAS_RESPUESTAS', 'respuestas_campanas'],
      [e => estadoEnvioDesdeEntorno(e).encendido, 'CRM_ENVIO_CAMPANAS', 'envio_campanas'],
    ];
    for (const [leer, variable, clave] of casos) {
      assert.equal(leer({}), false, `${clave}: vacío y sin decisión, apagado`);
      assert.equal(leer({ [variable]: 'encendido' }), true, `${clave}: «encendido» y sin decisión, como antes`);
      fijarDecisionDelPanel(clave, true);
      assert.equal(leer({}), true, `${clave}: el negocio lo enciende`);
      assert.equal(leer({ [variable]: 'apagado' }), false, `${clave}: el servidor frena`);
    }
    // Las opciones de los avisos se leen en cada uso: el objeto creado al arrancar ve el cambio.
    const avisos = opcionesAvisosCitaDesdeEntorno({});
    fijarDecisionDelPanel('recordatorio_cita', false);
    assert.equal(avisos.recordatorio, false);
    // La carga de bases dice dónde se enciende.
    olvidarDecisionesNegocio();
    assert.match(configuracionCargaBase({}).motivo ?? '', /Enciéndela arriba/);
    assert.match(configuracionCargaBase({ CRM_CARGA_BASE: 'apagado' }).motivo ?? '', /desde el servidor/);
  });

  it('el envío vivo: el tope y el presupuesto del negocio mandan; apagado, no hay opciones', () => {
    const vivo = { [ENVIO_VIVO]: {} };
    assert.equal(opcionesVigentes(vivo), null, 'apagado: no envía');
    fijarDecisionDelPanel('envio_campanas', true, { tope_diario: 50, presupuesto_mes: 1500 });
    const estado = estadoEnvioDesdeEntorno({ CRM_ENVIO_CAMPANAS_TOPE_DIARIO: '900', CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '99' });
    assert.equal(estado.encendido, true);
    assert.equal(estado.topeDiario, 50);
    assert.equal(estado.presupuesto.presupuestoMes, 1500 * 1_000_000);
    fijarDecisionDelPanel('envio_campanas', true, { presupuesto_mes: 0 });
    assert.equal(estadoEnvioDesdeEntorno({ CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '99' }).presupuesto.presupuestoMes, null, '0 = sin presupuesto');
  });

  it('las bajas y la plantilla del profesional: lo del negocio manda; sin ello, lo del servidor', () => {
    assert.deepEqual(listaBajaDesdeEntorno({ CRM_BAJA_CAMPANAS_FRASES: 'no me escriban|ya no' }).lista.frases, ['no me escriban', 'ya no']);
    fijarDecisionDelPanel('bajas_campanas', null, { frases: ['No me manden más'] });
    assert.deepEqual(listaBajaDesdeEntorno({ CRM_BAJA_CAMPANAS_FRASES: 'no me escriban' }).lista.frases, ['no me manden mas']);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_PLANTILLA_CONFIRMACION_PROFESIONAL: 'aviso_viejo' }).plantilla, 'aviso_viejo');
    fijarDecisionDelPanel('confirmacion_profesional', null, { plantilla: 'aviso_profesional' });
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_PLANTILLA_CONFIRMACION_PROFESIONAL: 'aviso_viejo' }).plantilla, 'aviso_profesional');
  });
});

describe('Interruptores del negocio · resto (bloque 3)', () => {
  it('protocolos: el negocio manda y el servidor frena', () => {
    assert.equal(p4Automatico({}), false);
    assert.equal(p4Automatico({ CRM_P4_AUTOMATICO: 'encendido' }), true);
    fijarDecisionDelPanel('protocolos_automaticos', true);
    assert.equal(p4Automatico({}), true);
    assert.equal(p4Automatico({ CRM_P4_AUTOMATICO: 'apagado' }), false);
  });

  it('lo del agente: el CRM le pasa la decisión y muestra el freno que el agente cuenta en su cabecera', () => {
    assert.deepEqual(interruptoresParaAgente(), { seguimiento: null, seguimientoAgenda: null, queSigaLaIa: null });
    fijarDecisionDelPanel('ia_seguimiento', true);
    assert.deepEqual(interruptoresParaAgente(), { seguimiento: true, seguimientoAgenda: null, queSigaLaIa: null });
    const cabecera = leerCabeceraServidorAgente('AGENTE_SEGUIMIENTO=sombra;AGENTE_QUE_SIGA_LA_IA=apagado;OTRA=x;CLAVE=abc123');
    assert.deepEqual(cabecera, { AGENTE_SEGUIMIENTO: 'sombra', AGENTE_QUE_SIGA_LA_IA: 'apagado', OTRA: 'x' });
    fijarServidorAgente(cabecera);
    assert.deepEqual(estadoDelInterruptor('ia_seguimiento', {}), { encendido: false, editable: false, origen: 'modo', modo: 'sombra' });
    assert.equal(estadoDelInterruptor('ia_que_siga', {}).origen, 'freno');
    assert.equal(estadoDelInterruptor('ia_seguimiento_agenda', {}).editable, true, 'sin noticia del agente, manda el CRM');
  });
});

describe('Interruptores del negocio · con base de datos', () => {
  let pg: PGlite;
  let cuentaId: string;
  let admin: Contexto;
  let asesora: Contexto;
  const casos = (entorno: NodeJS.ProcessEnv = {}) => {
    const db = baseConTransaccion(pg) as never;
    const c = new CasosInterruptores(db, new Auditor(db));
    c.entorno = entorno;
    return c;
  };

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gerencia [EJEMPLO]', ['ADMIN']));
    asesora = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', ['ASESOR']));
  });

  after(async () => {
    await pg?.close();
  });

  it('cada pantalla muestra solo los suyos y a quien tiene el permiso del módulo; cambiarlos exige ese permiso', async () => {
    const lista = await casos().deLaPantalla(admin, 'etiquetas-chatwoot');
    assert.deepEqual(lista.map(i => i.clave), ['ficha_chatwoot', 'llenar_con_ia', 'ia_continua', 'etiqueta_datos_minimos', 'alta_desde_chatwoot']);
    assert.ok(lista.every(i => !i.encendido && i.editable && i.cambiadoPor === null));
    assert.match(lista.find(i => i.clave === 'llenar_con_ia')!.motivo ?? '', /Ficha del CRM en Chatwoot/);
    assert.ok(lista.find(i => i.clave === 'llenar_con_ia')!.confirmar?.encender.includes('proveedor de IA'));
    assert.deepEqual(await casos().deLaPantalla(asesora, 'etiquetas-chatwoot'), []);
    await assert.rejects(casos().cambiar(asesora, 'ficha_chatwoot', { encendido: true }), (e: Error) => e instanceof ErrorProhibido);
  });

  it('encender guarda quién y cuándo, audita y aplica al instante; el worker lo relee; con freno no se puede', async () => {
    const lista = await casos().cambiar(admin, 'ficha_chatwoot', { encendido: true });
    const ficha = lista.find(i => i.clave === 'ficha_chatwoot')!;
    assert.deepEqual([ficha.encendido, ficha.cambiadoPor], [true, 'Gerencia [EJEMPLO]']);
    assert.equal(interruptorDelPanelEncendido('ficha_chatwoot', {}), true, 'el motor lo ve al instante');
    const auditoria = (await auditoriaDe(pg, 'interruptor_cambiado')).at(-1)!;
    assert.deepEqual([auditoria.antes.encendido, auditoria.despues.encendido, auditoria.despues.clave], [false, true, 'ficha_chatwoot']);

    olvidarDecisionesNegocio();
    await new Interruptores(baseConTransaccion(pg) as never).recargar();
    assert.equal(interruptorDelPanelEncendido('ficha_chatwoot', {}), true, 'otro proceso lo relee de la base');

    await assert.rejects(
      casos({ CRM_FICHA_CHATWOOT: 'apagado' }).cambiar(admin, 'ficha_chatwoot', { encendido: false }),
      (e: Error) => e instanceof ErrorValidacion && /Apagado desde el servidor/.test(e.message),
    );
    const frenada = (await casos({ CRM_FICHA_CHATWOOT: 'apagado' }).deLaPantalla(admin, 'etiquetas-chatwoot')).find(i => i.clave === 'ficha_chatwoot')!;
    assert.deepEqual([frenada.encendido, frenada.editable, frenada.origen], [false, false, 'freno']);
  });

  it('los números: dentro de sus límites, sin tocar el encendido, y quedan en la auditoría', async () => {
    await assert.rejects(casos().cambiar(admin, 'aviso_traspasos', { parametros: { minutos: 0 } }), (e: Error) => e instanceof ErrorValidacion && /de 1 a 1\.440 minutos/.test(e.message));
    await assert.rejects(casos().cambiar(admin, 'aviso_traspasos', { parametros: { otro: 3 } }), ErrorValidacion);
    const lista = await casos().cambiar(admin, 'aviso_traspasos', { parametros: { minutos: 20 } });
    const aviso = lista.find(i => i.clave === 'aviso_traspasos')!;
    assert.deepEqual([aviso.encendido, aviso.parametros[0]?.valor], [false, 20]);
    assert.equal(minutosDe({}).minutos, 20);
    await casos().cambiar(admin, 'aviso_traspasos', { encendido: true });
    assert.equal(minutosDelAviso({}), 20, 'encender después conserva los minutos');
    const fila = await pg.query<{ encendido: boolean; parametros: Record<string, number> }>(
      `SELECT encendido, parametros FROM interruptores WHERE cuenta_id = $1 AND clave = 'aviso_traspasos'`,
      [cuentaId],
    );
    assert.deepEqual(fila.rows[0], { encendido: true, parametros: { minutos: 20 } });
    assert.deepEqual((await auditoriaDe(pg, 'interruptor_cambiado')).find(a => a.despues.parametros)?.despues.parametros, { minutos: 20 });
  });

  it('listas y textos: se validan; lo que solo se ajusta no se enciende ni se apaga; enviar campañas exige su permiso', async () => {
    await assert.rejects(casos().cambiar(admin, 'bajas_campanas', { encendido: true }), (e: Error) => e instanceof ErrorValidacion && /solo se ajusta/.test(e.message));
    await assert.rejects(casos().cambiar(admin, 'bajas_campanas', { parametros: { frases: ['x'] } }), ErrorValidacion);
    const lista = await casos().cambiar(admin, 'bajas_campanas', { parametros: { frases: [' no me escriban  más ', 'no me escriban más'] } });
    const bajas = lista.find(i => i.clave === 'bajas_campanas')!;
    assert.equal(bajas.conInterruptor, false);
    assert.deepEqual(bajas.parametros.find(p => p.clave === 'frases')?.valor, ['no me escriban más']);
    await assert.rejects(casos().cambiar(admin, 'confirmacion_profesional', { parametros: { plantilla: 'Aviso Profesional' } }), ErrorValidacion);
    await casos().cambiar(admin, 'confirmacion_profesional', { parametros: { plantilla: 'aviso_profesional' } });
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({}).plantilla, 'aviso_profesional');
    const envio = (await casos().deLaPantalla(asesora, 'campanas')).find(i => i.clave === 'envio_campanas');
    assert.equal(envio?.editable, false, 'la asesora lee Campañas: ve el envío, pero no lo cambia');
    await assert.rejects(casos().cambiar(asesora, 'envio_campanas', { encendido: true }), ErrorProhibido);
  });

  it('cambiarlo exige administrar su módulo, leerlo basta para verlo; la auditoría dice cuál, con su título', async () => {
    const profesional = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Profesional [EJEMPLO]', ['PROFESIONAL']));
    const supervision = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Supervisión [EJEMPLO]', ['SUPERVISOR']));
    for (const quien of [profesional, asesora, supervision]) {
      await assert.rejects(
        casos().cambiar(quien, 'posibles_clientes', { encendido: true }),
        (e: Error) => e instanceof ErrorProhibido && /lo cambia quien administra/.test(e.message),
      );
      const vista = (await casos().deLaPantalla(quien, 'clientes-posibles')).find(i => i.clave === 'posibles_clientes');
      assert.deepEqual([vista?.editable, vista?.motivo], [false, 'Lo cambia quien administra este módulo.']);
    }
    // Cada interruptor que se ve sin poder cambiarse lo lee el permiso de leer de su mismo módulo.
    for (const d of CATALOGO_INTERRUPTORES as readonly { permiso: string; permisoVer?: string }[]) {
      if (d.permisoVer) assert.notEqual(d.permisoVer, d.permiso);
    }

    await casos().cambiar(admin, 'posibles_clientes', { encendido: true });
    const db = baseConTransaccion(pg) as never;
    const eventos = (await pg.query<{ id: string; recurso: string; recurso_id: string | null; antes: Record<string, unknown>; despues: Record<string, unknown> }>(
      `SELECT id, recurso, recurso_id, antes, despues FROM auditoria WHERE accion = 'interruptor_cambiado' AND despues->>'clave' = 'posibles_clientes'`,
    )).rows;
    assert.equal(eventos.length, 1, 'los intentos sin permiso no cambian nada');
    assert.deepEqual([eventos[0]!.antes['encendido'], eventos[0]!.despues['encendido']], [false, true]);
    const sobre = await sobreEventos(db, null, admin, eventos);
    assert.equal(sobre.get(eventos[0]!.id), 'Buscar posibles clientes');
  });
});
