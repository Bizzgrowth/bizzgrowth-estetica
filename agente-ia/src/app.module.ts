import { Logger, Module } from '@nestjs/common';
import { CerebroHerramientas } from './cerebro/cerebro';
import { crearCerebroHerramientas } from './cerebro/proveedor';
import { AlmacenConocimientoPg, CacheConocimientoCrm } from './cerebro/cache-conocimiento';
import { CerebroAgente } from './conocimiento/cerebro-agente';
import { Conocimiento } from './conocimiento/conocimiento';
import { ControladorSalud, ControladorWebhook } from './http/controladores';
import { ControladorPromptInterno } from './http/prompt-interno'; // 
import { ControladorProbarModelo } from './http/probar-modelo';
import { ControladorIaContinua } from './http/ia-continua'; // «La IA continúa»
import { ControladorExtraerDatos } from './http/extraer-datos'; //  «Llenar con IA»
import { ControladorRevisarDatos } from './http/revisar-datos'; // Revisión de datos por el agente
import { ControladorResponderDocumental } from './http/responder-documental'; // Asistente de documentos (P7)
import { controladoresSandbox } from './http/controlador-sandbox'; // R3-C: panel del sandbox local, solo con AGENTE_SANDBOX=1
import { ChatwootBot } from './integraciones/chatwoot';
import { CrmInterno } from './integraciones/crm';
import { AgenteLlm } from './llm/agente-llm';
import { ExtractorDatos } from './llm/extraer-datos';
import { AsistenteDocumentalAgente } from './llm/responder-documental';
import { ModeloLiteLlm, PUERTO_MODELO, type PuertoModelo } from './llm/cliente';
import { Historial } from './llm/historial';
import { BaseDatos } from './nucleo/base-datos';
import { Colas } from './nucleo/colas';
import { Configuracion } from './nucleo/configuracion';
import { Migrador } from './nucleo/migrador';
import { CasosTurno } from './turnos/casos-turno';
import { IaContinua } from './turnos/ia-continua';
import { PodaTurnos } from './turnos/poda';
import { Seguimiento } from './turnos/seguimiento'; //
import { Rafaga } from './turnos/rafaga';
import { PUERTO_CHATWOOT, PUERTO_CRM } from './turnos/puertos';
import { Voz } from './voz/elevenlabs';
import { LectorImagenes } from './vision/lector-imagenes'; // AGN 
import { MonitorSaldo, SALDO_POR_DEFECTO } from './llm/saldo';
import { AlmacenEventosModeloPg, EstadoProveedores } from './llm/selector-proveedor';
import { ControladorIaInterno } from './transparencia/ia-interno';
import { BibliotecaAudios } from './voz/biblioteca'; // 
import { AlmacenConfiguracionIaPg, ConfiguracionIaEnCaliente } from './nucleo/config-ia';

