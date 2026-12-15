# Integración de partida real (match-integration)

Estado a fecha del último commit de `feat/match-integration`.

## Arquitectura

```
┌─────────────┐   WS match.* / room.*   ┌──────────────────┐
│  Web (Vue)  │ ◄─────────────────────► │  Fastify + WS    │
│  Dark Chaos │   match.state (público) │  RoomHub         │
│  Caos en la │   match.hand (legado,   │  RoomService     │
│  Mesa       │   siempre vacío)        │  MatchService ◄──┼── MongoDB
└─────────────┘                         │  unidades publ.  │   (rooms, players,
                                        └──────────────────┘    sessions, matches)
                                                 │ engine puro
                                        ┌────────▼─────────┐
                                        │ @party/domain    │
                                        │ (game.ts)        │
                                        └──────────────────┘
```

- El servidor es la única autoridad: puntuaciones, fases, deadlines, validez de
  respuestas/votos y anonimato se deciden en `@party/domain` + `MatchService`.
- El cliente solo renderiza la proyección pública (`projectMatchPublic`): la
  pregunta con sus `offeredAnswers` y `allowFreeText`. Los textos de carta los
  resuelve el servidor desde la unidad activa (el cliente envía solo `cardId`
  de una opción de la ronda, o texto libre si la unidad lo permite).
- Persistencia: cada mutación guarda el `MatchState` JSON en la colección
  `matches` de MongoDB. Los timers son in-memory y se re-arman al arrancar
  (`resumeAll`) a partir de los deadlines almacenados.
- Contenido: unidades editoriales publicadas en Content Studio (MongoDB es la
  única fuente). Solo entran preguntas con respuestas propias; las planas,
  las respuestas sueltas y las especiales se ignoran. Sin fallback a JSON:
  con la biblioteca vacía el inicio se rechaza.

## Flujo conectado (verificado con 3 navegadores reales)

Crear sala → compartir código/enlace → unirse → lobby en vivo → empezar
(host, mín. 2) → ofrecer las respuestas de la unidad → responder (carta de la
unidad/texto libre si lo permite) →
cierre automático → revelado anónimo (orden estable) → votar (sin auto-voto con 3+ votantes,
permitido con 2, sin duplicados) →
resultados (+3, empates comparten) → avance automático con unidad nueva → … → final y
clasificación. Desconexión/reconexión conserva envíos y la misma vista anónima.

## Reglas respetadas del motor

Sin auto-voto (con 3+ votantes; permitido con 2), sin votos/respuestas duplicadas, una respuesta por jugador y
ronda, carta siempre de la unidad activa (las opciones no se consumen; varios jugadores pueden elegir la misma),
texto libre 1–280 sin HTML solo si la unidad lo permite, textos idénticos sin fusionar, deadlines
absolutos del servidor, puntuación 3/0 con empates, ganadores por total.

## Mazos y límites efectivos (Fase G: unidades editoriales)

> Nota (2026-12-13): la biblioteca editorial antigua descrita abajo fue
> eliminada definitivamente de Atlas (`studio_cards = 0`, sin copias).
> Los tamaños y contenidos citados son históricos; la biblioteca nueva se
> construye desde cero en Content Studio. Solo las unidades `published`
> (pregunta + 5–10 respuestas propias) entran en los mazos; con la biblioteca
> vacía el inicio se rechaza.

- Tamaños: Familiar 24 preguntas/100 respuestas · Adulto 18/75 · Caos 18/75
  (`base-*`; dev-fixtures y sample se combinan en el mismo mazo por modo).
  **Histórico (modelo plano anterior a Fase G)**: los `base-*` ya no alimentan
  partidas; el motor ignora preguntas sin respuestas propias.
- El motor exige al menos tantas unidades publicadas como rondas configuradas
  y no repite preguntas mientras haya alternativas: el servidor valida antes
  de iniciar (falla rápido con mensaje accionable, sin escrituras parciales)
  y la UI limita las rondas con `match.deck_info` (unidades por modo).
- Sin manos ni reposición: cada ronda ofrece las respuestas de su unidad;
  los envíos las referencian sin consumirlas. No hay reciclaje de descartes.
- Configuraciones imposibles se rechazan al iniciar (tests: 0 unidades →
  "No hay unidades publicadas"; 1 unidad con 2 rondas → "insuficientes
  para 2 rondas").

## Pendiente (no inventado, documentado)

- Entrar a mitad de partida (`join` sigue limitado a salas `waiting`).
- Efectos de cartas especiales de Caos (solo datos `effect.id`; sin ejecución en el motor).
- Catálogo de contenido ampliado (la biblioteca nueva se construye en Content Studio).
- Contador atrás como display (el servidor manda); sonidos/hápticos.
- Tests E2E modernos (protractor legacy no se usa); la cobertura real está en
  `apps/server/test/match-flow.test.ts` (ciclo completo + 3 clientes WS) y el QA
  aislado `npm run qa` (21 pasos E2E con unidades en memoria).

## Nombre del juego

"Mala Influencia" se sustituye por **"Caos en la Mesa"** (coherente con Dark
Chaos). Renombrado en la app real y en el prototipo (sigue funcionando igual).

## Cómo probar en local

```bash
npm install
npm run dev:server   # :3002 (MongoDB según .env; MONGODB_DB=questions)
npm run dev:web      # :5190
```

Abrir http://localhost:5173 en 3 ventanas/pestañas (o móviles en la misma
red con `VITE_WS_URL`/`VITE_API_URL` apuntando al host): crear sala en una,
unirse con el código en las otras, empezar y jugar.
Prototipo aislado (mock): http://localhost:5173/prototype.
