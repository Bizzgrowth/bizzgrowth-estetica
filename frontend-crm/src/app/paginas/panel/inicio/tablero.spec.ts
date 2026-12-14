import type { CitaVista, FilaPanelLeads, PanelLeadsVista } from '@bizzgrowth-crm/contratos';
import {
  citasPorEstado,
  filasCarga,
  leadsUrgentes,
  nombreDePila,
  proporcion,
  totalUrgentes,
  tramosTemperatura,
} from './tablero';

function fila(parcial: Partial<FilaPanelLeads>): FilaPanelLeads {
  return {
    leadId: 'l',
    nombre: 'Lead',
    canal: 'whatsapp',
    estado: 'nuevo',
    nivel: 'tibio',
    score: 50,
    sla: 'a_tiempo',
    grupo: 'a_tiempo',
    porcentajeSla: 10,
    slaVenceEn: null,
    primeraRespuestaEn: null,
    creadoEn: '2026-11-14T13:00:00Z',
    minutosDesdeCreacion: 30,
    diasDesdeCreacion: 0,
    ultimoContactoEn: null,
    diasDesdeUltimoContacto: null,
    asesora: null,
    esDemo: true,
    ...parcial,
  };
}

function panel(items: FilaPanelLeads[]): PanelLeadsVista {
  return {
    generadoEn: '2026-11-14T14:00:00Z',
    slaMinutos: 30,
    alcance: 'todo',
    filtros: { asesora: null, equipo: null },
    matriz: {
      caliente: { vencido: 2, por_vencer: 1, a_tiempo: 0 },
      tibio: { vencido: 1, por_vencer: 0, a_tiempo: 3 },
      frio: { vencido: 0, por_vencer: 0, a_tiempo: 3 },
    },
    porTemperatura: [
      { nivel: 'caliente', total: 3, diasPromedio: 1, diasMaximo: 2, sinContacto: 0 },
      { nivel: 'tibio', total: 4, diasPromedio: 1, diasMaximo: 2, sinContacto: 0 },
      { nivel: 'frio', total: 3, diasPromedio: 1, diasMaximo: 2, sinContacto: 0 },
    ],
    carga: [],
    items,
    total: items.length,
    truncado: false,
    opciones: { asesoras: [], equipos: [] },
  };
}

/**
 * Los bloques del Dashboard que no salen de `GET /api/panel/metricas` solo
 * agrupan lo que devuelve su API: ningún número sale de otro sitio y una lista
 * vacía da ceros, no un error.
 */
describe('Dashboard · cuentas de los bloques que se quedan', () => {
  it('pinta las temperaturas en el orden del pipeline con el ancho sobre la mayor', () => {
    const tramos = tramosTemperatura(panel([]));
    expect(tramos.map(t => t.clave)).toEqual(['caliente', 'tibio', 'frio']);
    expect(tramos[1]?.ancho).toBe(100);
    expect(tramos[0]?.ancho).toBe(75);
  });

  it('los urgentes son los vencidos y por vencer, en el orden que da la API', () => {
    const datos = panel([
      fila({ leadId: 'a', grupo: 'vencido' }),
      fila({ leadId: 'b', grupo: 'por_vencer' }),
      fila({ leadId: 'c', grupo: 'a_tiempo' }),
    ]);
    expect(leadsUrgentes(datos).map(f => f.leadId)).toEqual(['a', 'b']);
    expect(leadsUrgentes(datos, 1).map(f => f.leadId)).toEqual(['a']);
    // el total sale de la matriz (todas las filas), no de las que llegaron: 2 + 1 + 1 de la matriz de `panel()`.
    expect(totalUrgentes(datos)).toBe(4);
  });

  it('ordena la carga por vencidos y nombra «Sin asignar» a lo que no tiene asesora', () => {
    const filas = filasCarga([
      { asesora: { id: '1', nombre: 'Ana' }, total: 5, vencidos: 0, porVencer: 1, calientes: 2 },
      { asesora: null, total: 2, vencidos: 2, porVencer: 0, calientes: 0 },
    ]);
    expect(filas.map(f => f.nombre)).toEqual(['Sin asignar', 'Ana']);
    expect(filas[0]?.sinAsignar).toBeTrue();
    expect(filas[1]?.ancho).toBe(100);
  });

  it('cuenta las citas por estado sin mostrar los estados vacíos', () => {
    const cita = (estado: CitaVista['estado']) => ({ estado }) as CitaVista;
    const conteo = citasPorEstado([cita('propuesta'), cita('confirmada_local'), cita('confirmada_local')]);
    expect(conteo.map(c => [c.etiqueta, c.total])).toEqual([
      ['Por confirmar', 1],
      ['Confirmada', 2],
    ]);
  });

  it('no divide por cero', () => {
    expect(proporcion(3, 0)).toBe(0);
    expect(proporcion(0, 10)).toBe(0);
    expect(proporcion(5, 10)).toBe(50);
  });

  it('saluda por el nombre corto o por el primer nombre sin tratamiento', () => {
    expect(nombreDePila({ nombreCompleto: 'Sra. Valeria Ruiz', nombreCorto: null })).toBe('Valeria');
    expect(nombreDePila({ nombreCompleto: 'Sra. Valeria Ruiz', nombreCorto: 'Anita' })).toBe('Anita');
    expect(nombreDePila(null)).toBe('');
  });
});
