import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  CLAVES_SECCION_IA,
  DATOS_AGENDAR_FIJOS,
  IA_POR_DEFECTO,
  elementosEfectivosIa,
  LIMITES_IA,
  NUMEROS_COMPORTAMIENTO_AGENTE,
  TEXTOS_COMPORTAMIENTO_AGENTE,
  TEXTOS_MENSAJES_FIJOS,
  TIPOS_ELEMENTO_IA,
  validarElementoIa,
  validarSeccionIa,
  type TipoElementoIa,
} from '../../contratos/src/index';
import { CasosReglasAgente } from '../src/modulos/agente/casos-reglas';
import { CasosCatalogoAgente } from '../src/modulos/catalogo-agente/casos-catalogo-agente';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { CasosIa } from '../src/modulos/modulo-ia/casos-ia';
import { CasosIaAgente, CuentaDelAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { CasosIaDatos } from '../src/modulos/modulo-ia/casos-ia-datos';
import { CasosPreguntasSinRespuesta } from '../src/modulos/modulo-ia/casos-preguntas-sin-respuesta';
import { CasosSolicitudesDatos } from '../src/modulos/modulo-ia/casos-solicitudes-datos';
import { CasosTransparenciaIa, ClienteAgenteIa } from '../src/modulos/modulo-ia/casos-transparencia-ia';
import { ControladorIa, ControladorIaAgenteInterno } from '../src/modulos/modulo-ia/controladores-ia';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { Configuracion } from '../src/nucleo/configuracion';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { Migrador } from '../src/nucleo/migrador';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, esquema, migracionesDelMigrador, type Migracion } from './apoyo-pglite';

/**
 * SIEMBRA-MODULO-IA: la 071 deja en el CRM, como versión publicada 1, el
 * contenido con el que atiende hoy el agente, para que el panel «Inteligencia artificial» no salga vacío y todo se
 * edite en caliente. Aquí: base vacía (instalación nueva) y base con cuenta, dos veces sin duplicar, sin pisar nada,
 * todo válido para `contratos/src/modulo-ia.ts`, ningún campo sin sembrar salvo los de la lista de abajo, ninguna
 * promesa de contacto, y por HTTP lo que leen el agente (`GET /api/interno/agente/ia`) y el panel (`GET /api/ia`).
 * PostgreSQL de verdad (PGlite); datos inventados.
 */

const TOKEN_AGENTE = 'token-de-servicio-de-prueba-siembra-ia-0000001';
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };
const SQL_071: Migracion = { version: '071', sql: '' };
const SQL_072: Migracion = { version: '072', sql: '' };
/** R17: la 081 redefine `ia_siembra_inicial()` sobre la de la 076: va siempre después de ella (y no sin ella). */
const SQL_081: Migracion = { version: '081', sql: '' };
/** R18: la 082 redefine `ia_siembra_inicial()` sobre la de la 081: va siempre después de ella. */
const SQL_082: Migracion = { version: '082', sql: '' };
/** la 084 redefine `ia_siembra_inicial()` sobre la de la 082: va siempre después de ella. */
const SQL_084: Migracion = { version: '084', sql: '' };
/** la 095 redefine `ia_siembra_inicial()` sobre la de la 084 (los protocolos con `pasaAPersona`): va después de ella. */
const SQL_095: Migracion = { version: '095', sql: '' };
const SQL_097: Migracion = { version: '097', sql: '' };
/** 098: redefine `ia_siembra_inicial()` sobre la de la 097 (el «Cuándo aplica» del comprobante): va después de ella. */
const SQL_098: Migracion = { version: '098', sql: '' };
/** la 103 redefine `ia_siembra_inicial()` sobre la de la 098 («Si pide una promoción que no está vigente»). */
const SQL_103: Migracion = { version: '103', sql: '' };
/** la 118 redefine `ia_siembra_inicial()` sobre la de la 103 (la crisis y «Amenaza de demanda o denuncia» avisan a una persona y la IA sigue). */
const SQL_118: Migracion = { version: '118', sql: '' };
// (121): «Si pide una promoción que no está vigente» deja de negarla; también envuelve la siembra inicial.
const SQL_121: Migracion = { version: '121', sql: '' };
// el traspaso es interno («Qué le dice al pasarla», «Si insiste en un precio» y la promoción no vigente).
const SQL_135: Migracion = { version: '135', sql: '' };
/** la 138 pone `OFFSET 0` en las envolturas de `ia_siembra_inicial()`; repetir la 135 (o cualquiera de arriba) la vuelve a crear sin él, así que va siempre después. */
const SQL_138: Migracion = { version: '138', sql: '' };
const SQL_176: Migracion = { version: '176', sql: '' };
// 200: lo que el negocio lee sin nombres técnicos; también envuelve la siembra inicial.
const SQL_200: Migracion = { version: '200', sql: '' };
// 202: «Pedir el abono» sin prometer contacto; envuelve la siembra de la 200: va siempre después de ella.
const SQL_202: Migracion = { version: '202', sql: '' };
/** (084): la frase de menores de «Qué nunca hacer» que reemplaza a la de la 072. */
const FRASE_MENORES_084 = /A una menor de edad la atiendes siempre y puedes recibir sus datos; para agendar, va con su representante legal o con un adulto que la acompañe/;
/** R17: los campos de «Comportamiento» que añade la 081 (lo demás de la siembra es el de la 072 y la 076). */
const CAMPOS_081 = ['presentarOpciones', 'precioServicio', 'insistePrecio', 'motivosTraspaso', 'alPasarAPersona', 'trasTraspaso'] as const;
/** Lo que fija el trato al cliente (tú o usted): eso lo dice solo `comportamiento.tono` (072). */
const FIJA_TRATO = /\ben tú\b|\bde tú\b|\bde usted\b|\btute[aáo]\w*|\bustede[aáo]\w*|\btrátala de\b|«la asesoría de tu\b/i;
const CAMPOS_072 = ['identidad', 'asesorar', 'nuncaHacer'] as const;
/**
 * Una forma de tú o de usted en un mensaje guía al cliente (pronombres, posesivos y los verbos que se usaban):
 * el mensaje guía va sin trato, y el modelo lo pone según el tono (072).
 */
