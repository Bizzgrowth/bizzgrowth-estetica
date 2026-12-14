import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CalendarioZona } from '../src/agenda/calendario';
import { GeneradorHuecos } from '../src/agenda/generador-huecos';
import { MaquinaCitas } from '../src/agenda/maquina-citas';
import { FabricaRol, TelefonoColombia, DocumentoColombia, ValidadorCliente } from '../../contratos/src/index';


describe('roles', () => {
  it('el owner acumula los permisos de admin y de user', () => {
    const codigosOwner = FabricaRol.desde('owner').codigos();
    const codigosAdmin = FabricaRol.desde('admin').codigos();
    const codigosUser = FabricaRol.desde('user').codigos();
    for (const codigo of codigosUser) assert.ok(codigosAdmin.includes(codigo));
    for (const codigo of codigosAdmin) assert.ok(codigosOwner.includes(codigo));
    assert.equal(FabricaRol.desde('user').puede('cuenta:crear'), false);
    assert.equal(FabricaRol.desde('admin').puede('cuenta:crear'), false);
    assert.equal(FabricaRol.desde('admin').puede('usuario:otorgar-owner'), false);
    assert.equal(FabricaRol.desde('owner').puede('cuenta:crear'), true);
    // Los precios son de quien administra «Servicios» (080; acción reservada).
    assert.equal(FabricaRol.desde('user').puede('servicio:administrar'), false);
    assert.equal(FabricaRol.desde('admin').puede('servicio:administrar'), true);
  });
});

describe('documento y teléfono', () => {
  it('normaliza celular colombiano y rechaza cédula con puntos', () => {
    assert.equal(TelefonoColombia.parse('300 111 2233')?.e164, '+573001112233');
    assert.equal(TelefonoColombia.parse('+57 3001112233')?.e164, '+573001112233');
    assert.equal(TelefonoColombia.parse('12345'), null);
    assert.equal(DocumentoColombia.parse('1000000001'), '1000000001');
    assert.equal(DocumentoColombia.parse('1.000.000.001'), null);
  });

  it('pasaporte (PA): letras y números de 5 a 20, sin espacios, en mayúscula; CC, CE y TI siguen solo con dígitos (decisión)', () => {
    assert.equal(DocumentoColombia.parse('ab123456', 'PA'), 'AB123456', 'se guarda en mayúscula');
    assert.equal(DocumentoColombia.parse(' X1234 ', 'PA'), 'X1234', '5, el mínimo; sin espacios en los bordes');
    assert.equal(DocumentoColombia.parse('A'.repeat(20), 'PA'), 'A'.repeat(20));
    assert.equal(DocumentoColombia.parse('A'.repeat(21), 'PA'), null);
    assert.equal(DocumentoColombia.parse('A123', 'PA'), null);
    assert.equal(DocumentoColombia.parse('AB 123456', 'PA'), null, 'sin espacios');
    assert.equal(DocumentoColombia.parse('AB-123456', 'PA'), null, 'sin signos');
    assert.equal(DocumentoColombia.parse('123456789', 'PA'), '123456789', 'un pasaporte solo de dígitos también vale');
    for (const tipo of ['CC', 'CE', 'TI'] as const) {
      assert.equal(DocumentoColombia.parse('AB123456', tipo), null, tipo);
      assert.equal(DocumentoColombia.parse('1000000001', tipo), '1000000001', tipo);
    }
    assert.equal(DocumentoColombia.parse('AB123456'), null, 'sin tipo, solo dígitos (búsqueda)');
    const pa = new ValidadorCliente().validar({ nombres: 'Ana', primerApellido: 'Ejemplo', telefono: '3001112233', tipoDocumento: 'PA', documento: 'ab123456' });
    assert.equal(pa.valor?.documento, 'AB123456');
    const cc = new ValidadorCliente().validar({ nombres: 'Ana', primerApellido: 'Ejemplo', telefono: '3001112233', tipoDocumento: 'CC', documento: 'AB123456' });
    assert.deepEqual(cc.detalles, [{ campo: 'documento', mensaje: 'Solo dígitos, entre 6 y 10, sin puntos ni espacios.' }]);
    const corto = new ValidadorCliente().validar({ nombres: 'Ana', primerApellido: 'Ejemplo', telefono: '3001112233', tipoDocumento: 'PA', documento: 'A1' });
    assert.deepEqual(corto.detalles, [{ campo: 'documento', mensaje: 'Pasaporte: letras y números, entre 5 y 20, sin espacios ni signos.' }]);
  });
});

