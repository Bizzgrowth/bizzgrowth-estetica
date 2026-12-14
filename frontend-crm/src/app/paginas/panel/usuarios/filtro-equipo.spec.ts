import type { UsuarioVista } from '@bizzgrowth-crm/contratos';
import { estadosPresentes, filtrarEquipo, plano, rolesPresentes } from './filtro-equipo';

/** Filtros de «Equipo»: funciones puras sobre la lista de la API. */

const BASE: UsuarioVista = {
  id: 'u-1',
  nombreCompleto: 'Valentina Ríos',
  email: 'valentina@negocio.co',
  rol: 'user',
  cuentaId: 'c-1',
  estado: 'activo',
  permisos: [],
  rolNegocio: 'ASESOR',
};

const EQUIPO: UsuarioVista[] = [
  BASE,
  { ...BASE, id: 'u-2', nombreCompleto: 'Martín Peña', email: 'martin@negocio.co', estado: 'retirado' },
  { ...BASE, id: 'u-3', nombreCompleto: 'Dirección Negocio', email: 'direccion@negocio.co', rol: 'owner', cuentaId: null, rolNegocio: null },
  { ...BASE, id: 'u-4', nombreCompleto: 'Sofía Gil', email: 'sofia@negocio.co', rolNegocio: 'RECEPCION' },
];

const SIN_FILTRO = { busqueda: '', rol: '', estado: '' } as const;

describe('filtro-equipo', () => {
  it('plano quita tildes, mayúsculas y espacios de los extremos', () => {
    expect(plano('  Martín PEÑA ')).toBe('martin pena');
  });

  it('sin filtros devuelve la lista entera', () => {
    expect(filtrarEquipo(EQUIPO, SIN_FILTRO).length).toBe(4);
  });

  it('la búsqueda mira el nombre y el correo, sin tildes', () => {
    expect(filtrarEquipo(EQUIPO, { ...SIN_FILTRO, busqueda: 'martin' }).map(u => u.id)).toEqual(['u-2']);
    expect(filtrarEquipo(EQUIPO, { ...SIN_FILTRO, busqueda: 'DIRECCION@' }).map(u => u.id)).toEqual(['u-3']);
  });

  it('el rol es el de la cuenta y se combina con el estado y la búsqueda', () => {
    expect(filtrarEquipo(EQUIPO, { busqueda: '', rol: 'ASESOR', estado: 'activo' }).map(u => u.id)).toEqual(['u-1']);
    expect(filtrarEquipo(EQUIPO, { busqueda: '', rol: 'RECEPCION', estado: '' }).map(u => u.id)).toEqual(['u-4']);
    expect(filtrarEquipo(EQUIPO, { busqueda: 'valentina', rol: 'owner', estado: '' })).toEqual([]);
  });

  it('las opciones salen de la lista y en el orden del contrato', () => {
    expect(rolesPresentes(EQUIPO)).toEqual([
      { codigo: 'owner', nombre: 'Dirección' },
      { codigo: 'ASESOR', nombre: 'Asesor comercial' },
      { codigo: 'RECEPCION', nombre: 'Recepción' },
    ]);
    expect(rolesPresentes([{ ...BASE, rolNegocio: null }])).toEqual([{ codigo: 'sin-rol', nombre: 'Sin rol' }]);
    expect(estadosPresentes(EQUIPO)).toEqual(['activo', 'retirado']);
    expect(rolesPresentes([])).toEqual([]);
  });
});
