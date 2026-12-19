# Integración de partida real (match-integration)

> **Documento histórico (actualizado 2026-12-19).** Describe la integración de
> la fase `feat/match-integration`; los tamaños de mazo y algunas cifras son
> históricos. El estado vigente está en `README.md`,
> `docs/PRODUCT_SPEC.md` y `docs/PRIVATE_BETA_CHECKLIST.md`. Se han corregido
> solo los comandos y el estado de los pendientes que ya no coincidían.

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

## Flujo conectado (verificado en su momento con 3 navegadores reales; hoy el E2E automatizado es de protocolo)

Crear sala → compartir código/enlace → unirse → lobby en vivo → empezar
(host, mín. 2) → ofrecer las respuestas de la unidad → responder (carta de la
unidad/texto libre si lo permite) →
cierre automático → revelado anónimo (orden estable) → votar (autovoto solo con
exactamente 2 votantes elegibles, sin duplicados) →
resultados (+3, empates comparten) → avance automático con unidad nueva → … → final y
clasificación. Desconexión/reconexión conserva envíos y la misma vista anónima.

## Reglas respetadas del motor

Sin auto-voto salvo con exactamente 2 votantes elegibles, sin votos/respuestas duplicadas, una respuesta por jugador y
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

## Pendiente (estado actualizado 2026-12-19)

- Entrar a mitad de partida: sigue sin implementarse. `join` solo acepta salas
  `waiting`; se responde con `ROOM_IN_PROGRESS` / `ROOM_FINISHED` /
  `ROOM_EXPIRED`. Es una decisión de producto, no un defecto.
- Efectos de cartas especiales de Caos: siguen siendo solo datos `effect.id`
  validados por `@party/content`; no hay ejecución en el motor. La
  especificación las define como modificadores editoriales sin mecánicas
  ejecutables.
- Catálogo de contenido: se construye y publica en Content Studio. La
  ampliación editorial es trabajo continuo, no una funcionalidad pendiente.
- Contador atrás: es solo presentación; el servidor manda. Sonidos y hápticos
  siguen sin implementarse.
- E2E moderno de navegador: no existe todavía. La cobertura real está en
  `apps/server/test/match-flow.test.ts` (ciclo completo + 3 clientes WS) y en
  el QA aislado de protocolo, que se ejecuta con:
  `QA_PORT=3200 npm run qa -w @party/server` (21 pasos, MongoDB en memoria).
  El antiguo Protractor no se usa.
- Resumen final: ya se entrega en `match.summary` (clasificación con posiciones
  compartidas y respuestas ganadoras por ronda).

## Nombre del juego

"Mala Influencia" se sustituye por **"Caos en la Mesa"** (coherente con Dark
Chaos). Renombrado en la app real y en el prototipo (sigue funcionando igual).

## Cómo probar en local

```bash
npm install
npm run dev:server   # :3002 (MongoDB según .env; MONGODB_DB=<tu-base>)
npm run dev:web      # :5173
```

Abrir http://localhost:5173 en **3 perfiles de navegador independientes** (o
navegadores distintos; una ventana privada vale como jugador extra cuando el
navegador no comparte almacenamiento entre ventanas privadas; también móviles
en la misma red con `VITE_WS_URL`/`VITE_API_URL` apuntando al host): crear sala
en una, unirse con el código en las otras, empezar y jugar. No sirven tres
pestañas normales del mismo perfil: comparten sesión y la coordinación
multi-pestaña deja solo una como jugador (ver `docs/qa-local.md`).
Prototipo aislado (mock): http://localhost:5173/prototype.

QA de protocolo con 3 clientes y base en memoria (no toca Atlas):

```bash
QA_PORT=3200 npm run qa -w @party/server
```
