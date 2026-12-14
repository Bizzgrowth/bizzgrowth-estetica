# Seguridad

## Reportar una vulnerabilidad

No abras un *issue* público. Usa los avisos de seguridad privados de GitHub: en el repositorio, pestaña
**Security** › **Report a vulnerability**.

Cuéntanos qué encontraste, cómo reproducirlo y qué impacto crees que tiene. Te respondemos por ese mismo canal.

## Alcance

- El código de este repositorio: API, panel, agente de IA, contratos, simulador y scripts.
- Los proyectos de terceros (Chatwoot, Evolution API, LiteLLM, PostgreSQL, Redis, Caddy) se reportan a sus propios
  mantenedores. Mira [AVISOS-DE-TERCEROS.md](AVISOS-DE-TERCEROS.md).

## Buenas prácticas al instalarlo

- Cambia las contraseñas de los usuarios de prueba al entrar, o no siembres datos de ejemplo en producción.
- Nunca subas tu `.env` a un repositorio: tiene las claves de cifrado y de los proveedores.
- Publica los servicios solo detrás del proxy HTTPS (ver [docs/produccion.md](docs/produccion.md)) y activa la
  verificación en dos pasos para quienes administran.
