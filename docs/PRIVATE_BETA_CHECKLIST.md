# Checklist de beta privada — Questions

Documento operativo para preparar una beta privada. No contiene secretos ni
datos reales: todos los valores se configuran en el entorno de producción.

Leyenda: **[O]** obligatorio · **[R]** recomendado · **[P]** requiere acceso a producción.

## Backend (`apps/server`)

- [ ] **[O]** `MONGODB_URI` apunta a la base de producción (Atlas u otra). Sin URI válida el servidor no arranca (falla explícito, sin fallback).
- [ ] **[O]** `MONGODB_DB` fijada (distinta de la de desarrollo).
- [ ] **[O]** `ADMIN_TOKEN` robusto y único (sin él, `/admin` responde 503; nunca usar el de desarrollo).
- [ ] **[O]** `ALLOWED_ORIGINS` con los dominios exactos del frontend (sin `*`; el arranque rechaza comodines).
- [ ] **[O]** `ALLOW_NO_ORIGIN=false` en producción.
- [ ] **[R]** `LOG_LEVEL=info` (o `warn`); `PORT` según el alojamiento.
- [ ] **[R]** `RECONNECT_GRACE_MS` (defecto 120000) y `EXPIRY_SWEEP_MS` (defecto 30000) revisados.
- [ ] **[R]** `WS_MAX_PAYLOAD_BYTES` revisado (defecto 16384).
- [ ] **[P]** Arranque: `npm run build` + `node --env-file=<entorno> dist/index.js` (ver `apps/server/package.json`). Comprobar `Server listening` y `match decks loaded`.
- [ ] **[P]** `GET /health` responde `{"status":"ok","checks":{"db":"ok"}}`.
- [ ] **[P]** Los logs no muestran tokens, sesiones ni URI (las URI se redactan como `***@host`).

## Frontend (`apps/web`)

- [ ] **[O]** `VITE_API_URL` y `VITE_WS_URL` apuntan al backend de producción (`https://…` / `wss://…`). Se incrustan en el build: configurar **antes** de `npm run build -w @party/web` (ver `apps/web/.env.example`; si aún no existe, crearlo con el comando de Fase Q: solo esas dos variables, sin secretos).
- [ ] **[O]** Verificar que el build servido no apunta a `localhost` (abrir la app y crear una sala de prueba).
- [ ] **[R]** Servir el `dist/` por HTTPS con el dominio de `ALLOWED_ORIGINS`.

## Seguridad y operación

- [ ] **[O]** Orígenes HTTP (CORS) y WebSocket restringidos a la misma lista (`ALLOWED_ORIGINS`).
- [ ] **[O]** `ALLOW_NO_ORIGIN=false`.
- [ ] **[O]** Probar crear + unirse desde dos dispositivos/redes distintas.
- [ ] **[O]** Probar reconexión (cerrar y reabrir con la misma sesión).
- [ ] **[R]** Revisar que `/admin/*` sin token responde 401 y que con token válido responde 200.
- [ ] **[R]** Procedimiento de parada (SIGTERM) y rearranque documentado para el alojamiento elegido.

## Contenido editorial (sin Atlas desde aquí)

- [ ] **[O]** Existe contenido publicado suficiente: al menos tantas unidades `published` en modo Familiar como rondas configuradas (el inicio se rechaza si faltan, con mensaje claro).
- [ ] **[O]** Cada unidad tiene 5–10 respuestas propias y cumple `docs/EDITORIAL_GUIDELINES.md`.
- [ ] **[R]** Vista previa de cada unidad revisada en Content Studio antes de publicar.
- [ ] No se importa, aprueba ni publica desde esta fase: todo el contenido lo decide y publica el propietario en Content Studio.

## Riesgos conocidos (ver informes de Fases L–N)

- Sin rate limiting en `room.create`/`room.join`: vigilar creación masiva; la decisión de límites queda pendiente.
- La identidad de jugador vive en `localStorage`: dos pestañas del mismo navegador comparten jugador (por diseño).
- `match.deck_info` es público (conteos del mazo) y `/health` muestra la versión de Mongo: huella mínima aceptada.
