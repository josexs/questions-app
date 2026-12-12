# Protocolo de playtest de contenido — Caos en la Mesa

Prueba de juego con personas reales para comprobar si los tres mazos
(Familiar, Adult, Chaos) funcionan de verdad: combinaciones graciosas,
naturales y coherentes con cada modo al leerlas en voz alta.

- **Alcance: solo contenido.** No se evalúan mecánicas, red, UI ni puntuación
  (ya cubiertas por tests automatizados: 108/108).
- **No sustituye el criterio humano:** la auditoría automática solo detecta
  duplicados, marcadores y formatos. Si algo es gracioso o no, lo deciden
  las personas jugando.

## 1. Requisitos previos

- App levantada en local: `npm run dev:server` (:3000) y `npm run dev:web` (:5173).
- Contenido actual: Familiar 24P/100R · Adulto 18P/75R · Caos 18P/75R (+2 especiales).
- Jugadores: 2–10 por sala (el servidor exige mínimo 2 conectados).
- Modo Adulto: solo mayores de 18; cada participante acepta el aviso +18.
- 1 facilitador por sesión (hace de anfitrión, lee en voz alta, toma notas,
  no opina durante la ronda para no sesgar votos).

## 2. Configuración de las sesiones

- Rondas por sesión: **3–4** (suficiente para ~10–40 combinaciones; una partida
  completa de 10 alargaría sin aportar más señal).
- Mano: 7 cartas (valor por defecto). Tiempos: los de defecto (60 s responder,
  30 s votar) salvo que el grupo pida ágil (45/20).
- Preguntas sin repetición dentro de la partida (lo garantiza el servidor);
  entre sesiones pueden repetirse: anotarlo si ocurre.

## 3. Matriz de sesiones (mínimo 9)

| # | Mazo | Jugadores | Foco de observación |
|---|------|-----------|---------------------|
| 1 | Familiar | 2 | Duelo: ¿funcionan las cartas con solo 2 manos? ¿Empates? |
| 2 | Familiar | 5 | Mesa típica: variedad, ritmo, repeticiones |
| 3 | Familiar | 10 | Mazo bajo presión: ¿se agotan ideas? ¿reciclaje invisible? |
| 4 | Adult | 2 | Tono en pareja/íntimo: ¿incómodo o divertido? |
| 5 | Adult | 3 | Grupo pequeño: ¿domina un solo tema? |
| 6 | Adult | 5 | Mesa típica: ¿picante sin ser monótono? |
| 7 | Chaos | 3 | Absurdo controlado: ¿se entiende lo que pasa? |
| 8 | Chaos | 5 | Mesa típica: ¿energía o ruido? |
| 9 | Chaos | 10 | Caos máximo: legibilidad del revelado y la votación |

Si hay gente suficiente, repetir la sesión que peor salga con otro grupo.

## 4. Procedimiento por ronda (todas las sesiones igual)

1. El facilitador **lee la pregunta en voz alta tal cual**, sin entonar el chiste.
2. Cada jugador elige carta o escribe texto (según formato) en silencio.
3. Al revelar, el facilitador **lee cada combinación pregunta + respuesta
   en voz alta literalmente**, sin añadir ni explicar nada.
4. Votación anónima normal.
5. El facilitador registra cada combinación en la plantilla
   (`docs/PLAYTEST_SCORECARD.md`) con su valoración.
6. Al final de la sesión, 5 minutos de comentarios libres (¿qué carta
   sobra?, ¿qué pregunta no funcionó con nada?).

## 5. Qué mirar en cada mazo

- **Familiar:** ¿lo entiende todo el mundo sin contexto? ¿Referencias
  demasiado locales o generacionales? ¿Alguna carta que nadie elegiría nunca?
- **Adult:** ¿provoca risa o incomodidad real? Contar temas por sesión
  (alcohol / ex / sexo / fiesta / trabajo): si un tema acapara >50 % de las
  combinaciones votadas, el mazo depende de él.
- **Chaos:** ¿las frases son gramaticalmente correctas aunque sean absurdas?
  Marcar cualquier combinación imposible de leer en voz alta.

## 6. Cómo detectar problemas

- **Rota:** no se puede leer con sentido (gramática rota, hueco mal puesto,
  la respuesta no encaja sintácticamente). Anotar pregunta + respuesta exactas.
- **Floja:** se entiende pero nadie ríe ni vota (3+ rondas sin votos = carta muerta).
- **Repetitiva:** recuerda claramente a otra carta ya vista (anotar ambas).
- **Forzada:** solo funciona si el lector la "arregla" al leerla (añade
  palabras, cambia el orden). La combinación debe funcionar literal.
- **Agotamiento:** manos que se repiten entre rondas o preguntas que salen
  en varias sesiones y ya no sorprenden.

## 7. Cierre

- El facilitador vuelca las plantillas en un hilo o documento compartido.
- Solo con resultados reales se decide qué cartas reescribir o sustituir.
  Hasta entonces, **los mazos no se tocan**.
