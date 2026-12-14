// (caso de descripciones del catálogo): el prefijo de la IA trae qué es cada servicio según el
// negocio, para que el modelo no le atribuya al plan de revisión lo que hace el plan integral.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { leerIndiceCatalogo } from '../src/cerebro/contrato-catalogo';
import { textoCatalogo } from '../src/cerebro/hechos';

describe('catálogo con descripciones en el prefijo', () => {
  const crudo = {
    total: 3,
    servicios: [
      { nombre: 'Plan de revisión', categoria: 'Servicios premium', descripcion: 'Servicio sencillo que ajusta el alcance del plan para lograr un resultado más armónico.' },
      { nombre: 'Plan integral', categoria: 'Servicios premium', descripcion: 'Servicio que amplía el plan base con revisiones adicionales.' },
      { nombre: 'Plan extendido', categoria: 'Servicios premium', descripcion: null },
    ],
    noSeHace: [],
  };

  it('lee nombres y descripciones en el mismo orden', () => {
    const r = leerIndiceCatalogo(crudo)!;
    assert.deepEqual(r.servicios, ['Plan de revisión', 'Plan integral', 'Plan extendido']);
    assert.equal(r.descripciones?.[0]?.includes('alcance del plan'), true);
    assert.equal(r.descripciones?.[2], null);
  });

  it('el hecho dice qué es cada uno y prohíbe atribuirle a uno lo de otro', () => {
    const r = leerIndiceCatalogo(crudo)!;
    const t = textoCatalogo(r.servicios, r.descripciones);
    assert.match(t, /- Plan de revisión: Servicio sencillo que ajusta el alcance del plan/);
    assert.match(t, /- Plan integral: Servicio que amplía el plan base con revisiones adicionales/);
    assert.match(t, /- Plan extendido\n|- Plan extendido$/);
    assert.match(t, /nunca le atribuyas a uno lo que hace otro/);
  });

  it('un CRM viejo (solo nombres) sigue dando la lista de siempre', () => {
    const r = leerIndiceCatalogo({ servicios: ['Plan de revisión', 'Plan integral'] })!;
    assert.equal(r.descripciones, undefined);
    assert.equal(textoCatalogo(r.servicios, r.descripciones), 'Servicios del negocio (la ficha de cada uno, con buscar_servicio): Plan de revisión, Plan integral.');
  });
});
