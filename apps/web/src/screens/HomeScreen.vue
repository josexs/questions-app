<script setup lang="ts">
import StudioAdmin from '../admin/StudioAdmin.vue';
import BrandLogo from '../components/BrandLogo.vue';

defineProps<{ ui: any }>();
</script>

<template>
<!-- HOME -->
    <main v-if="ui.view === 'admin'" class="screen admin">
      <button class="back" @click="ui.goHome">← Volver al juego</button>
      <StudioAdmin />
    </main>
    <main v-else-if="ui.view === 'home'" class="screen home">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">Juego de cartas para gente maravillosa y cuestionable</p>
          <h1 class="display hero-title">Tus amigos tienen <span class="acid">la respuesta.</span><br />Tú tienes <span class="pink">el problema.</span></h1>
          <p class="lede">Crea una sala, comparte el código y jugad en tiempo real: responded, votad en anónimo y que gane la peor idea.</p>
          <div class="hero-actions">
            <button class="cta full-mobile hero-create" @click="ui.goCreate">Crear partida</button>
            <button class="cta ghost full-mobile hero-demo" @click="ui.goDemo">Probar una ronda (demo)</button>
            <div class="join-card join-card-primary">
              <p class="join-title">¿Tienes código?</p>
              <label class="field compact-field" for="join-room-code">
                <span>Código de sala</span>
                <input id="join-room-code" v-model="ui.form.code" class="input code-input-full" placeholder="Ej: K7M2PQ" maxlength="10" autocomplete="off" />
              </label>
              <label class="field compact-field" for="join-alias">
                <span>Tu alias</span>
                <input id="join-alias" v-model="ui.form.alias" class="input" placeholder="Ej: La Tía del Tupper" maxlength="16" />
              </label>
              <label class="check small-check" for="join-adult-accepted">
                <input id="join-adult-accepted" type="checkbox" v-model="ui.joinAdultAccepted" />
                <span>Acepto el aviso de contenido +18 (solo necesario en salas Adulto).</span>
              </label>
              <p class="form-error-slot" :class="{ visible: !!ui.joinFormError }" role="status" aria-live="polite" aria-atomic="true"><span v-if="ui.joinFormError">{{ ui.joinFormError }}</span></p>
              <button class="cta ghost full-mobile" :disabled="ui.loading || !ui.form.code.trim() || !ui.form.alias.trim() || (ui.joinFromInvite && ui.inviteRoomMode !== 'familiar' && ui.inviteRoomMode !== 'chaos' && !ui.joinAdultAccepted)" @click="ui.joinRoom()">Unirse a la partida</button>
            </div>
          </div>
        </div>
        <div class="hero-cards" aria-hidden="true">
          <span class="glow glow-a"></span>
          <span class="glow glow-b"></span>
          <span class="spark spark-a">✦</span>
          <span class="spark spark-b">✦</span>
          <BrandLogo class="hero-logo" />
          <div class="float-card question-float">
            <span class="card-label">PREGUNTA</span>
            <p>¿Qué hay en la nevera a las 3 de la mañana?</p>
          </div>
          <div class="float-card answer-float a1">
            <span class="card-label dark">RESPUESTA</span>
            <p>Un tupper misterioso del fondo de la nevera.</p>
          </div>
          <div class="vote-float">👍 5 votos</div>
          <div class="sticker">2-10 jugadores</div>
          <div class="sticker sticker2">en tiempo real</div>
        </div>
      </section>

      <div class="ticker" aria-hidden="true">
        <div class="ticker-track">
          <span>RESPONDE</span><i>✦</i><span class="t-pink">VOTA</span><i>✦</i><span>GANA</span><i>✦</i><span class="t-violet">PIERDE CON ESTILO</span><i>✦</i>
          <span>RESPONDE</span><i>✦</i><span class="t-pink">VOTA</span><i>✦</i><span>GANA</span><i>✦</i><span class="t-violet">PIERDE CON ESTILO</span><i>✦</i>
        </div>
      </div>

      <section class="demo">
        <div class="section-title">
          <p class="eyebrow">Así se juega</p>
          <h2 class="display small">Una ronda. <span class="acid">Cuatro pasos.</span> Cero vergüenza.</h2>
          <p class="lede">Esto es lo que pasa entre que alguien lee la pregunta y alguien pierde amigos.</p>
        </div>
        <div class="demo-grid">
          <article class="demo-scene">
            <span class="scene-tag">01 · Pregunta</span>
            <div class="scene-card scene-q">
              <span class="card-label">PREGUNTA</span>
              <p>¿Qué hay en la nevera a las 3 de la mañana?</p>
            </div>
            <p class="scene-cap">Alguien lee la pregunta en alto. El reloj no espera.</p>
          </article>
          <article class="demo-scene">
            <span class="scene-tag">02 · Respuestas</span>
            <div class="scene-stack">
              <div class="mini-card mc-a">Un tupper misterioso.</div>
              <div class="mini-card mc-b">La última cerveza.</div>
              <div class="mini-card mc-c">Queso con fecha sospechosa.</div>
            </div>
            <p class="scene-cap">Cada jugador responde: carta del mazo o su propia barbaridad.</p>
          </article>
          <article class="demo-scene">
            <span class="scene-tag">03 · Votación</span>
            <div class="scene-votes">
              <div class="vote-row"><span>Un tupper misterioso.</span><strong>5</strong></div>
              <div class="vote-row"><span>La última cerveza.</span><strong>2</strong></div>
              <div class="vote-row"><span>Queso con fecha sospechosa.</span><strong>3</strong></div>
              <span class="anon-chip">Voto anónimo</span>
            </div>
            <p class="scene-cap">Todos votan en anónimo. Puedes votarte a ti mismo; lo que no vale es votar dos veces.</p>
          </article>
          <article class="demo-scene">
            <span class="scene-tag">04 · Ganadora</span>
            <div class="scene-card scene-win">
              <span class="win-badge">+3</span>
              <p>“Un tupper misterioso.”</p>
              <span class="win-sub">La peor idea gana</span>
            </div>
            <p class="scene-cap">La más votada se lleva los puntos y la vergüenza ajena.</p>
          </article>
        </div>
      </section>

      <section class="modes">
        <div class="section-title">
          <p class="eyebrow">Tres formas de liar</p>
          <h2 class="display small">Elige tu <span class="pink">nivel de caos.</span></h2>
        </div>
        <div class="mode-showcase">
          <button type="button" class="mode-block familiar" @click="ui.goCreateMode('familiar')">
            <span class="mode-emoji" aria-hidden="true">🧸</span>
            <strong class="mode-name">Familiar</strong>
            <span class="mode-desc">Absurdo para todos los públicos.</span>
            <span class="mode-pick" aria-hidden="true">Elige →</span>
          </button>
          <button type="button" class="mode-block adult" @click="ui.goCreateMode('adult')">
            <span class="mode-emoji" aria-hidden="true">🔞</span>
            <strong class="mode-name">Adulto +18</strong>
            <span class="mode-desc">Humor picante. Solo mayores.</span>
            <span class="mode-pick" aria-hidden="true">Elige →</span>
          </button>
          <button type="button" class="mode-block chaos" @click="ui.goCreateMode('chaos')">
            <span class="mode-emoji" aria-hidden="true">🌀</span>
            <strong class="mode-name">Caos</strong>
            <span class="mode-desc">Reglas raras, risas peores.</span>
            <span class="mode-pick" aria-hidden="true">Elige →</span>
          </button>
        </div>
      </section>

      <section class="why">
        <div class="section-title">
          <p class="eyebrow">Por qué engancha</p>
          <h2 class="display small">Lo que lo hace <span class="acid">distinto.</span></h2>
        </div>
        <div class="why-grid">
          <div class="why-item"><strong>Voto anónimo</strong><p>Nadie sabe quién votó qué. Mejor así.</p></div>
          <div class="why-item"><strong>Sin registro</strong><p>Código de sala y alias. Nada más.</p></div>
          <div class="why-item"><strong>En tiempo real</strong><p>Todo el mundo juega a la vez.</p></div>
          <div class="why-item"><strong>2–10 jugadores</strong><p>Cuanto más grande la mesa, peor la idea ganadora.</p></div>
          <div class="why-item"><strong>Que gane la peor idea</strong><p>Responder es obligatorio; tener vergüenza, no.</p></div>
          <div class="why-item"><strong>+18 cuando toca</strong><p>Solo en salas Adulto y con aviso aceptado.</p></div>
        </div>
      </section>

      <section class="final-cta">
        <p class="eyebrow">Última llamada</p>
        <h2 class="display">¿A qué esperas para <span class="acid">liarla?</span></h2>
        <p class="lede">Crea la sala, pasa el código y que tus amigos se retraten.</p>
        <button class="cta big-cta" @click="ui.goCreate">Crear partida</button>
      </section>
    </main>

    </template>
