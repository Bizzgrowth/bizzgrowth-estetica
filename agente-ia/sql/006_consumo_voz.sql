-- Notas de voz con ElevenLabs (14-oct-2026, decisión del responsable del CRM).
-- Consumo diario para los topes ELEVENLABS_TTS_CARACTERES_DIA y
-- ELEVENLABS_STT_MINUTOS_DIA. Solo cifras: ni texto, ni audio, ni ids de
-- conversación. Una fila por día (hora del negocio), como consumo_llm.
CREATE TABLE IF NOT EXISTS consumo_voz (
  dia date PRIMARY KEY,
  tts_peticiones integer NOT NULL DEFAULT 0,
  tts_caracteres integer NOT NULL DEFAULT 0,
  stt_peticiones integer NOT NULL DEFAULT 0,
  stt_segundos integer NOT NULL DEFAULT 0
);
