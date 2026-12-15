# Guías editoriales — Caos en la Mesa

Estándar para construir la biblioteca nueva desde cero. Calidad por encima de cantidad: ninguna tarjeta entra sin decisión explícita del propietario.

## 1. Principios

1. **La frase completa manda.** Se evalúa la combinación pregunta + respuesta, nunca las tarjetas por separado.
2. **Pocas y buenas.** Mejor 10 preguntas que funcionen con 30 respuestas que 100 tarjetas mediocres.
3. **El propietario decide.** La IA propone y revisa; solo el propietario aprueba y publica. Nada se auto-publica.
4. **Cada modo tiene su tono.** No se fuerza contenido de un modo en otro.

## 2. Preguntas (unidades editoriales)

Cada pregunta es una **unidad editorial**: lleva sus propias respuestas anidadas y se publica solo cuando la unidad está completa.

- Redacción natural: debe leerse en voz alta sin tropezones ni necesidad de "arreglarla" al leer.
- Situación reconocible y con contexto suficiente (quién, dónde, cuándo) para que la respuesta tenga sentido.
- Original pero comprensible por cualquiera del grupo; nada de información privada ni chistes solo para iniciados.
- **Sin marcador `____`**: el texto de la pregunta nunca lleva hueco; las respuestas propias la completan o contestan.
- **Mínimo 5 respuestas propias** para publicar (regla técnica del Studio).
- **Respuesta libre opcional**: cada unidad indica si además admite respuesta inventada (`allowFreeText`) o solo elegir carta.
- Prohibido:
  - Marcos que exijan una clase semántica rara (fenómenos, citas textuales, "una sola palabra", lemas) salvo que sus respuestas la cubran.
  - Estructuras del tipo "decía / dice / haría es / dirían es / se resume en una palabra" + sintagma.
  - Frases genéricas ("Lo mejor del verano es…") o forzadas.
  - Longitud: 8–280 caracteres.

## 3. Respuestas (propias de su pregunta)

- Cada respuesta pertenece a **una** pregunta: 2–140 caracteres, sin `____`.
- Debe encajar con **su** pregunta (gramática y sentido), no con todo el modo.
- Humor, sorpresa o ingenio con imagen clara; evitar lo aleatorio sin relación semántica con la pregunta.
- Sin duplicados ni variaciones superficiales de la misma idea con otras palabras dentro de la unidad.
- Las unidades con respuesta libre admitida también funcionan con respuestas inventadas; las 5+ propias garantizan partida sin depender de ellas.

## 4. Combinaciones

- Aceptar: pregunta + respuesta con imagen inmediata, aunque sea absurda (absurdo intencionado con gracia).
- Rechazar: frase rota, incomprensible o que necesita explicación; gracia que depende de forzar la lectura.
- La vista previa del Studio usa las **respuestas propias** de la unidad (revisión manual, no es IA).
- Una unidad con más de un tercio de combinaciones flojas se reescribe o se descarta.

## 5. Modos

- `familiar`: apto para todos los públicos. Humor cotidiano, nada adulto, nada que requiera contexto íntimo.
- `adult`: humor adulto y atrevido, siempre jugable; controles de edad existentes intactos. Nunca en el mazo familiar.
- `chaos`: atrevido, absurdo o imprevisible, pero con frase gramatical e imagen con gracia. Absurdo ≠ aleatorio ni roto.
- No se cambian las reglas técnicas de los modos.

## 6. Flujo editorial (Content Studio)

`draft` → `pending` → `approved` → `published`, con `archived` como vía de retirada y borrado individual cuando proceda. Publicar es siempre una acción manual del propietario (marcar `published`; los mazos se recargan al instante, sin paso separado ni instantáneas): las propuestas (incluidas las asistidas por IA) entran como borradores o aprobadas sin publicar. Antes de publicar una unidad: texto sin marcador, 5+ respuestas propias, vista previa con sus respuestas.

Contrato de propuestas v2 (`studio-proposals/2`): cada ítem es una pregunta con su `answers` (5–10) y `allowFreeText`. El contrato v1 (tarjetas planas con `____`) sigue aceptado pero es legado: el contenido nuevo usa v2.

## 7. Papel de la IA

La IA puede: proponer preguntas y respuestas, proponer variantes, detectar duplicados y preguntas demasiado parecidas, señalar ambigüedades, evaluar combinaciones y revisar naturalidad, humor y claridad. No publica, no aprueba y no sustituye el criterio humano. No existe integración LLM real hasta que se implemente y configure un proveedor (hoy solo hay generación de prompts).

En Content Studio el propietario puede generar prompts contextuales, copiarlos a OpenCode y pegar su respuesta JSON en Propuestas > Importar. Hay dos asistencias: la general (Biblioteca > Nueva carta > Asistencia OpenCode, contrato v1) y la de unidades (Generar > Unidades editoriales, contrato v2 con pregunta + respuestas). Cada ítem se revisa, edita, aprueba o rechaza individualmente; nada entra solo.

## 8. Convención de IDs (biblioteca nueva)

IDs descriptivos en minúsculas con guiones, con prefijo de modo distinto al de la biblioteca eliminada (no reutilizar patrones antiguos). Ejemplo: `fam-q-merienda-01`, `fam-a-mando-distancia-01`. Deben ser únicos en toda la biblioteca.

## 9. Lista de aceptación (toda tarjeta debe cumplirla)

1. Naturalidad: se lee en voz alta sin arreglos.
2. Originalidad: no recuerda a otra tarjeta existente.
3. Potencial humorístico: provoca imagen o sonrisa, no indiferencia.
4. Claridad: cualquiera la entiende sin contexto extra.
5. Compatibilidad: funciona en la mayoría de combinaciones de su modo.
6. Sin ambigüedades involuntarias.
7. Adecuación al modo.
