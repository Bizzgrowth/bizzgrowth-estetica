import type { CodigoPermiso } from '@bizzgrowth-crm/contratos';
import { puedeEscribir } from './sesion.service';

/** un rol de solo lectura ve el módulo, pero ningún botón que escribe. */
describe('puedeEscribir', () => {
  const sesion = (permisos: CodigoPermiso[], soloLectura?: boolean) => ({
    puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
    ...(soloLectura === undefined ? {} : { soloLectura: () => soloLectura }),
  });

  it('con el permiso del módulo escribe; sin él, no', () => {
    expect(puedeEscribir(sesion(['cliente:leer'], false), 'cliente:leer')).toBeTrue();
    expect(puedeEscribir(sesion([], false), 'cliente:leer')).toBeFalse();
  });

  it('un rol de solo lectura no escribe aunque vea el módulo', () => {
    expect(puedeEscribir(sesion(['cliente:leer'], true), 'cliente:leer')).toBeFalse();
  });

  it('un doble de la sesión sin `soloLectura` se comporta como antes', () => {
    expect(puedeEscribir(sesion(['lead:leer']), 'lead:leer')).toBeTrue();
  });
});
