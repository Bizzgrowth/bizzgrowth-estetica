import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ROLES_DE_CUENTA, permisosDelRolDeCuenta, type RolDeCuenta } from '@bizzgrowth-crm/contratos';
import { MODULOS_PANEL } from '../../../core/shared/utilidades/modulos-panel';
import { SelectorRolCuentaComponent, resumenModulos } from './selector-rol-cuenta.component';

/**
 * El selector del rol de la cuenta: una opción por rol, una sola
 * elegida, y lo que trae cada rol en solo lectura, de `contratos`.
 */
describe('SelectorRolCuentaComponent', () => {
  let fixture: ComponentFixture<SelectorRolCuentaComponent>;
  let elegidos: string[];

  async function montar(roles: readonly RolDeCuenta[], elegido: string | null = null, bloqueado = false): Promise<void> {
    await TestBed.configureTestingModule({ imports: [SelectorRolCuentaComponent] }).compileComponents();
    fixture = TestBed.createComponent(SelectorRolCuentaComponent);
    fixture.componentRef.setInput('roles', roles);
    fixture.componentRef.setInput('elegido', elegido);
    fixture.componentRef.setInput('bloqueado', bloqueado);
    elegidos = [];
    fixture.componentInstance.elegir.subscribe(codigo => elegidos.push(codigo));
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  it('una opción por rol, en un grupo de opción única, sin casillas', async () => {
    await montar(ROLES_DE_CUENTA);
    expect(raiz().querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(raiz().querySelectorAll('input[type="radio"]').length).toBe(ROLES_DE_CUENTA.length);
    expect(raiz().querySelectorAll('input[type="checkbox"]').length).toBe(0);
  });

  it('cada tarjeta muestra los módulos que da su rol, los mismos que calcula contratos', async () => {
    await montar(ROLES_DE_CUENTA);
    for (const rol of ROLES_DE_CUENTA) {
      const tiene = new Set(permisosDelRolDeCuenta(rol));
      const modulos = MODULOS_PANEL.filter(modulo => tiene.has(modulo.permiso)).map(modulo => modulo.nombre);
      const texto = raiz().querySelector(`[data-rol-cuenta="${rol.codigo}"] [data-modulos]`)?.textContent?.trim();
      expect(texto).withContext(rol.nombre).toBe(`Módulos: ${resumenModulos(modulos)}`);
    }
  });

  it('elegir avisa con el código; bloqueado no deja elegir', async () => {
    await montar(ROLES_DE_CUENTA, 'ASESOR');
    expect(raiz().querySelector<HTMLInputElement>('[data-rol-cuenta="ASESOR"] input')?.checked).toBeTrue();
    raiz().querySelector<HTMLInputElement>('[data-rol-cuenta="IA"] input')?.click();
    expect(elegidos).toEqual(['IA']);
  });

  it('QA #17: lo que trae el rol se despliega solo en el elegido; sin elegir, una pista', async () => {
    await montar(ROLES_DE_CUENTA);
    expect(raiz().querySelector('[data-pista-rol]')).not.toBeNull();
    expect(raiz().querySelectorAll('.rol__detalle[aria-hidden="true"]').length).toBe(ROLES_DE_CUENTA.length);
    fixture.componentRef.setInput('elegido', 'ASESOR');
    fixture.detectChanges();
    expect(raiz().querySelector('[data-pista-rol]')).toBeNull();
    expect(raiz().querySelector('[data-rol-cuenta="ASESOR"] .rol__detalle')?.getAttribute('aria-hidden')).toBeNull();
    expect(raiz().querySelectorAll('.rol__detalle[aria-hidden="true"]').length).toBe(ROLES_DE_CUENTA.length - 1);
  });

  it('bloqueado: las opciones no responden', async () => {
    await montar(ROLES_DE_CUENTA.filter(rol => rol.codigo === 'SUPERVISOR'), 'SUPERVISOR', true);
    expect(raiz().querySelector<HTMLInputElement>('input')?.disabled).toBeTrue();
  });

  it('Auditoría dice que solo consulta y no ofrece acciones', async () => {
    await montar(ROLES_DE_CUENTA);
    const auditoria = raiz().querySelector('[data-rol-cuenta="AUDITORIA"]');
    expect(auditoria?.querySelector('[data-solo-lectura]')).not.toBeNull();
    expect(auditoria?.querySelector('[data-acciones]')).toBeNull();
    expect(raiz().querySelector('[data-rol-cuenta="ADMIN"] [data-solo-lectura]')).toBeNull();
  });

  it('el resumen de módulos: todos, todos menos pocos, o la lista', () => {
    const todos = MODULOS_PANEL.map(modulo => modulo.nombre);
    expect(resumenModulos(todos)).toBe('todos');
    expect(resumenModulos(todos.filter(nombre => nombre !== 'Cuentas'))).toBe('todos menos Cuentas');
    expect(resumenModulos(['Leads', 'Clientes'])).toBe('Leads, Clientes');
    expect(resumenModulos([])).toBe('ninguno');
  });
});
