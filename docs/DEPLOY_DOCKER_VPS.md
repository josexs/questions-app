# Despliegue Docker del backend (portable)

Guía para construir y ejecutar el backend de Caos en la Mesa (`apps/server`, Fastify + WebSocket) como contenedor Docker. La misma imagen debe poder ejecutarse en **Render**, un **VPS Linux con Docker** o cualquier plataforma compatible.

> **Estado actual:** Render sigue siendo el entorno de producción. Esta guía prepara la portabilidad; no implica migración.

## Arquitectura

- **1 contenedor / 1 proceso Node.js / 1 réplica** (el estado de salas, sockets y timers vive en memoria).
- Sin Redis, sin base de datos local.
- Frontend en Vercel; MongoDB Atlas externo.
- El proxy/TLS (Traefik, Nginx, Render edge, etc.) es responsabilidad de la infraestructura.

## Construir la imagen localmente

Desde la raíz del monorepo:

```bash
docker build -t caos-backend:local .
```

La imagen es multi-stage: compila workspaces (`@party/domain`, `@party/protocol`, `@party/content`, `@party/server`) y ejecuta el runtime con `node --import tsx dist/index.js` como usuario no root.

## Ejecutar localmente

```bash
docker run --rm -p 3002:3002 \
  -e MONGODB_URI='mongodb+srv://USER:PASS@CLUSTER/...' \
  -e MONGODB_DB='caos_mesa' \
  -e ALLOWED_ORIGINS='http://localhost:5173' \
  -e ALLOW_NO_ORIGIN='true' \
  caos-backend:local
```

Healthcheck:

```bash
curl -s http://localhost:3002/health
```

## Variables de entorno

Configurar por entorno/secrets manager de la plataforma. **No** incluir secretos en la imagen ni en el repo.

| Variable | Requerida | Notas |
|---|---:|---|
| `MONGODB_URI` | sí | URI MongoDB Atlas. El servidor no arranca sin ella. |
| `MONGODB_DB` | no | Por defecto `party`. |
| `HOST` | no | Por defecto `0.0.0.0`. |
| `PORT` | no | Por defecto `3002`. Render/plataformas pueden inyectar `PORT`; la app lo respeta. |
| `LOG_LEVEL` | no | `info` por defecto. |
| `ALLOWED_ORIGINS` | sí (prod) | Orígenes exactos del frontend (CSV), sin `*`. |
| `ALLOW_NO_ORIGIN` | sí (prod) | `false` en producción pública. |
| `TRUST_PROXY` | sí (detrás de proxy) | `true` cuando TLS/forwarded headers los termina el proxy. |
| `WS_MAX_PAYLOAD_BYTES` | no | 16384 por defecto. |
| `RECONNECT_GRACE_MS` | no | 120000 por defecto. |
| `EXPIRY_SWEEP_MS` | no | 30000 por defecto. |
| `ADMIN_COOKIE_NAME` | no | `qm_admin` por defecto. |
| `ADMIN_COOKIE_SECURE` | sí (prod HTTPS) | `true` con HTTPS. |
| `ADMIN_COOKIE_SAMESITE` | sí (cross-site) | `none` si frontend y API están en dominios distintos (requiere Secure). |
| `ADMIN_SESSION_TTL_MS` | no | 43200000 por defecto. |
| `ADMIN_LOGIN_MAX_ATTEMPTS` | no | 10. |
| `ADMIN_LOGIN_WINDOW_MS` | no | 900000. |
| `ADMIN_TOKEN` | no | Legado/transición; preferir auth por usuario admin. |

## Diferencias por entorno

| Aspecto | Render (actual) | VPS Docker genérico |
|---|---|---|
| Puerto | Plataforma inyecta `PORT` | Mapear/publicar puerto o usar proxy interno |
| TLS/HTTPS | Gestionado por Render | Gestionado por proxy (Traefik/Nginx/Caddy) |
| Proxy | Edge de Render | Proxy propio; configurar `TRUST_PROXY=true` |
| WebSockets | Soportado por Render | Proxy debe permitir upgrade y conexiones largas |
| Healthcheck | Configurar `/health` | `HEALTHCHECK` en imagen + proxy/orquestador |
| Logs | Plataforma recoge stdout | Configurar rotación (`--log-opt max-size/max-file`) |
| Secrets | Panel/env de Render | Secret manager/env file fuera del repo |

## GHCR (publicación futura, no activa)

El workflow `.github/workflows/docker-image.yml` está preparado para:
- **build** (sin push) en PR/push a `main` cuando cambian archivos Docker/servidor.
- **publish** a GHCR solo en `release` publicada (evento controlado).

Tags previstos:
- `sha-<commit corto>` (trazabilidad)
- `vX.Y.Z` (release semántica)
- `latest` (solo en release)

No se publica ninguna imagen hasta que se cree una release autorizada. No hay despliegue automático.

Ejemplo de uso futuro (cuando exista imagen publicada):

```bash
docker pull ghcr.io/<OWNER>/caos-backend:vX.Y.Z
docker run --rm -p 3002:3002 \
  -e MONGODB_URI="$MONGODB_URI" \
  -e ALLOWED_ORIGINS="https://YOUR_FRONTEND_DOMAIN" \
  -e ALLOW_NO_ORIGIN=false \
  -e TRUST_PROXY=true \
  -e ADMIN_COOKIE_SECURE=true \
  -e ADMIN_COOKIE_SAMESITE=none \
  ghcr.io/<OWNER>/caos-backend:vX.Y.Z
```

## Migración futura desde Render (sin ejecutar ahora)

1. Publicar imagen versionada (release/tag).
2. Configurar entorno destino con variables/secretos.
3. Desplegar contenedor (1 réplica) detrás de TLS/WSS.
4. Validar `/health`, WS, login admin y flujo de sala.
5. Cambiar `VITE_API_URL`/`VITE_WS_URL` en Vercel al nuevo backend y redeploy.
6. Verificar producción.
7. Retirar Render solo tras ventana estable.

## Rollback

- Revertir `VITE_API_URL`/`VITE_WS_URL` en Vercel al backend Render.
- Detener contenedor nuevo.
- No se requiere migración de datos (MongoDB Atlas permanece igual).

## Limitaciones

- **Una sola instancia**: sockets, timers y mutex están en memoria.
- No escalar horizontalmente.
- El runtime usa `tsx` porque los paquetes workspace exportan TS desde `src`.
