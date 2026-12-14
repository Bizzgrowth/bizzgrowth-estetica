import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';
import { IaFalso } from '../ia-falso';
import { montar, texto } from '../ia-pruebas.spec';
import { ProbarIaComponent } from './probar.component';
import { QueHizoIaComponent, fichaDesdeTrazas } from './que-hizo.component';
import { QueVeIaComponent, resaltar } from './que-ve.component';

/** Transparencia: «Qué ve la IA», «Qué hizo la IA» (con la ficha) y «Probar». */

describe('QueVeIaComponent («Qué ve la IA»)', () => {
  it('pide la vista previa con el borrador y la muestra por secciones plegables', async () => {
    const m = await montar(QueVeIaComponent);
    await m.clic('[data-generar]');
    expect(m.q('[data-previa]')).not.toBeNull();
    expect(m.q<HTMLDetailsElement>('[data-seccion="instrucciones"]')!.open).toBeTrue();
    expect(m.q<HTMLDetailsElement>('[data-seccion="reglas"]')!.open).toBeFalse();
    expect(texto(m.q('[data-seccion="instrucciones"]'))).toContain('Datos para agendar');
    expect(texto(m.q('[data-previa]'))).toContain('Con el borrador');
  });

  it('el buscador cuenta las coincidencias, las resalta y abre las secciones que las tienen', async () => {
    const m = await montar(QueVeIaComponent);
    await m.clic('[data-generar]');
    await m.escribir('[data-buscar]', 'asesoría');
    expect(texto(m.q('[data-coincidencias]'))).toMatch(/\d+ coincidencias?/);
    expect(m.qs('[data-seccion="instrucciones"] mark').length).toBeGreaterThan(0);
    expect(m.q<HTMLDetailsElement>('[data-seccion="reglas"]')!.open).toBeTrue();
  });

  it('con lo publicado lo dice', async () => {
    const m = await montar(QueVeIaComponent);
    await m.clic('[data-estado="publicada"]');
    await m.clic('[data-generar]');
    expect(texto(m.q('[data-previa]'))).toContain('versión 1 publicada');
  });

  it('resaltar() parte el texto sin inyectar HTML', () => {
    expect(resaltar('Hola <b>Ana</b>', 'ana')).toEqual([
      { texto: 'Hola <b>', marcado: false },
      { texto: 'Ana', marcado: true },
      { texto: '</b>', marcado: false },
    ]);
  });
});

/**
 * Lo que el equipo prohibió y no puede salir en los ejemplos: prometer que una persona la va a
 * contactar o escribir, o que «una asesora» la orienta o la atiende.
 */
const PROMESA_DE_CONTACTO =
  /te comunico|te paso con|te (?:va|van) a (?:contactar|escribir|llamar)|te contacta|te escribe|te escribirá|te llama|una asesora te|un asesor te|una persona te (?:escribe|contacta|llama)/i;

