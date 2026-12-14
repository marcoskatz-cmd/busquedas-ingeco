# Búsquedas INGECO

Formulario de postulación para búsquedas laborales: **https://trabajo.ingecosa.com.ar**

- `docs/` — página estática (GitHub Pages, CNAME `trabajo.ingecosa.com.ar` por el comodín de Cloudflare).
- `Codigo.gs` — Apps Script que recibe cada postulación: fila en la planilla "Búsquedas INGECO — Postulaciones" y CV (PDF) en la carpeta "Búsquedas INGECO" de Drive. Nada sale por mail.
- `flyer/` — flyer para redes (`flyer.html?formato=feed|story|og`, se renderiza con Chrome headless).

## Deploy

- Backend: `clasp push --force && clasp deploy -i AKfycbzIFNZMP6nvlgjp4eEBhaGiZzYdlIdOQV-guO00JHqPa3pxg_P4Gx5s3a3Pf144fM-j -d "<cambio>"` (mismo deploymentId, la URL no cambia).
- Página: commit + push a `main`.

## Abrir otra búsqueda

Agregar el puesto en `PUESTOS` (Codigo.gs), copiar `docs/index.html` a `docs/<puesto>/index.html` cambiando `PUESTO` y los textos, y desplegar.
