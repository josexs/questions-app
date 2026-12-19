# Despliegue Docker del backend (VPS) — Caos en la Mesa

Documento operativo para ejecutar el backend (`apps/server`, Fastify + WebSocket) en Docker. El frontend sigue en Vercel y la base de datos en MongoDB Atlas.

## Arquitectura

- **1 contenedor / 1 proceso Node.js / 1 réplica** (el estado de salas, sockets y timers vive en memoria).
- Sin Redis, sin base de datos local.
- Exponer solo detrás de un reverse proxy con TLS (HTTPS/WSS).

## Construir la imagen

Desde la raíz del monorepo:

```bash
docker build -t caos-backend:local .
```

La imagen es multi-stage: compila workspaces (`@party/domain`, `@party/protocol`, `@party/content`, `@party/server`) y ejecuta el runtime con `node --import tsx dist/index.js` como usuario no root.

## Variables de entorno (runtime)

Configurar por entorno/secrets manager del VPS. **No** incluir secretos en la imagen ni en el repo.

| Variable | Requerida | Notas |
|---|---:|---|
| `MONGODB_URI` | sí | URI MongoDB Atlas. El servidor no arranca sin ella. |
| `MONGODB_DB` | no | Por defecto `party`. |
| `HOST` | no | Por defecto `0.0.0.0` (adecuado dentro del contenedor). |
| `PORT` | no | Por defecto `3002`. |
| `LOG_LEVEL` | no | `info` por defecto. |
| `ALLOWED_ORIGINS` | sí (prod) | Orígenes exactos del frontend (CSV), sin `*`. |
| `ALLOW_NO_ORIGIN` | sí (prod) | Usar `false` en producción. |
| `TRUST_PROXY` | sí (prod) | `true` detrás de proxy TLS. |
| `WS_MAX_PAYLOAD_BYTES` | no | 16384 por defecto. |
| `RECONNECT_GRACE_MS` | no | 120000 por defecto. |
| `EXPIRY_SWEEP_MS` | no | 30000 por defecto. |
| `ADMIN_COOKIE_NAME` | no | `qm_admin` por defecto. |
| `ADMIN_COOKIE_SECURE` | sí (prod) | `true` con HTTPS. |
| `ADMIN_COOKIE_SAMESITE` | sí (prod cross-site) | `none` si frontend y API están en dominios distintos (requiere Secure). |
| `ADMIN_SESSION_TTL_MS` | no | 43200000 por defecto. |
| `ADMIN_LOGIN_MAX_ATTEMPTS` | no | 10. |
| `ADMIN_LOGIN_WINDOW_MS` | no | 900000. |
| `ADMIN_TOKEN` | no | Legado/transición; preferir auth por usuario admin. |

Ejemplo (placeholders, sin secretos):

```bash
docker run --rm -p 3002:3002 \
  -e MONGODB_URI='mongodb+srv://USER:PASS@CLUSTER/...' \
  -e MONGODB_DB='caos_mesa' \
  -e ALLOWED_ORIGINS='https://YOUR_FRONTEND_DOMAIN' \
  -e ALLOW_NO_ORIGIN='false' \
  -e TRUST_PROXY='true' \
  -e ADMIN_COOKIE_SECURE='true' \
  -e ADMIN_COOKIE_SAMESITE='none' \
  caos-backend:local
```

## Healthcheck

- HTTP `GET /health` devuelve `200` con estado `ok/degraded` según DB.
- El Dockerfile incluye `HEALTHCHECK` sobre `/health`.
- El reverse proxy puede usar la misma ruta.

## WebSockets

- Endpoint: `/ws` (mismo puerto que HTTP).
- El proxy debe soportar upgrade WebSocket y conexiones largas.
- Configurar `TRUST_PROXY=true` y `ALLOWED_ORIGINS` con el origen real del frontend.

## Apagado ordenado

El proceso maneja `SIGINT/SIGTERM`: cierra Fastify, limpia timers/sockets del hub y cierra MongoDB. Usar stop normal de Docker (`SIGTERM`) y dar tiempo de drenaje.

## Limitaciones

- **Una sola instancia**: sockets, timers y mutex están en memoria.
- No usar escalado horizontal ni múltiples réplicas.
- Si el proceso reinicia, los clientes WS deben reconectar (la sesión/match se rehidrata desde Mongo).

## Verificación local mínima

```bash
# Build imagen
docker build -t caos-backend:local .

# Arranque (requiere MongoDB accesible)
docker run --rm -p 3002:3002 \
  -e MONGODB_URI="$MONGODB_URI" \
  -e MONGODB_DB="caos_mesa" \
  -e ALLOWED_ORIGINS="http://localhost:5173" \
  -e ALLOW_NO_ORIGIN="false" \
  caos-backend:local

# Health
curl -s http://localhost:3002/health
```

Para pruebas sin MongoDB real usar los tests existentes del repo (`npm test`), que usan infraestructura de test aislada.
