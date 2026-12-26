#!/usr/bin/env node
/**
 * Migra preguntas con hueco (____) a preguntas completas (modelo unidad).
 *
 * - Reescribe texto de la pregunta (completa, sin hueco).
 * - Convierte la carta en unidad con respuestas propias completas.
 * - No toca valoraciones/historial: mantiene el mismo `id` (misma identidad).
 *   DECISIÓN: se conserva el id para no romper referencias históricas; el texto
 *   cambia editorialmente. Si se quisiera resetear valoraciones, habría que
 *   crear ids nuevos y retirar los antiguos (no se hace aquí).
 *
 * Uso:
 *   node apps/server/scripts/content/fix-blank-questions.mjs --dry-run   # diff
 *   node apps/server/scripts/content/fix-blank-questions.mjs --apply     # reescribe packs en disco
 */
import fs from 'node:fs';

const PACKS = [
  'packages/content/packs/base-familiar.json',
  'packages/content/packs/base-adult.json',
  'packages/content/packs/base-chaos.json',
];

// Rewrites: id -> { text, answers: string[], allowFreeText? }
// Todas las preguntas quedan completas (sin ____) y con respuestas completas.
export const REWRITES = {
  // ===== FAMILIAR =====
  'fq-cards-1': { text: '¿Qué llevarías a una cena familiar para arreglarlo todo?', answers: ['Un tupper misterioso que salva cualquier silencio incómodo.', 'Mi dignidad recién planchada para la ocasión.', 'Un abrazo incómodamente largo pero sincero.', 'La audacia de quien no ha leído el chat familiar.', 'Una tortilla de patata como ofrenda de paz.', 'El Wi-Fi del vecino y una fe ciega en la noche.'] },
  'fq-cards-2': { text: '¿Qué ha pasado de verdad para que el grupo de WhatsApp lleve tres días en silencio?', answers: ['Alguien mandó un audio de cuatro minutos y nadie se atreve a abrirlo.', 'Una encuesta sobre quién limpia la casa y salió el caos.', 'El primo respondió “jajaja” a un mensaje serio.', 'Un sticker se fue al grupo equivocado y todavía escuece.', 'La tía preguntó por política a las 23:47.', 'Todos están esperando a que otro felicite primero el cumpleaños.'] },
  'fq-cards-3': { text: '¿Cuál sería la única prueba del crimen en una cena familiar?', answers: ['Un tupper vacío con restos de croquetas.', 'El mando de la tele escondido bajo un cojín.', 'Una servilleta con un plan dibujado a bolígrafo.', 'La última aceituna desaparecida sin testigos.', 'Un mensaje de voz enviado por accidente al grupo.', 'Las migas en el sofá justo donde nadie se sentó.'] },
  'fq-cards-4': { text: '¿Qué haría desaparecer un mago en un cumpleaños para dejar a todos boquiabiertos?', answers: ['La última porción de tarta delante de los niños.', 'La vergüenza del cuñado por cinco minutos.', 'El turno de fregar de quien siempre se escaquea.', 'Todas las sillas justo antes de sentarse.', 'El Wi-Fi para que la familia hable entre sí.', 'El discurso improvisado del tío antes de que empiece.'] },
  'fq-cards-5': { text: '¿Qué regalo de amigo invisible nadie se esperaba en la cena familiar?', answers: ['Una taza con la frase “yo no he sido”.', 'Un vale para no lavar platos durante una noche.', 'Un calcetín suelto envuelto como si fuera joyería.', 'Una foto enmarcada del momento más vergonzoso del año.', 'Un manual para sobrevivir a los domingos en familia.', 'Una planta que sobrevive mejor que las conversaciones.'] },
  'fq-hyb-1': { text: '¿Cómo se llamaría el nuevo superhéroe de tu barrio?', allowFreeText: true, answers: ['Capitán Siesta, defensor de la sobremesa.', 'La Mujer Tupper, salvadora de las sobras.', 'Supervecino, llega tarde pero avisa por el grupo.', 'El Increíble Apagavelas de cumpleaños ajenos.', 'Doña Bolsa Reutilizable contra el caos.', 'Churrimán, héroe pegajoso pero efectivo.'] },
  'fq-hyb-2': { text: '¿Qué impondría la próxima moda de verano en tu barrio?', allowFreeText: true, answers: ['Llevar chanclas con calcetines como acto de orgullo.', 'Abanicos del tamaño de una sombrilla de playa.', 'Camisetas con frases que tu madre aprobaría.', 'Gafas de sol tan grandes que oculten el lunes.', 'Bañadores con bolsillo para llevar croquetas.', 'Protector solar nivel “pared blanca”.'] },
  'fq-hyb-3': { text: 'Si los perros pudieran hablar, ¿qué pedirían primero?', allowFreeText: true, answers: ['Un sindicato de paseos más largos.', 'Que la croqueta caída sea patrimonio legal del perro.', 'Prohibir la palabra “baño” en casa.', 'Un sofá propio y otro para invitados humanos.', 'Que el veterinario explique sus intenciones.', 'Más “buen chico” y menos fotos con gorritos.'] },
  'fq-hyb-4': { text: '¿Cuál sería el secreto mejor guardado de la abuela?', allowFreeText: true, answers: ['Que la receta famosa sale de un sobre.', 'Que sabe perfectamente quién rompió el jarrón en 1998.', 'Que tiene un grupo de WhatsApp más activo que el tuyo.', 'Que guarda dinero en una lata que todos conocen.', 'Que gana siempre al mus haciendo trampas con cariño.', 'Que su “un poquito” de picante es una declaración de guerra.'] },
  'fq-hyb-5': { text: '¿Qué sería lo primero que visitaría un alienígena en tu barrio?', allowFreeText: true, answers: ['La terraza donde se arregla el mundo a gritos.', 'El bar que pone tapas como si no hubiera crisis.', 'La máquina de vending que se traga monedas.', 'La reunión de comunidad, por puro terror científico.', 'El parque donde los abuelos juegan a las cartas.', 'La cola del súper un sábado por la mañana.'] },
  'fq-cards-6': { text: '¿Qué prohibiría el alcalde en todo el municipio para mantener la paz?', answers: ['Los audios de más de un minuto en el grupo vecinal.', 'Las obras a las ocho de la mañana en sábado.', 'Discutir de fútbol en la cola del pan.', 'Hacer barbacoa cuando hay colada tendida.', 'Poner la televisión a volumen “cuñado”.', 'Aparcar ocupando dos plazas “solo un momento”.'] },
  'fq-cards-7': { text: '¿Qué atracción sorpresa tendría la feria de este año?', answers: ['Una noria que va al ritmo de la conversación de tu tía.', 'El autos de choque de las facturas pendientes.', 'Una caseta de tiro al cuñado inflable.', 'La montaña rusa de la cuesta de enero.', 'Un puesto de churros con turno por DNI.', 'El bingo donde el premio es no fregar.'] },
  'fq-cards-8': { text: '¿De qué lleva todo el fin de semana hablando el pueblo?', answers: ['De quién se llevó las sobras de la fiesta.', 'De un ruido misterioso que resultó ser el vecino roncando.', 'De la paella que “estaba un poco sosa”.', 'De que alguien aparcó recto a la primera.', 'De un WhatsApp reenviado como si fuera noticia.', 'De la cabra que se escapó y visitó el bar.'] },
  'fq-hyb-6': { text: '¿A qué sabría el nuevo sabor de helado más raro del verano?', allowFreeText: true, answers: ['A siesta de domingo con ventilador.', 'A último día de vacaciones.', 'A gazpacho que no pidió nadie.', 'A abrazo de abuela con colonia de menta.', 'A piscina municipal y decisión cuestionable.', 'A turrón blando en pleno agosto.'] },
  'fq-hyb-7': { text: '¿Cómo se llamaría el grupo de WhatsApp de la familia?', allowFreeText: true, answers: ['“Los que no leen pero opinan”.', '“Familia Unida (menos en Nochebuena)”.', '“Avisos, audios y dramas”.', '“Operación croqueta”.', '“Nos vemos el domingo (o no)”.', '“Admins: mamá y el caos”.'] },
  'fq-hyb-8': { text: '¿Qué han expuesto en el museo como si fuera arte moderno?', allowFreeText: true, answers: ['La silla donde se acumula la ropa limpia.', 'Un tupper sin tapa buscando a su alma gemela.', 'El cable misterioso que nadie se atreve a tirar.', 'Una reunión de vecinos en formato performance.', 'La torre de platos de “ya los friego luego”.', 'Un mando a distancia envuelto en film transparente.'] },
  'fq-cards-9': { text: '¿Cuál fue el secreto del éxito de la verbena del pueblo?', answers: ['La abuela sacando pasos prohibidos en la pista.', 'Una tortilla gigante que unió a facciones enemigas.', 'El DJ poniendo la misma canción hasta que gustó.', 'Los churros de emergencia a las tres de la mañana.', 'Un limbo improvisado con la cuerda de tender.', 'La promesa colectiva de no hablar de política.'] },

  // ===== ADULT =====
  'aq-cards-1': { text: '¿Qué pone en su perfil de citas que ya te hace sospechar?', answers: ['“Busco algo casual, como mi responsabilidad afectiva”.', '“1,90 si cuenta la autoestima”.', '“Amante de la aventura y de desaparecer el martes”.', '“Solo vengo a mirar”, en una app de citas.', '“Fan del gym”, pero solo en la bio.', '“Sin dramas”, dicho por la persona más dramática del mundo.'] },
  'aq-cards-2': { text: '¿Cómo resumirías la resaca de ayer en una frase?', answers: ['He visto a Dios y me ha pedido que baje la voz.', 'Mi alma pidió el traslado a otro cuerpo.', 'El agua sabe a arrepentimiento.', 'Ayer fui joven por última vez.', 'No recuerdo nada, pero mi banco sí.', 'Tengo sed hasta de recuerdos.'] },
  'aq-cards-3': { text: '¿Qué hiciste para que tu ex te bloqueara?', answers: ['Mandarle un “¿estás?” a las 3:12 como un poeta triste.', 'Responder a su historia con un ensayo de cinco párrafos.', 'Dar like a una foto de 2014 en modo arqueólogo.', 'Pedirle la sudadera como si fuera patrimonio común.', 'Decir “he madurado” y demostrar lo contrario en 10 minutos.', 'Mandar un meme que solo era gracioso en mi cabeza.'] },
  'aq-cards-4': { text: '¿Qué es lo último que recuerdas de la despedida de soltero?', answers: ['Un brindis que parecía buena idea y no lo era.', 'Alguien gritando “YO CONTROLO” antes del desastre.', 'Una corona de plástico con demasiada autoridad.', 'Un karaoke donde se perdieron amistades.', 'El taxista juzgándome en silencio profesional.', 'Una foto que no debería existir pero existe.'] },
  'aq-hyb-1': { text: '¿Por qué brindó el jefe en la cena de empresa para empeorarlo todo?', allowFreeText: true, answers: ['“Por el equipo, que aguanta mis ideas”.', 'Por los objetivos que se inventó esa misma mañana.', 'Por bajar el sueldo emocional con champán barato.', 'Porque confundió la cena con un podcast motivacional.', 'Por “la familia” de empresa, que cobra en pizza.', 'Porque alguien le dio un micro y nadie lo paró.'] },
  'aq-hyb-2': { text: '¿Qué vistas prometía realmente la reseña del hotel?', allowFreeText: true, answers: ['A un muro tan cerca que podías saludarlo.', 'Al aire acondicionado del vecino sudando contigo.', 'A la obra que empezaba puntual a las 7:00.', 'A una piscina del tamaño de un cubo de fregar.', 'A un parking iluminado como estadio.', 'Al drama de la pareja de la habitación de al lado.'] },
  'aq-hyb-3': { text: '¿Qué mencionó el padrino en el discurso para torcer la boda?', allowFreeText: true, answers: ['El ex “que también era majete”.', 'La despedida de soltero y sus pruebas gráficas.', 'Que esto “era una apuesta, literalmente”.', 'Un secreto que empezaba por “nadie lo sabe, pero…”.', 'La vez que el novio lloró con un anuncio.', 'Que la novia podía aspirar más, pero con cariño.'] },
  'aq-cards-5': { text: '¿Qué sacó alguien en mitad de la fiesta para dejar al grupo en silencio?', answers: ['Una guitarra para tocar “una que se sabe”.', 'Un PowerPoint de criptomonedas.', 'Las fotos de su bebé sin control de volumen.', 'Un anillo y una pregunta incómoda.', 'Una teoría conspiranoica con hilo conductor.', 'La cuenta dividida al céntimo en una servilleta.'] },
  'aq-cards-6': { text: '¿Qué grabó la cámara de seguridad del hotel a las 4 de la mañana?', answers: ['Una negociación seria con una máquina de snacks.', 'A alguien intentando abrir la habitación con una tarjeta de IKEA.', 'Una carrera de pasillo en toalla y dignidad cero.', 'A dos personas jurando silencio y tropezando.', 'Un abrazo intenso con una planta decorativa.', 'A un héroe cargando zapatos y malas decisiones.'] },
  'aq-hyb-4': { text: '¿Qué representa realmente el tatuaje que te hiciste de fiesta?', allowFreeText: true, answers: ['La prueba de que no hay que mezclar tequila y decisiones.', 'Un dragón que parece una lagartija con baja autoestima.', 'Una frase en latín inventado.', 'El nombre mal escrito de alguien “inolvidable”.', 'Un símbolo que ahora significa otra cosa en internet.', 'La etapa en la que tu criterio estaba de vacaciones.'] },
  'aq-hyb-5': { text: '¿Qué excusa diste para llegar tarde al trabajo y coló sorprendentemente?', allowFreeText: true, answers: ['“Mi alarma sonó en otro huso horario emocional”.', 'Se me quedó la dignidad cargando y esperé.', 'Una paloma me declaró la guerra personal.', 'Me encerré fuera de casa con la confianza dentro.', 'El ascensor decidió que hoy meditábamos.', 'Google Maps me llevó por un arco de redención.'] },
  'aq-cards-7': { text: '¿Qué hizo que la lista de bloqueados creciera esa noche?', answers: ['Un “te digo la verdad” que nadie pidió.', 'Un audio borracho de 7 minutos con plot twist.', 'Un ex comentando fuego en fotos de 2016.', 'Una encuesta pasivo-agresiva en stories.', 'Un “¿ya has llegado?” enviado 14 veces.', 'La frase “te lo digo por tu bien” a las 2:00.'] },

  // ===== CHAOS =====
  'cq-cards-1': { text: '¿Qué te llevarías al apocalipsis para sobrevivir con estilo?', answers: ['Un pato de goma con autoridad moral.', 'La abuela, que ya sobrevivió a todo.', 'Un tupper infinito de croquetas.', 'La contraseña del Wi-Fi del búnker vecino.', 'Una chancla con puntería legendaria.', 'Un manual de calma que usaré como arma.'] },
  'cq-cards-2': { text: '¿Qué obliga a adorar la nueva ley absurda del país?', answers: ['A la impresora que solo falla cuando hay prisa.', 'Al semáforo en rojo cuando no viene nadie.', 'A la cuchara que se cae dentro de la sopa.', 'Al ticket del supermercado interminable.', 'A la batería del móvil al 1%.', 'Al lunes, pero con ceremonia oficial.'] },
  'cq-cards-3': { text: '¿Qué invento cambiaría el mundo para peor o para mejor?', answers: ['Una alarma que también se levanta por ti.', 'Un botón para deshacer lo dicho hace cinco segundos.', 'Una app que traduce lo que quiso decir tu jefe.', 'Calcetines que encuentran a su pareja perdida.', 'Un microondas que juzga tus elecciones vitales.', 'Una mochila que guarda la motivación.'] },
  'cq-cards-4': { text: '¿Qué mascota secreta escondes en casa sin que nadie lo sepa?', answers: ['Un mapache con DNI falso.', 'Un dragón tamaño iguana con problemas de actitud.', 'Una paloma que cobra alquiler.', 'Un pulpo que roba calcetines.', 'Un gato que también es tu jefe.', 'Una cabra influencer con millón de seguidores.'] },
  'cq-hyb-1': { text: '¿Cómo se llamaría el próximo reality de la tele más caótico?', allowFreeText: true, answers: ['“Supervivientes: reunión de vecinos”.', '“La isla de las notificaciones”.', '“Gran Hermano: grupo de WhatsApp”.', '“MasterChef pero con microondas”.', '“Quién quiere casarse con mi cargador”.', '“Operación Triunfo de gente que llega tarde”.'] },
  'cq-hyb-2': { text: '¿Qué usarías como arma en una pelea de almohadas?', allowFreeText: true, answers: ['Un cojín con rencor acumulado.', 'La almohada fría del lado bueno de la cama.', 'Un peluche que ha visto demasiadas cosas.', 'Un edredón nórdico con complejo de campeón.', 'La funda de almohada de la abuela, legendaria.', 'Un cojín de avión cargado de decepción.'] },
  'cq-hyb-3': { text: '¿Cuál es la maldición de esta casa?', allowFreeText: true, answers: ['Siempre falta un tupper y sobra una tapa.', 'El Wi-Fi se va cuando dices “importante”.', 'La luz del baño atrae confesiones familiares.', 'Cada cajón tiene tres cosas y ninguna útil.', 'El enchufe funciona según su estado de ánimo.', 'Siempre hay una visita cuando estás en pijama.'] },
  'cq-cards-5': { text: '¿Qué provocó la caída del reino en tiempo récord?', answers: ['Un correo con “responder a todos”.', 'Una reunión que pudo ser un mensaje.', 'El caballero que se perdió siguiendo el GPS.', 'Una profecía escrita con faltas de ortografía.', 'El dragón pidiendo teletrabajo.', 'Un hechizo de autocorrector maldito.'] },
  'cq-cards-6': { text: '¿En qué consiste el nuevo deporte olímpico más absurdo?', answers: ['Correr con la compra sin que se rompa la bolsa.', 'Abrir un tupper hermético a la primera.', 'Aguantar una videollamada sin decir “se me oye”.', 'Encontrar el final del celo en menos de un minuto.', 'Meter el edredón en la funda sin rendirse.', 'Caminar descalzo por casa sin pisar un Lego.'] },
  'cq-hyb-4': { text: '¿Qué serviría el restaurante del fin del mundo en su menú?', allowFreeText: true, answers: ['Croquetas de “mejor no preguntes”.', 'Sopa de lágrimas con crujiente de esperanza.', 'Tostada de aguacate a precio de alquiler.', 'Pizza fría de ayer, edición premium.', 'Café tan fuerte que revive civilizaciones.', 'Tarta de galleta con certificado de caos.'] },
  'cq-hyb-5': { text: '¿Qué invocas con tu grito de guerra definitivo?', allowFreeText: true, answers: ['A mi yo de antes de abrir el correo.', 'A la abuela, que viene con chancla y soluciones.', 'A los dioses del “cinco minutitos más”.', 'A una fila de supermercado que avance.', 'A un Wi-Fi estable en el momento crítico.', 'A la energía de quien no se apunta a planes.'] },
  'cq-cards-7': { text: '¿Qué piden los alienígenas a cambio de no invadirnos?', answers: ['La receta exacta de la tortilla de patata.', 'Que les expliquemos los audios de WhatsApp.', 'Un paquete de galletas de la abuela.', 'Nuestro mejor meme firmado en exclusiva.', 'La chancla legendaria como arma diplomática.', 'Que dejemos de contestar “ok.” en seco.'] },
};