const TRATO_EN_MENSAJE =
  /(?<!\p{L})(?:tú|tu|tus|te|ti|contigo|usted|ustedes|estás|eres|tienes|quieres|necesitas|puedes|llama|llame|ve|vaya|elige|elija|escríbe\p{L}*|escriba\p{L}*|compárte\p{L}*|compárta\p{L}*|cuénta\p{L}*|cuénte\p{L}*|contármelo|cuentas|pídele|pídale)(?!\p{L})/iu;

/** Los mensajes guía: `mensajeCliente` de los servicios y `validacion.mensaje` de los datos para agendar. */
function mensajesGuia(elementos: { tipo: string; clave: string; datos: any }[]): [string, string][] {
  return [
    ...elementos.filter(e => e.tipo === 'servicio').map(e => [`${e.clave}.mensajeCliente`, String(e.datos.mensajeCliente)] as [string, string]),
    ...elementos.filter(e => e.tipo === 'dato_agendar').map(e => [`${e.clave}.validacion.mensaje`, String(e.datos.validacion.mensaje)] as [string, string]),
  ];
}

/**
 * Los únicos campos que la siembra deja en `null`, cada uno con su motivo (la entrega del commit los lista). Si uno de
 * ellos llega a tener valor, la prueba también falla: la lista tiene que decir la verdad.
 */
const SIN_SEMBRAR: Record<string, string> = {
  // La nota interna de una promoción que no le aplica no se siembra: sin valor, la de siempre (IA_POR_DEFECTO).
  'comportamiento.notaPromocionNoAplica': 'null = la nota de siempre (IA_POR_DEFECTO.comportamiento.notaPromocionNoAplica).',
  'datosPersonales.plazoRespuestaDiasHabiles': '[PENDIENTE CLIENTE] el plazo lo fija el negocio; el CRM no tiene uno de memoria y el agente dice «en el plazo de ley».',
  'servicio.comprobante-pago.registra': 'null = no registra nada además de la nota: el contrato no tiene otro valor (REGISTROS_SERVICIO_IA).',
  'servicio.crisis.registra': 'ídem.',
  'servicio.sintoma-post-servicio.registra': 'ídem.',
  'servicio.pide-persona.registra': 'ídem.',
  'servicio.queja.registra': 'ídem.',
  // (118).
  'servicio.amenaza-legal.registra': 'ídem.',
  // sin valor = prendido (IA_POR_DEFECTO), como atendía el agente antes de tener el interruptor; no
  // hace falta una migración que publique una versión nueva solo para escribir «sí».
  'voz.leerFotos': 'null = prendido (IA_POR_DEFECTO), lo de antes.',
  'voz.responderConVoz': 'null = prendido (IA_POR_DEFECTO), lo de antes.',
  // «Datos del negocio» nace vacía a propósito: vacío = lo que el agente decía hasta hoy
  // (IA_POR_DEFECTO.negocio), y el panel lo enseña como pista («Vacío: …»). Sin una migración que publique una versión nueva.
  'negocio.nombre': 'null = el nombre de siempre (IA_POR_DEFECTO.negocio), que el panel enseña como pista.',
  'negocio.direccion': 'null = la dirección de siempre (IA_POR_DEFECTO.negocio), que el panel enseña como pista.',
  'negocio.comoLlegar': 'null = no lo dice por su cuenta, como antes (sale del conocimiento «negocio-como-llegar»).',
  'negocio.telefono': 'null = no da ningún teléfono, como antes.',
  // «Asistente de documentos» nace vacío a propósito: vacío = apagado (IA_POR_DEFECTO), hasta que el negocio lo encienda.
  'asistenteDocumentos.activo': 'null = apagado (IA_POR_DEFECTO.asistenteDocumentos); lo enciende el negocio y publica.',
  // lo que el agente tenía fijo nace vacío a propósito: vacío = el valor de siempre (IA_POR_DEFECTO,
  // los literales del código), que el panel enseña como pista. Sin una migración que publique una versión nueva.
  'horarios.atencionPersonas.dias': 'null = el horario de siempre de las personas (sábado hasta la 1:00 p. m.).',
  'horarios.atencionPersonas.atiendeFestivos': 'ídem (sin festivos).',
  'horarios.seguimiento.texto': 'null = el mensaje de seguimiento de siempre.',
  'horarios.seguimiento.esperaMin': 'null = la espera del servidor (AGENTE_SEGUIMIENTO_DESDE_MIN; 180 sin ella).',
  'horarios.seguimiento.hastaHoras': 'null = 22 horas, como siempre.',
  'datosPersonales.avisoDatos': 'null = el aviso de siempre (IA_POR_DEFECTO.datosPersonales).',
  'datosPersonales.enlacePolitica': 'null = el enlace de siempre.',
  'datosPersonales.contactoPrivacidad': 'null = ninguno: el negocio lo escribe en el panel.',
  ...Object.fromEntries(
    IA_POR_DEFECTO.elementos.responsable.flatMap(r => [
      [`responsable.${r.clave}.chatwootEquipoId`, '[PENDIENTE CLIENTE] ningún id de equipo de Chatwoot de este responsable está en el repo.'],
      [`responsable.${r.clave}.chatwootUsuarioId`, '[PENDIENTE CLIENTE] ningún id de persona de Chatwoot de este responsable está en el repo.'],
    ]),
  ),
};

