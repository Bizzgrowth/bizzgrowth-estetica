import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { CalendarioAgenda, CitaCalendario, CodigoPermiso, ProfesionalCalendario, ResumenAgenda } from '@bizzgrowth-crm/contratos';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { sumarDias } from '../../../core/shared/utilidades/formato';
import { AgendaComponent, CLAVE_OCULTOS, CLAVE_VISTA, VISTAS } from './agenda.component';
import { rangoSemana } from './calendario/geometria';
import { diasDelMes, rangoAno, rangoMes, sumarMeses } from './calendario/mes-agenda.component';
import { PanelCitaComponent } from './calendario/panel-cita.component';
import { CrearCitaComponent } from './crear-cita.component';

/**
 * Agenda en calendario: selector desplegable de profesionales
 * («Todos» por defecto) que muestra u oculta columnas, resumen en pastillas,
 * vistas Día, Semana (un profesional, la semana entera, flechas de 7 días) y
 * Lista, la vista recordada, y el clic en una cita que abre el panel lateral.
 * Datos inventados ([EJEMPLO]).
 */

const MINUTO = 60_000;

function cita(id: string, profesionalId: string, estado: CitaCalendario['estado'], minutosDesdeAhora: number): CitaCalendario {
  const inicio = new Date(Date.now() + minutosDesdeAhora * MINUTO);
  return {
    id,
    profesionalId,
    clienteId: `p-${id}`,
    clienteNombre: `Cliente ${id} [EJEMPLO]`,
    tipo: 'asesoria',
    motivo: 'Asesoría [EJEMPLO]',
    inicio: inicio.toISOString(),
    fin: new Date(inicio.getTime() + 30 * MINUTO).toISOString(),
    estado,
    llegadaEn: null,
    atencionCerradaEn: null,
    confirmadaVia: null,
    confirmoClienteEn: null,
  };
}

function profesional(id: string, nombre: string, citas: CitaCalendario[]): ProfesionalCalendario {
  return {
    id,
    nombre,
    especialidades: [],
    foto: null,
    color: '#2c4b86',
    iniciales: nombre.slice(0, 2).toUpperCase(),
    intervaloMinutos: 30,
    franjas: [0, 1, 2, 3, 4, 5, 6].map(diaSemana => ({ diaSemana, horaInicio: '07:00', horaFin: '19:00' })),
    bloqueos: [],
    citas,
  };
}

/**
 * Dos profesionales. Uno: una por confirmar a futuro, una confirmada que
 * empezó hace 30 min sin llegada (sin llegar) y una en atención. Dos: una
 * cancelada (no cuenta) y una por confirmar que empezó hace 30 min (sin
 * llegar). Total 4, por confirmar 1, sin llegar 2.
 */
function calendarioDeEjemplo(): CalendarioAgenda {
  const hoy = new Date().toISOString().slice(0, 10);
  const enAtencion = { ...cita('c-3', 'e-1', 'asistio', -10), llegadaEn: new Date().toISOString() };
  return {
    desde: hoy,
    hasta: hoy,
    horario: { inicio: '07:00', fin: '19:00' },
    profesionales: [
      profesional('e-1', 'Uno [EJEMPLO]', [cita('c-1', 'e-1', 'propuesta', 120), cita('c-2', 'e-1', 'confirmada_local', -30), enAtencion]),
      profesional('e-2', 'Dos [EJEMPLO]', [cita('c-4', 'e-2', 'cancelada', 60), cita('c-5', 'e-2', 'propuesta', -30)]),
    ],
    bloqueosNegocio: [],
    reservasIa: [],
  };
}

/** Resumen de Mes y Año: todos los días del rango, 2 citas cada uno (sin clientes). */
function resumenDeEjemplo(desde: string, hasta: string): ResumenAgenda {
  const dias: ResumenAgenda['dias'] = [];
  for (let fecha = desde; fecha <= hasta; fecha = sumarDias(fecha, 1)) dias.push({ fecha, citas: 2, festivo: false });
  return { desde, hasta, dias };
}

