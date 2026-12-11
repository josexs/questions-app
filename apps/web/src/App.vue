<script setup lang="ts">
import { computed, ref } from 'vue';
import { HAND, MODE_INFO, PLAYERS, QUESTIONS, ROUND_RESULT, VOTING_ANSWERS, type GameMode, type Screen } from './prototype/mock';

const screen = ref<Screen>('home');
const mode = ref<GameMode>('familiar');
const rounds = ref(8);
const answerSec = ref(45);
const voteSec = ref(20);
const roomCode = ref('CAOS-42');
const alias = ref('Tú');
const selectedCard = ref<string | null>(null);
const submitted = ref(false);
const freeText = ref('');
const votedId = ref<string | null>(null);
const roundNum = ref(2);
const copied = ref(false);
const showCelebration = ref(true);
const joinCode = ref('');
const joinAlias = ref('');
const adultConfirmed = ref(false);

const activeQuestion = computed(() => {
  if (mode.value === 'chaos') return QUESTIONS[2]!;
  return QUESTIONS[0]!;
});
const canStart = computed(() => PLAYERS.filter(p => p.connected).length >= 3);
const myPlayer = computed(() => PLAYERS.find(p => p.id === 'p1')!);
const connectedCount = computed(() => PLAYERS.filter(p => p.connected).length);
const submittedCount = computed(() => PLAYERS.filter(p => p.connected && p.submitted).length);
const votedCount = computed(() => PLAYERS.filter(p => p.connected && p.id !== 'p2' && p.voted).length + (votedId.value ? 1 : 0));
const totalVoters = computed(() => PLAYERS.filter(p => p.connected).length);
const leaderboard = computed(() => [...PLAYERS].map(p => ({...p, score: p.id === 'p2' ? p.score + (showCelebration.value ? 3 : 0) : p.score})).sort((a,b) => b.score - a.score || a.name.localeCompare(b.name)));

function go(s: Screen) { screen.value = s; window.scrollTo({top:0, behavior:'smooth'}); }
function pickMode(m: GameMode) { mode.value = m; }
function createRoom() {
  roomCode.value = ['CAOS','MALA','RISA','LOCO'][Math.floor(Math.random()*4)] + '-' + String(Math.floor(10 + Math.random()*89));
  submitted.value = false; selectedCard.value = null; votedId.value = null; freeText.value = '';
  go('lobby');
}
function joinRoom() { if (joinCode.value.trim() && joinAlias.value.trim()) { alias.value = joinAlias.value.trim(); go('lobby'); } }
function startMatch() { roundNum.value = 1; submitted.value = false; selectedCard.value = null; votedId.value = null; freeText.value = ''; showCelebration.value = false; go('round'); }
function sendAnswer() { if (selectedCard.value || (activeQuestion.value.format !== 'cards' && freeText.value.trim())) { submitted.value = true; } }
function goVote() { votedId.value = null; go('voting'); }
function confirmVote() { if (votedId.value) { showCelebration.value = true; go('results'); } }
function nextRound() { roundNum.value += 1; submitted.value = false; selectedCard.value = null; votedId.value = null; freeText.value = ''; showCelebration.value = false; go('round'); }
function copyCode() { navigator.clipboard?.writeText(roomCode.value); copied.value = true; setTimeout(()=> copied.value=false, 1200); }
function formatTime(sec: number) { const m = Math.floor(sec/60); const s = sec%60; return `${m}:${String(s).padStart(2,'0')}`; }
</script>

