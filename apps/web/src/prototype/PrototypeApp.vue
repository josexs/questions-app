<script setup lang="ts">
import { computed, ref } from 'vue';
import BrandLogo from '../components/BrandLogo.vue';
import { DEMO_ROUNDS, MODE_INFO, PLAYERS, pickDemoRound, type DemoRound, type GameMode, type Screen } from './mock';

const props = defineProps<{ demo?: boolean }>();

const isDemo = computed(() => props.demo === true);
const screen = ref<Screen>(isDemo.value ? 'round' : 'home');
const mode = ref<GameMode>('familiar');
const rounds = ref(isDemo.value ? 1 : 8);
const answerSec = ref(45);
const voteSec = ref(20);
const roomCode = ref('CAOS-42');
const alias = ref('Tú');
const selectedCard = ref<string | null>(null);
const submitted = ref(false);
const freeText = ref('');
const votedId = ref<string | null>(null);
const voteConfirmed = ref(false);
const roundNum = ref(isDemo.value ? 1 : 2);
const copied = ref(false);
const showCelebration = ref(true);
const joinCode = ref('');
const joinAlias = ref('');
const adultConfirmed = ref(false);
const adultJoinAccepted = ref(false);
const showAdultGate = ref(false);
const pendingAction = ref<null | 'create' | 'join'>(null);
const demoRound = ref<DemoRound>(pickDemoRound());

const activeQuestion = computed(() => demoRound.value.question);
const activeHand = computed(() => demoRound.value.hand);
const activeVotingAnswers = computed(() => demoRound.value.votingAnswers);
const activeResult = computed(() => demoRound.value.result);
const canStart = computed(() => PLAYERS.filter(p => p.connected).length >= 3);
const connectedCount = computed(() => PLAYERS.filter(p => p.connected).length);
const submittedCount = computed(() => PLAYERS.filter(p => p.connected && (p.submitted || (p.id === 'p1' && submitted.value))).length);
const totalVoters = computed(() => PLAYERS.filter(p => p.connected).length);
const votedCount = computed(() => {
  const others = PLAYERS.filter(p => p.connected && p.id !== 'p1' && p.voted).length;
  return others + (votedId.value ? 1 : 0);
});
const demoResult = computed(() => {
  const picked = activeVotingAnswers.value.find((a) => a.id === votedId.value);
  if (picked?.isMine) {
    return {
      ...activeResult.value,
      winningText: picked.text,
      winnerName: 'Tú',
      winnerEmoji: '😎',
      yourVote: 'Tú',
      winnerIsYou: true,
    };
  }
  return { ...activeResult.value, winnerIsYou: false };
});
const leaderboard = computed(() => {
  const picked = activeVotingAnswers.value.find((a) => a.id === votedId.value);
  const winnerIsYou = !!picked?.isMine;
  return [...PLAYERS].map((p) => {
    let bonus = 0;
    if (showCelebration.value) {
      if (winnerIsYou && p.id === 'p1') bonus = 3;
      else if (!winnerIsYou && p.id === 'p2') bonus = 3;
    }
    return { ...p, score: p.score + bonus };
  }).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
});
const selectedCardText = computed(() => activeHand.value.find(c => c.id === selectedCard.value)?.text ?? null);

function go(s: Screen) { screen.value = s; showAdultGate.value = false; window.scrollTo({top:0, behavior:'smooth'}); }
function pickMode(m: GameMode) { mode.value = m; if (m !== 'adult') { adultConfirmed.value = false; adultJoinAccepted.value = false; } }
function openAdultGate(action: 'create' | 'join') { pendingAction.value = action; showAdultGate.value = true; }
function confirmAdultGate() {
  adultJoinAccepted.value = true;
  showAdultGate.value = false;
  if (pendingAction.value === 'create') doCreate();
  if (pendingAction.value === 'join') doJoin();
  pendingAction.value = null;
}
function createRoom() {
  if (mode.value === 'adult' && !adultConfirmed.value) return;
  if (mode.value === 'adult' && !adultJoinAccepted.value) { openAdultGate('create'); return; }
  doCreate();
}
function doCreate() {
  roomCode.value = ['CAOS','TUPR','RISA','LOCO'][Math.floor(Math.random()*4)] + '-' + String(Math.floor(10 + Math.random()*89));
  submitted.value = false; selectedCard.value = null; votedId.value = null; voteConfirmed.value = false; freeText.value = '';
  demoRound.value = pickDemoRound(demoRound.value.id);
  go('lobby');
}
function joinRoom() {
  if (!joinCode.value.trim() || !joinAlias.value.trim()) return;
  if (mode.value === 'adult' && !adultJoinAccepted.value) { openAdultGate('join'); return; }
  doJoin();
}
function doJoin() { alias.value = joinAlias.value.trim() || alias.value; go('lobby'); }
function startMatch() { roundNum.value = 1; submitted.value = false; selectedCard.value = null; votedId.value = null; voteConfirmed.value = false; freeText.value = ''; showCelebration.value = false; go('round'); }
function sendAnswer() { if (selectedCard.value || (activeQuestion.value.format !== 'cards' && freeText.value.trim())) { submitted.value = true; } }
function goVote() { votedId.value = null; voteConfirmed.value = false; go('voting'); }
function confirmVote() { if (votedId.value) { voteConfirmed.value = true; showCelebration.value = true; go('results'); } }
function nextRound() { roundNum.value += 1; submitted.value = false; selectedCard.value = null; votedId.value = null; voteConfirmed.value = false; freeText.value = ''; showCelebration.value = false; go('round'); }
/** Demo en solitario: salir a la app real (sin sala creada). */
function exitDemo() { window.location.assign(window.location.pathname); }
/** Demo en solitario: repetir la misma ronda desde cero. */
function restartDemo() { roundNum.value = 1; submitted.value = false; selectedCard.value = null; votedId.value = null; voteConfirmed.value = false; freeText.value = ''; showCelebration.value = false; demoRound.value = pickDemoRound(demoRound.value.id); go('round'); }
function copyCode() { navigator.clipboard?.writeText(roomCode.value); copied.value = true; setTimeout(()=> copied.value=false, 1200); }
function formatTime(sec: number) { const m = Math.floor(sec/60); const s = sec%60; return `${m}:${String(s).padStart(2,'0')}`; }
</script>

