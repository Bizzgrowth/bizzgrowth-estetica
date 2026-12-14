import { TestBed } from '@angular/core/testing';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import type { CitaCalendario } from '@bizzgrowth-crm/contratos';
import { BloqueCitaComponent } from './bloque-cita.component';

/**
 * El bloque de una cita: el color dice el tipo y la forma dice el estado.
 * Lo que se prueba es lo que pidió el usuario: la clase por tipo, el borde
 * punteado de «por confirmar», el rojo de «sin llegar», una sola línea en
 * 30 minutos o menos, y en la Semana el punto con el detalle en la ayuda.
 */
describe('BloqueCitaComponent', () => {
  // La cita es a las 10:00 del negocio del lunes 7 de diciembre de 2026.
  const ANTES = new Date('2026-12-07T13:00:00Z'); // 8:00
  const TARDE = new Date('2026-12-07T15:30:00Z'); // 10:30, ya pasó la tolerancia

  function cita(parcial: Partial<CitaCalendario> = {}): CitaCalendario {
    return {
      id: 'c1',
      profesionalId: 'e1',
      clienteId: 'p1',
      clienteNombre: 'Marta Demo',
      tipo: 'asesoria',
      motivo: 'Primera asesoría',
      inicio: '2026-12-07T15:00:00.000Z',
      fin: '2026-12-07T16:00:00.000Z',
      estado: 'confirmada_local',
      llegadaEn: null,
      atencionCerradaEn: null,
      confirmadaVia: 'panel',
      confirmoClienteEn: null,
      ...parcial,
    };
  }

  function crear(valor: CitaCalendario, entradas: { modo?: 'dia' | 'semana'; ahora?: Date } = {}) {
    const fixture = TestBed.createComponent(BloqueCitaComponent);
    fixture.componentRef.setInput('cita', valor);
    fixture.componentRef.setInput('ahora', entradas.ahora ?? ANTES);
    if (entradas.modo) fixture.componentRef.setInput('modo', entradas.modo);
    fixture.detectChanges();
    const boton = (fixture.nativeElement as HTMLElement).querySelector('button') as HTMLButtonElement;
    return { fixture, boton };
  }

  it('sin nombre del cliente (sin cliente:leer sobre ella) pinta «Cliente», también en la ayuda', () => {
    const { boton } = crear(cita({ clienteNombre: null }));
    expect(boton.querySelector('.bloque__cliente')?.textContent?.trim()).toBe('Cliente');
    expect(boton.getAttribute('aria-label')).toContain(', Cliente,');
    expect(boton.textContent).not.toContain('null');
  });

  it('lleva la clase de su tipo', () => {
    expect(crear(cita()).boton.classList).toContain('bloque--asesoria');
    expect(crear(cita({ tipo: 'servicio' })).boton.classList).toContain('bloque--servicio');
    expect(crear(cita({ tipo: 'control' })).boton.classList).toContain('bloque--control');
  });

  it('una cita por confirmar va con borde punteado y su etiqueta', () => {
    const { boton } = crear(cita({ estado: 'propuesta' }));
    expect(boton.classList).toContain('bloque--por_confirmar');
    expect(getComputedStyle(boton).borderTopStyle).toBe('dashed');
    expect(boton.querySelector('.bloque__etiqueta')?.textContent?.trim()).toBe('Por confirmar');
  });

  it('una cita sin llegar va con borde y etiqueta en rojo', () => {
    const { boton } = crear(cita({ estado: 'confirmada_local' }), { ahora: TARDE });
    expect(boton.classList).toContain('bloque--sin_llegar');
    expect(getComputedStyle(boton).borderTopColor).toBe('rgb(142, 84, 0)');
    const etiqueta = boton.querySelector('.bloque__etiqueta') as HTMLElement;
    expect(etiqueta.textContent?.trim()).toBe('Sin llegar');
    expect(getComputedStyle(etiqueta).color).toBe('rgb(142, 84, 0)');
  });

  it('con 30 minutos o menos todo va en una sola línea; con más, en tres', () => {
    const corta = crear(cita({ fin: '2026-12-07T15:30:00.000Z' })).boton;
    expect(corta.classList).toContain('bloque--corta');
    expect(corta.querySelectorAll('.bloque__renglon').length).toBe(1);
    expect(corta.textContent).toContain('10:00–10:30');
    expect(corta.textContent).toContain('Marta Demo');
    expect(corta.textContent).toContain('Asesoría');

    const larga = crear(cita()).boton;
    expect(larga.classList).not.toContain('bloque--corta');
    expect(larga.querySelectorAll('.bloque__renglon').length).toBe(3);
  });

  it('se anuncia con hora, cliente, tipo y estado, y al pulsarlo pide abrir la cita', () => {
    const valor = cita();
    const { fixture, boton } = crear(valor);
    expect(boton.getAttribute('aria-label')).toBe('10:00–11:00, Marta Demo, Asesoría, Confirmada');
    const abiertas: CitaCalendario[] = [];
    fixture.componentInstance.abrir.subscribe(c => abiertas.push(c));
    boton.click();
    expect(abiertas).toEqual([valor]);
  });

  it('en la vista Semana lleva solo el punto, sin etiqueta, y el detalle en la ayuda', () => {
    const { fixture, boton } = crear(cita({ estado: 'propuesta' }), { modo: 'semana' });
    expect(boton.querySelector('.bloque__punto')).not.toBeNull();
    expect(boton.querySelector('.bloque__etiqueta')).toBeNull();
    const ayuda = fixture.debugElement.query(By.directive(MatTooltip)).injector.get(MatTooltip);
    expect(ayuda.disabled).toBeFalse();
    expect(ayuda.message).toBe('10:00–11:00 · Marta Demo · Asesoría · Por confirmar · Primera asesoría');
  });

  it('en la vista Día también lleva la ayuda al pasar el ratón: con varias columnas el nombre puede no caber', () => {
    const { fixture } = crear(cita());
    const ayuda = fixture.debugElement.query(By.directive(MatTooltip)).injector.get(MatTooltip);
    expect(ayuda.disabled).toBeFalse();
    expect(ayuda.message).toContain('Marta Demo');
  });

  it('una cita de otra asesora dice de quién es en vez de «Cliente»', () => {
    const { boton } = crear(cita({ clienteNombre: null, sinNombre: 'otra_persona' }));
    expect(boton.textContent).toContain('Cliente de otra asesora');
    const sinPermiso = crear(cita({ clienteNombre: null, sinNombre: 'sin_permiso' })).boton;
    expect(sinPermiso.textContent).toContain('Cliente');
    expect(sinPermiso.textContent).not.toContain('otra asesora');
  });

  it('una atendida va atenuada y con check; en atención lleva el punto verde', () => {
    const atendida = crear(cita({ estado: 'asistio', llegadaEn: '2026-12-07T14:55:00Z', atencionCerradaEn: '2026-12-07T16:00:00Z' })).boton;
    expect(atendida.classList).toContain('bloque--atendida');
    expect(atendida.querySelector('.bloque__check')).not.toBeNull();
    expect(Number(getComputedStyle(atendida).opacity)).toBeCloseTo(0.6, 2);

    const enAtencion = crear(cita({ estado: 'asistio', llegadaEn: '2026-12-07T14:55:00Z' })).boton;
    expect(enAtencion.classList).toContain('bloque--en_atencion');
    expect(enAtencion.querySelector('.bloque__activo')).not.toBeNull();
  });
});