/** Claves de `IA_POR_DEFECTO` que no son contenido del documento ni de las listas. */
const FUERA_DEL_DOCUMENTO: Record<string, string> = {
  horarioLaboral: 'guía para cargar agenda_ia_horario: el backend no la escribe solo, porque encendería cupos.',
  elementos: 'se recorren aparte, elemento por elemento.',
};

/** Los límites de `LIMITES_IA` que no tocan lo sembrado (ficha, bandejas, prueba, versiones…). */
const LIMITES_AJENOS = new Set([
  // el resumen del caso lo escribe el agente en la ficha; el nombre de la asistente no se siembra.
  'resumenCaso',
  'nombreAsistente',
  // «Datos del negocio» nace vacía (no se siembra).
  'negocioNombre',
  'negocioDireccion',
  'negocioComoLlegar',
  'negocioTelefono',
  // el aviso de datos, su enlace y el seguimiento nacen vacíos (no se siembran).
  'avisoDatos',
  'enlacePolitica',
  'contactoPrivacidad',
  'textoSeguimiento',
  'seguimientoEsperaMin',
  'seguimientoHastaHoras',
  'servicios',
  'responsables',
  'datosAgendar',
  'cuandoAplicaIndice',
  'rafagaEsperaS',
  'plazoRespuestaDiasHabiles',
  'documentoBytes',
  'elementoBytes',
  'campoFicha',
  'notasFicha',
  'camposFichaPorPeticion',
  'resumenSolicitud',
  'notaCierreSolicitud',
  'mensajePrueba',
  'chatwootId',
  'relacionBeneficiario',
  'parentescoDetalle',
  'preguntaClave',
  'preguntaTema',
  'preguntaResumen',
]);

interface Foto {
  documento: Record<string, Record<string, unknown>>;
  elementos: { tipo: TipoElementoIa; clave: string; datos: Record<string, any>; activo: boolean; orden: number }[];
}

async function foto(pg: PGlite, cuentaId: string, estado: 'publicada' | 'borrador'): Promise<Foto & { version: number }> {
  const doc = await pg.query<{ contenido: any; version: number }>(`SELECT contenido, version FROM ia_configuracion WHERE cuenta_id = $1 AND estado = $2`, [cuentaId, estado]);
  const elementos = await pg.query<any>(
    `SELECT tipo, clave, datos, activo, orden FROM ia_elementos WHERE cuenta_id = $1 AND estado = $2 ORDER BY tipo, orden, clave`,
    [cuentaId, estado],
  );
  return { documento: doc.rows[0]?.contenido ?? {}, version: Number(doc.rows[0]?.version ?? 0), elementos: elementos.rows };
}

