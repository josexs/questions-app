# E2E de navegador (`apps/e2e`)

Pruebas de extremo a extremo con Playwright, la aplicación web real y el
servidor QA real (MongoDB en memoria). No usa Atlas, Render ni Vercel.

## Requisitos

- Node.js 22+ y dependencias instaladas (`npm install` en la raíz).
- Chromium de Playwright instalado.

## Instalar Chromium

```bash
npm run install:browsers -w @party/e2e
# equivale a: npx playwright install chromium
```

## Ejecutar

```bash
npm run test:e2e          # desde la raíz
npm run test:headed -w @party/e2e   # con navegador visible
npm run report -w @party/e2e        # abre el informe HTML
```

La configuración arranca y para automáticamente:

| Servicio                    | Puerto  | Origen                               |
| --------------------------- | ------- | ------------------------------------ |
| Vite (frontend real)        | 5174    | `npm run dev -w @party/web`          |
| Backend QA (WebSocket real) | 3200    | `npm run qa:server -w @party/server` |
| MongoDB                     | efímero | `mongodb-memory-server` del QA       |

`reuseExistingServer: false` y `strictPort`: si el puerto está ocupado, el test
falla en vez de usar un servidor ajeno.

## Datos de prueba

El servidor QA siembra 4 unidades familiares publicadas (`qa-u-01…04`, 6
respuestas cada una) en una base en memoria. Cada test crea su propia sala; la
base se descarta al terminar. No hay contenido de producción.

## Cobertura actual

- Smoke de infraestructura: carga, crear sala, unirse desde otro contexto y código inexistente.
- `match.spec.ts`: partida completa de 3 jugadores, revelado anónimo, votos
  cruzados, empate, resumen final y revancha.
- `voting.spec.ts`: autovoto permitido con exactamente 2 votantes elegibles,
  rechazado con 3, y anonimato/recuento antes y después de cerrar la votación.
- `reconnect.spec.ts`: recarga del anfitrión en lobby, recarga de invitado en
  partida (conserva respuesta) y cierre/reapertura de pestaña con la misma
  sesión.
- `multi-tab.spec.ts`: pestaña duplicada del anfitrión (desvinculación segura)
  y del invitado (takeover sin duplicar jugador).
- `terminal.spec.ts`: sala llena con aviso al lobby, y sala iniciada/terminada
  rechazando nuevas entradas.

## Integración continua

El job `e2e` de `.github/workflows/ci.yml` ejecuta `npm run test:e2e` en cada
PR y en `main`, con Chromium instalado y sin secretos. Si falla, sube como
artefactos (`retention-days: 7`) el informe HTML y `test-results/` (trazas,
capturas, vídeos y logs).

## Artefactos

- `test-results/` — trazas, capturas, vídeos y logs (`backend.log`,
  `frontend.log`).
- `playwright-report/` — informe HTML.

Ambos están ignorados por Git.

## Limitaciones

- Solo Chromium.
- La sala expirada no se cubre en navegador (requiere esperar la gracia de
  reconexión o un hook de servidor); sí está cubierta en tests de servidor.
- Sin viewport móvil dedicado.
- La ejecución es serial (`workers: 1`) por compartir un único backend QA.
