# Checklist de beta privada — Caos en la Mesa

Documento operativo para preparar una beta privada. No contiene secretos ni
identificadores reales: los valores se configuran en el entorno de producción.

Este documento describe **qué comprobar**, no lo que ya se ha comprobado. Una
casilla marcada sin evidencia (comando ejecutado, captura o fecha) sigue siendo
una tarea pendiente.

Leyenda:

- **[O]** obligatorio.
- **[R]** recomendado.
- **[P]** requiere acceso a producción o credenciales: no puede validarse
  desde el repositorio.
- **[D]** documentado en el código o en la configuración del repo; no implica
  que el entorno real esté comprobado.

## 0. Principios

- Nunca pegar secretos en el repositorio, en capturas o en mensajes del juego.
  Las variables de producción viven en el panel del alojamiento.
- Producción no comparte base de datos con desarrollo.
- El servidor es la autoridad de la partida; el cliente solo representa el
  estado que recibe.
- Si una comprobación necesita credenciales, se deja marcada como pendiente
  hasta que alguien la ejecute y lo documente.

## 1. Backend (`apps/server`)

Configuración leída por `apps/server/src/config.ts`. Los valores por defecto
están en código; en producción se fijan explícitamente.

- [ ] **[O]** `MONGODB_URI` apunta a MongoDB Atlas, la única base de datos de
      producción aprobada (ADR 0002). Sin URI válida el servidor no arranca:
      falla con un error explícito, sin fallback local.
- [ ] **[O]** `MONGODB_DB` fijada y distinta de la de desarrollo.
- [ ] **[O]** `ALLOWED_ORIGINS` contiene los orígenes exactos del frontend
      (esquema + dominio + puerto si lo hay, separados por comas, sin `*`). El
      arranque rechaza comodines.
- [ ] **[O]** `ALLOW_NO_ORIGIN=false` en producción.
- [ ] **[O]** `NODE_ENV=production` o `ADMIN_COOKIE_SECURE=true` explícito:
      con `ADMIN_COOKIE_SAMESITE=none` y `Secure` desactivado el arranque falla.
- [ ] **[O]** `ADMIN_COOKIE_SAMESITE=none` si el frontend y la API están en
      sitios distintos (por ejemplo, Vercel + Render); `lax` si comparten sitio.
      Con `none`, `ADMIN_COOKIE_SECURE=true` es obligatorio.
- [ ] **[R]** `TRUST_PROXY=true` detrás de Render o de cualquier proxy TLS.
      Afecta a `req.ip` y al rate limit del login: sin él, los clientes pueden
      compartir la IP del proxy y los límites se aplican al conjunto.
- [ ] **[R]** `ADMIN_COOKIE_NAME` (por defecto `qm_admin`),
      `ADMIN_SESSION_TTL_MS` (12 h por defecto), `ADMIN_LOGIN_MAX_ATTEMPTS` (10) y
      `ADMIN_LOGIN_WINDOW_MS` (15 min) revisados.
- [ ] **[R]** `LOG_LEVEL=info` (o `warn`) y `PORT` según el alojamiento.
      `HOST` ya vale `0.0.0.0` por defecto: fíjalo solo si el alojamiento lo
      sobrescribe.
- [ ] **[R]** `RECONNECT_GRACE_MS` (120 s por defecto),
      `EXPIRY_SWEEP_MS` (30 s) y `WS_MAX_PAYLOAD_BYTES` (16 KB) revisados.
- [ ] **[R]** `WS_HEARTBEAT_MS` (30 s por defecto; 0 lo desactiva) y
      `APP_VERSION` (versión/commit desplegado para los logs de diagnóstico)
      revisados. Ciclo de vida: `docs/SESSION_LIFECYCLE.md`.
- [ ] **[P]** Arranque comprobado: logs `Server listening` y
      `match decks loaded from published studio cards`.
- [ ] **[P]** `GET /health` responde
      `{"status":"ok","service":"party-server","version":"<app>","checks":{"db":"ok","mongo":{"version":"<mongo>"}}}`.
- [ ] **[P]** Los logs no muestran tokens, sesiones, contraseñas ni URIs
      (las URIs se redactan como `***@host`).

Nota sobre `ADMIN_TOKEN`: es el token legado de transición. Si se configura,
sigue autenticando como `owner`, pero **no sustituye al login de la UI**. No es
el método principal y debe retirarse cuando la sesión por cookie esté validada.

## 2. MongoDB Atlas

- [ ] **[P]** Clúster y base de producción accesibles desde el backend.
- [ ] **[P]** Usuario de base de datos con permisos `readWrite` limitados a la
      base del juego (mínimo privilegio), sin reutilizar credenciales de otros
      proyectos.
