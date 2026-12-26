<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { appConfig } from './config';
import { RoomSocket } from './ws';
import { fetchHealth } from './health';
import {
  FAILED_MESSAGE,
  HEALTH_TIMEOUT_MS,
  OFFLINE_ACTION_MESSAGE,
  WAKING_MESSAGE,
  bootDiagnosticCode,
  bootFailureMessage,
  createBackendBoot,
  decideEntryAction,
  decideGameResume,
  reconnectResync,
  reconcileBootPhaseOnStatus,
  settlePendingEntry,
} from './connection';
import StudioAdmin from './admin/StudioAdmin.vue';
import BrandLogo from './components/BrandLogo.vue';
import {
  JOIN_TIMEOUT_MESSAGE,
  JOIN_TIMEOUT_MS,
  MATCH_FINISHED_NOTICE,
  RESTORE_TRANSPORT_WAIT_MS,
  canShowMatchNotice,
  classifyEntrySuccess,
  classifyRoomError,
  createPendingRestore,
  createSessionRequestLog,
  deadRoomEntryOutcome,
  decideErrorResponse,
  isCreateError,
  isRestoreDetached,
  isSessionCleanupCode,
  isStaleTransportError,
  inviteCodeBeforeLeavingAdmin,
  markRestoreSent,
  parseInviteCodeHash,
  restoreDeadlineMs,
  retryRestoreAction,
  ROOM_EXPIRED_NOTICE,
  rotateSessionGeneration,
  setRestoreDetached,
  shouldAutoRestartRestore,
  shouldPreserveDraftOnEntry,
  shouldResendRestore,
  staleRestoreNotice,
  terminalRoomAction,
  trackSessionRequest,
  type PendingRestore,
} from './entry-flow';
import { formatCountdown, resultsNextText, resultsTimerText } from './countdown';
import { ClockSync } from './server-clock';
import { LivenessWatchdog } from './liveness';
import { changedFields, draftFromConfig } from './lobby-config';
import { errorText } from './errors';
import { navigationKey } from './navigation';
import { createOnceResources } from './once-resources';
import { activeEligibleIds, activeVoteProgress, canConfirmVote, pendingVoters, selfVoteAllowed, voteCountsVisible, voteMark, votesLabel } from './voting';
import { answerSubmissionMessage, createSubmissionTimers, idleSubmissions, resetSubmissions, submissionDisconnected, submissionExpired, submissionError, submissionRequestId, submissionSent, submissionStateReceived, voteSubmissionMessage, type SubmissionOutcome, type SubmissionState } from './action-state';
import { attemptHostAction, hostActionDisconnected, hostActionError, hostActionExpired, hostActionStateReceived, hostRequestId, idleHostAction, resetHostAction, type HostActionKind, type HostActionState, type HostOutcome } from './host-action-state';
import { attemptRatingAction, idleRatingAction, idleRatingQuery, ratingActionConfirmed, ratingActionDisconnected, ratingActionError, ratingActionExpired, ratingQueryInvalidated, ratingQueryReceived, ratingQueryRequestId, ratingQueryStarted, ratingRequestId, resetRatingAction, type RatingActionState, type RatingOutcome, type RatingQueryState } from './rating-action-state';
import { createActionTimers } from './action-timers';
import { useLeaveConfirmation } from './leave-confirmation';
import { ratingScopeKey, shouldShowRating, type RatingValue } from './ratings';
import { championTitle, championRows, featuredRounds, rankByScore, roundHasTie, standingRows, tallyRows, winnerRows } from './results';
import { inviteLink } from './invite';
import { bindAdminZoomLock, zoomLockAction } from './zoom-lock';
import {
  REPLACED_CLOSE_CODE,
  TAB_CHANNEL_NAME,
  TabCoordinator,
  initialTabState,
  tabConflictText,
  tabIdFromSessionStorage,
  type TabMessage,
} from './tab-session';

type ConnectionStatus = 'connected' | 'disconnected' | 'left';
type RoomPlayer = { id: string; alias: string; isHost: boolean; connectionStatus: ConnectionStatus; adultAccepted?: boolean };
type RoomConfig = { maxPlayers: number; rounds: number; handSize: number; answerSeconds: number; voteSeconds: number; resultsSeconds: number; mode: 'familiar' | 'adult' | 'chaos'; adultHostConfirmed: boolean };
type Room = { code: string; status: string; hostPlayerId: string; players: RoomPlayer[]; config: RoomConfig };

type MatchPhase = 'collecting_responses' | 'responses_closed' | 'voting' | 'votes_closed' | 'results';
type MatchPlayer = { playerId: string; alias: string; seat: number; connected: boolean; active: boolean };
type RevealedAnswer = { anonymousId: string; text: string; kind: 'card' | 'free_text' };
type RoundResult = {
  winningAnonymousIds: string[]; winnerPlayerIds: string[]; pointsByPlayerId: Record<string, number>;
  votesByAnonymousAnswerId: Record<string, number>; scoresAfterRound: Record<string, number>;
};
type OfferedAnswer = { id: string; text: string };
type PublicRound = {
  roundIndex: number;
  question: { id: string; text: string; responseFormat: 'cards' | 'free_text' | 'hybrid' };
  /** Conjunto elegible de la unidad activa: idéntico para todos, sin autores. */
  offeredAnswers: OfferedAnswer[];
  /** Si la unidad admite respuesta libre además de elegir carta. */
  allowFreeText: boolean;
  phase: MatchPhase;
  responseDeadlineAtMs: number;
  voteDeadlineAtMs: number | null;
  resultsDeadlineAtMs: number | null;
  eligiblePlayerIds: string[];
  submittedPlayerIds: string[];
  revealedAnswers: RevealedAnswer[];
  voteCountsByAnonymousId: Record<string, number>;
  votedPlayerIds: string[];
  result: RoundResult | null;
};
type PublicMatch = {
  id: string; roomId: string; status: 'pending' | 'in_progress' | 'finished';
  config: { rounds: number; handSize: number; answerSeconds: number; voteSeconds: number; resultsSeconds: number; mode: 'familiar' | 'adult' | 'chaos' };
  players: MatchPlayer[]; scoresByPlayerId: Record<string, number>;
  currentRoundIndex: number; round: PublicRound | null;
  summary: MatchSummary | null;
};
type MatchSummary = {
  rounds: Array<{ roundIndex: number; questionText: string; winningAnswers: Array<{ anonymousId: string; text: string; votes: number }> }>;
  standings: Array<{ playerId: string; alias: string; score: number; position: number }>;
};

const view = ref<'home' | 'create' | 'join' | 'lobby' | 'game' | 'admin'>('home');
/** Documento legal abierto en el pie (null = cerrado). */
const legalDoc = ref<null | 'privacy' | 'terms' | 'contact' | 'adult'>(null);
const legalTitle = computed(() => ({
  privacy: 'Privacidad',
  terms: 'Términos de uso',
  contact: 'Contacto',
  adult: 'Modo +18',
} as const)[legalDoc.value ?? 'privacy']);

function goHome() {
  const fromAdmin = view.value === 'admin';
  error.value = null;
  dropPendingCreate();
  view.value = 'home';
  // En administración no hay listener hashchange: si el hash es una invitación
  // (#/join/CODE) hay que aplicarla antes de reescribirlo, o se perdería.
  applyInviteCode(inviteCodeBeforeLeavingAdmin(fromAdmin, window.location.hash));
  window.location.hash = '#/';
  // Volver del Studio reanuda el juego: si el socket nunca llegó a abrirse
  // (entrada directa en #/admin) o se cayó mientras tanto, se reconecta aquí
  // sin exigir una recarga. En el resto de vistas el arranque ya está hecho.
  if (fromAdmin) void resumeGameSession();
}
function goCreate() {
  error.value = null;
  view.value = 'create';
}
/** Portada: cada tarjeta de modo abre la creación con ese modo ya elegido. */
function goCreateMode(mode: 'familiar' | 'adult' | 'chaos') {
  createMode.value = mode;
  goCreate();
}
/**
 * Demo en solitario: entrada `#/demo` del arranque (mock local, sin sala).
 * Se recarga porque el entry se decide al montar la app.
 */
function goDemo() {
  window.location.hash = '#/demo';
  window.location.reload();
}
const loading = ref(false);
const actionLoading = ref(false);
const error = ref<string | null>(null);
const notice = ref<string | null>(null);
/** Aviso discreto de una entrada rechazada, visible para el anfitrión. */
const joinNotice = ref<string | null>(null);
let joinNoticeTimer: number | null = null;
const connected = ref(false);
// Boot phase for cold starts (Render Free sleeps): 'connecting' is quiet,
// 'waking' shows the non-blocking notice, 'failed' offers a retry. After
// 'ready', later drops keep using the existing `connected` warn banner.
const bootPhase = ref<'connecting' | 'waking' | 'ready' | 'failed'>('connecting');
// Intención de crear/unirse pulsada mientras el backend despertaba: se
// ejecuta una sola vez cuando hay transporte, nunca se reenvía sola.
const pendingEntry = ref<'create' | 'join' | null>(null);
const room = ref<Room | null>(null);
const me = ref<{ playerId: string; roomCode: string; sessionToken: string; alias: string } | null>(null);
const match = ref<PublicMatch | null>(null);
const lastRoundIndex = ref(-1);
const selectedAnswer = ref<string | null>(null);
const votedId = ref<string | null>(null);
// Estado explícito de los envíos de respuesta y voto (action-state.ts).
// Un requestId local identifica cada intento: callbacks o timeouts viejos
// nunca modifican uno posterior. La confirmación siempre viene del servidor.
const submissions = ref<SubmissionState>(idleSubmissions());
/** Límite de espera de interfaz (3 s); no cancela la operación del servidor. */
const submissionTimers = createSubmissionTimers({
  timeoutMs: 3000,
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => window.clearTimeout(id),
  onExpire: (kind, requestId) => applySubmission(submissionExpired(submissions.value, kind, requestId)),
});
// Acciones de anfitrión (iniciar/revancha) y valoración: máquinas propias,
// con namespace de requestId y timeout identificado por intento.
const hostAction = ref<HostActionState>(idleHostAction());
const ratingAction = ref<RatingActionState>(idleRatingAction());
// Solo la última consulta my_rating enviada puede aceptarse.
const ratingQuery = ref<RatingQueryState>(idleRatingQuery());
const hostTimers = createActionTimers<'host'>({
  timeoutMs: 3000,
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => window.clearTimeout(id),
  onExpire: (_kind, requestId) => applyHost(hostActionExpired(hostAction.value, requestId)),
});
const ratingTimers = createActionTimers<'rating'>({
  timeoutMs: 3000,
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => window.clearTimeout(id),
  onExpire: (_kind, requestId) => applyRating(ratingActionExpired(ratingAction.value, requestId)),
});
// Valoración editorial de la pregunta (👍/👎): nunca agregados, solo la propia.
const myRating = ref<RatingValue | null>(null);
const ratingLoading = ref(false);
const ratingScope = ref<string | null>(null);
const freeText = ref('');
const showAnswerForm = ref(false);
const joinAdultAccepted = ref(false);
const joinFromInvite = ref(false);
const inviteRoomMode = ref<'familiar' | 'adult' | 'chaos' | null>(null);
const createAdultConfirmed = ref(false);
const createMode = ref<'familiar' | 'adult' | 'chaos'>('familiar');
const deckInfo = ref<Array<{ mode: string; questions: number; answers: number }>>([]);
const now = ref(Date.now());
// Reloj del servidor: única fuente temporal de las cuentas atrás.
const socket = new RoomSocket();
// Liveness del transporte: un ping sin respuesta descarta el socket (posible
// medio-abierto) y reconecta; la sesión guardada no se toca.
const liveness = new LivenessWatchdog({
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => window.clearTimeout(id),
  onDead: () => socket.drop(),
});
const clockSync = new ClockSync({
  send: (message) => {
    const sent = socket.send(message);
    if (sent) liveness.expectResponse();
    return sent;
  },
  now: () => Date.now(),
  mono: () => performance.now(),
  requestId: () => reqId(),
});
let clockPingTimer: number | null = null;

// Arranque del backend: primero despierta Render por HTTP (/health, sin caché)
// con reintentos acotados; solo entonces abre el WebSocket. Single-flight para
// que varios caminos de entrada compartan una única secuencia de sondeo.
const backendBoot = createBackendBoot({
  probe: (remainingMs) => fetchHealth(appConfig.apiUrl, Math.min(HEALTH_TIMEOUT_MS, remainingMs)),
  connect: () => socket.connect(),
  onPhase: (p) => { if (bootPhase.value === 'connecting') bootPhase.value = p; },
});

const form = reactive({ alias: '', code: '', maxPlayers: 10, rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30 });
// Arranque del juego idempotente: el mismo ciclo sirve para la entrada normal y
// para el regreso del Content Studio, sin duplicar reloj ni listener.
const gameResources = createOnceResources(window);
let resumingGame = false;

// Entry flow: background session restore + blocking room join. The saved
// session is only a *candidate* until the server confirms it; `me` is never
// assigned optimistically. `ignoredEntryRequestIds` drops late answers to
// joins/restores the user already cancelled or that already timed out.
const restoringSession = ref(false);
/** Sesión guardada pendiente de que el usuario decida reanudarla o descartarla. */
const restoreOffer = ref<{ roomCode: string; alias: string } | null>(null);
/** Ya se intentó restaurar al menos una vez (permite reintentar al recuperar transporte). */
let restoreAttempted = false;
const pendingRestoreRequestId = ref<string | null>(null);
const pendingJoinRequestId = ref<string | null>(null);
const ignoredEntryRequestIds = new Set<string>();
let joinTimer: number | null = null;
let restoreTimer: number | null = null;
// Restauración de sesión: un único intento lógico con un único requestId.
// El primer envío puede perderse estando offline (cold start): se reintenta
// UNA vez al recuperar transporte. Nunca se reenvían acciones de usuario
// (room.create / room.join no son idempotentes).
let pendingRestore: PendingRestore | null = null;
let pendingRestoreSessionData: { roomCode: string; sessionToken: string } | null = null;
let pendingRestoreResend = false;
// Re-vinculación del socket tras una caída en mitad de partida (me ya
// confirmado). Usa su propio requestId y nunca pisa una restauración de boot.
const pendingRebindRequestId = ref<string | null>(null);
// Respuestas de éxito ya aplicadas: un duplicado tardío no debe reprocesarse
// (resucitaría sesiones tras abandonar la sala o duplicaría entradas).
const consumedEntryResponseIds = new Set<string>();
// room.create has no blocking view, but without a timeout a lost response
// would leave "Creando sala…" spinning forever. Mirror the join flow.
const pendingCreateRequestId = ref<string | null>(null);
let createTimer: number | null = null;
// Generación de sesión + requestIds enviados con credenciales: permite saber
// si una respuesta pertenece a una sesión anterior (p. ej. el room.leave que
// se envía justo antes de limpiar la sesión local).
const sessionRequestLog = createSessionRequestLog();
// Coordinación entre pestañas: localStorage comparte una única sesión por
// origen. Web Locks arbitra quién es propietaria; el canal avisa y permite
// el takeover. Sin APIs, el cierre 4001 evita el bucle de reconexión.
const tabState = ref(initialTabState());
const tabConflictAlias = ref<string | null>(null);
const tabConflictDismissed = ref(false);
const tabId = tabIdFromSessionStorage(sessionStorage, () => crypto.randomUUID());
const tabCoordinator = new TabCoordinator({
  tabId,
  locks: typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : null,
  channel: typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(TAB_CHANNEL_NAME) : null,
  onState: (state) => { tabState.value = state; },
  onMessage: (message) => handleTabMessage(message),
});
const showTabConflict = computed(() =>
  !tabConflictDismissed.value && (tabState.value.role === 'conflict' || tabState.value.replaced),
);

function clearJoinTimer() {
  if (joinTimer !== null) { window.clearTimeout(joinTimer); joinTimer = null; }
}
function clearRestoreTimer() {
  if (restoreTimer !== null) { window.clearTimeout(restoreTimer); restoreTimer = null; }
}
function clearPendingRestore() {
  restoringSession.value = false;
  pendingRestoreRequestId.value = null;
  pendingRestore = null;
  pendingRestoreSessionData = null;
  pendingRestoreResend = false;
  clearRestoreTimer();
}
/**
 * La acción explícita del usuario (join/create) prevalece sobre la
 * restauración automática de boot: invalida el intento para que su respuesta
 * tardía no pueda arrebatar la sala recién confirmada.
 */
function cancelPendingRestoreForEntry() {
  if (restoringSession.value && pendingRestoreRequestId.value) {
    ignoredEntryRequestIds.add(pendingRestoreRequestId.value);
  }
  clearPendingRestore();
  restoreOffer.value = null;
  restoreAttempted = false;
}
function armRestoreTimeout(requestId: string) {
  clearRestoreTimer();
  // Ventana según el estado real del intento: corta tras un envío efectivo,
  // amplia (transporte) si aún no se pudo enviar por cold start.
  const pr = pendingRestore && pendingRestore.requestId === requestId ? pendingRestore : null;
  const waitMs = pr
    ? Math.max(0, restoreDeadlineMs(pr) - Date.now())
    : RESTORE_TRANSPORT_WAIT_MS;
  restoreTimer = window.setTimeout(() => {
    if (restoringSession.value && pendingRestoreRequestId.value === requestId && !me.value) {
      // Sin veredicto del servidor: el problema es el transporte, no la
      // sesión. La sesión guardada se CONSERVA para reintentar (recarga,
      // reintento manual o próxima reconexión); solo se descarta ante
      // respuesta explícita de sesión inválida. No se fuerza navegación:
      // el usuario puede estar componiendo otra vista.
      ignoredEntryRequestIds.add(requestId);
      clearPendingRestore();
      loading.value = false; actionLoading.value = false;
      error.value = JOIN_TIMEOUT_MESSAGE;
    }
  }, waitMs);
}
function retryPendingRestoreOnce() {
  if (!shouldResendRestore({
    resendArmed: pendingRestoreResend,
    restoring: restoringSession.value,
    requestId: pendingRestoreRequestId.value,
    hasSession: pendingRestoreSessionData !== null,
    connected: socket.connected,
  })) return;
  const rid = pendingRestoreRequestId.value as string;
  const sent = socket.send({
    v: '1.0',
    type: 'room.reconnect',
    requestId: rid,
    payload: { ...pendingRestoreSessionData as { roomCode: string; sessionToken: string } },
  });
  if (sent) {
    pendingRestoreResend = false;
    if (pendingRestore && pendingRestore.requestId === rid) markRestoreSent(pendingRestore, Date.now());
    // Mensaje efectivamente enviado: ventana acotada para no quedar bloqueado.
    armRestoreTimeout(rid);
  }
}
function rebindSessionAfterReconnect() {
  // Re-vincula el socket al caer y volver en mitad de partida. No interfiere
  // con una restauración de boot en curso (esa la lleva retryPendingRestoreOnce).
  if (restoringSession.value || !me.value || !socket.connected) return;
  const rid = reqId();
  if (pendingRebindRequestId.value) ignoredEntryRequestIds.add(pendingRebindRequestId.value);
  pendingRebindRequestId.value = rid;
  const sent = sendSessionRequest({
    v: '1.0',
    type: 'room.reconnect',
    requestId: rid,
    payload: { roomCode: me.value.roomCode, sessionToken: me.value.sessionToken },
  });
  if (!sent) {
    // Carrera con la comprobación de conexión: se limpia y el próximo
    // onStatus(true) lo reintenta con un intento nuevo (el anterior queda
    // en ignorados para que su respuesta tardía no pise nada).
    ignoredEntryRequestIds.add(rid);
    pendingRebindRequestId.value = null;
  }
}
function clearCreateTimer() {
  if (createTimer !== null) { window.clearTimeout(createTimer); createTimer = null; }
}
function dropPendingCreate() {
  // Late answers to a superseded create must never yank the user elsewhere.
  if (pendingCreateRequestId.value) ignoredEntryRequestIds.add(pendingCreateRequestId.value);
  pendingCreateRequestId.value = null;
  clearCreateTimer();
}