describe('QueHizoIaComponent («Qué hizo la IA»)', () => {
  it('muestra los turnos en llano: qué recibió, qué hizo, qué decidió y el tiempo por etapa', async () => {
    const m = await montar(QueHizoIaComponent);
    await m.escribir('[data-conversacion]', '1024');
    await m.clic('[data-ver]');
    expect(m.qs('[data-traza]').length).toBe(5);
    const traspaso = m.q('[data-traza="turno-4"]')!;
    expect(texto(traspaso)).toContain('Pasó la conversación a una asesora');
    expect(texto(traspaso)).toContain('Pasó a una asesora');
    expect(texto(m.q('[data-traza="turno-1"]'))).toContain('Pensar la respuesta');
    expect(texto(m.q('[data-traza="turno-3"] [data-revisor]'))).toContain('Corrigió la respuesta');
  });

  it('si pide una persona sin los datos, no la pasa: le explica que los necesita y se los pide', async () => {
    const m = await montar(QueHizoIaComponent);
    await m.escribir('[data-conversacion]', '1024');
    await m.clic('[data-ver]');
    const pide = m.q('[data-traza="turno-2"]')!;
    expect(texto(pide)).toContain('Quiero hablar con una persona');
    expect(pide.querySelector('[data-decision]')!.getAttribute('data-decision')).toBe('respondio');
    expect(texto(pide)).not.toContain('Pasó a una asesora');
    expect(texto(pide)).toContain('necesito primero unos datos');
  });

  it('pasa a una persona solo con los datos completos y sigue atendiéndola después', async () => {
    const falso = new IaFalso();
    const { turnos } = await firstValueFrom(falso.trazas('1024'));
    const orden = [...turnos].sort((a, b) => a.inicio.localeCompare(b.inicio));
    const traspaso = orden.findIndex(t => t.decision.tipo === 'paso_a_persona');
    expect(traspaso).toBeGreaterThan(0);
    expect(orden[traspaso]?.ficha?.faltan).withContext('al pasarla no falta ningún dato').toEqual([]);
    for (const t of orden.slice(0, traspaso)) {
      expect(t.herramientas.some(h => h.nombre === 'pasar_a_persona')).withContext(`${t.turnoId}: sin datos no la pasa`).toBeFalse();
    }
    expect(orden.slice(traspaso + 1).some(t => t.decision.tipo === 'respondio' && !!t.respuesta)).withContext('sigue atendiéndola').toBeTrue();
  });

  it('ninguna respuesta de los ejemplos promete que una persona la va a contactar', async () => {
    const falso = new IaFalso();
    for (const conversacion of ['1024']) {
      const { turnos } = await firstValueFrom(falso.trazas(conversacion));
      expect(turnos.length).toBeGreaterThan(0);
      for (const t of turnos) expect(t.respuesta ?? '').withContext(`${conversacion} · ${t.turnoId}`).not.toMatch(PROMESA_DE_CONTACTO);
    }
    for (const mensaje of ['Quiero hablar con una asesora', 'Hola, ¿cuánto vale la consultoría?', 'Me llamo Ana y tengo 34 años', 'Tengo 16 años']) {
      const { respuestas } = await firstValueFrom(falso.probar({ sesionId: null, estado: 'borrador', mensaje, reiniciar: false }));
      for (const r of respuestas) expect(r).withContext(mensaje).not.toMatch(PROMESA_DE_CONTACTO);
    }
  });

  it('pide la ficha de la persona que le da el CRM (personaTipo y personaId de las trazas)', async () => {
    let ficha: jasmine.Spy | null = null;
    const m = await montar(QueHizoIaComponent, {
      antes: f => {
        spyOn(f, 'trazas').and.returnValue(of({ turnos: [], siguiente: null, retencionDias: 30, personaTipo: 'cliente', personaId: 'pac-1' }));
        ficha = spyOn(f, 'ficha').and.returnValue(of({ persona: { tipo: 'cliente', id: 'pac-1' }, campos: {}, faltan: { apartar: [], traspaso: [] }, datosAgendarVersion: 1 }));
      },
    });
    await m.escribir('[data-conversacion]', '777');
    await m.clic('[data-ver]');
    expect(ficha).toHaveBeenCalledOnceWith('cliente', 'pac-1');
  });

  it('sin persona en las trazas no pide ninguna ficha', async () => {
    let ficha: jasmine.Spy | null = null;
    const m = await montar(QueHizoIaComponent, {
      antes: f => {
        spyOn(f, 'trazas').and.returnValue(of({ turnos: [], siguiente: null, retencionDias: 30, personaTipo: null, personaId: null }));
        ficha = spyOn(f, 'ficha').and.callThrough();
      },
    });
    await m.escribir('[data-conversacion]', '777');
    await m.clic('[data-ver]');
    expect(ficha).not.toHaveBeenCalled();
  });

  it('con permiso sobre leads, la ficha muestra valores, estado y de qué turno salió cada dato', async () => {
    const m = await montar(QueHizoIaComponent);
    await m.escribir('[data-conversacion]', '1024');
    await m.clic('[data-ver]');
    expect(m.q('[data-ficha-oculta]')).toBeNull();
    expect(texto(m.q('[data-campo-ficha="nombres"] [data-valor]'))).toBe('Ana María');
    expect(m.q('[data-campo-ficha="numeroDocumento"]')!.getAttribute('data-estado')).toBe('tiene');
    expect(m.q('[data-campo-ficha="edad"]')!.getAttribute('data-estado')).toBe('tiene');
    expect(texto(m.q('[data-campo-ficha="tipoDocumento"]'))).toContain('Ya estaba en el CRM');
    expect(m.q('[data-campo-ficha="nombres"] [data-ir-turno="turno-3"]')).not.toBeNull();
    expect(m.q('[data-campo-ficha="horaPreferida"] [data-ir-turno="turno-4"]')).not.toBeNull();
  });

  it('un dato que no cumple la validación sale «No válido», con el mensaje', async () => {
    const m = await montar(QueHizoIaComponent, {
      antes: f => {
        spyOn(f, 'ficha').and.returnValue(
          of({
            persona: { tipo: 'lead', id: 'lead-demo' },
            campos: { diaPreferido: { valor: '2026-11-01', fuente: 'cliente', turnoId: 'turno-4', chatwootMensajeId: 'm4', actualizadoEn: '2026-11-15T14:03:10.000Z' } },
            faltan: { apartar: [{ campo: 'diaPreferido', motivo: 'no_cumple', mensaje: 'El día ya pasó.' }], traspaso: [] },
            datosAgendarVersion: 1,
          }),
        );
      },
    });
    await m.escribir('[data-conversacion]', '1024');
    await m.clic('[data-ver]');
    expect(m.q('[data-campo-ficha="diaPreferido"]')!.getAttribute('data-estado')).toBe('no_valido');
    expect(texto(m.q('[data-campo-ficha="diaPreferido"]'))).toContain('El día ya pasó.');
  });

  it('sin permiso sobre leads, los datos van enmascarados y el estado sale de las trazas', async () => {
    const m = await montar(QueHizoIaComponent, { rol: 'ia' });
    const ficha = spyOn(m.falso, 'ficha').and.callThrough();
    await m.escribir('[data-conversacion]', '1024');
    await m.clic('[data-ver]');
    expect(ficha).not.toHaveBeenCalled();
    expect(m.q('[data-ficha-oculta]')).not.toBeNull();
    expect(texto(m.q('[data-campo-ficha="nombres"] [data-valor]'))).toBe('••••••');
    expect(texto(m.el())).not.toContain('Ana María');
    expect(m.q('[data-campo-ficha="numeroDocumento"]')!.getAttribute('data-estado')).toBe('tiene');
  });

  it('una conversación sin turnos lo dice, con la retención', async () => {
    const m = await montar(QueHizoIaComponent);
    await m.escribir('[data-conversacion]', '999');
    await m.clic('[data-ver]');
    expect(texto(m.q('[data-sin-turnos]'))).toContain('30 días');
  });

  it('abre la conversación que viene en la dirección (?conversacion=)', async () => {
    const m = await montar(QueHizoIaComponent, {
      providers: [{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ conversacion: '1024' }) } } }],
    });
    expect(m.qs('[data-traza]').length).toBe(5);
  });

  it('fichaDesdeTrazas(): lo escrito queda «tiene» salvo que el último turno diga que falta', () => {
    const filas = fichaDesdeTrazas(
      [
        { turnoId: 'a', inicio: '2026-11-15T10:00:00Z', ficha: { escritos: ['edad'], faltan: ['nombres'] } },
        { turnoId: 'b', inicio: '2026-11-15T10:01:00Z', ficha: { escritos: ['nombres'], faltan: [] } },
      ] as never,
      [
        { clave: 'nombres', nombre: 'Nombres' },
        { clave: 'edad', nombre: 'Edad' },
        { clave: 'numeroDocumento', nombre: 'Número de documento' },
      ],
    );
    expect(filas.map(f => [f.campo, f.estado, f.turnoId])).toEqual([
      ['nombres', 'tiene', 'b'],
      ['edad', 'tiene', 'a'],
      ['numeroDocumento', 'falta', null],
    ]);
  });
});

