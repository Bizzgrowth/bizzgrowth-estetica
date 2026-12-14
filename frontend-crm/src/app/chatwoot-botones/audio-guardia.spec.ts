/**
 * CHATWOOT-UI · AUDIO: `public/chatwoot/audio-guardia.js` en un navegador real (Karma, ChromeHeadless).
 * El audio es un doble: en Karma no hay gesto de usuario y Chrome deja el AudioContext suspendido (medido: `resume()`
 * no vuelve), así que el «micrófono» es un MediaStream falso con su pista y el AudioContext un doble cuyo analizador da
 * la amplitud que fija la prueba: 0 (silencio digital, como el mensaje 5644: −91 dB) o 0,3 (voz). Chatwoot está imitado con la forma de ReplyBottomPanel.vue y ReplyBox.vue de v4.17.1: el botón del
 * micrófono (`i-ph-microphone` / `i-ph-microphone-slash`, que BORRA la grabación), el ⏹ del contador (`i-ph-stop`, que
 * la detiene y deja el audio adjunto) y «Enviar» (`button[type="submit"]`, desactivado mientras se graba).
 *
 * Lo que se fija: (c) mono con el dispositivo pedido y el procesado de voz encendido; (a) un audio mudo no sale (ni con
 * clic ni con Enter) y se avisa; uno con voz sale CON el audio; (b) «Enviar» o Ctrl/⌘+Enter durante la grabación
 * detienen, esperan el adjunto y envían (también con texto en el borrador, cuando «Enviar» está activo y Chatwoot
 * mandaría solo el texto); un «Enviar» justo al detener se aplaza hasta que el audio está adjunto; y que falla segura
 * (dispositivo que no acepta mono, sin AudioContext, contexto suspendido, sin la caja esperada, `detener`); (d) AUDIO,
 * con la fila llena (⏹ + botones de la IA, o el panel «Contacto» abierto) «Enviar» sigue a la vista, grabando o
 * no, y la capa solo cubre lo que se ve (la regresión con navegador real contra Chatwoot está en
 * e2e/chatwoot-audio/enviar-grabando.mjs). AUDIO-MIC: el aviso de un audio mudo nombra el micrófono entre « »
 * (`track.label`, sin caracteres de control ni bidi y recortado sin partir emojis), dice que ese audio no sale, cómo
 * cambiar de micrófono (ícono a la izquierda de la dirección → Micrófono) y, si lo parece, que es virtual de otra
 * aplicación; nunca el `deviceId`; sin nombre, el de siempre.
 * Ninguna prueba sale a la red. Gracias al frente AUDIO por los casos del texto en el borrador y de Ctrl/⌘+Enter.
 */

// Módulo propio (sin esto, sus constantes chocarían con las de botones-ia.spec.ts en el ámbito global).
export {};

interface Global {
  __negocioAudioGuardia?: { detener(): void; conAudioMono(c: MediaStreamConstraints): MediaStreamConstraints; textoMudo(nombre: string): string };
}

const g = window as unknown as Global;
const fetchReal = window.fetch.bind(window);
const esperar = (ms = 80) => new Promise<void>((r) => setTimeout(r, ms));
const TEXTO_MUDO = 'El micrófono no está captando sonido; revisa el micrófono del PC.';

let codigo = '';
let contenedor: HTMLElement;
let gumOriginal: typeof navigator.mediaDevices.getUserMedia;
let pedidas: MediaStreamConstraints[] = [];
let enviados = 0;
let paradas = 0;
/** Por cada envío: si el audio ya estaba adjunto (si no, Chatwoot manda solo el texto y tira la grabación). */
let conAudio: boolean[] = [];
/** El borrador tiene texto: «Enviar» está activo aunque se esté grabando (ReplyBox.vue `isReplyButtonDisabled`). */
let borradorConTexto = false;
let microfono: 'mudo' | 'voz' = 'voz';
/** El nombre visible del micrófono (`track.label`); `undefined`: la pista no trae `label` (como hasta ahora en estas pruebas). */
let nombreMic: string | undefined;
/** El identificador del dispositivo: NUNCA debe salir en el aviso. */
const DEVICE_ID = 'f3a9c0ffee5d2b7e1a4c8d6e0b9a7c5d3e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0';
let estadoContexto: AudioContextState = 'running';
let rechazarMono = false;
let flujo: MediaStream | null = null;
const w = window as unknown as { AudioContext: unknown; webkitAudioContext: unknown };
let audioContextAntes: unknown;
let webkitAntes: unknown;