async function contar(pg: PGlite, cuentaId: string) {
  const uno = async (sql: string) => Number((await pg.query<{ n: number }>(sql, [cuentaId])).rows[0]!.n);
  return {
    versiones: await uno(`SELECT count(*)::int AS n FROM ia_configuracion_versiones WHERE cuenta_id = $1`),
    elementos: await uno(`SELECT count(*)::int AS n FROM ia_elementos WHERE cuenta_id = $1`),
    documentos: await uno(`SELECT count(*)::int AS n FROM ia_configuracion WHERE cuenta_id = $1`),
    auditoria: await uno(`SELECT count(*)::int AS n FROM auditoria WHERE cuenta_id = $1 AND accion = 'ia_publicada'`),
  };
}

/** El migrador real sobre PGlite, con una semilla que crea la cuenta (como la de verdad en una base nueva). */
function migradorConSemilla(pg: PGlite, alSembrar: () => Promise<void>): Migrador {
  const nada = { aplicar: async () => undefined };
  return new Migrador(comoBaseDatos(pg) as never, { aplicar: alSembrar } as never, { modoProceso: 'api' } as never);
}

/** Recorre un documento o un elemento y devuelve las rutas cuyo valor es `null` (o falta). */
function nulos(prefijo: string, valor: unknown, plantilla: unknown): string[] {
  if (plantilla && typeof plantilla === 'object' && !Array.isArray(plantilla)) {
    const o = (valor ?? {}) as Record<string, unknown>;
    return Object.keys(plantilla).flatMap(k => nulos(`${prefijo}.${k}`, o[k], (plantilla as Record<string, unknown>)[k]));
  }
  return valor === null || valor === undefined ? [prefijo] : [];
}

//************************************************//
//****  La migración                           ****//
//************************************************//