describe('ProbarIaComponent («Probar»)', () => {
  it('manda un mensaje como cliente y muestra la respuesta con su traza al lado', async () => {
    const m = await montar(ProbarIaComponent);
    await m.escribir('[data-mensaje]', 'Hola, ¿cuánto vale la consultoría?');
    await m.clic('[data-enviar]');
    expect(texto(m.q('[data-mensaje-cliente]'))).toBe('Hola, ¿cuánto vale la consultoría?');
    expect(m.q('[data-respuesta-agente]')).not.toBeNull();
    expect(texto(m.q('[data-traza-lado]'))).toContain('Buscó en el catálogo');
    expect(texto(m.q('[data-traza-lado]'))).toContain('Con el borrador');
  });

  it('lo que tendría efecto sale marcado como simulado', async () => {
    const m = await montar(ProbarIaComponent);
    await m.escribir('[data-mensaje]', 'Me llamo Ana, mi cédula es 1234567890 y tengo 34 años');
    await m.clic('[data-enviar]');
    expect(m.q('[data-traza-lado] [data-simulado]')).not.toBeNull();
    expect(texto(m.q('[data-traza-lado]'))).toContain('Guardó datos en la ficha');
  });

  it('si pide una persona sin sus datos, no la pasa ni promete que la contacten: le pide los datos', async () => {
    const m = await montar(ProbarIaComponent);
    await m.escribir('[data-mensaje]', 'Quiero hablar con una asesora');
    await m.clic('[data-enviar]');
    const respuesta = texto(m.q('[data-respuesta-agente]'));
    expect(respuesta).toContain('necesito primero unos datos');
    expect(respuesta).not.toMatch(PROMESA_DE_CONTACTO);
    expect(texto(m.q('[data-traza-lado]'))).not.toContain('Pasó a una asesora');
    expect(m.q('[data-traza-lado] [data-decision="paso_a_persona"]')).toBeNull();
  });

  it('sigue la misma sesión y «Empezar de nuevo» la cierra', async () => {
    const m = await montar(ProbarIaComponent);
    const cerrar = spyOn(m.falso, 'cerrarPrueba').and.callThrough();
    await m.escribir('[data-mensaje]', 'Hola');
    await m.clic('[data-enviar]');
    const sesion = m.componente.sesionId();
    await m.escribir('[data-mensaje]', '¿Tienen parqueadero?');
    await m.clic('[data-enviar]');
    expect(m.componente.sesionId()).toBe(sesion);
    expect(m.qs('[data-mensaje-cliente]').length).toBe(2);
    await m.clic('[data-reiniciar]');
    expect(cerrar).toHaveBeenCalledWith(sesion!);
    expect(m.qs('[data-mensaje-cliente]').length).toBe(0);
  });

  it('el límite de pruebas (429) se explica en llano', async () => {
    const m = await montar(ProbarIaComponent);
    spyOn(m.falso, 'probar').and.returnValue(
      new (await import('rxjs')).Observable(s => s.error({ codigo: 'demasiadas', mensaje: 'x', detalles: [], solicitudId: null, estado: 429 })),
    );
    await m.escribir('[data-mensaje]', 'Hola');
    await m.clic('[data-enviar]');
    expect(texto(m.q('[data-error-prueba]'))).toContain('30 mensajes en 10 minutos');
  });

  it('un mensaje vacío no se envía', async () => {
    const m = await montar(ProbarIaComponent);
    expect(m.q<HTMLButtonElement>('[data-enviar]')!.disabled).toBeTrue();
  });
});