/** El analizador doble: la amplitud de la prueba, en todas las muestras. */
class AnalizadorDoble {
  fftSize = 2048;
  getFloatTimeDomainData(buf: Float32Array): void {
    const a = microfono === 'voz' ? 0.3 : 0;
    for (let i = 0; i < buf.length; i++) buf[i] = i % 2 ? -a : a;
  }
}
class ContextoDoble {
  state: AudioContextState = estadoContexto;
  createMediaStreamSource() {
    return { connect: () => undefined };
  }
  createAnalyser() {
    return new AnalizadorDoble();
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
}

/** El «micrófono»: un MediaStream falso con una pista que se puede parar (lo que usa la guardia). */
async function microfonoFalso(c?: MediaStreamConstraints): Promise<MediaStream> {
  pedidas.push(JSON.parse(JSON.stringify(c ?? {})));
  const audio = c?.audio as MediaTrackConstraints | boolean;
  if (rechazarMono && typeof audio === 'object' && audio.channelCount !== undefined) {
    throw Object.assign(new Error('mono no'), { name: 'OverconstrainedError' });
  }
  const pista = {
    kind: 'audio',
    id: DEVICE_ID,
    ...(nombreMic === undefined ? {} : { label: nombreMic }),
    getSettings: () => ({ deviceId: DEVICE_ID, groupId: DEVICE_ID }),
    readyState: 'live' as MediaStreamTrackState,
    stop() { this.readyState = 'ended'; },
  };
  return { getAudioTracks: () => [pista], getTracks: () => [pista] } as unknown as MediaStream;
}

/** La caja de respuesta de Chatwoot, con el grabador imitado. */
function montarChatwoot(): void {
  contenedor.innerHTML =
    '<div class="reply-box"><div class="flex justify-between p-3" data-fila>' +
    '<div class="left-wrap"><button type="button" data-mic class="inline-flex"><span class="i-ph-microphone"></span></button></div>' +
    `<div class="right-wrap"><button type="submit" ${borradorConTexto ? '' : 'disabled'} style="width:90px;height:32px">Enviar</button></div>` +
    '</div></div>';
  const izq = contenedor.querySelector('.left-wrap')!;
  const enviar = contenedor.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const mic = contenedor.querySelector<HTMLButtonElement>('[data-mic]')!;
  let grabado = false;
  let adjunto = false;
  const reiniciar = () => {
    izq.querySelector('[data-contador]')?.remove();
    mic.firstElementChild!.className = 'i-ph-microphone';
    flujo?.getTracks().forEach((t) => t.stop());
    enviar.disabled = !borradorConTexto;
    grabado = false;
    adjunto = false;
  };
  /** ReplyBox.vue `confirmOnSendReply`: sale lo que haya (el texto y, si ya está adjunto, el audio) y se limpia todo. */
  const mandar = () => {
    enviados++;
    conAudio.push(adjunto);
    borradorConTexto = false;
    reiniciar();
  };
  mic.addEventListener('click', () => {
    if (mic.querySelector('.i-ph-microphone-slash')) return reiniciar(); // BORRA la grabación (ReplyBox.vue:1313-1324)
    mic.firstElementChild!.className = 'i-ph-microphone-slash';
    const contador = document.createElement('button');
    contador.type = 'button';
    contador.setAttribute('data-contador', '');
    contador.innerHTML = '<span class="i-ph-stop"></span><span>00:00</span>';
    contador.addEventListener('click', () => {
      if (!contador.querySelector('.i-ph-stop')) return;
      paradas++;
      // record-end: el plugin de grabación cierra el micrófono (stopMic) en el acto.
      flujo?.getTracks().forEach((t) => t.stop());
      // Tras convertir el audio, onFinishRecorder: ▶, `hasRecordedAudio` («Enviar» activo)… y el FileReader lo adjunta después.
      setTimeout(() => {
        contador.firstElementChild!.className = 'i-ph-play';
        grabado = true;
        enviar.disabled = false;
        setTimeout(() => (adjunto = true), 30);
      }, 40);
    });
    izq.appendChild(contador);
    // AudioRecorder.vue: onMounted → startRecording → getUserMedia({ audio: true }) (wavesurfer RecordPlugin).
    void navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => (flujo = s));
  });
  enviar.addEventListener('click', mandar);
  // ReplyBox.vue: Enter / ⌘+Enter → onSendReply (escucha en document, useKeyboardEvents).
  document.addEventListener('keydown', alEnter);
  function alEnter(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && (grabado || borradorConTexto)) mandar();
  }
  quitarEnter = () => document.removeEventListener('keydown', alEnter);
}
let quitarEnter: () => void = () => undefined;

function cargarScript(): void {
  const s = document.createElement('script');
  s.textContent = codigo;
  document.head.appendChild(s);
  s.remove();
}

const mic = () => contenedor.querySelector<HTMLButtonElement>('[data-mic]')!;
const parar = () => contenedor.querySelector<HTMLButtonElement>('[data-contador]')!;
const enviar = () => contenedor.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const aviso = () => document.getElementById('negocio-audio-aviso');
/** «Enviar» entero dentro de la ventana: si no, la capa (bien) solo cubre lo que se ve y no se puede comparar con él. */
const enviarALaVista = () => {
  const r = enviar().getBoundingClientRect();
  return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth;
};

