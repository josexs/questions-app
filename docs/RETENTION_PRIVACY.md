# Retención y privacidad

Documento operativo de los datos de jugadores de Caos en la Mesa. La fuente de
verdad del comportamiento es el código; aquí se resume qué se guarda, cuándo se
borra y cómo se activa o se ejecuta una purga.

## 1 · Inventario de datos

MongoDB (`apps/server/src/db/store.ts`, `mongo.ts`):

| Colección                        | Contenido                                                             |
| -------------------------------- | --------------------------------------------------------------------- |
| `rooms`                          | código, configuración, estado, `hostPlayerId`, actividad              |
| `players`                        | alias, alias normalizado, conexión, aceptación +18                    |
| `sessions`                       | hash del token, `playerId`, `roomId`, deadline de reconexión          |
| `matches`                        | estado completo de la partida: alias, respuestas, votos, puntos       |
| `match_history`                  | partida terminada archivada al pedir revancha (`_id` = id de partida) |
| `question_ratings`               | 👍/👎 por `matchId`, `questionCardId` y `playerId`                    |
| `admin_users` / `admin_sessions` | cuentas y sesiones del equipo editorial                               |
| `studio_*` / `metrics_settings`  | contenido editorial y configuración                                   |

No hay colección de eventos de métricas: las métricas se calculan al vuelo desde
las anteriores. Los logs técnicos viven en el alojamiento (Render), fuera de la
base de datos.

## 2 · Política de retención

`DEFAULT_RETENTION_POLICY` (`apps/server/src/services/retention.ts`):

| Elemento                          | Plazo                   | Acción           |
| --------------------------------- | ----------------------- | ---------------- |
| Sala `waiting` inactiva           | 24 h                    | marcar `expired` |
| Sala `expired`                    | 7 d                     | purgar           |
| Sala `finished`                   | 7 d                     | purgar           |
| `matches` de la sala              | con la sala             | cascada          |
| `players` / `sessions` de la sala | con la sala             | cascada          |
| `question_ratings`                | con la partida          | cascada          |
| `match_history`                   | 90 d desde el archivado | purgar           |
| `question_ratings` de historial   | con el historial        | cascada          |
| `admin_sessions` caducadas        | al caducar              | purgar           |
| Sala `in_progress`                | nunca                   | conservar        |
| Ventana de reconexión             | 120 s                   | mínimo validado  |

Los mínimos no pueden reducirse por configuración: `waiting >= 24 h`,
`expired/finished >= 7 d`, `historial >= 90 d` y `reconexión >= 120 s`.
`RECONNECT_GRACE_MS` ahora **rechaza** valores por debajo de 120 000 ms al
arrancar (`apps/server/src/config.ts`).

### Diferencia entre caducidad y borrado

- **Caducidad (24 h):** la sala pasa a `expired`; los datos siguen ahí.
- **Borrado (7 d):** se purga la sala y sus hijos. La vida total puede ser de
  hasta ~8 días desde la última actividad.
- Una sala que se queda sin jugadores se marca `expired` antes (no a las 24 h);
  el plazo de 24 h es el máximo del caso `waiting`.

## 3 · Mecanismos

- **Barrido de retención** (`runRetentionSweep`,
  `apps/server/src/services/retention-sweep.ts`), programado cada
  `RETENTION_SWEEP_MS`. Borra en cascada sala → partida → jugadores → sesiones →
  valoraciones, purga historial y sesiones admin caducadas, y repara huérfanos.
- **Expiry sweep** (`EXPIRY_SWEEP_MS`, por defecto 30 s): aplica la ventana de
  reconexión, revoca sesiones caducadas, marca jugadores `left` y salas vacías
  `expired`. **No borra documentos**; ese trabajo es del barrido de retención.
- **Sin TTL**: no hay ningún índice `expireAfterSeconds`. Los índices sobre
  fechas son normales. Los TTL de Mongo no respetan candados y podrían borrar
  sesiones en reconexión.

### Configuración (sin tocar producción)

