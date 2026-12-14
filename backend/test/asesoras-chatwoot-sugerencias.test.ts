import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sugerirVinculos } from '../src/modulos/pipeline-asesoras/asesoras-chatwoot';

/**
 * F5: «Asesoras en Chatwoot» propone el usuario de Chatwoot de cada persona del CRM sin vincular, para
 * vincularla con un clic. Lo que se fija: primero el mismo correo; si no, el mismo nombre (sin tildes ni mayúsculas) y
 * solo si es uno; nunca un usuario de Chatwoot ya vinculado ni uno que reclaman dos personas.
 */
const usuario = (usuarioId: string, nombre: string, correo: string | null, chatwootUserId: number | null = null) => ({ usuarioId, nombre, correo, chatwootUserId });
const agente = (id: number, nombre: string, correo: string | null) => ({ id, nombre, correo });

describe('asesoras en Chatwoot · sugerencias de vínculo', () => {
  it('por correo, aunque el nombre no coincida', () => {
    const r = sugerirVinculos([usuario('u1', 'Ana Pérez [EJEMPLO]', 'ANA@ejemplo.invalid')], [agente(7, 'Anita', 'ana@ejemplo.invalid')]);
    assert.equal(r.get('u1'), 7);
  });

  it('por nombre sin tildes ni mayúsculas, solo si hay uno', () => {
    const r = sugerirVinculos(
      [usuario('u1', 'María  López [EJEMPLO]', null), usuario('u2', 'Laura Gómez [EJEMPLO]', null)],
      [agente(3, 'maria lopez [ejemplo]', null), agente(4, 'Laura Gomez [EJEMPLO]', null), agente(5, 'laura gómez [ejemplo]', null)],
    );
    assert.equal(r.get('u1'), 3);
    assert.equal(r.has('u2'), false, 'dos usuarios de Chatwoot con ese nombre: se elige a mano');
  });

  it('no propone un usuario de Chatwoot ya vinculado ni a quien ya tiene vínculo', () => {
    const r = sugerirVinculos(
      [usuario('u1', 'Sara [EJEMPLO]', 'sara@ejemplo.invalid', 9), usuario('u2', 'Sara [EJEMPLO]', 'otra@ejemplo.invalid')],
      [agente(9, 'Sara [EJEMPLO]', 'sara@ejemplo.invalid')],
    );
    assert.equal(r.size, 0);
  });

  it('el mismo usuario de Chatwoot para dos personas: a ninguna', () => {
    const r = sugerirVinculos(
      [usuario('u1', 'Eva [EJEMPLO]', 'eva@ejemplo.invalid'), usuario('u2', 'Eva [EJEMPLO]', null)],
      [agente(2, 'Eva [EJEMPLO]', 'eva@ejemplo.invalid')],
    );
    assert.equal(r.size, 0);
  });
});
