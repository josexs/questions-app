# Ciclo de vida de sesiones y salas

Documento técnico del comportamiento actual tras P0.2. Complementa
`docs/audits/P0-ROOMS-ROOT-CAUSE.md` (diagnóstico) y
`docs/PRIVATE_BETA_CHECKLIST.md` (operación).

## Identidad y almacenamiento

- `localStorage["party.session"]`: `{ playerId, roomCode, sessionToken, alias }`
  de la sesión confirmada por el servidor. Es compartida por todas las pestañas
  del mismo origen.
- `sessionStorage["party.tabId"]`: identidad efímera de la pestaña.
- `sessionStorage["party.detached"]`: esta pestaña ha decidido no usar la sesión
  guardada («Entrar como otro»). No afecta a otras pestañas.
- Coordinación entre pestañas: Web Locks (`party-session`) y BroadcastChannel
  (`party-tabs`), con fallbacks si el navegador no los ofrece.
- En servidor: `sessions` guarda el hash SHA-256 del token, `playerId`,
  `roomId`, `expiresAt` y `revokedAt`. Nunca se guarda el token en claro.

## Entrada y restauración

1. Al arrancar, si hay sesión guardada y esta pestaña puede ser propietaria, la
   app muestra una oferta: «Sesión guardada: sala X como Y».
2. **Reanudar** envía `room.reconnect` explícitamente. **Empezar de cero**
   descarta la sesión en esta pestaña (marca `party.detached`).
3. Una entrada explícita (`room.create` / `room.join`) cancela cualquier
   restauración pendiente.
4. Nunca se restaura en silencio: sin decisión del usuario no se envía
   `room.reconnect` al arrancar.

## Ventana de reconexión

- `RECONNECT_GRACE_MS` (120 s por defecto) es el tiempo que la sesión sobrevive
  tras perderse el socket.
- Dentro de la ventana: `room.reconnect` recupera la misma identidad, sala y
  puntos (la partida sigue en el estado persistido).
- Fuera de la ventana: la sesión se revoca y el barrido marca al jugador
  `left`. La respuesta es `SESSION_EXPIRED` si el deadline consta vencido, o
  `INVALID_SESSION` si ya fue revocada. En ambos casos no se recupera.
- Un fallo de transporte (timeout, cold start) **no** invalida la sesión: solo
  una respuesta explícita del servidor la descarta.
- La ventana no se amplía indefinidamente: cada reconexión válida renueva el
  socket, pero una sesión revocada no se resucita.

## Sesiones duplicadas y multi-pestaña

- Una identidad tiene un solo socket activo. Si otro socket presenta la misma
  sesión, el servidor vincula el nuevo y cierra el anterior con código
  **4001** (`replaced`).
- El cliente distingue 4001 de una sesión inválida: muestra un aviso de
  conflicto, no un error genérico.
- Acciones ofrecidas:
  - **Usar esta pestaña:** takeover explícito; la pestaña pasa a ser
    propietaria y restaura la sesión.
  - **Entrar como otro:** esta pestaña se desvincula de la sesión guardada y
    vuelve al inicio. No cierra ni revoca la conexión de la otra pestaña.
- Un cierre tardío del socket antiguo no desconecta al nuevo: la actualización
  es condicional a `connectionEpoch`.
- Tras 4001 no se reconecta en bucle (`shouldAutoReconnectAfterClose`).

## Heartbeat y estado ONLINE

- `WS_HEARTBEAT_MS` (30 s por defecto, 0 lo desactiva) hace que el servidor envíe
  ping y exija pong antes del siguiente intervalo. Sin pong, termina el socket,
  lo que dispara la desconexión normal y actualiza el estado de la sala.
- `ONLINE` es el `connectionStatus` del último `room.state`; con heartbeat un
  socket muerto deja de mostrarse ONLINE en un plazo acotado.
- El cliente no implementa ping propio: depende del cierre del WebSocket que
  reporte el navegador, más el heartbeat del servidor.

## Estados terminales

- `join` solo acepta salas `waiting`.
- Motivos: `ROOM_NOT_FOUND`, `ROOM_EXPIRED`, `ROOM_IN_PROGRESS`,
  `ROOM_FINISHED`, `ROOM_FULL`, `DUPLICATE_ALIAS`, validación de adulto.
- El cliente muestra el motivo específico y no deja la vista «Entrando…»
  bloqueada.
- Un intento rechazado se avisa de forma discreta al lobby
  (`room.join_rejected`), sin alias ni identidad del invitado.

## Diagnóstico

Eventos estructurados (logs del servidor, `event` en cada entrada):

`room_created`, `room_expired`, `room_closed`, `join_attempt`,
`join_accepted`, `join_rejected`, `session_restored`, `session_invalidated`,
`duplicate_session_detected`, `player_disconnected`, `player_reconnected`,
`host_disconnected`, `expiry_tick_failed` (nivel error).

Campos: `appVersion`, `room` (código de sala hasheado), ids anonimizados (SHA-256 corto),
`code`, `roomStatus`, `phase`, `playerCount`. En `expiry_tick_failed` además
`source` (`expiry_timer`/`expiry_sweep`), `errorName` y `errorCode` solo si está
en la lista permitida. Nunca alias, respuestas, tokens, cookies ni credenciales.

`GET /health` incluye `version` (versión de aplicación) además del estado de
MongoDB.

## Límites conocidos

- La coordinación multi-pestaña es por perfil de navegador; dos dispositivos
  distintos con la misma sesión solo se resuelven por el reemplazo 4001.
- No hay test E2E de sala expirada en navegador (sí de servidor).
- El heartbeat detecta sockets muertos, no congela una pestaña con JavaScript
  bloqueado.
- Decisiones abiertas: política de takeover entre dispositivos, si «Entrar
  como otro» debe revocar la otra sesión, y retención de salas/sesiones.