| Variable                    | Por defecto             | Efecto                                     |
| --------------------------- | ----------------------- | ------------------------------------------ |
| `RETENTION_SWEEP_MS`        | `0` (24 h en producción) | `0` desactiva todo el barrido              |
| `RETENTION_DRY_RUN`         | `true` (`false` en producción) | decide y cuenta, pero no borra       |
| `RETENTION_SINGLE_INSTANCE` | `false` (`true` en producción) | sin `true`, la purga real queda en dry-run |

En producción (`NODE_ENV=production`) no hace falta configurar nada: el barrido corre a diario y borra de verdad. Las variables siguen existiendo como override y como interruptor de emergencia; en desarrollo y tests la retención permanece apagada.

Con `RETENTION_SWEEP_MS=0` no se ejecuta ninguna purga: los datos permanecen
hasta intervención manual. La activación en producción es una fase aparte y no
forma parte de este cambio.

## 4 · Valoraciones (`question_ratings`)

Se guardan por partida (`matchId` = `MatchState.id`) y se mantienen mientras la
partida está vigente. Se borran:

1. al purgar la sala (partida actual e historial archivado de esa sala),
2. al purgar el historial a los 90 días,
3. al limpiar huérfanos de una sala desaparecida,
4. al limpiar valoraciones huérfanas heredadas cuyo `matchId` ya no existe ni como partida vigente ni como historial (lote limitado; en dry-run solo se cuentan y se revalida antes de borrar).

Los agregados `studio_question_stats` son no personales y pueden quedar
desfasados; el endpoint admin de reconciliación los recalcula. No se guardan
referencias a `playerId`/`matchId` de partidas eliminadas.

## 5 · Purga anticipada (petición de borrado)

Ruta administrativa existente, **solo owner**:

```
POST /admin/rooms/purge
Origin: <origen permitido>
Cookie: qm_admin=<sesión>
Content-Type: application/json

{ "code": "K7M2PQ", "confirmCode": "K7M2PQ", "allowInProgress": false }
```

- La autorización es la sesión admin (cookie httpOnly) más el chequeo de
  `Origin` que ya protege las mutaciones de cookie. El código de sala solo
  identifica el recurso: no autoriza nada.
- `confirmCode` debe repetir el código.
- Una partida `in_progress` responde 409 salvo `"allowInProgress": true`.
- La respuesta solo lleva recuentos; el log registra código de sala, id de admin
  y recuentos, nunca alias ni contenido.
- Borra valoraciones, historial archivado, partida, jugadores y sesiones; la sala se borra al final. Un fallo parcial deja la sala viva y marcada, así que la petición puede reintentarse por código (los borrados son idempotentes y los ids capturados no se amplían).

Procedimiento del operador:

1. Verifica que la solicitud es legítima y que la sala no está jugando.
2. Inicia sesión en el Content Studio con una cuenta **owner**.
3. Ejecuta la petición (curl o consola del navegador) contra el host de la API.
4. Comprueba los recuentos y que la sala ya no existe.

Último recurso, acceso directo a MongoDB: respeta el mismo orden y cascada
(`rooms` → `matches` → `players` → `sessions` → `match_history` por `roomId` →
`question_ratings` por `matchId`), con backup verificado y sin tocar salas vivas.

## 6 · Activación en producción (no ejecutada aquí)

1. Backup verificado.
2. `RETENTION_SWEEP_MS>0` con `RETENTION_DRY_RUN=true`; revisar los recuentos.
3. Confirmar una única instancia.
4. `RETENTION_DRY_RUN=false` y `RETENTION_SINGLE_INSTANCE=true`.
5. Vigilar logs y métricas de purga.

## 7 · Límites conocidos

- Logs del alojamiento y copias de seguridad: fuera del control de la app; su
  retención depende del proveedor.
- El lock es en memoria: con varias instancias, la garantía es el borrado
  condicional del padre y la reparación de huérfanos.
- Si el barrido está desactivado, no hay borrado automático.
