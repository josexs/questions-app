# Simulador de jugadores para playtest (`@party/playtest-bots`)

Bots que juegan como **clientes WebSocket normales**: se conectan, entran en tu
sala, responden, votan y terminan la partida. Sirven para probar el juego en
solitario desde el navegador contra 1–9 oponentes.

## Requisitos

- Backend levantado (`npm run dev:server`).
- Una sala **existente** creada desde el navegador (los bots no crean salas).
- Solo salas de prueba locales. Nunca contra producción.
- Salas Adulto: solo para adultos; los bots exigen el flag `--adult` explícito.

## Uso

```bash
# Terminal 1: backend + frontend
npm run dev:server
npm run dev:web

# Terminal 2: crea la sala en http://localhost:5173 y luego:
npm run playtest:bots -- --room ABCDEF --bots 5

# Con perfiles y semilla reproducible:
npm run playtest:bots -- --room ABCDEF --bots 5 --profiles random,chaos,troll,conservative,varied --seed 42
```

Opciones: `--room` (obligatorio), `--bots 1-9` (defecto 4), `--profiles`
(defecto: ciclo de los 5), `--seed`, `--url` (defecto `ws://localhost:3002/ws`,
o env `PARTY_WS_URL`), `--alias-prefix` (defecto `Bot`), `--adult`, `--help`.

## Perfiles

| Perfil | Criterio real (documentado, sin IA) |
|---|---|
| `random` | Carta/voto al azar. |
| `chaos` | Respuesta más larga (proxy ingenuo de "más elaborada"). |
| `conservative` | Respuesta más corta (proxy ingenuo de "encaja en el hueco"). |
| `troll` | Prefiere `! ? ¡ ¿ …`; si no, la más larga que no sea la máxima. |
| `varied` | Alterna por rondas random → chaos → conservative → troll. |

Los bots no conocen la autoría de las respuestas (el protocolo es anónimo por
diseño): si el servidor rechaza un voto por ser propio, prueban con el
siguiente candidato. El servidor sigue siendo la única autoridad.

## Seguridad

- Sin endpoints de administración, sin acceso a SQLite, sin manipular estado.
- Sin tokens en archivos ni en logs (nunca se imprimen).
- Sin dependencias nuevas: usa el `WebSocket` global de Node 22 y `@party/protocol` (solo tipos).
- `Ctrl+C`: los bots abandonan la sala (`room.leave`, liberan su hueco) y cierran.

## Límites

- Máximo de sala: 10 jugadores. `--bots` admite 1–9 (asume tu hueco de humano).
- Si la sala se llena a mitad de incorporación, el resto no entra y se informa.
