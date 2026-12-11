<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { appConfig } from './config';
import { RoomSocket } from './ws';

type Player = { id: string; alias: string; isHost: boolean; connectionStatus: 'connected' | 'disconnected' | 'left' };
type Room = { code: string; status: string; hostPlayerId: string; players: Player[]; config: any };

const view = ref<'home' | 'create' | 'join' | 'lobby'>('home');
const loading = ref(false);
const error = ref<string | null>(null);
const room = ref<Room | null>(null);
const me = ref<{ playerId: string; roomCode: string; sessionToken: string; alias: string } | null>(null);
const form = reactive({ alias: '', code: '', maxPlayers: 10, rounds: 10, answerSeconds: 60, voteSeconds: 30 });
const socket = new RoomSocket();

function saveSession() { if (me.value) localStorage.setItem('party.session', JSON.stringify(me.value)); }
function loadSession() {
  try { const raw = localStorage.getItem('party.session'); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function clearSession() { localStorage.removeItem('party.session'); me.value = null; socket.setSession(null); }

function reqId() { return crypto.randomUUID(); }

socket.on((msg) => {
  if (msg.type === 'room.created' || msg.type === 'room.joined') {
    const s = msg.payload.session;
    me.value = { playerId: s.playerId, roomCode: s.roomCode, sessionToken: s.sessionToken, alias: form.alias || me.value?.alias || '' };
    room.value = msg.payload.room;
    socket.setSession({ roomCode: s.roomCode, sessionToken: s.sessionToken });
    saveSession();
    view.value = 'lobby';
    loading.value = false;
    error.value = null;
  }
  if (msg.type === 'room.state' || msg.type === 'room.player_joined' || msg.type === 'room.player_left' || msg.type === 'room.player_disconnected' || msg.type === 'room.player_reconnected' || msg.type === 'room.config_updated') {
    if (msg.payload?.room) room.value = msg.payload.room;
  }
  if (msg.type === 'room.error' || msg.type === 'server.error') {
    loading.value = false;
    error.value = msg.payload?.message ?? 'Error inesperado.';
    if (msg.payload?.code === 'SESSION_EXPIRED' || msg.payload?.code === 'INVALID_SESSION') {
      clearSession(); room.value = null; view.value = 'home';
    }
  }
});

async function ensureSocket() {
  try { await socket.connect(); } catch { /* reconnect logic handles */ }
}

onMounted(async () => {
  await ensureSocket();
  const saved = loadSession();
  if (saved?.roomCode && saved?.sessionToken) {
    me.value = saved;
    socket.setSession({ roomCode: saved.roomCode, sessionToken: saved.sessionToken });
    socket.send({ v: '1.0', type: 'room.reconnect', requestId: reqId(), payload: { roomCode: saved.roomCode, sessionToken: saved.sessionToken } });
  }
});

function createRoom() {
  error.value = null; loading.value = true;
  socket.send({ v: '1.0', type: 'room.create', requestId: reqId(), payload: { alias: form.alias, config: { maxPlayers: Number(form.maxPlayers), rounds: Number(form.rounds), answerSeconds: Number(form.answerSeconds), voteSeconds: Number(form.voteSeconds) } } });
}
function joinRoom() {
  error.value = null; loading.value = true;
  socket.send({ v: '1.0', type: 'room.join', requestId: reqId(), payload: { code: form.code.trim().toUpperCase(), alias: form.alias } });
}
function leaveRoom() {
  if (!me.value) return;
  socket.send({ v: '1.0', type: 'room.leave', requestId: reqId(), payload: { roomCode: me.value.roomCode, sessionToken: me.value.sessionToken } });
  clearSession(); room.value = null; view.value = 'home';
}
function copyCode() { if (room.value?.code) navigator.clipboard?.writeText(room.value.code); }
</script>

<template>
  <main class="page">
    <section class="card">
      <p class="eyebrow">MVP foundation</p>
      <h1>Party Card Game</h1>
      <p class="lead">Salas privadas en tiempo real. Entra con código y alias.</p>

      <p v-if="error" class="error">{{ error }}</p>

      <div v-if="view === 'home'" class="stack">
        <button class="btn primary" @click="view = 'create'">Crear sala</button>
        <button class="btn" @click="view = 'join'">Unirse a sala</button>
      </div>

      <form v-else-if="view === 'create'" class="stack" @submit.prevent="createRoom">
        <label>Alias <input v-model="form.alias" maxlength="20" required placeholder="Tu alias" /></label>
        <label>Máx. jugadores <input v-model.number="form.maxPlayers" type="number" min="3" max="10" /></label>
        <label>Rondas <input v-model.number="form.rounds" type="number" min="1" max="30" /></label>
        <label>Tiempo respuesta (s) <input v-model.number="form.answerSeconds" type="number" min="15" max="180" /></label>
        <label>Tiempo votación (s) <input v-model.number="form.voteSeconds" type="number" min="10" max="120" /></label>
        <button class="btn primary" :disabled="loading" type="submit">{{ loading ? 'Creando...' : 'Crear sala' }}</button>
        <button class="btn ghost" type="button" @click="view='home'">Volver</button>
      </form>

      <form v-else-if="view === 'join'" class="stack" @submit.prevent="joinRoom">
        <label>Código de sala <input v-model="form.code" maxlength="10" required placeholder="ABC123" /></label>
        <label>Alias <input v-model="form.alias" maxlength="20" required placeholder="Tu alias" /></label>
        <button class="btn primary" :disabled="loading" type="submit">{{ loading ? 'Entrando...' : 'Entrar' }}</button>
        <button class="btn ghost" type="button" @click="view='home'">Volver</button>
      </form>

      <div v-else-if="view === 'lobby' && room" class="stack">
        <div class="room-code">
          <span>Código: <strong>{{ room.code }}</strong></span>
          <button class="btn small" type="button" @click="copyCode">Copiar</button>
        </div>
        <p class="meta">Estado: {{ room.status }} · Jugadores: {{ room.players.length }}/{{ room.config.maxPlayers }}</p>
        <ul class="players">
          <li v-for="p in room.players" :key="p.id">
            <span>{{ p.alias }} <small v-if="p.isHost">(anfitrión)</small> <small v-if="p.id === me?.playerId">(tú)</small></span>
            <span class="badge" :class="p.connectionStatus">{{ p.connectionStatus === 'connected' ? 'conectado' : 'desconectado' }}</span>
          </li>
        </ul>
        <div class="config">
          <p><strong>Config:</strong> {{ room.config.rounds }} rondas · {{ room.config.answerSeconds }}s respuesta · {{ room.config.voteSeconds }}s voto · modo {{ room.config.mode }}</p>
        </div>
        <p class="meta">Esperando a que el anfitrión inicie la partida (disponible en una fase posterior).</p>
        <button class="btn danger" type="button" @click="leaveRoom">Salir de la sala</button>
      </div>

      <p class="meta foot">WS: {{ appConfig.wsUrl }}</p>
    </section>
  </main>
</template>

<style scoped>
.page{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:radial-gradient(circle at top,#374151 0%,#111827 55%)}
.card{width:100%;max-width:560px;background:rgba(17,24,39,.95);border:1px solid #374151;border-radius:20px;padding:24px;box-shadow:0 10px 30px rgba(0,0,0,.25)}
.eyebrow{margin:0 0 8px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#9ca3af}
h1{margin:0;font-size:2rem;line-height:1.1}
.lead{margin:12px 0 20px;color:#d1d5db}
.stack{display:flex;flex-direction:column;gap:12px}
label{display:flex;flex-direction:column;gap:6px;font-size:14px;color:#d1d5db}
input{min-height:48px;border-radius:10px;border:1px solid #4b5563;background:#111827;color:#f9fafb;padding:10px 12px;font:inherit}
.btn{min-height:48px;border:0;border-radius:12px;padding:12px 16px;background:#374151;color:#f9fafb;font:inherit;font-weight:700;cursor:pointer}
.btn.primary{background:#f59e0b;color:#111827}
.btn.ghost{background:transparent;border:1px solid #4b5563}
.btn.danger{background:#7f1d1d}
.btn.small{min-height:36px;padding:6px 10px;width:auto}
.btn:disabled{opacity:.7}
.error{background:#7f1d1d;color:#fecaca;padding:10px 12px;border-radius:10px;margin:0 0 12px}
.room-code{display:flex;align-items:center;justify-content:space-between;gap:12px;background:#1f2937;padding:12px;border-radius:10px}
.players{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.players li{display:flex;justify-content:space-between;gap:12px;padding:10px 12px;background:#1f2937;border-radius:10px}
.badge{font-size:12px;padding:4px 8px;border-radius:999px;background:#374151}
.badge.connected{background:#065f46;color:#d1fae5}
.badge.disconnected{background:#7c2d12;color:#ffedd5}
.meta{color:#9ca3af;font-size:13px;margin:0}
.config{background:#1f2937;padding:12px;border-radius:10px}
.foot{margin-top:16px;font-size:11px;word-break:break-all}
@media (min-width:768px){.card{padding:32px}h1{font-size:2.5rem}}
</style>