@Module({
  // GET /interno/prompt (solo lectura, token de servicio). «La IA continúa»: POST /interno/ia-continua (token de servicio).
  // POST /interno/extraer-datos (token de servicio), «Llenar con IA» de la ficha de Chatwoot.
  // POST /interno/revisar-datos y /interno/revisar-datos/lista (token de servicio), la revisión de datos por el agente.
  // P7: POST /interno/documental/responder (token de servicio), el asistente de documentos del CRM.
  // R3-C: GET /sandbox/* (solo lectura) existe ÚNICAMENTE con AGENTE_SANDBOX=1 (entorno local); en producción no se registra.
  controllers: [ControladorWebhook, ControladorSalud, ControladorPromptInterno, ControladorProbarModelo, ControladorIaContinua, ControladorExtraerDatos, ControladorRevisarDatos, ControladorResponderDocumental, ControladorIaInterno, ...controladoresSandbox()],
  providers: [
    Configuracion,
    BaseDatos,
    Migrador,
    Colas,
    CasosTurno,
    // «La IA continúa»: la conversación vuelve al bot y, si el cliente espera, el turno que la retoma.
    IaContinua,
    PodaTurnos,
    Seguimiento,
    // b: los entrantes recientes de cada conversación, en el Redis del agente (5 minutos).
    Rafaga,
    // Fase 2: el modelo redacta los turnos de información general.
    // Con AGENTE_LLM=apagado se instancian igual y nunca llaman al modelo.
    Conocimiento,
    // el cerebro del negocio (conocimiento/cerebro/). Si no valida, el agente sigue sin él.
    CerebroAgente,
    Historial,
    AgenteLlm,
    // extrae los datos de la persona de los mensajes del cliente (mismo modelo y mismo tope diario).
    ExtractorDatos,
    // P7: responde preguntas sobre los documentos que el CRM recuperó (mismo modelo y mismo tope diario).
    AsistenteDocumentalAgente,
    // notas de voz con ElevenLabs. Con AGENTE_VOZ=apagado se instancia igual y nunca llama.
    Voz,
    // AGN lectura de las fotos de los clientes. Apagada por defecto (AGENTE_VISION); al arrancar valida
    // sus variables y dice en el log si está encendida. AGN INT-AG (parte 2): la llama el turno (CasosTurno.leerFoto).
    LectorImagenes,
    // audios aprobados de las asesoras. Con AGENTE_AUDIOS_BIBLIOTECA=apagado se instancia igual y no lee nada.
    BibliotecaAudios,
    { provide: PUERTO_CHATWOOT, useClass: ChatwootBot },
    { provide: PUERTO_CRM, useClass: CrmInterno },
    // el circuito, la rotación y los eventos del proveedor del modelo; uno por proceso, compartido por el
    // cliente del modelo y /salud. Los eventos de las últimas 24 h se guardan en la base del agente (sql/017).
    {
      provide: EstadoProveedores,
      useFactory: (db: BaseDatos) => {
        const estado = new EstadoProveedores(new AlmacenEventosModeloPg(db));
        void estado.cargar();
        return estado;
      },
      inject: [BaseDatos],
    },
    { provide: PUERTO_MODELO, useFactory: (configuracion: Configuracion, estado: EstadoProveedores) => new ModeloLiteLlm(configuracion, estado), inject: [Configuracion, EstadoProveedores] },
    // S3a: el cerebro con herramientas. Fase T: siempre se crea; sin AGENTE_CEREBRO=herramientas queda
    // apagado por el entorno y CasosTurno sigue el camino actual salvo que el panel del CRM lo encienda en el turno. El
    // revisor por tramos se usa con AGENTE_REVISOR=encendido (o si el panel lo enciende). R6 (H5): sus tokens y los del
    // revisor cuentan en el tope diario (`LLM_TOKENS_DIA`, tabla `consumo_llm`); fase T: y LLM_TURNOS_CONVERSACION.
    {
      provide: CerebroHerramientas,
      useFactory: (modelo: PuertoModelo, crm: CrmInterno, historial: Historial, db: BaseDatos, configuracion: Configuracion, cacheConocimiento: CacheConocimientoCrm) =>
        crearCerebroHerramientas(
          process.env,
          { modelo, crm, historial, consumo: { db, tokensDia: configuracion.llm.tokensDia, turnosConversacion: configuracion.llm.turnosConversacion }, log: new Logger('CerebroHerramientas'), cacheConocimiento },
          // Fase T (operación): siempre creado, para que el panel del CRM pueda encenderlo por turno (operacion.cerebro).
          { siempre: true },
        ),
      inject: [PUERTO_MODELO, PUERTO_CRM, Historial, BaseDatos, Configuracion, CacheConocimientoCrm],
    },
    // el conocimiento del negocio del modo con IA sale solo del CRM; si no responde, la última respuesta
    // buena, guardada en memoria y en la base del agente (`conocimiento_crm_cache`, sql/016). Compartida por el turno,
    // «Probar», «Qué ve el agente» y /salud.
    {
      provide: CacheConocimientoCrm,
      useFactory: (db: BaseDatos) => new CacheConocimientoCrm(new AlmacenConocimientoPg(db), new Logger('ConocimientoCrm')),
      inject: [BaseDatos],
    },
    // la configuración publicada en el módulo IA del CRM, con la que se arma el prompt; una sola, compartida
    // por el turno, «Qué ve el agente», /interno/prompt y /salud. Respaldo: la última leída, guardada en la base del agente.
    {
      provide: ConfiguracionIaEnCaliente,
      useFactory: (crm: CrmInterno, db: BaseDatos) => new ConfiguracionIaEnCaliente(crm, new Logger('ConfiguracionIa'), new AlmacenConfiguracionIaPg(db)),
      inject: [PUERTO_CRM, BaseDatos],
    },
    // la alerta de saldo del proveedor del modelo (LLM_SALDO_*; src/llm/saldo.ts). Nunca corta el servicio: solo avisa.
    {
      provide: MonitorSaldo,
      useFactory: (configuracion: Configuracion, chatwoot: ChatwootBot) => {
        const monitor = new MonitorSaldo(configuracion.saldo ?? SALDO_POR_DEFECTO, { url: configuracion.llm.url, clave: configuracion.llm.clave, proveedor: configuracion.llm.proveedor ?? 'deepseek' }, chatwoot);
        monitor.iniciar();
        return monitor;
      },
      inject: [Configuracion, PUERTO_CHATWOOT],
    },
  ],
})
export class AppModule {}