- [ ] **[P]** IP allowlist de Atlas incluye la salida del backend (Render u
      otro alojamiento). Si cambia la IP de salida, hay que revisarla.
- [ ] **[P]** Límites del plan (almacenamiento, conexiones, backups/export)
      revisados en la UI de Atlas: los números cambian y no se fijan aquí.
- [ ] **[P]** Migraciones de índices aplicadas al arrancar (`schema_migrations`
      en la base). Son aditivas e idempotentes.
- [ ] **[P]** La base contiene la biblioteca editorial esperada y no contenido
      legado reintroducido. Una base vacía es válida: permanece vacía hasta que se
      publique contenido en Content Studio.
- [ ] **[R]** Procedimiento de backup y restauración probado (ver §8).

## 3. Autenticación administrativa

La UI editorial está en `#/admin` (o `/admin`). La autenticación principal es
usuario + contraseña, con sesión en cookie HttpOnly; las contraseñas se guardan
con Argon2id y los tokens de sesión como hash.

- [ ] **[P]** Primer administrador creado con el script real (desde la raíz del
      repo, apuntando a producción con un fichero de entorno seguro, nunca con
      credenciales en la línea de comandos):

  ```bash
  node --env-file=/ruta/segura/produccion.env \
    apps/server/scripts/create-admin.mjs --username <usuario>
  # opcional: --role editor
  ```

  La contraseña se pide por stdin (sin eco). `ADMIN_BOOTSTRAP_PASSWORD` solo
  debe usarse en un entorno controlado y nunca quedar en historial.

- [ ] **[P]** Login en `#/admin` con ese usuario: la cookie se crea HttpOnly y
      `GET /admin/auth/me` devuelve el usuario.
- [ ] **[P]** `owner` puede publicar, gestionar usuarios y cambiar el baseline
      de métricas. `editor` trabaja en la biblioteca y propuestas, pero **no**
      publica, no gestiona usuarios y no muta el baseline.
- [ ] **[P]** Logout revoca la sesión y borra la cookie.
- [ ] **[R]** Contraseña inicial cambiada tras el primer acceso.
- [ ] **[R]** Probado en el navegador objetivo (Chrome/Safari). Si el navegador
      bloquea cookies de terceros, el login cross-site puede no persistir: valora
      servir la API bajo el mismo sitio o validar el flujo con el rewrite `/api` de
      Vercel.

## 4. CORS y WebSocket

- [ ] **[O]** La lista de `ALLOWED_ORIGINS` es idéntica para HTTP y WebSocket.
- [ ] **[O]** Sin `*` y sin orígenes de desarrollo en producción.
- [ ] **[O]** `ALLOW_NO_ORIGIN=false` en producción.
- [ ] **[P]** Una pestaña del frontend desplegado conecta por WebSocket.
- [ ] **[P]** El login administrativo (POST) se acepta con el `Origin` del
      frontend; un `Origin` ausente o no listado se rechaza.
- [ ] **[R]** En local, el QA de protocolo y los bots no envían `Origin`:
      mantén `ALLOW_NO_ORIGIN=true` en desarrollo o el script fallará. Si usas un
      frontend QA en otro puerto, añádelo a `ALLOWED_ORIGINS`.

## 5. Frontend (`apps/web`)

- [ ] **[O]** `VITE_API_URL` apunta al backend de producción
      (`https://…`) y `VITE_WS_URL` al WebSocket (`wss://…/ws`). Se incrustan en el
      build: deben estar disponibles en el **contexto de build de `apps/web`**
      (por ejemplo `apps/web/.env.local` o el entorno del job de build). El
      `.env` de la raíz lo lee el servidor; **no** es la ubicación válida para
      configurar el frontend.
- [ ] **[R]** `VITE_SITE_URL` con el dominio público del frontend (canonical y
      Open Graph). Si falta, `vite.config.ts` usa la URL por defecto del repo.
- [ ] **[O]** Verificar que el build servido no apunta a `localhost`
      (abrir la app y crear una sala de prueba).
- [ ] **[R]** Servir el frontend por HTTPS en el dominio incluido en
      `ALLOWED_ORIGINS`.
- [ ] **[R]** Referencia local: `apps/web/.env.example` (solo ejemplos, sin
      secretos).
- [ ] **[P]** Configuración del proyecto Vercel revisada: directorio del
      frontend, comando de build (`npm run build -w @party/web`) y salida
      (`apps/web/dist`).

Nota: `vercel.json` incluye un rewrite `/api/*` hacia el backend, pero el
cliente usa `VITE_API_URL` directamente. Elige una estrategia (URL directa o
`/api`) y valida cookies y WebSocket. El rewrite no cubre WebSocket.

## 6. Health check

- [ ] **[P]** `GET /health` del backend desplegado responde `status: ok` y
      `checks.db: ok`.
