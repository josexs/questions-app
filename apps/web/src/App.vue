<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { appConfig } from './config';
import { RoomSocket } from './ws';
import { fetchReady } from './health';
import {
  FAILED_MESSAGE,
  FALLBACK_DECK_INFO,
  HEALTH_TIMEOUT_MS,
  OFFLINE_ACTION_MESSAGE,
  WAKING_MESSAGE,
  bootDiagnosticCode,
  bootFailureMessage,
  createBackendBoot,
  createWarmup,
  decideGameResume,
  readDeckCache,
  reconnectResync,
  reconcileBootPhaseOnStatus,
  resolveDeckInfo,
  settlePendingEntry,
  writeDeckCache,
} from './connection';
import BrandMark from './components/BrandMark.vue';
import {
  JOIN_TIMEOUT_MESSAGE,
  JOIN_TIMEOUT_MS,
  JOIN_WAIT_MESSAGE,
  JOIN_WAIT_TIMEOUT_MS,
  MATCH_FINISHED_NOTICE,
  RESTORE_TRANSPORT_WAIT_MS,
  canShowMatchNotice,
  classifyEntrySuccess,
  classifyRoomError,
  createJoinWaiter,
  createPendingRestore,
  deadRoomEntryOutcome,
  decideErrorResponse,
  isCreateError,
  isJoinWaitTimeoutMessage,
  isRestoreDetached,
  isSessionCleanupCode,
  isStaleTransportError,
  inviteCodeBeforeLeavingAdmin,
  markRestoreSent,
  parseInviteCode,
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
import { questionHistoryPayload, recordQuestion } from './questionHistory';
import { ClockSync } from './server-clock';
import { LivenessWatchdog } from './liveness';
import { changedFields, draftFromConfig } from './lobby-config';
import { errorText } from './errors';
import { navigationKey } from './navigation';
import { isAdminPath, navigate, parseJoinCodeFromPath, resolveRoute } from './router';
import { createOnceResources } from './once-resources';
import HomeScreen from './screens/HomeScreen.vue';
import JoinScreen from './screens/JoinScreen.vue';
import CreateScreen from './screens/CreateScreen.vue';
import LobbyScreen from './screens/LobbyScreen.vue';
import GameScreen from './screens/GameScreen.vue';
import { reactiveRefs } from './reactive-refs';
import { useHistory } from './composables/useHistory';
import { useWebSocket } from './composables/useWebSocket';
import { useSession } from './composables/useSession';
import { activeEligibleIds, activeVoteProgress, canConfirmVote, pendingVoters, selfVoteAllowed, voteCountsVisible, voteMark, votesLabel } from './voting';
import { answerSubmissionMessage, createSubmissionTimers, idleSubmissions, resetSubmissions, submissionDisconnected, submissionExpired, submissionError, submissionRequestId, submissionSent, submissionStateReceived, voteSubmissionMessage, type SubmissionOutcome, type SubmissionState } from './action-state';
import { attemptHostAction, hostActionDisconnected, hostActionError, hostActionExpired, hostActionStateReceived, hostRequestId, idleHostAction, resetHostAction, type HostActionKind, type HostActionState, type HostOutcome } from './host-action-state';
import { attemptRatingAction, idleRatingAction, idleRatingQuery, ratingActionConfirmed, ratingActionDisconnected, ratingActionError, ratingActionExpired, ratingQueryInvalidated, ratingQueryReceived, ratingQueryRequestId, ratingQueryStarted, ratingRequestId, resetRatingAction, type RatingActionState, type RatingOutcome, type RatingQueryState } from './rating-action-state';
import { createActionTimers } from './action-timers';
import { useLeaveConfirmation } from './leave-confirmation';
import { ratingScopeKey, shouldShowRating, type RatingValue } from './ratings';
import { championTitle, championRows, featuredRounds, rankByScore, roundHasTie, standingRows, tallyRows, winnerRows } from './results';
import { inviteLink, inviteShareText, whatsappShareUrl, resultShareText } from './invite';
import { qrToDataUrlAsync } from './qr';
import { drawResultImage } from './result-image';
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
type RoundMutator = 'surprise_x2' | 'double_vote' | 'mandatory_free_text';
type PublicRound = {
  roundIndex: number;
  question: { id: string; text: string; responseFormat: 'cards' | 'free_text' | 'hybrid' };
  /** Conjunto elegible de la unidad activa: idéntico para todos, sin autores. */
  offeredAnswers: OfferedAnswer[];
  /** Si la unidad admite respuesta libre además de elegir carta. */
  allowFreeText: boolean;
  /** Mutador de modo Caos activo en esta ronda (null si no aplica). */
  mutator: RoundMutator | null;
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

const { view, legalDoc, legalTitle, replacePath } = useHistory();

function goHome() {
  const fromAdmin = view.value === 'admin';
  joinFormError.value = null;
  error.value = null;
  dropPendingCreate();
  view.value = 'home';
  // En administración no hay listener de ubicación activo: si la ruta es una
  // invitación (/join/CODE o #/join/CODE legacy) hay que aplicarla antes de
  // reescribirla, o se perdería.
  const invite = inviteCodeBeforeLeavingAdmin(fromAdmin, { pathname: window.location.pathname, hash: window.location.hash });
  if (invite) {
    applyInviteCode(invite);
  } else {
    replacePath('/');
  }
  // Volver del Studio reanuda el juego: si el socket nunca llegó a abrirse
  // (entrada directa en /admin) o se cayó mientras tanto, se reconecta aquí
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
/** Demo en solitario: ruta limpia /demo (SPA, sin recarga). */
function goDemo() {
  navigate('/demo');
}
const loading = ref(false);
const actionLoading = ref(false);
const error = ref<string | null>(null);
const joinFormError = ref<string | null>(null);
const notice = ref<string | null>(null);
/** Aviso discreto de una entrada rechazada, visible para el anfitrión. */
const joinNotice = ref<string | null>(null);
let joinNoticeTimer: number | null = null;
const pendingEntry = ref<'create' | 'join' | null>(null);
const now = ref(Date.now());
const {
  socket,
  liveness,
  clockSync,
  backendBoot,
  connected,
  bootPhase,
  bootErrorCode,
  bootAttempts,
  BOOT_AUTO_RETRY_MS,
  warmBackendOnce,
  clearBootAutoRetry,
  hasBootAutoRetry,
  setBootAutoRetry,
  markBootStarted,
  resetBootSuccess,
  markBootFailure,
  startClockPing,
  stopClockPing,
} = useWebSocket(reqId);
const room = ref<Room | null>(null);
const me = ref<{ playerId: string; roomCode: string; sessionToken: string; alias: string } | null>(null);
const match = ref<PublicMatch | null>(null);
const lastRoundIndex = ref(-1);
const selectedAnswer = ref<string | null>(null);
const votedId = ref<string | null>(null);
const mySubmittedAnswerText = ref<string | null>(null);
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
const deckInfo = ref<Array<{ mode: string; questions: number; answers: number }>>(readDeckCache(localStorage) ?? []);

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
const timedOutJoinRequestIds = new Set<string>();
const ignoredEntryRequestIds = new Set<string>();
// Timeout de la vista "Entrando…": 20 s con cancelación real (se descarta al
// confirmar, al error, al cancelar o al salir de la vista).
const joinWait = createJoinWaiter({
  setTimer: (callback, ms) => window.setTimeout(callback, ms),
  clearTimer: (id) => window.clearTimeout(id),
});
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
const { sessionRequestLog, loadSession } = useSession();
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

function clearJoinWait() {
  joinWait.cancel();
}
function armJoinWait(onExpire: () => void) {
  joinWait.start(onExpire);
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
  cancelPendingJoinWork();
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

const inviteModeLabel = computed(() => {
  if (inviteRoomMode.value === 'adult') return 'Adulto +18';
  if (inviteRoomMode.value === 'chaos') return 'Caos';
  if (inviteRoomMode.value === 'familiar') return 'Familiar';
  return null;
});

const joinInviteDisabled = computed(() => {
  if (loading.value) return true;
  if (!form.code.trim() || !form.alias.trim()) return true;
  if (joinFromInvite.value && inviteRoomMode.value === 'adult' && !joinAdultAccepted.value) return true;
  return false;
});

function leaveJoinInvite() {
  error.value = null;
  joinFromInvite.value = false;
  inviteRoomMode.value = null;
  joinAdultAccepted.value = false;
  form.code = '';
  replacePath('/');
  view.value = 'home';
}

function applyInviteCode(code: string | null): boolean {
  if (!code) return false;
  // No interrumpir una sesión activa en lobby/partida.
  if (view.value === 'lobby' || view.value === 'game') return false;
  form.code = code;
  joinFromInvite.value = true;
  joinAdultAccepted.value = false;
  inviteRoomMode.value = null;
  void fetchInviteRoomMode(code);
  error.value = null;
  notice.value = null;
  view.value = 'joinInvite';
  replacePath(`/join/${encodeURIComponent(code)}`);
  return true;
}
function applyInviteLocation(): boolean {
  return applyInviteCode(parseJoinCodeFromPath(window.location.pathname) ?? parseInviteCode(window.location.hash));
}

const isHost = computed(() => !!room.value && !!me.value && room.value.hostPlayerId === me.value.playerId);
const joinWaitTimedOut = computed(() => isJoinWaitTimeoutMessage(error.value));
const connectedPlayers = computed(() => room.value?.players.filter((p) => p.connectionStatus === 'connected') ?? []);
const effectiveDeckInfo = computed(() => resolveDeckInfo(deckInfo.value, localStorage));
const deckForMode = computed(() => effectiveDeckInfo.value.find((d) => d.mode === createMode.value) ?? null);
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
  resultsSeconds: 15, mode: 'familiar', adultHostConfirmed: false,
});
const deckForDraftMode = computed(() => effectiveDeckInfo.value.find((d) => d.mode === configDraft.mode) ?? null);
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

const myRevealedAnswerId = computed(() => {
  if (!round.value || !mySubmittedAnswerText.value) return null;
  const text = mySubmittedAnswerText.value;
  const matches = round.value.revealedAnswers.filter((a) => a.text === text);
  const first = matches[0];
  return matches.length === 1 && first ? first.anonymousId : null;
});
const isVotingOwnAnswer = computed(() => !!myRevealedAnswerId.value && votedId.value === myRevealedAnswerId.value);
const canSubmit = computed(() => {
  if (!round.value || phase.value !== 'collecting_responses' || iSubmitted.value) return false;
  // Mutador de Caos: esta ronda obliga a responder con texto libre.
  if (round.value.mutator === 'mandatory_free_text') return freeText.value.trim().length > 0;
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
    let successKind = classifyEntrySuccess({
      incomingRequestId,
      ignored: ignoredEntryRequestIds,
      consumed: consumedEntryResponseIds,
      pendingJoinRequestId: pendingJoinRequestId.value,
      pendingCreateRequestId: pendingCreateRequestId.value,
      restoring: restoringSession.value,
      restoreRequestId: pendingRestoreRequestId.value,
      pendingRebindRequestId: pendingRebindRequestId.value,
    });
    // Un join que agotó el timeout local pero el servidor confirmó tarde se
    // acepta como entrada real solo si no hay un nuevo intento en curso.
    if (successKind !== 'ignored' && typeof incomingRequestId === 'string' && timedOutJoinRequestIds.has(incomingRequestId)) {
      if (pendingJoinRequestId.value === null && pendingCreateRequestId.value === null) {
        successKind = 'entry';
      } else {
        ignoredEntryRequestIds.add(incomingRequestId);
        successKind = 'ignored';
      }
      timedOutJoinRequestIds.delete(incomingRequestId);
    }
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
    clearJoinWait();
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
    match.value = null; selectedAnswer.value = null; votedId.value = null; mySubmittedAnswerText.value = null; freeText.value = '';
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
    // Cada pregunta vista se registra en el historial local del dispositivo
    // por modo. Se envía al crear la sala para evitar repeticiones entre
    // partidas; solo contiene ids, nunca alias ni datos de sesión.
    if (match.value?.round) {
      recordQuestion(match.value.config.mode, match.value.round.question.id);
    }
    // Match broadcasts update data only. They must not override explicit navigation
    // (e.g. the player choosing Inicio while the server keeps broadcasting state).
    // Enter the game automatically only while transitioning from the lobby.
    if (match.value && view.value === 'lobby') enterGameView();
    // New round started: reset local selections (roundIndex est estable por ronda).
    if (match.value?.round && match.value.round.roundIndex !== lastRoundIndex.value) {
      lastRoundIndex.value = match.value.round.roundIndex;
      selectedAnswer.value = null; votedId.value = null; freeText.value = ''; mySubmittedAnswerText.value = null;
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
    if (Array.isArray(msg.payload?.decks)) {
      deckInfo.value = msg.payload.decks;
      writeDeckCache(localStorage, msg.payload.decks);
    }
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
      clearJoinWait();
      pendingJoinRequestId.value = null;
      loading.value = false; actionLoading.value = false;
      const msgText = errorText(code, msg.payload?.message);
      const saved = loadSession();
      const sameSavedRoom =
        !!saved?.sessionToken &&
        !!saved?.roomCode &&
        saved.roomCode.toUpperCase() === form.code.trim().toUpperCase();
      const sameSavedAlias =
        !!saved?.alias &&
        saved.alias.trim().toLocaleLowerCase() === form.alias.trim().toLocaleLowerCase();
      if (code === 'DUPLICATE_ALIAS' && sameSavedRoom && sameSavedAlias) {
        // Tiene token local de esta sala/alias: ofrecer recuperar en vez de callejón sin salida.
        restoreOffer.value = { roomCode: saved.roomCode, alias: saved.alias || form.alias };
        notice.value = 'Ese alias ya está en uso en esta sala. Si eres tú, pulsa Reanudar para recuperar tu sesión.';
        joinFormError.value = null;
        error.value = null;
      } else if (code === 'DUPLICATE_ALIAS') {
        joinFormError.value = `${msgText} Prueba con otro alias.`;
        error.value = null;
      } else {
        joinFormError.value = msgText;
        error.value = null;
      }
      view.value = joinFromInvite.value && form.code.trim() ? 'joinInvite' : 'home';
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

function scheduleBootAutoRetry() {
  clearBootAutoRetry();
  if (bootAttempts.value >= 10) {
    // Tras muchos intentos dejamos el botón manual visible, pero ya se ha
    // reintentado automáticamente (no fue el único recurso a los 90 s).
    bootPhase.value = 'failed';
    return;
  }
  const delay = BOOT_AUTO_RETRY_MS[Math.min(bootAttempts.value - 1, BOOT_AUTO_RETRY_MS.length - 1)] ?? 20000;
  // Mantener estado visible de espera (con código de diagnóstico) mientras el
  // reintento automático llega; no dejar un callejón sin salida.
  bootPhase.value = 'waking';
  setBootAutoRetry(() => {
    clearBootAutoRetry();
    if (socket.connected || bootPhase.value === 'connecting') return;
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
  // Bounded boot with visible phases: an HTTP /ready probe (with backoff)
  // wakes a suspended Render instance, and only after it answers is the
  // WebSocket opened. On failure it auto-retries with backoff (no manual loop).
  if (socket.connected) {
    resetBootSuccess();
    return;
  }
  clearBootAutoRetry();
  markBootStarted();
  bootPhase.value = 'connecting';
  try {
    await backendBoot.boot();
    resetBootSuccess();
  } catch {
    const coldStart = markBootFailure();
    scheduleBootAutoRetry();
    if (!coldStart) {
      // El servidor ya respondió /ready: el fallo es de WebSocket/conexión,
      // no de arranque en frío. Se muestra error visible pero el reintento
      // automático sigue programado.
      bootPhase.value = 'failed';
    }
  }
}

function retryConnection() {
  if (bootPhase.value === 'connecting') return;
  // Durante la espera entre reintentos automáticos (waking + timer pendiente)
  // se permite forzar un reintento manual; si hay sondeo en curso, no.
  if (bootPhase.value === 'waking' && !hasBootAutoRetry()) return;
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
  if (view.value !== 'joinInvite') view.value = 'home';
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
  // No dejar timers/intentos de entrada vivos al cambiar de identidad.
  cancelPendingJoinWork();
  dropPendingCreate();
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
  applyInviteLocation();
  gameResources.ensureClock(() => {
    now.value = Date.now();
    // Un salto del reloj de pared invalida las muestras: pedir una nueva.
    if (clockSync.checkClock(now.value, performance.now())) clockSync.ping();
  });
  gameResources.ensureLocationListener(applyInviteLocation);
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
  // Warm-up no bloqueante (deduplicado): despierta Render desde la primera
  // carga en portada, demo o enlace de invitación sin bloquear navegación.
  void warmBackendOnce();
  startClockPing();

  const route = resolveRoute(window.location.pathname);

  if (route.name === 'admin') {
    // El Studio es HTTP-only: se mantiene sin abrir WebSocket. Al volver,
    // goHome() reanuda el juego con resumeGameSession().
    view.value = 'admin';
    return;
  }

  if (route.name === 'join') {
    applyInviteCode(route.code);
  } else if (route.name === 'unknown') {
    // Ruta desconocida: comportamiento claro (sin portada silenciosa).
    view.value = 'home';
    error.value = `Ruta no encontrada: ${route.path}`;
    replacePath('/');
  }

  await resumeGameSession();
});
onUnmounted(() => {
  stopClockPing();
  releaseZoomLock?.();
  releaseZoomLock = null;
  window.removeEventListener('popstate', onRoomBackGuard);
  gameResources.dispose();
  clearJoinWait();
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
    if (!connected.value) void ensureSocket();
    return;
  }
  if (createMode.value === 'adult' && !createAdultConfirmed.value) {
    error.value = 'Confirma que la partida es para mayores de 18.';
    return;
  }
  // Identidad nueva explícita: si esta pestaña se desvinculó ("Entrar como
  // otro"), no debe quedar bloqueada por el lock de la sesión compartida.
  // En el resto de casos se mantiene la exclusividad entre pestañas.
  if (!isRestoreDetached(sessionStorage) && !(await claimTabForSession())) return;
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
      recentQuestionIdsByMode: questionHistoryPayload(),
      config: {
        maxPlayers: Number(form.maxPlayers), rounds: Number(form.rounds),
        // Legado (Fase G): el motor ignora handSize; se conserva por compatibilidad.
        handSize: 7,
        answerSeconds: Number(form.answerSeconds), voteSeconds: Number(form.voteSeconds),
        resultsSeconds: 15,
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
function startJoinAttempt() {
  joinFormError.value = null;
  error.value = null;
  loading.value = true;
  actionLoading.value = false;
  // Mantener formulario visible (evita salto de layout); el loading da feedback.
  const keepForm = view.value === 'home' || view.value === 'joinInvite';
  if (!keepForm) view.value = 'join';
  const rid = reqId();
  pendingJoinRequestId.value = rid;
  clearJoinWait();
  // 20 s máximo de la vista "Entrando…". Sin veredicto se muestra el mensaje
  // exacto y se permite reintentar. Si el servidor confirma tarde, se acepta
  // (no se duplica la entrada: el rid sigue siendo único).
  armJoinWait(() => {
    if (pendingJoinRequestId.value !== rid) return;
    timedOutJoinRequestIds.add(rid);
    pendingJoinRequestId.value = null;
    loading.value = false;
    actionLoading.value = false;
    if (view.value === 'home' || view.value === 'joinInvite') {
      joinFormError.value = JOIN_WAIT_MESSAGE;
    } else {
      error.value = JOIN_WAIT_MESSAGE;
    }
  });
  cancelPendingRestoreForEntry();
  const sent = socket.send({
    v: '1.0', type: 'room.join', requestId: rid,
    payload: { code: form.code.trim().toUpperCase(), alias: form.alias, adultAccepted: joinAdultAccepted.value },
  });
  if (!sent) {
    // El transporte se cortó entre la comprobación y el envío: no dejar
    // "Entrando…" ni duplicar. Se reintenta cuando haya transporte de nuevo.
    clearJoinWait();
    ignoredEntryRequestIds.add(rid);
    pendingJoinRequestId.value = null;
    loading.value = false;
    pendingEntry.value = 'join';
    void ensureSocket();
  }
}

async function joinRoom() {
  if (!form.code.trim() || !form.alias.trim() || loading.value) return;
  if (bootPhase.value !== 'ready' || !connected.value) {
    pendingEntry.value = 'join';
    joinFormError.value = null;
    error.value = null;
    if (!connected.value) void ensureSocket();
    return;
  }
  // Identidad nueva explícita: si esta pestaña se desvinculó ("Entrar como
  // otro"), no debe quedar bloqueada por el lock de la sesión compartida.
  // En el resto de casos se mantiene la exclusividad entre pestañas.
  if (!isRestoreDetached(sessionStorage) && !(await claimTabForSession())) return;
  startJoinAttempt();
}

/** Cancela un intento de entrada en curso y su timer; no cambia de vista. */
function cancelPendingJoinWork() {
  clearJoinWait();
  if (pendingJoinRequestId.value) ignoredEntryRequestIds.add(pendingJoinRequestId.value);
  pendingJoinRequestId.value = null;
  loading.value = false;
  actionLoading.value = false;
}

function cancelJoin() {
  // Cancel cleanly: late answers to this attempt must never alter the UI.
  cancelPendingJoinWork();
  joinFormError.value = null;
  error.value = null;
  view.value = joinFromInvite.value && form.code.trim() ? 'joinInvite' : 'home';
}

async function retryJoin() {
  if (loading.value || pendingJoinRequestId.value) return;
  if (!form.code.trim() || !form.alias.trim()) return;
  if (bootPhase.value !== 'ready' || !connected.value) {
    pendingEntry.value = 'join';
    joinFormError.value = null;
    error.value = null;
    if (!connected.value) void ensureSocket();
    return;
  }
  if (!isRestoreDetached(sessionStorage) && !(await claimTabForSession())) return;
  startJoinAttempt();
}

function cancelPendingEntry() {
  cancelPendingJoinWork();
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
  // Una entrada encolada sigue viva en home, joinInvite y join; se cancela
  // solo si el usuario va a otra vista (create, admin, etc.).
  if (pendingEntry.value === 'join'
    && current !== 'home' && current !== 'joinInvite' && current !== 'join') {
    pendingEntry.value = null;
  }
  // Salir de "Entrando…" con una entrada en vuelo: cancela el intento y su
  // timer para que no pueda pintar un timeout tardío sobre el nuevo estado.
  if (current !== 'join' && pendingJoinRequestId.value !== null) cancelPendingJoinWork();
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

// Atrás del navegador en lobby/partida: confirma antes de abandonar (CAOS-2).
let roomHistoryGuard = false;
function markRoomHistoryGuard() {
  if (roomHistoryGuard || (view.value !== 'lobby' && view.value !== 'game')) return;
  const prev = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
  window.history.pushState({ ...prev, roomGuard: true }, '', window.location.href);
  roomHistoryGuard = true;
}
function clearRoomHistoryGuard() { roomHistoryGuard = false; }
function onRoomBackGuard(event: PopStateEvent) {
  if (view.value !== 'lobby' && view.value !== 'game') {
    roomHistoryGuard = false;
    return;
  }
  const state = event.state as { roomGuard?: boolean } | null;
  if (state?.roomGuard) return;
  const prev = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
  window.history.pushState({ ...prev, roomGuard: true }, '', window.location.href);
  roomHistoryGuard = true;
  if (!leave.open.value) leave.request();
}
window.addEventListener('popstate', onRoomBackGuard);
watch(view, (v) => {
  if (v === 'lobby' || v === 'game') markRoomHistoryGuard();
  else clearRoomHistoryGuard();
});
function leaveRoom() {
  // Si algo de entrada quedara en vuelo (raro al salir de una sala), no dejar
  // su timer ni su requestId para una respuesta tardía.
  cancelPendingJoinWork();
  dropPendingCreate();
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
  room.value = null;
  match.value = null;
  lastRoundIndex.value = -1;
  selectedAnswer.value = null;
  votedId.value = null;
  freeText.value = '';
  mySubmittedAnswerText.value = null;
  showAnswerForm.value = false;
  resetSubmissionActions();
  resetHostFeedback();
  resetRatingFeedback(null);
  clearRoomHistoryGuard();
  replacePath('/');
  view.value = 'home';
}
const inviteUrl = computed(() => (room.value ? inviteLink(appConfig.siteUrl, room.value.code) : ''));
const inviteText = computed(() => (room.value ? inviteShareText(room.value.code, modeLabel.value, inviteUrl.value) : ''));
const whatsappUrl = computed(() => (inviteText.value ? whatsappShareUrl(inviteText.value) : ''));
const qrDataUrl = ref('');
watch(inviteUrl, async (url) => {
  if (!url) { qrDataUrl.value = ''; return; }
  try { qrDataUrl.value = await qrToDataUrlAsync(url, { size: 220, margin: 2 }); }
  catch { qrDataUrl.value = ''; }
}, { immediate: true });
const canNativeShare = computed(() => typeof navigator !== 'undefined' && typeof navigator.share === 'function');
function copyCode() {
  if (!room.value) return;
  if (navigator.clipboard) navigator.clipboard.writeText(room.value.code).catch(() => {});
  flashNotice(`Código ${room.value.code} copiado.`);
}
function copyInviteLink() {
  if (!inviteUrl.value) return;
  if (navigator.clipboard) navigator.clipboard.writeText(inviteUrl.value).catch(() => {});
  flashNotice('Enlace copiado. Pégalo donde quieras.');
}
async function shareInvite() {
  if (!inviteUrl.value) return;
  if (canNativeShare.value) {
    try {
      await navigator.share({ title: 'Caos en la Mesa', text: inviteText.value, url: inviteUrl.value });
      return;
    } catch { /* cancelado o no soportado: fallback */ }
  }
  copyInviteLink();
}

function bestRoundAnswer(): { question: string; answer: string; votes: number } | null {
  let best: { question: string; answer: string; votes: number } | null = null;
  for (const r of (finalRounds.value || [])) {
    for (const w of (r.winningAnswers || [])) {
      if (!best || w.votes > best.votes) best = { question: r.questionText, answer: w.text, votes: w.votes };
    }
  }
  return best;
}

async function shareResultImage() {
  const winner = finalTitle.value || 'Ganador';
  const standings = finalStandings.value || [];
  const best = bestRoundAnswer();
  const url = appConfig.siteUrl;
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  drawResultImage(ctx, { winner, standings, best, url });

  const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) { flashNotice('No se pudo generar la imagen.'); return; }
  const file = new File([blob], 'caos-en-la-mesa-resultado.png', { type: 'image/png' });

  const shareText = resultShareText(winner, url);
  try {
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ title: 'Resultado — Caos en la Mesa', text: shareText, files: [file] });
      return;
    }
    downloadBlob(blob, 'caos-en-la-mesa-resultado.png');
    navigator.clipboard?.writeText(shareText).catch(() => {});
    flashNotice('Imagen descargada. Texto copiado para pegar.');
  } catch { /* compartir cancelado o no disponible: fallback a descarga */ }
  downloadBlob(blob, 'caos-en-la-mesa-resultado.png');
  navigator.clipboard?.writeText(shareText).catch(() => {});
  flashNotice('Imagen descargada. Texto copiado para pegar.');
}

function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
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
      payload: {
        roomCode: me.value!.roomCode,
        sessionToken: me.value!.sessionToken,
        recentQuestionIdsByMode: questionHistoryPayload(),
      },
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
  const mandatoryFreeText = round.value?.mutator === 'mandatory_free_text';
  const selectedAnswerId = mandatoryFreeText ? null : selectedAnswer.value;
  const message = answerSubmissionMessage({
    requestId: rid,
    roomCode: me.value.roomCode,
    sessionToken: me.value.sessionToken,
    selectedAnswerId,
    freeText: freeText.value,
  });
  // Sin transporte la operación no existe: aviso inmediato, sin spinner.
  if (!socket.connected || !sendSessionRequest(message)) { error.value = OFFLINE_ACTION_MESSAGE; return; }
  // Recordar el texto propio para marcar "TU RESPUESTA" en votación (CAOS-3).
  if (selectedAnswerId) {
    mySubmittedAnswerText.value = round.value?.offeredAnswers.find((o) => o.id === selectedAnswerId)?.text ?? null;
  } else {
    const t = freeText.value.trim();
    mySubmittedAnswerText.value = t || null;
  }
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

const ui = reactiveRefs({
  view, legalDoc, legalTitle, loading, actionLoading, error, joinFormError, notice, joinNotice,
  connected, bootPhase, pendingEntry, room, me, match, selectedAnswer, votedId, mySubmittedAnswerText,
  submissions, hostAction, ratingAction, myRating, freeText, showAnswerForm,
  joinAdultAccepted, joinFromInvite, inviteRoomMode, createAdultConfirmed, createMode,
  deckInfo, now, form, restoringSession, restoreOffer, tabState, tabConflictAlias, showTabConflict,
  inviteModeLabel, joinInviteDisabled, isHost, connectedPlayers, deckForMode, maxRounds, modeLabel,
  editingConfig, savingConfig, configDraft, deckForDraftMode, draftMaxRounds,
  round, phase, showRating, leaderboard, finalStandings, finalChampions, finalTitle, finalRounds,
  roundWinners, winningTexts, tally, tallyTotalVotes, iSubmitted, iVoted, activeVoterIds, voteProgress,
  pendingVotersList, myRevealedAnswerId, isVotingOwnAnswer, canSubmit, responseRemainingMs, voteRemainingMs, resultsRemainingMs, isFinalRound,
  bootErrorCode, bootAttempts, leaveCancelButton, leaveConfirmButton, leave,
  inviteUrl, inviteText, whatsappUrl, qrDataUrl, canNativeShare,
  goHome, goCreate, goCreateMode, goDemo, leaveJoinInvite, joinRoom, createRoom, cancelJoin, retryJoin, cancelPendingEntry,
  retryConnection, resumeOfferedSession, discardOfferedSession, useThisTab, enterAsAnotherIdentity,
  copyCode, copyInviteLink, shareInvite, startMatch, startEditConfig, saveConfig, cancelEditConfig, setDraftMode,
  acceptAdultInLobby, sendAnswer, sendVote, requestRematch, shareResultImage, refreshMatch, sendRating, queryMyRating,
  joinNames, leaveOpen, leaveBusy,
  joinWaitTimedOut,
});
</script>

<template>
  <div class="app" :data-mode="ui.room?.config.mode ?? ui.createMode" :class="{ 'admin-zoom-locked': ui.view === 'admin' }">
    <div class="bg-noise"></div>
    <header class="topbar" :class="{ 'topbar-admin': ui.view === 'admin' }">
      <div class="topbar-inner">
        <button class="brand brand-home-link" @click="ui.leave.request" aria-label="Ir al inicio">
          <BrandMark />
        </button>
        <div class="top-status">
          <span v-if="ui.room" class="code-chip" :title="ui.room.code">{{ ui.room.code }}</span>
          <span v-if="ui.me && ui.room" class="me-chip" :title="ui.me.alias">{{ ui.me.alias }}</span>
        </div>
      </div>
    </header>

    <p v-if="ui.error" class="banner error-banner" role="alert">{{ ui.error }}
      <button v-if="ui.joinWaitTimedOut" class="link-btn" @click="ui.retryJoin()">Reintentar</button>
      <button class="link-btn" @click="ui.error = null">cerrar</button>
    </p>
    <p v-else-if="ui.bootPhase === 'failed'" class="banner error-banner" role="alert">{{ ui.bootErrorCode ? bootFailureMessage(ui.bootErrorCode) : FAILED_MESSAGE }} <button class="link-btn" @click="ui.retryConnection">Reintentar ahora</button></p>
    <p v-else-if="ui.bootPhase === 'waking'" class="banner info-banner" role="status" aria-live="polite">{{ WAKING_MESSAGE }}<span v-if="ui.bootAttempts > 1" class="diag-code"> (intento {{ ui.bootAttempts }}…)</span><span v-if="ui.bootErrorCode" class="diag-code"> ({{ ui.bootErrorCode }})</span> <button class="link-btn" type="button" @click="ui.retryConnection">Reintentar ahora</button></p>
    <p v-else-if="!ui.connected && !ui.showTabConflict && ui.bootPhase !== 'connecting'" class="banner warn-banner" role="status">Sin conexión con el servidor. Reintentando…</p>
    <output v-if="ui.pendingEntry" class="banner info-banner">
      {{ ui.pendingEntry === 'create' ? 'En cuanto el servidor esté listo, se creará la sala.' : 'En cuanto el servidor esté listo, entrarás en la partida.' }}
      <button class="link-btn" @click="ui.cancelPendingEntry">cancelar</button>
    </output>
    <p v-if="ui.notice" class="banner ok-banner" role="status">{{ ui.notice }}</p>
    <p v-if="ui.joinNotice" class="banner warn-banner" role="status">{{ ui.joinNotice }} <button class="link-btn" @click="ui.joinNotice = null">cerrar</button></p>
    <div v-if="ui.restoreOffer && (ui.view === 'home' || ui.view === 'joinInvite')" class="banner info-banner restore-offer" role="status">
      <span>Sesión guardada: sala {{ ui.restoreOffer.roomCode }} como {{ ui.restoreOffer.alias }}.</span>
      <span class="tab-conflict-actions">
        <button class="link-btn" @click="ui.resumeOfferedSession">Reanudar</button>
        <button class="link-btn" @click="ui.discardOfferedSession">Empezar de cero</button>
      </span>
    </div>
    <div v-if="ui.showTabConflict" class="banner warn-banner tab-conflict" role="status">
      <span>{{ tabConflictText(ui.tabConflictAlias ?? ui.me?.alias ?? null, ui.tabState.replaced) }}</span>
      <span class="tab-conflict-actions">
        <button class="link-btn" @click="ui.useThisTab">Usar esta pestaña</button>
        <button class="link-btn" @click="ui.enterAsAnotherIdentity">Entrar como otro</button>
      </span>
    </div>

       <HomeScreen v-if="ui.view === 'admin' || ui.view === 'home'" :ui="ui" />
    <JoinScreen v-else-if="ui.view === 'joinInvite' || ui.view === 'join'" :ui="ui" />
    <CreateScreen v-else-if="ui.view === 'create'" :ui="ui" />
    <LobbyScreen v-else-if="ui.view === 'lobby' && ui.room" :ui="ui" />
    <GameScreen v-else-if="ui.view === 'game' && ui.room" :ui="ui" />

<footer class="footer">
      <span>Caos en la Mesa · {{ ui.room ? `sala ${ui.room.code} · ${ui.modeLabel}` : 'salas privadas en tiempo real' }}</span>
      <nav class="footer-links" aria-label="Legal, privacidad y contacto">
        <button type="button" class="footer-link" @click="ui.legalDoc = 'privacy'">Privacidad</button>
        <button type="button" class="footer-link" @click="ui.legalDoc = 'terms'">Términos</button>
        <button type="button" class="footer-link" @click="ui.legalDoc = 'contact'">Contacto</button>
        <button type="button" class="footer-link" @click="ui.legalDoc = 'adult'">+18</button>
      </nav>
      <button class="navpill subtle-pill" @click="ui.leave.request">Inicio</button>
    </footer>

    <div v-if="ui.leaveOpen" class="modal-backdrop">
      <div
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="leave-title"
        aria-describedby="leave-desc"
        @keydown="ui.leave.onKeydown"
      >
        <p class="eyebrow">Antes de irte</p>
        <h2 id="leave-title" class="modal-title">¿Abandonar la sala?</h2>
        <p id="leave-desc" class="lede">Saldrás de la sala {{ ui.room?.code ?? '' }} y dejarás de ocupar tu plaza. La partida seguirá sin ti.</p>
        <div class="modal-actions">
          <button ref="leaveCancelButton" type="button" class="cta ghost" @click="ui.leave.cancel">Quedarme</button>
          <button ref="leaveConfirmButton" type="button" class="cta danger" :disabled="ui.leaveBusy" @click="ui.leave.confirm">Abandonar sala</button>
        </div>
      </div>
    </div>

    <div v-if="ui.legalDoc" class="modal-backdrop">
      <div class="modal legal-modal" role="dialog" aria-modal="true" aria-labelledby="legal-title">
        <p class="eyebrow legal-brand"><span class="legal-brand-caos">CAOS</span> <span class="legal-brand-rest">EN LA MESA</span></p>
        <h2 id="legal-title" class="modal-title">{{ ui.legalTitle }}</h2>
        <div class="legal-body">
          <template v-if="ui.legalDoc === 'privacy'">
            <p><strong>Responsable:</strong> equipo del proyecto Caos en la Mesa. Contacto: <a class="legal-link" href="https://github.com/josexs/caosenlamesa/issues" target="_blank" rel="noopener noreferrer">repositorio público del proyecto</a>.</p>
            <p>No necesitas cuenta ni correo: juegas con un alias.</p>
            <p>Durante la partida guardamos tu alias, tus respuestas (incluidas las de texto libre), tus votos y tu puntuación para poder mostrar la sala, los resultados y la clasificación. En modo +18 solo se guarda la confirmación de mayoría de edad necesaria para entrar a la sala.</p>
            <p><strong>Retención:</strong> las salas de espera inactivas caducan a las 24 horas y las salas terminadas o caducadas se eliminan a los 7 días. El historial de partidas archivado se conserva hasta 90 días y las valoraciones de preguntas se eliminan junto con su partida. La ventana de reconexión es de 2 minutos. Los registros técnicos del alojamiento pueden conservarse algo más.</p>
            <p>No usamos cookies publicitarias ni vendemos tus datos.</p>
          </template>
          <template v-else-if="ui.legalDoc === 'terms'">
            <p>Caos en la Mesa es un juego de fiesta para entretenimiento. Se ofrece tal cual, sin garantía de disponibilidad continua.</p>
            <p>El anfitrión configura y empieza la partida; el servidor decide fases, votos y puntuaciones. Los votos son anónimos.</p>
            <p>Las respuestas de texto son tuyas y se muestran a los jugadores de la sala. No publiques contenido ilegal, amenazas, acoso ni datos personales de terceros.</p>
            <p>El modo +18 requiere ser mayor de edad. Podemos retirar salas o contenido que incumpla estas reglas.</p>
          </template>
          <template v-else-if="ui.legalDoc === 'contact'">
            <p>Para soporte o sugerencias, abre una incidencia en el repositorio público del proyecto:</p>
            <p><a class="legal-link" href="https://github.com/josexs/caosenlamesa" target="_blank" rel="noopener noreferrer">github.com/josexs/caosenlamesa</a></p>
            <p>Indica solo el código de sala. No publiques alias, respuestas ni datos sensibles.</p>
          </template>
          <template v-else>
            <p>El modo Adulto (+18) es solo para personas mayores de edad.</p>
            <p>El anfitrión confirma que la partida es para mayores y cada participante debe aceptar el aviso antes de entrar. El contenido puede incluir humor sexual, lenguaje explícito u ofensivo.</p>
            <p>Si algo te incomoda, puedes salir de la sala en cualquier momento. No se tolera contenido sexual con menores, amenazas ni acoso.</p>
          </template>
        </div>
        <div class="modal-actions">
          <button type="button" class="cta ghost" @click="ui.legalDoc = null">Cerrar</button>
        </div>
      </div>
    </div>
  </div>
</template>