function applyToPack(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const pack = JSON.parse(raw);
  const beforeAfter = [];
  let changed = 0;

  for (const card of pack.cards) {
    if (card.type !== 'question') continue;
    const rw = REWRITES[card.id];
    const hasBlank = /_{2,}/.test(card.text);
    if (!rw && !hasBlank) continue;
    if (!rw && hasBlank) {
      throw new Error(`Missing rewrite for blank question ${card.id} in ${file}: ${card.text}`);
    }
    const before = card.text;
    card.text = rw.text;
    beforeAfter.push({ file, id: card.id, before, after: card.text });
    changed++;
  }

  // Also sanity: no blanks remain
  const remaining = pack.cards.filter((c) => c.type === 'question' && /_{2,}/.test(c.text));
  if (remaining.length) {
    throw new Error(`Blanks still remain in ${file}: ${remaining.map((c) => c.id).join(', ')}`);
  }

  return { pack, beforeAfter, changed, remaining: 0 };
}


const mode = process.argv.includes('--apply') ? 'apply' : 'dry-run';
let total = 0;
const report = [];
for (const file of PACKS) {
  const { pack, beforeAfter, changed } = applyToPack(file);
  total += changed;
  report.push(...beforeAfter);
  if (mode === 'apply') {
    fs.writeFileSync(file, JSON.stringify(pack, null, 2) + '\n', 'utf8');
    console.log(`APPLIED ${file} (${changed} questions)`);
  } else {
    console.log(`DRY-RUN ${file} (${changed} questions)`);
  }
}

console.log(`\nTotal rewritten: ${total}`);
console.log('\n# Before/After');
for (const r of report) {
  console.log(`- ${r.id}`);
  console.log(`  - BEFORE: ${r.before}`);
  console.log(`  - AFTER:  ${r.after}`);
}