<template>
  <div class="app" :data-mode="mode">
    <div class="bg-noise"></div>
    <header class="topbar">
      <button class="brand" @click="go('home')" aria-label="Ir al inicio">
        <span class="brand-mark">!</span>
        <span class="brand-name">MALA <em>INFLUENCIA</em></span>
      </button>
      <nav class="topnav">
        <button class="navpill" :class="{active: screen==='design-lab'}" @click="go('design-lab')">Lab visual</button>
        <button class="navpill" :class="{active: screen==='home'}" @click="go('home')">Prototipo</button>
      </nav>
    </header>

    <!-- DESIGN LAB -->
    <main v-if="screen==='design-lab'" class="screen lab">
      <div class="section-head">
        <p class="eyebrow">Antes de construir / exploración</p>
        <h1 class="display">Tres direcciones.<br/><span class="acid">Una personalidad.</span></h1>
        <p class="lede">Comparativa visual rápida para decidir el tono del juego. La recomendada es <strong>Dark Chaos</strong> por contraste, energía competitiva y protagonismo de las cartas.</p>
      </div>

      <div class="lab-grid">
        <!-- A -->
        <article class="lab-card dir-a">
          <div class="lab-tag">A. Party Pop</div>
          <p class="lab-desc">Color vivo, fiesta, juguetón. Divertido pero puede parecer app infantil si no se controla.</p>
          <div class="swatches">
            <span style="background:#FF4FA3"></span><span style="background:#FFD166"></span><span style="background:#4BE3C2"></span><span style="background:#5B7CFF"></span><span style="background:#FFF7EC"></span>
          </div>
          <div class="mini-ui">
            <div class="mini-btn">Crear partida</div>
            <div class="mini-q">¿Quién llevaría <span>un saxofón</span> a un funeral?</div>
            <div class="mini-answer">Mi tío Paco, sin dudar.</div>
            <div class="mini-player"><span class="dot" style="background:#FF4FA3"></span> Lau <small>8 pts</small></div>
          </div>
          <p class="lab-verdict">Energía alta, menor tensión competitiva.</p>
        </article>

        <!-- B -->
        <article class="lab-card dir-b recommended">
          <div class="lab-tag">B. Dark Chaos <span class="rec-badge">RECOMENDADA</span></div>
          <p class="lab-desc">Oscura, gamberra, contrastes ácidos. Las cartas y el temporizador mandan. Se siente juego, no app.</p>
          <div class="swatches">
            <span style="background:#121018"></span><span style="background:#D7FF5F"></span><span style="background:#FF5CA8"></span><span style="background:#7A5CFF"></span><span style="background:#F6F2E8"></span>
          </div>
          <div class="mini-ui">
            <div class="mini-btn">CREAR PARTIDA</div>
            <div class="mini-q">¿Qué llevó ____ a la cena familiar para arreglarlo todo?</div>
            <div class="mini-answer">Un tupper misterioso del fondo de la nevera.</div>
            <div class="mini-player"><span class="dot" style="background:#D7FF5F"></span> Lau <small>9 pts</small></div>
          </div>
          <p class="lab-verdict">Mejor equilibrio: fiesta + caos + competición + legibilidad.</p>
        </article>

        <!-- C -->
        <article class="lab-card dir-c">
          <div class="lab-tag">C. Card Club</div>
          <p class="lab-desc">Editorial, tipografía protagonista, mesa de cartas elegante. Bonita, pero menos “caos de amigos”.</p>
          <div class="swatches">
            <span style="background:#F4EBDD"></span><span style="background:#1D3C34"></span><span style="background:#E85D4A"></span><span style="background:#F2C14E"></span><span style="background:#1A1A1A"></span>
          </div>
          <div class="mini-ui">
            <div class="mini-btn">Crear partida</div>
            <div class="mini-q">¿Qué llevó ____ a la cena familiar para arreglarlo todo?</div>
            <div class="mini-answer">Un tupper misterioso del fondo de la nevera.</div>
            <div class="mini-player"><span class="dot" style="background:#E85D4A"></span> Lau <small>9 pts</small></div>
          </div>
          <p class="lab-verdict">Mucha personalidad, menos energía de party game.</p>
        </article>
      </div>

      <div class="why">
        <h2>Por qué Dark Chaos</h2>
        <div class="why-grid">
          <div class="why-item"><span class="why-n">01</span><p><strong>Las cartas mandan.</strong> El fondo oscuro hace que pregunta y respuestas se lean como objetos de juego.</p></div>
          <div class="why-item"><span class="why-n">02</span><p><strong>Humor con filo.</strong> El contraste ácido funciona igual para familiar, adulto o caos.</p></div>
          <div class="why-item"><span class="why-n">03</span><p><strong>Móvil primero.</strong> Botones grandes, jerarquía clara y temporizador visible en una mano.</p></div>
        </div>
        <button class="cta" @click="go('home')">Ver el prototipo con esta dirección <span aria-hidden="true">→</span></button>
      </div>
    </main>

    <!-- HOME -->
    <main v-else-if="screen==='home'" class="screen home">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">Juego de cartas para gente maravillosa y cuestionable</p>
          <h1 class="display hero-title">Tus amigos tienen <span class="acid">la respuesta.</span><br/>Tú tienes <span class="pink">el problema.</span></h1>
          <p class="lede">Una ronda rápida, una pregunta absurda y las peores ideas de tu grupo. Vota, ríe, discute y culpa al tupper.</p>
          <div class="hero-actions">
            <button class="cta" @click="go('create')">Crear partida</button>
            <div class="join-inline">
              <input v-model="joinCode" class="input code-input" placeholder="CÓDIGO" maxlength="8" aria-label="Código de sala" />
              <input v-model="joinAlias" class="input" placeholder="Tu alias" maxlength="16" aria-label="Tu alias" />
              <button class="cta ghost" @click="joinRoom" :disabled="!joinCode.trim() || !joinAlias.trim()">Unirse</button>
            </div>
          </div>
          <div class="mode-pills">
            <button v-for="(info, key) in MODE_INFO" :key="key" class="mode-pill" :class="{active: mode===key}" @click="pickMode(key as GameMode)">
              <span>{{ info.emoji }}</span> {{ info.label }}
            </button>
          </div>
        </div>

        <div class="hero-cards" aria-hidden="true">
          <div class="float-card question-float">
            <span class="card-label">PREGUNTA</span>
            <p>¿Qué llevó ____ a la cena familiar para arreglarlo todo?</p>
            <div class="timer-chip">0:32</div>
          </div>
          <div class="float-card answer-float a1">
            <span class="card-label dark">RESPUESTA</span>
            <p>Un tupper misterioso del fondo de la nevera.</p>
          </div>
          <div class="float-card answer-float a2">
            <span class="card-label dark">RESPUESTA</span>
            <p>La audacia de alguien que no ha leído el chat.</p>
          </div>
          <div class="sticker">3-10 jugadores</div>
          <div class="sticker sticker2">sin registro</div>
        </div>
      </section>

      <section class="how">
        <div class="how-step"><span class="how-n">1</span><h3>Lee la carta</h3><p>Una pregunta absurda. Tú ya sabes que esto va a acabar mal.</p></div>
        <div class="how-step"><span class="how-n">2</span><h3>Suelta tu jugada</h3><p>Elige carta o escribe tu barbaridad. El reloj no espera.</p></div>
        <div class="how-step"><span class="how-n">3</span><h3>Vota y presume</h3><p>Votación anónima, puntos y drama. Como debe ser.</p></div>
      </section>
    </main>

    <!-- CREATE -->
    <main v-else-if="screen==='create'" class="screen create">
      <button class="back" @click="go('home')">← Volver</button>
      <div class="section-head narrow">
        <p class="eyebrow">Nueva partida</p>
        <h1 class="display">Monta la <span class="acid">mesa.</span></h1>
        <p class="lede">Configura la partida, comparte el código y que empiece el desastre.</p>
      </div>

      <div class="create-layout">
        <div class="panel">
          <label class="field">
            <span>Tu alias</span>
            <input v-model="alias" class="input" maxlength="16" placeholder="Ej: La Tía del Tupper" />
          </label>

          <div class="field">
            <span>Modo de juego</span>
            <div class="mode-cards">
              <button v-for="(info, key) in MODE_INFO" :key="key" class="mode-card" :class="{selected: mode===key, adult: key==='adult', chaos: key==='chaos'}" @click="pickMode(key as GameMode)">
                <span class="mode-emoji">{{ info.emoji }}</span>
                <strong>{{ info.label }}</strong>
                <small>{{ info.desc }}</small>
              </button>
            </div>
          </div>

          <div v-if="mode==='adult'" class="adult-warning">
            <strong>🔞 Modo Adulto (+18)</strong>
            <p>Humor picante e incómodo. Solo para personas mayores de 18 años. Todo el mundo tendrá que aceptarlo antes de jugar.</p>
            <label class="check"><input type="checkbox" v-model="adultConfirmed" /> <span>Confirmo que todos los jugadores son mayores de 18.</span></label>
          </div>

          <div class="sliders">
            <label class="field">
              <div class="field-row"><span>Rondas</span><strong class="value">{{ rounds }}</strong></div>
              <input type="range" min="3" max="15" v-model.number="rounds" class="range" />
            </label>
            <label class="field">
              <div class="field-row"><span>Tiempo para responder</span><strong class="value">{{ answerSec }}s</strong></div>
              <input type="range" min="20" max="90" step="5" v-model.number="answerSec" class="range" />
            </label>
            <label class="field">
              <div class="field-row"><span>Tiempo para votar</span><strong class="value">{{ voteSec }}s</strong></div>
              <input type="range" min="10" max="45" step="5" v-model.number="voteSec" class="range" />
            </label>
          </div>
        </div>

        <div class="panel preview-panel">
          <p class="eyebrow">Vista previa</p>
          <div class="preview-card">
            <div class="preview-top">
              <span class="mode-badge" :class="mode">{{ MODE_INFO[mode].emoji }} {{ MODE_INFO[mode].label }}</span>
              <span class="code-badge">{{ roomCode }}</span>
            </div>
            <h3>La partida de {{ alias || '...' }}</h3>
            <ul class="preview-list">
              <li><span>Rondas</span><strong>{{ rounds }}</strong></li>
              <li><span>Responder</span><strong>{{ answerSec }}s</strong></li>
              <li><span>Votar</span><strong>{{ voteSec }}s</strong></li>
              <li><span>Jugadores</span><strong>3-10</strong></li>
            </ul>
            <p class="preview-note">Código local de prototipo. En la versión real se genera al crear la sala.</p>
          </div>
          <button class="cta big" @click="createRoom" :disabled="mode==='adult' && !adultConfirmed">
            {{ mode==='adult' && !adultConfirmed ? 'Confirma +18 para continuar' : 'Abrir lobby' }}
          </button>
        </div>
      </div>
    </main>

    <!-- LOBBY -->
    <main v-else-if="screen==='lobby'" class="screen lobby">
      <button class="back" @click="go('create')">← Ajustes</button>
      <div class="lobby-head">
        <div>
          <p class="eyebrow">Sala lista para el desastre</p>
          <h1 class="display">El lobby.</h1>
          <p class="lede">Pasa el código, junta al grupo y cuando haya quorum... se lía.</p>
        </div>
        <div class="code-box">
          <span class="code-label">CÓDIGO DE SALA</span>
          <div class="code-row">
            <strong class="code">{{ roomCode }}</strong>
            <button class="copy-btn" @click="copyCode">{{ copied ? '¡Copiado!' : 'Copiar' }}</button>
          </div>
        </div>
      </div>

      <div class="lobby-layout">
        <div class="panel">
          <div class="panel-head">
            <h2>Jugadores <span class="count">{{ connectedCount }}/10</span></h2>
            <span class="live-dot">en vivo</span>
          </div>
          <div class="players">
            <div v-for="p in PLAYERS" :key="p.id" class="player-row" :class="{offline: !p.connected, you: p.id==='p1'}">
              <div class="avatar" :style="{background: p.color}">{{ p.emoji }}</div>
              <div class="player-meta">
                <strong>{{ p.name }} <span v-if="p.id==='p1'" class="you-tag">(tú)</span></strong>
                <small>{{ p.connected ? 'Listo para liarla' : 'Reconectando...' }}</small>
              </div>
              <div class="player-tags">
                <span v-if="p.isHost" class="tag host">ANFITRIÓN</span>
                <span class="tag" :class="p.connected ? 'on' : 'off'">{{ p.connected ? 'ONLINE' : 'OFF' }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="panel side-panel">
          <p class="eyebrow">Reglas de esta partida</p>
          <div class="rules">
            <div class="rule"><span>{{ MODE_INFO[mode].emoji }}</span><div><strong>Modo {{ MODE_INFO[mode].label }}</strong><small>{{ MODE_INFO[mode].desc }}</small></div></div>
            <div class="rule"><span>🎯</span><div><strong>{{ rounds }} rondas</strong><small>Lo justo para crear rencor.</small></div></div>
            <div class="rule"><span>⏱️</span><div><strong>{{ answerSec }}s / {{ voteSec }}s</strong><small>Responder / votar. Sin dramas.</small></div></div>
            <div class="rule"><span>🕶️</span><div><strong>Voto anónimo</strong><small>Nadie sabe quién ha sido el monstruo.</small></div></div>
          </div>
          <button class="cta big" @click="startMatch" :disabled="!canStart">{{ canStart ? 'Empezar partida' : 'Faltan jugadores (mín. 3)' }}</button>
          <p class="muted-note">Prototipo: los jugadores son ficticios. En la versión real entran con el código.</p>
        </div>
      </div>
    </main>

    <!-- ROUND / RESPOND -->
    <main v-else-if="screen==='round'" class="screen round">
      <div class="phase-top">
        <button class="back compact" @click="go('lobby')">← Lobby</button>
        <div class="phase-meta">
          <span class="pill">RONDA {{ roundNum }}/{{ rounds }}</span>
          <span class="pill mode-pill-sm" :class="mode">{{ MODE_INFO[mode].emoji }} {{ MODE_INFO[mode].label }}</span>
        </div>
        <div class="timer" :class="{urgent: !submitted}">
          <span class="timer-label">RESPONDE</span>
          <strong>{{ submitted ? 'ENVIADA' : formatTime(answerSec) }}</strong>
        </div>
      </div>

      <div class="question-stage">
        <div class="question-card">
          <span class="card-label">PREGUNTA</span>
          <p class="question-text">{{ activeQuestion?.text }}</p>
          <div class="question-foot">
            <span>{{ activeQuestion?.format === 'hybrid' ? 'Elige carta o escribe la tuya' : activeQuestion?.format === 'free_text' ? 'Respuesta libre' : 'Elige una carta' }}</span>
            <span class="answers-count">{{ submittedCount }}/{{ connectedCount }} han respondido</span>
          </div>
        </div>
      </div>

      <section class="answer-area">
        <div class="area-head">
          <h2>Tu jugada</h2>
          <p v-if="!submitted">Elige la carta que merezca ganar. O arruinar amistades.</p>
          <p v-else class="sent-msg">✅ Respuesta enviada. Ahora finge tranquilidad.</p>
        </div>

        <div class="hand">
          <button v-for="(card, i) in HAND" :key="card.id" class="answer-card"
            :class="{selected: selectedCard===card.id, dimmed: submitted && selectedCard!==card.id}"
            :disabled="submitted"
            :style="{transform: `rotate(${(i-2.5)*1.2}deg)`}"
            @click="selectedCard = card.id">
            <span class="card-label dark">RESPUESTA</span>
            <p>{{ card.text }}</p>
            <span class="pick-mark" v-if="selectedCard===card.id">ELEGIDA</span>
          </button>
        </div>

        <div v-if="activeQuestion?.format !== 'cards'" class="free-text">
          <label class="field">
            <span>O escribe la tuya (formato {{ activeQuestion?.format === 'hybrid' ? 'híbrido' : 'libre' }})</span>
            <textarea v-model="freeText" class="input textarea" maxlength="120" placeholder="Escribe algo ingenioso... o terrible." :disabled="submitted"></textarea>
          </label>
        </div>

        <div class="action-row">
          <p class="muted-note" v-if="!submitted">Consejo: la respuesta más obvia casi nunca gana.</p>
          <p class="muted-note" v-else>Esperando al resto... (simulado)</p>
          <div class="action-buttons">
            <button v-if="!submitted" class="cta big" @click="sendAnswer" :disabled="!selectedCard && !freeText.trim()">Enviar respuesta</button>
            <button v-if="submitted" class="cta big" @click="goVote">Ver votación (simular) →</button>
          </div>
        </div>
      </section>
    </main>

    <!-- VOTING -->
    <main v-else-if="screen==='voting'" class="screen voting">
      <div class="phase-top">
        <button class="back compact" @click="go('round')">← Ronda</button>
        <div class="phase-meta">
          <span class="pill">VOTACIÓN ANÓNIMA</span>
          <span class="pill subtle">Ronda {{ roundNum }}/{{ rounds }}</span>
        </div>
        <div class="timer urgent">
          <span class="timer-label">VOTA</span>
          <strong>{{ formatTime(voteSec) }}</strong>
        </div>
      </div>

      <div class="section-head narrow center">
        <h1 class="display small">¿Cuál merece <span class="pink">la gloria?</span></h1>
        <p class="lede">Nadie sabe quién escribió qué. Vota con el corazón. O con maldad.</p>
      </div>

      <div class="vote-grid">
        <button v-for="ans in VOTING_ANSWERS" :key="ans.id" class="vote-card"
          :class="{selected: votedId===ans.id, mine: ans.isMine, disabled: ans.isMine}"
          :disabled="ans.isMine"
          @click="!ans.isMine && (votedId = ans.id)">
          <span class="card-label dark">RESPUESTA ANÓNIMA</span>
          <p>{{ ans.text }}</p>
          <div class="vote-card-foot">
            <span v-if="ans.isMine" class="mine-tag">🚫 Es la tuya</span>
            <span v-else-if="votedId===ans.id" class="pick-mark">TU VOTO</span>
            <span v-else class="vote-hint">Toca para votar</span>
          </div>
        </button>
      </div>

      <div class="vote-status">
        <div class="vote-progress">
          <div class="vote-avatars">
            <span v-for="p in PLAYERS.filter(p=>p.connected)" :key="p.id" class="mini-avatar" :style="{background:p.color, opacity: (p.voted || (p.id==='p1' && votedId)) ? 1 : 0.35}" :title="p.name">{{ p.emoji }}</span>
          </div>
          <p><strong>{{ Math.min(votedCount, totalVoters) }}/{{ totalVoters }}</strong> han votado</p>
        </div>
        <button class="cta big" @click="confirmVote" :disabled="!votedId">{{ votedId ? 'Confirmar voto' : 'Elige una respuesta' }}</button>
      </div>
    </main>

    <!-- RESULTS -->
    <main v-else-if="screen==='results'" class="screen results">
      <div class="phase-top">
        <div class="phase-meta">
          <span class="pill">RESULTADOS · RONDA {{ roundNum }}</span>
        </div>
        <button class="navpill" @click="go('home')">Salir al inicio</button>
      </div>

      <div class="winner-stage">
        <p class="eyebrow">La más votada</p>
        <h1 class="display winner-title"><span class="acid">Punto para</span> {{ ROUND_RESULT.winnerName }} {{ ROUND_RESULT.winnerEmoji }}</h1>

        <div class="winner-card-wrap">
          <div class="confetti" aria-hidden="true">
            <span v-for="n in 12" :key="n" class="confetti-piece" :style="{left: (n*8)+'%', animationDelay: (n*0.08)+'s', background: ['#D7FF5F','#FF5CA8','#7A5CFF','#FFB020','#4BE3C2'][n%5]}"></span>
          </div>
          <div class="winner-card">
            <span class="card-label">RESPUESTA GANADORA</span>
            <p>{{ ROUND_RESULT.winningText }}</p>
            <div class="winner-meta">
              <span class="winner-author">por {{ ROUND_RESULT.winnerName }} {{ ROUND_RESULT.winnerEmoji }}</span>
              <span class="points-badge">+{{ ROUND_RESULT.points }} puntos</span>
            </div>
          </div>
        </div>

        <div class="reactions">
          <span v-for="r in ROUND_RESULT.reactions" :key="r" class="reaction">{{ r }}</span>
        </div>
      </div>

      <div class="results-bottom">
        <div class="panel leaderboard">
          <div class="panel-head"><h2>Clasificación</h2><span class="muted-note">Ronda {{ roundNum }} de {{ rounds }}</span></div>
          <div class="score-list">
            <div v-for="(p, i) in leaderboard" :key="p.id" class="score-row" :class="{top: i===0, you: p.id==='p1'}">
              <span class="rank">#{{ i+1 }}</span>
              <div class="avatar small" :style="{background:p.color}">{{ p.emoji }}</div>
              <strong class="score-name">{{ p.name }}</strong>
              <div class="score-bar-wrap"><div class="score-bar" :style="{width: Math.max(8, p.score*10)+'%', background: p.color}"></div></div>
              <span class="score-pts">{{ p.score }} pts</span>
            </div>
          </div>
        </div>

        <div class="panel next-panel">
          <p class="eyebrow">Siguiente</p>
          <h3>¿Otra ronda?</h3>
          <p class="muted-note">En el juego real esto avanza solo tras unos segundos. Aquí lo controlas para probar el flujo.</p>
          <button class="cta big" @click="nextRound">Siguiente ronda →</button>
          <button class="cta ghost big" @click="go('lobby')">Volver al lobby</button>
        </div>
      </div>
    </main>

    <footer class="footer">
      <span>Mala Influencia · prototipo visual (datos ficticios, sin backend)</span>
      <button class="navpill subtle-pill" @click="go('design-lab')">Ver exploración visual</button>
    </footer>
  </div>
</template>

<style scoped>
.app {
  --bg: #121018;
  --bg2: #1a1724;
  --surface: #1f1b2b;
  --surface2: #2a2540;
  --ink: #f6f2e8;
  --muted: #b8b2c9;
  --acid: #d7ff5f;
  --pink: #ff5ca8;
  --violet: #7a5cff;
  --orange: #ffb020;
  --line: rgba(255,255,255,0.1);
  min-height: 100vh;
  background: var(--bg);
  color: var(--ink);
  font-family: 'DM Sans', system-ui, sans-serif;
  position: relative;
  overflow-x: hidden;
}
.bg-noise { position: fixed; inset: 0; background-image: radial-gradient(rgba(255,255,255,0.03) 1px, transparent 1px); background-size: 18px 18px; pointer-events: none; opacity: .5; }
.topbar { position: sticky; top: 0; z-index: 20; display:flex; justify-content:space-between; align-items:center; gap:16px; padding:14px 18px; background: rgba(18,16,24,0.88); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); }
.brand { display:flex; align-items:center; gap:10px; background:none; border:0; color:inherit; padding:0; cursor:pointer; }
.brand-mark { width:38px; height:38px; border-radius:10px; background: var(--acid); color:#121018; display:grid; place-items:center; font-weight:800; font-size:24px; transform: rotate(-6deg); box-shadow: 4px 4px 0 rgba(255,92,168,.6); }
.brand-name { font-family:'Bricolage Grotesque', sans-serif; font-weight:800; font-size:1.1rem; letter-spacing:.02em; }
.brand-name em { font-style:normal; color: var(--acid); }
.topnav { display:flex; gap:8px; }
.navpill { background:transparent; color:var(--muted); border:1px solid var(--line); padding:10px 14px; border-radius:999px; font-weight:700; font-size:.85rem; cursor:pointer; min-height:44px; }
.navpill.active, .navpill:hover { color:var(--ink); border-color:rgba(255,255,255,.28); background:rgba(255,255,255,.05); }
.navpill.subtle-pill { font-size:.8rem; }

.screen { position:relative; z-index:1; padding:24px 18px 40px; max-width:1180px; margin:0 auto; }
.eyebrow { color: var(--acid); font-weight:700; text-transform:uppercase; letter-spacing:.14em; font-size:.76rem; margin:0 0 10px; }
.display { font-family:'Bricolage Grotesque', sans-serif; font-weight:800; line-height:.95; letter-spacing:-.03em; font-size: clamp(2.4rem, 9vw, 5.2rem); margin:0; }
.display.small { font-size: clamp(2rem, 7vw, 3.8rem); }
.acid { color: var(--acid); }
.pink { color: var(--pink); }
.lede { color: var(--muted); font-size:1.05rem; line-height:1.6; max-width:640px; margin:18px 0 0; }
.section-head { margin:20px 0 28px; }
.section-head.narrow { max-width:700px; }
.section-head.center { text-align:center; margin-left:auto; margin-right:auto; }
.section-head.center .lede { margin-left:auto; margin-right:auto; }

/* buttons / inputs */
.cta { background: var(--acid); color:#121018; border:0; padding:14px 22px; border-radius:14px; font-weight:800; font-size:1rem; cursor:pointer; min-height:52px; box-shadow: 5px 5px 0 rgba(255,92,168,.55); transition: transform .12s, box-shadow .12s; font-family:'Bricolage Grotesque', sans-serif; }
.cta:hover:not(:disabled) { transform: translate(-2px,-2px); box-shadow: 7px 7px 0 rgba(255,92,168,.55); }
.cta:active:not(:disabled) { transform: translate(2px,2px); box-shadow: 2px 2px 0 rgba(255,92,168,.55); }
.cta:disabled { opacity:.45; cursor:not-allowed; box-shadow:none; }
.cta.ghost { background:transparent; color:var(--ink); border:2px solid rgba(255,255,255,.25); box-shadow:none; }
.cta.big { width:100%; justify-content:center; }
.input { background:#14121c; color:var(--ink); border:2px solid rgba(255,255,255,.14); border-radius:14px; padding:14px 16px; font:inherit; min-height:52px; width:100%; }
.input:focus { outline:none; border-color: var(--acid); box-shadow: 0 0 0 4px rgba(215,255,95,.12); }
.code-input { text-transform:uppercase; font-weight:800; letter-spacing:.08em; max-width:140px; }
.back { background:none; border:0; color:var(--muted); font-weight:700; padding:10px 0; cursor:pointer; min-height:44px; }
.back:hover { color:var(--ink); }
.back.compact { padding:8px 0; }

/* HOME */
.hero { display:grid; gap:32px; padding:20px 0 10px; align-items:center; }
.hero-title { margin-bottom:8px; }
.hero-actions { display:flex; flex-direction:column; gap:14px; margin-top:28px; align-items:flex-start; }
.join-inline { display:flex; gap:10px; flex-wrap:wrap; width:100%; }
.join-inline .input { flex:1; min-width:120px; }
.mode-pills { display:flex; gap:10px; flex-wrap:wrap; margin-top:24px; }
.mode-pill { background:rgba(255,255,255,.04); border:1px solid var(--line); color:var(--muted); padding:10px 14px; border-radius:999px; font-weight:700; cursor:pointer; min-height:44px; }
.mode-pill.active { background:rgba(215,255,95,.12); color:var(--acid); border-color:rgba(215,255,95,.4); }
.hero-cards { position:relative; min-height:340px; display:none; }
.float-card { position:absolute; border-radius:22px; padding:22px; box-shadow: 0 18px 40px rgba(0,0,0,.35); }
.question-float { background:var(--acid); color:#121018; width:min(340px, 90%); left:0; top:10px; transform: rotate(-3deg); z-index:2; }
.question-float p { font-family:'Bricolage Grotesque',sans-serif; font-size:1.7rem; font-weight:800; line-height:1.1; margin:10px 0 16px; }
.answer-float { background:var(--surface2); border:2px solid rgba(255,255,255,.14); width:min(280px, 75%); }
.answer-float p { font-size:1.05rem; font-weight:700; line-height:1.35; margin:10px 0 0; }
.answer-float.a1 { right:10px; top:40px; transform: rotate(5deg); z-index:3; }
.answer-float.a2 { right:40px; bottom:10px; transform: rotate(-4deg); z-index:1; }
.card-label { font-size:.68rem; font-weight:800; letter-spacing:.16em; color:#4a5a10; }
.card-label.dark { color:var(--pink); }
.timer-chip { display:inline-block; background:#121018; color:var(--acid); padding:8px 12px; border-radius:999px; font-weight:800; }
.sticker { position:absolute; left:20px; bottom:30px; background:var(--pink); color:#121018; padding:10px 16px; border-radius:999px; font-weight:800; transform:rotate(-8deg); z-index:4; }
.sticker2 { left:auto; right:0; top:0; bottom:auto; background:var(--violet); color:white; transform:rotate(10deg); }
.how { display:grid; gap:16px; margin-top:28px; padding-top:28px; border-top:1px solid var(--line); }
.how-step { padding:18px 0; }
.how-n { display:inline-grid; place-items:center; width:34px; height:34px; border-radius:10px; background:rgba(215,255,95,.12); color:var(--acid); font-weight:800; margin-bottom:10px; }
.how-step h3 { font-family:'Bricolage Grotesque',sans-serif; font-size:1.4rem; margin:0 0 6px; }
.how-step p { color:var(--muted); margin:0; line-height:1.6; }

/* CREATE */
.create-layout { display:grid; gap:20px; }
.panel { background: rgba(31,27,43,.72); border:1px solid var(--line); border-radius:28px; padding:22px; }
.field { display:flex; flex-direction:column; gap:10px; margin-bottom:20px; }
.field span, .field-row span { font-weight:700; color:#e9e4f5; }
.field-row { display:flex; justify-content:space-between; align-items:center; gap:16px; }
.value { color:var(--acid); font-family:'Bricolage Grotesque',sans-serif; font-size:1.3rem; }
.range { width:100%; accent-color: var(--acid); min-height:44px; }
.mode-cards { display:grid; gap:12px; }
.mode-card { background:#171420; border:2px solid rgba(255,255,255,.1); color:var(--ink); padding:16px; border-radius:18px; text-align:left; cursor:pointer; min-height:72px; }
.mode-card strong { display:block; font-size:1.05rem; margin:4px 0; font-family:'Bricolage Grotesque',sans-serif; }
.mode-card small { color:var(--muted); line-height:1.4; display:block; }
.mode-card.selected { border-color:var(--acid); background:rgba(215,255,95,.06); box-shadow: inset 0 0 0 1px var(--acid); }
.mode-card.adult.selected { border-color:var(--pink); box-shadow: inset 0 0 0 1px var(--pink); background:rgba(255,92,168,.06); }
.mode-card.chaos.selected { border-color:var(--violet); box-shadow: inset 0 0 0 1px var(--violet); background:rgba(122,92,255,.08); }
.mode-emoji { font-size:1.5rem; }
.adult-warning { background:rgba(255,92,168,.08); border:1px solid rgba(255,92,168,.35); border-radius:18px; padding:16px; margin-bottom:20px; }
.adult-warning p { color:var(--muted); margin:8px 0 12px; line-height:1.5; }
.check { display:flex; gap:12px; align-items:flex-start; font-weight:600; line-height:1.4; }
.check input { width:22px; height:22px; margin-top:2px; accent-color:var(--pink); }
.preview-card { background: linear-gradient(180deg, #2a2540, #1a1724); border-radius:22px; padding:22px; border:1px solid rgba(255,255,255,.1); margin:14px 0 20px; }
.preview-top { display:flex; justify-content:space-between; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:18px; }
.mode-badge { padding:8px 12px; border-radius:999px; font-weight:800; font-size:.82rem; background:rgba(215,255,95,.12); color:var(--acid); }
.mode-badge.adult { background:rgba(255,92,168,.14); color:var(--pink); }
.mode-badge.chaos { background:rgba(122,92,255,.18); color:#c9bdff; }
.code-badge { font-weight:800; color:var(--muted); letter-spacing:.06em; }
.preview-card h3 { font-family:'Bricolage Grotesque',sans-serif; font-size:1.7rem; margin:0 0 16px; }
.preview-list { list-style:none; padding:0; margin:0; display:grid; gap:10px; }
.preview-list li { display:flex; justify-content:space-between; padding:10px 0; border-bottom:1px dashed rgba(255,255,255,.1); color:var(--muted); }
.preview-list strong { color:var(--ink); }
.preview-note { color:var(--muted); font-size:.86rem; line-height:1.5; margin:16px 0 0; }

/* LOBBY */
.lobby-head { display:grid; gap:24px; margin:10px 0 24px; align-items:end; }
.code-box { background: var(--acid); color:#121018; padding:20px; border-radius:24px; transform: rotate(-1.5deg); box-shadow: 8px 8px 0 rgba(255,92,168,.45); max-width:420px; }
.code-label { font-size:.72rem; font-weight:800; letter-spacing:.16em; }
.code-row { display:flex; gap:14px; align-items:center; justify-content:space-between; margin-top:8px; flex-wrap:wrap; }
.code { font-family:'Bricolage Grotesque',sans-serif; font-size:clamp(2rem, 8vw, 3.4rem); line-height:1; letter-spacing:.02em; }
.copy-btn { background:#121018; color:var(--acid); border:0; padding:12px 16px; border-radius:12px; font-weight:800; cursor:pointer; min-height:48px; }
.lobby-layout { display:grid; gap:20px; }
.panel-head { display:flex; justify-content:space-between; gap:12px; align-items:center; margin-bottom:16px; flex-wrap:wrap; }
.panel-head h2 { margin:0; font-family:'Bricolage Grotesque',sans-serif; font-size:1.6rem; }
.count { color:var(--muted); font-size:1rem; }
.live-dot { color:var(--acid); font-weight:700; font-size:.85rem; }
.live-dot::before { content:''; display:inline-block; width:8px; height:8px; background:var(--acid); border-radius:50%; margin-right:8px; box-shadow:0 0 0 4px rgba(215,255,95,.15); }
.players { display:flex; flex-direction:column; gap:12px; }
.player-row { display:flex; align-items:center; gap:14px; padding:14px; background:rgba(255,255,255,.03); border:1px solid rgba(255,255,255,.06); border-radius:18px; }
.player-row.you { border-color:rgba(215,255,95,.25); background:rgba(215,255,95,.04); }
.player-row.offline { opacity:.6; }
.avatar { width:48px; height:48px; border-radius:16px; display:grid; place-items:center; font-size:1.5rem; flex-shrink:0; }
.avatar.small { width:38px; height:38px; border-radius:12px; font-size:1.1rem; }
.player-meta { flex:1; min-width:0; }
.player-meta strong { display:block; font-size:1rem; }
.player-meta small { color:var(--muted); }
.you-tag { color:var(--acid); }
.player-tags { display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
.tag { font-size:.65rem; font-weight:800; letter-spacing:.08em; padding:7px 10px; border-radius:999px; background:rgba(255,255,255,.06); color:var(--muted); }
.tag.host { background:rgba(255,176,32,.16); color:var(--orange); }
.tag.on { background:rgba(215,255,95,.1); color:var(--acid); }
.rules { display:flex; flex-direction:column; gap:14px; margin:16px 0 22px; }
.rule { display:flex; gap:14px; align-items:flex-start; padding:12px 0; border-bottom:1px dashed rgba(255,255,255,.1); }
.rule span { font-size:1.4rem; line-height:1; margin-top:2px; }
.rule strong { display:block; margin-bottom:3px; }
.rule small { color:var(--muted); line-height:1.4; }
.muted-note { color:var(--muted); font-size:.88rem; line-height:1.55; margin:14px 0 0; }

/* ROUND */
.phase-top { display:flex; gap:14px; align-items:center; justify-content:space-between; flex-wrap:wrap; margin-bottom:20px; }
.phase-meta { display:flex; gap:8px; flex-wrap:wrap; }
.pill { background:rgba(255,255,255,.06); border:1px solid var(--line); padding:10px 14px; border-radius:999px; font-weight:800; font-size:.75rem; letter-spacing:.08em; }
.pill.subtle { color:var(--muted); }
.timer { background:var(--acid); color:#121018; padding:10px 18px; border-radius:16px; text-align:center; min-width:120px; box-shadow: 5px 5px 0 rgba(255,92,168,.45); }
.timer.urgent { background:var(--pink); color:#121018; }
.timer-label { display:block; font-size:.65rem; font-weight:800; letter-spacing:.14em; }
.timer strong { font-family:'Bricolage Grotesque',sans-serif; font-size:1.8rem; line-height:1; }
.question-stage { margin:10px 0 24px; }
.question-card { background:var(--acid); color:#121018; padding:28px 24px; border-radius:32px; max-width:900px; box-shadow: 10px 10px 0 rgba(122,92,255,.45); transform: rotate(-1deg); }
.question-text { font-family:'Bricolage Grotesque',sans-serif; font-size:clamp(2rem, 6vw, 4rem); line-height:1.02; font-weight:800; margin:14px 0 22px; letter-spacing:-.03em; }
.question-foot { display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; font-weight:700; font-size:.92rem; }
.answers-count { background:rgba(18,16,24,.12); padding:6px 10px; border-radius:999px; }
.area-head { margin-bottom:16px; }
.area-head h2 { font-family:'Bricolage Grotesque',sans-serif; font-size:1.7rem; margin:0 0 6px; }
.area-head p { margin:0; color:var(--muted); }
.sent-msg { color:var(--acid) !important; font-weight:700; }
.hand { display:grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap:14px; }
.answer-card { background:#f6f2e8; color:#121018; border:3px solid transparent; border-radius:24px; padding:20px; text-align:left; min-height:170px; cursor:pointer; box-shadow: 0 10px 24px rgba(0,0,0,.2); transition: transform .14s, box-shadow .14s; position:relative; }
.answer-card:hover:not(:disabled) { transform: translateY(-6px) rotate(0deg) !important; box-shadow: 0 18px 30px rgba(0,0,0,.28); }
.answer-card p { font-size:1.1rem; line-height:1.35; font-weight:700; margin:14px 0 0; }
.answer-card.selected { border-color:var(--pink); background:#fffaf0; box-shadow: 0 0 0 4px rgba(255,92,168,.2), 0 18px 30px rgba(0,0,0,.28); transform: translateY(-8px) rotate(0deg) !important; }
.answer-card.dimmed { opacity:.45; }
.pick-mark { display:inline-block; margin-top:14px; background:#121018; color:var(--acid); padding:7px 10px; border-radius:999px; font-size:.68rem; font-weight:800; letter-spacing:.1em; }
.free-text { margin-top:20px; max-width:720px; }
.textarea { min-height:110px; resize:vertical; }
.action-row { display:flex; gap:16px; justify-content:space-between; align-items:flex-end; margin-top:24px; flex-wrap:wrap; }
.action-buttons { width:100%; max-width:340px; margin-left:auto; }

/* VOTING */
.vote-grid { display:grid; gap:16px; margin:24px 0; }
.vote-card { background:#f6f2e8; color:#121018; border:3px solid transparent; border-radius:24px; padding:22px; text-align:left; min-height:160px; cursor:pointer; box-shadow: 0 10px 24px rgba(0,0,0,.2); transition: transform .14s; }
.vote-card:hover:not(:disabled) { transform: translateY(-4px); }
.vote-card.selected { border-color:var(--acid); box-shadow: 0 0 0 4px rgba(215,255,95,.2), 0 18px 30px rgba(0,0,0,.28); }
.vote-card.mine { background:#2a2540; color:var(--muted); border-color:rgba(255,255,255,.08); cursor:not-allowed; }
.vote-card.mine .card-label.dark { color:#8f89a3; }
.vote-card p { font-size:1.2rem; line-height:1.35; font-weight:700; margin:14px 0 18px; }
.vote-card-foot { min-height:28px; }
.mine-tag { color:#d6d0e3; font-weight:700; font-size:.9rem; }
.vote-hint { color:#6f6783; font-weight:700; font-size:.85rem; }
.vote-status { display:flex; gap:20px; align-items:center; justify-content:space-between; flex-wrap:wrap; padding:18px 0; border-top:1px solid var(--line); }
.vote-progress { display:flex; gap:14px; align-items:center; }
.vote-avatars { display:flex; gap:6px; }
.mini-avatar { width:34px; height:34px; border-radius:10px; display:grid; place-items:center; font-size:1rem; }
.vote-status .cta { width:100%; max-width:320px; }

/* RESULTS */
.winner-stage { text-align:center; padding:10px 0 20px; }
.winner-title { margin-bottom:24px; }
.winner-card-wrap { position:relative; max-width:760px; margin:0 auto; }
.winner-card { background:var(--acid); color:#121018; padding:30px 24px; border-radius:32px; box-shadow: 12px 12px 0 rgba(255,92,168,.5); transform: rotate(-1deg); position:relative; z-index:2; }
.winner-card p { font-family:'Bricolage Grotesque',sans-serif; font-size:clamp(1.8rem,5vw,3.4rem); line-height:1.05; font-weight:800; margin:16px 0 20px; }
.winner-meta { display:flex; gap:12px; justify-content:space-between; align-items:center; flex-wrap:wrap; }
.winner-author { font-weight:800; font-size:1rem; }
.points-badge { background:#121018; color:var(--acid); padding:10px 16px; border-radius:999px; font-weight:800; }
.confetti { position:absolute; inset:-20px 0 auto 0; height:100%; pointer-events:none; z-index:1; }
.confetti-piece { position:absolute; top:0; width:12px; height:18px; border-radius:3px; animation: fall 1.8s ease-in infinite; opacity:.9; }
@keyframes fall { 0%{ transform: translateY(-10px) rotate(0deg); opacity:0 } 15%{opacity:1} 100%{ transform: translateY(260px) rotate(260deg); opacity:0 } }
.reactions { display:flex; gap:10px; justify-content:center; flex-wrap:wrap; margin-top:28px; }
.reaction { background:rgba(255,255,255,.06); border:1px solid var(--line); padding:10px 14px; border-radius:999px; font-weight:800; font-size:.8rem; letter-spacing:.05em; }
.results-bottom { display:grid; gap:20px; margin-top:24px; align-items:start; }
.score-list { display:flex; flex-direction:column; gap:10px; }
.score-row { display:grid; grid-template-columns: 40px 44px minmax(70px,120px) 1fr 70px; gap:10px; align-items:center; padding:12px; border-radius:16px; background:rgba(255,255,255,.03); }
.score-row.top { background:rgba(215,255,95,.08); border:1px solid rgba(215,255,95,.2); }
.score-row.you { outline:1px solid rgba(255,92,168,.25); }
.rank { font-weight:800; color:var(--muted); }
.score-name { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.score-bar-wrap { height:10px; background:rgba(255,255,255,.08); border-radius:999px; overflow:hidden; }
.score-bar { height:100%; border-radius:999px; min-width:8px; }
.score-pts { text-align:right; font-weight:800; color:var(--acid); }
.next-panel h3 { font-family:'Bricolage Grotesque',sans-serif; font-size:2rem; margin:6px 0 8px; }
.next-panel .cta { margin-top:14px; }

/* DESIGN LAB */
.lab-grid { display:grid; gap:20px; margin-top:24px; }
.lab-card { padding:22px; border-radius:28px; border:1px solid var(--line); }
.lab-tag { font-family:'Bricolage Grotesque',sans-serif; font-size:1.4rem; font-weight:800; margin-bottom:8px; display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
.rec-badge { font-size:.65rem; background:var(--acid); color:#121018; padding:6px 10px; border-radius:999px; letter-spacing:.08em; }
.lab-desc { color:var(--muted); line-height:1.6; margin:0 0 16px; }
.swatches { display:flex; gap:8px; margin-bottom:18px; }
.swatches span { width:34px; height:34px; border-radius:10px; border:1px solid rgba(255,255,255,.15); }
.mini-ui { display:flex; flex-direction:column; gap:12px; }
.mini-btn { padding:12px 16px; border-radius:12px; font-weight:800; display:inline-block; width:fit-content; }
.mini-q { padding:16px; border-radius:18px; font-weight:800; line-height:1.2; font-family:'Bricolage Grotesque',sans-serif; font-size:1.2rem; }
.mini-answer { padding:16px; border-radius:18px; font-weight:700; }
.mini-player { display:flex; align-items:center; gap:10px; font-weight:700; }
.mini-player small { margin-left:auto; color:var(--muted); }
.dot { width:14px; height:14px; border-radius:4px; }
.lab-verdict { margin:16px 0 0; font-weight:700; color:var(--ink); }
.dir-a { background:#fff7ef; color:#2b1f1a; }
.dir-a .lab-desc, .dir-a .mini-player small { color:#6b5a52; }
.dir-a .mini-btn { background:#FF4FA3; color:white; }
.dir-a .mini-q { background:#5B7CFF; color:white; }
.dir-a .mini-answer { background:white; border:2px solid #f0d9c8; }
.dir-b { background:#1a1724; box-shadow: 0 0 0 2px rgba(215,255,95,.35); }
.dir-b .mini-btn { background:var(--acid); color:#121018; }
.dir-b .mini-q { background:var(--acid); color:#121018; }
.dir-b .mini-answer { background:#f6f2e8; color:#121018; }
.dir-c { background:#f4ebdd; color:#1a1a1a; }
.dir-c .lab-desc, .dir-c .mini-player small { color:#5a544d; }
.dir-c .mini-btn { background:#1D3C34; color:#f4ebdd; }
.dir-c .mini-q { background:white; border:2px solid #ddd0bc; }
.dir-c .mini-answer { background:#1D3C34; color:#f4ebdd; }
.why { margin-top:34px; padding-top:28px; border-top:1px solid var(--line); }
.why h2 { font-family:'Bricolage Grotesque',sans-serif; font-size:2rem; margin:0 0 18px; }
.why-grid { display:grid; gap:18px; margin-bottom:24px; }
.why-item { display:flex; gap:16px; }
.why-n { color:var(--pink); font-weight:800; font-family:'Bricolage Grotesque',sans-serif; font-size:1.2rem; }
.why-item p { margin:0; color:var(--muted); line-height:1.6; }
.why-item strong { color:var(--ink); }
.footer { position:relative; z-index:1; padding:24px 18px 40px; max-width:1180px; margin:0 auto; display:flex; gap:16px; justify-content:space-between; align-items:center; flex-wrap:wrap; color:var(--muted); font-size:.9rem; border-top:1px solid var(--line); }

@media (min-width: 760px) {
  .screen { padding:32px 28px 56px; }
  .hero { grid-template-columns: 1.1fr .9fr; min-height:68vh; }
  .hero-cards { display:block; }
  .how { grid-template-columns: repeat(3,1fr); gap:28px; }
  .create-layout { grid-template-columns: 1.2fr .8fr; align-items:start; }
  .mode-cards { grid-template-columns: repeat(3,1fr); }
  .lobby-layout { grid-template-columns: 1.2fr .8fr; }
  .hand { grid-template-columns: repeat(3, minmax(0,1fr)); }
  .vote-grid { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .results-bottom { grid-template-columns: 1.2fr .8fr; }
  .lab-grid { grid-template-columns: repeat(3,1fr); }
  .why-grid { grid-template-columns: repeat(3,1fr); }
  .action-row { flex-wrap:nowrap; }
  .action-buttons { width:auto; }
}
@media (max-width: 420px) {
  .hand { grid-template-columns: 1fr; }
  .answer-card { min-height:130px; transform:none !important; }
  .score-row { grid-template-columns: 32px 38px 1fr 60px; }
  .score-bar-wrap { display:none; }
  .topbar { padding:12px 14px; }
  .brand-name { font-size:.95rem; }
}
</style>