describe('AgendaComponent · calendario', () => {
  let fixture: ComponentFixture<AgendaComponent>;
  let dialogo: { open: jasmine.Spy };
  let pedirCalendario: jasmine.Spy;
  let pedirResumen: jasmine.Spy;

  async function montar(): Promise<void> {
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(undefined) }) };
    pedirCalendario = jasmine.createSpy('calendario').and.callFake(() => of(calendarioDeEjemplo()));
    pedirResumen = jasmine.createSpy('resumen').and.callFake((desde: string, hasta: string) => of(resumenDeEjemplo(desde, hasta)));
    const permisos: CodigoPermiso[] = ['cita:leer'];
    await TestBed.configureTestingModule({
      imports: [AgendaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: AgendaService, useValue: { calendario: pedirCalendario, resumen: pedirResumen } },
        { provide: ClientesService, useValue: { obtener: jasmine.createSpy('obtener') } },
        // `usuario`, `cuentaActiva` y `cuentaId` los lee la caché de datos (va por usuario y cuenta).
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
      ],
    })
      // El componente importa MatDialogModule: se sustituye en todos los inyectores.
      .overrideProvider(MatDialog, { useValue: dialogo })
      .compileComponents();
    fixture = TestBed.createComponent(AgendaComponent);
    await estabilizar();
  }

  async function estabilizar(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    try {
      localStorage.removeItem(CLAVE_OCULTOS);
      localStorage.removeItem(CLAVE_VISTA);
    } catch {
      // Sin almacenamiento: las pruebas siguen igual.
    }
  });

  const raiz = () => fixture.nativeElement as HTMLElement;
  const uno = <T extends HTMLElement = HTMLElement>(selector: string) => raiz().querySelector<T>(selector);
  /** El panel del desplegable vive en la capa de Material, fuera del componente. */
  const enCapa = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const textoSelector = () => uno('[data-texto-selector]')?.textContent?.trim();
  const pastilla = (cual: string) => uno(`[data-pastilla="${cual}"]`)?.textContent?.replace(/\s+/g, ' ').trim();

  describe('selector de profesionales', () => {
    it('arranca en «Todos»; una casilla oculta su columna y otra vez la muestra; se recuerda (solo ids)', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      expect(textoSelector()).toBe('Todos los profesionales');
      const columnasConTodos = agenda.columnas().length;

      uno<HTMLButtonElement>('[data-selector-profesionales]')!.click();
      fixture.detectChanges();
      expect(enCapa('[data-panel-profesionales]')).not.toBeNull();
      expect(enCapa<HTMLInputElement>('[data-opcion-todos]')!.checked).toBeTrue();

      enCapa<HTMLInputElement>('[data-opcion="e-2"]')!.click();
      fixture.detectChanges();
      expect(agenda.visibles().has('e-2')).toBeFalse();
      expect(agenda.columnas().length).toBe(columnasConTodos - 1);
      expect(textoSelector()).toBe('Uno [EJEMPLO]');
      expect(JSON.parse(localStorage.getItem(CLAVE_OCULTOS) ?? '[]')).toEqual(['e-2']);

      enCapa<HTMLInputElement>('[data-opcion="e-2"]')!.click();
      fixture.detectChanges();
      expect(agenda.visibles().has('e-2')).toBeTrue();
      expect(agenda.columnas().length).toBe(columnasConTodos);
    });

    it('«Todos» oculta y vuelve a mostrar todas las columnas', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      agenda.alternarTodos();
      fixture.detectChanges();
      expect(agenda.visibles().size).toBe(0);
      expect(textoSelector()).toBe('Ningún profesional');
      expect(uno('[data-sin-columnas]')).not.toBeNull();
      agenda.alternarTodos();
      fixture.detectChanges();
      expect(agenda.visibles().size).toBe(2);
      expect(textoSelector()).toBe('Todos los profesionales');
    });
  });

  it('Día: las pastillas cuentan total, por confirmar y sin llegar (sin las canceladas)', async () => {
    await montar();
    expect(pastilla('total')).toBe('4 citas');
    expect(pastilla('por-confirmar')).toBe('1 por confirmar');
    expect(pastilla('sin-llegar')).toBe('2 sin llegar');
    fixture.componentInstance.alternar('e-2');
    fixture.detectChanges();
    expect(pastilla('total')).toBe('3 citas');
    expect(pastilla('sin-llegar')).toBe('1 sin llegar');
  });

  it('Día: las flechas mueven un día y «Hoy» vuelve', async () => {
    await montar();
    const agenda = fixture.componentInstance;
    const hoy = agenda.fecha();
    expect(uno<HTMLButtonElement>('[data-hoy]')!.disabled).toBeTrue();
    uno<HTMLButtonElement>('[data-siguiente]')!.click();
    fixture.detectChanges();
    expect(agenda.fecha()).toBe(sumarDias(hoy, 1));
    uno<HTMLButtonElement>('[data-hoy]')!.click();
    expect(agenda.fecha()).toBe(hoy);
  });

  describe('Semana', () => {
    it('pide la semana, muestra un solo profesional y las flechas mueven 7 días', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      const hoy = agenda.fecha();
      uno<HTMLButtonElement>('[data-vista="semana"]')!.click();
      await estabilizar();

      const { desde, hasta } = rangoSemana(hoy);
      expect(pedirCalendario).toHaveBeenCalledWith(desde, hasta);
      expect(uno('[data-vista="semana"]')!.getAttribute('aria-pressed')).toBe('true');
      expect(agenda.profesionalSemana()?.id).toBe('e-1');
      expect(textoSelector()).toBe('Uno [EJEMPLO]');

      uno<HTMLButtonElement>('[data-siguiente]')!.click();
      expect(agenda.fecha()).toBe(sumarDias(hoy, 7));
      uno<HTMLButtonElement>('[data-anterior]')!.click();
      expect(agenda.fecha()).toBe(hoy);
    });

    it('con varios elegidos toma el primero visible; el selector es de selección única, sin «Todos»', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      agenda.alternar('e-1');
      agenda.cambiarVista('semana');
      await estabilizar();
      expect(agenda.profesionalSemana()?.id).toBe('e-2');

      uno<HTMLButtonElement>('[data-selector-profesionales]')!.click();
      fixture.detectChanges();
      expect(enCapa('[data-opcion-todos]')).toBeNull();
      expect(enCapa<HTMLInputElement>('[data-opcion="e-1"]')!.type).toBe('radio');
      enCapa<HTMLInputElement>('[data-opcion="e-1"]')!.click();
      fixture.detectChanges();
      expect(agenda.profesionalSemana()?.id).toBe('e-1');
    });

    it('en Semana no aparece la pastilla «sin llegar»', async () => {
      await montar();
      fixture.componentInstance.cambiarVista('semana');
      await estabilizar();
      expect(uno('[data-pastilla="total"]')).not.toBeNull();
      expect(uno('[data-pastilla="por-confirmar"]')).not.toBeNull();
      expect(uno('[data-pastilla="sin-llegar"]')).toBeNull();
    });
  });

  describe('Lista', () => {
    it('muestra la lista de la semana y un clic en una cita abre el panel', async () => {
      await montar();
      fixture.componentInstance.cambiarVista('lista');
      await estabilizar();
      const lista = fixture.debugElement.query(By.css('app-lista-agenda'));
      expect(lista).not.toBeNull();
      expect(raiz().querySelector('app-rejilla-agenda')).toBeNull();

      const elegida = calendarioDeEjemplo().profesionales[0]!.citas[0]!;
      lista.triggerEventHandler('abrirCita', elegida);
      const [componente, config] = dialogo.open.calls.mostRecent().args;
      expect(componente).toBe(PanelCitaComponent);
      expect(config.data.cita.id).toBe('c-1');
    });
  });

  it('la vista elegida se recuerda en el navegador', async () => {
    await montar();
    fixture.componentInstance.cambiarVista('lista');
    expect(localStorage.getItem(CLAVE_VISTA)).toBe('lista');
    fixture.destroy();
    fixture = TestBed.createComponent(AgendaComponent);
    await estabilizar();
    expect(fixture.componentInstance.vista()).toBe('lista');
  });

  describe('Mes y Año', () => {
    it('los botones de vista van en orden: Día · Semana · Mes · Año · Lista', async () => {
      await montar();
      const botones = [...raiz().querySelectorAll<HTMLButtonElement>('[data-vista]')];
      expect(botones.map(b => b.dataset['vista'])).toEqual([...VISTAS]);
      expect(botones.map(b => b.textContent?.trim())).toEqual(['Día', 'Semana', 'Mes', 'Año', 'Lista']);
    });

    it('Día, Semana y Lista no piden el resumen', async () => {
      await montar();
      fixture.componentInstance.cambiarVista('semana');
      await estabilizar();
      fixture.componentInstance.cambiarVista('lista');
      await estabilizar();
      expect(pedirResumen).not.toHaveBeenCalled();
    });

    it('Mes pide el resumen una sola vez (las 6 semanas visibles, todos) y no pide calendario', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      const hoy = agenda.fecha();
      const llamadasCalendario = pedirCalendario.calls.count();
      uno<HTMLButtonElement>('[data-vista="mes"]')!.click();
      await estabilizar();

      const { desde, hasta } = rangoMes(hoy);
      expect(pedirResumen).toHaveBeenCalledOnceWith(desde, hasta, null);
      expect(pedirCalendario.calls.count()).toBe(llamadasCalendario);
      expect(uno('app-mes-agenda')).not.toBeNull();
      expect(uno('app-rejilla-agenda')).toBeNull();
      expect(uno('[data-vista="mes"]')!.getAttribute('aria-pressed')).toBe('true');
      // El total es solo del mes (2 citas por día en el ejemplo), sin «por confirmar».
      const [anio, mes] = hoy.split('-').map(Number);
      expect(pastilla('total')).toBe(`${diasDelMes(anio!, mes!) * 2} citas`);
      expect(uno('[data-pastilla="por-confirmar"]')).toBeNull();
      // Solo para ver: sin «Agendar cita».
      expect(uno('[data-agendar-cita]')).toBeNull();
      expect(textoSelector()).toBe('Todos los profesionales');
    });

    it('Mes con un profesional elegido pide solo el suyo; el selector es único con «Todos»', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      const { desde, hasta } = rangoMes(agenda.fecha());
      agenda.cambiarVista('mes');
      await estabilizar();

      uno<HTMLButtonElement>('[data-selector-profesionales]')!.click();
      fixture.detectChanges();
      expect(enCapa<HTMLInputElement>('[data-opcion-todos]')!.type).toBe('radio');
      expect(enCapa<HTMLInputElement>('[data-opcion-todos]')!.checked).toBeTrue();
      enCapa<HTMLInputElement>('[data-opcion="e-2"]')!.click();
      await estabilizar();

      expect(pedirResumen).toHaveBeenCalledWith(desde, hasta, 'e-2');
      expect(textoSelector()).toBe('Dos [EJEMPLO]');
    });

    it('al entrar a Mes con un solo profesional visible en Día, el filtro lo conserva', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      agenda.alternar('e-1');
      agenda.cambiarVista('mes');
      await estabilizar();
      const { desde, hasta } = rangoMes(agenda.fecha());
      expect(pedirResumen).toHaveBeenCalledOnceWith(desde, hasta, 'e-2');
    });

    it('Año pide el resumen una sola vez, del 1-ene al ', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      uno<HTMLButtonElement>('[data-vista="ano"]')!.click();
      await estabilizar();
      const { desde, hasta } = rangoAno(Number(agenda.fecha().slice(0, 4)));
      expect(pedirResumen).toHaveBeenCalledOnceWith(desde, hasta, null);
      expect(uno('app-ano-agenda')).not.toBeNull();
      expect(uno('app-mes-agenda')).toBeNull();
    });

    it('las flechas mueven un mes en Mes y un año en Año; «Hoy» vuelve', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      const hoy = agenda.fecha();
      agenda.cambiarVista('mes');
      await estabilizar();
      expect(uno<HTMLButtonElement>('[data-hoy]')!.disabled).toBeTrue();
      expect(uno('[data-siguiente]')!.getAttribute('aria-label')).toBe('Mes siguiente');
      uno<HTMLButtonElement>('[data-siguiente]')!.click();
      await estabilizar();
      expect(agenda.fecha()).toBe(sumarMeses(hoy, 1));
      const siguiente = rangoMes(sumarMeses(hoy, 1));
      expect(pedirResumen).toHaveBeenCalledWith(siguiente.desde, siguiente.hasta, null);
      uno<HTMLButtonElement>('[data-hoy]')!.click();
      expect(agenda.fecha()).toBe(hoy);

      agenda.cambiarVista('ano');
      await estabilizar();
      expect(uno('[data-anterior]')!.getAttribute('aria-label')).toBe('Año anterior');
      uno<HTMLButtonElement>('[data-anterior]')!.click();
      await estabilizar();
      expect(agenda.fecha()).toBe(sumarMeses(hoy, -12));
      const anterior = rangoAno(Number(hoy.slice(0, 4)) - 1);
      expect(pedirResumen).toHaveBeenCalledWith(anterior.desde, anterior.hasta, null);
    });

    it('un clic en un día de Mes abre la vista Día de esa fecha', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      agenda.cambiarVista('mes');
      await estabilizar();
      const elegido = sumarDias(agenda.fecha(), 3);
      fixture.debugElement.query(By.css('app-mes-agenda')).triggerEventHandler('elegirDia', elegido);
      await estabilizar();
      expect(agenda.vista()).toBe('dia');
      expect(agenda.fecha()).toBe(elegido);
      expect(pedirCalendario).toHaveBeenCalledWith(elegido, elegido);
      expect(uno('app-rejilla-agenda')).not.toBeNull();
    });

    it('un clic en un mes de Año abre la vista Mes de ese mes', async () => {
      await montar();
      const agenda = fixture.componentInstance;
      const hoy = agenda.fecha();
      agenda.cambiarVista('ano');
      await estabilizar();
      // Un mes del mismo año que no es el actual: queda elegido su día 1.
      const otroMes = `${hoy.slice(0, 4)}-${hoy.slice(5, 7) === '01' ? '02' : '01'}`;
      fixture.debugElement.query(By.css('app-ano-agenda')).triggerEventHandler('elegirMes', otroMes);
      await estabilizar();
      expect(agenda.vista()).toBe('mes');
      expect(agenda.fecha()).toBe(`${otroMes}-01`);
      const { desde, hasta } = rangoMes(`${otroMes}-01`);
      expect(pedirResumen).toHaveBeenCalledWith(desde, hasta, null);
      expect(uno('app-mes-agenda')).not.toBeNull();

      // El mes en curso deja elegido hoy.
      agenda.cambiarVista('ano');
      await estabilizar();
      fixture.debugElement.query(By.css('app-ano-agenda')).triggerEventHandler('elegirMes', hoy.slice(0, 7));
      expect(agenda.fecha()).toBe(hoy);
    });

    it('Mes y Año se recuerdan; un valor guardado que no es una vista cae en Día', async () => {
      await montar();
      fixture.componentInstance.cambiarVista('ano');
      expect(localStorage.getItem(CLAVE_VISTA)).toBe('ano');
      fixture.destroy();
      fixture = TestBed.createComponent(AgendaComponent);
      await estabilizar();
      expect(fixture.componentInstance.vista()).toBe('ano');

      fixture.destroy();
      localStorage.setItem(CLAVE_VISTA, 'trimestre');
      fixture = TestBed.createComponent(AgendaComponent);
      await estabilizar();
      expect(fixture.componentInstance.vista()).toBe('dia');
    });

    it('al entrar directo a Mes (vista recordada): un resumen y, solo para el selector, el calendario de hoy una vez', async () => {
      localStorage.setItem(CLAVE_VISTA, 'mes');
      await montar();
      const agenda = fixture.componentInstance;
      expect(agenda.vista()).toBe('mes');
      const { desde, hasta } = rangoMes(agenda.fecha());
      expect(pedirResumen).toHaveBeenCalledOnceWith(desde, hasta, null);
      expect(pedirCalendario).toHaveBeenCalledOnceWith(agenda.hoy(), agenda.hoy());
      expect(textoSelector()).toBe('Todos los profesionales');
    });
  });

  it('un clic en una cita de la rejilla abre su detalle en el panel lateral derecho', async () => {
    await montar();
    const elegida = calendarioDeEjemplo().profesionales[0]!.citas[0]!;
    fixture.debugElement.query(By.css('app-rejilla-agenda')).triggerEventHandler('abrirCita', elegida);
    const [componente, config] = dialogo.open.calls.mostRecent().args;
    expect(componente).toBe(PanelCitaComponent);
    expect(config.panelClass).toBe('crm-panel-lateral');
    expect(config.position).toEqual(jasmine.objectContaining({ right: '0' }));
    expect(config.data.profesional.id).toBe('e-1');
  });

  it('un hueco de la rejilla abre «Agendar cita» con el profesional y la hora puestos', async () => {
    await montar();
    const inicio = '2027-03-03T14:00:00.000Z';
    fixture.componentInstance.agendarEn({ profesionalId: 'e-2', fecha: '2027-03-03', inicio });
    const [componente, config] = dialogo.open.calls.mostRecent().args;
    expect(componente).toBe(CrearCitaComponent);
    expect(config.data.profesionalId).toBe('e-2');
    expect(config.data.inicio).toBe(inicio);
    expect(config.data.profesionales.length).toBe(2);
  });
});
