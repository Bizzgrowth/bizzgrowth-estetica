import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import {
  type MarcaRespuestaIaVista,
  type PaginaRespuestasIa,
  type RespuestaIaVista,
} from '@bizzgrowth-crm/contratos';
import { ChatwootPromptIaService } from '../../../chatwoot-prompt-ia/chatwoot-prompt-ia.service';
import type { PromptIaVista } from '../../../chatwoot-prompt-ia/prompt-ia';
import { RespuestasIaService } from '../../respuestas-ia/respuestas-ia.service';
import { elegirOpcion } from '../../../../core/shared/components/selector/selector.testing';
import { IaComponent } from '../ia.component';
import { ENTRADAS_IA } from '../ia-secciones';
import { montar, texto, type Rol } from '../ia-pruebas.spec';
import { partirInstrucciones } from './origen-crm';
import { QueHizoSeccionIaComponent } from './que-hizo-seccion.component';
import { QueVeSeccionIaComponent } from './que-ve-seccion.component';

/**
 * Las tres pantallas que pasaron a ser parte de la categoría
 * «Inteligencia artificial»:
 * - «Prompt de la IA» → «Qué ve la IA», pestaña «Prompt en uso»;
 * - «Respuestas de la IA» → «Qué hizo la IA», pestaña «Respuestas y correcciones»;
 * - «Servicios y claves» → «Proveedores y claves».
 * Cada parte sale solo con su permiso de siempre y sigue funcionando igual.
 * Datos inventados.
 */

function promptDeEjemplo(): PromptIaVista {
  const conteo = { VIGENTE: 100, 'POR CONFIRMAR': 118, CONTRADICTORIA: 11 };
  return {
    consultadoEn: '2026-11-16T12:00:00.000Z',
    generadoEn: '2026-11-16T12:00:00.000Z',
    sha: 'abc1234',
    shaMotivo: null,
    modelo: { modo: 'produccion', nombre: 'agente', nota: 'Alias del gateway [EJEMPLO].' },
    cerebro: { cargado: true, version: '0.1', huella: 'd7cc8a86541b', motivo: null, conteo: { piezas: conteo, reglas: conteo, preguntas: conteo, hechos: conteo } },
    prompt: {
      texto: 'Eres el asistente [EJEMPLO].',
      secciones: [{ titulo: 'Presentación', texto: 'Eres el asistente [EJEMPLO].' }],
      ajustes: { tono: 'calido', costoAsesoriaCop: 300000 },
      marcadores: [],
      variantes: [],
      despues: [],
    },
    reglas: [],
    cadenaMotor: [],
    interruptores: [{ variable: 'AGENTE_LLM', valor: 'produccion', porDefecto: false, efecto: 'Modo del modelo.' }],
    interruptoresOmitidos: 0,
  };
}

const RESPUESTA: RespuestaIaVista = {
  conversacion: 101,
  bandejaId: 4,
  bandeja: 'WhatsApp [EJEMPLO]',
  mensajeId: 5001,
  respondidaEn: '2026-11-15T15:01:00.000Z',
  pregunta: '¿Tienen el evento [EJEMPLO]?',
  respuesta: 'No tengo información de ese evento.',
  adjuntos: 0,
  notas: [],
  conPersona: false,
  marca: null,
};

const PAGINA: PaginaRespuestasIa = {
  items: [RESPUESTA],
  desde: '2026-11-09',
  hasta: '2026-11-15',
  siguiente: null,
  conversacionesEnRango: 1,
  conversacionesLeidas: 1,
  conversacionesConError: 0,
  sincronizacion: {
    configurado: true,
    disponible: true,
    ultimaSincronizacion: '2026-11-15T15:00:00.000Z',
    version: 1,
    conversaciones: 1,
    bandejas: [{ id: 4, nombre: 'WhatsApp [EJEMPLO]' }],
    error: null,
    cuentaChatwoot: '1',
  },
};

const MARCA: MarcaRespuestaIaVista = {
  id: 'm-1',
  categoria: 'falta_informacion',
  comentario: 'Debía decir que el evento existe',
  marcadaPor: 'Asesora [EJEMPLO]',
  marcadaEn: '2026-11-15T15:10:00.000Z',
  atendidaPor: null,
  atendidaEn: null,
};

/** La ruta de la sección con `?vista=` (como la dejan las rutas viejas al redirigir). */
function rutaCon(vista: string | null) {
  const q = convertToParamMap(vista ? { vista } : {});
  return { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: q, data: {} }, queryParamMap: of(q) } };
}