describe('siembra de la versión publicada 1', () => {
  let pg: PGlite;
  let cuentaId = '';

  before(async () => {
    pg = await baseNueva();
    // Instalación nueva: las migraciones corren sin ninguna cuenta y la semilla la crea después.
    await migradorConSemilla(pg, async () => {
      cuentaId = await crearCuenta(pg, 300000);
    }).onModuleInit();
  });

  after(async () => {
    await pg?.close();
  });





  it('aplicada dos veces (y el migrador en cada arranque) no duplica ni cambia nada', async () => {
    const antes = { conteo: await contar(pg, cuentaId), publicada: await foto(pg, cuentaId, 'publicada'), borrador: await foto(pg, cuentaId, 'borrador'), esquema: await esquema(pg) };
    // La 071 y la 072 aplicadas otra vez ya no son un no-op sobre una base con la 076 (devuelven ia_siembra_inicial()
    // al texto con la cifra); su idempotencia se prueba en el bloque de la 072.
    await aplicar(pg, [SQL_076, SQL_081, SQL_082, SQL_084, SQL_095, SQL_097, SQL_098, SQL_103, SQL_118, SQL_121, SQL_135, SQL_138, SQL_176, SQL_200, SQL_202]);
    await migradorConSemilla(pg, async () => undefined).onModuleInit();
    const r = await pg.query<{ sembro: boolean }>(`SELECT sembrar_modulo_ia($1) AS sembro`, [cuentaId]);
    assert.equal(r.rows[0]!.sembro, false);
    assert.deepEqual(await contar(pg, cuentaId), antes.conteo);
    assert.deepEqual(await foto(pg, cuentaId, 'publicada'), antes.publicada);
    assert.deepEqual(await foto(pg, cuentaId, 'borrador'), antes.borrador);
    assert.deepEqual(await esquema(pg), antes.esquema);
  });



  it('modelo, abuso y continuidad tras el traspaso: los valores vigentes; cerebro, revisor y respaldo siguen siendo los del servidor', async () => {
    const r = await pg.query<any>(
      `SELECT llm_proveedor, llm_respaldo, abuso_proteccion, abuso_mensajes_conversacion, abuso_mensajes_contacto, abuso_llamadas_conversacion_dia,
              abuso_llamadas_contacto_dia, abuso_intentos, abuso_pausa_min, agente_cerebro, agente_revisor,
              agente_tras_traspaso_responde, agente_tras_traspaso_senales
         FROM configuracion_agente WHERE cuenta_id = $1`,
      [cuentaId],
    );
    assert.deepEqual(r.rows[0], {
      llm_proveedor: 'deepseek',
      llm_respaldo: null,
      abuso_proteccion: true,
      abuso_mensajes_conversacion: 30,
      abuso_mensajes_contacto: 40,
      abuso_llamadas_conversacion_dia: 150,
      abuso_llamadas_contacto_dia: 200,
      abuso_intentos: 3,
      abuso_pausa_min: 30,
      agente_cerebro: null,
      agente_revisor: null,
      agente_tras_traspaso_responde: true,
      agente_tras_traspaso_senales: ['escribe', 'asigna'],
    });
  });

  //************************************************//
  //****  El contenido                           ****//
  //************************************************//

  it('todo pasa los validadores del contrato tal cual (ya normalizado) y respeta LIMITES_IA', async () => {
    const { documento, elementos } = await foto(pg, cuentaId, 'publicada');
    for (const clave of CLAVES_SECCION_IA) {
      const r = validarSeccionIa(clave, documento[clave]);
      assert.deepEqual(r.detalles, [], clave);
      // Un campo de SIN_SEMBRAR que la siembra no escribe vale null en la forma normalizada.
      // los de un objeto anidado que nace vacío (horarios.atencionPersonas.*) no van: el objeto entero no está.
      const sinSembrar = Object.keys(SIN_SEMBRAR).filter(ruta => ruta.startsWith(`${clave}.`)).map(ruta => ruta.slice(clave.length + 1)).filter(campo => !campo.includes('.'));
      // Uno opcional que el validador no devuelve sin valor (comportamiento.notaPromocionNoAplica) no va.
      const enLaForma = sinSembrar.filter(campo => r.valor !== null && typeof r.valor === 'object' && campo in (r.valor as object));
      const guardado = documento[clave] && typeof documento[clave] === 'object' ? { ...Object.fromEntries(enLaForma.map(campo => [campo, null])), ...documento[clave] } : documento[clave];
      // una sección que nace vacía (todos sus campos en SIN_SEMBRAR) no está en el documento: normalizada, null.
      assert.deepEqual(r.valor, guardado ?? null, `${clave}: lo guardado no es la forma normalizada`);
    }
    const responsables = new Set(elementos.filter(e => e.tipo === 'responsable').map(e => e.clave));
    for (const e of elementos) {
      const r = validarElementoIa(e.tipo, e.clave, { valor: e.datos, activo: e.activo, orden: e.orden }, responsables);
      assert.deepEqual(r.detalles, [], `${e.tipo}.${e.clave}`);
      assert.deepEqual(r.valor?.datos, e.datos, `${e.tipo}.${e.clave}: lo guardado no es la forma normalizada`);
    }
    // Cada límite de LIMITES_IA o se comprueba aquí, o está en la lista de los que no tocan la siembra.
    const L = LIMITES_IA;
    const servicios = elementos.filter(e => e.tipo === 'servicio').map(e => e.datos);
    const largo = (t: unknown) => String(t ?? '').length;
    const comprobados: Record<string, () => void> = {
      textoComportamiento: () => {
        for (const k of ['identidad', 'asesorar', 'agendar', 'nuncaHacer']) {
          const n = largo(documento.comportamiento![k]);
          assert.ok(n >= L.textoComportamiento.min && n <= L.textoComportamiento.max, `${k}: ${n}`);
        }
      },
      servicioNombre: () => servicios.forEach(p => assert.ok(largo(p.nombre) >= L.servicioNombre.min && largo(p.nombre) <= L.servicioNombre.max)),
      cuandoAplica: () => servicios.forEach(p => assert.ok(largo(p.cuandoAplica) >= L.cuandoAplica.min && largo(p.cuandoAplica) <= L.cuandoAplicaIndice, `${p.nombre}: «cuándo aplica» entra entero en el índice`)),
      queHace: () => servicios.forEach(p => assert.ok(largo(p.queHace) >= L.queHace.min && largo(p.queHace) <= L.queHace.max)),
      mensajeCliente: () => servicios.forEach(p => assert.ok(largo(p.mensajeCliente) >= L.mensajeCliente.min && largo(p.mensajeCliente) <= L.mensajeCliente.max)),
      palabrasClave: () => servicios.forEach(p => assert.ok(p.palabrasClave.length <= L.palabrasClave.max && p.palabrasClave.every((x: string) => x.length <= L.palabrasClave.largo))),
      responsableNombre: () => elementos.filter(e => e.tipo === 'responsable').forEach(e => assert.ok(largo(e.datos.nombre) <= L.responsableNombre.max)),
      notaHorario: () => elementos.filter(e => e.tipo === 'responsable').forEach(e => assert.ok(largo(e.datos.notaHorario) <= L.notaHorario.max, e.clave)),
      datoEtiqueta: () => elementos.filter(e => e.tipo === 'dato_agendar').forEach(e => assert.ok(largo(e.datos.etiqueta) <= L.datoEtiqueta.max)),
      datoDescripcion: () => elementos.filter(e => e.tipo === 'dato_agendar').forEach(e => assert.ok(largo(e.datos.descripcion) <= L.datoDescripcion.max, e.clave)),
      datoMensaje: () => elementos.filter(e => e.tipo === 'dato_agendar').forEach(e => assert.ok(largo(e.datos.validacion.mensaje) <= L.datoMensaje.max, e.clave)),
      franjas: () => elementos.filter(e => e.tipo === 'responsable').forEach(e => assert.ok(e.datos.horario.length >= L.franjas.min && e.datos.horario.length <= L.franjas.max)),
      notaPublicacion: () => undefined, // comprobada en la primera prueba
      // R17 (081): los textos cortos de una situación y la lista de «Cuándo pasa a una persona».
      textoSituacion: () => {
        for (const k of CAMPOS_081.filter(c => c !== 'motivosTraspaso')) {
          const n = largo(documento.comportamiento![k]);
          assert.ok(n >= L.textoSituacion.min && n <= L.textoSituacion.max, `${k}: ${n}`);
        }
      },
      // 176: «Mensajes fijos» y lo que se sumó a Comportamiento.
      mensajeFijo: () => {
        for (const k of TEXTOS_MENSAJES_FIJOS) {
          const n = largo(documento.mensajesFijos![k]);
          assert.ok(n >= L.mensajeFijo.min && n <= L.mensajeFijo.max, `${k}: ${n}`);
        }
      },
      graciasComprobante: () => {
        const lista = documento.mensajesFijos!.graciasComprobante!;
        assert.ok(lista.length >= 1 && lista.length <= L.graciasComprobante.max && lista.every(x => x.length <= L.graciasComprobante.largo));
      },
      pedirDato: () => {
        for (const d of Object.values(documento.mensajesFijos!.pedirDatos!)) for (const t of Object.values(d!)) assert.ok(largo(t) >= L.pedirDato.min && largo(t) <= L.pedirDato.max, String(t));
      },
      ofertaCadaMensajes: () => assert.ok(documento.comportamiento!.ofertaCadaMensajes! >= L.ofertaCadaMensajes.min && documento.comportamiento!.ofertaCadaMensajes! <= L.ofertaCadaMensajes.max),
      largoMensaje: () => {
        for (const k of ['largoPrimerMensaje', 'largoMensaje', 'largoInformacion'] as const) assert.ok(documento.comportamiento![k]! >= L.largoMensaje.min && documento.comportamiento![k]! <= L.largoMensaje.max, k);
      },
      reglaAgendar: () => {
        for (const k of ['reglaAgendarConAgenda', 'reglaAgendarConAsesora', 'reglaAgendarSinAgenda', 'reglaAgendarCorta'] as const) {
          const n = largo(documento.comportamiento![k]);
          assert.ok(n >= L.reglaAgendar.min && n <= L.reglaAgendar.max, `${k}: ${n}`);
        }
      },
      precioInsistencia: () => {
        for (const k of ['precioOfreceAsesoraEn', 'precioPasaEn'] as const) assert.ok(documento.comportamiento![k]! >= L.precioInsistencia.min && documento.comportamiento![k]! <= L.precioInsistencia.max, k);
      },
      motivosTraspaso: () => {
        const lista = documento.comportamiento!.motivosTraspaso as string[];
        assert.ok(lista.length >= 1 && lista.length <= L.motivosTraspaso.max && lista.every(x => x.length <= L.motivosTraspaso.largo));
      },
    };
    for (const k of Object.keys(L)) {
      assert.ok(k in comprobados || LIMITES_AJENOS.has(k), `LIMITES_IA.${k} no está ni comprobado ni declarado ajeno a la siembra`);
      comprobados[k]?.();
    }
  });

  it('ninguna sección ni campo queda sin sembrar, salvo los de SIN_SEMBRAR (con su motivo)', async () => {
    const { documento, elementos } = await foto(pg, cuentaId, 'publicada');
    const vacios: string[] = [];
    for (const clave of Object.keys(IA_POR_DEFECTO) as (keyof typeof IA_POR_DEFECTO)[]) {
      if (clave in FUERA_DEL_DOCUMENTO) continue;
      assert.ok((CLAVES_SECCION_IA as readonly string[]).includes(clave), `IA_POR_DEFECTO.${clave} no es una sección conocida`);
      vacios.push(...nulos(clave, documento[clave], IA_POR_DEFECTO[clave]));
    }
    for (const tipo of TIPOS_ELEMENTO_IA) {
      for (const defecto of IA_POR_DEFECTO.elementos[tipo]) {
        const fila = elementos.find(e => e.tipo === tipo && e.clave === defecto.clave);
        assert.ok(fila, `${tipo}.${defecto.clave} no tiene fila: el panel diría «por defecto»`);
        assert.equal(fila.activo, true);
        let plantilla: Record<string, unknown> = defecto.datos as never;
        if (tipo === 'dato_agendar') {
          // En la validación, min/max solo aplican a texto y entero, y opciones solo a opción.
          const v = fila.datos.validacion;
          const aplica = { min: ['texto', 'entero'].includes(v.tipo), max: ['texto', 'entero'].includes(v.tipo), opciones: v.tipo === 'opcion' };
          for (const k of ['min', 'max', 'opciones'] as const) {
            if (!aplica[k]) assert.equal(v[k], null, `${defecto.clave}.validacion.${k} no aplica a «${v.tipo}»`);
          }
          plantilla = { ...plantilla, validacion: { tipo: 1, mensaje: 1, ...Object.fromEntries(Object.entries(aplica).filter(([, si]) => si).map(([k]) => [k, 1])) } };
        }
        vacios.push(...nulos(`${tipo}.${defecto.clave}`, fila.datos, plantilla));
      }
    }
    for (const ruta of Object.keys(SIN_SEMBRAR)) assert.ok(vacios.includes(ruta), `${ruta} está en SIN_SEMBRAR pero sí tiene valor: quítalo de la lista`);
    assert.deepEqual(vacios.filter(r => !(r in SIN_SEMBRAR)), [], 'campos sin valor sembrado');
  });


});

