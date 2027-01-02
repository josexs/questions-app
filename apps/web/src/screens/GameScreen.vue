<script setup lang="ts">
import { formatCountdown, resultsTimerText, resultsNextText } from '../countdown';
import { canConfirmVote, voteCountsVisible, voteMark, votesLabel, selfVoteAllowed } from '../voting';
import OnboardingTips from '../components/OnboardingTips.vue';
import ResultsScreen from './ResultsScreen.vue';

defineProps<{ ui: any }>();
</script>

<template>
<!-- GAME -->
    <main v-if="ui.view === 'game' && ui.room && !ui.match" class="screen round">
      <div class="section-head narrow center compact-head">
        <h1 class="display small">Recuperando <span class="pink">la mesa…</span></h1>
        <p class="lede">Sincronizando el estado de la partida con el servidor.</p>
        <button class="cta ghost big full-mobile" @click="ui.leave.request">Volver al inicio</button>
      </div>
    </main>
    <main v-else-if="ui.view === 'game' && ui.room && ui.match" class="screen round">
      <div class="phase-top compact-top">
        <div class="phase-meta">
          <span class="pill">RONDA {{ ui.match.currentRoundIndex + 1 }}/{{ ui.match.config.rounds }}</span>
          <span class="pill mode-pill-sm">{{ ui.modeLabel }}</span>
          <span v-if="ui.match.status === 'finished'" class="pill">FINAL</span>
        </div>
        <div v-if="ui.phase === 'collecting_responses'" class="timer">
          <span class="timer-label">RESPONDE</span>
          <strong>{{ formatCountdown(ui.responseRemainingMs, ui.match.config.answerSeconds) }}</strong>
        </div>
        <div v-else-if="ui.phase === 'voting'" class="timer urgent">
          <span class="timer-label">VOTA</span>
          <strong>{{ formatCountdown(ui.voteRemainingMs, ui.match.config.voteSeconds) }}</strong>
        </div>
        <div v-else-if="ui.phase === 'results' && resultsTimerText(ui.resultsRemainingMs, ui.match.config.resultsSeconds) !== null" class="timer done">
          <span class="timer-label">{{ ui.isFinalRound ? 'FINAL' : 'SIGUIENTE' }}</span>
          <strong>{{ resultsTimerText(ui.resultsRemainingMs, ui.match.config.resultsSeconds) }}</strong>
        </div>
        <div v-else class="timer done"><span class="timer-label">FASE</span><strong>…</strong></div>
      </div>

      <OnboardingTips context="game" />

            <ResultsScreen v-if="ui.match?.status === 'finished'" :ui="ui" />
