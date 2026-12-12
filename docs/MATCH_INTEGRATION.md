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

## Mazos y límites efectivos (auditoría PR #4)

- Tamaños: Familiar 24 preguntas/100 respuestas · Adulto 18/75 · Caos 18/75
  (`base-*`; dev-fixtures y sample se combinan en el mismo mazo por modo).
- El motor exige `jugadores × mano` cartas únicas al repartir y no repite
  preguntas: el servidor valida antes de iniciar (falla rápido con mensaje
  accionable, sin escrituras parciales) y la UI limita los sliders con
  `match.deck_info` (p. ej. Adulto 10 jug. → mano máx. 8; rondas máx. 15 en UI).
- Reposición: al avanzar ronda se rellena desde cartas nunca repartidas; si se
  agotan, se reciclan descartes no retenidos en manos (RNG inyectado,
  determinista en tests). Invariantes: sin duplicados en una mano, nunca se
  reparte una carta retenida en otra mano, el historial enviado no se altera.
- Límites efectivos: Familiar 10 jug. × mano 10 y 24 rondas · Adulto/Caos
  10 jug. × mano 7 y 18 rondas. Configuraciones imposibles se rechazan al
  iniciar (test: 10 jug. × mano 12 → "necesitas 120").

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
