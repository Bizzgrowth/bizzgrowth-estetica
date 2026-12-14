# Contribuir a Bizzgrowth CRM

Gracias por querer mejorar el proyecto. Este documento es corto a propósito.

## Antes de empezar

- Instala el proyecto y pruébalo: [docs/instalacion.md](docs/instalacion.md).
- Entiende dónde vive cada cosa: [docs/personalizar.md](docs/personalizar.md) (sección «Dónde vive cada cosa»).
- Si vas a hacer un cambio grande, abre primero un *issue* y cuéntanos la idea.

## Flujo

1. Haz un *fork* y crea una rama desde `main`: `git checkout -b mi-cambio`.
2. Haz el cambio, con pruebas. Los comandos están en [docs/pruebas.md](docs/pruebas.md). Corre las del paquete que tocaste.
3. Abre un *pull request* contra `main` explicando qué cambia y por qué. La integración continua (`.github/workflows/ci.yml`)
   valida compose, compila y prueba todos los paquetes.

## Reglas del proyecto

- **Transversal:** el CRM sirve a cualquier negocio. No pongas en el código nombres de negocios, personas, dominios,
  teléfonos ni textos de un sector concreto; lo específico se configura desde el panel.
- **Idioma:** código, interfaz y documentación en español neutro (Latinoamérica).
- **Sin medias tintas:** quita en vez de dejar funciones a medias, banderas muertas o textos «próximamente».
- **Seguro por defecto:** todo lo que envía algo fuera de la plataforma nace apagado detrás de un interruptor.
- **Sin secretos:** nunca subas un `.env`, claves ni datos reales. Los ejemplos van en `.env.example` sin valores.
- **Pruebas:** un cambio de comportamiento lleva su prueba. Las bases de las pruebas son en memoria; no deben necesitar
  servicios externos.
- **Migraciones:** un `.sql` nuevo en `backend/sql/` debe registrarse en la lista `versiones` de
  `backend/src/nucleo/migrador.ts`.
- **Commits:** mensajes cortos y claros que digan qué cambia.

## Licencia

Al contribuir aceptas que tu aporte se publique bajo la licencia MIT del proyecto ([LICENSE](LICENSE)).