function fakes() {
  const prompt = { vista: jasmine.createSpy('vista').and.returnValue(of(promptDeEjemplo())) };
  const respuestas = {
    listar: jasmine.createSpy('listar').and.returnValue(of(PAGINA)),
    buscar: jasmine.createSpy('buscar').and.returnValue(of(PAGINA)),
    marcar: jasmine.createSpy('marcar').and.returnValue(of(MARCA)),
    enlace: jasmine.createSpy('enlace').and.returnValue('https://chat.ejemplo.invalid/app/accounts/1/conversations/101'),
    correcciones: jasmine.createSpy('correcciones').and.returnValue(of({ items: [], pendientes: 0, cuentaChatwoot: '1' })),
  };
  return {
    prompt,
    respuestas,
    providers: [
      { provide: ChatwootPromptIaService, useValue: prompt },
      { provide: RespuestasIaService, useValue: respuestas },
    ],
  };
}

const pestanas = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-pestana]')).map(b => b.getAttribute('data-pestana'));

describe('«Qué ve la IA» (incluye el antiguo «Prompt de la IA»)', () => {
  it('empieza con una frase simple que dice para qué sirve', async () => {
    const f = fakes();
    const m = await montar(QueVeSeccionIaComponent, { providers: f.providers });
    expect(texto(m.q('app-cabecera-pagina'))).toContain('Lo que la IA lee antes de contestar');
  });

  it('con el permiso del módulo: las dos pestañas; arranca en lo configurado y no pide el prompt hasta abrirlo', async () => {
    const f = fakes();
    const m = await montar(QueVeSeccionIaComponent, { rol: 'admin', providers: f.providers });
    expect(pestanas(m.el())).toEqual(['configuracion', 'prompt']);
    expect(m.q('[data-prueba="que-ve"]')).not.toBeNull();
    expect(m.q('app-chatwoot-prompt-ia')).toBeNull();
    expect(f.prompt.vista).not.toHaveBeenCalled();
  });

  it('?vista=prompt (adonde lleva /panel/prompt-ia): el prompt de siempre, sin códigos de versión ni nombres de variables', async () => {
    const f = fakes();
    const m = await montar(QueVeSeccionIaComponent, { rol: 'admin', providers: [...f.providers, rutaCon('prompt')], esperarEstable: false });
    expect(m.q('[data-prueba="que-ve"]')).toBeNull();
    expect(m.q('[data-nota-prompt]')).not.toBeNull();
    expect(texto(m.q('[data-prueba="version"]'))).toContain('Consultada a las');
    expect(texto(m.el())).not.toContain('abc1234');
    expect(texto(m.el())).not.toContain('AGENTE_LLM');
    expect(m.q('[data-prueba="conteo-cerebro"]')).not.toBeNull();
    expect(texto(m.q('[data-prueba="ajustes"]'))).toContain('$300.000');
    expect(m.q('app-chatwoot-prompt-ia')!.classList).toContain('en-panel');
  });

  it('el rol IA (un solo permiso) ve también el prompt en uso', async () => {
    const f = fakes();
    const m = await montar(QueVeSeccionIaComponent, { rol: 'ia', providers: [...f.providers, rutaCon('prompt')], esperarEstable: false });
    expect(pestanas(m.el())).toEqual(['configuracion', 'prompt']);
    expect(f.prompt.vista).toHaveBeenCalled();
    expect(m.q('[data-prueba="version"]')).not.toBeNull();
  });

  it('las instrucciones en uso dicen que cada bloque se cambia en su sección y solo las protecciones son fijas', async () => {
    const f = fakes();
    const vista = promptDeEjemplo();
    vista.prompt.secciones = [
      { titulo: 'Identidad y tono', texto: 'Eres [EJEMPLO].', origen: 'crm' },
      { titulo: 'Datos para agendar', texto: '- Nombres [EJEMPLO]', origen: 'por_defecto' },
      { titulo: 'Reglas', texto: 'REGLAS [EJEMPLO]', origen: 'codigo' },
      { titulo: 'Sin origen', texto: '[EJEMPLO]' },
    ];
    f.prompt.vista.and.returnValue(of(vista));
    const m = await montar(QueVeSeccionIaComponent, { rol: 'ia', providers: [...f.providers, rutaCon('prompt')], esperarEstable: false });
    const nota = texto(m.q('[data-prueba="solo-lectura"]'));
    expect(nota).toContain('Cada bloque se cambia en su sección');
    expect(nota).toContain('Las salvaguardas y la estructura son fijas');
    expect(nota).not.toContain('El prompt y las reglas viven en el código');
    const origenes = m.qs('[data-prueba="seccion"]').map(s => s.querySelector('[data-prueba="origen"]'));
    expect(origenes[0]?.getAttribute('data-seccion-crm')).toBe('comportamiento');
    expect(texto(origenes[0])).toContain('Publicado en el CRM');
    expect(origenes[0]?.querySelector('a')?.getAttribute('href')).toBe('/panel/ia/comportamiento');
    expect(origenes[1]?.getAttribute('data-seccion-crm')).toBe('datos-para-agendar');
    expect(texto(origenes[1])).toContain('Valor por defecto de la IA');
    expect(origenes[2]?.querySelector('a')).toBeNull();
    expect(texto(origenes[2])).toContain('Fijo en la IA');
    expect(origenes[3]).toBeNull();
    // El tono viene de «Comportamiento» y el valor, de «Asesoría», con su enlace.
    const ajustes = m.q('[data-prueba="origen-ajustes"]')!;
    expect(Array.from(ajustes.querySelectorAll('a')).map(a => a.getAttribute('href'))).toEqual(['/panel/ia/comportamiento', '/panel/ia/asesoria']);
    expect(m.q('[data-prueba="copiar-prompt"]')).not.toBeNull();
  });

  it('elegir la pestaña la cambia y la deja en la URL', async () => {
    const f = fakes();
    const m = await montar(QueVeSeccionIaComponent, { rol: 'admin', providers: f.providers, esperarEstable: false });
    await m.clic('[data-pestana="prompt"]');
    await m.pintar();
    expect(TestBed.inject(Router).url).toBe('/?vista=prompt');
    expect(m.q('app-chatwoot-prompt-ia')).not.toBeNull();
    expect(m.q('[data-pestana="prompt"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('cada parte de lo que recibe dice de qué sección del CRM sale, con enlace', async () => {
    const f = fakes();
    const m = await montar(QueVeSeccionIaComponent, { rol: 'admin', providers: f.providers });
    await m.clic('[data-generar]');
    const origenes = m.qs('[data-bloque-instrucciones] [data-origen]').map(o => o.getAttribute('data-origen-ruta'));
    expect(origenes).toEqual(['comportamiento', 'comportamiento', 'comportamiento', 'comportamiento', 'datos-para-agendar', 'protocolos-de-la-ia', 'asesoria']);
    expect(m.q('[data-bloque-instrucciones] a')!.getAttribute('href')).toBe('/panel/ia/comportamiento');
    expect(texto(m.q('[data-seccion="conocimiento"] [data-origen]'))).toContain('Conocimiento del negocio');
    expect(texto(m.q('[data-seccion="herramientas"] [data-origen]'))).toContain('no se edita en el CRM');
    // Partido por partes, el texto completo sigue ahí y la búsqueda lo sigue resaltando.
    await m.escribir('[data-buscar]', 'asesoría');
    expect(m.qs('[data-seccion="instrucciones"] mark').length).toBeGreaterThan(0);
  });

  it('partirInstrucciones() no quita ni cambia ninguna línea', () => {
    const texto = 'Intro\n# Identidad y tono\nEres…\n\n# Datos para agendar\n- Nombres\n# Algo del agente\nfin';
    const bloques = partirInstrucciones(texto);
    expect(bloques.map(b => b.texto).join('')).toBe(texto);
    expect(bloques.map(b => b.origen.ruta)).toEqual([null, 'comportamiento', 'datos-para-agendar', null]);
  });
});

describe('«Qué hizo la IA» (incluye las antiguas «Respuestas de la IA»)', () => {
  it('empieza con una frase simple que dice para qué sirve', async () => {
    const f = fakes();
    const m = await montar(QueHizoSeccionIaComponent, { providers: f.providers });
    expect(texto(m.q('app-cabecera-pagina'))).toContain('Lo que la IA contestó y por qué');
  });

  it('con el permiso del módulo: las dos pestañas, y arranca en los turnos', async () => {
    const f = fakes();
    const m = await montar(QueHizoSeccionIaComponent, { rol: 'admin', providers: f.providers });
    expect(pestanas(m.el())).toEqual(['turnos', 'respuestas']);
    expect(m.q('[data-prueba="que-hizo"]')).not.toBeNull();
    expect(f.respuestas.listar).not.toHaveBeenCalled();
  });

  it('?vista=respuestas (adonde lleva /panel/respuestas-ia): la pantalla de siempre, sin la cabecera repetida', async () => {
    const f = fakes();
    const m = await montar(QueHizoSeccionIaComponent, { rol: 'supervisor', providers: [...f.providers, rutaCon('respuestas')] });
    expect(m.q('[data-pestana="respuestas"]')!.getAttribute('aria-selected')).toBe('true');
    expect(m.q('[data-prueba="que-hizo"]')).toBeNull();
    expect(f.respuestas.listar).toHaveBeenCalled();
    expect(m.qs('[data-prueba="conversacion"]').length).toBe(1);
    expect(m.q('[data-prueba="pestana-correcciones"]')).not.toBeNull();
    expect(m.q('[data-prueba="pestana-informe"]')).not.toBeNull();
    expect(m.qs('h1').map(h => texto(h))).toEqual(['Qué hizo la IA']);
  });

  for (const rol of ['ia', 'supervisor'] as Rol[]) {
    it(`${rol}: marcar una respuesta para corregir sigue funcionando`, async () => {
      const f = fakes();
      const m = await montar(QueHizoSeccionIaComponent, { rol, providers: [...f.providers, rutaCon('respuestas')] });
      await m.clic('[data-prueba="abrir-marca"]');
      const formulario = m.q<HTMLFormElement>('[data-prueba="formulario-marca"]')!;
      elegirOpcion(formulario, '[data-prueba="categoria"]', 'falta_informacion');
      await m.pintar(); // el valor elegido pasa al campo oculto que lee el FormData
      formulario.querySelector<HTMLTextAreaElement>('[data-prueba="comentario"]')!.value = 'Debía decir que el evento existe';
      formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
      await m.pintar();
      expect(f.respuestas.marcar).toHaveBeenCalledOnceWith(5001, {
        conversacion: 101,
        categoria: 'falta_informacion',
        comentario: 'Debía decir que el evento existe',
      });
      expect(m.exito).toHaveBeenCalled();
      expect(texto(m.q('[data-prueba="respuesta"] [data-prueba="marca"]'))).toContain('Le faltó información');
    });
  }

  it('sin el permiso del módulo no hay pestañas ni se pide nada', async () => {
    const f = fakes();
    const m = await montar(QueHizoSeccionIaComponent, { rol: 'ninguno', providers: [...f.providers, rutaCon('respuestas')] });
    expect(m.q('[data-pestanas]')).toBeNull();
    expect(m.q('app-respuestas-ia')).toBeNull();
    expect(f.respuestas.listar).not.toHaveBeenCalled();
  });
});

describe('Menú lateral de la categoría con las secciones fusionadas', () => {
  // las secciones van como pestañas de su entrada del menú; se mira la de «Modelo y claves».
  const entradas = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-pestanas-ia] [data-entrada], [data-selector-seccion] app-opcion')).map(a => a.getAttribute('data-entrada') ?? a.getAttribute('data-valor'));
  const enModelo = async (m: { componente: IaComponent; pintar: () => Promise<void> }) => {
    m.componente.seccionActual.set('modelo-y-proteccion');
    await m.pintar();
  };

  it('«Proveedores y claves» sale junto a «Modelo y protección» con el permiso del módulo y el segundo factor activo', async () => {
    const m = await montar(IaComponent, { rol: 'admin', segundoFactor: 'activo' });
    await enModelo(m);
    const lista = Array.from(m.el().querySelectorAll('[data-pestanas-ia] [data-entrada]')).map(a => a.getAttribute('data-entrada'));
    expect(lista.indexOf('proveedores-y-claves')).toBe(lista.indexOf('modelo-y-proteccion') + 1);
    expect(texto(m.q('[data-entrada="proveedores-y-claves"]'))).toContain('Proveedores y claves');
  });

  it('sin el segundo factor activo, «Proveedores y claves» sale igual en el menú (la pantalla explica cómo activarlo)', async () => {
    const m = await montar(IaComponent, { rol: 'admin', segundoFactor: 'inactivo' });
    await enModelo(m);
    expect(entradas(m.el())).toContain('proveedores-y-claves');
    expect(entradas(m.el())).toContain('modelo-y-proteccion');
  });

  it('Supervisión (con el permiso del módulo) ve todas las secciones y la barra del borrador', async () => {
    const m = await montar(IaComponent, { rol: 'supervisor' });
    // Todas las de ENTRADAS_IA, no un número fijo: añadió «Material para enviar» y el 17 quedó viejo.
    const opciones = Array.from(m.el().querySelectorAll('[data-selector-seccion] app-opcion')).map(o => o.getAttribute('data-valor'));
    // Todas las del negocio: «Avanzado (plataforma)» es solo del perfil de la plataforma.
    expect([...opciones].sort()).toEqual(ENTRADAS_IA.filter(e => !e.soloPlataforma).map(e => e.ruta).sort());
    expect(m.q('[data-barra-borrador]')).not.toBeNull();
  });
});
