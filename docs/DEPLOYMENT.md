# Despliegue — Vercel (web) + Render (server) + MongoDB Atlas

Objetivo: desplegar `apps/web` en Vercel y `apps/server` en Render, con
auto-deploy al hacer push/merge en `main` (GitHub). Este documento describe la
configuración necesaria; no crea recursos ni modifica dashboards por sí mismo.

Relacionado: `.env.example`, `docs/PRIVATE_BETA_CHECKLIST.md`,
`docs/adr/0002-mongodb-atlas.md`, `vercel.json`, `render.yaml`.

## Resumen

| Componente | Plataforma | Rama producción | Trigger |
| --- | --- | --- | --- |
| Web (`apps/web`, Vite SPA) | Vercel | `main` | Git integration (auto-deploy on push) |
| API/WS (`apps/server`, Fastify) | Render | `main` | Git integration / Blueprint (`autoDeployTrigger: commit`) |
| Base de datos | MongoDB Atlas | n/a | externa (no se despliega) |

Referencia observada: `nomecontroles` usa la misma topología (Vercel + Render
+ Atlas), pero allí Render tenía auto-deploy desactivado y Vercel se operó
también por CLI. Aquí el objetivo es auto-deploy en push a `main`.

## 1. Vercel (frontend)

Configurar en el dashboard del proyecto Vercel (Git integration):

- **Repositorio:** `josexs/questions-app`
- **Production Branch:** `main`
- **Root Directory:** raíz del repo (el `vercel.json` actual vive en raíz).
- **Framework Preset:** Vite
- **Install Command:** `npm ci`
- **Build Command:** `npm run build -w @party/web`
- **Output Directory:** `apps/web/dist`

Notas:
- `apps/web` no depende de paquetes `@party/*`; no hace falta compilar el
  monorepo completo para el front.
- El routing usa hash (`#/admin`), no hace falta rewrite SPA a `index.html`.
- Las variables `VITE_*` se incrustan en el build: cualquier cambio requiere
  redeploy.

### Variables de entorno (Vercel, Production)

Nombres (valores en dashboard, nunca en repo):

- `VITE_API_URL` = URL HTTPS pública del backend (p. ej. `https://<render-service>.onrender.com`)
- `VITE_WS_URL` = URL WSS del backend (`wss://<render-service>.onrender.com/ws`)
- `VITE_SITE_URL` = URL pública del front (opcional; hay valor por defecto en `apps/web/vite.config.ts`)

### `vercel.json`

El `vercel.json` de raíz reescribe `/api/:path*` hacia el servicio Render
actual (`questions-server-vu0d.onrender.com`). Esta rewrite solo cubre HTTP
(no WebSocket) y tiene el host hardcodeado. Si el host de Render cambia, hay
que actualizarla. El cliente hoy usa `VITE_API_URL`/`VITE_WS_URL` directas;
mantener ambas configuraciones coherentes.

## 2. Render (backend)

Configurar en el dashboard de Render o mediante Blueprint (`render.yaml` en la
raíz). El `render.yaml` incluido no contiene secretos (`sync: false`).

- **Tipo:** Web Service (Node)
- **Branch:** `main`
- **Auto Deploy:** On Commit (`autoDeployTrigger: commit`). Alternativa más
  conservadora: `checksPass` (solo despliega si pasan los checks de GitHub).
- **Root Directory:** raíz del repo (monorepo con workspaces npm).
- **Build Command:** `npm ci && npm run build -w @party/domain && npm run build -w @party/protocol && npm run build -w @party/content && npm run build -w @party/server`
- **Start Command:** `npm start -w @party/server`
- **Health Check Path:** `/health`
- **Runtime:** Node 22 (`.nvmrc`)

Notas:
- El `build` de raíz también compila web y playtest-bots; para el server no es
  necesario.
- El start usa `node --import tsx dist/index.js` (ver `apps/server/package.json`).
- El servidor falla al arrancar si falta `MONGODB_URI` (por diseño).
- En plan Free, el servicio puede dormir por inactividad (cold start).

### Variables de entorno (Render, dashboard)

Nombres (valores en dashboard, nunca en repo). Referencia completa en
`.env.example` y `docs/PRIVATE_BETA_CHECKLIST.md`.

Mínimas para producción:

- `NODE_ENV=production`
- `HOST=0.0.0.0`
- `PORT` (lo inyecta Render; no fijar manualmente)
- `LOG_LEVEL=info`
- `MONGODB_URI` (secreto)
- `MONGODB_DB`
- `ALLOWED_ORIGINS` (orígenes exactos del front, separados por coma, sin `*`)
- `ALLOW_NO_ORIGIN=false`
- `TRUST_PROXY=true`
- `ADMIN_COOKIE_SAMESITE=none` (si front y API están en sitios distintos)
- `ADMIN_COOKIE_SECURE=true` (obligatorio con `SameSite=none`)

Revisar también: `ADMIN_COOKIE_NAME`, `ADMIN_SESSION_TTL_MS`,
`ADMIN_LOGIN_MAX_ATTEMPTS`, `ADMIN_LOGIN_WINDOW_MS`, `RECONNECT_GRACE_MS`,
`EXPIRY_SWEEP_MS`, `WS_MAX_PAYLOAD_BYTES`.

## 3. GitHub Actions (CI, no deploy)

Los workflows existentes no despliegan:
- `.github/workflows/ci.yml`: typecheck/test/build en PR y push a `main`.
- `.github/workflows/build.yml`: SonarCloud en push a `main`.

El deploy lo dispara la integración Git nativa de Vercel/Render al detectar
commits en `main`. No se añade workflow de deploy para no duplicar
mecanismos ni manejar credenciales de plataforma en GitHub.

## 4. Orden de activación recomendado

1. Confirmar que el servicio Render existe y responde `/health` con la config
   de producción.
2. Confirmar variables de entorno en Render (especialmente `MONGODB_URI`,
   `ALLOWED_ORIGINS`, cookies/admin).
3. Conectar repo en Render con branch `main` y Auto Deploy activado.
4. Confirmar proyecto Vercel conectado al repo, Production Branch `main`,
   comandos/output como arriba.
5. Confirmar variables `VITE_API_URL`/`VITE_WS_URL` en Vercel.
6. Hacer un push/merge a `main` y verificar en ambos dashboards que el deploy
   se disparó por el commit esperado.
7. Ejecutar smoke test (ver `docs/PRIVATE_BETA_CHECKLIST.md` §9).

## 5. Verificación / rollback

- Verificar commit desplegado en el dashboard de cada plataforma (no asumir por
  el push).
- Vercel: rollback al deployment anterior desde dashboard.
- Render: redeploy/rollback al deploy anterior desde dashboard.
- No hay migraciones destructivas de DB en este flujo; la reconciliación de
  arranque es aditiva (`docs/PRIVATE_BETA_CHECKLIST.md`).

## 6. Qué NO hace este cambio de repo

- No conecta Vercel/Render a GitHub (requiere acceso a los dashboards).
- No crea ni modifica secretos/env vars en las plataformas.
- No toca MongoDB Atlas ni datos de producción.
- No activa deploys por sí mismo: solo deja lista la configuración declarativa
  (`render.yaml`) y la documentación.
