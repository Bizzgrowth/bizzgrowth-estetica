/**
 * Auditoría de diseño (filas 33-34; `senales.ts`, `casos-turno.ts`): la revocación de la autorización y las
 * solicitudes sobre los datos (protección de datos) se leían por regex, y frases que no son sobre sus datos quedaban registradas como
 * revocación o pasaban a una persona con «no te enviaremos mensajes comerciales». Variantes y negativos. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { revocaConsentimiento, revocaSinDuda, solicitudSobreDatos, soloOponePublicidad } from '../src/motor/senales';
import { correr, leido } from './apoyo-agenda';

describe('Auditoría (fila 34) · «no me manden audios» no es una solicitud sobre sus datos', () => {
  it('una preferencia de formato del chat: ni revoca ni pide nada sobre sus datos', () => {
    for (const t of [
      'no me manden audios',
      'No me manden audios, mejor escríbanme',
      'porfa no me envies notas de voz',
      'no me mandes mas audios que no los puedo escuchar',
      'dejen de mandarme stickers',
      'ya no me envien mensajes de voz',
      'no me manden links, díganme por aquí',
    ]) {
      assert.equal(revocaSinDuda(t), false, t);
      assert.equal(solicitudSobreDatos(t, 'aceptado'), false, t);
      assert.equal(revocaConsentimiento(t), false, t);
    }
  });

  it('lo que sí es sobre sus datos o el contacto sigue contando, también junto a la preferencia', () => {
    for (const t of ['no me vuelvan a escribir', 'no me manden mas mensajes', 'no me manden audios ni me vuelvan a escribir', 'dejen de escribirme', 'borren mis datos', 'eliminenme de su base de datos']) {
      assert.equal(solicitudSobreDatos(t, 'aceptado') || revocaSinDuda(t), true, t);
    }
    for (const t of ['no autorizo el servicio de mis datos', 'no quiero que usen mis datos', 'revoco mi autorizacion de datos']) assert.equal(revocaSinDuda(t), true, t);
  });

  it('en la conversación: no pasa a una persona ni dice «no te enviaremos mensajes comerciales»', async () => {
    const { salidas, m } = await correr([{ texto: 'hola, info del plan premium' }, { texto: 'no me manden audios porfa' }]);
    try {
      const s = salidas[1]!;
      assert.notEqual(s.estado, 'escalado', s.flags.join(','));
      assert.notEqual(s.motivo, 'solicitud_datos');
      assert.doesNotMatch(leido(s), /mensajes comerciales/);
      assert.equal(m.llamadas.filter((l) => l.metodo === 'crm.registrarConsentimiento').length, 0, 'no se registra ninguna revocación');
    } finally {
      await m.cerrar();
    }
  });
});

describe('Auditoría (fila 33) · oponerse a la publicidad no es revocar toda la autorización', () => {
  it('«no quiero que usen mis datos para publicidad»: oposición a la publicidad (la ve una persona), no revocación', () => {
    for (const t of ['No quiero que usen mis datos para publicidad, pero sí agendar', 'no autorizo que usen mis datos para promociones', 'no quiero que utilicen mis datos con fines comerciales', 'no deseo que usen mis datos para enviarme publicidad']) {
      assert.equal(revocaSinDuda(t), false, t);
      assert.equal(solicitudSobreDatos(t, 'aceptado'), true, t);
      assert.equal(soloOponePublicidad(t), true, t);
    }
    // Sin la finalidad, sí es la revocación inequívoca.
    assert.equal(revocaSinDuda('no quiero que usen mis datos'), true);
    assert.equal(revocaSinDuda('no quiero que usen mis datos para nada'), true);
  });

  it('en la conversación: no registra la revocación en el CRM', async () => {
    const { salidas, m } = await correr([{ texto: 'No quiero que usen mis datos para publicidad, pero sí agendar' }]);
    try {
      assert.ok(!salidas[0]!.flags.includes('consentimiento_revocado'), salidas[0]!.flags.join(','));
      assert.equal(m.llamadas.filter((l) => l.metodo === 'crm.registrarConsentimiento' && l.args[0] === 'rechazado').length, 0);
    } finally {
      await m.cerrar();
    }
  });
});