async function grabar(ms = 500): Promise<void> {
  mic().click();
  await esperar(ms);
}

describe('audio-guardia.js (la nota de voz en Chatwoot, CHATWOOT-UI)', () => {
  beforeAll(async () => {
    const r = await fetchReal('/chatwoot/audio-guardia.js');
    expect(r.ok).withContext('el script se sirve desde public/').toBeTrue();
    codigo = await r.text();
  });

  beforeEach(() => {
    pedidas = [];
    enviados = 0;
    paradas = 0;
    conAudio = [];
    borradorConTexto = false;
    microfono = 'voz';
    nombreMic = undefined;
    estadoContexto = 'running';
    rechazarMono = false;
    audioContextAntes = w.AudioContext;
    webkitAntes = w.webkitAudioContext;
    w.AudioContext = ContextoDoble;
    contenedor = document.createElement('div');
    // Arriba a la izquierda, fija y por encima de lo que dejen otras pruebas. La ventana de Karma mide 426 px de alto y,
    // con la suite completa (orden aleatorio), lo que dejaron otros archivos en el <body> o un desplazamiento de la
    // página podía dejar la caja al pie de la ventana: «Enviar» se veía solo en parte (7 de sus 32 px) y la guardia,
    // como debe, cubría solo esa parte, así que la capa medía 7 px y la prueba fallaba a veces. Lo que está fuera de la
    // ventana no se ve, no recibe clics ni lleva capa: la caja tiene que estar entera a la vista para medirla.
    // Con el ancho de la ventana, como cuando estaba en el flujo de la página.
    contenedor.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147482000;background:#fff';
    document.body.appendChild(contenedor);
    gumOriginal = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = microfonoFalso;
    montarChatwoot();
    cargarScript();
  });

  afterEach(async () => {
    g.__negocioAudioGuardia?.detener();
    delete g.__negocioAudioGuardia;
    navigator.mediaDevices.getUserMedia = gumOriginal;
    flujo?.getTracks().forEach((t) => t.stop());
    flujo = null;
    w.AudioContext = audioContextAntes;
    w.webkitAudioContext = webkitAntes;
    quitarEnter();
    contenedor.remove();
  });

  it('(c) pide mono con el procesado de voz encendido; respeta el dispositivo pedido y lo que ya venía dicho; el vídeo no se toca', () => {
    const mono = g.__negocioAudioGuardia!.conAudioMono;
    expect(mono({ audio: true })).toEqual({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    expect(mono({ audio: { deviceId: 'mic-elegido' } })).toEqual({
      audio: { deviceId: 'mic-elegido', channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    expect((mono({ audio: { echoCancellation: false } }).audio as MediaTrackConstraints).echoCancellation).toBeFalse();
    const conVideo = { audio: true, video: true };
    expect(mono(conVideo)).toBe(conVideo);
  });

  it('(c) el grabador de Chatwoot (getUserMedia({audio:true})) recibe la petición en mono', async () => {
    await grabar(100);
    expect(pedidas[0]).toEqual({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  });

  it('(c) si el dispositivo no acepta mono, se pide tal cual lo pidió Chatwoot (el grabador sigue)', async () => {
    rechazarMono = true;
    await grabar(150);
    expect(pedidas.length).toBe(2);
    expect(pedidas[1]).toEqual({ audio: true });
    expect(flujo).not.toBeNull();
  });

  it('(a) audio MUDO: al detener avisa y no deja enviarlo, ni con «Enviar» ni con Enter; al borrarlo, el aviso se va', async () => {
    microfono = 'mudo';
    await grabar();
    parar().click();
    await esperar(250);
    expect(aviso()).not.toBeNull();
    expect(aviso()!.textContent).toContain(TEXTO_MUDO);
    expect(enviar().disabled).toBeFalse();
    enviar().click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await esperar();
    expect(enviados).withContext('el audio mudo no sale').toBe(0);
    mic().click(); // el micrófono tachado: Chatwoot borra la grabación
    await esperar();
    expect(aviso()).toBeNull();
  });

  describe('AUDIO-MIC: el aviso nombra el micrófono que se usó y dice cómo cambiarlo', () => {
    const TEAMS = 'Microsoft Teams Audio Device (Virtual)';
    const COMO_CAMBIAR =
      'Este audio no se envía: bórralo con el micrófono tachado, toca el ícono a la izquierda de la dirección → Micrófono, elige otro y vuelve a grabar. Si sigue igual, recarga la página.';
    async function grabarMudoYParar(): Promise<void> {
      microfono = 'mudo';
      await grabar();
      parar().click();
      await esperar(250);
    }

    it('el caso del equipo: «Microsoft Teams Audio Device (Virtual)» mudo → lo nombra, dice que parece virtual de otra aplicación y cómo cambiarlo; no sale', async () => {
      nombreMic = TEAMS;
      await grabarMudoYParar();
      expect(aviso()!.textContent).toBe(`El micrófono «${TEAMS}» no está captando sonido: parece un micrófono virtual de otra aplicación. ${COMO_CAMBIAR}`);
      enviar().click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await esperar();
      expect(enviados).withContext('el audio mudo no sale').toBe(0);
    });

    it('un micrófono normal mudo: lo nombra y dice cómo cambiarlo, sin decir que es virtual', async () => {
      nombreMic = 'Micrófono (Realtek(R) Audio)';
      await grabarMudoYParar();
      expect(aviso()!.textContent).toBe(`El micrófono «Micrófono (Realtek(R) Audio)» no está captando sonido. ${COMO_CAMBIAR}`);
      expect(aviso()!.textContent).not.toContain('virtual');
    });

    it('nunca enseña el deviceId (ni el id de la pista): solo el nombre visible', async () => {
      nombreMic = TEAMS;
      await grabarMudoYParar();
      expect(aviso()!.textContent).not.toContain(DEVICE_ID);
      expect(aviso()!.textContent).not.toContain(DEVICE_ID.slice(0, 12));
    });

    it('sin nombre (pista sin label, vacío o solo espacios): el texto de siempre', async () => {
      for (const nombre of [undefined, '', '   ']) {
        nombreMic = nombre;
        await grabarMudoYParar();
        expect(aviso()!.textContent).withContext(String(nombre)).toBe(
          'El micrófono no está captando sonido; revisa el micrófono del PC. Este audio no se envía: bórralo con el micrófono tachado y vuelve a grabar.',
        );
        mic().click(); // borra la grabación
        await esperar();
        expect(aviso()).toBeNull();
      }
    });

    it('otra grabación con otro micrófono cambia el aviso (no se queda el nombre del anterior)', async () => {
      nombreMic = TEAMS;
      await grabarMudoYParar();
      expect(aviso()!.textContent).toContain(TEAMS);
      mic().click();
      await esperar();
      nombreMic = 'MacBook Pro Microphone';
      await grabarMudoYParar();
      expect(aviso()!.textContent).toContain('«MacBook Pro Microphone»');
      expect(aviso()!.textContent).not.toContain(TEAMS);
      expect(aviso()!.textContent).not.toContain('virtual');
    });

    it('con voz no hay aviso aunque el micrófono sea virtual (se juzga el sonido, no el nombre)', async () => {
      nombreMic = TEAMS;
      await grabar();
      parar().click();
      await esperar(800); // pasada la espera tras detener (ESPERA_TRAS_PARAR_MS), como en «(a) audio CON VOZ»
      expect(aviso()).toBeNull();
      enviar().click();
      expect(enviados).toBe(1);
      expect(conAudio).toEqual([true]);
    });

    it('el nombre va como texto: un label con HTML no crea elementos', async () => {
      nombreMic = '<img src=x onerror="window.__xssMic=1">';
      await grabarMudoYParar();
      expect(aviso()!.querySelector('img')).toBeNull();
      expect(aviso()!.textContent).toContain('<img src=x');
      expect((window as unknown as { __xssMic?: number }).__xssMic).toBeUndefined();
    });

    it('parece virtual de otra aplicación: «virtual» como palabra, Teams Audio, Zoom Audio Device, BlackHole, Loopback o Soundflower, sin importar mayúsculas', () => {
      const texto = g.__negocioAudioGuardia!.textoMudo;
      for (const nombre of [
        'CABLE Output (VB-Audio Virtual Cable)',
        'Microsoft Teams Audio',
        'ZoomAudioDevice',
        'Zoom Audio Device',
        'BlackHole 2ch',
        'Loopback Audio',
        'Soundflower (2ch)',
        'MICROSOFT TEAMS AUDIO DEVICE (VIRTUAL)',
      ]) {
        expect(texto(nombre)).withContext(nombre).toContain(': parece un micrófono virtual de otra aplicación.');
      }
      // Micrófonos de verdad cuyo nombre lleva una de esas marcas: no son virtuales.
      for (const nombre of [
        'Micrófono (Realtek(R) Audio)',
        'MacBook Pro Microphone',
        'Headset (Jabra Evolve2 30)',
        'Default - USB Audio Device',
        'Zoom H6 USB',
        'Jabra Evolve2 Teams',
        'Poly Blackwire 3220 Teams',
        'Virtualizer Pro Mic',
      ]) {
        expect(texto(nombre)).withContext(nombre).not.toContain('virtual');
      }
    });

    it('un nombre muy largo se recorta (el aviso no ocupa media pantalla)', async () => {
      nombreMic = 'Micrófono ' + 'x'.repeat(200);
      await grabarMudoYParar();
      const nombre = /«([^»]*)»/.exec(aviso()!.textContent!)![1];
      expect(Array.from(nombre).length).toBe(80);
      expect(nombre.endsWith('…')).toBeTrue();
    });

    it('al recortar no parte un emoji por la mitad (cuenta puntos de código, no unidades UTF-16)', async () => {
      nombreMic = '\u{1F3A4}'.repeat(100);
      await grabarMudoYParar();
      const nombre = /«([^»]*)»/.exec(aviso()!.textContent!)![1];
      expect(Array.from(nombre).length).toBe(80);
      expect(nombre).toBe('\u{1F3A4}'.repeat(79) + '…');
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(nombre)).withContext('sin medio emoji').toBeFalse();
    });

    it('quita los caracteres de control y de dirección (bidi) del nombre', async () => {
      nombreMic = 'Mic\u202Eroñ\u0007 USB\u200F\u2066';
      await grabarMudoYParar();
      expect(aviso()!.textContent).toContain('«Mic roñ USB»');
      expect(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/.test(aviso()!.textContent!)).toBeFalse();
    });
  });

  it('(a) audio CON VOZ: al detener no avisa y «Enviar» lo manda con el audio', async () => {
    await grabar();
    parar().click();
    await esperar(800);
    expect(aviso()).toBeNull();
    enviar().click();
    expect(enviados).toBe(1);
    expect(conAudio).toEqual([true]);
  });

  it('«Enviar» JUSTO al detener (Chatwoot ya lo activó, el audio aún no está adjunto): se aplaza y sale CON el audio', async () => {
    await grabar();
    parar().click();
    await esperar(50); // ▶ y «Enviar» activo, pero el FileReader aún no lo adjuntó
    expect(enviar().disabled).toBeFalse();
    enviar().click();
    expect(enviados).withContext('no sale en el acto').toBe(0);
    await esperar(900);
    expect(enviados).toBe(1);
    expect(conAudio).toEqual([true]);
  });

  it('(b) «Enviar» mientras se graba: detiene, espera el adjunto y envía (una vez)', async () => {
    await grabar();
    expect(enviarALaVista()).withContext('«Enviar» entero a la vista').toBeTrue();
    expect(enviar().disabled).withContext('Chatwoot lo tiene desactivado mientras graba').toBeTrue();
    const encima = document.getElementById('negocio-audio-enviar') as HTMLButtonElement;
    expect(encima).not.toBeNull();
    const r = encima.getBoundingClientRect();
    const e = enviar().getBoundingClientRect();
    expect([r.left, r.top, r.width, r.height]).toEqual([e.left, e.top, e.width, e.height]);
    encima.click();
    encima.click();
    await esperar(1200);
    expect(paradas).withContext('pulsó ⏹ una vez').toBe(1);
    expect(enviados).withContext('y envió una vez').toBe(1);
    expect(conAudio).withContext('con el audio adjunto').toEqual([true]);
  });

  it('(b) con texto en el borrador «Enviar» está ACTIVO mientras se graba: el clic lo recibe la guardia y sale el audio (nunca el texto solo)', async () => {
    borradorConTexto = true;
    montarChatwoot();
    await grabar();
    expect(enviarALaVista()).withContext('«Enviar» entero a la vista').toBeTrue();
    expect(enviar().disabled).toBeFalse();
    const encima = document.getElementById('negocio-audio-enviar') as HTMLButtonElement;
    expect(encima).withContext('también encima de un «Enviar» activo').not.toBeNull();
    // Lo que recibe un clic en ese punto de la pantalla es la capa de encima, no el «Enviar» de Chatwoot.
    const r = enviar().getBoundingClientRect();
    expect(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)).toBe(encima);
    encima.click();
    await esperar(1200);
    expect(enviados).toBe(1);
    expect(conAudio).toEqual([true]);
  });

  it('(b) Ctrl/⌘+Enter en OTRO campo (la ficha del panel «Contacto», fuera de la caja) mientras se graba: ni detiene ni envía', async () => {
    const ficha = document.createElement('form');
    ficha.innerHTML = '<input name="nombres" type="text">';
    contenedor.appendChild(ficha);
    await grabar();
    ficha.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await esperar(1200);
    expect(paradas).withContext('la grabación sigue').toBe(0);
    expect(enviados).toBe(0);
    expect(document.getElementById('negocio-audio-enviar')).withContext('sigue grabando').not.toBeNull();
  });

  it('«Enviar» en el instante en que Chatwoot lo activa, antes de la siguiente vuelta de la guardia (requestAnimationFrame): se aplaza y sale CON el audio', async () => {
    // Auditoría AUDIO (carrera): la vuelta de `asegurar` va por requestAnimationFrame; aquí se retiene para que el clic
    // llegue antes, de forma determinista. Sin AudioContext no hay medición que llame a `asegurar` por su cuenta.
    w.AudioContext = undefined;
    w.webkitAudioContext = undefined;
    const cola: FrameRequestCallback[] = [];
    const vaciar = () => cola.splice(0).forEach((f) => f(performance.now()));
    const rafReal = window.requestAnimationFrame;
    g.__negocioAudioGuardia!.detener();
    delete g.__negocioAudioGuardia;
    window.requestAnimationFrame = ((f: FrameRequestCallback) => cola.push(f)) as typeof window.requestAnimationFrame;
    try {
      cargarScript(); // la guardia se queda con este requestAnimationFrame
    } finally {
      window.requestAnimationFrame = rafReal;
    }
    mic().click();
    await esperar(20);
    vaciar();
    expect(document.getElementById('negocio-audio-enviar')).withContext('la guardia ya vio la grabación').not.toBeNull();
    parar().click();
    for (let i = 0; i < 200 && enviar().disabled; i++) await esperar(1); // Chatwoot activa «Enviar» (doble: 40 ms)
    expect(enviar().disabled).toBeFalse();
    expect(cola.length).withContext('la vuelta de la guardia está pendiente').toBeGreaterThan(0);
    enviar().click();
    expect(enviados).withContext('no sale en el acto (sin el audio)').toBe(0);
    vaciar();
    await esperar(900);
    expect(enviados).toBe(1);
    expect(conAudio).toEqual([true]);
  });

  it('(b) Ctrl/⌘+Enter mientras se graba: detiene y envía con el audio', async () => {
    await grabar();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    await esperar(1200);
    expect(paradas).toBe(1);
    expect(enviados).toBe(1);
    expect(conAudio).toEqual([true]);
  });

  it('(b) «Enviar» mientras se graba con el micrófono MUDO: detiene, avisa y NO envía', async () => {
    microfono = 'mudo';
    await grabar();
    (document.getElementById('negocio-audio-enviar') as HTMLButtonElement).click();
    await esperar(1200);
    expect(enviados).toBe(0);
    expect(aviso()!.textContent).toContain(TEXTO_MUDO);
  });

  it('falla segura: sin AudioContext no juzga (un audio mudo sale como hoy)', async () => {
    microfono = 'mudo';
    w.AudioContext = undefined;
    w.webkitAudioContext = undefined;
    await grabar();
    parar().click();
    await esperar(800);
    expect(aviso()).toBeNull();
    enviar().click();
    expect(enviados).toBe(1);
  });

  it('falla segura: con el contexto de audio suspendido (sin medir) no bloquea', async () => {
    microfono = 'mudo';
    estadoContexto = 'suspended';
    await grabar();
    parar().click();
    await esperar(800);
    expect(aviso()).toBeNull();
    enviar().click();
    expect(enviados).toBe(1);
  });

  it('detener() deja getUserMedia como estaba', () => {
    expect(navigator.mediaDevices.getUserMedia).not.toBe(microfonoFalso);
    g.__negocioAudioGuardia!.detener();
    expect(navigator.mediaDevices.getUserMedia).toBe(microfonoFalso);
  });

  describe('(d) «Enviar» a la vista (AUDIO,: en producción la fila no cabía)', () => {
    /**
     * La fila como en producción: los estilos de Chatwoot (Tailwind `flex justify-between p-3`, `.left-wrap` flex con
     * gap-2, `.right-wrap` flex, Button.vue `disabled:opacity-50`) y, a la izquierda, los botones de siempre más «IA
     * encendida» y «La IA continúa» (botones-ia.js). En una caja ancha (600 px) sin grabar cabe; en una de 460 px, con
     * el ⏹ y su contador, no: «Enviar» quedaba fuera de la caja (medido: 0 px a la vista a 1366×768, 1440×900 y
     * 1920×1080 al 125 %). Con el panel «Contacto» abierto la caja es más estrecha (aquí 380 px) y tampoco cabe sin
     * grabar (medido: 0 px a 1366×768 y a 1920×1080 al 125 %; el texto solo salía con Enter).
     */
    let estiloChatwoot: HTMLStyleElement;
    const caja = () => contenedor.querySelector<HTMLElement>('.reply-box')!;
    const dentro = (r: DOMRect, c: DOMRect) => r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5;

    beforeEach(() => {
      // La caja ya está fija arriba a la izquierda (beforeEach general).
      estiloChatwoot = document.createElement('style');
      estiloChatwoot.textContent =
        '.reply-box{width:460px;overflow:hidden;border:1px solid}' +
        '.reply-box [data-fila]{display:flex;justify-content:space-between;padding:12px}' +
        '.left-wrap{display:flex;align-items:center;gap:8px}.right-wrap{display:flex}' +
        '.left-wrap button{flex:none;height:32px;min-width:32px}[data-contador]{width:88px}' +
        '[data-ia]{width:118px}[data-continua]{width:120px}button:disabled{opacity:.5}';
      document.head.appendChild(estiloChatwoot);
      const izq = contenedor.querySelector('.left-wrap')!;
      izq.insertAdjacentHTML('afterbegin', '<button type="button"><span class="i-ph-smiley-sticker"></span></button>');
      izq.insertAdjacentHTML('beforeend', '<button type="button" data-ia>IA encendida</button><button type="button" data-continua>La IA continúa</button>');
    });

    afterEach(() => estiloChatwoot.remove());

    const sitio = (e: Element) => {
      const r = e.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height];
    };

    it('si la fila cabe, la hoja de estilo no mueve nada: «Enviar» y los botones en el mismo sitio con y sin ella', () => {
      expect(document.getElementById('negocio-audio-estilo')).withContext('la guardia pone su hoja de estilo').not.toBeNull();
      caja().style.width = '600px'; // panel «Contacto» cerrado: caja ancha
      const ia = contenedor.querySelector('[data-continua]')!;
      const con = [sitio(enviar()), sitio(ia), sitio(caja())];
      document.getElementById('negocio-audio-estilo')!.remove();
      expect(ia.getBoundingClientRect().right).withContext('sin la hoja, la fila cabe de verdad').toBeLessThanOrEqual(enviar().getBoundingClientRect().left);
      expect([sitio(enviar()), sitio(ia), sitio(caja())]).toEqual(con);
    });

    it('sin grabar y con la fila que NO cabe (panel «Contacto» abierto): «Enviar» arriba a la derecha y el clic en su centro manda el texto', () => {
      caja().style.width = '380px';
      expect(getComputedStyle(enviar()).opacity).withContext('desactivado (borrador vacío) se ve desactivado: la opacidad 1 es solo grabando').toBe('0.5');
      borradorConTexto = true; // la asesora escribe: Chatwoot activa «Enviar»
      enviar().disabled = false;
      const e = enviar().getBoundingClientRect();
      const c = caja().getBoundingClientRect();
      expect(dentro(e, c)).withContext('«Enviar» a la vista').toBeTrue();
      const primero = contenedor.querySelector('.left-wrap button')!.getBoundingClientRect();
      const continua = contenedor.querySelector('[data-continua]')!.getBoundingClientRect();
      expect(e.top).withContext('arriba: en la línea del primer botón').toBeCloseTo(primero.top, 0);
      expect(continua.top).withContext('los botones de la izquierda bajan de línea').toBeGreaterThan(primero.top);
      expect(document.getElementById('negocio-audio-enviar')).withContext('sin grabar no hay capa').toBeNull();
      const enElCentro = document.elementFromPoint(e.left + e.width / 2, e.top + e.height / 2) as HTMLElement;
      expect(enviar().contains(enElCentro)).withContext('el clic de una persona lo recibe «Enviar»').toBeTrue();
      enElCentro.click();
      expect(enviados).toBe(1);
      expect(conAudio).withContext('sale el texto (sin audio)').toEqual([false]);
    });

    it('sin la hoja de estilo (como hasta), sin grabar y con la fila que no cabe, «Enviar» queda fuera de la caja', () => {
      document.getElementById('negocio-audio-estilo')?.remove();
      caja().style.width = '380px';
      expect(dentro(enviar().getBoundingClientRect(), caja().getBoundingClientRect())).toBeFalse();
    });

    it('grabando: «Enviar» sigue dentro de la caja, no parece desactivado y la capa lo cubre; al pulsar sale el audio', async () => {
      await grabar();
      const e = enviar().getBoundingClientRect();
      expect(enviar().disabled).withContext('Chatwoot lo tiene desactivado mientras graba').toBeTrue();
      expect(dentro(e, caja().getBoundingClientRect())).withContext('«Enviar» a la vista').toBeTrue();
      expect(getComputedStyle(enviar()).opacity).withContext('sin aspecto de desactivado').toBe('1');
      const encima = document.getElementById('negocio-audio-enviar') as HTMLButtonElement;
      const r = encima.getBoundingClientRect();
      expect([r.left, r.top, r.width, r.height]).toEqual([e.left, e.top, e.width, e.height]);
      expect(document.elementFromPoint(e.left + e.width / 2, e.top + e.height / 2)).toBe(encima);
      encima.click();
      await esperar(1200);
      expect(enviados).toBe(1);
      expect(conAudio).toEqual([true]);
      expect(enviar().disabled).toBeTrue();
      expect(getComputedStyle(enviar()).opacity).withContext('enviado, «Enviar» desactivado vuelve a parecerlo').toBe('0.5');
    });

    it('sin la hoja de estilo (como hasta), grabando «Enviar» queda fuera de la caja: es lo que se arregla', async () => {
      document.getElementById('negocio-audio-estilo')?.remove();
      await grabar();
      expect(dentro(enviar().getBoundingClientRect(), caja().getBoundingClientRect())).toBeFalse();
    });

    it('si de «Enviar» solo se ve una parte, la capa cubre esa parte y nada fuera de la caja', async () => {
      caja().style.width = '80px';
      await grabar();
      const encima = document.getElementById('negocio-audio-enviar');
      expect(encima).not.toBeNull();
      expect(dentro(encima!.getBoundingClientRect(), caja().getBoundingClientRect())).toBeTrue();
      expect(encima!.getBoundingClientRect().width).toBeLessThan(enviar().getBoundingClientRect().width);
    });

    it('si «Enviar» no se ve nada, no hay capa (ninguna trampa invisible encima de otra cosa)', async () => {
      document.getElementById('negocio-audio-estilo')?.remove();
      enviar().style.marginLeft = '600px';
      await grabar();
      expect(document.getElementById('negocio-audio-enviar')).toBeNull();
    });

    it('caja muy estrecha y botones encogibles como Button.vue (min-w-0): los botones nativos no se quedan en 0 px y se pueden pulsar', () => {
      // Auditoría AUDIO: a 1024×768 con el panel «Contacto» abierto, con `min-width:0` emoji, clip, micrófono y firma
      // quedaban en 0 px y no se podía grabar.
      const encogibles = document.createElement('style');
      encogibles.textContent =
        '.left-wrap button{flex:0 1 auto;min-width:0}' +
        '.left-wrap button:not([data-ia]):not([data-continua]){width:32px;box-sizing:border-box}';
      document.head.appendChild(encogibles);
      try {
        caja().style.width = '150px'; // como la caja a 1024×768 con el panel abierto (~146 px)
        const nativos = Array.from(contenedor.querySelectorAll<HTMLElement>('.left-wrap > button:not([data-ia]):not([data-continua])'));
        expect(nativos.length).toBe(2);
        nativos.forEach((b, i) => expect(b.getBoundingClientRect().width).withContext(`botón nativo ${i}`).toBeGreaterThanOrEqual(30));
        const m = mic().getBoundingClientRect();
        expect(mic().contains(document.elementFromPoint(m.left + m.width / 2, m.top + m.height / 2))).withContext('el micrófono recibe el clic').toBeTrue();
        const e = enviar().getBoundingClientRect();
        const c = caja().getBoundingClientRect();
        expect(Math.min(e.right, c.right) - Math.max(e.left, c.left)).withContext('«Enviar» se ve al menos a medias').toBeGreaterThanOrEqual(e.width / 2);
      } finally {
        encogibles.remove();
      }
    });

    it('si «Enviar» no cabe ni junto a un botón (caja de 140 px), baja a su propia línea, a la derecha y entero; sin grabar y grabando', async () => {
      // Producción a 1024×768, panel «Contacto» abierto y menú de 200 px: caja de 147 px; «Enviar» quedaba
      // a la derecha de los botones apilados y se salía de la caja.
      caja().style.width = '140px';
      const comprobar = (cuando: string) => {
        const e = enviar().getBoundingClientRect();
        const c = caja().getBoundingClientRect();
        const izq = contenedor.querySelector('.left-wrap')!.getBoundingClientRect();
        const fila = contenedor.querySelector('[data-fila]')!;
        const finFila = fila.getBoundingClientRect().right - parseFloat(getComputedStyle(fila).paddingRight);
        expect(dentro(e, c)).withContext(`${cuando}: «Enviar» entero dentro de la caja`).toBeTrue();
        expect(e.top).withContext(`${cuando}: en su propia línea, debajo de los botones`).toBeGreaterThanOrEqual(izq.bottom);
        expect(e.right).withContext(`${cuando}: a la derecha`).toBeCloseTo(finFila, 0);
        const centro = document.elementsFromPoint(e.left + e.width / 2, e.top + e.height / 2).find((x) => x.id !== 'negocio-audio-enviar');
        expect(enviar().contains(centro!)).withContext(`${cuando}: nada encima de «Enviar»`).toBeTrue();
      };
      comprobar('sin grabar');
      await grabar();
      comprobar('grabando');
      const capa = document.getElementById('negocio-audio-enviar')!.getBoundingClientRect();
      expect([capa.left, capa.top, capa.width, capa.height]).toEqual([enviar().getBoundingClientRect().left, enviar().getBoundingClientRect().top, enviar().getBoundingClientRect().width, enviar().getBoundingClientRect().height]);
    });

    it('detener() quita la hoja de estilo', () => {
      expect(document.getElementById('negocio-audio-estilo')).withContext('antes, la hoja está').not.toBeNull();
      g.__negocioAudioGuardia!.detener();
      expect(document.getElementById('negocio-audio-estilo')).toBeNull();
    });
  });

  it('falla segura: sin la caja de respuesta esperada no pone nada', async () => {
    contenedor.innerHTML = '<div class="otra-caja"><button type="submit">Enviar</button></div>';
    await esperar();
    expect(document.getElementById('negocio-audio-enviar')).toBeNull();
    expect(aviso()).toBeNull();
  });
});