//************************************************//
//****  072: corrección de la siembra          ****//
//************************************************//

/**
 * Un servidor ya montado con la 071 aplicada (y su cuenta sembrada con el texto de la 071) y la 072 pendiente:
 * `schema_migraciones` dice que todo lo demás ya está, así que el migrador real solo aplica la 072.
 */
async function servidorConLa071(): Promise<{ pg: PGlite; cuenta: string }> {
  const pg = await baseNueva();
  const todas = await migracionesDelMigrador();
  await aplicar(pg, todas.filter(m => m.version !== '072' && m.version !== '076'));
  const cuenta = await crearCuenta(pg, 300000);
  await pg.query(`SELECT sembrar_modulo_ia($1)`, [cuenta]);
  await pg.exec(`CREATE TABLE IF NOT EXISTS schema_migraciones (version varchar(20) PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())`);
  for (const m of todas.filter(x => x.version !== '072')) await pg.query(`INSERT INTO schema_migraciones (version) VALUES ($1)`, [m.version]);
  return { pg, cuenta };
}

/** El migrador real con un registro que guarda los avisos. */
async function migrarAnotando(pg: PGlite): Promise<string[]> {
  const avisos: string[] = [];
  const migrador = migradorConSemilla(pg, async () => undefined);
  migrador.registro = { warn: (m: unknown) => void avisos.push(String(m)) };
  await migrador.onModuleInit();
  return avisos;
}

