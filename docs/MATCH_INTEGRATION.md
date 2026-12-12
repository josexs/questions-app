# Integración de partida real (match-integration)

Estado a fecha del último commit de `feat/match-integration`.

## Arquitectura

```
┌─────────────┐   WS match.* / room.*   ┌──────────────────┐
│  Web (Vue)  │ ◄─────────────────────► │  Fastify + WS    │
│  Dark Chaos │   match.state (público) │  RoomHub         │
│  Caos en la │   match.hand (privado)  │  RoomService     │
│  Mesa       │                         │  MatchService ◄──┼── SQLite WAL
└─────────────┘                         │  packs base-*    │   (rooms, players,
                                        └──────────────────┘    sessions, matches)
                                                 │ engine puro
                                        ┌────────▼─────────┐
                                        │ @party/domain    │
                                        │ (game.ts)        │
                                        └──────────────────┘
```

- El servidor es la única autoridad: puntuaciones, fases, deadlines, validez de
  respuestas/votos y anonimato se deciden en `@party/domain` + `MatchService`.
- El cliente solo renderiza proyecciones públicas (`projectMatchPublic`) y su
  mano privada (`match.hand`). Los textos de carta los resuelve el servidor
  desde el mazo (el cliente envía solo `cardId`).
- Persistencia: cada mutación guarda el `MatchState` JSON en la tabla `matches`
  (migración 003). Los timers son in-memory y se re-arman al arrancar
  (`resumeAll`) a partir de los deadlines almacenados.
- Contenido: `packages/content/packs/base-{familiar,adult,chaos}.json`
  (starter packs con las tres respuestas `cards`/`free_text`/`hybrid`).
  Los packs del mismo modo se combinan; `dev-fixture-*` y `sample` siguen
  disponibles para tests.

## Flujo conectado (verificado con 3 navegadores reales)

Crear sala → compartir código/enlace → unirse → lobby en vivo → empezar
(host, mín. 3) → repartir manos privadas → responder (carta/texto/híbrido) →
cierre automático → revelado anónimo → votar (sin auto-voto ni duplicados) →
resultados (+3, empates comparten) → avance automático → … → final y
clasificación. Desconexión/reconexión conserva mano y envíos.

## Reglas respetadas del motor

Sin auto-voto, sin votos/respuestas duplicadas, una respuesta por jugador y
ronda, carta consumida al usarla, texto libre 1–280 sin HTML, deadlines
absolutos del servidor, puntuación 3/0 con empates, ganadores por total.

## Pendiente (no inventado, documentado)

- Revancha con la misma sala (tras `finished` hay que crear sala nueva).
- Entrar a mitad de partida (`join` sigue limitado a salas `waiting`).
- Edición de configuración en el lobby (el protocolo `room.update_config`
  existe; falta UI de anfitrión).
- Efectos de cartas especiales de Caos (solo datos `effect.id` + aviso
  "efecto visual" en el texto; sin ejecución en el motor).
- Catálogo de contenido ampliado (los `base-*` son starter packs).
- Contador atrás como display (el servidor manda); sonidos/hápticos.
- Tests E2E modernos (protractor legacy no se usa); la cobertura real está en
  `apps/server/test/match-flow.test.ts` (ciclo completo + 3 clientes WS).

## Nombre del juego

"Mala Influencia" se sustituye por **"Caos en la Mesa"** (coherente con Dark
Chaos). Renombrado en la app real y en el prototipo (sigue funcionando igual).

## Cómo probar en local

```bash
npm install
npm run dev:server   # :3000 (SQLite ./data/party-game.db, crea .env si falta)
npm run dev:web      # :5173
```

Abrir http://localhost:5173 en 3 ventanas/pestañas (o móviles en la misma
red con `VITE_WS_URL`/`VITE_API_URL` apuntando al host): crear sala en una,
unirse con el código en las otras, empezar y jugar.
Prototipo aislado (mock): http://localhost:5173/prototype.