function saveSession() { if (me.value) { localStorage.setItem('party.session', JSON.stringify(me.value)); setRestoreDetached(sessionStorage, false); restoreAttempted = false; } }
function loadSession() {
  try { const raw = localStorage.getItem('party.session'); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function clearSession() {
  // Cualquier respuesta pendiente de la sesión cerrada deja de ser atribuible.
  rotateSessionGeneration(sessionRequestLog);
  // Solo la pestaña propietaria toca la sesión compartida: una pestaña en
  // conflicto no puede revocar ni borrar la de la pestaña activa.
  if (tabCoordinator.holdsOwnership()) {
    localStorage.removeItem('party.session');
    tabCoordinator.announceSessionCleared();
    tabCoordinator.release();
  }
  me.value = null;
}
function reqId() { return crypto.randomUUID(); }
/** Envía un comando con credenciales registrando su requestId bajo la sesión vigente. */
function sendSessionRequest<T extends { requestId: string }>(message: T): boolean {
  trackSessionRequest(sessionRequestLog, message.requestId);
  return socket.send(message);
}

// --- Coordinación entre pestañas ---

/** Intenta ser propietaria de la sesión compartida antes de abrir/usar el socket. */
async function claimTabForSession(): Promise<boolean> {
  const state = await tabCoordinator.claim();
  tabState.value = state;
  if (state.role !== 'conflict') return true;
  tabConflictAlias.value = loadSession()?.alias ?? me.value?.alias ?? null;
  tabConflictDismissed.value = false;
  return false;
}

/** Reanuda la sesión guardada en esta pestaña tras obtener la propiedad. */
async function resumeAfterTakeover() {
  tabConflictDismissed.value = true;
  await ensureSocket();
  if (socket.connected) startRestoreFromSaved();
}

/** «Usar esta pestaña»: takeover explícito y unidireccional. */
async function useThisTab() {
  await tabCoordinator.requestTakeover();
  if (!tabCoordinator.holdsOwnership()) tabCoordinator.assumeOwnership();
  tabState.value = tabCoordinator.tabState;
  await resumeAfterTakeover();
}


/** Sala terminal (expired/finished) sin partida viva en pantalla. */
function handleTerminalRoom(status: string) {
  const outcome = deadRoomEntryOutcome({
    view: view.value,
    notice: notice.value,
    noticeText: status === 'expired' ? ROOM_EXPIRED_NOTICE : MATCH_FINISHED_NOTICE,
  });
  // Idempotente: la primera limpieza deja `me` a null y los broadcasts
  // repetidos se descartan al principio del handler.
  clearSession();
  room.value = null; match.value = null;
  loading.value = false; error.value = null;
  resetSubmissionActions();
  resetHostFeedback();
  resetRatingFeedback(null);
  view.value = outcome.view;
  notice.value = outcome.notice;
}

function handleTabMessage(message: TabMessage) {
  if (message.type === 'takeover-request' || message.type === 'owner-claimed') {
    // Otra pestaña toma el control: esta deja de reconectar y vuelve al inicio.
    cancelPendingSessionWork();
    socket.close();
    me.value = null; room.value = null; match.value = null;
    tabConflictAlias.value = tabConflictAlias.value ?? loadSession()?.alias ?? null;
    tabConflictDismissed.value = false;
    view.value = 'home';
    return;
  }
  if (message.type === 'session-cleared') {
    // La propietaria cerró la sesión: solo estado en memoria, jamás localStorage.
    me.value = null; room.value = null; match.value = null; view.value = 'home';
    return;
  }
  if (message.type === 'owner-released' && !tabCoordinator.holdsOwnership()) {
    void resumeAfterTakeover();
  }
}

socket.onClose((code) => {
  if (code !== REPLACED_CLOSE_CODE) return;
  // Otra pestaña o dispositivo tomó la conexión: invalida lo pendiente de esta
  // antes de limpiar, para que una respuesta tardía no la recupere por detrás.
  cancelPendingSessionWork();
  tabCoordinator.markReplaced();
  tabState.value = tabCoordinator.tabState;
  tabConflictAlias.value = loadSession()?.alias ?? me.value?.alias ?? null;
  tabConflictDismissed.value = false;
  me.value = null; room.value = null; match.value = null;
  view.value = 'home';
});
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '—';
  if (names.length === 2) return `${names[0]} y ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}
function flashNotice(msg: string) { notice.value = msg; setTimeout(() => { notice.value = null; }, 4000); }
function flashJoinNotice(msg: string) {
  joinNotice.value = msg;
  if (joinNoticeTimer !== null) window.clearTimeout(joinNoticeTimer);
  joinNoticeTimer = window.setTimeout(() => { joinNotice.value = null; joinNoticeTimer = null; }, 5000);
}

// Enlace de invitación `#/join/CODIGO`: pre-rellena el código para que el
// invitado solo tenga que escribir su alias y unirse. Nunca hay auto-join
// (el alias es obligatorio). Se aplica al arrancar y si el hash cambia con
// la app ya abierta.
async function fetchInviteRoomMode(code: string): Promise<void> {
  inviteRoomMode.value = null;
  try {
    const res = await fetch(`${appConfig.apiUrl}/rooms/${encodeURIComponent(code)}/preview`, { cache: 'no-store' });
    if (!res.ok) return;
    const body = await res.json() as { mode?: string };
    if (body.mode === 'familiar' || body.mode === 'adult' || body.mode === 'chaos') inviteRoomMode.value = body.mode;
  } catch {
    // Sin preview: el servidor sigue siendo la barrera real.
  }
}

function applyInviteCode(code: string | null): boolean {
  if (!code) return false;
  form.code = code;
  joinFromInvite.value = true;
  inviteRoomMode.value = null;
  void fetchInviteRoomMode(code);
  if (window.location.hash !== '#/') window.location.hash = '#/';
  flashNotice(`Código ${code} detectado. Escribe tu alias y únete a la partida.`);
  return true;
}
function applyInviteHash(): boolean {
  return applyInviteCode(parseInviteCodeHash(window.location.hash));
}

const isHost = computed(() => !!room.value && !!me.value && room.value.hostPlayerId === me.value.playerId);
const connectedPlayers = computed(() => room.value?.players.filter((p) => p.connectionStatus === 'connected') ?? []);
const deckForMode = computed(() => deckInfo.value.find((d) => d.mode === createMode.value) ?? null);
const maxRounds = computed(() => {
  const questions = deckForMode.value?.questions ?? 30;
  return Math.max(1, Math.min(15, questions));
});
function requestDeckInfo() {
  socket.send({ v: '1.0', type: 'match.deck_info', payload: {} });
}
const modeLabel = computed(() => ({ familiar: 'Familiar', adult: 'Adulto +18', chaos: 'Caos' } as const)[room.value?.config.mode ?? 'familiar']);

// Edición de configuración en el lobby (solo anfitrión). El servidor es la
// única autoridad: se edita un borrador y se envían únicamente los campos que
// difieren (changedFields). Ante un rechazo, el borrador se restaura desde
// la sala confirmada; los no anfitriones solo ven valores del servidor.
const editingConfig = ref(false);
const savingConfig = ref(false);
const pendingConfigRequestId = ref<string | null>(null);
const configDraft = reactive<RoomConfig>({
  maxPlayers: 10, rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30,
  resultsSeconds: 8, mode: 'familiar', adultHostConfirmed: false,
});
const deckForDraftMode = computed(() => deckInfo.value.find((d) => d.mode === configDraft.mode) ?? null);
const draftMaxRounds = computed(() => {
  const questions = deckForDraftMode.value?.questions ?? 30;
  return Math.max(1, Math.min(15, questions));
});
function startEditConfig() {
  if (!room.value || !isHost.value) return;
  Object.assign(configDraft, draftFromConfig(room.value.config));
  editingConfig.value = true;
  error.value = null;
  requestDeckInfo();
}
function cancelEditConfig() {
  editingConfig.value = false;
  if (room.value) Object.assign(configDraft, draftFromConfig(room.value.config));
}
function setDraftMode(mode: RoomConfig['mode']) {
  configDraft.mode = mode;
  if (mode !== 'adult') configDraft.adultHostConfirmed = false;
}
function saveConfig() {
  if (!me.value || !room.value || savingConfig.value) return;
  const changes = changedFields(configDraft, room.value.config);
  if (!changes) { editingConfig.value = false; return; }
  const rid = reqId();
  pendingConfigRequestId.value = rid;
  savingConfig.value = true;
  error.value = null;
  sendSessionRequest({ v: '1.0', type: 'room.update_config', requestId: rid, payload: { roomCode: me.value.roomCode, sessionToken: me.value.sessionToken, config: changes } });
}
const round = computed(() => match.value?.round ?? null);
const phase = computed(() => round.value?.phase ?? null);
// El widget de valoración solo existe tras el reveal y en partida en curso.
const showRating = computed(() => shouldShowRating(
  round.value ? { roundIndex: round.value.roundIndex, question: round.value.question, revealedAnswers: round.value.revealedAnswers } : null,
  match.value?.status ?? null,
));
const aliasById = computed(() => {
  const map = new Map<string, string>();
  for (const p of match.value?.players ?? []) map.set(p.playerId, p.alias);
  return map;
});
const leaderboard = computed(() => {
  const scores = match.value?.scoresByPlayerId ?? {};
  const rows = Object.entries(scores)
    .map(([playerId, score]) => ({ playerId, alias: aliasById.value.get(playerId) ?? '?', score, you: playerId === me.value?.playerId }))
    .sort((a, b) => b.score - a.score || a.alias.localeCompare(b.alias));
  return rankByScore(rows);
});
const matchWinners = computed(() => {
  if (!leaderboard.value.length) return [];
  const top = leaderboard.value[0]!.score;
  return leaderboard.value.filter((e) => e.score === top);
});
// Pantalla final: todo sale del resumen del servidor (sin recalcular nada).
const finalStandings = computed(() =>
  match.value?.summary ? standingRows(match.value.summary, me.value?.playerId ?? null) : [],
);
const finalChampions = computed(() => championRows(finalStandings.value));
const finalTitle = computed(() => championTitle(finalStandings.value));
const finalRounds = computed(() => (match.value?.summary ? featuredRounds(match.value.summary) : []));
const roundWinners = computed(() => {
  const result = round.value?.result;
  if (!result) return [];
  return winnerRows(result.winnerPlayerIds, aliasById.value, result.pointsByPlayerId, me.value?.playerId ?? null);
});
const winningTexts = computed(() => {
  const result = round.value?.result;
  if (!result || !round.value) return [];
  return result.winningAnonymousIds.map((aid) => {
    const ans = round.value!.revealedAnswers.find((a) => a.anonymousId === aid);
    return { anonymousId: aid, text: ans?.text ?? '—', votes: result.votesByAnonymousAnswerId[aid] ?? 0 };
  });
});
// Recuento agregado y anónimo de la ronda para resultados: solo datos ya
// públicos (respuestas reveladas y recuentos), nunca votantes ni destinos.
const tally = computed(() => tallyRows(
  round.value?.revealedAnswers ?? [],
  round.value?.voteCountsByAnonymousId ?? {},
  round.value?.result?.winningAnonymousIds ?? [],
));
const tallyTotalVotes = computed(() => tally.value.reduce((sum, row) => sum + row.votes, 0));
const iSubmitted = computed(() => !!me.value && (round.value?.submittedPlayerIds.includes(me.value.playerId) ?? false));
const iVoted = computed(() => !!me.value && (round.value?.votedPlayerIds.includes(me.value.playerId) ?? false));
// El servidor decide con elegibles que siguen activos; la sala es la fuente
// de quién sigue presente (los desconectados en gracia sí cuentan).
const activeVoterIds = computed(() => activeEligibleIds(round.value?.eligiblePlayerIds ?? [], room.value?.players ?? []));
const voteProgress = computed(() => activeVoteProgress(round.value?.votedPlayerIds ?? [], activeVoterIds.value));
// Misma información pública para todos: quién falta por votar (participación),
// nunca a quién votó. Un desconectado en gracia sigue pendiente si no votó.
const pendingVotersList = computed(() => pendingVoters(activeVoterIds.value, round.value?.votedPlayerIds ?? [], room.value?.players ?? []));
const canSubmit = computed(() => {
  if (!round.value || phase.value !== 'collecting_responses' || iSubmitted.value) return false;
  // La unidad siempre ofrece elegir carta; el texto libre es opcional.
  if (!round.value.allowFreeText) return selectedAnswer.value !== null;
  return selectedAnswer.value !== null || freeText.value.trim().length > 0;
});
const responseRemainingMs = computed(() => {
  if (!round.value || phase.value !== 'collecting_responses') return null;
  return clockSync.remaining(round.value.responseDeadlineAtMs, now.value);
});
const voteRemainingMs = computed(() => {
  if (!round.value || phase.value !== 'voting') return null;
  return clockSync.remaining(round.value.voteDeadlineAtMs, now.value);
});
const resultsRemainingMs = computed(() => {
  if (!round.value || phase.value !== 'results') return null;
  return clockSync.remaining(round.value.resultsDeadlineAtMs, now.value);
});
const isFinalRound = computed(() => !!match.value && match.value.currentRoundIndex + 1 >= match.value.config.rounds);

function enterGameView() {
  selectedAnswer.value = null; votedId.value = null; freeText.value = ''; showAnswerForm.value = false;
  view.value = 'game';
}
function refreshMatch() {
  if (!me.value) return;
  sendSessionRequest({ v: '1.0', type: 'match.get_state', requestId: reqId(), payload: { roomCode: me.value.roomCode, sessionToken: me.value.sessionToken } });
}

socket.onStatus((online) => {
  connected.value = online;
  if (!online) {
    // Sin transporte no hay respuesta pendiente que esperar.
    liveness.cancel();
    // Lo enviado sin veredicto queda sin confirmar: no se reenvía solo.
    applySubmission(submissionDisconnected(submissions.value));
    applyHost(hostActionDisconnected(hostAction.value));
    applyRating(ratingActionDisconnected(ratingAction.value));
    ratingQuery.value = ratingQueryInvalidated();
    submissionTimers.clear();
    hostTimers.clear();
    ratingTimers.clear();
  }
  if (online) {
    // La conexión real (WS OPEN) es la fuente de verdad: reconcilia el boot
    // incluso si el arranque acotado ya había fallado.
    bootPhase.value = reconcileBootPhaseOnStatus(bootPhase.value, true);
    clockSync.ping();
    if (isStaleTransportError(error.value)) error.value = null;
    // Reintenta una sola vez el restore enviado al vacío durante el cold start,
    // o re-vincula la sesión en mitad de partida. Nunca ambas a la vez.
    retryPendingRestoreOnce();
    rebindSessionAfterReconnect();
    // Misma ronda tras reconectar: recupera la valoración propia del servidor.
    if (showRating.value) queryMyRating();
    // Tras un timeout de transporte la sesión se conserva: relanza la
    // restauración en el siguiente transporte útil (sin recarga).
    if (restoreAttempted && shouldAutoRestartRestore({
      online: true,
      view: view.value,
      hasSavedSession: (() => { try { const s = loadSession(); return !!(s?.roomCode && s?.sessionToken); } catch { return false; } })(),
      hasSession: me.value !== null,
      restoring: restoringSession.value,
      joinPending: pendingJoinRequestId.value !== null,
      createPending: pendingCreateRequestId.value !== null,
    })) startRestoreFromSaved();
  }
  // Re-sync de lecturas idempotentes según la vista. Nunca reenvía acciones.
  const resync = reconnectResync(view.value, online, me.value !== null);
  if (resync.deckInfo) requestDeckInfo();
  if (resync.matchState) refreshMatch();
});

socket.on((msg) => {
  // Cualquier mensaje demuestra que el transporte sigue vivo.
  liveness.received();
  if (clockSync.handleMessage(msg)) return;
  if (msg.type === 'room.created' || msg.type === 'room.joined') {
    const incomingRequestId = (msg as { requestId?: unknown }).requestId;
    // Clasifica por requestId: ignorados/consumidos, entrada en curso,
    // restauración vigente o respuesta tardía de un intento anterior.
    const successKind = classifyEntrySuccess({
      incomingRequestId,
      ignored: ignoredEntryRequestIds,
      consumed: consumedEntryResponseIds,
      pendingJoinRequestId: pendingJoinRequestId.value,
      pendingCreateRequestId: pendingCreateRequestId.value,
      restoring: restoringSession.value,
      restoreRequestId: pendingRestoreRequestId.value,
      pendingRebindRequestId: pendingRebindRequestId.value,
    });
    if (successKind === 'ignored' || successKind === 'late') return;
    if (successKind === 'restore' && (pendingJoinRequestId.value || pendingCreateRequestId.value)) {
      // La entrada explícita en curso prevalece: no liquidarla ni usurparla.
      // Se completará con su propia respuesta; el restore sigue pendiente.
      return;
    }
    // Re-vinculación de mitad de partida (sesión ya confirmada, sin restore
    // de boot): el éxito actualiza datos sin borrar el borrador local.
    const preserveDraft =
      successKind === 'restore' && shouldPreserveDraftOnEntry(me.value !== null, restoringSession.value);
    // Entry confirmed by the server: it owns `me`. Drop any pending entry state.
    clearJoinTimer();
    pendingJoinRequestId.value = null;
    clearCreateTimer();
    pendingCreateRequestId.value = null;
    if (successKind === 'entry' && restoringSession.value && pendingRestoreRequestId.value) {
      // La entrada explícita invalida la restauración automática en vuelo.
      ignoredEntryRequestIds.add(pendingRestoreRequestId.value);
    }
    clearPendingRestore();
    if (typeof incomingRequestId === 'string' && incomingRequestId === pendingRebindRequestId.value) {
      pendingRebindRequestId.value = null;
    }
    if (typeof incomingRequestId === 'string') consumedEntryResponseIds.add(incomingRequestId);
    const s = msg.payload.session;
    const incomingRoom = msg.payload.room as Room;
    // A stored session may point to a room whose match already finished (or
    // expired) while the tab was closed. Never pull the user into a dead room
    // on entry: drop the stale session and stay on home with an explanation.
    // Live rooms (waiting / in_progress) still restore as before.
    if (incomingRoom.status === 'expired') {
      // La vista se captura ANTES de cambiarla: una restauración tardía no debe
      // sacar al usuario del Content Studio ni mostrarle el aviso de la mesa.
      const outcome = deadRoomEntryOutcome({ view: view.value, notice: notice.value });
      clearSession(); room.value = null; match.value = null;
      loading.value = false; error.value = null;
      view.value = outcome.view;
      notice.value = outcome.notice;
      return;
    }
    // Sesión confirmada (nueva entrada o re-vinculación): lo enviado antes
    // pertenece a la generación anterior y ya no puede alterar esta sesión.
    rotateSessionGeneration(sessionRequestLog);
    if (successKind === 'restore') clockSync.ping();
    tabConflictDismissed.value = true;
    me.value = { playerId: s.playerId, roomCode: s.roomCode, sessionToken: s.sessionToken, alias: form.alias || (msg.payload.room as Room).players.find((p) => p.id === s.playerId)?.alias || me.value?.alias || '' };
    room.value = msg.payload.room;
    saveSession();
    loading.value = false; error.value = null;
    if (preserveDraft) {
      // Re-vinculación de mitad de partida: actualiza datos y resincroniza
      // sin borrar el borrador local ni forzar la vista.
      if ((msg.payload.room.status === 'in_progress' || msg.payload.room.status === 'finished') && view.value === 'lobby') enterGameView();
      refreshMatch();
      clockSync.ping();
      return;
    }
    match.value = null; selectedAnswer.value = null; votedId.value = null;
    if (msg.payload.room.status === 'in_progress' || msg.payload.room.status === 'finished') { enterGameView(); refreshMatch(); }
    else view.value = 'lobby';
    return;
  }
  if (msg.type === 'room.state' || msg.type === 'room.player_joined' || msg.type === 'room.player_left' ||
      msg.type === 'room.player_disconnected' || msg.type === 'room.player_reconnected' || msg.type === 'room.config_updated') {
    // No session (e.g. stale one just dropped): ignore background updates for old rooms.
    if (!me.value) return;
    if (msg.type === 'room.config_updated' && typeof (msg as { requestId?: unknown }).requestId === 'string' &&
        (msg as { requestId?: string }).requestId === pendingConfigRequestId.value) {
      pendingConfigRequestId.value = null;
      savingConfig.value = false;
      editingConfig.value = false;
      flashNotice('Configuración actualizada.');
    }
    if (msg.payload?.room) {
      const wasStatus = room.value?.status;
      const nextRoom = msg.payload.room as Room;
      // Broadcast de otra sala (callback obsoleto): no toca la sesión actual.
      if (nextRoom.code !== me.value.roomCode) return;
      const terminal = terminalRoomAction({
        view: view.value,
        roomStatus: nextRoom.status,
        matchStatus: match.value?.status ?? null,
        currentRoomCode: me.value.roomCode,
        incomingRoomCode: nextRoom.code,
      });
      room.value = nextRoom;
      // ACK directo de start/rematch (lleva requestId) o reconciliación por
      // estado de sala: solo lo autoritativo confirma la operación.
      const ackRequestId = typeof (msg as { requestId?: unknown }).requestId === 'string'
        ? ((msg as { requestId?: string }).requestId as string)
        : null;
      applyHost(hostActionStateReceived(hostAction.value, {
        requestId: ackRequestId,
        roomStatus: nextRoom.status,
        matchStatus: match.value?.status ?? null,
      }));
      if (terminal === 'notice-and-home') { handleTerminalRoom(nextRoom.status); return; }
      if (terminal === 'keep-match') return;
      if (nextRoom.status === 'in_progress' && wasStatus !== 'in_progress' && me.value) {
        enterGameView(); refreshMatch();
      }
      if (nextRoom.status === 'in_progress' && view.value === 'lobby' && me.value) {
        enterGameView(); refreshMatch();
      }
    }
    return;
  }
  if (msg.type === 'room.join_rejected') {
    if (!room.value || msg.payload?.roomCode !== room.value.code) return;
    const code = typeof msg.payload?.code === 'string' ? msg.payload.code : null;
    const message = typeof msg.payload?.message === 'string' ? msg.payload.message : '';
    flashJoinNotice(`Entrada rechazada: ${errorText(code, message)}`);
    return;
  }
  if (msg.type === 'match.state') {
    if (!me.value) return;
    if (msg.payload?.room) room.value = msg.payload.room;
    match.value = msg.payload.match ?? null;
    // Match broadcasts update data only. They must not override explicit navigation
    // (e.g. the player choosing Inicio while the server keeps broadcasting state).
    // Enter the game automatically only while transitioning from the lobby.
    if (match.value && view.value === 'lobby') enterGameView();
    // New round started: reset local selections (roundIndex est estable por ronda).
    if (match.value?.round && match.value.round.roundIndex !== lastRoundIndex.value) {
      lastRoundIndex.value = match.value.round.roundIndex;
      selectedAnswer.value = null; votedId.value = null; freeText.value = '';
      resetSubmissionActions();
      // Nueva pregunta: olvida la valoración local y recupera la propia.
      myRating.value = null;
      ratingScope.value = ratingScopeKey(match.value.round);
      resetRatingFeedback(match.value.round.question.id);
      queryMyRating();
    }
    // La confirmación de respuesta/voto siempre sale del estado del servidor.
    syncSubmissionActions();
    // Una partida en curso también resuelve una acción de anfitrión pendiente.
    applyHost(hostActionStateReceived(hostAction.value, {
      roomStatus: room.value?.status ?? null,
      matchStatus: match.value?.status ?? null,
    }));
    return;
  }
  if (msg.type === 'match.hand') {
    // Legado (Fase G): siempre vacío; las opciones viajan en match.state.
    return;
  }
  if (msg.type === 'match.deck_info') {
    if (Array.isArray(msg.payload?.decks)) deckInfo.value = msg.payload.decks;
    return;
  }
  if (msg.type === 'match.rating_confirmed') {
    // Solo aplica a la pregunta visible y al intento vigente: respuestas
    // tardías de otra ronda o de un intento anterior se ignoran.
    const qid = typeof msg.payload?.questionCardId === 'string' ? msg.payload.questionCardId : null;
    const val = msg.payload?.value === 'up' || msg.payload?.value === 'down' ? msg.payload.value : null;
    const rid = typeof (msg as { requestId?: unknown }).requestId === 'string'
      ? ((msg as { requestId?: string }).requestId as string)
      : null;
    applyRating(ratingActionConfirmed(ratingAction.value, { requestId: rid, questionCardId: qid, value: val }, round.value?.question.id ?? null));
    return;
  }
  if (msg.type === 'match.my_rating') {
    const qid = typeof msg.payload?.questionCardId === 'string' ? msg.payload.questionCardId : null;
    const val = msg.payload?.value === 'up' || msg.payload?.value === 'down' ? msg.payload.value : null;
    const rid = typeof (msg as { requestId?: unknown }).requestId === 'string'
      ? ((msg as { requestId?: string }).requestId as string)
      : null;
    // Solo la respuesta de la consulta vigente; una antigua no toca nada.
    const result = ratingQueryReceived(ratingQuery.value, ratingAction.value, { requestId: rid, questionCardId: qid, value: val }, round.value?.question.id ?? null);
    if (!result.accepted) return;
    ratingQuery.value = idleRatingQuery();
    ratingAction.value = result.action;
    if (result.confirmedValue) myRating.value = result.confirmedValue;
    if (result.cleared) myRating.value = null;
    if (round.value && qid === round.value.question.id) {
      ratingScope.value = ratingScopeKey(round.value);
    }
    return;
  }
  if (msg.type === 'room.error' || msg.type === 'server.error') {
    const code = typeof msg.payload?.code === 'string' ? msg.payload.code : null;
    const errRequestId =
      typeof (msg as { requestId?: unknown }).requestId === 'string'
        ? ((msg as { requestId?: string }).requestId as string)
        : typeof msg.payload?.requestId === 'string'
          ? (msg.payload.requestId as string)
          : null;
    // La decisión sobre la sesión se toma ANTES de clasificar o tocar estado
    // visible: una respuesta tardía no modifica error/loading/actionLoading,
    // room, match ni me, y no puede borrar una sesión posterior.
    if (decideErrorResponse({
      log: sessionRequestLog,
      requestId: errRequestId,
      code,
      ignored: ignoredEntryRequestIds,
      consumed: consumedEntryResponseIds,
      pendingRestoreRequestId: pendingRestoreRequestId.value,
      pendingRebindRequestId: pendingRebindRequestId.value,
      pendingJoinRequestId: pendingJoinRequestId.value,
      pendingCreateRequestId: pendingCreateRequestId.value,
    }) === 'ignore') {
      // Solo se descarta el intento interno que originó la respuesta.
      if (errRequestId === pendingRebindRequestId.value) pendingRebindRequestId.value = null;
      return;
    }
    const outcome = classifyRoomError({
      restoring: restoringSession.value,
      restoreRequestId: pendingRestoreRequestId.value,
      pendingJoinRequestId: pendingJoinRequestId.value,
      ignored: ignoredEntryRequestIds,
      view: view.value,
      code,
      requestId: errRequestId,
    });
    if (outcome.kind === 'ignore-late') return;
    // Un error dirigido a la re-vinculación de mitad de partida no toca la
    // sesión: se limpia el intento y se muestra el error genérico.
    if (typeof errRequestId === 'string' && errRequestId === pendingRebindRequestId.value) {
      pendingRebindRequestId.value = null;
    }
    if (outcome.kind === 'restore-stale') {
      // Dead saved session on boot: quiet cleanup, neutral notice, no red banner.
      clearPendingRestore();
      clearSession(); room.value = null; match.value = null;
      loading.value = false; error.value = null; view.value = 'home';
      notice.value = staleRestoreNotice(code);
      return;
    }
    if (outcome.kind === 'restore-failed') {
      clearPendingRestore();
      loading.value = false; actionLoading.value = false;
      error.value = errorText(code, msg.payload?.message);
      view.value = 'home';
      return;
    }
    if (outcome.kind === 'join-failed') {
      // Leave "Entrando..." immediately. Never touch a valid session here:
      // the failed join never created one (`me` is only set on success).
      clearJoinTimer();
      pendingJoinRequestId.value = null;
      loading.value = false; actionLoading.value = false;
      error.value = errorText(code, msg.payload?.message);
      view.value = 'home';
      return;
    }
    if (isCreateError({
      requestId: errRequestId,
      pendingCreateRequestId: pendingCreateRequestId.value,
      pendingJoinRequestId: pendingJoinRequestId.value,
      restoring: restoringSession.value,
      view: view.value,
      loading: loading.value,
    })) {
      // La petición ya respondió: cancela el timeout para que no sustituya
      // el error real por uno de transporte 10 s después.
      clearCreateTimer();
      pendingCreateRequestId.value = null;
    }
    const serverMessage = typeof msg.payload?.message === 'string' ? msg.payload.message : errorText(code, msg.payload?.message);
    if (!(code && isSessionCleanupCode(code))) {
      // Un error de un intento anterior se descarta; uno vigente se resuelve
      // con el estado autoritativo antes de pintar nada.
      const hostResult = hostActionError(hostAction.value, errRequestId, serverMessage, room.value?.status ?? null);
      if (hostResult.kind === 'current') { applyHost(hostResult.outcome); return; }
      if (hostResult.kind === 'stale') return;
      const ratingResult = ratingActionError(ratingAction.value, errRequestId, serverMessage);
      if (ratingResult.kind === 'current') { applyRating(ratingResult.outcome); return; }
      if (ratingResult.kind === 'stale') return;
    }
    // Error de un envío pendiente: no se pinta aún. El estado del servidor
    // decide si era un rechazo real o un duplicado ya registrado.
    if (reconcileSubmissionError(errRequestId, code, serverMessage)) return;
    loading.value = false; actionLoading.value = false;
    if (typeof errRequestId === 'string' && errRequestId === pendingConfigRequestId.value) {
      // Rechazo del servidor al guardar configuración: recuperar el estado
      // confirmado por el servidor en lugar de mostrar valores locales.
      pendingConfigRequestId.value = null;
      savingConfig.value = false;
      if (room.value) Object.assign(configDraft, draftFromConfig(room.value.config));
    }
    error.value = errorText(code, msg.payload?.message);
    if (isSessionCleanupCode(code)) {
      clearPendingRestore();
      pendingRebindRequestId.value = null;
      clearSession(); room.value = null; match.value = null; view.value = 'home';
    }
  }
});

const bootErrorCode = ref<string | null>(null);
let bootAutoRetryTimer: number | null = null;
let bootAttempts = 0;
let bootStartedAt = 0;
const BOOT_AUTO_RETRY_MS = [3000, 5000, 8000, 13000, 20000];

function clearBootAutoRetry() {
  if (bootAutoRetryTimer !== null) { clearTimeout(bootAutoRetryTimer); bootAutoRetryTimer = null; }
}

function scheduleBootAutoRetry() {
  clearBootAutoRetry();
  if (bootAttempts >= 10) return; // tras varios intentos, queda el botón manual
  const delay = BOOT_AUTO_RETRY_MS[Math.min(bootAttempts - 1, BOOT_AUTO_RETRY_MS.length - 1)] ?? 20000;
  bootAutoRetryTimer = window.setTimeout(() => {
    bootAutoRetryTimer = null;
    if (socket.connected || bootPhase.value === 'connecting' || bootPhase.value === 'waking') return;
    void ensureSocket().then(afterBootReady);
  }, delay);
}

function afterBootReady() {
  let hasSavedSession = false;
  try {
    const saved = loadSession();
    hasSavedSession = !!(saved?.roomCode && saved?.sessionToken);
  } catch { /* almacenamiento no disponible */ }
  const action = retryRestoreAction({
    connected: socket.connected,
    detached: isRestoreDetached(sessionStorage),
    authorized: restoreAttempted,
    pendingEntry: pendingJoinRequestId.value !== null || pendingCreateRequestId.value !== null,
    hasSavedSession,
  });
  if (action === 'restore') startRestoreFromSaved();
  else if (action === 'offer') offerRestoreFromSaved();
}

async function ensureSocket() {
  // Bounded boot with visible phases: an HTTP /health probe (with backoff)
  // wakes a suspended Render instance, and only after it answers is the
  // WebSocket opened. On failure it auto-retries with backoff (no manual loop).
  if (socket.connected) {
    bootPhase.value = 'ready';
    connected.value = true;
    bootErrorCode.value = null;
    bootAttempts = 0; bootStartedAt = 0;
    clearBootAutoRetry();
    return;
  }
  clearBootAutoRetry();
  bootAttempts += 1;
  if (bootStartedAt === 0) bootStartedAt = Date.now();
  bootPhase.value = 'connecting';
  try {
    await backendBoot.boot();
    bootPhase.value = 'ready';
    connected.value = true;
    bootErrorCode.value = null;
    bootAttempts = 0; bootStartedAt = 0;
    clearBootAutoRetry();
  } catch {
    bootPhase.value = 'failed';
    connected.value = false;
    bootErrorCode.value = bootDiagnosticCode(bootAttempts, Date.now() - bootStartedAt);
    scheduleBootAutoRetry();
  }
}

function retryConnection() {
  if (bootPhase.value === 'connecting' || bootPhase.value === 'waking') return;
  error.value = null;
  bootErrorCode.value = null;
  clearBootAutoRetry();
  void ensureSocket().then(afterBootReady);
}

/**
 * Ofrece reanudar la sesión guardada en lugar de restaurarla en silencio.
 * Devuelve true si hay algo que ofrecer.
 */
function offerRestoreFromSaved(): boolean {
  if (view.value === 'admin') return false;
  if (me.value || restoringSession.value) return false;
  if (pendingJoinRequestId.value || pendingCreateRequestId.value) return false;
  if (tabState.value.role !== 'owner') return false;
  if (isRestoreDetached(sessionStorage)) return false;
  const saved = loadSession();
  if (!saved?.roomCode || !saved?.sessionToken) return false;
  restoreOffer.value = { roomCode: saved.roomCode, alias: saved.alias || '?' };
  return true;
}

async function resumeOfferedSession() {
  restoreOffer.value = null;
  if (!socket.connected) await ensureSocket();
  if (socket.connected) startRestoreFromSaved();
}

function discardOfferedSession() {
  restoreOffer.value = null;
  restoreAttempted = false;
  // Esta pestaña ya no quiere la sesión guardada: no se borra la de otras.
  setRestoreDetached(sessionStorage, true);
  clearSession();
  room.value = null; match.value = null;
  view.value = 'home';
}

/**
 * Invalida intentos de sesión en vuelo de esta pestaña. Se usa al perder la
 * conexión frente a otra pestaña/dispositivo: una respuesta tardía de restore o
 * rebind no debe recuperar la sesión por detrás de la conexión nueva.
 */
function cancelPendingSessionWork() {
  if (pendingRestoreRequestId.value) ignoredEntryRequestIds.add(pendingRestoreRequestId.value);
  if (pendingRebindRequestId.value) ignoredEntryRequestIds.add(pendingRebindRequestId.value);
  clearPendingRestore();
  pendingRebindRequestId.value = null;
  restoreOffer.value = null;
  restoreAttempted = false;
  rotateSessionGeneration(sessionRequestLog);
}

/**
 * «Entrar como otro»: esta pestaña deja de usar la sesión guardada y vuelve al
 * inicio. No revoca ni cierra la sesión de la otra pestaña: solo se desvincula
 * aquí (la marca `party.detached` es de sessionStorage, por pestaña).
 */
function enterAsAnotherIdentity() {
  setRestoreDetached(sessionStorage, true);
  restoreOffer.value = null;
  restoreAttempted = false;
  socket.close();
  me.value = null; room.value = null; match.value = null;
  tabConflictDismissed.value = true;
  view.value = 'home';
}

function startRestoreFromSaved(): boolean {
  restoreOffer.value = null;
  restoreAttempted = true;
  // Mientras el usuario sigue en Content Studio no se restaura nada: la
  // conexión puede terminar de establecerse allí y no debe cambiar su vista.
  if (view.value === 'admin') return false;
  const saved = loadSession();
  if (!saved?.roomCode || !saved?.sessionToken) return false;
  // Candidate only: `me` stays null until the server confirms the session.
  // Una entrada explícita en curso (join/create) prevalece: no interferir.
  if (me.value || restoringSession.value) return false;
  if (pendingJoinRequestId.value || pendingCreateRequestId.value) return false;
  if (tabState.value.role !== 'owner') return false;
  restoringSession.value = true;
  const rid = reqId();
  pendingRestoreRequestId.value = rid;
  pendingRestoreSessionData = { roomCode: saved.roomCode, sessionToken: saved.sessionToken };
  pendingRestore = createPendingRestore(rid, Date.now());
  const sent = socket.send({ v: '1.0', type: 'room.reconnect', requestId: rid, payload: { ...pendingRestoreSessionData } });
  // Si el primer envío se pierde por estar offline, se reintenta una sola vez
  // al recuperar transporte con el MISMO requestId (sin duplicar acciones).
  if (sent && pendingRestore) markRestoreSent(pendingRestore, Date.now());
  pendingRestoreResend = !sent;
  // El intento sigue vivo (o rearmado): el aviso de timeout previo queda obsoleto.
  if (error.value === JOIN_TIMEOUT_MESSAGE) error.value = null;
  armRestoreTimeout(rid);
  return true;
}

async function resumeGameSession() {
  // Idempotente: seguro en cada regreso del Content Studio y en la entrada normal.
  applyInviteHash();
  gameResources.ensureClock(() => {
    now.value = Date.now();
    // Un salto del reloj de pared invalida las muestras: pedir una nueva.
    if (clockSync.checkClock(now.value, performance.now())) clockSync.ping();
  });
  gameResources.ensureHashListener(applyInviteHash);
  const action = decideGameResume({
    view: view.value,
    socketConnected: socket.connected,
    resuming: resumingGame,
  });
  if (action === 'skip' || action === 'wait') return;
  // Con sesión guardada, solo la propietaria abre el socket: si otra pestaña
  // tiene la sesión, se muestra el aviso sin reconectar (no hay expulsión).
  const saved = loadSession();
  if (saved?.roomCode && saved?.sessionToken && !(await claimTabForSession())) return;
  if (action === 'restore') { offerRestoreFromSaved(); return; }
  // Una sola orquestación de arranque: backendBoot es single-flight y
  // connect() también, así que dos entradas en paralelo no duplican sondeos.
  resumingGame = true;
  try {
    await ensureSocket();
  } finally {
    resumingGame = false;
  }
  if (socket.connected) offerRestoreFromSaved();
}

onMounted(async () => {
  clockPingTimer = window.setInterval(() => clockSync.ping(), 25_000);
  // Aceptar también la ruta /admin (además del hash #/admin): los
  // despliegues estáticos y el dev server sirven index.html aquí.
  if (window.location.pathname.replace(/\/+$/, '').endsWith('/admin')) {
    window.location.hash = '#/admin';
  }
  if (window.location.hash === '#/admin') {
    // El Studio es HTTP-only: se mantiene sin abrir WebSocket. Al volver,
    // goHome() reanuda el juego con resumeGameSession().
    view.value = 'admin';
    return;
  }
  await resumeGameSession();
});
onUnmounted(() => {
  if (clockPingTimer !== null) { window.clearInterval(clockPingTimer); clockPingTimer = null; }
  releaseZoomLock?.();
  releaseZoomLock = null;
  gameResources.dispose();
  clearJoinTimer();
  clearRestoreTimer();
  clearCreateTimer();
});

// Keep the create form within what the units can actually offer. The server
// re-validates at start with a clear error, but the UI must not offer
// configurations that cannot start.
watch([createMode, () => form.maxPlayers], () => {
  requestDeckInfo();
  if (form.rounds > maxRounds.value) form.rounds = maxRounds.value;
});
watch(view, (v) => { if (v === 'create') requestDeckInfo(); });
watch([() => configDraft.mode, () => configDraft.maxPlayers], () => {
  requestDeckInfo();
  if (configDraft.rounds > draftMaxRounds.value) configDraft.rounds = draftMaxRounds.value;
});

// Navegación real (vista, fase o ronda): vuelve arriba tras actualizar el DOM.
// Un room.state de la misma pantalla produce la misma clave y no mueve nada;
// seleccionar respuestas o escribir tampoco cambia la clave.
watch(
  () => navigationKey(view.value, phase.value, match.value?.currentRoundIndex),
  () => window.scrollTo(0, 0),
  { flush: 'post' },
);

// El bloqueo de pellizco sigue a la navegación: se registra sobre `document`
// (toda la superficie del Admin: cabecera, botón de volver, panel y forms) y se
// libera por completo al salir, para que el juego conserve su zoom manual.
let releaseZoomLock: (() => void) | null = null;
watch(view, (v) => {
  const action = zoomLockAction(v, releaseZoomLock !== null);
  if (action === 'lock') releaseZoomLock = bindAdminZoomLock(document);
  else if (action === 'unlock') { releaseZoomLock?.(); releaseZoomLock = null; }
}, { immediate: true });

async function createRoom() {
  if (!form.alias.trim() || loading.value) return;
  // Si el backend aún despierta, la intención queda pendiente y se ejecuta
  // sola una vez cuando haya transporte (nunca se reenvía tras enviarla).
  if (bootPhase.value !== 'ready' || !connected.value) {
    pendingEntry.value = 'create';
    error.value = null;
    return;
  }
  // Single gate: offline → message (never send into the void), busy →
  // silent ignore (room.create is not idempotent: no auto-retry, no queue).
  const gate = decideEntryAction(socket.connected, loading.value);
  if (!gate.ok) {
    if (!gate.silent) error.value = gate.message;
    return;
  }
  if (createMode.value === 'adult' && !createAdultConfirmed.value) {
    error.value = 'Confirma que la partida es para mayores de 18.';
    return;
  }
  // Exclusividad de sesión entre pestañas antes de gastar un requestId.
  if (!(await claimTabForSession())) return;
  // Clamp to what the units can actually offer (server re-validates with a clear error).
  if (form.rounds > maxRounds.value) form.rounds = maxRounds.value;
  error.value = null; loading.value = true;
  const rid = reqId();
  pendingCreateRequestId.value = rid;
  clearCreateTimer();
  // No response (server down, timeout): never leave "Creando sala…" stuck.
  createTimer = window.setTimeout(() => {
    if (pendingCreateRequestId.value === rid && !me.value) {
      dropPendingCreate();
      loading.value = false;
      error.value = JOIN_TIMEOUT_MESSAGE;
    }
  }, JOIN_TIMEOUT_MS);
  cancelPendingRestoreForEntry();
  const sent = socket.send({
    v: '1.0', type: 'room.create', requestId: rid,
    payload: {
      alias: form.alias,
      config: {
        maxPlayers: Number(form.maxPlayers), rounds: Number(form.rounds),
        // Legado (Fase G): el motor ignora handSize; se conserva por compatibilidad.
        handSize: 7,
        answerSeconds: Number(form.answerSeconds), voteSeconds: Number(form.voteSeconds),
        mode: createMode.value, adultHostConfirmed: createMode.value === 'adult' ? true : false,
      },
    },
  });
  if (!sent) {
    // Lost the race between the gate and the send: drop, no loading stuck.
    dropPendingCreate();
    loading.value = false;
    error.value = OFFLINE_ACTION_MESSAGE;
  }
}
async function joinRoom() {
  if (!form.code.trim() || !form.alias.trim() || loading.value) return;
  if (bootPhase.value !== 'ready' || !connected.value) {
    pendingEntry.value = 'join';
    error.value = null;
    return;
  }
  // Same gate as create: offline → message before switching views, busy →
  // silent ignore. room.join is not idempotent either: no auto-retry.
  const gate = decideEntryAction(socket.connected, loading.value);
  if (!gate.ok) {
    if (!gate.silent) error.value = gate.message;
    return;
  }
  if (!form.code.trim() || !form.alias.trim()) return;
  if (!(await claimTabForSession())) return;
  error.value = null; loading.value = true; view.value = 'join';
  const rid = reqId();
  pendingJoinRequestId.value = rid;
  clearJoinTimer();
  // No response (server down, timeout): never leave the user stuck in "Entrando...".
  joinTimer = window.setTimeout(() => {
    if (pendingJoinRequestId.value === rid && view.value === 'join') {
      ignoredEntryRequestIds.add(rid);
      pendingJoinRequestId.value = null;
      joinTimer = null;
      loading.value = false;
      error.value = JOIN_TIMEOUT_MESSAGE;
      view.value = 'home';
    }
  }, JOIN_TIMEOUT_MS);
  cancelPendingRestoreForEntry();
  const sent = socket.send({
    v: '1.0', type: 'room.join', requestId: rid,
    payload: { code: form.code.trim().toUpperCase(), alias: form.alias, adultAccepted: joinAdultAccepted.value },
  });
  if (!sent) {
    // Lost the race between the gate and the send: back out cleanly.
    clearJoinTimer();
    ignoredEntryRequestIds.add(rid);
    pendingJoinRequestId.value = null;
    loading.value = false;
    error.value = OFFLINE_ACTION_MESSAGE;
    view.value = 'home';
  }
}
function cancelJoin() {
  // Cancel cleanly: late answers to this attempt must never alter the UI.
  if (pendingJoinRequestId.value) ignoredEntryRequestIds.add(pendingJoinRequestId.value);
  pendingJoinRequestId.value = null;
  clearJoinTimer();
  loading.value = false; error.value = null; view.value = 'home';
}
function cancelPendingEntry() {
  pendingEntry.value = null;
}
// Ejecuta la intención encolada una sola vez cuando el backend ya responde y
// no hay otra operación en curso. Si el usuario navega o vacía el formulario,
// la intención se descarta para no actuar en un contexto que ya no ve.
watch([bootPhase, connected, loading], ([phase, online, busy]) => {
  const { run, next } = settlePendingEntry(pendingEntry.value, phase, online, busy);
  pendingEntry.value = next;
  if (run === 'create') void createRoom();
  else if (run === 'join') void joinRoom();
});
watch(view, (current) => {
  if (pendingEntry.value === 'create' && current !== 'create') pendingEntry.value = null;
  if (pendingEntry.value === 'join' && current !== 'home') pendingEntry.value = null;
});
watch([() => form.code, () => form.alias], () => {
  if (pendingEntry.value === 'join' && (!form.code.trim() || !form.alias.trim())) pendingEntry.value = null;
  if (pendingEntry.value === 'create' && !form.alias.trim()) pendingEntry.value = null;
});
function acceptAdultInLobby() {
  if (!me.value) return;
  sendSessionRequest({ v: '1.0', type: 'room.accept_adult', requestId: reqId(), payload: { roomCode: me.value.roomCode, sessionToken: me.value.sessionToken } });
  flashNotice('Aviso +18 aceptado.');
}
// Confirmación de abandono: la modal decide; leaveRoom() ejecuta.
// La lógica (foco, teclado, cierre por limpieza automática) vive en el
// composable testeable leave-confirmation.ts.
const leaveCancelButton = ref<HTMLButtonElement | null>(null);
const leaveConfirmButton = ref<HTMLButtonElement | null>(null);
const leave = useLeaveConfirmation({
  leave: leaveRoom,
  canAbandon: () => !!me.value || !!room.value,
  cancelButton: leaveCancelButton,
  confirmButton: leaveConfirmButton,
});
// Refs de nivel superior: la plantilla las desenvuelve automáticamente.
const { open: leaveOpen, busy: leaveBusy } = leave;
function leaveRoom() {
  if (me.value) {
    sendSessionRequest({ v: '1.0', type: 'room.leave', requestId: reqId(), payload: { roomCode: me.value.roomCode, sessionToken: me.value.sessionToken } });
  }
  // Detach this client from the current match completely. Any subsequent
  // match broadcasts are data-only and cannot restore the previous screen.
  // Los intentos pendientes (restore/rebind) quedan invalidados para que una
  // respuesta tardía no pueda devolver al usuario a la sala.
  if (pendingRebindRequestId.value) {
    ignoredEntryRequestIds.add(pendingRebindRequestId.value);
    pendingRebindRequestId.value = null;
  }
  if (pendingRestoreRequestId.value) ignoredEntryRequestIds.add(pendingRestoreRequestId.value);
  clearPendingRestore();
  restoreOffer.value = null;
  restoreAttempted = false;
  clearSession();
  error.value = null;
  dropPendingCreate();
  room.value = null;
  match.value = null;
  lastRoundIndex.value = -1;
  selectedAnswer.value = null;
  votedId.value = null;
  freeText.value = '';
  showAnswerForm.value = false;
  resetSubmissionActions();
  resetHostFeedback();
  resetRatingFeedback(null);
  view.value = 'home';
}
const inviteUrl = computed(() => (room.value ? inviteLink(window.location.origin, window.location.pathname, room.value.code) : ''));
function copyCode() {
  if (!room.value) return;
  const link = inviteUrl.value;
  if (navigator.clipboard) navigator.clipboard.writeText(`${room.value.code} · ${link}`).catch(() => {});
  flashNotice(`Código ${room.value.code} copiado. ¡Compártelo!`);
}
/** Enlace completo visible en el lobby: se copia tal cual, sin el código. */
function copyInviteLink() {
  if (!inviteUrl.value) return;
  if (navigator.clipboard) navigator.clipboard.writeText(inviteUrl.value).catch(() => {});
  flashNotice('Enlace de invitación copiado.');
}
function applyHost(outcome: HostOutcome) {
  hostAction.value = outcome.state;
  if (outcome.refresh) refreshMatch();
  if (outcome.error) error.value = outcome.error;
}
/** Inicia o pide revancha con un intento identificado; nunca reintenta solo. */
function sendHostAction(kind: HostActionKind) {
  if (!me.value || hostAction.value.status === 'sending') return;
  error.value = null;
  const rid = hostRequestId(reqId());
  const attempt = attemptHostAction(hostAction.value, kind, rid, socket.connected, () =>
    sendSessionRequest({
      v: '1.0',
      type: kind === 'start' ? 'match.start' : 'match.rematch',
      requestId: rid,
      payload: { roomCode: me.value!.roomCode, sessionToken: me.value!.sessionToken },
    }),
  );
  if (!attempt.sent) {
    // Sin transporte no hay operación: aviso inmediato, sin loading falso.
    error.value = OFFLINE_ACTION_MESSAGE;
    return;
  }
  hostAction.value = attempt.state;
  hostTimers.arm('host', rid);
}
function startMatch() {
  sendHostAction('start');
}
function requestRematch() {
  sendHostAction('rematch');
}
function sendAnswer() {
  if (!me.value || !canSubmit.value || submissions.value.answer.status === 'sending') return;
  error.value = null;
  const rid = submissionRequestId(reqId());
  const message = answerSubmissionMessage({
    requestId: rid,
    roomCode: me.value.roomCode,
    sessionToken: me.value.sessionToken,
    selectedAnswerId: selectedAnswer.value,
    freeText: freeText.value,
  });
  // Sin transporte la operación no existe: aviso inmediato, sin spinner.
  if (!socket.connected || !sendSessionRequest(message)) { error.value = OFFLINE_ACTION_MESSAGE; return; }
  applySubmission(submissionSent(submissions.value, 'answer', rid));
  submissionTimers.arm('answer', rid);
}
function sendVote() {
  if (!me.value || !votedId.value || iVoted.value || submissions.value.vote.status === 'sending') return;
  error.value = null;
  const rid = submissionRequestId(reqId());
  const message = voteSubmissionMessage({
    requestId: rid,
    roomCode: me.value.roomCode,
    sessionToken: me.value.sessionToken,
    anonymousAnswerId: votedId.value,
  });
  if (!socket.connected || !sendSessionRequest(message)) { error.value = OFFLINE_ACTION_MESSAGE; return; }
  applySubmission(submissionSent(submissions.value, 'vote', rid));
  submissionTimers.arm('vote', rid);
}
function applySubmission(outcome: SubmissionOutcome) {
  submissions.value = outcome.state;
  if (outcome.refresh) refreshMatch();
  if (outcome.error) error.value = outcome.error;
}
/** Vuelve a idle al salir de la sala o al empezar ronda: sin callbacks viejos. */
function resetSubmissionActions() {
  submissionTimers.clear();
  submissions.value = resetSubmissions(submissions.value).state;
}
/** Reconcilia los envíos con el estado autoritativo en cada `match.state`. */
function syncSubmissionActions() {
  applySubmission(submissionStateReceived(submissions.value, {
    submitted: iSubmitted.value,
    voted: iVoted.value,
    answerPhase: phase.value === 'collecting_responses',
    votePhase: phase.value === 'voting',
  }));
}
/**
 * Difiere un error de envío hasta tener el estado del servidor: solo así se
 * distingue un rechazo real de un duplicado que ya estaba registrado.
 */
function reconcileSubmissionError(requestId: string | null, code: string | null, message: string): boolean {
  if (!requestId || (code && isSessionCleanupCode(code))) return false;
  const result = submissionError(submissions.value, requestId, message);
  // Un error de un intento anterior se descarta aquí: nunca llega al banner
  // genérico ni inicia una reconciliación del intento vigente.
  if (result.kind === 'current') applySubmission(result.outcome);
  return result.kind !== 'foreign';
}
// Valoración editorial (👍/👎): no toca votos ni resultados. El servidor
// deriva la pregunta del estado autoritativo; aquí solo viaja el valor.
function applyRating(outcome: RatingOutcome) {
  ratingAction.value = outcome.state;
  if (outcome.confirmedValue) myRating.value = outcome.confirmedValue;
  if (outcome.cleared) myRating.value = null;
  if (outcome.query) queryMyRating();
  if (outcome.error) error.value = outcome.error;
}
function sendRating(value: RatingValue) {
  if (!me.value || !showRating.value || ratingAction.value.status === 'sending') return;
  error.value = null;
  const rid = ratingRequestId(reqId());
  const attempt = attemptRatingAction(ratingAction.value, round.value?.question.id ?? null, rid, socket.connected, () =>
    sendSessionRequest({
      v: '1.0', type: 'match.rate_question', requestId: rid,
      payload: { roomCode: me.value!.roomCode, sessionToken: me.value!.sessionToken, value },
    }),
  );
  if (!attempt.sent) {
    error.value = OFFLINE_ACTION_MESSAGE;
    return;
  }
  ratingAction.value = attempt.state;
  // Un envío nuevo invalida cualquier consulta pendiente anterior.
  ratingQuery.value = ratingQueryInvalidated();
  ratingTimers.arm('rating', rid);
}
/** Consulta de solo lectura: recupera o verifica la valoración propia. */
function queryMyRating() {
  if (!me.value) return;
  const rid = ratingQueryRequestId(reqId());
  ratingQuery.value = ratingQueryStarted(rid);
  sendSessionRequest({
    v: '1.0', type: 'match.my_rating', requestId: rid,
    payload: { roomCode: me.value.roomCode, sessionToken: me.value.sessionToken },
  });
}
function resetHostFeedback() {
  hostTimers.clear();
  hostAction.value = resetHostAction().state;
}
function resetRatingFeedback(questionCardId: string | null) {
  ratingTimers.clear();
  ratingQuery.value = ratingQueryInvalidated();
  ratingAction.value = resetRatingAction(ratingAction.value, questionCardId).state;
}
</script>

<template>
  <div class="app" :data-mode="room?.config.mode ?? createMode" :class="{ 'admin-zoom-locked': view === 'admin' }">
    <div class="bg-noise"></div>
    <header class="topbar" :class="{ 'topbar-admin': view === 'admin', 'topbar-home': view === 'home' }">
      <div class="topbar-inner">
        <button class="brand" @click="leave.request" aria-label="Ir al inicio">
          <BrandLogo />
        </button>
        <div class="top-status">
          <span v-if="room" class="code-chip" :title="room.code">{{ room.code }}</span>
          <span v-if="me && room" class="me-chip">{{ me.alias }}</span>
        </div>
      </div>
    </header>

    <p v-if="error" class="banner error-banner" role="alert">{{ error }} <button class="link-btn" @click="error = null">cerrar</button></p>
    <p v-else-if="bootPhase === 'failed'" class="banner error-banner" role="alert">{{ bootErrorCode ? bootFailureMessage(bootErrorCode) : FAILED_MESSAGE }} <button class="link-btn" @click="retryConnection">Reintentar ahora</button></p>
    <p v-else-if="bootPhase === 'waking'" class="banner info-banner" role="status">{{ WAKING_MESSAGE }}<span v-if="bootErrorCode" class="diag-code"> ({{ bootErrorCode }})</span></p>
    <p v-else-if="!connected && !showTabConflict && bootPhase !== 'connecting'" class="banner warn-banner" role="status">Sin conexión con el servidor. Reintentando…</p>
    <output v-if="pendingEntry" class="banner info-banner">
      {{ pendingEntry === 'create' ? 'En cuanto el servidor esté listo, se creará la sala.' : 'En cuanto el servidor esté listo, entrarás en la partida.' }}
      <button class="link-btn" @click="cancelPendingEntry">cancelar</button>
    </output>
    <p v-if="notice" class="banner ok-banner" role="status">{{ notice }}</p>
    <p v-if="joinNotice" class="banner warn-banner" role="status">{{ joinNotice }} <button class="link-btn" @click="joinNotice = null">cerrar</button></p>
    <div v-if="restoreOffer && view === 'home'" class="banner info-banner restore-offer" role="status">
      <span>Sesión guardada: sala {{ restoreOffer.roomCode }} como {{ restoreOffer.alias }}.</span>
      <span class="tab-conflict-actions">
        <button class="link-btn" @click="resumeOfferedSession">Reanudar</button>
        <button class="link-btn" @click="discardOfferedSession">Empezar de cero</button>
      </span>
    </div>
    <div v-if="showTabConflict" class="banner warn-banner tab-conflict" role="status">
      <span>{{ tabConflictText(tabConflictAlias ?? me?.alias ?? null, tabState.replaced) }}</span>
      <span class="tab-conflict-actions">
        <button class="link-btn" @click="useThisTab">Usar esta pestaña</button>
        <button class="link-btn" @click="enterAsAnotherIdentity">Entrar como otro</button>
      </span>
    </div>

    <!-- HOME -->
    <main v-if="view === 'admin'" class="screen admin">
      <button class="back" @click="goHome">← Volver al juego</button>
      <StudioAdmin />
    </main>
    <main v-else-if="view === 'home'" class="screen home">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">Juego de cartas para gente maravillosa y cuestionable</p>
          <h1 class="display hero-title">Tus amigos tienen <span class="acid">la respuesta.</span><br />Tú tienes <span class="pink">el problema.</span></h1>
          <p class="lede">Crea una sala, comparte el código y jugad en tiempo real: responded, votad en anónimo y que gane la peor idea.</p>
          <div class="hero-actions">
            <button class="cta full-mobile" @click="goCreate">Crear partida</button>
            <button class="cta ghost full-mobile" @click="goDemo">Probar una ronda (demo)</button>
            <div class="join-card">
              <p class="join-title">¿Tienes código?</p>
              <label class="field compact-field">
                <span>Código de sala</span>
                <input v-model="form.code" class="input code-input-full" placeholder="Ej: K7M2PQ" maxlength="10" autocomplete="off" />
              </label>
              <label class="field compact-field">
                <span>Tu alias</span>
                <input v-model="form.alias" class="input" placeholder="Ej: La Tía del Tupper" maxlength="16" />
              </label>
              <label class="check small-check">
                <input type="checkbox" v-model="joinAdultAccepted" />
                <span>Acepto el aviso de contenido +18 (solo necesario en salas Adulto).</span>
              </label>
              <button class="cta ghost full-mobile" :disabled="loading || !form.code.trim() || !form.alias.trim() || (joinFromInvite && inviteRoomMode !== 'familiar' && inviteRoomMode !== 'chaos' && !joinAdultAccepted)" @click="joinRoom()">Unirse a la partida</button>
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
          <button type="button" class="mode-block familiar" @click="goCreateMode('familiar')">
            <span class="mode-emoji" aria-hidden="true">🧸</span>
            <strong class="mode-name">Familiar</strong>
            <span class="mode-desc">Absurdo para todos los públicos.</span>
            <span class="mode-pick" aria-hidden="true">Elige →</span>
          </button>
          <button type="button" class="mode-block adult" @click="goCreateMode('adult')">
            <span class="mode-emoji" aria-hidden="true">🔞</span>
            <strong class="mode-name">Adulto +18</strong>
            <span class="mode-desc">Humor picante. Solo mayores.</span>
            <span class="mode-pick" aria-hidden="true">Elige →</span>
          </button>
          <button type="button" class="mode-block chaos" @click="goCreateMode('chaos')">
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
        <button class="cta big-cta" @click="goCreate">Crear partida</button>
      </section>
    </main>

    <!-- CREATE -->
    <main v-else-if="view === 'create'" class="screen create">
      <button class="back" @click="goHome">← Volver</button>
      <div class="section-head narrow">
        <p class="eyebrow">Nueva partida</p>
        <h1 class="display">Monta la <span class="acid">mesa.</span></h1>
      </div>
      <div class="create-layout">
        <div class="panel">
          <label class="field">
            <span>Tu alias (anfitrión)</span>
            <input v-model="form.alias" class="input" maxlength="16" placeholder="Ej: La Tía del Tupper" />
          </label>
          <div class="field">
            <span>Modo de juego</span>
            <div class="mode-cards">
              <button class="mode-card" :class="{ selected: createMode === 'familiar' }" @click="createMode = 'familiar'">
                <span class="mode-emoji">🧸</span><strong>Familiar</strong><small>Absurdo para todos los públicos.</small>
              </button>
              <button class="mode-card adult" :class="{ selected: createMode === 'adult' }" @click="createMode = 'adult'">
                <span class="mode-emoji">🔞</span><strong>Adulto +18</strong><small>Humor picante. Solo mayores.</small>
              </button>
              <button class="mode-card chaos" :class="{ selected: createMode === 'chaos' }" @click="createMode = 'chaos'">
                <span class="mode-emoji">🌀</span><strong>Caos</strong><small>Reglas raras, risas peores.</small>
              </button>
            </div>
          </div>
          <div v-if="createMode === 'adult'" class="adult-warning">
            <strong>🔞 Modo Adulto (+18)</strong>
            <p>Solo para personas mayores de 18 años. Cada participante deberá aceptar el aviso antes de jugar.</p>
            <label class="check"><input type="checkbox" v-model="createAdultConfirmed" /> <span>Confirmo que esta partida es para mayores de 18.</span></label>
          </div>
          <div class="sliders">
            <p class="muted-note deck-hint" v-if="deckForMode">Mazo {{ { familiar: 'Familiar', adult: 'Adulto', chaos: 'Caos' }[createMode] }}: {{ deckForMode.questions }} unidades publicadas. Los límites se ajustan a lo que el mazo puede ofrecer.</p>
            <p class="muted-note deck-hint" v-else-if="bootPhase === 'failed'">No se pudo cargar el tamaño del mazo (sin conexión con el servidor). Se reintentará automáticamente. <button class="link-btn" type="button" @click="retryConnection">Reintentar ahora</button></p>
            <p class="muted-note deck-hint" v-else-if="bootPhase === 'waking' || bootPhase === 'connecting'">Despertando el servidor para cargar el mazo…</p>
            <p class="muted-note deck-hint" v-else>Cargando tamaño del mazo…</p>
            <p v-if="deckForMode && deckForMode.questions === 0" class="muted-note deck-hint">⚠️ Sin unidades publicadas para este modo: publica desde Content Studio antes de jugar.</p>
            <label class="field">
              <div class="field-row"><span>Máx. jugadores</span><strong class="value">{{ form.maxPlayers }}</strong></div>
              <input type="range" min="2" max="10" v-model.number="form.maxPlayers" class="range" />
            </label>
            <label class="field">
              <div class="field-row"><span>Rondas</span><strong class="value">{{ form.rounds }}</strong></div>
              <input type="range" min="1" :max="maxRounds" v-model.number="form.rounds" class="range" />
            </label>
            <label class="field">
              <div class="field-row"><span>Tiempo para responder</span><strong class="value">{{ form.answerSeconds }}s</strong></div>
              <input type="range" min="15" max="90" step="5" v-model.number="form.answerSeconds" class="range" />
            </label>
            <label class="field">
              <div class="field-row"><span>Tiempo para votar</span><strong class="value">{{ form.voteSeconds }}s</strong></div>
              <input type="range" min="10" max="45" step="5" v-model.number="form.voteSeconds" class="range" />
            </label>
          </div>
          <button class="cta big full-mobile" :disabled="loading || !form.alias.trim()" @click="createRoom">
            {{ loading ? 'Creando sala…' : 'Crear sala' }}
          </button>
        </div>
      </div>
    </main>

    <!-- JOIN (confirm step) -->
    <main v-else-if="view === 'join'" class="screen create">
      <button class="back" @click="cancelJoin()">← Volver</button>
      <div class="section-head narrow">
        <p class="eyebrow">Unirse</p>
        <h1 class="display">Entrando…</h1>
        <p class="lede">Conectando con la sala {{ form.code.toUpperCase() }}.</p>
      </div>
      <div class="panel"><p class="muted-note">Si la sala es de modo Adulto, tu aceptación +18 ya viaja con la solicitud.</p>
        <button class="cta ghost" @click="cancelJoin()">Cancelar</button>
      </div>
    </main>

    <!-- LOBBY -->
    <main v-else-if="view === 'lobby' && room" class="screen lobby">
      <div class="lobby-head">
        <div>
          <p class="eyebrow">Sala lista para el desastre</p>
          <h1 class="display">La mesa.</h1>
          <p class="lede">Comparte el código. Cuando haya al menos 2 personas, {{ isHost ? 'pulsa empezar' : 'el anfitrión puede empezar' }}.</p>
        </div>
        <div class="code-box">
          <span class="code-label">CÓDIGO DE SALA</span>
          <div class="code-row">
            <strong class="code">{{ room.code }}</strong>
            <button class="copy-btn" @click="copyCode">Copiar</button>
          </div>
          <div class="invite-block">
            <span class="code-label">ENLACE DE INVITACIÓN</span>
            <div class="invite-row">
              <code class="invite-url" data-testid="invite-link">{{ inviteUrl }}</code>
              <button class="copy-btn" @click="copyInviteLink">Copiar enlace</button>
            </div>
            <p class="code-hint">Quien abra el enlace entra directo a esta sala.</p>
          </div>
        </div>
      </div>
      <div v-if="room.config.mode === 'adult'" class="adult-warning">
        <strong>🔞 Sala Adulto (+18)</strong>
        <p>Contenido para mayores de 18. Tu aceptación queda registrada al entrar.</p>
        <button v-if="me && !room.players.find((p) => p.id === me!.playerId)?.adultAccepted" class="cta ghost" @click="acceptAdultInLobby">Aceptar aviso +18</button>
      </div>
      <div class="lobby-layout">
        <div class="panel">
          <div class="panel-head">
            <h2>Jugadores <span class="count">{{ connectedPlayers.length }}/{{ room.config.maxPlayers }}</span></h2>
            <span class="live-dot">en vivo</span>
          </div>
          <div class="players">
            <div v-for="p in room.players" :key="p.id" class="player-row" :class="{ offline: p.connectionStatus !== 'connected', you: p.id === me?.playerId }">
              <div class="avatar">{{ p.alias.slice(0, 2).toUpperCase() }}</div>
              <div class="player-meta">
                <strong>{{ p.alias }} <span v-if="p.id === me?.playerId" class="you-tag">(tú)</span></strong>
                <small>{{ p.connectionStatus === 'connected' ? 'En la sala' : 'Reconectando…' }}</small>
              </div>
              <div class="player-tags">
                <span v-if="p.isHost" class="tag host">ANFITRIÓN</span>
                <span v-if="room.config.mode === 'adult'" class="tag" :class="p.adultAccepted ? 'on' : 'off'">{{ p.adultAccepted ? '+18 ✓' : '+18 …' }}</span>
                <span class="tag" :class="p.connectionStatus === 'connected' ? 'on' : 'off'">{{ p.connectionStatus === 'connected' ? 'ONLINE' : 'OFF' }}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="panel side-panel">
          <p class="eyebrow">Reglas de esta partida</p>
          <template v-if="!editingConfig">
          <div class="rules">
            <div class="rule"><span>{{ room.config.mode === 'adult' ? '🔞' : room.config.mode === 'chaos' ? '🌀' : '🧸' }}</span><div><strong>Modo {{ modeLabel }}</strong></div></div>
            <div class="rule"><span>🎯</span><div><strong>{{ room.config.rounds }} rondas · respuestas de la unidad</strong></div></div>
            <div class="rule"><span>⏱️</span><div><strong>{{ room.config.answerSeconds }}s / {{ room.config.voteSeconds }}s</strong><small>Responder / votar.</small></div></div>
            <div class="rule"><span>🏁</span><div><strong>{{ room.config.resultsSeconds }}s</strong><small>Resultados.</small></div></div>
            <div class="rule"><span>🕶️</span><div><strong>Voto anónimo</strong><small>Puedes votarte a ti mismo en mesas de 2. Un voto por jugador: sin duplicados.</small></div></div>
          </div>
          </template>
          <template v-else>
          <div class="field">
            <span>Modo de juego</span>
            <div class="mode-cards">
              <button class="mode-card" :class="{ selected: configDraft.mode === 'familiar' }" :disabled="savingConfig" @click="setDraftMode('familiar')"><span class="mode-emoji">🧸</span><strong>Familiar</strong></button>
              <button class="mode-card adult" :class="{ selected: configDraft.mode === 'adult' }" :disabled="savingConfig" @click="setDraftMode('adult')"><span class="mode-emoji">🔞</span><strong>Adulto +18</strong></button>
              <button class="mode-card chaos" :class="{ selected: configDraft.mode === 'chaos' }" :disabled="savingConfig" @click="setDraftMode('chaos')"><span class="mode-emoji">🌀</span><strong>Caos</strong></button>
            </div>
          </div>
          <div v-if="configDraft.mode === 'adult'" class="adult-warning">
            <strong>🔞 Modo Adulto (+18)</strong>
            <p>Solo para mayores de 18. Cada participante deberá aceptar el aviso.</p>
            <label class="check"><input type="checkbox" v-model="configDraft.adultHostConfirmed" :disabled="savingConfig" /> <span>Confirmo que esta partida es para mayores de 18.</span></label>
          </div>
          <p class="muted-note deck-hint" v-if="deckForDraftMode">Mazo {{ { familiar: 'Familiar', adult: 'Adulto', chaos: 'Caos' }[configDraft.mode] }}: {{ deckForDraftMode.questions }} unidades publicadas.</p>
          <label class="field">
            <div class="field-row"><span>Máx. jugadores</span><strong class="value">{{ configDraft.maxPlayers }}</strong></div>
            <input type="range" min="2" max="10" v-model.number="configDraft.maxPlayers" class="range" :disabled="savingConfig" />
          </label>
          <label class="field">
            <div class="field-row"><span>Rondas</span><strong class="value">{{ configDraft.rounds }}</strong></div>
            <input type="range" min="1" :max="draftMaxRounds" v-model.number="configDraft.rounds" class="range" :disabled="savingConfig" />
          </label>
          <label class="field">
            <div class="field-row"><span>Tiempo para responder</span><strong class="value">{{ configDraft.answerSeconds }}s</strong></div>
            <input type="range" min="15" max="90" step="5" v-model.number="configDraft.answerSeconds" class="range" :disabled="savingConfig" />
          </label>
          <label class="field">
            <div class="field-row"><span>Tiempo para votar</span><strong class="value">{{ configDraft.voteSeconds }}s</strong></div>
            <input type="range" min="10" max="45" step="5" v-model.number="configDraft.voteSeconds" class="range" :disabled="savingConfig" />
          </label>
          <label class="field">
            <div class="field-row"><span>Tiempo de resultados</span><strong class="value">{{ configDraft.resultsSeconds }}s</strong></div>
            <input type="range" min="3" max="30" v-model.number="configDraft.resultsSeconds" class="range" :disabled="savingConfig" />
          </label>
          <div class="lobby-cta-wrap">
            <button class="cta big full-mobile" :disabled="savingConfig" @click="saveConfig">{{ savingConfig ? 'Guardando…' : 'Guardar cambios' }}</button>
            <button class="cta ghost full-mobile" :disabled="savingConfig" @click="cancelEditConfig">Cancelar</button>
          </div>
          </template>
          <div class="lobby-cta-wrap">
            <button v-if="isHost && !editingConfig && room.status === 'waiting'" class="cta ghost full-mobile" :disabled="actionLoading || hostAction.status === 'sending'" @click="startEditConfig">Editar configuración</button>
            <button v-if="isHost" class="cta big full-mobile" :disabled="hostAction.status === 'sending' || savingConfig || connectedPlayers.length < 2" @click="startMatch">
              {{ connectedPlayers.length < 2 ? 'Faltan jugadores (mín. 2)' : hostAction.status === 'sending' ? 'Empezando…' : 'Empezar partida' }}
            </button>
            <p v-else class="muted-note">Esperando a que el anfitrión inicie la partida…</p>
            <p v-if="isHost && hostAction.status === 'unknown'" class="muted-note submit-note">
              No hemos recibido confirmación del servidor.
              <button class="link-btn" @click="refreshMatch">Comprobar estado</button>
            </p>
            <button class="cta ghost big full-mobile" @click="leave.request">Salir de la sala</button>
          </div>
        </div>
      </div>
    </main>

    <!-- GAME -->
    <main v-else-if="view === 'game' && room && !match" class="screen round">
      <div class="section-head narrow center compact-head">
        <h1 class="display small">Recuperando <span class="pink">la mesa…</span></h1>
        <p class="lede">Sincronizando el estado de la partida con el servidor.</p>
        <button class="cta ghost big full-mobile" @click="leave.request">Volver al inicio</button>
      </div>
    </main>
    <main v-else-if="view === 'game' && room && match" class="screen round">
      <div class="phase-top compact-top">
        <div class="phase-meta">
          <span class="pill">RONDA {{ match.currentRoundIndex + 1 }}/{{ match.config.rounds }}</span>
          <span class="pill mode-pill-sm">{{ modeLabel }}</span>
          <span v-if="match.status === 'finished'" class="pill">FINAL</span>
        </div>
        <div v-if="phase === 'collecting_responses'" class="timer">
          <span class="timer-label">RESPONDE</span>
          <strong>{{ formatCountdown(responseRemainingMs, match.config.answerSeconds) }}</strong>
        </div>
        <div v-else-if="phase === 'voting'" class="timer urgent">
          <span class="timer-label">VOTA</span>
          <strong>{{ formatCountdown(voteRemainingMs, match.config.voteSeconds) }}</strong>
        </div>
        <div v-else-if="phase === 'results' && resultsTimerText(resultsRemainingMs, match.config.resultsSeconds) !== null" class="timer done">
          <span class="timer-label">{{ isFinalRound ? 'FINAL' : 'SIGUIENTE' }}</span>
          <strong>{{ resultsTimerText(resultsRemainingMs, match.config.resultsSeconds) }}</strong>
        </div>
        <div v-else class="timer done"><span class="timer-label">FASE</span><strong>…</strong></div>
      </div>

      <!-- FINISHED -->
      <template v-if="match.status === 'finished'">
        <div class="winner-stage final-stage">
          <p class="eyebrow">Partida terminada</p>
          <h1 class="display winner-title">🏆 {{ finalTitle }}</h1>
          <p class="lede">
            {{ finalChampions.length > 1 ? 'Empate en lo más alto. Precioso.' : 'Se lleva la corona del caos.' }}
            {{ finalChampions[0]?.score }} puntos.
          </p>
        </div>

        <div class="panel leaderboard final-standings">
          <div class="panel-head">
            <h2>Clasificación final</h2>
            <span v-if="finalStandings.some((p) => p.tied)" class="muted-note">Los empates comparten posición.</span>
          </div>
          <div class="score-list">
            <div v-for="p in finalStandings" :key="p.playerId" class="score-row" :class="{ top: p.position === 1, you: p.you }">
              <span class="rank">#{{ p.position }}</span>
              <strong class="score-name">{{ p.alias }} <span v-if="p.you" class="you-tag">(tú)</span> <span v-if="p.tied" class="tie-badge">empate</span></strong>
              <span class="score-pts">{{ p.score }} pts</span>
            </div>
          </div>
        </div>

        <details v-if="finalRounds.length" class="panel rounds-summary">
          <summary>
            <span>Respuestas destacadas</span>
            <span class="muted-note">{{ finalRounds.length }} ronda{{ finalRounds.length === 1 ? '' : 's' }} · toca para ver</span>
          </summary>
          <ul class="summary-rounds">
            <li v-for="r in finalRounds" :key="r.roundIndex" class="summary-round">
              <span class="summary-round-n">R{{ r.roundIndex + 1 }}</span>
              <div class="summary-round-body">
                <p class="summary-question">{{ r.questionText }}</p>
                <p v-for="w in r.winningAnswers" :key="w.anonymousId" class="summary-answer">
                  «{{ w.text }}» <span class="summary-votes">{{ votesLabel(w.votes) }}</span>
                </p>
                <span v-if="roundHasTie(r)" class="tie-badge">empate en votos</span>
              </div>
            </li>
          </ul>
        </details>

        <div class="action-row final-actions">
          <template v-if="isHost">
            <button class="cta big full-mobile" :disabled="hostAction.status === 'sending'" @click="requestRematch">{{ hostAction.status === 'sending' ? 'Empezando…' : 'Jugar revancha' }}</button>
            <p v-if="hostAction.status === 'unknown'" class="muted-note submit-note">
              No hemos recibido confirmación del servidor.
              <button class="link-btn" @click="refreshMatch">Comprobar estado</button>
            </p>
            <p class="muted-note">Tú decides cuándo: la revancha mantiene la configuración y el modo actuales.</p>
          </template>
          <p v-else class="muted-note waiting-host">Esperando a que el anfitrión inicie la revancha…</p>
          <button class="cta ghost big full-mobile" @click="leave.request">Volver al inicio</button>
        </div>
      </template>

      <!-- RESPOND -->
      <template v-else-if="round && (phase === 'collecting_responses' || phase === 'responses_closed')">
        <div class="question-stage">
          <div class="question-card">
            <span class="card-label">PREGUNTA</span>
            <p class="question-text">{{ round.question.text }}</p>
            <div class="question-foot">
              <span v-if="round.allowFreeText">Elige una respuesta o escribe la tuya</span>
              <span v-else>Elige una respuesta</span>
              <span class="answers-count">{{ round.submittedPlayerIds.length }}/{{ round.eligiblePlayerIds.length }} listas</span>
            </div>
          </div>
        </div>
        <section v-if="!iSubmitted" class="answer-area">
          <div class="area-head row-head">
            <div>
              <h2>Tu jugada</h2>
              <p v-if="phase === 'responses_closed'">Cerrando respuestas… prepárate para votar.</p>
              <p v-else-if="round.allowFreeText">Elige una de las respuestas o escribe la tuya. Nadie sabrá cuál es tuya al votar.</p>
              <p v-else>Elige una de las respuestas. Nadie sabrá cuál es tuya al votar.</p>
            </div>
            <span class="swipe-hint" aria-hidden="true">desliza →</span>
          </div>
          <div class="options">
            <button v-for="(opt, i) in round.offeredAnswers" :key="opt.id" class="answer-card"
              :class="{ selected: selectedAnswer === opt.id }"
              :disabled="phase !== 'collecting_responses'"
              @click="selectedAnswer = opt.id">
              <div class="card-top-row">
                <span class="card-label dark">RESPUESTA {{ i + 1 }}</span>
                <span v-if="selectedAnswer === opt.id" class="pick-mark">ELEGIDA</span>
              </div>
              <p>{{ opt.text }}</p>
            </button>
          </div>
          <p v-if="round.offeredAnswers.length === 0" class="muted-note">Esta pregunta no trae respuestas: usa texto libre o espera a la próxima ronda.</p>
          <div v-if="round.allowFreeText" class="free-text">
            <label class="field">
              <span>O escribe la tuya</span>
              <textarea v-model="freeText" class="input textarea" maxlength="280" placeholder="Escribe algo ingenioso… o terrible." :disabled="phase !== 'collecting_responses'" />
              <small class="char-count">{{ freeText.trim().length }}/280</small>
            </label>
          </div>
        </section>
        <section v-else class="answer-area">
          <p class="sent-msg">✅ Respuesta enviada. Ahora finge tranquilidad. ({{ round.submittedPlayerIds.length }}/{{ round.eligiblePlayerIds.length }})</p>
        </section>
        <p v-if="submissions.answer.status === 'unknown'" class="muted-note submit-note">
          No hemos podido confirmar si se ha registrado.
          <button class="link-btn" @click="refreshMatch">Comprobar estado</button>
        </p>
        <div class="sticky-action">
          <div class="sticky-action-inner">
            <div class="sticky-summary">
              <span class="sticky-label">{{ iSubmitted ? 'Enviada' : 'Tu elección' }}</span>
              <strong class="sticky-text">{{ submissions.answer.status === 'sending' ? 'Enviando tu respuesta…' : iSubmitted ? 'Esperando al resto…' : selectedAnswer ? (round.offeredAnswers.find((o) => o.id === selectedAnswer)?.text ?? '') : freeText.trim() ? 'Texto libre listo' : 'Toca una respuesta o escribe' }}</strong>
            </div>
            <button v-if="!iSubmitted" class="cta big action-btn" :disabled="!canSubmit || submissions.answer.status === 'sending'" @click="sendAnswer">{{ submissions.answer.status === 'sending' ? 'Enviando…' : submissions.answer.status === 'unknown' ? 'Reintentar envío' : 'Enviar respuesta' }}</button>
          </div>
        </div>
      </template>

      <!-- VOTING -->
      <template v-else-if="round && (phase === 'voting' || phase === 'votes_closed')">
        <div class="section-head narrow center compact-head">
          <h1 class="display small">¿Cuál merece <span class="pink">la gloria?</span></h1>
          <p v-if="round && selfVoteAllowed(activeVoterIds.length)" class="lede">Voto anónimo: nadie sabe quién escribió qué. Con 2 jugadores también puedes votar tu propia respuesta.</p>
          <p v-else class="lede">Voto anónimo: nadie sabe quién escribió qué. Tu propia respuesta será rechazada por el servidor.</p>
        </div>
        <div class="pending-voters" aria-live="polite" data-testid="pending-voters">
          <template v-if="pendingVotersList.length">
            <span class="pending-label">Faltan por votar</span>
            <ul class="pending-list">
              <li v-for="p in pendingVotersList" :key="p.playerId" class="pending-chip" :class="{ offline: p.disconnected }">
                {{ p.alias }}<span v-if="p.disconnected" class="pending-offline"> · Desconectado</span>
              </li>
            </ul>
          </template>
          <p v-else class="pending-done">Todos han votado</p>
        </div>
        <div class="vote-grid">
          <button v-for="(ans, i) in round.revealedAnswers" :key="ans.anonymousId" class="vote-card"
            :class="{ selected: votedId === ans.anonymousId }"
            :disabled="iVoted"
            @click="!iVoted && (votedId = ans.anonymousId)">
            <div class="vote-card-top">
              <span class="card-label dark">RESPUESTA {{ String.fromCharCode(65 + i) }}</span>
              <span v-if="voteMark(ans.anonymousId, votedId, iVoted)" class="pick-mark" :class="{ pending: !iVoted }">{{ voteMark(ans.anonymousId, votedId, iVoted) }}</span>
            </div>
            <p>{{ ans.text }}</p>
            <div v-if="voteCountsVisible(phase)" class="vote-card-foot"><span class="vote-count">{{ votesLabel(round.voteCountsByAnonymousId[ans.anonymousId] ?? 0) }}</span></div>
          </button>
        </div>
        <p v-if="round.revealedAnswers.length === 0" class="muted-note">Nadie respondió esta ronda. Pasamos a resultados…</p>
        <p v-else-if="!voteCountsVisible(phase)" class="muted-note">Los votos se revelan al cerrar la votación.</p>
        <p v-if="iSubmitted" class="muted-note">Tu respuesta está registrada.</p>
        <p v-if="submissions.vote.status === 'unknown'" class="muted-note submit-note">
          No hemos podido confirmar si se ha registrado.
          <button class="link-btn" @click="refreshMatch">Comprobar estado</button>
        </p>
        <div class="sticky-action">
          <div class="sticky-action-inner">
            <div class="sticky-summary">
              <span class="sticky-label"><strong>{{ voteProgress.voted }}/{{ voteProgress.total }}</strong> han votado</span>
              <strong class="sticky-text">{{ submissions.vote.status === 'sending' ? 'Enviando tu voto…' : iVoted ? 'Tu voto está registrado' : votedId ? 'Voto listo para confirmar' : 'Elige una respuesta' }}</strong>
            </div>
            <button v-if="!iVoted" class="cta big action-btn" :disabled="!canConfirmVote(votedId, submissions.vote.status === 'sending', iVoted)" @click="sendVote">{{ submissions.vote.status === 'sending' ? 'Votando…' : submissions.vote.status === 'unknown' ? 'Reintentar voto' : votedId ? 'Confirmar voto' : 'Elige una respuesta' }}</button>
          </div>
        </div>
      </template>

      <!-- RESULTS -->
      <template v-else-if="round && phase === 'results' && round.result">
        <div class="winner-stage">
          <p class="eyebrow">La más votada · ronda {{ match.currentRoundIndex + 1 }}</p>
          <h1 class="display winner-title" v-if="roundWinners.length"><span class="acid">Punto para</span> {{ joinNames(roundWinners.map((w) => w.alias)) }}</h1>
          <h1 class="display winner-title" v-else><span class="acid">Nadie</span> se la lleva</h1>
          <div class="winner-card-wrap">
            <div class="confetti" aria-hidden="true">
              <span v-for="n in 12" :key="n" class="confetti-piece" :style="{ left: (n * 8) + '%', animationDelay: (n * 0.08) + 's', background: ['#D7FF5F', '#FF5CA8', '#7A5CFF', '#FFB020', '#4BE3C2'][n % 5] }"></span>
            </div>
            <div v-for="w in winningTexts" :key="w.anonymousId" class="winner-card">
              <span class="card-label">RESPUESTA GANADORA · {{ votesLabel(w.votes) }}</span>
              <p>{{ w.text }}</p>
            </div>
          </div>
          <div class="winner-meta-row">
            <span v-for="w in roundWinners" :key="w.playerId" class="points-badge">+{{ w.points }} · {{ w.alias }}<span v-if="w.you" class="you-tag"> (tú)</span></span>
          </div>
        </div>
        <div class="results-bottom">
          <div v-if="showRating" class="panel rate-panel">
            <div class="panel-head"><h2>¿Te ha gustado esta pregunta?</h2></div>
            <div class="rate-row">
              <button class="rate-btn" :class="{ picked: myRating === 'up' }" :disabled="ratingAction.status === 'sending'" @click="sendRating('up')">👍 Me ha gustado</button>
              <button class="rate-btn" :class="{ picked: myRating === 'down' }" :disabled="ratingAction.status === 'sending'" @click="sendRating('down')">👎 No me ha gustado</button>
            </div>
            <p v-if="myRating" class="muted-note">Tu valoración: {{ myRating === 'up' ? '👍' : '👎' }} — puedes cambiarla mientras la partida siga abierta.</p>
            <p v-if="ratingAction.status === 'unknown'" class="muted-note submit-note">
              No hemos podido confirmar tu valoración.
              <button class="link-btn" @click="queryMyRating">Comprobar valoración</button>
            </p>
          </div>
          <div class="panel leaderboard">
            <div class="panel-head"><h2>Clasificación</h2><span class="muted-note">Ronda {{ match.currentRoundIndex + 1 }} de {{ match.config.rounds }}</span></div>
            <div class="score-list">
              <div v-for="p in leaderboard" :key="p.playerId" class="score-row" :class="{ top: p.position === 1, you: p.you }">
                <span class="rank">#{{ p.position }}</span>
                <div class="score-name-wrap">
                  <strong class="score-name">{{ p.alias }} <span v-if="p.you" class="you-tag">(tú)</span> <span v-if="p.tied" class="tie-badge">empate</span></strong>
                  <div class="score-bar-wrap"><div class="score-bar" :style="{ width: Math.max(8, p.score * 10) + '%' }"></div></div>
                </div>
                <span class="score-pts">{{ p.score }}</span>
              </div>
            </div>
          </div>
          <div v-if="tally.length" class="panel tally-panel">
            <div class="panel-head"><h2>Recuento de votos</h2><span class="muted-note">{{ votesLabel(tallyTotalVotes) }} en total</span></div>
            <div class="tally-list">
              <div v-for="row in tally" :key="row.anonymousId" class="tally-row" :class="{ top: row.winner }">
                <span class="tally-letter">{{ row.letter }}</span>
                <div class="tally-body">
                  <p class="tally-text">{{ row.text }}</p>
                  <div class="tally-bar-wrap"><div class="tally-bar" :style="{ width: Math.max(4, row.share) + '%' }"></div></div>
                </div>
                <span class="tally-votes">{{ votesLabel(row.votes) }}</span>
              </div>
            </div>
            <p v-if="tallyTotalVotes === 0" class="muted-note">Nadie votó esta ronda.</p>
          </div>
          <div class="panel next-panel">
            <p class="eyebrow">Siguiente</p>
            <h3>{{ match.currentRoundIndex + 1 >= match.config.rounds ? 'Final de la partida' : `Ronda ${match.currentRoundIndex + 2} de ${match.config.rounds}` }}</h3>
            <p class="muted-note">{{ resultsNextText(resultsRemainingMs, isFinalRound) }}</p>
          </div>
        </div>
      </template>
    </main>

    <footer class="footer">
      <span>Caos en la Mesa · {{ room ? `sala ${room.code} · ${modeLabel}` : 'salas privadas en tiempo real' }}</span>
      <nav class="footer-links" aria-label="Legal, privacidad y contacto">
        <button type="button" class="footer-link" @click="legalDoc = 'privacy'">Privacidad</button>
        <button type="button" class="footer-link" @click="legalDoc = 'terms'">Términos</button>
        <button type="button" class="footer-link" @click="legalDoc = 'contact'">Contacto</button>
        <button type="button" class="footer-link" @click="legalDoc = 'adult'">+18</button>
      </nav>
      <button class="navpill subtle-pill" @click="leave.request">Inicio</button>
    </footer>

    <div v-if="leaveOpen" class="modal-backdrop">
      <div
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="leave-title"
        aria-describedby="leave-desc"
        @keydown="leave.onKeydown"
      >
        <p class="eyebrow">Antes de irte</p>
        <h2 id="leave-title" class="modal-title">¿Abandonar la sala?</h2>
        <p id="leave-desc" class="lede">Saldrás de la sala {{ room?.code ?? '' }} y dejarás de ocupar tu plaza. La partida seguirá sin ti.</p>
        <div class="modal-actions">
          <button ref="leaveCancelButton" type="button" class="cta ghost" @click="leave.cancel">Quedarme</button>
          <button ref="leaveConfirmButton" type="button" class="cta danger" :disabled="leaveBusy" @click="leave.confirm">Abandonar sala</button>
        </div>
      </div>
    </div>

    <div v-if="legalDoc" class="modal-backdrop">
      <div class="modal legal-modal" role="dialog" aria-modal="true" aria-labelledby="legal-title">
        <p class="eyebrow">Caos en la Mesa</p>
        <h2 id="legal-title" class="modal-title">{{ legalTitle }}</h2>
        <div class="legal-body">
          <template v-if="legalDoc === 'privacy'">
            <p><strong>Responsable:</strong> equipo del proyecto Caos en la Mesa. Contacto: <a class="legal-link" href="https://github.com/josexs/questions-app/issues" target="_blank" rel="noopener noreferrer">repositorio público del proyecto</a>.</p>
            <p>No necesitas cuenta ni correo: juegas con un alias.</p>
            <p>Durante la partida guardamos tu alias, tus respuestas (incluidas las de texto libre), tus votos y tu puntuación para poder mostrar la sala, los resultados y la clasificación. En modo +18 solo se guarda la confirmación de mayoría de edad necesaria para entrar a la sala.</p>
            <p><strong>Retención:</strong> las salas de espera inactivas caducan a las 24 horas y las salas terminadas o caducadas se eliminan a los 7 días. El historial de partidas archivado se conserva hasta 90 días y las valoraciones de preguntas se eliminan junto con su partida. La ventana de reconexión es de 2 minutos. Los registros técnicos del alojamiento pueden conservarse algo más.</p>
            <p>No usamos cookies publicitarias ni vendemos tus datos.</p>
          </template>
          <template v-else-if="legalDoc === 'terms'">
            <p>Caos en la Mesa es un juego de fiesta para entretenimiento. Se ofrece tal cual, sin garantía de disponibilidad continua.</p>
            <p>El anfitrión configura y empieza la partida; el servidor decide fases, votos y puntuaciones. Los votos son anónimos.</p>
            <p>Las respuestas de texto son tuyas y se muestran a los jugadores de la sala. No publiques contenido ilegal, amenazas, acoso ni datos personales de terceros.</p>
            <p>El modo +18 requiere ser mayor de edad. Podemos retirar salas o contenido que incumpla estas reglas.</p>
          </template>
          <template v-else-if="legalDoc === 'contact'">
            <p>Para soporte o sugerencias, abre una incidencia en el repositorio público del proyecto:</p>
            <p><a class="legal-link" href="https://github.com/josexs/questions-app" target="_blank" rel="noopener noreferrer">github.com/josexs/questions-app</a></p>
            <p>Indica solo el código de sala. No publiques alias, respuestas ni datos sensibles.</p>
          </template>
          <template v-else>
            <p>El modo Adulto (+18) es solo para personas mayores de edad.</p>
            <p>El anfitrión confirma que la partida es para mayores y cada participante debe aceptar el aviso antes de entrar. El contenido puede incluir humor sexual, lenguaje explícito u ofensivo.</p>
            <p>Si algo te incomoda, puedes salir de la sala en cualquier momento. No se tolera contenido sexual con menores, amenazas ni acoso.</p>
          </template>
        </div>
        <div class="modal-actions">
          <button type="button" class="cta ghost" @click="legalDoc = null">Cerrar</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app {
  --bg: #121018;
  --surface: #1f1b2b;
  --surface2: #2a2540;
  --ink: #f6f2e8;
  --muted: #b8b2c9;
  --acid: #ffd21f;
  --pink: #fb2b81;
  --violet: #c31efd;
  --orange: #ffb020;
  --line: rgba(255, 255, 255, 0.1);
  min-height: 100vh;
  background: var(--bg);
  color: var(--ink);
  font-family: 'DM Sans', system-ui, sans-serif;
  position: relative;
  /* clip (no hidden): hidden crearía un contenedor de scroll y rompería el
     sticky de la barra de acción de la partida. */
  overflow-x: clip;
}
/* Mientras se está en Admin se desactiva el pellizco en toda la superficie;
   el scroll (vertical y horizontal de los paneles) sigue permitido. */
.app.admin-zoom-locked { touch-action: pan-x pan-y; }
.bg-noise { position: fixed; inset: 0; background-image: radial-gradient(rgba(255,255,255,0.03) 1px, transparent 1px); background-size: 18px 18px; pointer-events: none; opacity: .5; }
.topbar { position: sticky; top: 0; z-index: 30; background: rgba(18,16,24,0.92); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); }
.topbar-home { display: none; }
.topbar-inner { display: flex; justify-content: space-between; align-items: center; gap: 12px; width: 100%; max-width: 1240px; margin: 0 auto; padding: 12px 16px; padding-top: calc(12px + env(safe-area-inset-top)); }
.topbar-admin .topbar-inner { max-width: none; }
.brand { display: flex; align-items: center; gap: 10px; background: none; border: 0; color: inherit; padding: 0; cursor: pointer; min-height: 44px; }
.top-status { display: flex; gap: 8px; align-items: center; }
.code-chip { background: rgba(255,210,31,.12); color: var(--acid); border: 1px solid rgba(255,210,31,.35); padding: 8px 12px; border-radius: 999px; font-weight: 800; font-size: .8rem; letter-spacing: .06em; }
.me-chip { color: var(--muted); font-weight: 700; font-size: .85rem; }
.rate-panel { margin-bottom: 12px; }
.rate-q { margin: 0 0 8px; font-weight: 800; }
.rate-row { display: flex; gap: 10px; flex-wrap: wrap; }
.rate-btn { flex: 1; min-width: 150px; background: rgba(255,255,255,.05); border: 1px solid var(--line); color: inherit; border-radius: 12px; padding: 10px 14px; font: inherit; font-weight: 700; cursor: pointer; }
.rate-btn.picked { border-color: var(--acid); background: rgba(255,210,31,.12); }
.rate-btn:disabled { opacity: .5; cursor: default; }
.banner { position: relative; z-index: 2; margin: 12px auto 0; width: calc(100% - 32px); max-width: 1180px; padding: 12px 16px; border-radius: 14px; font-weight: 600; display: flex; gap: 10px; align-items: center; justify-content: space-between; }
.error-banner { background: rgba(251,43,129,.12); border: 1px solid rgba(251,43,129,.4); }
.warn-banner { background: rgba(255,176,32,.1); border: 1px solid rgba(255,176,32,.4); }
.info-banner { background: rgba(125,211,252,.1); border: 1px solid rgba(125,211,252,.4); }
.tab-conflict-actions { display: flex; gap: 14px; flex-wrap: wrap; }
.ok-banner { background: rgba(255,210,31,.1); border: 1px solid rgba(255,210,31,.35); }
.link-btn { background: none; border: 0; color: inherit; text-decoration: underline; cursor: pointer; font: inherit; }
.screen { position: relative; z-index: 1; padding: 20px 16px 40px; max-width: 1180px; margin: 0 auto; width: 100%; }
.screen.admin { max-width: none; padding: 0; margin: 0; }
.screen.admin > .back { margin: 16px 24px 0; }
@media (max-width: 980px) {
  .screen.admin > .back { margin: 12px 12px 0; }
}
.screen.home { max-width: 1240px; padding-top: 20px; }
.eyebrow { color: var(--acid); font-weight: 700; text-transform: uppercase; letter-spacing: .14em; font-size: .74rem; margin: 0 0 10px; }
.display { font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; line-height: .95; letter-spacing: -.03em; font-size: clamp(2.2rem, 9vw, 5.2rem); margin: 0; }
.display.small { font-size: clamp(1.9rem, 7vw, 3.6rem); }
.acid { color: var(--acid); }
.pink { color: var(--pink); }
.lede { color: var(--muted); font-size: 1rem; line-height: 1.6; max-width: 640px; margin: 16px 0 0; }
.section-head { margin: 16px 0 24px; }
.section-head.narrow { max-width: 700px; }
.section-head.center { text-align: center; margin-left: auto; margin-right: auto; }
.section-head.center .lede { margin-left: auto; margin-right: auto; }
.compact-head { margin: 10px 0 16px; }
.cta { background: var(--acid); color: #121018; border: 0; padding: 14px 22px; border-radius: 14px; font-weight: 800; font-size: 1rem; cursor: pointer; min-height: 52px; box-shadow: 5px 5px 0 rgba(251,43,129,.55); transition: transform .12s, box-shadow .12s; font-family: 'Bricolage Grotesque', sans-serif; display: inline-flex; align-items: center; justify-content: center; text-align: center; }
.cta:hover:not(:disabled) { transform: translate(-2px,-2px); box-shadow: 7px 7px 0 rgba(251,43,129,.55); }
.cta:active:not(:disabled) { transform: translate(1px,1px); box-shadow: 2px 2px 0 rgba(251,43,129,.55); }
.cta:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; }
.cta.ghost { background: transparent; color: var(--ink); border: 2px solid rgba(255,255,255,.25); box-shadow: none; }
.cta.big { width: 100%; }
.full-mobile { width: 100%; }
.input { background: #14121c; color: var(--ink); border: 2px solid rgba(255,255,255,.14); border-radius: 14px; padding: 14px 16px; font: inherit; font-size: 16px; min-height: 52px; width: 100%; }
.input:focus { outline: none; border-color: var(--acid); box-shadow: 0 0 0 4px rgba(255,210,31,.12); }
.code-input-full { text-transform: uppercase; font-weight: 800; letter-spacing: .08em; }
.back { background: none; border: 0; color: var(--muted); font-weight: 700; padding: 10px 0; cursor: pointer; min-height: 44px; font-size: .95rem; }
.back:hover { color: var(--ink); }
.navpill { background: transparent; color: var(--muted); border: 1px solid var(--line); padding: 10px 14px; border-radius: 999px; font-weight: 700; font-size: .85rem; cursor: pointer; min-height: 44px; }
.navpill:hover { color: var(--ink); }
.hero { display: grid; gap: 14px; padding: 8px 0 0; align-items: start; }
.hero-copy { min-width: 0; }
@media (max-width: 759px) {
  .hero-copy { display: contents; }
  .hero .eyebrow { order: 0; }
  .hero-title { order: 1; }
  .hero .lede { order: 2; margin-top: 0; }
  .hero-cards { order: 3; }
  .hero-actions { order: 4; margin-top: 0; }
}
.hero .eyebrow { font-size: .68rem; line-height: 1.45; letter-spacing: .12em; margin-bottom: 8px; }
.hero-title { font-size: clamp(2.15rem, 8.8vw, 4.05rem); line-height: .97; letter-spacing: -.035em; }
.hero .lede { margin-top: 12px; font-size: .96rem; line-height: 1.55; max-width: 44ch; }
.hero-actions { display: flex; flex-direction: column; gap: 14px; margin-top: 18px; align-items: stretch; }
.join-card { background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.12); border-radius: 22px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.join-title { margin: 0; font-weight: 800; font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.15rem; }
.compact-field { margin-bottom: 0; gap: 6px; }
.field { display: flex; flex-direction: column; gap: 10px; margin-bottom: 20px; }
.field span { font-weight: 700; color: #e9e4f5; font-size: .95rem; }
.join-card .field span { font-size: .88rem; }
.small-check { font-size: .84rem; line-height: 1.4; color: #e6e1f2; gap: 10px; }
.check { display: flex; gap: 12px; align-items: flex-start; font-weight: 600; line-height: 1.45; }
.check input { width: 22px; height: 22px; margin-top: 1px; accent-color: var(--pink); flex-shrink: 0; }
.join-card .check { cursor: pointer; }
.join-card .cta.ghost { border-color: rgba(246,242,232,.32); color: var(--ink); background: rgba(255,255,255,.04); }
.join-card .cta.ghost:hover:not(:disabled) { border-color: var(--acid); color: var(--acid); background: rgba(255,210,31,.08); }
.join-card .cta.ghost:disabled { opacity: 1; color: #938ca7; border-color: rgba(255,255,255,.14); background: rgba(255,255,255,.025); box-shadow: none; cursor: not-allowed; }
/* Hero: composición de cartas */
.hero-cards { position: relative; min-height: 356px; margin-top: 4px; }
.hero-cards .hero-logo { position: absolute; display: block; left: 50%; top: 16px; transform: translateX(-50%); height: 150px; width: auto; max-width: 190px; border-radius: 22px; z-index: 1; filter: drop-shadow(0 18px 36px rgba(251,43,129,.3)); }
.hero-cards .glow { position: absolute; border-radius: 50%; filter: blur(46px); opacity: .5; pointer-events: none; }
.glow-a { width: 190px; height: 190px; background: var(--pink); left: 6%; top: 12%; }
.glow-b { width: 170px; height: 170px; background: var(--violet); right: 2%; bottom: 10%; }
.spark { position: absolute; color: var(--acid); font-size: 1.15rem; opacity: .9; }
.spark-a { right: 8%; top: 4%; transform: rotate(12deg); }
.spark-b { left: 3%; bottom: 14%; color: var(--pink); transform: rotate(-14deg); }
.float-card { position: absolute; border-radius: 18px; padding: 14px 16px; box-shadow: 0 18px 36px rgba(0,0,0,.4); }
.question-float { background: var(--acid); color: #121018; width: min(66%, 280px); left: 0; top: 146px; transform: rotate(-4deg); z-index: 2; }
.question-float p { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.12rem; font-weight: 800; line-height: 1.1; margin: 6px 0 0; }
.answer-float { background: var(--surface2); border: 1px solid rgba(255,255,255,.16); width: min(60%, 240px); right: 0; top: 244px; transform: rotate(5deg); z-index: 3; }
.answer-float p { font-size: .9rem; font-weight: 700; line-height: 1.3; margin: 6px 0 0; }
.vote-float { position: absolute; z-index: 4; left: 6%; bottom: 6px; background: rgba(31,27,43,.95); border: 1px solid rgba(255,210,31,.5); color: var(--acid); border-radius: 999px; padding: 8px 14px; font-weight: 800; font-size: .8rem; transform: rotate(-3deg); box-shadow: 0 10px 24px rgba(0,0,0,.35); }
.card-label { font-size: .62rem; font-weight: 800; letter-spacing: .12em; color: #4a5a10; display: block; }
.card-label.dark { color: var(--pink); }
.sticker { position: absolute; left: 2%; bottom: 50px; background: var(--pink); color: #121018; padding: 7px 12px; border-radius: 999px; font-weight: 800; font-size: .78rem; transform: rotate(-5deg); z-index: 5; }
.sticker2 { left: auto; right: 2%; top: 0; bottom: auto; background: var(--violet); color: white; padding: 7px 12px; font-size: .78rem; transform: rotate(7deg); }

/* Cinta tipográfica de marca */
.ticker { margin: 28px -16px 0; background: var(--acid); color: #121018; border-block: 2px solid #121018; overflow: hidden; transform: rotate(-1.2deg); }
.ticker-track { display: flex; gap: 22px; align-items: center; width: max-content; padding: 10px 0; animation: ticker 26s linear infinite; }
.ticker-track span { font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: 1rem; letter-spacing: .08em; white-space: nowrap; }
.ticker-track i { font-style: normal; font-size: .9rem; }
.ticker-track .t-pink { color: var(--pink); }
.ticker-track .t-violet { color: var(--violet); }
@keyframes ticker { to { transform: translateX(-50%); } }
@media (prefers-reduced-motion: reduce) {
  .ticker-track { animation: none; }
}

/* Secciones de contenido */
.section-title { margin: 36px 0 16px; }
.section-title .lede { margin-top: 10px; }
.demo-grid { display: grid; gap: 12px; }
.demo-scene { background: rgba(255,255,255,.03); border: 1px solid var(--line); border-radius: 20px; padding: 14px; display: grid; gap: 10px; align-content: start; min-width: 0; }
.scene-tag { font-size: .68rem; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; color: var(--acid); }
.scene-card { border-radius: 14px; padding: 12px 14px; }
.scene-q { background: var(--acid); color: #121018; transform: rotate(-1.5deg); }
.scene-q p { margin: 4px 0 0; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: 1rem; line-height: 1.2; }
.scene-stack { display: grid; gap: 6px; }
.mini-card { background: var(--surface2); border: 1px solid rgba(255,255,255,.14); border-radius: 12px; padding: 9px 12px; font-weight: 700; font-size: .84rem; }
.mc-a { transform: rotate(-1deg); }
.mc-b { transform: rotate(1.5deg); }
.mc-c { transform: rotate(-.5deg); }
.scene-votes { display: grid; gap: 6px; }
.vote-row { display: flex; justify-content: space-between; gap: 10px; align-items: center; background: rgba(255,255,255,.04); border: 1px solid var(--line); border-radius: 999px; padding: 7px 12px; font-size: .8rem; }
.vote-row strong { color: var(--pink); font-family: 'Bricolage Grotesque', sans-serif; }
.anon-chip { justify-self: start; background: rgba(195,30,253,.16); border: 1px solid rgba(195,30,253,.5); color: #e9a8ff; border-radius: 999px; padding: 4px 10px; font-size: .7rem; font-weight: 800; }
.scene-win { position: relative; background: linear-gradient(135deg, rgba(255,210,31,.16), rgba(251,43,129,.14)); border: 1px solid rgba(255,210,31,.55); }
.scene-win p { margin: 0; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: 1.02rem; }
.win-badge { position: absolute; right: 10px; top: -10px; background: var(--pink); color: #121018; border-radius: 999px; padding: 2px 10px; font-weight: 800; font-size: .8rem; transform: rotate(6deg); }
.win-sub { color: var(--muted); font-size: .72rem; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; }
.scene-cap { margin: 0; color: var(--muted); font-size: .78rem; line-height: 1.45; }

/* Modos */
.mode-showcase { display: grid; gap: 12px; }
.mode-block { border-radius: 22px; padding: 18px; border: 1px solid var(--line); display: grid; gap: 6px; align-content: start; transition: transform .15s, border-color .15s; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.mode-block .mode-emoji { font-size: 1.8rem; }
.mode-block .mode-name { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.3rem; font-weight: 800; }
.mode-block .mode-desc { color: var(--muted); }
.mode-block .mode-pick { margin-top: 4px; font-size: .72rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--acid); }
.mode-block:hover, .mode-block:focus-visible { transform: translateY(-2px); border-color: rgba(255,255,255,.35); outline: none; }
.mode-block.familiar { background: rgba(255,210,31,.08); border-color: rgba(255,210,31,.4); }
.mode-block.adult { background: rgba(251,43,129,.08); border-color: rgba(251,43,129,.45); }
.mode-block.chaos { background: rgba(195,30,253,.08); border-color: rgba(195,30,253,.45); }

/* Por qué engancha */
.why-grid { display: grid; gap: 0 24px; }
.why-item { border-top: 1px solid var(--line); padding: 14px 0; }
.why-item strong { display: block; font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.05rem; margin-bottom: 4px; }
.why-item p { margin: 0; color: var(--muted); font-size: .9rem; line-height: 1.5; }

/* CTA final */
.final-cta { position: relative; margin: 40px -16px 0; padding: 36px 16px; background: radial-gradient(120% 100% at 0% 0%, rgba(195,30,253,.18), transparent 55%), radial-gradient(100% 100% at 100% 100%, rgba(251,43,129,.2), transparent 55%); border-top: 1px solid var(--line); display: grid; gap: 12px; justify-items: start; overflow: hidden; }
.final-cta .display { font-size: clamp(2rem, 7vw, 3.4rem); margin: 0; }
.final-cta .lede { margin: 0; }
.big-cta { margin-top: 6px; }
.create-layout { display: grid; gap: 20px; }
.panel { background: rgba(31,27,43,.72); border: 1px solid var(--line); border-radius: 28px; padding: 20px; }
.field-row { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
.value { color: var(--acid); font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.3rem; }
.range { width: 100%; accent-color: var(--acid); min-height: 44px; cursor: pointer; }
.range-hints { display: flex; justify-content: space-between; color: var(--muted); font-size: .75rem; margin-top: -4px; }
.deck-hint { margin: 0 0 16px; }
.mode-cards { display: grid; gap: 12px; grid-template-columns: 1fr; }
.mode-card { background: #171420; border: 2px solid rgba(255,255,255,.1); color: var(--ink); padding: 16px; border-radius: 18px; text-align: left; cursor: pointer; min-height: 72px; }
.mode-card strong { display: block; font-size: 1.05rem; margin: 0 0 4px; font-family: 'Bricolage Grotesque', sans-serif; }
.mode-card small { color: var(--muted); line-height: 1.45; display: block; font-size: .88rem; }
.mode-card.selected { border-color: var(--acid); background: rgba(255,210,31,.06); box-shadow: inset 0 0 0 1px var(--acid); }
.mode-card.adult.selected { border-color: var(--pink); box-shadow: inset 0 0 0 1px var(--pink); background: rgba(251,43,129,.06); }
.mode-card.chaos.selected { border-color: var(--violet); box-shadow: inset 0 0 0 1px var(--violet); background: rgba(195,30,253,.08); }
.mode-emoji { font-size: 1.6rem; }
.adult-warning { background: rgba(251,43,129,.08); border: 1px solid rgba(251,43,129,.35); border-radius: 18px; padding: 16px; margin-bottom: 20px; }
.adult-warning p { color: var(--muted); margin: 8px 0 12px; line-height: 1.5; }
.lobby-head { display: grid; gap: 20px; margin: 10px 0 24px; align-items: end; }
.code-box { background: var(--acid); color: #121018; padding: 20px; border-radius: 24px; transform: rotate(-1deg); box-shadow: 8px 8px 0 rgba(251,43,129,.45); max-width: 100%; }
.code-label { font-size: .72rem; font-weight: 800; letter-spacing: .16em; }
.code-row { display: flex; gap: 12px; align-items: center; justify-content: space-between; margin-top: 8px; flex-wrap: wrap; }
.code { font-family: 'Bricolage Grotesque', sans-serif; font-size: clamp(2rem, 10vw, 3.4rem); line-height: 1; }
.copy-btn { background: #121018; color: var(--acid); border: 0; padding: 12px 16px; border-radius: 12px; font-weight: 800; cursor: pointer; min-height: 48px; min-width: 96px; }
.code-hint { margin: 12px 0 0; font-size: .82rem; font-weight: 600; opacity: .75; }
.invite-block { margin-top: 14px; display: grid; gap: 6px; }
.invite-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.invite-url { flex: 1 1 220px; min-width: 0; background: rgba(0,0,0,.18); border: 1px dashed rgba(18,16,24,.45); border-radius: 10px; padding: 8px 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .76rem; overflow-wrap: anywhere; }
.lobby-layout { display: grid; gap: 20px; }
.panel-head { display: flex; justify-content: space-between; gap: 12px; align-items: center; margin-bottom: 16px; flex-wrap: wrap; }
.panel-head h2 { margin: 0; font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.6rem; }
.count { color: var(--muted); font-size: 1rem; }
.live-dot { color: var(--acid); font-weight: 700; font-size: .85rem; }
.live-dot::before { content: ''; display: inline-block; width: 8px; height: 8px; background: var(--acid); border-radius: 50%; margin-right: 8px; box-shadow: 0 0 0 4px rgba(255,210,31,.15); vertical-align: middle; }
.players { display: flex; flex-direction: column; gap: 10px; }
.player-row { display: flex; align-items: center; gap: 12px; padding: 14px; background: rgba(255,255,255,.03); border: 1px solid rgba(255,255,255,.06); border-radius: 18px; min-width: 0; }
.player-row.you { border-color: rgba(255,210,31,.25); background: rgba(255,210,31,.04); }
.player-row.offline { opacity: .6; }
.avatar { width: 46px; height: 46px; border-radius: 16px; display: grid; place-items: center; font-size: 1rem; font-weight: 800; flex-shrink: 0; background: var(--surface2); color: var(--acid); font-family: 'Bricolage Grotesque', sans-serif; }
.player-meta { flex: 1; min-width: 0; }
.player-meta strong { display: block; font-size: .98rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.player-meta small { color: var(--muted); font-size: .83rem; }
.you-tag { color: var(--acid); font-weight: 800; white-space: nowrap; }
.player-tags { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; margin-left: auto; }
.tag { font-size: .62rem; font-weight: 800; letter-spacing: .06em; padding: 7px 9px; border-radius: 999px; background: rgba(255,255,255,.06); color: var(--muted); white-space: nowrap; }
.tag.host { background: rgba(255,176,32,.16); color: var(--orange); }
.tag.on { background: rgba(255,210,31,.1); color: var(--acid); }
.rules { display: flex; flex-direction: column; gap: 0; margin: 16px 0 22px; }
.rule { display: flex; gap: 14px; align-items: flex-start; padding: 14px 0; border-bottom: 1px dashed rgba(255,255,255,.1); }
.rule:last-child { border-bottom: 0; }
.rule span { font-size: 1.3rem; line-height: 1; margin-top: 2px; }
.rule strong { display: block; margin-bottom: 3px; }
.rule small { color: var(--muted); line-height: 1.45; }
.lobby-cta-wrap { margin-top: auto; display: flex; flex-direction: column; gap: 12px; }
.muted-note { color: var(--muted); font-size: .86rem; line-height: 1.55; margin: 14px 0 0; }
.submit-note { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.phase-top { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; margin-bottom: 16px; }
.compact-top { align-items: center; }
.phase-meta { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.pill { background: rgba(255,255,255,.06); border: 1px solid var(--line); padding: 10px 12px; border-radius: 999px; font-weight: 800; font-size: .7rem; letter-spacing: .06em; white-space: nowrap; }
.timer { background: var(--acid); color: #121018; padding: 10px 16px; border-radius: 16px; text-align: center; min-width: 96px; box-shadow: 5px 5px 0 rgba(251,43,129,.45); margin-left: auto; }
.timer.urgent { background: var(--pink); }
.timer.done { background: rgba(255,255,255,.08); color: var(--ink); box-shadow: none; }
.timer-label { display: block; font-size: .62rem; font-weight: 800; letter-spacing: .14em; }
.timer strong { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.7rem; line-height: 1; }
.question-stage { margin: 8px 0 20px; }
.question-card { background: var(--acid); color: #121018; padding: 24px 20px; border-radius: 28px; max-width: 900px; box-shadow: 8px 8px 0 rgba(195,30,253,.45); transform: rotate(-1deg); }
.question-text { font-family: 'Bricolage Grotesque', sans-serif; font-size: clamp(1.8rem, 6vw, 3.8rem); line-height: 1.04; font-weight: 800; margin: 14px 0 18px; letter-spacing: -.03em; }
.question-foot { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-weight: 700; font-size: .88rem; }
.answers-count { background: rgba(18,16,24,.12); padding: 6px 10px; border-radius: 999px; }
.area-head { margin-bottom: 14px; }
.row-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-end; }
.area-head h2 { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.6rem; margin: 0 0 4px; }
.area-head p { margin: 0; color: var(--muted); line-height: 1.5; }
.swipe-hint { color: var(--muted); font-size: .78rem; font-weight: 700; white-space: nowrap; padding-bottom: 4px; }
.sent-msg { color: var(--acid); font-weight: 700; line-height: 1.6; }
.options { display: grid; grid-auto-flow: column; grid-auto-columns: 78%; gap: 14px; overflow-x: auto; padding: 6px 2px 10px; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; }
.options::-webkit-scrollbar { height: 8px; }
.options::-webkit-scrollbar-thumb { background: rgba(255,255,255,.15); border-radius: 999px; }
.answer-card { background: #f6f2e8; color: #121018; border: 3px solid transparent; border-radius: 24px; padding: 20px; text-align: left; min-height: 168px; cursor: pointer; box-shadow: 0 10px 24px rgba(0,0,0,.2); transition: transform .14s, box-shadow .14s; position: relative; scroll-snap-align: start; display: flex; flex-direction: column; }
.answer-card:hover:not(:disabled) { transform: translateY(-4px); box-shadow: 0 18px 30px rgba(0,0,0,.28); }
.answer-card p { font-size: 1.12rem; line-height: 1.35; font-weight: 700; margin: 14px 0 0; }
.answer-card.selected { border-color: var(--pink); background: #fffaf0; box-shadow: 0 0 0 4px rgba(251,43,129,.2), 0 18px 30px rgba(0,0,0,.28); transform: translateY(-4px); }
.card-top-row { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; min-height: 28px; }
.pick-mark { display: inline-block; background: #121018; color: var(--acid); padding: 6px 10px; border-radius: 999px; font-size: .65rem; font-weight: 800; letter-spacing: .1em; white-space: nowrap; }
.pick-mark.pending { background: #fff; color: #121018; }
.free-text { margin-top: 18px; max-width: 720px; }
.textarea { min-height: 100px; resize: vertical; line-height: 1.5; }
.char-count { color: var(--muted); font-size: .78rem; text-align: right; }
.sticky-action { position: sticky; bottom: 0; z-index: 15; margin-top: 20px; padding: 12px 0 calc(8px + env(safe-area-inset-bottom)); background: linear-gradient(to top, rgba(18,16,24,1) 72%, rgba(18,16,24,0)); }
.sticky-action-inner { background: rgba(31,27,43,.96); border: 1px solid rgba(255,255,255,.12); border-radius: 22px; padding: 14px; display: flex; flex-direction: column; gap: 12px; box-shadow: 0 -8px 30px rgba(0,0,0,.2); backdrop-filter: blur(8px); }
.sticky-summary { min-width: 0; }
.sticky-label { display: block; color: var(--muted); font-size: .72rem; font-weight: 800; text-transform: uppercase; letter-spacing: .1em; margin-bottom: 4px; }
.sticky-text { display: block; font-size: .98rem; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.action-btn { width: 100%; }
.pending-voters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 16px; max-width: 100%; min-width: 0; }
.pending-label { color: var(--muted); font-size: .74rem; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; }
.pending-list { list-style: none; display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; min-width: 0; }
.pending-chip { background: rgba(255,255,255,.07); border: 2px solid rgba(255,255,255,.2); border-radius: 999px; padding: 4px 10px; font-size: .82rem; font-weight: 700; max-width: 100%; min-width: 0; overflow-wrap: anywhere; }
.pending-chip.offline { border-style: dashed; opacity: .7; }
.pending-offline { color: var(--muted); font-weight: 600; }
.pending-done { margin: 0; color: var(--muted); font-size: .86rem; }
.tally-list { display: grid; gap: 10px; margin-top: 12px; }
.tally-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 2px solid transparent; border-radius: 14px; background: rgba(255,255,255,.04); min-width: 0; }
.tally-row.top { border-color: var(--acid); background: rgba(255,210,31,.1); }
.tally-letter { flex: none; width: 26px; height: 26px; display: grid; place-items: center; border-radius: 50%; background: rgba(255,255,255,.12); font-weight: 800; font-size: .8rem; }
.tally-body { min-width: 0; flex: 1; }
.tally-text { margin: 0 0 6px; font-size: .9rem; line-height: 1.35; overflow-wrap: anywhere; }
.tally-bar-wrap { height: 6px; border-radius: 999px; background: rgba(255,255,255,.1); overflow: hidden; }
.tally-bar { height: 100%; border-radius: 999px; background: var(--acid); }
.tally-votes { flex: none; font-size: .8rem; font-weight: 700; color: var(--muted); white-space: nowrap; }
.vote-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; margin: 18px 0 8px; }
.vote-card { background: #f6f2e8; color: #121018; border: 3px solid transparent; border-radius: 22px; padding: 18px; text-align: left; cursor: pointer; box-shadow: 0 8px 20px rgba(0,0,0,.18); transition: transform .14s; min-width: 0; width: 100%; }
.vote-card:hover:not(:disabled) { transform: translateY(-2px); }
.vote-card.selected { border-color: var(--acid); box-shadow: 0 0 0 4px rgba(255,210,31,.2), 0 16px 26px rgba(0,0,0,.24); background: #fffdf5; }
.vote-card:disabled { cursor: default; opacity: .85; }
.vote-card p { font-size: 1.05rem; line-height: 1.4; font-weight: 700; margin: 12px 0 0; overflow-wrap: anywhere; }
.vote-card-top { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; min-height: 26px; }
.vote-card-foot { margin-top: 10px; }
.vote-count { color: #6f6783; font-weight: 700; font-size: .85rem; }
.winner-stage { text-align: center; padding: 6px 0 16px; }
.winner-title { margin-bottom: 20px; }
.winner-card-wrap { position: relative; max-width: 760px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
.winner-card { background: var(--acid); color: #121018; padding: 26px 20px; border-radius: 30px; box-shadow: 10px 10px 0 rgba(251,43,129,.5); transform: rotate(-1deg); position: relative; z-index: 2; text-align: left; }
.winner-card p { font-family: 'Bricolage Grotesque', sans-serif; font-size: clamp(1.7rem, 5.5vw, 3.2rem); line-height: 1.06; font-weight: 800; margin: 14px 0 0; overflow-wrap: anywhere; }
.winner-meta-row { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 18px; }
.points-badge { background: #121018; color: var(--acid); padding: 10px 16px; border-radius: 999px; font-weight: 800; white-space: nowrap; }
.confetti { position: absolute; inset: -20px 0 auto 0; height: 100%; pointer-events: none; z-index: 1; overflow: visible; }
.confetti-piece { position: absolute; top: 0; width: 12px; height: 18px; border-radius: 3px; animation: fall 1.8s ease-in infinite; opacity: .9; }
@keyframes fall { 0% { transform: translateY(-10px) rotate(0deg); opacity: 0; } 15% { opacity: 1; } 100% { transform: translateY(260px) rotate(260deg); opacity: 0; } }
.results-bottom { display: grid; gap: 20px; margin-top: 20px; align-items: start; }
.score-list { display: flex; flex-direction: column; gap: 10px; }
.score-row { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 12px; border-radius: 16px; background: rgba(255,255,255,.03); }
.score-row.top { background: rgba(255,210,31,.08); border: 1px solid rgba(255,210,31,.2); }
.score-row.you { outline: 1px solid rgba(251,43,129,.25); }
.rank { font-weight: 800; color: var(--muted); }
.score-name-wrap { min-width: 0; }
.score-name { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 6px; }
.score-bar-wrap { height: 8px; background: rgba(255,255,255,.08); border-radius: 999px; overflow: hidden; }
.score-bar { height: 100%; border-radius: 999px; min-width: 8px; background: var(--acid); }
.score-pts { text-align: right; font-weight: 800; color: var(--acid); white-space: nowrap; }
.action-row { display: flex; flex-direction: column; gap: 14px; margin-top: 16px; }
/* Pantalla final */
.final-stage { padding-top: 12px; }
.final-standings .score-row { grid-template-columns: 44px minmax(0, 1fr) auto; }
.tie-badge { display: inline-block; background: rgba(251,43,129,.14); border: 1px solid rgba(251,43,129,.4); color: #ff9ac4; border-radius: 999px; padding: 1px 8px; font-size: .66rem; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; vertical-align: middle; }
.rounds-summary { padding: 0; }
.rounds-summary > summary { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 16px 18px; cursor: pointer; list-style: none; font-weight: 800; font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.05rem; }
.rounds-summary > summary::-webkit-details-marker { display: none; }
.rounds-summary > summary .muted-note { margin: 0; font-weight: 600; }
.rounds-summary[open] > summary { border-bottom: 1px solid var(--line); }
.summary-rounds { list-style: none; margin: 0; padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 12px; }
.summary-round { display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 10px; align-items: start; }
.summary-round-n { font-weight: 800; color: var(--acid); font-size: .8rem; padding-top: 2px; }
.summary-round-body { min-width: 0; display: grid; gap: 4px; }
.summary-question { margin: 0; color: var(--muted); font-size: .82rem; line-height: 1.35; overflow-wrap: anywhere; }
.summary-answer { margin: 0; line-height: 1.4; overflow-wrap: anywhere; }
.summary-votes { color: var(--muted); font-size: .8rem; font-weight: 700; white-space: nowrap; }
.final-actions .muted-note { margin: 0; }
.waiting-host { padding: 12px 14px; border-radius: 14px; background: rgba(255,255,255,.03); border: 1px dashed var(--line); text-align: center; }
@media (min-width: 760px) {
  .rounds-summary > summary { padding: 18px 22px; }
  .summary-rounds { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 22px; padding: 16px 22px 20px; }
  .final-standings .score-row { padding: 14px 16px; }
}
.next-panel h3 { font-family: 'Bricolage Grotesque', sans-serif; font-size: 2rem; margin: 6px 0 8px; }
.next-panel .cta { margin-top: 14px; }
.footer { position: relative; z-index: 1; padding: 20px 16px calc(16px + env(safe-area-inset-bottom)); max-width: 1180px; margin: 0 auto; display: flex; gap: 16px; justify-content: space-between; align-items: center; flex-wrap: wrap; color: var(--muted); font-size: .9rem; border-top: 1px solid var(--line); }
.footer-links { display: flex; gap: 4px 14px; flex-wrap: wrap; align-items: center; }
.footer-link { background: none; border: 0; color: inherit; font: inherit; padding: 4px 0; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.footer-link:hover, .footer-link:focus-visible { color: var(--ink); }
.legal-modal { max-height: min(82vh, 720px); overflow: auto; }
.legal-body { display: grid; gap: 10px; line-height: 1.5; }
.legal-body p { margin: 0; }
.legal-link { color: var(--acid); overflow-wrap: anywhere; }
@media (min-width: 760px) {
  .screen { padding: 32px 28px 56px; }
  .topbar-inner { padding-left: 28px; padding-right: 28px; }
  .screen.home { padding-top: 36px; }
  .banner { width: calc(100% - 56px); }
  .hero { grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr); gap: clamp(28px, 4vw, 52px); padding: 10px 0 0; align-items: center; }
  .hero-title { font-size: clamp(2.5rem, 5.2vw, 4.05rem); }
  .hero .eyebrow { font-size: .72rem; margin-bottom: 10px; }
  .hero .lede { margin-top: 16px; font-size: 1rem; line-height: 1.6; max-width: 56ch; }
  .hero-actions { margin-top: 22px; gap: 14px; }
  .join-card { width: 100%; max-width: none; padding: 20px; gap: 14px; }
  .join-card .compact-field { gap: 7px; }
  .join-card .field span { font-size: .92rem; }
  .small-check { font-size: .86rem; }
  .hero-cards { min-height: 480px; margin-top: 0; }
  .topbar-home { display: none; }
  .hero-cards .hero-logo { display: block; position: absolute; left: 50%; z-index: 1; height: clamp(180px, 22vw, 320px); max-width: 380px; top: 50%; transform: translate(-50%, -50%); border-radius: 26px; filter: drop-shadow(0 22px 44px rgba(251,43,129,.3)); }
  .float-card { border-radius: 22px; padding: 20px 22px; }
  .question-float { width: min(52%, 300px); left: 0; top: 0; }
  .question-float p { font-size: clamp(1.15rem, 1.6vw, 1.6rem); line-height: 1.08; margin-top: 8px; }
  .answer-float { width: min(48%, 270px); right: 0; top: auto; bottom: 0; border-width: 2px; }
  .answer-float p { font-size: clamp(.85rem, 1.05vw, 1.02rem); margin-top: 8px; }
  .vote-float { left: 2%; bottom: 10px; padding: 9px 14px; font-size: .84rem; }
  .card-label { font-size: .66rem; letter-spacing: .14em; }
  .sticker { left: 2%; bottom: 56px; padding: 8px 13px; font-size: .82rem; transform: rotate(-6deg); }
  .sticker2 { left: auto; bottom: auto; right: 1%; top: 0; padding: 8px 13px; font-size: .8rem; transform: rotate(8deg); }
  .glow-a { width: 300px; height: 300px; }
  .glow-b { width: 260px; height: 260px; }
  .ticker { margin-left: -28px; margin-right: -28px; }
  .ticker-track span { font-size: 1.15rem; }
  .demo-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .mode-showcase { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .mode-block { padding: 22px; min-height: 150px; }
  .why-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .final-cta { margin-left: -28px; margin-right: -28px; padding: 56px 28px; }
  .hero-actions .cta.full-mobile { width: auto; align-self: flex-start; }
  .hero-actions > .cta.full-mobile { min-width: 220px; }
  .hero-actions .join-card .cta.full-mobile { width: 100%; }
  .create-layout { grid-template-columns: 1fr; max-width: none; }
  .screen.create { max-width: 760px; }
  .mode-cards { grid-template-columns: repeat(3, 1fr); }
  .lobby-head { grid-template-columns: 1.2fr .8fr; }
  .lobby-layout { grid-template-columns: 1.2fr .8fr; }
  .options { grid-auto-flow: row; grid-auto-columns: unset; grid-template-columns: repeat(3, minmax(0, 1fr)); overflow: visible; padding: 0; }
  .swipe-hint { display: none; }
  .vote-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .results-bottom { grid-template-columns: 1.2fr .8fr; }
  .sticky-action-inner { flex-direction: row; align-items: center; justify-content: space-between; }
  .action-btn { width: auto; min-width: 240px; }
}
@media (min-width: 1100px) {
  .demo-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (max-width: 420px) {
  .score-row { grid-template-columns: 30px minmax(0, 1fr) auto; gap: 8px; padding: 10px; }
  .topbar-inner { padding: 10px 16px; padding-top: calc(10px + env(safe-area-inset-top)); }
  .code { font-size: 2.2rem; }
  .question-card { padding: 20px 16px; }
  .winner-card { padding: 22px 16px; }
}
@media (max-width: 360px) {
  .options { grid-auto-columns: 86%; }
  .display { font-size: 2rem; }
  .timer { min-width: 84px; padding: 10px 12px; }
  .timer strong { font-size: 1.45rem; }
}
/* Confirmación de abandono: hoja inferior en móvil, tarjeta centrada en escritorio. */
.modal-backdrop { position: fixed; inset: 0; z-index: 60; background: rgba(8,7,12,.72); display: flex; align-items: flex-end; justify-content: center; padding: 16px; padding-bottom: calc(16px + env(safe-area-inset-bottom)); }
.modal { background: var(--surface); border: 1px solid var(--line); border-radius: 28px; padding: 24px; width: 100%; max-width: 520px; box-shadow: 0 20px 60px rgba(0,0,0,.45); }
.modal-title { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.8rem; margin: 0 0 8px; }
.modal-actions { display: flex; flex-direction: column; gap: 10px; margin-top: 20px; }
.cta.danger { background: var(--pink); color: #121018; box-shadow: 5px 5px 0 rgba(255,210,31,.45); }
@media (min-width: 640px) {
  .modal-backdrop { align-items: center; }
  .modal-actions { flex-direction: row; justify-content: flex-end; }
}
</style>