<template>
  <div class="app" :data-mode="mode">
    <div class="bg-noise"></div>
    <header class="topbar">
      <button class="brand" @click="isDemo ? exitDemo() : go('home')" aria-label="Ir al inicio">
        <BrandLogo />
      </button>
      <nav v-if="!isDemo" class="topnav">
        <button class="navpill" :class="{active: screen==='design-lab'}" @click="go('design-lab')">Lab</button>
        <button class="navpill" :class="{active: screen!=='design-lab'}" @click="go('home')">Prototipo</button>
      </nav>
      <span v-else class="navpill subtle-pill">Demo en solitario</span>
    </header>

    <!-- ADULT GATE (prototype simulation) -->
    <div v-if="showAdultGate" class="modal-backdrop" role="dialog" aria-modal="true" aria-label="Confirmación de edad">
      <div class="modal">
        <p class="eyebrow">Antes de entrar</p>
        <h2 class="modal-title">🔞 Solo mayores de 18</h2>
        <p class="lede">Este modo puede incluir humor picante. En la versión real, cada participante deberá aceptar este aviso individualmente antes de jugar.</p>
        <label class="check big-check"><input type="checkbox" v-model="adultJoinAccepted" /> <span>Tengo 18 años o más y quiero entrar a esta partida.</span></label>
        <div class="modal-actions">
          <button class="cta ghost" @click="showAdultGate=false; adultJoinAccepted=false">Ahora no</button>
          <button class="cta" :disabled="!adultJoinAccepted" @click="confirmAdultGate">Aceptar y seguir</button>
        </div>
      </div>
    </div>

    <!-- DESIGN LAB -->
    <main v-if="screen==='design-lab'" class="screen lab">
      <div class="section-head">
        <p class="eyebrow">Antes de construir / exploración</p>
        <h1 class="display">Tres direcciones.<br/><span class="acid">Una personalidad.</span></h1>
        <p class="lede">Comparativa visual rápida. La recomendada es <strong>Dark Chaos</strong>: más legible en móvil, más tensión de juego y más protagonismo para las cartas.</p>
      </div>
      <div class="lab-grid">
        <article class="lab-card dir-a">
          <div class="lab-tag">A. Party Pop</div>
          <p class="lab-desc">Color vivo y fiesta. Divertido, pero puede infantilizarse.</p>
          <div class="swatches"><span style="background:#FF4FA3"></span><span style="background:#FFD166"></span><span style="background:#4BE3C2"></span><span style="background:#5B7CFF"></span><span style="background:#FFF7EC"></span></div>
          <div class="mini-ui">
            <div class="mini-btn">Crear partida</div>
            <div class="mini-q">¿Quién llevaría <span>un saxofón</span> a un funeral?</div>
            <div class="mini-answer">Mi tío Paco, sin dudar.</div>
            <div class="mini-player"><span class="dot" style="background:#FF4FA3"></span> Lau <small>8 pts</small></div>
          </div>
        </article>
        <article class="lab-card dir-b recommended">
          <div class="lab-tag">B. Dark Chaos <span class="rec-badge">RECOMENDADA</span></div>
          <p class="lab-desc">Oscura, gamberra, contrastes ácidos. Se siente juego, no app.</p>
          <div class="swatches"><span style="background:#121018"></span><span style="background:#D7FF5F"></span><span style="background:#FF5CA8"></span><span style="background:#7A5CFF"></span><span style="background:#F6F2E8"></span></div>
          <div class="mini-ui">
            <div class="mini-btn">CREAR PARTIDA</div>
            <div class="mini-q">¿Qué llevarías a una cena familiar para arreglarlo todo?</div>
            <div class="mini-answer">Un tupper misterioso del fondo de la nevera.</div>
            <div class="mini-player"><span class="dot" style="background:#D7FF5F"></span> Lau <small>9 pts</small></div>
          </div>
        </article>
        <article class="lab-card dir-c">
          <div class="lab-tag">C. Card Club</div>
          <p class="lab-desc">Editorial y elegante. Bonita, pero menos caos de amigos.</p>
          <div class="swatches"><span style="background:#F4EBDD"></span><span style="background:#1D3C34"></span><span style="background:#E85D4A"></span><span style="background:#F2C14E"></span><span style="background:#1A1A1A"></span></div>
          <div class="mini-ui">
            <div class="mini-btn">Crear partida</div>
            <div class="mini-q">¿Qué llevarías a una cena familiar para arreglarlo todo?</div>
            <div class="mini-answer">Un tupper misterioso del fondo de la nevera.</div>
            <div class="mini-player"><span class="dot" style="background:#E85D4A"></span> Lau <small>9 pts</small></div>
          </div>
        </article>
      </div>
      <div class="why">
        <h2>Por qué Dark Chaos</h2>
        <div class="why-grid">
          <div class="why-item"><span class="why-n">01</span><p><strong>Las cartas mandan.</strong> Pregunta y respuestas se leen como objetos de juego.</p></div>
          <div class="why-item"><span class="why-n">02</span><p><strong>Humor con filo.</strong> Funciona para familiar, adulto y caos.</p></div>
          <div class="why-item"><span class="why-n">03</span><p><strong>Móvil primero.</strong> Botones grandes, jerarquía clara y acción visible.</p></div>
        </div>
        <button class="cta" @click="go('home')">Ver el prototipo <span aria-hidden="true">→</span></button>
      </div>
    </main>

    <!-- HOME -->
    <main v-else-if="screen==='home'" class="screen home">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">Juego de cartas para gente maravillosa y cuestionable</p>
          <h1 class="display hero-title">Tus amigos tienen <span class="acid">la respuesta.</span><br/>Tú tienes <span class="pink">el problema.</span></h1>
          <p class="lede">Una ronda rápida, una pregunta absurda y las peores ideas de tu grupo. Vota, ríe y culpa al tupper.</p>
          <div class="hero-actions">
            <button class="cta full-mobile" @click="go('create')">Crear partida</button>

            <div class="join-card">
              <p class="join-title">¿Tienes código?</p>
              <label class="field compact-field">
                <span>Código de sala</span>
                <input v-model="joinCode" class="input code-input-full" placeholder="Ej: CAOS-42" maxlength="10" autocomplete="off" />
              </label>
              <label class="field compact-field">
                <span>Tu alias</span>
                <input v-model="joinAlias" class="input" placeholder="Ej: La Tía del Tupper" maxlength="16" />
              </label>
              <button class="cta ghost full-mobile" @click="joinRoom" :disabled="!joinCode.trim() || !joinAlias.trim()">Unirse a la partida</button>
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
            <p>¿Qué llevarías a una cena familiar para arreglarlo todo?</p>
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
        <div class="how-step"><span class="how-n">1</span><h3>Lee la carta</h3><p>Una pregunta absurda. Ya sabes que esto va a acabar mal.</p></div>
        <div class="how-step"><span class="how-n">2</span><h3>Suelta tu jugada</h3><p>Elige carta o escribe tu barbaridad. El reloj no espera.</p></div>
        <div class="how-step"><span class="how-n">3</span><h3>Vota y presume</h3><p>Voto anónimo, puntos y drama. Como debe ser.</p></div>
      </section>
    </main>

    <!-- CREATE -->
    <main v-else-if="screen==='create'" class="screen create">
      <button class="back" @click="go('home')">← Volver</button>
      <div class="section-head narrow">
        <p class="eyebrow">Nueva partida</p>
        <h1 class="display">Monta la <span class="acid">mesa.</span></h1>
        <p class="lede">Ajusta las reglas, comparte el código y que empiece el desastre.</p>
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
                <div class="mode-card-top">
                  <span class="mode-emoji">{{ info.emoji }}</span>
                  <span class="mode-check" :aria-hidden="true">{{ mode===key ? '●' : '○' }}</span>
                </div>
                <strong>{{ info.label }}</strong>
                <small>{{ info.desc }}</small>
              </button>
            </div>
          </div>

          <div v-if="mode==='adult'" class="adult-warning">
            <strong>🔞 Modo Adulto (+18)</strong>
            <p>Humor picante e incómodo. Solo para personas mayores de 18 años.</p>
            <label class="check"><input type="checkbox" v-model="adultConfirmed" /> <span>Confirmo que esta partida es para mayores de 18.</span></label>
            <p class="adult-subnote">Cada participante deberá aceptar el aviso +18 individualmente antes de jugar (simulado en este prototipo al entrar).</p>
          </div>

          <div class="sliders">
            <label class="field">
              <div class="field-row"><span>Rondas</span><strong class="value">{{ rounds }}</strong></div>
              <input type="range" min="3" max="15" v-model.number="rounds" class="range" />
              <div class="range-hints"><span>3</span><span>15</span></div>
            </label>
            <label class="field">
              <div class="field-row"><span>Tiempo para responder</span><strong class="value">{{ answerSec }}s</strong></div>
              <input type="range" min="20" max="90" step="5" v-model.number="answerSec" class="range" />
              <div class="range-hints"><span>20s</span><span>90s</span></div>
            </label>
            <label class="field">
              <div class="field-row"><span>Tiempo para votar</span><strong class="value">{{ voteSec }}s</strong></div>
              <input type="range" min="10" max="45" step="5" v-model.number="voteSec" class="range" />
              <div class="range-hints"><span>10s</span><span>45s</span></div>
            </label>
          </div>
        </div>

        <div class="panel preview-panel">
          <p class="eyebrow">Vista previa</p>
          <div class="preview-card">
            <div class="preview-top">
              <span class="mode-badge" :class="mode">{{ MODE_INFO[mode].emoji }} {{ MODE_INFO[mode].label }}</span>
              <span class="code-badge">Código: {{ roomCode }}</span>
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
          <button class="cta big full-mobile" @click="createRoom" :disabled="(mode==='adult' && !adultConfirmed) || !alias.trim()">
            {{ mode==='adult' && !adultConfirmed ? 'Confirma +18 para continuar' : 'Abrir lobby' }}
          </button>
          <p class="muted-note" v-if="mode==='adult'">Al abrir el lobby se pedirá aceptación +18 individual (simulado).</p>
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
          <p class="code-hint">Tócalo para compartir. Entra desde otro móvil con este código.</p>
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
                <small>{{ p.connected ? (p.ready ? 'Listo para liarla' : 'Conectado') : 'Reconectando...' }}</small>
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
          <div class="lobby-cta-wrap">
            <button class="cta big full-mobile" @click="startMatch" :disabled="!canStart">{{ canStart ? 'Empezar partida' : 'Faltan jugadores (mín. 3)' }}</button>
            <p class="muted-note">Prototipo: jugadores ficticios. En la versión real entran con el código.</p>
          </div>
        </div>
      </div>
    </main>

    <!-- ROUND / RESPOND -->
    <main v-else-if="screen==='round'" class="screen round">
      <div class="phase-top compact-top">
        <button class="back compact" @click="isDemo ? exitDemo() : go('lobby')">{{ isDemo ? '← Salir' : '← Lobby' }}</button>
        <div class="phase-meta">
          <span class="pill">RONDA {{ roundNum }}/{{ rounds }}</span>
          <span class="pill mode-pill-sm" :class="mode">{{ MODE_INFO[mode].emoji }} {{ MODE_INFO[mode].label }}</span>
        </div>
        <div class="timer" :class="{urgent: !submitted}">
          <span class="timer-label">{{ submitted ? 'ESTADO' : 'RESPONDE' }}</span>
          <strong>{{ submitted ? '✅' : formatTime(answerSec) }}</strong>
        </div>
      </div>

      <div class="question-stage">
        <div class="question-card">
          <span class="card-label">PREGUNTA</span>
          <p class="question-text">{{ activeQuestion?.text }}</p>
          <div class="question-foot">
            <span>{{ activeQuestion?.format === 'hybrid' ? 'Carta o texto libre' : activeQuestion?.format === 'free_text' ? 'Respuesta libre' : 'Elige una carta' }}</span>
            <span class="answers-count">{{ submittedCount }}/{{ connectedCount }} listas</span>
          </div>
        </div>
      </div>

      <section class="answer-area">
        <div class="area-head row-head">
          <div>
            <h2>Tu jugada</h2>
            <p v-if="!submitted">Desliza y toca una carta. La mala idea correcta está ahí.</p>
            <p v-else class="sent-msg">Respuesta enviada. Ahora finge tranquilidad.</p>
          </div>
          <span class="swipe-hint" aria-hidden="true">desliza →</span>
        </div>

        <div class="hand" :class="{submitted}">
          <button v-for="(card, i) in activeHand" :key="card.id" class="answer-card"
            :class="{selected: selectedCard===card.id, dimmed: submitted && selectedCard!==card.id}"
            :disabled="submitted"
            @click="selectedCard = card.id">
            <div class="card-top-row">
              <span class="card-label dark">RESPUESTA {{ i + 1 }}</span>
              <span v-if="selectedCard===card.id" class="pick-mark">ELEGIDA</span>
            </div>
            <p>{{ card.text }}</p>
          </button>
        </div>

        <div v-if="activeQuestion?.format !== 'cards'" class="free-text">
          <label class="field">
            <span>O escribe la tuya ({{ activeQuestion?.format === 'hybrid' ? 'híbrido' : 'libre' }})</span>
            <textarea v-model="freeText" class="input textarea" maxlength="120" placeholder="Escribe algo ingenioso... o terrible." :disabled="submitted"></textarea>
            <small class="char-count">{{ freeText.length }}/120</small>
          </label>
        </div>
      </section>

      <div class="sticky-action">
        <div class="sticky-action-inner">
          <div class="sticky-summary">
            <span class="sticky-label">{{ submitted ? 'Enviada' : 'Tu elección' }}</span>
            <strong class="sticky-text">{{ selectedCardText || (freeText.trim() ? 'Texto libre listo' : 'Toca una carta para elegirla') }}</strong>
          </div>
          <button v-if="!submitted" class="cta big action-btn" @click="sendAnswer" :disabled="!selectedCard && !freeText.trim()">Enviar respuesta</button>
          <button v-else class="cta big action-btn" @click="goVote">Ver votación →</button>
        </div>
      </div>
    </main>

    <!-- VOTING -->
    <main v-else-if="screen==='voting'" class="screen voting">
      <div class="phase-top compact-top">
        <button class="back compact" @click="go('round')">← Ronda</button>
        <div class="phase-meta">
          <span class="pill">VOTO ANÓNIMO</span>
          <span class="pill subtle">Ronda {{ roundNum }}/{{ rounds }}</span>
        </div>
        <div class="timer urgent">
          <span class="timer-label">VOTA</span>
          <strong>{{ formatTime(voteSec) }}</strong>
        </div>
      </div>

      <div class="section-head narrow center compact-head">
        <h1 class="display small">¿Cuál merece <span class="pink">la gloria?</span></h1>
        <p class="lede">Nadie sabe quién escribió qué. Elige una. Puedes votarte a ti mismo.</p>
      </div>

      <div class="vote-grid">
        <button v-for="(ans, i) in activeVotingAnswers" :key="ans.id" class="vote-card"
          :class="{selected: votedId===ans.id, mine: ans.isMine, confirmed: voteConfirmed && votedId===ans.id}"
          @click="!voteConfirmed && (votedId = ans.id)">
          <div class="vote-card-top">
            <span class="card-label dark">RESPUESTA {{ String.fromCharCode(65+i) }}</span>
            <span v-if="ans.isMine" class="mine-tag">Tu respuesta</span>
            <span v-if="voteConfirmed && votedId===ans.id" class="pick-mark confirmed">TU VOTO</span>
            <span v-else-if="votedId===ans.id" class="pick-mark">SELECCIONADA</span>
          </div>
          <p>{{ ans.text }}</p>
        </button>
      </div>

      <div class="sticky-action">
        <div class="sticky-action-inner">
          <div class="sticky-summary">
            <div class="vote-progress-inline">
              <div class="vote-avatars">
                <span v-for="p in PLAYERS.filter(p=>p.connected)" :key="p.id" class="mini-avatar" :style="{background:p.color, opacity: (p.voted || (p.id==='p1' && votedId)) ? 1 : 0.35}" :title="p.name">{{ p.emoji }}</span>
              </div>
              <span class="sticky-label"><strong>{{ Math.min(votedCount, totalVoters) }}/{{ totalVoters }}</strong> han votado</span>
            </div>
            <strong class="sticky-text">{{ votedId ? 'Voto listo para confirmar' : 'Elige una respuesta' }}</strong>
          </div>
          <button class="cta big action-btn" @click="confirmVote" :disabled="!votedId">{{ votedId ? 'Confirmar voto' : 'Elige una respuesta' }}</button>
        </div>
      </div>
    </main>

    <!-- RESULTS -->
    <main v-else-if="screen==='results'" class="screen results">
      <div class="phase-top compact-top">
        <div class="phase-meta">
          <span class="pill">RESULTADOS · RONDA {{ roundNum }}</span>
        </div>
        <button class="navpill" @click="isDemo ? exitDemo() : go('home')">Salir</button>
      </div>

      <div class="winner-stage">
        <p class="eyebrow">La más votada</p>
        <h1 class="display winner-title"><span class="acid">Punto para</span> {{ demoResult.winnerName }} {{ demoResult.winnerEmoji }}</h1>

        <div class="winner-card-wrap">
          <div class="confetti" aria-hidden="true">
            <span v-for="n in 12" :key="n" class="confetti-piece" :style="{left: (n*8)+'%', animationDelay: (n*0.08)+'s', background: ['#D7FF5F','#FF5CA8','#7A5CFF','#FFB020','#4BE3C2'][n%5]}"></span>
          </div>
          <div class="winner-card">
            <span class="card-label">RESPUESTA GANADORA</span>
            <p>{{ demoResult.winningText }}</p>
            <div class="winner-meta">
              <span class="winner-author">por {{ demoResult.winnerName }} {{ demoResult.winnerEmoji }}</span>
              <span class="points-badge">+{{ demoResult.points }} puntos</span>
            </div>
          </div>
        </div>

        <div class="reactions">
          <span v-for="r in demoResult.reactions" :key="r" class="reaction">{{ r }}</span>
        </div>
      </div>

      <div class="results-bottom">
        <div class="panel leaderboard">
          <div class="panel-head"><h2>Clasificación</h2><span class="muted-note">Ronda {{ roundNum }} de {{ rounds }}</span></div>
          <div class="score-list">
            <div v-for="(p, i) in leaderboard" :key="p.id" class="score-row" :class="{top: i===0, you: p.id==='p1'}">
              <span class="rank">#{{ i+1 }}</span>
              <div class="avatar small" :style="{background:p.color}">{{ p.emoji }}</div>
              <div class="score-name-wrap">
                <strong class="score-name">{{ p.name }}</strong>
                <div class="score-bar-wrap"><div class="score-bar" :style="{width: Math.max(8, p.score*10)+'%', background: p.color}"></div></div>
              </div>
              <span class="score-pts">{{ p.score }}</span>
            </div>
          </div>
        </div>

        <div class="panel next-panel">
          <template v-if="isDemo">
            <p class="eyebrow">Fin de la demo</p>
            <h3>¿Te ha gustado?</h3>
            <p class="muted-note">Has jugado una ronda completa en solitario, sin crear sala. En una partida real, el resto de jugadores responde y vota a la vez.</p>
            <button class="cta big full-mobile" @click="restartDemo">Probar otra vez</button>
            <button class="cta ghost big full-mobile" @click="exitDemo">Jugar con amigos</button>
          </template>
          <template v-else>
            <p class="eyebrow">Siguiente</p>
            <h3>¿Otra ronda?</h3>
            <p class="muted-note">En el juego real esto avanza solo tras unos segundos. Aquí lo controlas para probar el flujo.</p>
            <button class="cta big full-mobile" @click="nextRound">Siguiente ronda →</button>
            <button class="cta ghost big full-mobile" @click="go('lobby')">Volver al lobby</button>
          </template>
        </div>
      </div>
    </main>

    <footer class="footer">
      <span>{{ isDemo ? 'Caos en la Mesa · demo en solitario (datos ficticios)' : 'Caos en la Mesa · prototipo visual (datos ficticios)' }}</span>
      <button v-if="isDemo" class="navpill subtle-pill" @click="exitDemo">Crear partida real</button>
      <button v-else class="navpill subtle-pill" @click="go('design-lab')">Ver exploración visual</button>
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
  --acid: #ffd21f;
  --pink: #fb2b81;
  --violet: #c31efd;
  --orange: #ffb020;
  --line: rgba(255,255,255,0.1);
  min-height: 100vh;
  background: var(--bg);
  color: var(--ink);
  font-family: 'DM Sans', system-ui, sans-serif;
  position: relative;
  overflow-x: hidden;
  padding-bottom: env(safe-area-inset-bottom);
}
.bg-noise { position: fixed; inset: 0; background-image: radial-gradient(rgba(255,255,255,0.03) 1px, transparent 1px); background-size: 18px 18px; pointer-events: none; opacity: .5; }
.topbar { position: sticky; top: 0; z-index: 30; display:flex; justify-content:space-between; align-items:center; gap:12px; padding:12px 16px; padding-top: calc(12px + env(safe-area-inset-top)); background: rgba(18,16,24,0.92); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); }
.brand { display:flex; align-items:center; gap:10px; background:none; border:0; color:inherit; padding:0; cursor:pointer; min-height:44px; }
.topnav { display:flex; gap:8px; }
.navpill { background:transparent; color:var(--muted); border:1px solid var(--line); padding:10px 14px; border-radius:999px; font-weight:700; font-size:.85rem; cursor:pointer; min-height:44px; white-space:nowrap; }
.navpill.active, .navpill:hover { color:var(--ink); border-color:rgba(255,255,255,.28); background:rgba(255,255,255,.05); }
.navpill.subtle-pill { font-size:.8rem; }

