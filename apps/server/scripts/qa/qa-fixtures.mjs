#!/usr/bin/env node
/**
 * Fixtures deterministas para el QA aislado (solo memoria, nunca Atlas).
 *
 * - Conjunto pequeño y fijo: 4 unidades editoriales `familiar`, cada una
 *   con su pregunta y 6 respuestas propias (cubre el escenario E2E:
 *   3 jugadores, 1 ronda = 1 unidad, con margen para la revancha).
 * - IDs `qa-u-*`: no colisionan con los base (`fq-`/`fa-`/…) ni con nada
 *   que genere el seed normal, así que producción nunca los ve.
 * - `status: 'published'` + `source: 'manual'`: entran por el mismo modelo
 *   de datos y la misma consulta (`studio_cards` con `status=published`)
 *   que usa el runtime real. No hay bypass: sin publicadas, `start`
 *   sigue rechazando.
 * - Idempotente: upsert por `_id`; se puede ejecutar N veces sin duplicar.
 *
 * Uso (scripts QA): conectar al MongoDB en memoria y llamar a
 * `seedQaFixtures(db)` ANTES de arrancar el servidor; el arranque normal
 * (carga de publicadas) los recoge sin cambios en el código de producción.
 */

function unit(id, text, answerTexts, allowFreeText = true) {
  const ts = '2026-01-01T00:00:00.000Z';
  return {
    _id: id,
    kind: 'question',
    mode: 'familiar',
    responseFormat: null,
    text,
    category: 'qa',
    status: 'published',
    source: 'manual',
    effect: undefined,
    contentRating: 'familiar',
    tags: ['qa'],
    answers: answerTexts.map((t, i) => ({
      id: `${id}-a${i + 1}`,
      text: t,
      category: 'qa',
      createdAt: ts,
      updatedAt: ts,
    })),
    allowFreeText,
    createdAt: ts,
    updatedAt: ts,
  };
}

export const QA_CARD_IDS = Object.freeze(['qa-u-01', 'qa-u-02', 'qa-u-03', 'qa-u-04']);

export const QA_CARDS = Object.freeze([
  unit('qa-u-01', '¿Qué hay en la nevera a las 3 de la mañana?', [
    'Un tupper misterioso del fondo de la nevera.',
    'Una tortilla de patatas con cebolla.',
    'El mando a distancia desaparecido.',
    'Una siesta de veinte minutos en forma de flan.',
    'La playlist de verano del 2012 en un imán.',
    'Un paraguas roto pero con historia.',
  ]),
  unit('qa-u-02', '¿Qué se escucha en la cocina de madrugada?', [
    'El vecino que riega las plantas cantando.',
    'Las zapatillas de estar por casa arrastrándose.',
    'Un puzzle de mil piezas cayéndose al suelo.',
    'El gato durmiendo en el sofá (ronca).',
    'Palomitas para una película mala.',
    'La terraza al atardecer, en diferido.',
  ]),
  unit('qa-u-03', '¿Qué llevó el vecino a la cena de la escalera?', [
    'Una tortilla sin cuajar y sin pedir perdón.',
    'El paraguas roto de la otra vez.',
    'Un discurso sobre la humedad.',
    'Tres sillas plegables y cero ensalada.',
    'La playlist de verano del 2012 otra vez.',
    'Un tupper vacío para llevarse las sobras.',
  ]),
  unit('qa-u-04', '¿Qué aparece siempre en las fotos familiares?', [
    'El tío que parpadea en todas.',
    'Un perro que no era de la familia.',
    'La mano de alguien cortando el encuadre.',
    'El mismo jersey de hace diez años.',
    'Una sombrilla clavada en la arena.',
    'El gato durmiendo en el sofá, de fondo.',
  ]),
]);

/**
 * Inserta (o repone como publicadas) las fixtures QA en la BD indicada.
 * Devuelve `{ total, upserted }`. Nunca borra nada.
 */
export async function seedQaFixtures(db) {
  const ts = new Date().toISOString();
  let upserted = 0;
  for (const c of QA_CARDS) {
    // createdAt/updatedAt de la fixture no pisan: el upsert los fija.
    const { createdAt: _c, updatedAt: _u, ...rest } = c;
    void _c; void _u;
    const res = await db.collection('studio_cards').updateOne(
      { _id: c._id },
      {
        $set: { ...rest, status: 'published', updatedAt: ts },
        $setOnInsert: { createdAt: ts },
      },
      { upsert: true },
    );
    if (res.upsertedCount > 0) upserted++;
  }
  const total = await db.collection('studio_cards').countDocuments({ _id: { $in: [...QA_CARD_IDS] } });
  return { total, upserted };
}