async function versionFoto(pg: PGlite, cuenta: string, version: number): Promise<{ documento: any; elementos: any[]; autor: string; nota: string } | null> {
  const r = await pg.query<{ contenido: any; nota: string }>(`SELECT contenido, nota FROM ia_configuracion_versiones WHERE cuenta_id = $1 AND version = $2`, [cuenta, version]);
  const f = r.rows[0];
  return f ? { documento: f.contenido.documento, elementos: f.contenido.elementos, autor: f.contenido.autor, nota: f.nota } : null;
}

//************************************************//
//****  076: el precio fuera del texto         ****//
//************************************************//

const SQL_076: Migracion = { version: '076', sql: '' };
/** Una cifra de dinero escrita: «$300.000», «300.000», «150 mil», «300000 pesos», «COP». */
const CIFRA_DE_DINERO = /\$\s*\d|\d{1,3}(?:\.\d{3})+|\d+\s*(?:mil\b|pesos|COP\b|millones)|\bCOP\b/i;

/** Todos los textos (strings) de un valor JSON, con su ruta. */
function textos(prefijo: string, valor: unknown): [string, string][] {
  if (typeof valor === 'string') return [[prefijo, valor]];
  if (Array.isArray(valor)) return valor.flatMap((v, i) => textos(`${prefijo}[${i}]`, v));
  if (valor && typeof valor === 'object') return Object.entries(valor).flatMap(([k, v]) => textos(`${prefijo}.${k}`, v));
  return [];
}

describe('instalación nueva', () => {






  it('instalación nueva: la v1 ya sale sin cifra y no hay versión 2', async () => {
    const pg = await baseNueva();
    try {
      let cuenta = '';
      assert.deepEqual(await migrarAnotandoConCuenta(pg, async () => { cuenta = await crearCuenta(pg, 300000); }), []);
      const publicada = await foto(pg, cuenta, 'publicada');
      assert.equal(publicada.version, 1);
      assert.deepEqual(textos('publicada', publicada).filter(([, t]) => CIFRA_DE_DINERO.test(t)), []);
      assert.equal((await contar(pg, cuenta)).versiones, 1);
    } finally {
      await pg.close();
    }
  });
});

async function migrarAnotandoConCuenta(pg: PGlite, alSembrar: () => Promise<void>): Promise<string[]> {
  const avisos: string[] = [];
  const migrador = migradorConSemilla(pg, alSembrar);
  migrador.registro = { warn: (m: unknown) => void avisos.push(String(m)) };
  await migrador.onModuleInit();
  return avisos;
}

//************************************************//
//****  Lo que leen el agente y el panel       ****//
//************************************************//