describe('agenda', () => {
  it('arma las 9:00 del negocio en UTC y, con «llenar el día desde» las 9, no ofrece las 8 si hay hueco desde las 9', () => {
    const calendario = new CalendarioZona('America/Bogota');
    const nueve = calendario.armar(2026, 9, 21, 9, 0);
    assert.equal(nueve.toISOString(), '2026-09-21T14:00:00.000Z');
    const huecos = new GeneradorHuecos(calendario).generar({
      desde: '2026-09-21',
      hasta: '2026-09-21',
      duracionMinutos: 60,
      llenarDesde: '09:00',
      franjas: [
        { diaSemana: 1, horaInicio: '08:00', horaFin: '09:00' },
        { diaSemana: 1, horaInicio: '09:00', horaFin: '11:00' },
      ],
      ocupadas: [],
    });
    assert.ok(huecos.every((hueco) => hueco.desborde === false));
    assert.equal(huecos[0]?.inicio, '2026-09-21T14:00:00.000Z');
  });

  it('no confirma una cita sin pasar por la llegada', () => {
    const maquina = new MaquinaCitas();
    assert.equal(maquina.permite('propuesta', 'confirmada_local'), true);
    assert.equal(maquina.permite('propuesta', 'asistio'), false);
    assert.equal(maquina.permite('confirmada_local', 'asistio'), true);
  });

  it('deja deshacer una marca puesta por error', () => {
    const maquina = new MaquinaCitas();
    // Marcar «asistió» en la fila de al lado es el error más común del
    // mostrador. Antes era un callejón sin salida: quedaba fijado para siempre
    // en la ficha del cliente y en los indicadores de dirección.
    assert.equal(maquina.permite('asistio', 'confirmada_local'), true);
    assert.equal(maquina.permite('asistio', 'no_asistio'), true);
    assert.equal(maquina.permite('no_asistio', 'asistio'), true);
    assert.equal(maquina.permite('cancelada', 'propuesta'), true);
    assert.equal(maquina.permite('liberada', 'propuesta'), true);
  });

  it('distingue una corrección de un avance normal', () => {
    const maquina = new MaquinaCitas();
    // La distinción decide cómo se audita: quien revise después tiene que ver
    // distinto una cita que siguió su curso de otra a la que le cambiaron el
    // desenlace ya puesto.
    assert.equal(maquina.esCorreccion('confirmada_local', 'asistio'), false);
    assert.equal(maquina.esCorreccion('asistio', 'confirmada_local'), true);
    assert.equal(maquina.esCorreccion('cancelada', 'propuesta'), true);
    // Reagendar a quien no vino es trabajo normal, no una corrección.
    assert.equal(maquina.esCorreccion('no_asistio', 'propuesta'), false);
  });

  it('no repone una cita cancelada directamente como confirmada', () => {
    const maquina = new MaquinaCitas();
    // Si el hueco ya se le dio a otro cliente, reponerla como confirmada
    // crearía un cruce silencioso. Pasa por «propuesta», donde confirmar
    // vuelve a exigir la comprobación de solapamiento.
    assert.equal(maquina.permite('cancelada', 'confirmada_local'), false);
    assert.equal(maquina.permite('liberada', 'confirmada_local'), false);
    assert.equal(maquina.permite('cancelada', 'asistio'), false);
  });

  it('un doble clic en el mismo estado no cuenta como transición', () => {
    const maquina = new MaquinaCitas();
    // Sin esto, pulsar dos veces «asistió» dejaba dos apuntes idénticos en la
    // auditoría, como si alguien lo hubiera marcado a propósito dos veces.
    assert.equal(maquina.permite('asistio', 'asistio'), false);
    assert.equal(maquina.permite('propuesta', 'propuesta'), false);
  });
});