<!-- RESPOND -->
      <template v-else-if="ui.round && (ui.phase === 'collecting_responses' || ui.phase === 'responses_closed')">
        <div class="question-stage">
          <div v-if="ui.round.mutator" class="mutator-banner" :class="'mutator-' + ui.round.mutator" role="status" aria-live="polite">
            <span class="mutator-badge">🌀 MODO CAOS</span>
            <strong class="mutator-title">
              {{ ui.round.mutator === 'surprise_x2' ? 'Ronda sorpresa: puntos x2' : ui.round.mutator === 'double_vote' ? 'Voto doble: tu voto vale x2' : 'Solo texto libre' }}
            </strong>
            <p class="mutator-desc">
              {{ ui.round.mutator === 'surprise_x2' ? 'La respuesta ganadora se lleva el doble de puntos esta ronda.' : ui.round.mutator === 'double_vote' ? 'Esta ronda cada voto cuenta doble al cerrar la votación.' : 'Esta ronda no vale elegir carta: responde con tus palabras.' }}
            </p>
          </div>
          <div class="question-card">
            <span class="card-label">PREGUNTA</span>
            <p class="question-text">{{ ui.round.question.text }}</p>
            <div class="question-foot">
              <span v-if="ui.round.mutator === 'mandatory_free_text'">Escribe tu respuesta (solo texto libre esta ronda)</span>
              <span v-else-if="ui.round.allowFreeText">Elige una respuesta o escribe la tuya</span>
              <span v-else>Elige una respuesta</span>
              <span class="answers-count">{{ ui.round.submittedPlayerIds.length }}/{{ ui.round.eligiblePlayerIds.length }} listas</span>
            </div>
          </div>
        </div>
        <section v-if="!ui.iSubmitted" class="answer-area">
          <div class="area-head row-head">
            <div>
              <h2>Tu jugada</h2>
              <p v-if="ui.phase === 'responses_closed'">Cerrando respuestas… prepárate para votar.</p>
              <p v-else-if="ui.round.mutator === 'mandatory_free_text'">Caos ha hablado: esta ronda solo vale texto libre. Nadie sabrá cuál es tuya al votar.</p>
              <p v-else-if="ui.round.allowFreeText">Elige una de las respuestas o escribe la tuya. Nadie sabrá cuál es tuya al votar.</p>
              <p v-else>Elige una de las respuestas. Nadie sabrá cuál es tuya al votar.</p>
            </div>
            <span class="swipe-hint" aria-hidden="true">desliza →</span>
          </div>
          <div v-if="ui.round.mutator !== 'mandatory_free_text'" class="options">
            <button v-for="(opt, i) in ui.round.offeredAnswers" :key="opt.id" class="answer-card"
              :class="{ selected: ui.selectedAnswer === opt.id }"
              :disabled="ui.phase !== 'collecting_responses'"
              @click="ui.selectedAnswer = opt.id">
              <div class="card-top-row">
                <span class="card-label dark">RESPUESTA {{ i + 1 }}</span>
                <span v-if="ui.selectedAnswer === opt.id" class="pick-mark">ELEGIDA</span>
              </div>
              <p>{{ opt.text }}</p>
            </button>
          </div>
          <p v-if="ui.round.mutator !== 'mandatory_free_text' && ui.round.offeredAnswers.length === 0" class="muted-note">Esta pregunta no trae respuestas: usa texto libre o espera a la próxima ronda.</p>
          <div v-if="ui.round.allowFreeText || ui.round.mutator === 'mandatory_free_text'" class="free-text" :class="{ 'free-text-forced': ui.round.mutator === 'mandatory_free_text' }">
            <label class="field">
              <span>{{ ui.round.mutator === 'mandatory_free_text' ? 'Tu respuesta (obligatoria)' : 'O escribe la tuya' }}</span>
              <textarea v-model="ui.freeText" class="input textarea" maxlength="280" :placeholder="ui.round.mutator === 'mandatory_free_text' ? 'Esta ronda es solo texto libre. Suéltalo…' : 'Escribe algo ingenioso… o terrible.'" :disabled="ui.phase !== 'collecting_responses'" />
              <small class="char-count">{{ ui.freeText.trim().length }}/280</small>
            </label>
          </div>
        </section>
        <section v-else class="answer-area">
          <p class="sent-msg">✅ Respuesta enviada. Ahora finge tranquilidad. ({{ ui.round.submittedPlayerIds.length }}/{{ ui.round.eligiblePlayerIds.length }})</p>
        </section>
        <p v-if="ui.submissions.answer.status === 'unknown'" class="muted-note submit-note">
          No hemos podido confirmar si se ha registrado.
          <button class="link-btn" @click="ui.refreshMatch">Comprobar estado</button>
        </p>
        <div class="sticky-action">
          <div class="sticky-action-inner">
            <div class="sticky-summary">
              <span class="sticky-label">{{ ui.iSubmitted ? 'Enviada' : 'Tu elección' }}</span>
              <strong class="sticky-text">{{ ui.submissions.answer.status === 'sending' ? 'Enviando tu respuesta…' : ui.iSubmitted ? 'Esperando al resto…' : (ui.round.mutator === 'mandatory_free_text' ? (ui.freeText.trim() ? 'Texto libre listo' : 'Escribe tu respuesta') : (ui.selectedAnswer ? (ui.round.offeredAnswers.find((o: any) => o.id === ui.selectedAnswer)?.text ?? '') : ui.freeText.trim() ? 'Texto libre listo' : 'Toca una respuesta o escribe')) }}</strong>
            </div>
            <button v-if="!ui.iSubmitted" class="cta big action-btn" :disabled="!ui.canSubmit || ui.submissions.answer.status === 'sending'" @click="ui.sendAnswer">{{ ui.submissions.answer.status === 'sending' ? 'Enviando…' : ui.submissions.answer.status === 'unknown' ? 'Reintentar envío' : 'Enviar respuesta' }}</button>
          </div>
        </div>
      </template>

      <!-- VOTING -->
      <template v-else-if="ui.round && (ui.phase === 'voting' || ui.phase === 'votes_closed')">
        <div class="section-head narrow center compact-head">
          <h1 class="display small">¿Cuál merece <span class="pink">la gloria?</span></h1>
          <p v-if="ui.round && selfVoteAllowed(ui.activeVoterIds.length)" class="lede">Voto anónimo: nadie sabe quién escribió qué. Con 2 jugadores también puedes votar tu propia respuesta.</p>
          <p v-else class="lede">Voto anónimo: nadie sabe quién escribió qué. Tu propia respuesta será rechazada por el servidor.</p>
          <p v-if="ui.round.mutator === 'double_vote'" class="mutator-inline">🌀 Mutador Caos: <strong>tu voto vale x2</strong> esta ronda.</p>
          <p v-else-if="ui.round.mutator === 'surprise_x2'" class="mutator-inline">🌀 Mutador Caos: <strong>la respuesta ganadora vale x2 puntos</strong> esta ronda.</p>
        </div>
        <div class="pending-voters" aria-live="polite" data-testid="pending-voters">
          <template v-if="ui.pendingVotersList.length">
            <span class="pending-label">Faltan por votar</span>
            <ul class="pending-list">
              <li v-for="p in ui.pendingVotersList" :key="p.playerId" class="pending-chip" :class="{ offline: p.disconnected }">
                {{ p.alias }}<span v-if="p.disconnected" class="pending-offline"> · Desconectado</span>
              </li>
            </ul>
          </template>
          <p v-else class="pending-done">Todos han votado</p>
        </div>
        <div class="vote-grid">
          <button v-for="(ans, i) in ui.round.revealedAnswers" :key="ans.anonymousId" class="vote-card"
            :class="{ selected: ui.votedId === ans.anonymousId, mine: ui.myRevealedAnswerId === ans.anonymousId }"
            :disabled="ui.iVoted"
            @click="!ui.iVoted && (ui.votedId = ans.anonymousId)">
            <div class="vote-card-top">
              <span class="card-label dark">RESPUESTA {{ String.fromCharCode(65 + i) }}</span>
              <div class="vote-card-marks">
                <span v-if="ui.myRevealedAnswerId === ans.anonymousId" class="own-answer-mark">TU RESPUESTA</span>
                <span v-if="voteMark(ans.anonymousId, ui.votedId, ui.iVoted)" class="pick-mark" :class="{ pending: !ui.iVoted }">{{ voteMark(ans.anonymousId, ui.votedId, ui.iVoted) }}</span>
              </div>
            </div>
            <p>{{ ans.text }}</p>
            <div v-if="voteCountsVisible(ui.phase)" class="vote-card-foot"><span class="vote-count">{{ votesLabel(ui.round.voteCountsByAnonymousId[ans.anonymousId] ?? 0) }}</span></div>
          </button>
        </div>
        <p v-if="ui.round.revealedAnswers.length === 0" class="muted-note">Nadie respondió esta ronda. Pasamos a resultados…</p>
        <p v-else-if="!voteCountsVisible(ui.phase)" class="muted-note">Los votos se revelan al cerrar la votación.</p>
        <p v-if="ui.iSubmitted" class="muted-note">Tu respuesta está registrada.</p>
        <p v-if="ui.submissions.vote.status === 'unknown'" class="muted-note submit-note">
          No hemos podido confirmar si se ha registrado.
          <button class="link-btn" @click="ui.refreshMatch">Comprobar estado</button>
        </p>
        <div class="sticky-action">
          <div class="sticky-action-inner">
            <div class="sticky-summary">
              <span class="sticky-label"><strong>{{ ui.voteProgress.voted }}/{{ ui.voteProgress.total }}</strong> han votado</span>
              <strong class="sticky-text" :class="{ 'self-vote-warning': ui.isVotingOwnAnswer && !ui.iVoted }">{{ ui.submissions.vote.status === 'sending' ? 'Enviando tu voto…' : ui.iVoted ? 'Tu voto está registrado' : ui.isVotingOwnAnswer ? 'Te estás votando a ti mismo.' : ui.votedId ? 'Voto listo para confirmar' : 'Elige una respuesta' }}</strong>
            </div>
            <button v-if="!ui.iVoted" class="cta big action-btn" :disabled="!canConfirmVote(ui.votedId, ui.submissions.vote.status === 'sending', ui.iVoted)" @click="ui.sendVote">{{ ui.submissions.vote.status === 'sending' ? 'Votando…' : ui.submissions.vote.status === 'unknown' ? 'Reintentar voto' : ui.votedId ? 'Confirmar voto' : 'Elige una respuesta' }}</button>
          </div>
        </div>
      </template>

      <!-- RESULTS -->
      <template v-else-if="ui.round && ui.phase === 'results' && ui.round.result">
        <div class="winner-stage">
          <p class="eyebrow">La más votada · ronda {{ ui.match.currentRoundIndex + 1 }}</p>
          <h1 class="display winner-title" v-if="ui.roundWinners.length"><span class="acid">Punto para</span> {{ ui.joinNames(ui.roundWinners.map((w: any) => w.alias)) }}</h1>
          <h1 class="display winner-title" v-else><span class="acid">Nadie</span> se la lleva</h1>
          <div class="winner-card-wrap">
            <div class="confetti" aria-hidden="true">
              <span v-for="n in 12" :key="n" class="confetti-piece" :style="{ left: (n * 8) + '%', animationDelay: (n * 0.08) + 's', background: ['#D7FF5F', '#FF5CA8', '#7A5CFF', '#FFB020', '#4BE3C2'][n % 5] }"></span>
            </div>
            <div v-for="w in ui.winningTexts" :key="w.anonymousId" class="winner-card">
              <span class="card-label">RESPUESTA GANADORA · {{ votesLabel(w.votes) }}</span>
              <p>{{ w.text }}</p>
            </div>
          </div>
          <div class="winner-meta-row">
            <span v-for="w in ui.roundWinners" :key="w.playerId" class="points-badge">+{{ w.points }} · {{ w.alias }}<span v-if="w.you" class="you-tag"> (tú)</span></span>
          </div>
          <p v-if="ui.round.mutator === 'surprise_x2'" class="mutator-inline mutator-inline-result">🌀 Ronda sorpresa: esta ronda repartía puntos x2.</p>
          <p v-else-if="ui.round.mutator === 'double_vote'" class="mutator-inline mutator-inline-result">🌀 Voto doble: cada voto contó x2 en esta ronda.</p>
          <p v-else-if="ui.round.mutator === 'mandatory_free_text'" class="mutator-inline mutator-inline-result">🌀 Solo texto libre: esta ronda no admitía cartas.</p>
        </div>
        <div class="results-bottom">
          <div v-if="ui.showRating" class="panel rate-panel">
            <div class="panel-head">
              <h2>¿Te ha gustado esta pregunta?</h2>
              <span v-if="resultsTimerText(ui.resultsRemainingMs, ui.match.config.resultsSeconds) !== null" class="muted-note rate-countdown">{{ resultsTimerText(ui.resultsRemainingMs, ui.match.config.resultsSeconds) }}</span>
            </div>
            <p class="muted-note rate-hint">Puedes valorarla hasta que pase a la siguiente ronda.</p>
            <div class="rate-row">
              <button class="rate-btn" :class="{ picked: ui.myRating === 'up' }" :disabled="ui.ratingAction.status === 'sending'" @click="ui.sendRating('up')">👍 Me ha gustado</button>
              <button class="rate-btn" :class="{ picked: ui.myRating === 'down' }" :disabled="ui.ratingAction.status === 'sending'" @click="ui.sendRating('down')">👎 No me ha gustado</button>
            </div>
            <p v-if="ui.myRating" class="muted-note">Tu valoración: {{ ui.myRating === 'up' ? '👍' : '👎' }} — puedes cambiarla hasta la siguiente ronda.</p>
            <p v-if="ui.ratingAction.status === 'unknown'" class="muted-note submit-note">
              No hemos podido confirmar tu valoración.
              <button class="link-btn" @click="ui.queryMyRating">Comprobar valoración</button>
            </p>
          </div>
          <div class="panel leaderboard">
            <div class="panel-head"><h2>Clasificación</h2><span class="muted-note">Ronda {{ ui.match.currentRoundIndex + 1 }} de {{ ui.match.config.rounds }}</span></div>
            <div class="score-list">
              <div v-for="p in ui.leaderboard" :key="p.playerId" class="score-row" :class="{ top: p.position === 1, you: p.you }">
                <span class="rank">#{{ p.position }}</span>
                <div class="score-name-wrap">
                  <strong class="score-name">{{ p.alias }} <span v-if="p.you" class="you-tag">(tú)</span> <span v-if="p.tied" class="tie-badge">empate</span></strong>
                  <div class="score-bar-wrap"><div class="score-bar" :style="{ width: Math.max(8, p.score * 10) + '%' }"></div></div>
                </div>
                <span class="score-pts">{{ p.score }}</span>
              </div>
            </div>
          </div>
          <div v-if="ui.tally.length" class="panel tally-panel">
            <div class="panel-head"><h2>Recuento de votos</h2><span class="muted-note">{{ votesLabel(ui.tallyTotalVotes) }} en total</span></div>
            <div class="tally-list">
              <div v-for="row in ui.tally" :key="row.anonymousId" class="tally-row" :class="{ top: row.winner }">
                <span class="tally-letter">{{ row.letter }}</span>
                <div class="tally-body">
                  <p class="tally-text">{{ row.text }}</p>
                  <div class="tally-bar-wrap"><div class="tally-bar" :style="{ width: Math.max(4, row.share) + '%' }"></div></div>
                </div>
                <span class="tally-votes">{{ votesLabel(row.votes) }}</span>
              </div>
            </div>
            <p v-if="ui.tallyTotalVotes === 0" class="muted-note">Nadie votó esta ronda.</p>
          </div>
          <div class="panel next-panel">
            <p class="eyebrow">Siguiente</p>
            <h3>{{ ui.match.currentRoundIndex + 1 >= ui.match.config.rounds ? 'Final de la partida' : `Ronda ${ui.match.currentRoundIndex + 2} de ${ui.match.config.rounds}` }}</h3>
            <p class="muted-note">{{ resultsNextText(ui.resultsRemainingMs, ui.isFinalRound) }}</p>
          </div>
        </div>
      </template>
    </main>

    </template>
