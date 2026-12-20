# P0.1 — Diagnóstico de fallos de salas (playtest)

**Fecha:** 2026-12-19 · **Fase:** READ-ONLY · **Base:** `origin/main`
(`b3c9f7b`, merge de PR #32) · **Sin acceso a producción.**

> Los mensajes citados por el playtest («Sesión inválida», «La sala no está
> disponible») se tratan como descripciones aproximadas. No hay logs históricos
> y no se asume que correspondan literalmente a códigos del protocolo.

## 1. Resumen ejecutivo

No se ha podido confirmar una causa única de los cuatro fallos con la evidencia
disponible. Sí se han confirmado localmente varios **mecanismos** que los
explicarían:

1. Tras superar la ventana de reconexión (`RECONNECT_GRACE_MS`, 120 s por
   defecto), una reconexión con el mismo token devuelve `INVALID_SESSION`
   («Sesión inválida»). El cliente limpia la sesión y vuelve al inicio.
2. Dos sockets con la misma sesión no coexisten: el nuevo reemplaza al viejo y
   este se cierra con código 4001 `replaced`. La coordinación entre pestañas
   solo cubre un mismo perfil de navegador con Web Locks/BroadcastChannel.
3. Una sala `expired` rechaza nuevas uniones con `ROOM_EXPIRED`. Las salas
   `in_progress` y `finished` también rechazan (`ROOM_IN_PROGRESS`,
   `ROOM_FINISHED`).
4. Al arrancar con sesión guardada, el cliente restaura la sala automáticamente,
   sin confirmación.
5. `ONLINE` refleja la última instantánea del servidor. No hay heartbeat ni
   ping/pong periódico: un socket medio-abierto puede dejar el estado obsoleto.

El camino normal funciona: QA de protocolo 21/21, 5 uniones concurrentes
correctas y el flujo de 3 clientes pasa. Los fallos dependen de estado, de
sesiones múltiples o de entornos mezclados; no se ha demostrado un defecto
sistemático del motor de salas.

## 2. Arquitectura actual de salas y sesiones

- **Persistencia (MongoDB):** `rooms`, `players`, `sessions`, `matches`,
  `match_history`. Una `session` guarda `tokenHash` (SHA-256), `roomId`,
  `playerId`, `expiresAt` y `revokedAt`.
- **Cliente:** `localStorage["party.session"]` guarda
  `{playerId, roomCode, sessionToken, alias}`. `sessionStorage` guarda el id de
  pestaña. No hay cookies de jugador.
- **Coordinación entre pestañas:** `apps/web/src/tab-session.ts` usa Web Locks
  (`party-session`) y BroadcastChannel (`party-tabs`), con modos de fallback si
  faltan APIs.
- **Entrada:** `room.create` / `room.join` crean jugador y sesión. `room.reconnect`
  reutiliza la sesión guardada. La restauración al arrancar es automática
  (`App.vue` → `resumeGameSession` → `startRestoreFromSaved`).
- **Autoridad del servidor:** `authenticateSession()` valida sala, sesión
  (existencia/propiedad/revocación), expiración y jugador. El cliente nunca
  decide el estado.
- **Sockets:** `RoomHub.bind()` elimina el contexto del socket anterior y lo
  cierra con 4001. La desconexión solo se aplica si la generación
  (`connectionEpoch`) sigue siendo la vigente.
- **Expiración:** al caer el socket se fija `expiresAt = now + gracia`; un barrido
  periódico revoca sesiones vencidas, marca al jugador `left`, transfiere
  anfitrión y expira salas vacías. Al reconectar se pone `expiresAt = null`.
- **`ONLINE`:** se calcula desde `player.connectionStatus` en la última
  `room.state`. No hay verificación de liveness del socket.

## 3. Análisis de los cuatro fallos

### Fallo 1 · Expulsión del anfitrión con «Sesión inválida»

**Mecanismos confirmados**

- `INVALID_SESSION` tras superar la gracia (experimento 4, con gracia de 5 s).
  Según el camino, el cliente limpia la sesión y vuelve a inicio
  (`App.vue:843-847`) o muestra el aviso neutro de sesión anterior no válida;
  el banner de sin conexión puede aparecer mientras se recupera el transporte.
- Reemplazo de socket con 4001 si la misma sesión se usa en dos sockets
  (experimento 6).
- El botón de marca y el «Inicio» del pie ejecutan `leaveRoom` (`App.vue:1188`,
  `1758`), que revoca la sesión y puede expirar la sala. La etiqueta accesible
  dice «Ir al inicio», que no describe esa acción.

**Hipótesis (ordenadas)**

1. **Probable:** el socket estuvo caído más de `RECONNECT_GRACE_MS` (suspensión,
   cambio de red), la sesión se revocó y la reconexión dio `INVALID_SESSION`.
2. **Probable:** otra pestaña/contexto con la misma sesión tomó el socket
   (4001) y la primera pestaña se limpió.
3. **Posible:** alguien pulsó la marca/«Inicio» y salió de la sala; una petición
   posterior mostró sesión inválida.
4. **No demostrada:** una reconciliación tras reinicio revocó una sesión válida.

**Componente:** cliente (`App.vue`, `tab-session.ts`, `ws.ts`) y servidor
(`room-service`, `session-auth`, `room-hub`). **Causa del incidente: no
confirmada**; mecanismo 1 confirmado.

### Fallo 2 · Invitado rechazado mientras el anfitrión veía 1/10 ONLINE

**Confirmado**

- Una sala no `waiting` rechaza uniones con códigos específicos
  (`error-contract.test.ts`; experimento 3: `ROOM_EXPIRED`).
- `ONLINE` puede quedar obsoleto: no hay heartbeat.
- El flujo normal de creación y unión funciona, también en concurrencia
  (experimento 5: 5/5).

**Hipótesis**

1. **Probable:** la sala no estaba realmente `waiting` (expirada, terminada o en
   curso) y la vista del anfitrión estaba obsoleta o el mensaje fue una
   paráfrasis.
2. **Posible:** anfitrión e invitado estaban en backends/despliegues distintos
   (build cacheado o URL distinta). No hay versión visible en la UI.
3. **Posible:** código mal copiado (`ROOM_NOT_FOUND`).
4. **No demostrada:** carrera entre inicialización del anfitrión y unión del
   invitado. `room.created` se envía tras insertar sala, jugador y sesión.

**Componente:** servidor (estado de sala) + cliente (estado obsoleto) +
despliegue. **Causa: no confirmada.**

### Fallo 3 · Restauración silenciosa de sesión

**Confirmado**

- La restauración automática es intencional: al arrancar con sesión guardada se
  envía `room.reconnect` sin confirmación (`App.vue:881-905`).
- La misma sesión en dos sockets provoca reemplazo/4001 (experimento 6).
- La coordinación multi-pestaña solo existe dentro de un perfil de navegador;
  no hay coordinación entre dispositivos ni navegadores distintos.

**Hipótesis**

1. **Confirmada:** el «fallo» es UX sorprendente, no un error de lógica.
2. **Probable:** si otra pestaña/contexto tenía la sesión, la restauración
   desplazó su conexión y explicó la expulsión del fallo 1.
3. **Posible:** tras restaurar, el intento de entrar con otro alias chocó con
   una sala terminal; no reproducible sin logs.

**Componente:** cliente (UX de restauración) + servidor (política de socket
único). **Causa del error posterior: no confirmada.**

### Fallo 4 · Comportamiento intermitente correcto

El flujo normal funciona (QA 21/21, experimento 1, 5 uniones concurrentes). Es
evidencia de que no hay una incapacidad sistémica, **no** de que los fallos
anteriores estén resueltos. Apunta a dependencia de estado previo, múltiples
pestañas, sesiones caducadas o entornos mezclados.

## 4. Evidencias y experimentos ejecutados

| #   | Experimento                                                   | Resultado                                                |
| --- | ------------------------------------------------------------- | -------------------------------------------------------- |
| 1   | Crear sala + unirse                                           | 2 jugadores                                              |
| 2   | Código inexistente                                            | `ROOM_NOT_FOUND` «La sala no existe.»                    |
| 3   | Anfitrión sale (esperando la respuesta) y otro intenta entrar | sala `expired` → `ROOM_EXPIRED` «La sala ha expirado.»   |
| 4   | Cerrar socket, esperar 7,5 s con gracia de 5 s, reconectar    | `INVALID_SESSION` «Sesión inválida.»                     |
| 5   | 5 uniones concurrentes                                        | 5/5 OK; 6 jugadores (anfitrión + 5)                      |
| 6   | Misma sesión en dos sockets                                   | segundo socket OK; el primero cierra con 4001 `replaced` |
| 7   | Cierre del socket viejo tras reemplazo                        | jugador sigue `connected`                                |

También se ejecutaron:

- Tests de servidor de salas/sesiones/reconexión/restart/3 clientes:
  **28/28**.
- Tests web de coordinación de pestañas y flujo de entrada: **55/55**.
- QA de protocolo con 3 clientes: **21/21**, «ENTORNO LIMPIO».

Notas metodológicas:

- El experimento 4 usa `RECONNECT_GRACE_MS=5000` para comprimir la espera; el
  mecanismo es el mismo que con 120 s.
- Una primera ejecución en el puerto 3210 se descartó: estaba ocupado por un
  proceso ajeno (otro proyecto). Los resultados válidos se repitieron en el
  puerto 3220, comprobando antes que estaba libre.
- No se dispone de logs del playtest; los códigos exactos son desconocidos.

## 5. Causas confirmadas e hipótesis pendientes

| Fallo | Confirmado                                             | Probable                           | No demostrado            |
| ----- | ------------------------------------------------------ | ---------------------------------- | ------------------------ |
| 1     | Sesión invalidada tras superar gracia; reemplazo 4001  | Caída larga o segunda pestaña      | Fallo de reconciliación  |
| 2     | Salas terminales rechazan; `ONLINE` puede ser obsoleto | Sala no disponible con UI obsoleta | Carrera create/join      |
| 3     | Restauración automática; socket único                  | Desplazamiento de otra pestaña     | Error posterior concreto |
| 4     | Flujo normal correcto                                  | Dependencia de estado previo       | Defecto sistémico        |

## 6. Instrumentación existente y carencias

**Existe:** logs HTTP de Fastify, `/health` con estado de Mongo y su versión,
`requestId` en el protocolo, métricas administrativas de salas/partidas y
mensajes de error visibles en el cliente.

**Falta (mínimo propuesto, sin implementar):**

1. **Heartbeat** ping/pong con timeout para detectar sockets medio-abiertos y
   marcar desconexión real.
2. **Logs estructurados de ciclo de vida** (sin alias ni respuestas): sala
   creada/expirada/terminada, unión rechazada con `code`, estado de sala,
   jugadores activos y `requestId`; sesión restaurada/expirada/revocada;
   socket reemplazado con generaciones; transferencia de anfitrión.
3. **Versión desplegada** en `/health` (commit o build id) y en el cliente
   (footer/consola) para detectar entornos mezclados.
4. **Correlación de errores en la UI:** código y `requestId` visibles o
   copiables en el banner.
5. **Métricas/counters** por código de error WS, reconexiones y sesiones
   expiradas.

## 7. Propuesta de corrección priorizada

Sin implementar en esta fase:

1. **P0:** heartbeat con timeout y cierre limpio; logs de ciclo de vida y
   versión desplegada.
2. **P0:** UX de sesión: confirmación explícita para reanudar o tomar el control;
   mensaje claro si la sesión expiró o fue reemplazada; no auto-restaurar en
   silencio.
3. **P1:** separar «ir al inicio» de «salir de la sala» (o confirmar la salida);
   revisar el botón de marca y el pie.
4. **P1:** política de sesión única entre pestañas/dispositivos (takeover
   explícito, no reemplazo silencioso).
5. **P1:** errores de unión con detalle y correlación; comprobar sala/estado en
   el momento del rechazo.
6. **P1:** restaurar la pantalla final de partidas terminadas o limpiar la
   sesión en servidor (decisión de producto; hoy H1 de la auditoría D1).
7. **P2:** retención/limpieza de salas y sesiones huérfanas.

## 8. Tests de regresión necesarios

- **Servidor:** reconexión antes/después de la gracia (identidad vs
  `INVALID_SESSION`), reemplazo de socket, cierre tardío, salida del anfitrión,
  sala expirada/terminada/en curso, uniones concurrentes y heartbeat (cuando
  exista).
- **Web (unitarios):** estados terminales, precedencia restauración/entrada,
  takeover y fallbacks sin Web Locks.
- **E2E de navegador:** recarga en lobby y partida; segunda pestaña con
  conflicto y takeover al cerrar la propietaria; desconexión larga con gracia
  corta mostrando el mensaje correcto; clic en marca/«Inicio»; dos contextos con
  la misma sesión; verificación de que no hay jugadores duplicados ni bucles.
- **Criterio de resuelto:** el escenario problemático deja de reproducirse y el
  log correlacionado demuestra la secuencia esperada, no solo una ejecución
  afortunada.

## 9. Riesgos y decisiones de producto pendientes

- ¿Cuánto tiempo debe poder reanudarse una sesión tras perderse la conexión?
- ¿Qué debe pasar si la misma sesión se abre en otra pestaña/dispositivo:
  rechazo, takeover explícito o reemplazo silencioso?
- ¿El clic en la marca o «Inicio» debe salir de la sala? ¿Con confirmación?
- ¿Debe restaurarse una partida terminada para ver el resumen y pedir revancha?
- Valores de heartbeat y timeout.
- Política de retención de salas, sesiones y partidas.

## Limitaciones de esta investigación

- Sin logs históricos ni acceso a producción: no se pueden atribuir los
  incidentes originales a un código concreto.
- No se ha hecho un experimento de multi-pestaña en navegador real en esta
  fase; la evidencia viene de tests unitarios con fakes y de inspección del
  código.
- El experimento de expiración comprime la gracia a 5 s.
- El árbol de trabajo tenía un cambio local previo en
  `apps/e2e/fixtures/diagnostics.ts` (fase D2.4 interrumpida); no se ha tocado
  ni afecta a este análisis.

> Nota de P0.2: ese cambio local se preservó en un stash y no forma parte de
> esta PR.
