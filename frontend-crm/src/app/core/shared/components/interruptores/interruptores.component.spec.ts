import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import type { InterruptorVista } from '@bizzgrowth-crm/contratos';
import { of } from 'rxjs';
import { NotificadorService } from '../../services/notificador.service';
import { InterruptoresComponent, InterruptoresService } from './interruptores.component';

const BASE: InterruptorVista = {
  clave: 'ficha_chatwoot',
  titulo: 'Ficha del CRM en Chatwoot',
  ayuda: 'La asesora ve la ficha en Chatwoot.',
  encendido: false,
  editable: true,
  origen: 'crm',
  motivo: null,
  confirmar: null,
  conInterruptor: true,
  parametros: [],
  cambiadoEn: null,
  cambiadoPor: null,
};

describe('InterruptoresComponent', () => {
  async function montar(lista: InterruptorVista[], respuestaDialogo = true) {
    const servicio = {
      dePantalla: jasmine.createSpy('dePantalla').and.returnValue(of(lista)),
      cambiar: jasmine.createSpy('cambiar').and.callFake((clave: string, cambio: { encendido?: boolean; parametros?: Record<string, number> }) =>
        of(lista.map(i => (i.clave === clave ? { ...i, encendido: cambio.encendido ?? i.encendido, cambiadoPor: 'Gerencia' } : i))),
      ),
    };
    const dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(respuestaDialogo) }) };
    await TestBed.configureTestingModule({
      imports: [InterruptoresComponent],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: servicio },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
      ],
    })
      .overrideProvider(MatDialog, { useValue: dialogo })
      .compileComponents();
    const fixture = TestBed.createComponent(InterruptoresComponent);
    fixture.componentRef.setInput('pantalla', 'etiquetas-chatwoot');
    fixture.detectChanges();
    return { fixture, servicio, dialogo, raiz: fixture.nativeElement as HTMLElement };
  }

  it('sin interruptores (sin permiso del módulo) no pinta nada', async () => {
    const { raiz, servicio } = await montar([]);
    expect(servicio.dePantalla).toHaveBeenCalledWith('etiquetas-chatwoot');
    expect(raiz.querySelector('[data-prueba="interruptores"]')).toBeNull();
  });

  it('encender lo que no toca a clientes guarda sin preguntar; apagar siempre pregunta y en rojo', async () => {
    const { fixture, servicio, dialogo } = await montar([BASE]);
    const c = fixture.componentInstance;
    c.cambiar(BASE, true);
    expect(dialogo.open).not.toHaveBeenCalled();
    expect(servicio.cambiar).toHaveBeenCalledWith('ficha_chatwoot', { encendido: true });
    c.cambiar({ ...BASE, encendido: true }, false);
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    const datos = dialogo.open.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.textoConfirmar).toBe('Apagar');
    expect(servicio.cambiar).toHaveBeenCalledWith('ficha_chatwoot', { encendido: false });
  });

  it('lo que toca a clientes pide confirmar al encender con su frase; cancelar deja el conmutador como estaba', async () => {
    const conConfirmar = { ...BASE, clave: 'llenar_con_ia', confirmar: { encender: 'Los mensajes se envían al proveedor de IA.', apagar: 'El botón desaparece.' } } as InterruptorVista;
    const { fixture, servicio, dialogo } = await montar([conConfirmar], false);
    const conmutador = { checked: true };
    fixture.componentInstance.cambiar(conConfirmar, true, conmutador);
    expect(dialogo.open.calls.mostRecent().args[1].data.mensaje).toContain('proveedor de IA');
    expect(servicio.cambiar).not.toHaveBeenCalled();
    expect(conmutador.checked).toBeFalse();
  });

  it('con el freno del servidor se ve apagado, sin poder cambiarlo, y dice por qué; los números se guardan aparte', async () => {
    const frenado = { ...BASE, editable: false, origen: 'freno', motivo: 'Apagado desde el servidor por seguridad.' } as InterruptorVista;
    const conMinutos = {
      ...BASE,
      clave: 'aviso_traspasos',
      parametros: [{ clave: 'minutos', titulo: 'Avisar a los', ayuda: 'Minutos.', tipo: 'numero', valor: 15, min: 1, max: 1440, unidad: 'minutos' }],
    } as InterruptorVista;
    const { fixture, servicio, raiz } = await montar([frenado, conMinutos]);
    const filas = raiz.querySelectorAll('[data-prueba="interruptor-panel"]');
    expect(filas[0]!.querySelector('[data-prueba="motivo"]')?.textContent).toContain('servidor');
    expect(filas[0]!.querySelector('button[role="switch"]')?.hasAttribute('disabled')).toBeTrue();
    const entrada = filas[1]!.querySelector('[data-prueba="parametro"]') as HTMLInputElement;
    entrada.value = '30';
    entrada.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (raiz.querySelector('[data-prueba="guardar-parametros"]') as HTMLButtonElement).click();
    expect(servicio.cambiar).toHaveBeenCalledWith('aviso_traspasos', { parametros: { minutos: 30 } });
  });

  it('lo que solo se ajusta no tiene conmutador; una lista se escribe una frase por línea', async () => {
    const bajas = {
      ...BASE,
      clave: 'bajas_campanas',
      conInterruptor: false,
      encendido: true,
      parametros: [{ clave: 'frases', titulo: 'Frases', ayuda: 'Una por línea.', tipo: 'lista', valor: ['no me escriban'], min: 0, max: 100, unidad: '' }],
    } as InterruptorVista;
    const { fixture, servicio, raiz } = await montar([bajas]);
    expect(raiz.querySelector('button[role="switch"]')).toBeNull();
    const area = raiz.querySelector('textarea[data-prueba="parametro"]') as HTMLTextAreaElement;
    expect(area.value).toBe('no me escriban');
    area.value = 'no me escriban\n\n  ya no más  ';
    area.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (raiz.querySelector('[data-prueba="guardar-parametros"]') as HTMLButtonElement).click();
    expect(servicio.cambiar).toHaveBeenCalledWith('bajas_campanas', { parametros: { frases: ['no me escriban', 'ya no más'] } });
  });
});