.screen { position:relative; z-index:1; padding:20px 16px 40px; max-width:1180px; margin:0 auto; width:100%; }
.eyebrow { color: var(--acid); font-weight:700; text-transform:uppercase; letter-spacing:.14em; font-size:.74rem; margin:0 0 10px; }
.display { font-family:'Bricolage Grotesque', sans-serif; font-weight:800; line-height:.95; letter-spacing:-.03em; font-size: clamp(2.2rem, 9vw, 5.2rem); margin:0; }
.display.small { font-size: clamp(1.9rem, 7vw, 3.6rem); }
.acid { color: var(--acid); }
.pink { color: var(--pink); }
.lede { color: var(--muted); font-size:1rem; line-height:1.6; max-width:640px; margin:16px 0 0; }
.section-head { margin:16px 0 24px; }
.section-head.narrow { max-width:700px; }
.section-head.center { text-align:center; margin-left:auto; margin-right:auto; }
.section-head.center .lede { margin-left:auto; margin-right:auto; }
.compact-head { margin:10px 0 16px; }

/* buttons / inputs */
.cta { background: var(--acid); color:#121018; border:0; padding:14px 22px; border-radius:14px; font-weight:800; font-size:1rem; cursor:pointer; min-height:52px; box-shadow: 5px 5px 0 rgba(251,43,129,.55); transition: transform .12s, box-shadow .12s; font-family:'Bricolage Grotesque', sans-serif; display:inline-flex; align-items:center; justify-content:center; text-align:center; }
.cta:hover:not(:disabled) { transform: translate(-2px,-2px); box-shadow: 7px 7px 0 rgba(251,43,129,.55); }
.cta:active:not(:disabled) { transform: translate(1px,1px); box-shadow: 2px 2px 0 rgba(251,43,129,.55); }
.cta:disabled { opacity:.45; cursor:not-allowed; box-shadow:none; }
.cta.ghost { background:transparent; color:var(--ink); border:2px solid rgba(255,255,255,.25); box-shadow:none; }
.cta.big { width:100%; }
.full-mobile { width:100%; }
.input { background:#14121c; color:var(--ink); border:2px solid rgba(255,255,255,.14); border-radius:14px; padding:14px 16px; font:inherit; font-size:16px; min-height:52px; width:100%; }
.input:focus { outline:none; border-color: var(--acid); box-shadow: 0 0 0 4px rgba(255,210,31,.12); }
.code-input-full { text-transform:uppercase; font-weight:800; letter-spacing:.08em; }
.back { background:none; border:0; color:var(--muted); font-weight:700; padding:10px 0; cursor:pointer; min-height:44px; font-size:.95rem; }
.back:hover { color:var(--ink); }
.back.compact { padding:8px 0; }

/* HOME */
.hero { display:grid; gap:28px; padding:10px 0 10px; align-items:start; }
.hero-title { margin-bottom:8px; }
.hero-actions { display:flex; flex-direction:column; gap:16px; margin-top:24px; align-items:stretch; }
.join-card { background: rgba(255,255,255,.04); border:1px solid var(--line); border-radius:22px; padding:18px; display:flex; flex-direction:column; gap:12px; }
.join-title { margin:0; font-weight:800; font-family:'Bricolage Grotesque',sans-serif; font-size:1.2rem; }
.compact-field { margin-bottom:0; gap:8px; }
.mode-pills { display:flex; gap:10px; flex-wrap:wrap; margin-top:22px; }
.mode-pill { background:rgba(255,255,255,.04); border:1px solid var(--line); color:var(--muted); padding:10px 14px; border-radius:999px; font-weight:700; cursor:pointer; min-height:44px; }
.mode-pill.active { background:rgba(255,210,31,.12); color:var(--acid); border-color:rgba(255,210,31,.4); }
.hero-cards { position:relative; min-height:340px; display:none; }
.float-card { position:absolute; border-radius:22px; padding:22px; box-shadow: 0 18px 40px rgba(0,0,0,.35); }
.question-float { background:var(--acid); color:#121018; width:min(340px, 90%); left:0; top:10px; transform: rotate(-3deg); z-index:2; }
.question-float p { font-family:'Bricolage Grotesque',sans-serif; font-size:1.7rem; font-weight:800; line-height:1.1; margin:10px 0 16px; }
.answer-float { background:var(--surface2); border:2px solid rgba(255,255,255,.14); width:min(280px, 75%); }
.answer-float p { font-size:1.05rem; font-weight:700; line-height:1.35; margin:10px 0 0; }
.answer-float.a1 { right:10px; top:40px; transform: rotate(5deg); z-index:3; }
.answer-float.a2 { right:40px; bottom:10px; transform: rotate(-4deg); z-index:1; }
.card-label { font-size:.68rem; font-weight:800; letter-spacing:.16em; color:#4a5a10; display:block; }
.card-label.dark { color:var(--pink); }
.timer-chip { display:inline-block; background:#121018; color:var(--acid); padding:8px 12px; border-radius:999px; font-weight:800; }
.sticker { position:absolute; left:20px; bottom:30px; background:var(--pink); color:#121018; padding:10px 16px; border-radius:999px; font-weight:800; transform:rotate(-8deg); z-index:4; }
.sticker2 { left:auto; right:0; top:0; bottom:auto; background:var(--violet); color:white; transform:rotate(10deg); }
.how { display:grid; gap:8px; margin-top:20px; padding-top:24px; border-top:1px solid var(--line); }
.how-step { padding:14px 0; }
.how-n { display:inline-grid; place-items:center; width:34px; height:34px; border-radius:10px; background:rgba(255,210,31,.12); color:var(--acid); font-weight:800; margin-bottom:10px; }
.how-step h3 { font-family:'Bricolage Grotesque',sans-serif; font-size:1.3rem; margin:0 0 6px; }
.how-step p { color:var(--muted); margin:0; line-height:1.6; }

/* CREATE */
.create-layout { display:grid; gap:20px; }
.panel { background: rgba(31,27,43,.72); border:1px solid var(--line); border-radius:28px; padding:20px; }
.field { display:flex; flex-direction:column; gap:10px; margin-bottom:20px; }
.field span, .field-row span { font-weight:700; color:#e9e4f5; font-size:.95rem; }
.field-row { display:flex; justify-content:space-between; align-items:center; gap:16px; }
.value { color:var(--acid); font-family:'Bricolage Grotesque',sans-serif; font-size:1.3rem; }
.range { width:100%; accent-color: var(--acid); min-height:44px; cursor:pointer; }
.range-hints { display:flex; justify-content:space-between; color:var(--muted); font-size:.75rem; margin-top:-4px; }
.mode-cards { display:grid; gap:12px; grid-template-columns: 1fr; }
.mode-card { background:#171420; border:2px solid rgba(255,255,255,.1); color:var(--ink); padding:16px; border-radius:18px; text-align:left; cursor:pointer; min-height:72px; }
.mode-card-top { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:8px; }
.mode-check { color:rgba(255,255,255,.25); font-size:1.1rem; line-height:1; }
.mode-card.selected .mode-check { color:var(--acid); }
.mode-card.adult.selected .mode-check { color:var(--pink); }
.mode-card.chaos.selected .mode-check { color:#c9bdff; }
.mode-card strong { display:block; font-size:1.05rem; margin:0 0 4px; font-family:'Bricolage Grotesque',sans-serif; }
.mode-card small { color:var(--muted); line-height:1.45; display:block; font-size:.88rem; }
.mode-card.selected { border-color:var(--acid); background:rgba(255,210,31,.06); box-shadow: inset 0 0 0 1px var(--acid); }
.mode-card.adult.selected { border-color:var(--pink); box-shadow: inset 0 0 0 1px var(--pink); background:rgba(251,43,129,.06); }
.mode-card.chaos.selected { border-color:var(--violet); box-shadow: inset 0 0 0 1px var(--violet); background:rgba(195,30,253,.08); }
.mode-emoji { font-size:1.6rem; }
.adult-warning { background:rgba(251,43,129,.08); border:1px solid rgba(251,43,129,.35); border-radius:18px; padding:16px; margin-bottom:20px; }
.adult-warning p { color:var(--muted); margin:8px 0 12px; line-height:1.5; }
.adult-subnote { font-size:.84rem; margin-bottom:0 !important; }
.check { display:flex; gap:12px; align-items:flex-start; font-weight:600; line-height:1.45; font-size:.95rem; }
.check input { width:22px; height:22px; margin-top:2px; accent-color:var(--pink); flex-shrink:0; }
.big-check { padding:14px 0; }
.preview-card { background: linear-gradient(180deg, #2a2540, #1a1724); border-radius:22px; padding:20px; border:1px solid rgba(255,255,255,.1); margin:14px 0 20px; }
.preview-top { display:flex; justify-content:space-between; gap:10px; align-items:flex-start; flex-wrap:wrap; margin-bottom:16px; }
.mode-badge { padding:8px 12px; border-radius:999px; font-weight:800; font-size:.8rem; background:rgba(255,210,31,.12); color:var(--acid); }
.mode-badge.adult { background:rgba(251,43,129,.14); color:var(--pink); }
.mode-badge.chaos { background:rgba(195,30,253,.18); color:#c9bdff; }
.code-badge { font-weight:700; color:var(--muted); font-size:.85rem; }
.preview-card h3 { font-family:'Bricolage Grotesque',sans-serif; font-size:1.6rem; margin:0 0 16px; line-height:1.1; }
.preview-list { list-style:none; padding:0; margin:0; display:grid; gap:0; }
.preview-list li { display:flex; justify-content:space-between; gap:16px; padding:12px 0; border-bottom:1px dashed rgba(255,255,255,.1); color:var(--muted); }
.preview-list strong { color:var(--ink); }
.preview-note { color:var(--muted); font-size:.84rem; line-height:1.5; margin:16px 0 0; }

/* LOBBY */
.lobby-head { display:grid; gap:20px; margin:10px 0 24px; align-items:end; }
.code-box { background: var(--acid); color:#121018; padding:20px; border-radius:24px; transform: rotate(-1deg); box-shadow: 8px 8px 0 rgba(251,43,129,.45); max-width:100%; }
.code-label { font-size:.72rem; font-weight:800; letter-spacing:.16em; }
.code-row { display:flex; gap:12px; align-items:center; justify-content:space-between; margin-top:8px; flex-wrap:wrap; }
.code { font-family:'Bricolage Grotesque',sans-serif; font-size:clamp(2rem, 10vw, 3.4rem); line-height:1; letter-spacing:.02em; }
.copy-btn { background:#121018; color:var(--acid); border:0; padding:12px 16px; border-radius:12px; font-weight:800; cursor:pointer; min-height:48px; min-width:96px; }
.code-hint { margin:12px 0 0; font-size:.82rem; font-weight:600; opacity:.75; }
.lobby-layout { display:grid; gap:20px; }
.panel-head { display:flex; justify-content:space-between; gap:12px; align-items:center; margin-bottom:16px; flex-wrap:wrap; }
.panel-head h2 { margin:0; font-family:'Bricolage Grotesque',sans-serif; font-size:1.6rem; }
.count { color:var(--muted); font-size:1rem; }
.live-dot { color:var(--acid); font-weight:700; font-size:.85rem; }
.live-dot::before { content:''; display:inline-block; width:8px; height:8px; background:var(--acid); border-radius:50%; margin-right:8px; box-shadow:0 0 0 4px rgba(255,210,31,.15); vertical-align:middle; }
.players { display:flex; flex-direction:column; gap:10px; }
.player-row { display:flex; align-items:center; gap:12px; padding:14px; background:rgba(255,255,255,.03); border:1px solid rgba(255,255,255,.06); border-radius:18px; min-width:0; }
.player-row.you { border-color:rgba(255,210,31,.25); background:rgba(255,210,31,.04); }
.player-row.offline { opacity:.6; }
.avatar { width:46px; height:46px; border-radius:16px; display:grid; place-items:center; font-size:1.4rem; flex-shrink:0; }
.avatar.small { width:38px; height:38px; border-radius:12px; font-size:1.1rem; }
.player-meta { flex:1; min-width:0; }
.player-meta strong { display:block; font-size:.98rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.player-meta small { color:var(--muted); font-size:.83rem; }
.you-tag { color:var(--acid); }
.player-tags { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; margin-left:auto; }
.tag { font-size:.62rem; font-weight:800; letter-spacing:.06em; padding:7px 9px; border-radius:999px; background:rgba(255,255,255,.06); color:var(--muted); white-space:nowrap; }
.tag.host { background:rgba(255,176,32,.16); color:var(--orange); }
.tag.on { background:rgba(255,210,31,.1); color:var(--acid); }
.rules { display:flex; flex-direction:column; gap:0; margin:16px 0 22px; }
.rule { display:flex; gap:14px; align-items:flex-start; padding:14px 0; border-bottom:1px dashed rgba(255,255,255,.1); }
.rule:last-child { border-bottom:0; }
.rule span { font-size:1.3rem; line-height:1; margin-top:2px; }
.rule strong { display:block; margin-bottom:3px; }
.rule small { color:var(--muted); line-height:1.45; }
.lobby-cta-wrap { margin-top:auto; }
.muted-note { color:var(--muted); font-size:.86rem; line-height:1.55; margin:14px 0 0; }

/* ROUND */
.phase-top { display:flex; gap:12px; align-items:flex-start; justify-content:space-between; flex-wrap:wrap; margin-bottom:16px; }
.compact-top { align-items:center; }
.phase-meta { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
.pill { background:rgba(255,255,255,.06); border:1px solid var(--line); padding:10px 12px; border-radius:999px; font-weight:800; font-size:.7rem; letter-spacing:.06em; white-space:nowrap; }
.pill.subtle { color:var(--muted); }
.timer { background:var(--acid); color:#121018; padding:10px 16px; border-radius:16px; text-align:center; min-width:96px; box-shadow: 5px 5px 0 rgba(251,43,129,.45); margin-left:auto; }
.timer.urgent { background:var(--pink); color:#121018; }
.timer-label { display:block; font-size:.62rem; font-weight:800; letter-spacing:.14em; }
.timer strong { font-family:'Bricolage Grotesque',sans-serif; font-size:1.7rem; line-height:1; }
.question-stage { margin:8px 0 20px; }
.question-card { background:var(--acid); color:#121018; padding:24px 20px; border-radius:28px; max-width:900px; box-shadow: 8px 8px 0 rgba(195,30,253,.45); transform: rotate(-1deg); }
.question-text { font-family:'Bricolage Grotesque',sans-serif; font-size:clamp(1.8rem, 6vw, 3.8rem); line-height:1.04; font-weight:800; margin:14px 0 18px; letter-spacing:-.03em; }
.question-foot { display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; font-weight:700; font-size:.88rem; }
.answers-count { background:rgba(18,16,24,.12); padding:6px 10px; border-radius:999px; }
.area-head { margin-bottom:14px; }
.row-head { display:flex; justify-content:space-between; gap:12px; align-items:flex-end; }
.area-head h2 { font-family:'Bricolage Grotesque',sans-serif; font-size:1.6rem; margin:0 0 4px; }
.area-head p { margin:0; color:var(--muted); line-height:1.5; }
.swipe-hint { color:var(--muted); font-size:.78rem; font-weight:700; white-space:nowrap; padding-bottom:4px; }
.sent-msg { color:var(--acid) !important; font-weight:700; }

/* Hand: horizontal snap carousel on mobile, grid on desktop */
.hand { display:grid; grid-auto-flow: column; grid-auto-columns: 78%; gap:14px; overflow-x:auto; padding:6px 2px 10px; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; }
.hand::-webkit-scrollbar { height:8px; }
.hand::-webkit-scrollbar-thumb { background:rgba(255,255,255,.15); border-radius:999px; }
.answer-card { background:#f6f2e8; color:#121018; border:3px solid transparent; border-radius:24px; padding:20px; text-align:left; min-height:168px; cursor:pointer; box-shadow: 0 10px 24px rgba(0,0,0,.2); transition: transform .14s, box-shadow .14s; position:relative; scroll-snap-align: start; display:flex; flex-direction:column; }
.answer-card:hover:not(:disabled) { transform: translateY(-4px); box-shadow: 0 18px 30px rgba(0,0,0,.28); }
.answer-card p { font-size:1.12rem; line-height:1.35; font-weight:700; margin:14px 0 0; }
.answer-card.selected { border-color:var(--pink); background:#fffaf0; box-shadow: 0 0 0 4px rgba(251,43,129,.2), 0 18px 30px rgba(0,0,0,.28); transform: translateY(-4px); }
.answer-card.dimmed { opacity:.45; }
.card-top-row { display:flex; justify-content:space-between; gap:10px; align-items:flex-start; min-height:28px; }
.pick-mark { display:inline-block; background:#121018; color:var(--acid); padding:6px 10px; border-radius:999px; font-size:.65rem; font-weight:800; letter-spacing:.1em; white-space:nowrap; }
.free-text { margin-top:18px; max-width:720px; }
.textarea { min-height:100px; resize:vertical; line-height:1.5; }
.char-count { color:var(--muted); font-size:.78rem; text-align:right; }

/* Sticky action bar */
.sticky-action { position: fixed; left: 0; right: 0; bottom: 0; z-index: 40; margin-top:0; padding:12px 24px calc(10px + env(safe-area-inset-bottom)); background: linear-gradient(to top, rgba(18,16,24,1) 72%, rgba(18,16,24,0)); pointer-events: none; }
.sticky-action-inner { max-width: 980px; margin: 0 auto; background: rgba(31,27,43,.96); border:1px solid rgba(255,255,255,.12); border-radius:22px; padding:14px; display:flex; flex-direction:column; gap:12px; box-shadow: 0 -8px 30px rgba(0,0,0,.2); backdrop-filter: blur(8px); pointer-events: auto; }
.screen.round, .screen.voting { padding-bottom: 200px; }
.sticky-summary { min-width:0; }
.sticky-label { display:block; color:var(--muted); font-size:.72rem; font-weight:800; text-transform:uppercase; letter-spacing:.1em; margin-bottom:4px; }
.sticky-text { display:block; font-size:.98rem; line-height:1.35; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.action-btn { width:100%; }

/* VOTING */
.vote-grid { display:grid; gap:12px; margin:18px 0 8px; }
.vote-card { background:#f6f2e8; color:#121018; border:3px solid transparent; border-radius:22px; padding:18px; text-align:left; min-height:0; cursor:pointer; box-shadow: 0 8px 20px rgba(0,0,0,.18); transition: transform .14s; width:100%; }
.vote-card:hover:not(:disabled) { transform: translateY(-2px); }
.vote-card.selected { border-color:var(--acid); box-shadow: 0 0 0 4px rgba(255,210,31,.2), 0 16px 26px rgba(0,0,0,.24); background:#fffdf5; }
.vote-card.mine { background:#2a2540; color:var(--muted); border-color:rgba(255,255,255,.08); cursor:not-allowed; box-shadow:none; }
.vote-card.mine .card-label.dark { color:#8f89a3; }
.vote-card p { font-size:1.05rem; line-height:1.4; font-weight:700; margin:12px 0 0; }
.vote-card-top { display:flex; justify-content:space-between; gap:10px; align-items:flex-start; min-height:26px; }
.mine-tag { color:#d6d0e3; font-weight:700; font-size:.82rem; white-space:nowrap; }
.vote-progress-inline { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.vote-avatars { display:flex; gap:6px; }
.mini-avatar { width:30px; height:30px; border-radius:9px; display:grid; place-items:center; font-size:.9rem; }

/* RESULTS */
.winner-stage { text-align:center; padding:6px 0 16px; }
.winner-title { margin-bottom:20px; }
.winner-card-wrap { position:relative; max-width:760px; margin:0 auto; }
.winner-card { background:var(--acid); color:#121018; padding:26px 20px; border-radius:30px; box-shadow: 10px 10px 0 rgba(251,43,129,.5); transform: rotate(-1deg); position:relative; z-index:2; text-align:left; }
.winner-card p { font-family:'Bricolage Grotesque',sans-serif; font-size:clamp(1.7rem,5.5vw,3.2rem); line-height:1.06; font-weight:800; margin:14px 0 18px; }
.winner-meta { display:flex; gap:12px; justify-content:space-between; align-items:center; flex-wrap:wrap; }
.winner-author { font-weight:800; font-size:1rem; }
.points-badge { background:#121018; color:var(--acid); padding:10px 16px; border-radius:999px; font-weight:800; white-space:nowrap; }
.confetti { position:absolute; inset:-20px 0 auto 0; height:100%; pointer-events:none; z-index:1; overflow:visible; }
.confetti-piece { position:absolute; top:0; width:12px; height:18px; border-radius:3px; animation: fall 1.8s ease-in infinite; opacity:.9; }
@keyframes fall { 0%{ transform: translateY(-10px) rotate(0deg); opacity:0 } 15%{opacity:1} 100%{ transform: translateY(260px) rotate(260deg); opacity:0 } }
.reactions { display:flex; gap:10px; justify-content:center; flex-wrap:wrap; margin-top:24px; }
.reaction { background:rgba(255,255,255,.06); border:1px solid var(--line); padding:10px 14px; border-radius:999px; font-weight:800; font-size:.78rem; letter-spacing:.05em; }
.results-bottom { display:grid; gap:20px; margin-top:20px; align-items:start; }
.score-list { display:flex; flex-direction:column; gap:10px; }
.score-row { display:grid; grid-template-columns: 34px 42px minmax(0,1fr) auto; gap:10px; align-items:center; padding:12px; border-radius:16px; background:rgba(255,255,255,.03); }
.score-row.top { background:rgba(255,210,31,.08); border:1px solid rgba(255,210,31,.2); }
.score-row.you { outline:1px solid rgba(251,43,129,.25); }
.rank { font-weight:800; color:var(--muted); }
.score-name-wrap { min-width:0; }
.score-name { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-bottom:6px; }
.score-bar-wrap { height:8px; background:rgba(255,255,255,.08); border-radius:999px; overflow:hidden; }
.score-bar { height:100%; border-radius:999px; min-width:8px; }
.score-pts { text-align:right; font-weight:800; color:var(--acid); white-space:nowrap; }
.next-panel h3 { font-family:'Bricolage Grotesque',sans-serif; font-size:2rem; margin:6px 0 8px; }
.next-panel .cta { margin-top:14px; }

/* MODAL */
.modal-backdrop { position:fixed; inset:0; background:rgba(8,7,12,.72); z-index:60; display:flex; align-items:flex-end; justify-content:center; padding:16px; padding-bottom: calc(16px + env(safe-area-inset-bottom)); }
.modal { background:#1f1b2b; border:1px solid rgba(255,255,255,.12); border-radius:28px; padding:24px; max-width:560px; width:100%; box-shadow: 0 20px 60px rgba(0,0,0,.45); }
.modal-title { font-family:'Bricolage Grotesque',sans-serif; font-size:2rem; margin:0 0 8px; }
.modal-actions { display:flex; gap:12px; flex-direction:column; margin-top:18px; }

/* DESIGN LAB */
.lab-grid { display:grid; gap:20px; margin-top:24px; }
.lab-card { padding:22px; border-radius:28px; border:1px solid var(--line); }
.lab-tag { font-family:'Bricolage Grotesque',sans-serif; font-size:1.4rem; font-weight:800; margin-bottom:8px; display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
.rec-badge { font-size:.65rem; background:var(--acid); color:#121018; padding:6px 10px; border-radius:999px; letter-spacing:.08em; }
.lab-desc { color:var(--muted); line-height:1.6; margin:0 0 16px; }
.swatches { display:flex; gap:8px; margin-bottom:18px; flex-wrap:wrap; }
.swatches span { width:34px; height:34px; border-radius:10px; border:1px solid rgba(255,255,255,.15); }
.mini-ui { display:flex; flex-direction:column; gap:12px; }
.mini-btn { padding:12px 16px; border-radius:12px; font-weight:800; display:inline-block; width:fit-content; }
.mini-q { padding:16px; border-radius:18px; font-weight:800; line-height:1.2; font-family:'Bricolage Grotesque',sans-serif; font-size:1.15rem; }
.mini-answer { padding:16px; border-radius:18px; font-weight:700; line-height:1.4; }
.mini-player { display:flex; align-items:center; gap:10px; font-weight:700; }
.mini-player small { margin-left:auto; color:var(--muted); }
.dot { width:14px; height:14px; border-radius:4px; }
.lab-verdict { margin:16px 0 0; font-weight:700; color:var(--ink); }
.dir-a { background:#fff7ef; color:#2b1f1a; }
.dir-a .lab-desc, .dir-a .mini-player small { color:#6b5a52; }
.dir-a .mini-btn { background:#FF4FA3; color:white; }
.dir-a .mini-q { background:#5B7CFF; color:white; }
.dir-a .mini-answer { background:white; border:2px solid #f0d9c8; }
.dir-b { background:#1a1724; box-shadow: 0 0 0 2px rgba(255,210,31,.35); }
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
.footer { position:relative; z-index:1; padding:24px 16px calc(32px + env(safe-area-inset-bottom)); max-width:1180px; margin:0 auto; display:flex; gap:16px; justify-content:space-between; align-items:center; flex-wrap:wrap; color:var(--muted); font-size:.9rem; border-top:1px solid var(--line); }

/* RESPONSIVE */
@media (min-width: 760px) {
  .screen { padding:32px 28px 56px; }
  .hero { grid-template-columns: 1.1fr .9fr; min-height:68vh; align-items:center; }
  .hero-cards { display:block; }
  .join-card { max-width:520px; }
  .hero-actions .cta.full-mobile { width:auto; align-self:flex-start; }
  .hero-actions .join-card .cta.full-mobile { width:100%; }
  .how { grid-template-columns: repeat(3,1fr); gap:28px; }
  .create-layout { grid-template-columns: 1.2fr .8fr; align-items:start; }
  .mode-cards { grid-template-columns: repeat(3,1fr); }
  .lobby-layout { grid-template-columns: 1.2fr .8fr; }
  .hand { grid-auto-flow: row; grid-auto-columns: unset; grid-template-columns: repeat(3, minmax(0,1fr)); overflow:visible; padding:0; }
  .answer-card { min-height:190px; }
  .swipe-hint { display:none; }
  .vote-grid { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .results-bottom { grid-template-columns: 1.2fr .8fr; }
  .lab-grid { grid-template-columns: repeat(3,1fr); }
  .why-grid { grid-template-columns: repeat(3,1fr); }
  .sticky-action-inner { flex-direction:row; align-items:center; justify-content:space-between; }
  .action-btn { width:auto; min-width:240px; }
  .modal-actions { flex-direction:row; justify-content:flex-end; }
  .modal { align-self:center; }
  .modal-backdrop { align-items:center; }
}
@media (max-width: 420px) {
  .score-row { grid-template-columns: 30px 38px minmax(0,1fr) auto; gap:8px; padding:10px; }
  .topbar { padding:10px 12px; padding-top: calc(10px + env(safe-area-inset-top)); }
  .code { font-size:2.2rem; }
  .question-card { padding:20px 16px; }
  .winner-card { padding:22px 16px; }
  .player-row { flex-wrap:wrap; }
  .player-tags { width:100%; justify-content:flex-start; padding-left:58px; margin-top:-4px; }
}
@media (max-width: 360px) {
  .hand { grid-auto-columns: 86%; }
  .display { font-size: 2rem; }
  .timer { min-width:84px; padding:10px 12px; }
  .timer strong { font-size:1.45rem; }
  .navpill { padding:10px 10px; font-size:.78rem; }
}
</style>
