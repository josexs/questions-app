# Plantilla de evaluación — Playtest de contenido

Una fila por cada respuesta revelada en una ronda. Copiar la tabla tantas
veces como rondas (una tabla por ronda mantiene el contexto).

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
Modo: Familiar / Adulto / Caos (tachar lo que no sea)
Jugadores: __ (nombres o alias: __)
Unidad [id]: __ — "___"
Respuestas ofrecidas: __ · ¿Texto libre permitido?: sí / no

| # | Respuesta [id o «libre»] | Tipo | Votos | Valoración | Observaciones |
|---|---|---|---|---|---|
| A | | carta / libre | | | |
| B | | carta / libre | | | |
| C | | carta / libre | | | |
| D | | carta / libre | | | |
| … | | | | | |

Ganadora(s): __ (id) · ¿Empate? sí / no · ¿Merecida? sí / no (¿por qué?): __
```

## Versión CSV (para hoja de cálculo)

```csv
sesion,ronda,modo,jugadores,unidad_id,pregunta,respuesta_id,respuesta,tipo,texto_libre_permitido,votos,empate,valoracion,observaciones
1,1,familiar,5,fam-q-merienda-01,"¿Qué se lleva la tía a la merienda?",fam-a-tupper-01,"El tupper de tres semanas.",carta,si,3,no,funciona,"remate inmediato al leerla"
```

## Resumen de sesión (una por sesión, al terminar)

```md
## Resumen sesión __ (modo __, __ jugadores)
- Rondas jugadas: __ · Unidades distintas: __
- Respuestas registradas: __ (funciona __ · absurda-buena __ · floja __ · rota __ · repetitiva __)
- Preguntas que no funcionaron con nada: __ (ids)
- Respuestas que nadie elegiría: __ (ids)
- Empates en votos: __ (¿se entendió el reparto de puntos?)
- Temas que acapararon (solo Adulto): __
- Cita literal de la combinación más graciosa: __
- Cita literal de la más rota/confusa: __
- ¿Revancha probada? sí / no · Observaciones: __
- ¿Repetirías este modo tal cual? sí / con cambios (cuáles): __
```

## Ejemplo rellenado

```md
### Sesión 2 · Ronda 1/3
Modo: Familiar
Jugadores: 5 (Ana, Beto, Carla, Dani, Elena)
Unidad [fam-q-nevera-03]: "¿Qué hay en la nevera a las 3 de la mañana?"
Respuestas ofrecidas: 6 · ¿Texto libre permitido?: sí

| # | Respuesta [id o «libre»] | Tipo | Votos | Valoración | Observaciones |
|---|---|---|---|---|---|
| A | fam-a-tupper-misterioso-01 "Un tupper misterioso." | carta | 3 | funciona | Risas al leerlo |
| B | libre "Queso con fecha sospechosa." | libre | 1 | floja | Se entiende, sin reacción |
| C | fam-a-cerveza-04 "La última cerveza." | carta | 1 | absurda-buena | Funciona por lo inesperado |

Ganadora(s): A · ¿Empate? no · ¿Merecida? sí, fue la más celebrada en voz alta.
```

Los IDs y textos del ejemplo son inventados: no son contenido real de la
biblioteca.
