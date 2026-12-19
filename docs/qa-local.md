# QA local de Questions

Cómo jugar una partida real con varios jugadores sin tocar datos reales.

## Requisitos

- Node 22, dependencias instaladas (`npm install` en la raíz).
- Puertos libres: `3200` (servidor QA) y `5174` (frontend QA).
- **No** necesitas credenciales de Atlas ni tocar el `.env`: el entorno QA usa
  MongoDB en memoria y se descarta al terminar.

## Opción A — partida automática (recomendado, 1 comando)

Levanta un servidor aislado, juega una partida completa de 3 jugadores
(protocolo WebSocket real) e imprime el informe paso a paso:

```bash
QA_PORT=3200 npm run qa -w @party/server
```

Todo vive en memoria: al terminar no queda nada. Códigos de salida: `0` todo
superado, `1` algún paso falló (el informe dice cuál).

El servidor QA siembra automáticamente 4 unidades editoriales deterministas y
publicadas (`qa-u-01…04`, modo familiar, 6 respuestas propias cada una) en la
base en memoria antes de arrancar, así que el escenario puede jugar una partida
completa sin tocar Atlas ni los `base-*.json`. Repetir el comando es seguro: el
seed es idempotente (upsert por `_id`, sin duplicados). Esas fixtures son solo
de QA y nunca entran en producción: el arranque normal no siembra nada y la
biblioteca nueva se crea en Content Studio.

## Opción B — jugar manualmente en el navegador

1. Arranca el servidor aislado (deja la terminal abierta):
   ```bash
   QA_PORT=3200 ALLOWED_ORIGINS=http://localhost:5174 npm run qa:server -w @party/server
   ```
   Espera a `[qa] LISTO`.
2. En otra terminal, sirve el frontend apuntando al QA:
   ```bash
   VITE_WS_URL=ws://localhost:3200/ws VITE_API_URL=http://localhost:3200 npx vite --port 5174
   ```
   (desde `apps/web/`; el `vite` de desarrollo ya instalado, sin dependencias nuevas).
3. Abre `http://localhost:5174/`, crea una sala y anota el código.
4. Abre una **ventana privada** (u otro perfil/navegador) en la misma URL y
   entra con el código. Repite para cada jugador extra: cada ventana tiene su
   propia sesión, alias y estado.
5. Como anfitrión puedes editar la configuración en el lobby
   ("Editar configuración" → Guardar), empezar, jugar, votar y pedir revancha.
6. Alternativa a ventanas manuales: bots que juegan solos en tu sala
   (útil para llegar rápido al final y probar la revancha):
   ```bash
   npm run playtest:bots -- --room CODIGO --bots 2 --url ws://localhost:3200/ws --stay
   ```
   `--stay` los deja en sala al terminar para que puedas pedir revancha.
   Sin `--stay`, salen al terminar. Ctrl+C para detenerlos (salen limpio).

## Opción C — E2E de navegador (Playwright)

Infraestructura mínima de pruebas reales de navegador: Vite + servidor QA +
MongoDB en memoria, con Chromium headless.

```bash
npm run install:browsers -w @party/e2e   # una vez
npm run test:e2e
```

Detalles, puertos y limitaciones: `apps/e2e/README.md`.

## Detener y reiniciar

- `Ctrl+C` en cada terminal. El servidor aislado apaga MongoDB en memoria:
  **no hay nada que limpiar ni credenciales que rotar**.
- Para empezar de cero, repite el paso 1: cada arranque crea una base
  aislada nueva (`qa_<timestamp>`).
- El servidor de desarrollo normal (`npm run dev:server`, Atlas) no se toca;
  si usa el puerto 3002, el QA usa el 3200 por defecto.

## Qué es aislado y qué no se toca

| Recurso | QA |
|---|---|
| MongoDB Atlas (`questions`) | No se usa ni se toca |
| SQLite original y backup (`apps/server/data/`) | No se tocan ni se leen: el importador SQLite se retiró; el servidor QA no los usa |
| `packages/content/packs/base-*.json` | Solo lectura |
| Datos de prueba | Viven en la BD en memoria y se descartan al apagar |
| `.env` | Solo se lee; el QA sobrescribe en memoria `MONGODB_URI`/`MONGODB_DB`/`PORT` |

## Limitaciones conocidas

- Los bots salen de la sala al terminar salvo `--stay`; con un solo jugador
  conectado la revancha se rechaza correctamente (mínimo 2 conectados).
- `playtest-bots` no tiene flag de navegador: es CLI. Para E2E con navegador
  real (Playwright) haría falta instalar navegadores (~500 MB); el E2E por
  WebSocket cubre el mismo protocolo que usa la interfaz.