describe('siembra por HTTP: el agente y el panel ven la versión 1', () => {
  let pg: PGlite;
  let app: INestApplication;
  let url = '';
  let cuentaId = '';
  let usuarioIa = '';

  before(async () => {
    pg = await baseNueva();
    await migradorConSemilla(pg, async () => {
      cuentaId = await crearCuenta(pg, 300000);
    }).onModuleInit();
    usuarioIa = await crearUsuario(pg, cuentaId, 'Persona de IA inventada', ['IA']);
    const db = baseConTransaccion(pg);
    const auditor = new Auditor(db as never);
    const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
    const fichas = new CasosFichaIa(db as never, cifrador, auditor);
    const cliente = new ClienteAgenteIa({ agenteTokenServicio: TOKEN_AGENTE });
    cliente.entorno = { AGENTE_IA_URL: 'http://127.0.0.1:9' };
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
    @Module({
      controllers: [ControladorIa, ControladorIaAgenteInterno],
      providers: [
        { provide: CasosIa, useValue: new CasosIa(db as never, auditor) },
        {
          provide: CasosIaDatos,
          useValue: new CasosIaDatos(db as never, auditor, new CasosReglasAgente(db as never, auditor), new CasosCatalogoAgente(db as never, auditor), fichas),
        },
        { provide: CasosSolicitudesDatos, useValue: new CasosSolicitudesDatos(db as never, cifrador, auditor) },
        { provide: CasosPreguntasSinRespuesta, useValue: new CasosPreguntasSinRespuesta(db as never, auditor) },
        { provide: CasosTransparenciaIa, useValue: new CasosTransparenciaIa(cliente, auditor, db as never) },
        { provide: CasosIaAgente, useValue: new CasosIaAgente(db as never) },
        { provide: CasosFichaIa, useValue: fichas },
        { provide: CuentaDelAgente, useValue: new CuentaDelAgente(db as never) },
        { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN_AGENTE } },
        GuardiaServicio,
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
    await pg?.close();
  });

  async function pedir(ruta: string, token: string) {
    const r = await fetch(`${url}/api/${ruta}`, { headers: { Authorization: `Bearer ${token}` } });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
  }

  it('GET /api/interno/agente/ia devuelve el contenido sembrado, versión 1, sin un solo texto en null', async () => {
    const r = await pedir('interno/agente/ia', TOKEN_AGENTE);
    assert.equal(r.estado, 200);
    const publicada = await foto(pg, cuentaId, 'publicada');
    assert.equal(r.json.version, 1);
    assert.equal(r.json.estado, 'publicada');
    assert.deepEqual(r.json.comportamiento, publicada.documento.comportamiento);
    // los interruptores que la siembra no trae van en null (prendidos, el valor por defecto del agente).
    assert.deepEqual(r.json.voz, { leerFotos: null, responderConVoz: null, ...publicada.documento.voz });
    assert.deepEqual({ rafaga: r.json.horarios.rafagaEsperaS, atencion: r.json.horarios.atencionAgente }, { rafaga: 8, atencion: { modo: '24x7' } });
    assert.deepEqual(r.json.datosPersonales, { plazoRespuestaDiasHabiles: null, avisoDatos: null, enlacePolitica: null, contactoPrivacidad: null });
    // Los datos para agendar son los publicados (la siembra): los fijos, sin el día ni la hora, que trae el cupo.
    assert.deepEqual(r.json.datosParaAgendar.campos.map((c: any) => c.clave), [...DATOS_AGENDAR_FIJOS]);
    assert.deepEqual(
      r.json.datosParaAgendar.campos.map((c: any) => c.descripcion),
      elementosEfectivosIa('dato_agendar', publicada.elementos.filter(e => e.tipo === 'dato_agendar') as never, true).map(d => d.efectivo.descripcion),
    );
    assert.ok(r.json.datosParaAgendar.campos.length > 0 && r.json.datosParaAgendar.campos.every((c: any) => typeof c.descripcion === 'string' && c.descripcion.length > 0));
    assert.deepEqual(
      r.json.herramientas.servicios.map((p: any) => p.clave),
      ['comprobante-pago', 'solicitud-datos', 'crisis', 'sintoma-post-servicio', 'pide-persona', 'queja', 'amenaza-legal'],
    );
    assert.equal(r.json.asesoria.precioCop, 300000);
    // El servicio completo, con su responsable resuelto.
    const uno = await pedir('interno/agente/ia/servicios/comprobante-pago', TOKEN_AGENTE);
    assert.equal(uno.estado, 200);
    assert.deepEqual({ editado: uno.json.editado, responsable: uno.json.responsable?.nombre, etiqueta: uno.json.etiqueta }, { editado: true, responsable: 'Confirmación de pagos', etiqueta: 'pago-por-verificar' });
  });


});
