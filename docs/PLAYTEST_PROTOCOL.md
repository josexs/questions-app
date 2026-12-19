# Protocolo de playtest de contenido — Caos en la Mesa

Prueba de juego con personas reales para comprobar si los tres modos
(Familiar, Adulto, Caos) funcionan de verdad: combinaciones graciosas,
naturales y coherentes con cada modo al leerlas en voz alta.

- **Alcance: solo contenido.** No se evalúan mecánicas, red, UI ni puntuación
  (ya cubiertas por tests automatizados).
- **No sustituye el criterio humano:** la auditoría automática solo detecta
  duplicados, marcadores y formatos. Si algo es gracioso o no, lo deciden las
  personas jugando.
- **Modelo actual:** cada ronda muestra **una unidad editorial** (una pregunta
  con sus 5–10 respuestas propias). No hay manos de cartas ni mazos compartidos
  entre preguntas. Si la unidad lo permite, se puede escribir una respuesta
  libre además de elegir una de sus respuestas.

## 1. Requisitos previos

- App levantada en local (`npm run dev:server` en :3002 y `npm run dev:web` en
  :5173) o backend QA aislado.
  `QA_PORT=3200 ALLOWED_ORIGINS=http://localhost:5174 npm run qa:server -w @party/server`
  levanta **solo el servidor**: sirve el frontend apuntándolo a él (desde
  `apps/web`):
  `VITE_WS_URL=ws://localhost:3200/ws VITE_API_URL=http://localhost:3200 npx vite --port 5174`.
  El procedimiento completo está en `docs/qa-local.md`.
- **Contenido publicado suficiente:** al menos tantas unidades `published` del
  modo elegido como rondas se vayan a jugar. El servidor rechaza el inicio si
  faltan. Cada unidad debe tener 5–10 respuestas propias.
- Jugadores: 2–10 por sala (el servidor exige mínimo 2 conectados).
- Modo Adulto: solo mayores de 18; cada participante acepta el aviso +18.
- 1 facilitador por sesión (hace de anfitrión, lee en voz alta, toma notas y no
  opina durante la ronda para no sesgar los votos).

## 2. Configuración de las sesiones

- Rondas por sesión: **3–4** (suficiente para ~10–40 combinaciones; una partida
  completa de 10 alargaría sin aportar más señal). El máximo efectivo depende
  de las unidades publicadas del modo.
- Tiempos: los de defecto (60 s responder, 30 s votar, 8 s resultados) salvo
  que el grupo pida ágil (45/20).
- Una unidad no se repite dentro de la partida mientras haya alternativas; el
  servidor lo garantiza. Entre sesiones puede repetirse: anotarlo si ocurre.
- La configuración puede editarse desde el lobby antes de empezar (solo
  anfitrión).

## 3. Matriz de sesiones (mínimo 9)

| # | Modo | Jugadores | Foco de observación |
|---|------|-----------|---------------------|
| 1 | Familiar | 2 | Duelo: ¿funciona la unidad con solo 2 jugadores? ¿Empates? |
| 2 | Familiar | 5 | Mesa típica: variedad, ritmo, repeticiones |
| 3 | Familiar | 10 | Mazo bajo presión: ¿se acaban las ideas? ¿se repiten preguntas? |
| 4 | Adulto | 2 | Tono en pareja/íntimo: ¿incómodo o divertido? |
| 5 | Adulto | 3 | Grupo pequeño: ¿domina un solo tema? |
| 6 | Adulto | 5 | Mesa típica: ¿picante sin ser monótono? |
| 7 | Caos | 3 | Absurdo controlado: ¿se entiende lo que pasa? |
| 8 | Caos | 5 | Mesa típica: ¿energía o ruido? |
| 9 | Caos | 10 | Caos máximo: legibilidad del revelado y la votación |

Si hay gente suficiente, repetir la sesión que peor salga con otro grupo.

## 4. Procedimiento por ronda (igual en todas las sesiones)

1. El facilitador **lee la pregunta en voz alta tal cual**, sin entonar el
   chiste.
2. Cada jugador elige **una de las respuestas de la unidad** o, si la unidad lo
   permite, escribe la suya en silencio.
3. Al revelar, el facilitador **lee cada respuesta en voz alta literalmente**,
   sin añadir ni explicar nada. El orden es anónimo y estable.
4. Votación anónima normal: un voto por jugador. Sin autovoto salvo con
   exactamente 2 votantes elegibles; sin votos duplicados.
5. El facilitador registra cada respuesta revelada en la plantilla
   (`docs/PLAYTEST_SCORECARD.md`) con su valoración.
6. Al cerrar la votación se muestran ganadora(s), puntos y clasificación.
   Anotar si hubo empate.
7. La siguiente ronda avanza sola. Al final: resumen, clasificación final y,
   si se quiere, revancha (misma configuración y jugadores).
8. Al final de la sesión, 5 minutos de comentarios libres: ¿qué pregunta no
   funcionó con nada?, ¿qué respuesta sobraba?, ¿el empate fue justo?

## 5. Qué mirar en cada modo

- **Familiar:** ¿lo entiende todo el mundo sin contexto? ¿Hay referencias
  demasiado locales o generacionales? ¿Alguna respuesta que nadie elegiría
  nunca?
- **Adulto:** ¿provoca risa o incomodidad real? Contar temas por sesión
  (alcohol / ex / sexo / fiesta / trabajo): si un tema acapara >50 % de las
  respuestas votadas, el mazo depende de él.
- **Caos:** ¿las frases son gramaticalmente correctas aunque sean absurdas?
  Marcar cualquier combinación imposible de leer en voz alta. Las mecánicas
  especiales de Caos no existen todavía: no evaluarlas.

## 6. Cómo detectar problemas

- **Rota:** no se puede leer con sentido (gramática rota, la respuesta no
  encaja sintácticamente). Anotar pregunta + respuesta exactas.
- **Floja:** se entiende pero nadie ríe ni vota (3+ rondas sin votos =
  respuesta muerta).
- **Repetitiva:** recuerda claramente a otra combinación ya vista (anotar
  ambas).
- **Forzada:** solo funciona si el lector la «arregla» al leerla (añade
  palabras, cambia el orden). La combinación debe funcionar literal.
- **Agotamiento:** preguntas que salen en varias sesiones y ya no sorprenden,
  o unidades cuyas respuestas se sienten todas iguales.

## 7. Cierre

- El facilitador vuelca las plantillas en un hilo o documento compartido.
- Solo con resultados reales se decide qué unidades reescribir, retirar o
  sustituir. Hasta entonces, **la biblioteca no se toca**.
- Registrar también incidencias de producto (empates confusos, revancha,
  tiempos) aunque no sean contenido: van al backlog, no a la biblioteca.

## 8. Nota histórica

Las versiones anteriores de este protocolo describían manos de 7 cartas y una
biblioteca plana ya eliminada. Se conserva la lección: se evalúa la frase
completa (pregunta + respuesta), no las piezas por separado. El modelo actual es
de unidades editoriales con respuestas anidadas; no hay reposición ni descartes.
