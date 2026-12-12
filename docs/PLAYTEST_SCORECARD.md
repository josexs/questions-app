# Plantilla de evaluación — Playtest de contenido

Una fila por cada combinación pregunta + respuesta revelada. Copiar la tabla
tantas veces como rondas (una tabla por ronda mantiene el contexto).

## Valores de valoración

| Valor | Significado |
|---|---|
| `funciona` | Resulta graciosa o tiene sentido tal cual. |
| `absurda-buena` | Sin sentido literal, pero funciona como humor. |
| `floja` | Se entiende, no provoca reacción. |
| `rota` | Gramaticalmente incorrecta o imposible de interpretar. |
| `repetitiva` | Recuerda demasiado a otra combinación ya vista. |

## Tabla por ronda (copiar y rellenar)

```md
### Sesión __ · Ronda __/__
Mazo: Familiar / Adult / Chaos (tachar lo que no sea)
Jugadores: __ (nombres o alias: __)
Pregunta [id]: __ — "___"

| # | Respuesta [id] | Votos | Valoración | Observaciones |
|---|---|---|---|---|
| A | | | | |
| B | | | | |
| C | | | | |
| D | | | | |
| … | | | | |

Ganadora: __ (id) · ¿Merecida? sí / no (¿por qué?): __
```

## Versión CSV (para hoja de cálculo)

```csv
sesion,ronda,mazo,jugadores,pregunta_id,pregunta,respuesta_id,respuesta,formato,votos,valoracion,observaciones
1,1,familiar,5,fq-cards-1,"¿Qué llevó ____ a la cena familiar para arreglarlo todo?",fa-09,"Un calcetín con opinión política.",cards,3,funciona,"remate inmediato al leerla"
```

## Resumen de sesión (una por sesión, al terminar)

```md
## Resumen sesión __ (mazo __, __ jugadores)
- Combinaciones registradas: __ (funciona __ · absurda-buena __ · floja __ · rota __ · repetitiva __)
- Preguntas que no funcionaron con nada: __ (ids)
- Cartas que nadie elegiría: __ (ids)
- Temas que acaparan (solo Adult): __
- Cita literal de la combinación más graciosa: __
- Cita literal de la más rota/confusa: __
- ¿Repetirías este mazo tal cual? sí / con cambios (cuáles): __
```

## Ejemplo rellenado

```md
### Sesión 2 · Ronda 1/3
Mazo: Familiar
Jugadores: 5 (Ana, Beto, Carla, Dani, Elena)
Pregunta [fq-cards-5]: "Nadie se esperaba que el regalo del amigo invisible fuera ____."

| # | Respuesta [id] | Votos | Valoración | Observaciones |
|---|---|---|---|---|
| A | fa-51 "Un disfraz de croqueta gigante." | 3 | funciona | Risas al leer "croqueta gigante" como regalo |
| B | fa-20 "La contraseña del Netflix familiar." | 1 | floja | Se entiende, sin reacción |
| C | fa-33 "Un loro que solo dice '¿quién fue?'." | 1 | absurda-buena | No tiene sentido y por eso funciona |

Ganadora: A · ¿Merecida? sí, fue la más celebrada en voz alta.
```
