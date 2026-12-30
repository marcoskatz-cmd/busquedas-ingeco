# Búsquedas INGECO

Formulario de postulación para búsquedas laborales: **https://trabajo.ingecosa.com.ar**

- `docs/` — página estática (GitHub Pages, CNAME `trabajo.ingecosa.com.ar` por el comodín de Cloudflare).
- `Codigo.gs` — Apps Script que recibe cada postulación: fila en la planilla "Búsquedas INGECO — Postulaciones" y CV (PDF) en la carpeta "Búsquedas INGECO" de Drive. Nada sale por mail.
- `flyer/` — flyer para redes (`flyer.html?formato=feed|story|og`, se renderiza con Chrome headless).

## Quiz de perfiles

- `docs/quiz/` — página del cuestionario; `Quiz.gs` — mecánica y horario (`QUIZ_HORARIO`).
- `privado/QuizPerfiles.gs` — preguntas y perfil de cada opción (no va al repo).
- Lo rinden los postulantes en verde de la pestaña Postulaciones; resultados en la pestaña QUIZ PERFILES.
- Antes de empezar aceptan el uso de sus datos (columna ACEPTÓ DATOS) y hacen una pregunta de práctica que no se guarda.
- `QuizFicha.gs` — pestaña FICHA: se elige un postulante y se ve su resultado explicado. Si cambian las preguntas, correr `armarFicha`.
- `crearLinkDePrueba` (editor de Apps Script) da un link sin horario. Después del cierre, correr `quizVolcarTodo`.

## Deploy

- Backend: `clasp push --force && clasp deploy -i AKfycbzIFNZMP6nvlgjp4eEBhaGiZzYdlIdOQV-guO00JHqPa3pxg_P4Gx5s3a3Pf144fM-j -d "<cambio>"` (mismo deploymentId, la URL no cambia).
- Página: commit + push a `main`.

## Abrir otra búsqueda

Agregar el puesto en `PUESTOS` (Codigo.gs), copiar `docs/index.html` a `docs/<puesto>/index.html` cambiando `PUESTO` y los textos, y desplegar.