- [ ] **[R]** Usado como sonda del alojamiento y como primera comprobación tras
      cada despliegue.

`/health` expone la versión de MongoDB: huella mínima aceptada, no añadir más
detalles sensibles.

## 7. Contenido editorial

- [ ] **[O]** Hay al menos tantas unidades `published` por modo como rondas se
      quieran jugar. El motor lo valida al iniciar y rechaza con un mensaje claro.
      Por defecto son 10 rondas; la UI limita las rondas al mazo disponible (máx.
      15 en pantalla).
- [ ] **[O]** Cada unidad tiene 5–10 respuestas propias y cumple
      `docs/EDITORIAL_GUIDELINES.md`. El modo Adulto solo usa contenido adulto y el
      Familiar nunca lo recibe.
- [ ] **[R]** Vista previa de cada unidad en Content Studio antes de publicarla
      (ver `docs/EDITORIAL_GUIDELINES.md` §6).
- [ ] **[P]** Comprobado en Content Studio (filtro `published`) o en la pista
      «Mazo X: N unidades publicadas» de la pantalla de crear sala.
- [ ] **[R]** Margen suficiente para no repetir preguntas durante una sesión.
- [ ] **[P]** Sesión de playtest con personas reales (ver
      `docs/PLAYTEST_PROTOCOL.md`).

No se importa, aprueba ni publica desde este checklist: todo el contenido lo
decide y publica el propietario en Content Studio.

## 8. Despliegue, parada y recuperación

- [ ] **[D]** Build del monorepo: `npm ci && npm run build`.
- [ ] **[D]** Arranque del backend desde la raíz:
      `npm start -w @party/server` (equivale a `node --import tsx dist/index.js`
      dentro de `apps/server`). El `postbuild` verifica que el comando de
      producción resuelve los paquetes `@party/*`.
- [ ] **[P]** Backend y frontend desplegados con las variables de §1 y §5.
- [ ] **[P]** Parada ordenada (SIGTERM/SIGINT) y rearranque probados en el
      alojamiento.
- [ ] **[P]** Tras un reinicio, las sesiones huérfanas se reconcilian y las
      partidas en curso se reanudan desde el estado persistido
      (`restart-reconciliation`).
- [ ] **[P]** Rollback documentado: versión anterior del servicio + backup
      previo de la base. No se ejecuta sobre producción sin aprobación explícita.

### Backup y restauración

Requiere MongoDB Database Tools. Guardar fuera del repositorio, cifrado, con
retención definida.

```bash
# Backup (no imprime la URI)
mongodump --uri="$MONGODB_URI" --db="$MONGODB_DB" \
  --gzip --archive=/ruta/segura/caos-$(date +%Y%m%d-%H%M).archive

# Restauración SOLO en una base aislada, nunca directamente en producción
mongorestore --uri="<uri-de-la-base-aislada>" --gzip \
  --archive=/ruta/segura/caos-YYYYMMDD-HHMM.archive \
  --nsFrom="$MONGODB_DB.*" --nsTo="caos_restore.*"
```

- [ ] **[P]** Backup manual ejecutado y almacenado fuera del repo.
- [ ] **[P]** Restauración probada en una base aislada y servidor levantado
      contra ella.
- [ ] **[P]** Retención y responsable del backup acordados.

## 9. Smoke test tras el despliegue

- [ ] **[P]** Dos dispositivos o redes distintas crean y se unen a una sala.
- [ ] **[P]** Partida completa: responder, votar, resultados, resumen final.
- [ ] **[P]** Recarga/reconexión en mitad de partida conserva la vista.
- [ ] **[P]** Revancha desde el anfitrión y espera del invitado.
- [ ] **[P]** Login admin en producción y verificación de que los mazos cargan
      las unidades publicadas (sin publicar contenido de prueba en la
      biblioteca real).
- [ ] **[P]** Logs sin secretos y `/health` en verde.

## 10. Riesgos conocidos

- Sin rate limiting en `room.create` / `room.join`: vigilar creación masiva; la
  decisión de límites sigue pendiente.
- La identidad de jugador vive en `localStorage`: dos pestañas del mismo
  navegador comparten jugador. `tab-session.ts` coordina cuando el navegador
  ofrece Web Locks/BroadcastChannel y tiene fallbacks si faltan; en el peor
  caso el servidor cierra el socket duplicado (4001) y no se reconecta en bucle.
- `match.deck_info` es público (conteos del mazo) y `/health` muestra la
  versión de Mongo: huella mínima aceptada.
- No hay TTL ni limpieza automática de salas/partidas/histórico antiguos.
- El E2E de navegador corre en CI con Chromium; no cubre dispositivo móvil
  físico ni sala expirada en navegador.
- Las cookies de admin cross-site pueden ser bloqueadas por el navegador
  (terceros). Validar en el navegador objetivo.
