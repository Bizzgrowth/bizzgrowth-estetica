import 'reflect-metadata';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ControladorPlantillasWhatsapp } from '../src/modulos/plantillas-whatsapp/controlador-plantillas-whatsapp';
import { ControladorCampanasSegmentos } from '../src/modulos/supervision/controlador-campanas-segmentos';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';

// A-CAM: ninguna prueba fijaba el permiso de las rutas nuevas; «enviar a Meta»
// con `campana:leer` dejaba la suite en verde. Desde la 080 todo es del módulo
// Campañas salvo enviar, que es una acción reservada a la administración.
it('las rutas de segmentos y plantillas exigen su permiso y ninguna es pública', () => {
  const esperado: [Function, string, string][] = [
    [ControladorCampanasSegmentos, 'opciones', 'campana:leer'],
    [ControladorCampanasSegmentos, 'leads', 'campana:leer'],
    [ControladorCampanasSegmentos, 'segmentos', 'campana:leer'],
    // (111): lo que escribe o arma una campaña es `campana:administrar` (Gestión y Supervisión).
    [ControladorCampanasSegmentos, 'guardar', 'campana:administrar'],
    [ControladorCampanasSegmentos, 'vistaPrevia', 'campana:administrar'],
    [ControladorCampanasSegmentos, 'etapas', 'campana:leer'],
    [ControladorCampanasSegmentos, 'cambiarEtapas', 'campana:administrar'],
    [ControladorPlantillasWhatsapp, 'listar', 'campana:leer'],
    [ControladorPlantillasWhatsapp, 'crear', 'campana:administrar'],
    [ControladorPlantillasWhatsapp, 'enviarAMeta', 'campana:administrar'],
    [ControladorPlantillasWhatsapp, 'sincronizar', 'campana:administrar'],
    // QA: editar un borrador y quitar una plantilla de la lista, lo mismo que crearla.
    [ControladorPlantillasWhatsapp, 'editar', 'campana:administrar'],
    [ControladorPlantillasWhatsapp, 'eliminar', 'campana:administrar'],
  ];
  for (const [controlador, metodo, permiso] of esperado) {
    const manejador = (controlador.prototype as Record<string, unknown>)[metodo] as object;
    assert.equal(Reflect.getMetadata(PERMISO, manejador), permiso, metodo);
    assert.equal(Reflect.getMetadata(PUBLICO, manejador), undefined, metodo);
  }
});
