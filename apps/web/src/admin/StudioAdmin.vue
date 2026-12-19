<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { adminFetch, adminLogin, adminLogout, adminMe, adminListUsers, adminCreateUser, adminUpdateUser, adminRevokeUserSessions, adminChangePassword, adminMetricsOverview, adminMetricsBaseline, adminSetMetricsBaseline, type MetricsOverview, type MetricsPeriod, type ActivityBaselineSettings, NEXT_STATUS, type AdminUser, type ManagedAdminUser, type StudioCard } from './api';
import { barHeight, deltaLabel, deltaUp, formatAvg, formatPct, sharePct, shortDayLabel } from './metrics';
import { comparisonLabel, executeBaselineMutation, loadActivityData, metricsRangeLabel, type BaselineAction } from './baseline';
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, clampPage, pageCount, pageOffset, visibleRange } from './paging';
import ConfirmButton from './ConfirmButton.vue';
import ActivityBaselinePanel from './ActivityBaselinePanel.vue';
import BrandLogo from '../components/BrandLogo.vue';
import { navigationKey } from '../navigation';

// ---------------------------------------------------------------- estado base
const username = ref('');
const password = ref('');
const adminUser = ref<AdminUser | null>(null);
const authed = ref(false);
const booting = ref(false);
const banner = ref<{ kind: 'ok' | 'err'; text: string } | null>(null);
const tab = ref<'biblio' | 'generar' | 'propuestas' | 'ratings' | 'metrics' | 'users'>('biblio');

const NAV_ITEMS = [
  { id: 'biblio', label: 'Preguntas' },
  { id: 'generar', label: 'Generar' },
  { id: 'propuestas', label: 'Propuestas' },
  { id: 'ratings', label: 'Valoraciones' },
  { id: 'metrics', label: 'Actividad' },
  { id: 'users', label: 'Equipo' },
] as const;

function goTab(id: (typeof NAV_ITEMS)[number]['id']) {
  tab.value = id;
  if (detail.value) closeDetail();
  if (id === 'ratings') void loadRated();
  if (id === 'users') void loadUsers();
  if (id === 'metrics') void loadMetrics();
}

const sectionMeta = computed(() => {
  switch (tab.value) {
    case 'generar':
      return { crumb: 'Asistencia IA', title: 'Generar', desc: 'Construye prompts con tus mazos reales y pega el JSON resultante en Propuestas.' };
    case 'propuestas':
      return { crumb: 'Revisión', title: 'Propuestas', desc: 'Valida, aprueba o rechaza lo que propone la IA. Nada se publica solo.' };
    case 'ratings':
      return { crumb: 'Comunidad', title: 'Valoraciones', desc: '👍/👎 recibidos por pregunta, desde el primer voto. Solo editorial.' };
    case 'metrics':
      return { crumb: 'Analítica propia', title: 'Actividad', desc: 'Uso real del juego desde MongoDB. Sin proveedores externos ni seguimiento personal.' };
    case 'users':
      return isOwner.value
        ? { crumb: 'Equipo', title: 'Administradores', desc: 'Cada colaborador entra con su usuario. Editor crea y edita; propietario publica y gestiona.' }
        : { crumb: 'Cuenta', title: 'Mi cuenta', desc: 'Tu acceso y tu contraseña.' };
    case 'biblio':
    default:
      return { crumb: 'Biblioteca editorial', title: 'Preguntas', desc: 'Crea, revisa y publica las unidades del juego. Los cambios en publicadas valen para futuras partidas.' };
  }
});

const kpiTotal = computed(() => statusCounts.value.reduce((a, c) => a + c.count, 0));
function kpiCount(status: string): number {
  return statusCounts.value.find((c) => c.status === status)?.count ?? 0;
}
function filterByStatus(status: string) {
  fStatus.value = status;
  page.value = 1;
  void loadCards();
}

const isOwner = computed(() => adminUser.value?.role === 'owner');
const canPublish = computed(() => isOwner.value);

const STATUS_LABEL: Record<StudioCard['status'], string> = {
  draft: 'Borrador',
  pending: 'En revisión',
  approved: 'Aprobada',
  published: 'Publicada',
  rejected: 'Rechazada',
  inactive: 'Inactiva',
  archived: 'Archivada',
};

const MODE_LABEL: Record<string, string> = { familiar: 'Familiar', adult: 'Adulto', chaos: 'Caos' };

/** Oculta la categoría cuando repite el modo (p. ej. modo Adulto + cat. adulto). */
function showCategory(c: StudioCard): boolean {
  const mode = MODE_LABEL[c.mode]?.toLowerCase();
  return !mode || (c.category ?? '').trim().toLowerCase() !== mode;
}

function say(kind: 'ok' | 'err', text: string) {
  banner.value = { kind, text };
}

async function restoreSession() {
  booting.value = true;
  try {
    const me = await adminMe();
    adminUser.value = me.user;
    authed.value = true;
    await Promise.all([loadCards(), loadStatus(), loadUsers()]);
  } catch {
    authed.value = false;
    adminUser.value = null;
  } finally {
    booting.value = false;
  }
}

async function login() {
  if (booting.value) return;
  booting.value = true;
  banner.value = null;
  try {
    const res = await adminLogin(username.value, password.value);
    adminUser.value = res.user;
    authed.value = true;
    password.value = '';
    await Promise.all([loadCards(), loadStatus(), loadUsers()]);
    // Sin banner de bienvenida: el usuario y su rol ya se ven en la cabecera.
  } catch (e) {
    authed.value = false;
    adminUser.value = null;
    say('err', e instanceof Error ? e.message : 'No se pudo entrar.');
  } finally {
    booting.value = false;
  }
}

async function logout() {
  try {
    await adminLogout();
  } catch {
    // Aunque falle la red, cerramos el estado local.
  }
  authed.value = false;
  adminUser.value = null;
  password.value = '';
  tab.value = 'biblio';
  say('ok', 'Sesión cerrada.');
}

// ---------------------------------------------------------------- usuarios (solo owner)
const users = ref<ManagedAdminUser[]>([]);
const loadingUsers = ref(false);
const newAdmin = ref({ username: '', password: '', role: 'editor' as 'owner' | 'editor' });
const showNewAdmin = ref(false);
const pwForm = ref({ current: '', next: '', confirm: '' });

async function loadUsers() {
  if (!isOwner.value) return;
  loadingUsers.value = true;
  try {
    const res = await adminListUsers();
    users.value = res.users;
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'Error cargando administradores.');
  } finally {
    loadingUsers.value = false;
  }
}

function genTempPassword(): string {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_.';
  const n = 16;
  let out = '';
  const buf = crypto.getRandomValues(new Uint8Array(n));
  for (let i = 0; i < n; i++) out += chars[buf[i]! % chars.length];
  return out;
}

function suggestPassword() {
  newAdmin.value.password = genTempPassword();
}

async function createAdminUser() {
  if (busyId.value) return;
  const u = newAdmin.value.username.trim();
  if (u.length < 3) { say('err', 'El usuario debe tener al menos 3 caracteres.'); return; }
  if (newAdmin.value.password.length < 12) { say('err', 'La contraseña temporal debe tener al menos 12 caracteres.'); return; }
  busyId.value = 'new-admin';
  try {
    await adminCreateUser({ username: u, password: newAdmin.value.password, role: newAdmin.value.role });
    say('ok', `Administrador ${u} creado con rol ${newAdmin.value.role}. Comparte la contraseña por un canal seguro y pídele que la cambie al entrar.`);
    newAdmin.value = { username: '', password: '', role: 'editor' };
    showNewAdmin.value = false;
    await loadUsers();
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo crear el administrador.');
  } finally {
    busyId.value = null;
  }
}

async function setUserRole(id: string, role: 'owner' | 'editor') {
  if (busyId.value) return;
  busyId.value = 'role-' + id;
  try {
    await adminUpdateUser(id, { role });
    await loadUsers();
    say('ok', 'Rol actualizado.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo cambiar el rol.');
  } finally {
    busyId.value = null;
  }
}

async function setUserDisabled(id: string, disabled: boolean) {
  if (busyId.value) return;
  busyId.value = 'dis-' + id;
  try {
    await adminUpdateUser(id, { disabled });
    await loadUsers();
    say('ok', disabled ? 'Acceso revocado: el usuario ya no puede entrar y sus sesiones se cerraron.' : 'Usuario rehabilitado.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo actualizar el acceso.');
  } finally {
    busyId.value = null;
  }
}

async function revokeSessions(id: string) {
  if (busyId.value) return;
  busyId.value = 'rev-' + id;
  try {
    const res = await adminRevokeUserSessions(id);
    say('ok', `Sesiones cerradas (${res.revoked}).`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudieron revocar las sesiones.');
  } finally {
    busyId.value = null;
  }
}

async function changeOwnPassword() {
  if (busyId.value) return;
  if (pwForm.value.next !== pwForm.value.confirm) { say('err', 'La nueva contraseña y su confirmación no coinciden.'); return; }
  if (pwForm.value.next.length < 12) { say('err', 'La nueva contraseña debe tener al menos 12 caracteres.'); return; }
  busyId.value = 'pw-change';
  try {
    await adminChangePassword(pwForm.value.current, pwForm.value.next);
    pwForm.value = { current: '', next: '', confirm: '' };
    say('ok', 'Contraseña actualizada.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo cambiar la contraseña.');
  } finally {
    busyId.value = null;
  }
}

// ---------------------------------------------------------------- biblioteca
const fMode = ref('');
const fKind = ref('question');
const fStatus = ref('');
const fCategory = ref('');
const fRating = ref('');
const fSearch = ref('');
const cards = ref<StudioCard[]>([]);
const totalCards = ref(0);
const page = ref(1);
const pageSize = ref<number>(DEFAULT_PAGE_SIZE);
const categories = ref<string[]>([]);
const loadingCards = ref(false);
const showCreate = ref(false);
const editing = ref<StudioCard | null>(null);
/** Vista de detalle: ficha separada de una pregunta (ver/editar/todo en un sitio). */
const detail = ref<StudioCard | null>(null);
const detailLoading = ref(false);

async function openDetail(id: string) {
  if (busyId.value || detailLoading.value) return;
  detailLoading.value = true;
  try {
    const res = await adminFetch<{ card: StudioCard; history: Array<{ changed_at: string; change: string; note: string }> }>(`/admin/cards/${id}`);
    detail.value = res.card;
    unitCard.value = res.card;
    editing.value = { ...res.card };
    historyFor.value = id;
    historyRows.value = res.history;
    combosPreview.value = null;
    editingAnswerId.value = null;
    showCreate.value = false;
    void loadDetailRatings(id);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo abrir la ficha.');
  } finally {
    detailLoading.value = false;
  }
}

async function refreshDetail() {
  if (!detail.value) return;
  try {
    const res = await adminFetch<{ card: StudioCard; history: Array<{ changed_at: string; change: string; note: string }> }>(`/admin/cards/${detail.value.id}`);
    detail.value = res.card;
    unitCard.value = res.card;
    editing.value = { ...res.card };
    historyRows.value = res.history;
    void loadDetailRatings(detail.value.id);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo actualizar la ficha.');
  }
}

function closeDetail() {
  detail.value = null;
  detailRatings.value = null;
  unitCard.value = null;
  editing.value = null;
  historyRows.value = null;
  combosPreview.value = null;
  editingAnswerId.value = null;
  void loadCards();
}

// Navegación del panel (pestaña o ficha abierta/cerrada): vuelve arriba tras
// actualizar el DOM. Los cambios de estado internos no alteran la clave.
watch(
  () => navigationKey(tab.value, detail.value?.id),
  () => window.scrollTo(0, 0),
  { flush: 'post' },
);
const historyRows = ref<Array<{ changed_at: string; change: string; note: string }> | null>(null);
const historyFor = ref('');
/** Evita dobles envíos: id de la acción en curso (o 'nuevo', 'filtros'). */
const busyId = ref<string | null>(null);
/** Confirmación en línea (adiós a confirm() nativo). */
const confirmAsk = ref<{ action: 'status'; id: string; label: string; status?: string } | null>(null);

function confirmGo() {
  const c = confirmAsk.value;
  confirmAsk.value = null;
  if (!c) return;
  if (c.action === 'status' && c.status) setStatus(c.id, c.status);
}

const totalPages = computed(() => pageCount(totalCards.value, pageSize.value));
const range = computed(() => visibleRange(page.value, pageSize.value, totalCards.value));
const activeFilters = computed(() => {
  const out: Array<{ key: string; label: string }> = [];
  if (fMode.value) out.push({ key: 'fMode', label: `Modo: ${fMode.value}` });
  if (fKind.value && fKind.value !== 'question') out.push({ key: 'fKind', label: `Tipo: ${fKind.value}` });
  if (fStatus.value) out.push({ key: 'fStatus', label: `Estado: ${fStatus.value}` });
  if (fCategory.value) out.push({ key: 'fCategory', label: `Cat: ${fCategory.value}` });
  if (fRating.value) out.push({ key: 'fRating', label: `Rating: ${fRating.value}` });
  if (fSearch.value.trim()) out.push({ key: 'fSearch', label: `“${fSearch.value.trim()}”` });
  return out;
});

function clearFilters() {
  fMode.value = ''; fKind.value = 'question'; fStatus.value = '';
  fCategory.value = ''; fRating.value = ''; fSearch.value = '';
  page.value = 1;
  loadCards();
}

function removeFilter(key: string) {
  if (key === 'fMode') fMode.value = '';
  if (key === 'fKind') fKind.value = 'question';
  if (key === 'fStatus') fStatus.value = '';
  if (key === 'fCategory') fCategory.value = '';
  if (key === 'fRating') fRating.value = '';
  if (key === 'fSearch') fSearch.value = '';
  page.value = 1;
  loadCards();
}

function applyFilters() {
  page.value = 1;
  loadCards();
}

function goPage(p: number) {
  page.value = clampPage(p, totalPages.value);
  loadCards();
}

function changePageSize(n: number) {
  pageSize.value = n;
  page.value = 1;
  loadCards();
}

/** Solo las especiales son de solo lectura. Las publicadas se editan
 * directamente: las partidas en curso usan snapshots y no se ven afectadas. */
function canEdit(c: StudioCard): boolean {
  return c.kind !== 'special';
}
function canDelete(c: StudioCard): boolean {
  return c.kind !== 'special' && c.status !== 'published';
}

const draft = ref({ mode: 'familiar' as StudioCard['mode'], text: '', category: 'general', answersText: '', allowFreeText: true });
const draftAnswerCount = computed(() => draft.value.answersText.split('\n').map((l) => l.trim()).filter(Boolean).length);
const draftErrors = computed(() => {
  const errs: string[] = [];
  if (!draft.value.text.trim()) errs.push('Escribe la pregunta.');
  else if (draft.value.text.includes('____')) errs.push('La pregunta no lleva marcador ____: las respuestas se eligen aparte.');
  if (draftAnswerCount.value < 5) errs.push(`Añade al menos 5 respuestas propias (llevas ${draftAnswerCount.value}).`);
  return errs;
});

async function loadCards() {
  loadingCards.value = true;
  try {
    const q = new URLSearchParams();
    if (fMode.value) q.set('mode', fMode.value);
    if (fKind.value) q.set('kind', fKind.value);
    if (fStatus.value) q.set('status', fStatus.value);
    if (fCategory.value) q.set('category', fCategory.value);
    if (fRating.value) q.set('rating', fRating.value);
    if (fSearch.value.trim()) q.set('search', fSearch.value.trim());
    q.set('limit', String(pageSize.value));
    q.set('offset', String(pageOffset(page.value, pageSize.value)));
    const res = await adminFetch<{ cards: StudioCard[]; total: number }>('/admin/cards?' + q.toString());
    cards.value = res.cards;
    totalCards.value = res.total;
    // Si el filtro deja la página fuera de rango, vuelve a la última válida.
    const last = pageCount(res.total, pageSize.value);
    if (page.value > last && last > 0) {
      page.value = last;
      return loadCards();
    }
    categories.value = await adminFetch<string[]>(`/admin/categories${fMode.value ? `?mode=${fMode.value}` : ''}`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'Error cargando biblioteca.');
  } finally {
    loadingCards.value = false;
  }
}

async function createCard() {
  if (busyId.value) return;
  if (draftErrors.value.length) { say('err', draftErrors.value.join(' ')); return; }
  busyId.value = 'nuevo';
  try {
    // Flujo pregunta-céntrico: siempre se crea una unidad editorial
    // (pregunta con sus respuestas propias). Las respuestas sueltas del
    // modelo legado no se crean desde aquí.
    const answers = draft.value.answersText.split('\n').map((l) => l.trim()).filter(Boolean).map((text) => ({ text }));
    const body: Record<string, unknown> = {
      kind: 'question',
      mode: draft.value.mode,
      text: draft.value.text.trim(),
      category: draft.value.category || 'general',
      answers,
      allowFreeText: draft.value.allowFreeText,
    };
    const res = await adminFetch<{ card: StudioCard; warnings: Array<{ message: string }> }>('/admin/cards', { method: 'POST', body });
    showCreate.value = false;
    draft.value.text = '';
    draft.value.answersText = '';
    page.value = 1;
    await loadCards();
    say('ok', `Carta ${res.card.id} creada en borrador.` + (res.warnings.length ? ` Avisos: ${res.warnings.map((w) => w.message).join(' ')}` : ''));
    busyId.value = null;
    await openDetail(res.card.id);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo crear.');
  } finally {
    busyId.value = null;
  }
}

// ---------------------------------------------------------------- asistencia OpenCode bajo demanda
// Sin integración directa: genera un prompt contextual, el propietario lo copia,
// lo usa en OpenCode y pega el JSON resultante en Propuestas > Importar.
const showAssist = ref(false);
const assist = ref({ mode: 'familiar' as StudioCard['mode'], topic: '', tone: '', context: '', preferences: '', answerCount: 6 });
const assistPrompt = ref('');
const assisting = ref(false);

function useDraftAsContext() {
  assist.value.mode = draft.value.mode;
  assist.value.topic = draft.value.category && draft.value.category !== 'general' ? draft.value.category : assist.value.topic;
  assist.value.context = draft.value.text.trim();
}

async function buildAssistPrompt() {
  if (assisting.value) return;
  assisting.value = true;
  try {
    const res = await adminFetch<{ prompt: string; counts: { questions: number; answers: number } }>('/admin/assist-prompt', {
      method: 'POST',
      body: {
        mode: assist.value.mode,
        topic: assist.value.topic.trim() || undefined,
        tone: assist.value.tone.trim() || undefined,
        context: assist.value.context.trim() || undefined,
        preferences: assist.value.preferences.trim() || undefined,
        questionDraft: draft.value.text.trim() ? draft.value.text.trim() : undefined,
        answerCount: assist.value.answerCount,
      },
    });
    assistPrompt.value = res.prompt;
    say('ok', `Prompt listo (mazo actual: ${res.counts.questions} preguntas, ${res.counts.answers} respuestas). Cópialo a OpenCode.`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo generar el prompt.');
  } finally {
    assisting.value = false;
  }
}

async function copyAssistPrompt() {
  try {
    await navigator.clipboard.writeText(assistPrompt.value);
    say('ok', 'Prompt copiado al portapapeles.');
  } catch {
    say('err', 'No se pudo copiar: selecciona el texto manualmente.');
  }
}

// ---- asistencia por unidades (studio-proposals/2) ----
const assistUnit = ref({ mode: 'familiar' as StudioCard['mode'], topic: '', tone: '', context: '', preferences: '', questionDraft: '', allowFreeText: true, answerCount: 6 });
const assistUnitPrompt = ref('');
const assistingUnit = ref(false);

async function buildAssistUnitPrompt() {
  if (assistingUnit.value) return;
  assistingUnit.value = true;
  try {
    const res = await adminFetch<{ prompt: string }>('/admin/assist-unit', {
      method: 'POST',
      body: {
        mode: assistUnit.value.mode,
        topic: assistUnit.value.topic.trim() || undefined,
        tone: assistUnit.value.tone.trim() || undefined,
        context: assistUnit.value.context.trim() || undefined,
        preferences: assistUnit.value.preferences.trim() || undefined,
        questionDraft: assistUnit.value.questionDraft.trim() || undefined,
        allowFreeText: assistUnit.value.allowFreeText,
        answerCount: assistUnit.value.answerCount,
      },
    });
    assistUnitPrompt.value = res.prompt;
    say('ok', 'Prompt de unidad listo. Cópialo a OpenCode y pega su JSON en Propuestas > Importar.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo generar el prompt de unidad.');
  } finally {
    assistingUnit.value = false;
  }
}

async function copyAssistUnitPrompt() {
  try {
    await navigator.clipboard.writeText(assistUnitPrompt.value);
    say('ok', 'Prompt de unidad copiado.');
  } catch {
    say('err', 'No se pudo copiar: selecciona el texto manualmente.');
  }
}

// ---- respuestas propias de una pregunta unidad ----
const unitCard = ref<StudioCard | null>(null);
const newAnswerText = ref('');
const newAnswerCategory = ref('');
const answersBusy = ref(false);
/** Edición en línea de una respuesta propia (texto). */
const editingAnswerId = ref<string | null>(null);
const editingAnswerText = ref('');

async function addAnswer() {
  if (!unitCard.value || answersBusy.value || !newAnswerText.value.trim()) return;
  answersBusy.value = true;
  try {
    const res = await adminFetch<{ card: StudioCard }>(`/admin/cards/${unitCard.value.id}/answers`, {
      method: 'POST',
      body: { text: newAnswerText.value.trim(), category: newAnswerCategory.value.trim() || undefined },
    });
    unitCard.value = res.card;
    if (detail.value && detail.value.id === res.card.id) detail.value = res.card;
    newAnswerText.value = '';
    newAnswerCategory.value = '';
    await loadCards();
    say('ok', `Respuesta añadida (${res.card.answers?.length ?? 0} en total).`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo añadir la respuesta.');
  } finally {
    answersBusy.value = false;
  }
}

async function deleteAnswer(answerId: string) {
  if (!unitCard.value || answersBusy.value) return;
  answersBusy.value = true;
  try {
    const res = await adminFetch<{ card: StudioCard }>(`/admin/cards/${unitCard.value.id}/answers/${answerId}`, { method: 'DELETE' });
    unitCard.value = res.card;
    if (detail.value && detail.value.id === res.card.id) detail.value = res.card;
    await loadCards();
    say('ok', 'Respuesta eliminada.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo eliminar la respuesta.');
  } finally {
    answersBusy.value = false;
  }
}

function startEditAnswer(answerId: string, text: string) {
  editingAnswerId.value = answerId;
  editingAnswerText.value = text;
}

async function saveEditAnswer(answerId: string) {
  if (!unitCard.value || answersBusy.value || !editingAnswerText.value.trim()) return;
  answersBusy.value = true;
  try {
    const res = await adminFetch<{ card: StudioCard }>(`/admin/cards/${unitCard.value.id}/answers/${answerId}`, {
      method: 'PATCH',
      body: { text: editingAnswerText.value.trim() },
    });
    unitCard.value = res.card;
    if (detail.value && detail.value.id === res.card.id) detail.value = res.card;
    editingAnswerId.value = null;
    editingAnswerText.value = '';
    await loadCards();
    say('ok', 'Respuesta actualizada.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo guardar la respuesta.');
  } finally {
    answersBusy.value = false;
  }
}

function proposalAnswers(it: Record<string, string | boolean | null>): Array<{ text: string; category?: string; note?: string }> {
  const raw = it.answers_json;
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as Array<{ text: string; category?: string; note?: string }>;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveEdit() {
  if (!editing.value || busyId.value) return;
  busyId.value = 'edit-' + editing.value.id;
  try {
    const body: Record<string, unknown> = { text: editing.value.text, category: editing.value.category };
    if (editing.value.kind === 'question' && !editing.value.is_unit) body.responseFormat = editing.value.response_format;
    if (editing.value.is_unit) body.allowFreeText = editing.value.allow_free_text ?? true;
    const res = await adminFetch<{ card: StudioCard; warnings: Array<{ message: string }> }>(`/admin/cards/${editing.value.id}`, { method: 'PATCH', body });
    if (detail.value && detail.value.id === res.card.id) {
      // En ficha: conserva el formulario y refresca con lo guardado.
      detail.value = res.card;
      unitCard.value = res.card;
      editing.value = { ...res.card };
      historyRows.value = (await adminFetch<{ history: Array<{ changed_at: string; change: string; note: string }> }>(`/admin/cards/${res.card.id}`)).history;
    } else {
      editing.value = null;
    }
    await loadCards();
    say('ok', `Carta ${res.card.id} actualizada.` + (res.warnings.length ? ` Avisos: ${res.warnings.map((w) => w.message).join(' ')}` : ''));
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo guardar.');
  } finally {
    busyId.value = null;
  }
}

async function duplicate(id: string) {
  if (busyId.value) return;
  busyId.value = 'dup-' + id;
  try {
    const res = await adminFetch<{ card: StudioCard }>(`/admin/cards/${id}/duplicate`, { method: 'POST' });
    page.value = 1;
    await loadCards();
    say('ok', `Duplicada como ${res.card.id} (borrador).`);
    busyId.value = null;
    await openDetail(res.card.id);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo duplicar.');
  } finally {
    busyId.value = null;
  }
}

function askStatus(id: string, status: string) {
  if (status === 'published' && !canPublish.value) {
    say('err', 'Solo el propietario puede publicar. Guarda como aprobada y pide revisión.');
    return;
  }
  const needsConfirm = status === 'published' || status === 'inactive' || status === 'archived';
  if (!needsConfirm) {
    setStatus(id, status);
    return;
  }
  confirmAsk.value = {
    action: 'status', id, status,
    label: status === 'published'
      ? `¿Marcar ${id} como publicada? Entrará en los mazos de inmediato.`
      : status === 'archived'
        ? `¿Archivar ${id}? Saldrá del conjunto jugable pero se conserva con su historial.`
        : `¿Desactivar ${id}? Dejará de publicarse.`,
  };
}

async function setStatus(id: string, status: string) {
  if (busyId.value) return;
  busyId.value = 'status-' + id;
  confirmAsk.value = null;
  try {
    await adminFetch(`/admin/cards/${id}/status`, { method: 'POST', body: { status } });
    await loadCards();
    if (detail.value && detail.value.id === id) await refreshDetail();
    say('ok', `${id} → ${status}.`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo cambiar el estado.');
  } finally {
    busyId.value = null;
  }
}

async function deleteCard(id: string) {
  if (busyId.value) return;
  busyId.value = 'del-' + id;
  try {
    await adminFetch(`/admin/cards/${id}`, { method: 'DELETE' });
    if (detail.value && detail.value.id === id) {
      closeDetail();
    } else {
      await loadCards();
    }
    say('ok', `${id} eliminada.`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo eliminar.');
  } finally {
    busyId.value = null;
  }
}

const combosPreview = ref<{ id: string; combos: Array<{ answerId: string; answerText: string; rendered: string }> } | null>(null);
const combosBusy = ref(false);

async function showCombos(id: string) {
  if (combosBusy.value) return;
  combosBusy.value = true;
  try {
    const res = await adminFetch<{ card: StudioCard; combos: Array<{ answerId: string; answerText: string; rendered: string }> }>(`/admin/cards/${id}/combos?count=5`);
    combosPreview.value = { id, combos: res.combos };
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo cargar la vista previa.');
  } finally {
    combosBusy.value = false;
  }
}

// ---------------------------------------------------------------- generar
const gMode = ref<'familiar' | 'adult' | 'chaos'>('familiar');
const gType = ref<'questions' | 'answers' | 'both'>('questions');
const gCount = ref(10);
const gCategory = ref('');
const gStyle = ref('');
const gAbsurd = ref('');
const gExtra = ref('');
const prompt = ref('');
const promptCounts = ref<{ questions: number; answers: number } | null>(null);
const generating = ref(false);

async function buildPrompt() {
  generating.value = true;
  try {
    const res = await adminFetch<{ prompt: string; counts: { questions: number; answers: number } }>('/admin/prompt', {
      method: 'POST',
      body: { mode: gMode.value, contentType: gType.value, count: gCount.value, category: gCategory.value || undefined, humorStyle: gStyle.value || undefined, absurdity: gAbsurd.value || undefined, extraConstraints: gExtra.value || undefined },
    });
    prompt.value = res.prompt;
    promptCounts.value = res.counts;
    say('ok', `Prompt construido con ${res.counts.questions} preguntas y ${res.counts.answers} respuestas reales.`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo generar el prompt.');
  } finally {
    generating.value = false;
  }
}

async function copyPrompt() {
  try {
    await navigator.clipboard.writeText(prompt.value);
    say('ok', 'Prompt copiado al portapapeles.');
  } catch {
    say('err', 'No se pudo copiar: selecciona el texto manualmente.');
  }
}

// ---------------------------------------------------------------- valoraciones
type RatingPreset = 'all' | 'best' | 'worst' | 'most_up' | 'most_down' | 'unrated';
type RatedCard = {
  id: string; mode: string; text: string; category: string; status: string;
  rating: { cardId: string; up: number; down: number; total: number; approvalPct: number };
};
const RATING_PRESETS: Array<{ id: RatingPreset; label: string }> = [
  { id: 'all', label: 'Todas' },
  { id: 'best', label: 'Mejor valoradas' },
  { id: 'worst', label: 'Peor valoradas' },
  { id: 'most_up', label: 'Más 👍' },
  { id: 'most_down', label: 'Más 👎' },
  { id: 'unrated', label: 'Sin valoraciones' },
];
const rPreset = ref<RatingPreset>('best');
const rMode = ref('');
const rStatus = ref('');
const rSearch = ref('');
const rSort = ref('approval');
const rOrder = ref<'asc' | 'desc'>('desc');
const ratedCards = ref<RatedCard[]>([]);
const ratedTotal = ref(0);
const rPage = ref(1);
const ratedSummary = ref<RatedCard['rating'] | null>(null);
/** Valoraciones de la ficha abierta (detalle de pregunta). */
const detailRatings = ref<RatedCard['rating'] | null>(null);

function ratingLabel(r: RatedCard['rating']): string {
  if (r.total === 0) return 'Sin valoraciones';
  return `${r.approvalPct}% (${r.total} valoraciones recibidas)`;
}

async function loadRated() {
  const q = new URLSearchParams();
  q.set('preset', rPreset.value);
  if (rMode.value) q.set('mode', rMode.value);
  if (rStatus.value) q.set('status', rStatus.value);
  if (rSearch.value.trim()) q.set('search', rSearch.value.trim());
  q.set('sort', rSort.value);
  q.set('order', rOrder.value);
  q.set('limit', String(pageSize.value));
  q.set('offset', String((rPage.value - 1) * pageSize.value));
  try {
    const res = await adminFetch<{ cards: RatedCard[]; total: number }>(`/admin/ratings/cards?${q}`);
    ratedCards.value = res.cards;
    ratedTotal.value = res.total;
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'Error cargando valoraciones.');
  }
}

function applyRatingFilters() {
  rPage.value = 1;
  void loadRated();
}

async function openFromRatings(id: string) {
  // La ficha vive en Preguntas: cambia de sección y abre el detalle.
  tab.value = 'biblio';
  if (detail.value) closeDetail();
  await openDetail(id);
}

async function reconcileRatings() {
  if (busyId.value) return;
  busyId.value = 'reconcile';
  try {
    const res = await adminFetch<{ cards: number; ratings: number }>('/admin/ratings/reconcile', { method: 'POST' });
    await loadRated();
    say('ok', `Contadores reconciliados: ${res.cards} tarjetas con votos, ${res.ratings} valoraciones recibidas.`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo reconciliar.');
  } finally {
    busyId.value = null;
  }
}

// ---------------------------------------------------------------- actividad (analítica propia)
const mPeriod = ref<MetricsPeriod>('30d');
const mData = ref<MetricsOverview | null>(null);
const mLoading = ref(false);
const mLoaded = ref(false);
const mBaseline = ref<ActivityBaselineSettings | null>(null);
const mBaselineError = ref<string | null>(null);
const mBaselineNotice = ref<string | null>(null);
const mBaselineSaving = ref<BaselineAction | null>(null);
let metricsRequest = 0;

async function fetchActivity(period: MetricsPeriod) {
  return loadActivityData({
    getBaseline: adminMetricsBaseline,
    getOverview: adminMetricsOverview,
  }, period);
}

async function refreshActivity(): Promise<void> {
  const seq = ++metricsRequest;
  mLoading.value = true;
  mBaselineError.value = null;
  try {
    const data = await fetchActivity(mPeriod.value);
    if (seq !== metricsRequest) return;
    mBaseline.value = data.settings;
    mData.value = data.overview;
    mLoaded.value = true;
  } catch (e) {
    if (seq !== metricsRequest) return;
    // Sin baseline legible no se muestran métricas que parezcan históricas completas.
    mBaseline.value = null;
    mData.value = null;
    mLoaded.value = false;
    mBaselineError.value = e instanceof Error ? e.message : 'No se pudo cargar el periodo de medición.';
    say('err', mBaselineError.value);
  } finally {
    if (seq === metricsRequest) mLoading.value = false;
  }
}

async function loadMetrics() {
  mBaselineNotice.value = null;
  await refreshActivity();
}

function changeMetricsPeriod(p: MetricsPeriod) {
  if (p === mPeriod.value) return;
  mPeriod.value = p;
  mBaselineNotice.value = null;
  void loadMetrics();
}

async function mutateBaseline(action: BaselineAction, dateValue?: string): Promise<void> {
  if (!isOwner.value || mBaselineSaving.value) return;
  mBaselineSaving.value = action;
  mBaselineError.value = null;
  mBaselineNotice.value = null;
  try {
    const data = await executeBaselineMutation({
      putBaseline: adminSetMetricsBaseline,
      reload: () => fetchActivity(mPeriod.value),
    }, action, dateValue);
    mBaseline.value = data.settings;
    mData.value = data.overview;
    mBaselineNotice.value = action === 'clear'
      ? 'Baseline limpiado: vuelve a mostrarse el histórico completo. No se ha borrado ningún registro.'
      : 'Periodo de medición actualizado. Las métricas ya reflejan el nuevo inicio.';
    say('ok', mBaselineNotice.value);
  } catch (e) {
    // Se conserva el estado anterior; solo se informa del error.
    mBaselineError.value = e instanceof Error ? e.message : 'No se pudo actualizar el periodo de medición.';
    say('err', mBaselineError.value);
  } finally {
    mBaselineSaving.value = null;
  }
}

function activateBaselineNow() { void mutateBaseline('now'); }
function setBaselineDate(iso: string) { void mutateBaseline('set', iso); }
function clearBaseline() { void mutateBaseline('clear'); }
function retryBaseline() {
  mBaselineNotice.value = null;
  void refreshActivity();
}

const mMaxDay = computed(() => {
  const vals = (mData.value?.evolution ?? []).flatMap((d) => [d.rooms, d.completed]);
  return Math.max(1, ...vals);
});
const mRangeText = computed(() => {
  if (!mData.value) return '';
  return metricsRangeLabel(mData.value.period, mData.value.range, mData.value.baselineAt);
});
const mComparisonText = computed(() => {
  if (!mData.value) return null;
  return comparisonLabel(mData.value.previousRange);
});
const mDistTotal = computed(() =>
  (mData.value?.roundsConfigDist ?? []).reduce((sum, r) => sum + r.count, 0),
);
const mLabelEvery = computed(() => {
  const n = mData.value?.evolution.length ?? 0;
  if (n <= 10) return 1;
  if (n <= 35) return 5;
  return 15;
});

async function loadDetailRatings(id: string) {
  detailRatings.value = null;
  try {
    const res = await adminFetch<{ ratings: RatedCard['rating'] }>(`/admin/cards/${id}/ratings`);
    detailRatings.value = res.ratings;
  } catch {
    detailRatings.value = null;
  }
}

// ---------------------------------------------------------------- propuestas
const importText = ref('');
const proposals = ref<Array<{ id: string; mode: string; title: string; status: string; created_at: string; updated_at: string; item_count: number; pending_count: number }>>([]);
const openProposal = ref<{ proposal: Record<string, string>; items: Array<Record<string, string | boolean | null>> } | null>(null);
const editingItemId = ref<string | null>(null);
const editingUnit = ref<{ text: string; category: string; allowFreeText: boolean; answers: Array<{ text: string; category: string; note: string }> } | null>(null);
const savingItemId = ref<string | null>(null);

function proposalAnswersRaw(it: Record<string, unknown>): Array<{ text: string; category: string; note: string }> {
  const raw = it.answers_json;
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const arr = JSON.parse(raw) as Array<{ text?: string; category?: string; note?: string }>;
    return Array.isArray(arr) ? arr.map((a) => ({ text: String(a.text ?? ''), category: String(a.category ?? ''), note: String(a.note ?? '') })) : [];
  } catch {
    return [];
  }
}

function clearEditItem() {
  editingItemId.value = null;
  editingUnit.value = null;
}

function startEditItem(it: Record<string, unknown>) {
  if (savingItemId.value || editingItemId.value) return;
  editingItemId.value = String(it.id ?? '');
  editingUnit.value = {
    text: String(it.text ?? ''),
    category: String(it.category ?? 'general'),
    allowFreeText: it.allow_free_text !== false,
    answers: proposalAnswersRaw(it),
  };
}

function cancelEditItem() {
  if (savingItemId.value) return;
  clearEditItem();
}

function addProposalAnswer() {
  if (!editingUnit.value) return;
  editingUnit.value.answers.push({ text: '', category: editingUnit.value.category || 'general', note: '' });
}

function removeProposalAnswer(index: number) {
  if (!editingUnit.value) return;
  editingUnit.value.answers.splice(index, 1);
}

async function saveProposalItem(itemId: string) {
  if (!editingUnit.value || savingItemId.value) return;
  if (editingUnit.value.answers.length < 1) {
    say('err', 'La unidad debe tener al menos 1 respuesta.');
    return;
  }
  savingItemId.value = itemId;
  try {
    await adminFetch(`/admin/proposals/items/${itemId}`, {
      method: 'PATCH',
      body: {
        text: editingUnit.value.text,
        category: editingUnit.value.category,
        allowFreeText: editingUnit.value.allowFreeText,
        answers: editingUnit.value.answers.map((a) => ({ text: a.text, category: a.category, note: a.note })),
      },
    });
    clearEditItem();
    if (openProposal.value) await openProp(openProposal.value.proposal.id as string);
    await loadProposals();
    say('ok', 'Unidad guardada. Pregunta y respuestas actualizadas en la propuesta.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo guardar la unidad.');
  } finally {
    savingItemId.value = null;
  }
}

async function loadProposals() {
  try {
    proposals.value = await adminFetch('/admin/proposals');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'Error cargando propuestas.');
  }
}

async function importProposal() {
  if (busyId.value) return;
  busyId.value = 'import';
  try {
    const payload = JSON.parse(importText.value);
    const res = await adminFetch<{ proposalId: string; accepted: number }>('/admin/proposals/import', { method: 'POST', body: { proposal: payload } });
    importText.value = '';
    await loadProposals();
    say('ok', `Propuesta importada: ${res.accepted} ítems pendientes.`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'Importación inválida.');
  } finally {
    busyId.value = null;
  }
}

async function openProp(id: string) {
  try {
    const next = await adminFetch<{ proposal: Record<string, string>; items: Array<Record<string, string | boolean | null>> }>(`/admin/proposals/${id}`);
    // Si se abre otra propuesta, descartar editor; si es la misma recarga, conservar.
    if (openProposal.value?.proposal?.id !== next.proposal?.id) clearEditItem();
    openProposal.value = next;
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo abrir la propuesta.');
  }
}

async function approveItem(itemId: string) {
  if (busyId.value) return;
  busyId.value = 'approve-' + itemId;
  try {
    const res = await adminFetch<{ card: StudioCard; warnings: Array<{ message: string }> }>(`/admin/proposals/items/${itemId}/approve`, { method: 'POST' });
    if (openProposal.value) await openProp(openProposal.value.proposal.id as string);
    await loadProposals();
    say('ok', `Ítem aprobado como carta ${res.card.id} (estado approved, pendiente de publicar).` + (res.warnings?.length ? ` Avisos: ${res.warnings.map((w) => w.message).join(' ')}` : ''));
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo aprobar.');
  } finally {
    busyId.value = null;
  }
}

async function deleteProposal(id: string) {
  if (busyId.value) return;
  busyId.value = 'delprop-' + id;
  try {
    const res = await adminFetch<{ deletedItems: number }>(`/admin/proposals/${id}`, { method: 'DELETE' });
    openProposal.value = null;
    await loadProposals();
    say('ok', `Propuesta eliminada (${res.deletedItems} ítems).`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo eliminar la propuesta.');
  } finally {
    busyId.value = null;
  }
}

async function rejectItem(itemId: string) {
  if (busyId.value) return;
  busyId.value = 'reject-' + itemId;
  try {
    await adminFetch(`/admin/proposals/items/${itemId}/reject`, { method: 'POST' });
    if (openProposal.value) await openProp(openProposal.value.proposal.id as string);
    await loadProposals();
    say('ok', 'Ítem rechazado.');
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo rechazar.');
  } finally {
    busyId.value = null;
  }
}


const statusCounts = ref<Array<{ status: string; count: number }>>([]);

async function loadStatus() {
  try {
    const s = await adminFetch<{ counts: Array<{ status: string; count: number }>; decks: unknown }>('/admin/status');
    statusCounts.value = s.counts;
    await loadProposals();
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'Error cargando estado.');
  }
}

const pendingCount = computed(() => statusCounts.value.filter((c) => c.status === 'pending').reduce((a, c) => a + c.count, 0));

onMounted(() => {
  void restoreSession();
});
</script>

<template>
  <div class="studio">
    <p v-if="banner" class="banner" :class="banner.kind === 'ok' ? 'ok-banner' : 'error-banner'" role="status">
      {{ banner.text }} <button class="link-btn" @click="banner = null">cerrar</button>
    </p>

    <!-- Acceso -->
    <section v-if="!authed" class="panel boxed">
      <h3>Acceso al panel editorial</h3>
      <label class="field">
        <span>Usuario</span>
        <input v-model="username" class="input" type="text" placeholder="Usuario" autocomplete="username" @keyup.enter="login" />
      </label>
      <label class="field">
        <span>Contraseña</span>
        <input v-model="password" class="input" type="password" placeholder="Contraseña" autocomplete="current-password" @keyup.enter="login" />
      </label>
      <button class="btn btn-primary" :disabled="!username || !password || booting" @click="login">{{ booting ? 'Entrando…' : 'Entrar' }}</button>
      <p class="muted">No hay registro público ni recuperación de contraseña.</p>
    </section>

    <template v-else>
      <div class="dash">
        <aside class="side" aria-label="Navegación del Content Studio">
          <div class="side-brand">
            <BrandLogo class="side-logo" />
            <div class="side-brand-text">
              <p class="eyebrow">Caos en la Mesa</p>
              <strong class="side-title">Content Studio</strong>
            </div>
          </div>
          <nav class="sidenav" role="tablist" aria-label="Secciones">
            <button v-for="item in NAV_ITEMS" :key="item.id" role="tab" :aria-selected="tab === item.id" :class="{ active: tab === item.id }" @click="goTab(item.id)">
              <span class="nav-label">{{ item.id === 'users' && !isOwner ? 'Mi cuenta' : item.label }}</span>
              <span v-if="item.id === 'biblio' && pendingCount" class="nav-count" :title="`${pendingCount} pendientes de revisión`">{{ pendingCount }}</span>
            </button>
          </nav>
          <div class="side-foot">
            <span class="muted">Caos en la Mesa · equipo editorial</span>
          </div>
        </aside>
        <div class="main">
          <header class="pagehead">
            <div>
              <p class="crumb">{{ sectionMeta.crumb }}</p>
              <h2>{{ sectionMeta.title }}</h2>
              <p class="muted">{{ sectionMeta.desc }}</p>
            </div>
            <div class="pagehead-side">
              <span v-if="adminUser" class="badge" :class="isOwner ? 'unit' : 'mode'">{{ adminUser.username }} · {{ isOwner ? 'propietario' : 'editor' }}</span>
              <button v-if="tab === 'biblio' && !detail && !showCreate" class="btn btn-primary btn-sm" @click="detail = null; showCreate = true">+ Nueva pregunta</button>
              <button class="btn btn-secondary btn-sm" @click="logout">Cerrar sesión</button>
            </div>
          </header>

      <!-- BIBLIOTECA -->
      <section v-if="tab === 'biblio'" class="dashsec" aria-label="Preguntas de contenido">
        <div v-if="detail" class="detail">
          <button class="back" @click="closeDetail">← Volver al listado</button>
          <p v-if="detailLoading" class="muted" role="status">Cargando ficha…</p>
          <div v-else class="detail-grid">
          <div class="detail-main">
            <div class="detail-head">
              <p class="badges">
                <code class="badge id">{{ detail.id }}</code>
                <span class="badge mode">{{ MODE_LABEL[detail.mode] ?? detail.mode }}</span>
                <span v-if="detail.is_unit" class="badge unit">unidad · {{ detail.answers?.length ?? 0 }} resp.</span>
                <span v-else class="badge kind">{{ detail.kind }} · {{ detail.response_format }}</span>
                <span v-if="showCategory(detail)" class="badge cat">{{ detail.category }}</span>
                <span class="badge status" :data-s="detail.status">{{ STATUS_LABEL[detail.status] ?? detail.status }}</span>
              </p>
              <p v-if="detail.status === 'published'" class="muted">Publicada: los cambios afectan a las futuras partidas. Las que están en curso conservan su contenido.</p>
            </div>

            <div v-if="confirmAsk && confirmAsk.action === 'status'" class="confirm-bar" role="alertdialog" aria-label="Confirmar cambio de estado">
              <p>{{ confirmAsk.label }}</p>
              <div class="row">
                <button class="btn btn-danger btn-sm" @click="confirmGo">Sí, continuar</button>
                <button class="btn btn-secondary btn-sm" @click="confirmAsk = null">Cancelar</button>
              </div>
            </div>

            <section v-if="editing" class="detail-section" aria-label="Datos de la pregunta">
              <h4><span class="card-label" aria-hidden="true">Pregunta</span>Texto y categoría</h4>
              <p v-if="detail.kind === 'question'" class="muted">
                Valoraciones recibidas:
                <strong v-if="detailRatings && detailRatings.total > 0">👍 {{ detailRatings.up }} · 👎 {{ detailRatings.down }} · {{ detailRatings.approvalPct }}% ({{ detailRatings.total }} valoraciones recibidas)</strong>
                <span v-else>Sin valoraciones</span>
              </p>
              <label><span class="muted">Texto tal como se leerá en la partida</span><textarea v-model="editing.text" class="input qedit" rows="3" maxlength="280" :disabled="!canEdit(detail)" /></label>
              <div class="form-grid">
                <label>Categoría <input v-model="editing.category" class="input" maxlength="40" :disabled="!canEdit(detail)" /></label>
                <label v-if="editing.kind === 'question' && !editing.is_unit">Formato
                  <select v-model="editing.response_format" :disabled="!canEdit(detail)">
                    <option value="cards">cards</option>
                    <option value="free_text">free_text</option>
                    <option value="hybrid">hybrid</option>
                  </select>
                </label>
                <label v-if="editing.is_unit" class="check"><input v-model="editing.allow_free_text" type="checkbox" :disabled="!canEdit(detail)" /> Admite respuesta libre</label>
              </div>
              <p class="muted">Vista previa en partida: {{ editing.kind === 'question' ? editing.text : `Pregunta… ${editing.text}` }}</p>
              <div v-if="canEdit(detail)" class="row">
                <button class="btn btn-primary btn-sm" :disabled="busyId === 'edit-' + editing.id" @click="saveEdit">{{ busyId === 'edit-' + editing.id ? 'Guardando…' : 'Guardar cambios' }}</button>
                <button class="btn btn-secondary btn-sm" @click="editing = { ...detail }">Descartar cambios</button>
              </div>
            </section>

            <section v-if="unitCard?.is_unit" class="detail-section" aria-label="Respuestas propias">
              <h4>Respuestas ({{ unitCard.answers?.length ?? 0 }})</h4>
              <p class="muted">Publicar exige al menos 5 respuestas. Libre: {{ unitCard.allow_free_text ? 'sí' : 'no' }}.</p>
              <ul v-if="(unitCard.answers ?? []).length" class="card-list">
                <li v-for="(a, i) in unitCard.answers" :key="a.id" class="card-row ans-row">
                  <span class="ans-n" aria-hidden="true">{{ i + 1 }}</span>
                  <div class="card-main">
                    <p v-if="editingAnswerId !== a.id" class="card-text ans-text">{{ a.text }}</p>
                    <input v-else v-model="editingAnswerText" class="input" maxlength="140" @keyup.enter="saveEditAnswer(a.id)" @keyup.escape="editingAnswerId = null" />
                    <p class="card-meta"><code>{{ a.id }}</code> · {{ a.category }}</p>
                  </div>
                  <div class="card-actions">
                    <template v-if="canEdit(unitCard)">
                      <button v-if="editingAnswerId !== a.id" class="btn-mini" :disabled="answersBusy" @click="startEditAnswer(a.id, a.text)">Editar</button>
                      <template v-else>
                        <button class="btn-mini accent" :disabled="answersBusy || !editingAnswerText.trim()" @click="saveEditAnswer(a.id)">Guardar</button>
                        <button class="btn-mini" :disabled="answersBusy" @click="editingAnswerId = null">Cancelar</button>
                      </template>
                      <ConfirmButton :disabled="answersBusy" action-label="Eliminar respuesta" @confirm="deleteAnswer(a.id)" />
                    </template>
                  </div>
                </li>
              </ul>
              <p v-else class="muted">Sin respuestas todavía.</p>
              <div v-if="canEdit(unitCard)" class="row">
                <input v-model="newAnswerText" class="input grow" maxlength="140" placeholder="Nueva respuesta…" @keyup.enter="addAnswer" />
                <input v-model="newAnswerCategory" class="input" maxlength="40" placeholder="Cat. (opcional)" style="max-width: 160px" />
                <button class="btn btn-primary btn-sm" :disabled="!newAnswerText.trim() || answersBusy" @click="addAnswer">Añadir</button>
              </div>
            </section>
          </div>
          <aside class="detail-side">

            <section class="detail-section" aria-label="Estado">
              <h4>Estado: {{ STATUS_LABEL[detail.status] ?? detail.status }}</h4>
              <div class="row">
                <template v-for="s in (NEXT_STATUS[detail.status] ?? [])" :key="s">
                  <button v-if="s !== 'published' || canPublish" class="btn-mini accent" :disabled="busyId === 'status-' + detail.id" @click="askStatus(detail.id, s)">→ {{ STATUS_LABEL[s] ?? s }}</button>
                </template>
                <span v-if="(NEXT_STATUS[detail.status] ?? []).includes('published') && !canPublish" class="muted">Publicar: solo propietario</span>
              </div>
            </section>

            <section class="detail-section" aria-label="Más acciones">
              <h4>Más acciones</h4>
              <div class="row">
                <button v-if="detail.kind !== 'special'" class="btn-mini" :disabled="busyId === 'dup-' + detail.id" @click="duplicate(detail.id)" title="Crear una variante como borrador">Duplicar</button>
                <button v-if="detail.kind === 'question'" class="btn-mini" :disabled="combosBusy" @click="showCombos(detail.id)">Vista previa</button>
                <ConfirmButton v-if="canDelete(detail)" :disabled="!!busyId" action-label="Eliminar carta" @confirm="deleteCard(detail.id)" />
                <span v-else-if="detail.kind !== 'special'" class="muted">Para eliminarla, despublícala primero (Borrador o Archivada).</span>
              </div>
              <div v-if="combosPreview" class="preview-box">
                <h4>Vista previa <button class="btn-mini" @click="combosPreview = null">cerrar</button></h4>
                <p class="muted">Cómo quedaría con respuestas publicadas reales (revisión manual, no es IA).</p>
                <ul v-if="combosPreview.combos.length">
                  <li v-for="combo in combosPreview.combos" :key="combo.answerId" class="muted">«{{ combo.rendered }}» <span class="card-meta">({{ combo.answerId }})</span></li>
                </ul>
                <p v-else class="muted">Sin respuestas publicadas en este modo todavía.</p>
              </div>
              <div v-if="historyRows" class="preview-box">
                <h4>Historial</h4>
                <ul>
                  <li v-for="(h, i) in historyRows" :key="i" class="muted">{{ h.changed_at }} — {{ h.change }} {{ h.note }}</li>
                </ul>
                <p v-if="!historyRows.length" class="muted">Sin cambios registrados.</p>
              </div>
            </section>
          </aside>
          </div>
        </div>

        <template v-else>
        <div v-if="!showCreate" class="kpis" role="group" aria-label="Resumen editorial">
          <button class="kpi" @click="filterByStatus('')" :class="{ active: !fStatus }">
            <span class="kpi-n">{{ kpiTotal }}</span><span class="kpi-l">Preguntas</span>
          </button>
          <button class="kpi ok" @click="filterByStatus('published')" :class="{ active: fStatus === 'published' }">
            <span class="kpi-n">{{ kpiCount('published') }}</span><span class="kpi-l">Publicadas</span>
          </button>
          <button class="kpi warn" @click="filterByStatus('pending')" :class="{ active: fStatus === 'pending' }">
            <span class="kpi-n">{{ kpiCount('pending') }}</span><span class="kpi-l">En revisión</span>
          </button>
          <button class="kpi" @click="filterByStatus('draft')" :class="{ active: fStatus === 'draft' }">
            <span class="kpi-n">{{ kpiCount('draft') }}</span><span class="kpi-l">Borradores</span>
          </button>
        </div>
        <div class="filters toolbar" role="search">
          <label class="grow">Buscar
            <input v-model="fSearch" class="input" placeholder="Texto… (Enter para buscar)" @keyup.enter="applyFilters" />
          </label>
          <label>Estado
            <select v-model="fStatus" @change="applyFilters">
              <option value="">Todos</option>
              <option value="draft">Borrador</option>
              <option value="pending">Pendiente</option>
              <option value="approved">Aprobado</option>
              <option value="published">Publicado</option>
              <option value="rejected">Rechazado</option>
              <option value="inactive">Inactivo</option>
              <option value="archived">Archivado</option>
            </select>
          </label>
          <button class="btn btn-secondary btn-sm" :disabled="loadingCards" @click="applyFilters">Filtrar</button>
          <button class="btn btn-secondary btn-sm" :disabled="!activeFilters.length" @click="clearFilters">Limpiar</button>
          <details class="more-filters">
            <summary>Más filtros</summary>
            <div class="filters">
              <label>Modo
                <select v-model="fMode" @change="applyFilters">
                  <option value="">Todos</option>
                  <option value="familiar">Familiar</option>
                  <option value="adult">Adult</option>
                  <option value="chaos">Chaos</option>
                </select>
              </label>
              <label>Tipo
                <select v-model="fKind" @change="applyFilters" title="El flujo principal son preguntas; las respuestas sueltas son legado">
                  <option value="question">Preguntas</option>
                  <option value="">Todo (incluye legado)</option>
                  <option value="answer">Respuestas sueltas (legado)</option>
                  <option value="special">Especiales (solo lectura)</option>
                </select>
              </label>
              <label>Rating
                <select v-model="fRating" @change="applyFilters">
                  <option value="">Todos</option>
                  <option value="familiar">Familiar</option>
                  <option value="adult">Adulto</option>
                </select>
              </label>
              <label>Categoría
                <select v-model="fCategory" @change="applyFilters">
                  <option value="">Todas</option>
                  <option v-for="c in categories" :key="c" :value="c">{{ c }}</option>
                </select>
              </label>
            </div>
          </details>
        </div>

        <div v-if="activeFilters.length" class="chips" aria-label="Filtros activos">
          <span v-for="f in activeFilters" :key="f.key" class="chip">{{ f.label }} <button class="chip-x" :aria-label="'Quitar filtro ' + f.label" @click="removeFilter(f.key)">×</button></span>
          <span class="muted">{{ totalCards }} resultado{{ totalCards === 1 ? '' : 's' }}</span>
        </div>

        <div v-if="showCreate" class="card-form">
          <button class="back" @click="showCreate = false">← Volver al listado</button>
          <h4>Nueva pregunta (se guarda como borrador)</h4>
          <p class="muted">Sin selectores: escribe la pregunta y sus respuestas. Se publica solo tras revisión y aprobación.</p>
          <div class="form-grid">
            <label>Modo
              <select v-model="draft.mode">
                <option value="familiar">Familiar</option>
                <option value="adult">Adult</option>
                <option value="chaos">Chaos</option>
              </select>
            </label>
            <label>Categoría <input v-model="draft.category" class="input" maxlength="40" placeholder="Ej: cocina, calle, trabajo" /></label>
            <label class="check"><input v-model="draft.allowFreeText" type="checkbox" /> Admite respuesta libre además de elegir carta</label>
          </div>
          <label>Pregunta (sin marcador ____)
            <textarea v-model="draft.text" class="input" rows="2" maxlength="280" placeholder="Ej: ¿Qué hay en la nevera a las 3am?" />
          </label>
          <label>Respuestas propias (una por línea, mínimo 5 para poder publicar)
            <textarea v-model="draft.answersText" class="input" rows="4" maxlength="3000" placeholder="Una respuesta por línea&#10;Ej: Un tupper misterioso&#10;La luz encendida" />
          </label>
          <p class="muted" role="status">Respuestas: {{ draftAnswerCount }} / 5 mínimas · Estado inicial: Borrador</p>
          <p v-if="draftErrors.length" class="muted" role="alert">Falta: {{ draftErrors.join(' ') }}</p>
          <div class="row">
            <button class="btn btn-primary btn-sm" :disabled="!draft.text.trim() || draftAnswerCount < 1 || busyId === 'nuevo'" @click="createCard">{{ busyId === 'nuevo' ? 'Creando…' : 'Crear borrador' }}</button>
            <button class="btn btn-secondary btn-sm" @click="showCreate = false">Cancelar</button>
            <button class="btn btn-secondary btn-sm" @click="showAssist = !showAssist; if (showAssist && !assist.context) useDraftAsContext()">{{ showAssist ? 'Ocultar asistencia' : 'Asistencia OpenCode' }}</button>
          </div>
          <div v-if="showAssist" class="assist-box">
            <p class="muted">Pide ayuda a OpenCode <strong>sin salir del flujo manual</strong>: se genera un prompt con tus parámetros, lo copias, lo usas en OpenCode y pegas el JSON resultante en <strong>Propuestas &gt; Importar</strong>. Nada se crea solo: cada tarjeta la revisas y guardas tú.</p>
            <div class="form-grid">
              <label>Modo
                <select v-model="assist.mode">
                  <option value="familiar">Familiar</option>
                  <option value="adult">Adult</option>
                  <option value="chaos">Chaos</option>
                </select>
              </label>
              <label>Tema <input v-model="assist.topic" class="input" maxlength="120" placeholder="Opcional" /></label>
              <label>Tono <input v-model="assist.tone" class="input" maxlength="200" placeholder="Ej: cotidiano" /></label>
              <label>Respuestas por pregunta <input v-model.number="assist.answerCount" class="input" type="number" min="5" max="10" /></label>
            </div>
            <label>Contexto <textarea v-model="assist.context" class="input" rows="2" maxlength="500" placeholder="Situación, personajes, lugar…" /></label>
            <label>Preferencias <textarea v-model="assist.preferences" class="input" rows="2" maxlength="500" placeholder="Opcional: lo que quieres evitar o priorizar" /></label>
            <div class="row">
              <button class="btn btn-secondary btn-sm" @click="useDraftAsContext">Usar mi borrador como contexto</button>
              <button class="btn btn-primary btn-sm" :disabled="assisting" @click="buildAssistPrompt">{{ assisting ? 'Generando…' : 'Preparar prompt para OpenCode' }}</button>
              <button v-if="assistPrompt" class="btn btn-secondary btn-sm" @click="copyAssistPrompt">Copiar prompt</button>
            </div>
            <div v-if="assistPrompt">
              <textarea class="input prompt-box" rows="14" readonly :value="assistPrompt" />
              <p class="muted">Pasos: 1) copia el prompt · 2) úsalo en OpenCode · 3) pega su JSON en <strong>Propuestas &gt; Importar</strong> · 4) edita, acepta o rechaza cada ítem · 5) publica solo lo aprobado, manualmente.</p>
            </div>
          </div>
        </div>

        <template v-if="!showCreate">
        <p v-if="loadingCards" class="muted" role="status">Cargando…</p>
        <template v-else>
          <p v-if="!cards.length && totalCards > 0" class="empty" role="status">Sin resultados con estos filtros. <button class="link-btn" @click="clearFilters">Limpiar filtros</button></p>
          <p v-else-if="!cards.length" class="empty" role="status">No hay preguntas todavía. Crea tu primera pregunta arriba: entrará como borrador y se publicará solo tras revisión.</p>
          <template v-else>
            <ul class="card-list">
              <li v-for="c in cards" :key="c.id" class="card-row" :class="{ special: c.kind === 'special' }">
                <button class="row-open" @click="openDetail(c.id)" :aria-label="`Abrir ${c.text}`">
                  <span class="rail" :data-s="c.status" aria-hidden="true"></span>
                  <span class="row-body">
                    <span class="card-text">{{ c.text }}</span>
                    <span class="badges">
                      <span class="badge status" :data-s="c.status">{{ STATUS_LABEL[c.status] ?? c.status }}</span>
                      <span class="badge mode">{{ MODE_LABEL[c.mode] ?? c.mode }}</span>
                      <span v-if="c.is_unit" class="badge unit">{{ c.answers?.length ?? 0 }} resp.</span>
                      <span v-if="showCategory(c)" class="badge cat">{{ c.category }}</span>
                    </span>
                    <span v-if="c.status === 'published'" class="muted">Se edita directamente: los cambios valen para futuras partidas.</span>
                  </span>
                  <span class="go" aria-hidden="true">›</span>
                </button>
              </li>
            </ul>
            <nav class="pager" aria-label="Paginación">
              <label class="page-size">Por página
                <select :value="pageSize" @change="changePageSize(Number(($event.target as HTMLSelectElement).value))">
                  <option v-for="n in PAGE_SIZES" :key="n" :value="n">{{ n }}</option>
                </select>
              </label>
              <div class="page-nav">
                <button class="btn-mini" :disabled="page <= 1" @click="goPage(1)" aria-label="Primera página">«</button>
                <button class="btn-mini" :disabled="page <= 1" @click="goPage(page - 1)" aria-label="Página anterior">‹</button>
                <span class="muted" role="status">Página {{ page }} de {{ Math.max(totalPages, 1) }} · {{ range.from }}–{{ range.to }} de {{ totalCards }}</span>
                <button class="btn-mini" :disabled="page >= totalPages" @click="goPage(page + 1)" aria-label="Página siguiente">›</button>
                <button class="btn-mini" :disabled="page >= totalPages" @click="goPage(totalPages)" aria-label="Última página">»</button>
              </div>
            </nav>
          </template>
        </template>
        </template>

        </template>
      </section>

      <!-- GENERAR -->
      <section v-if="tab === 'generar'" class="dashsec">
        <div class="workspace-grid">
          <section class="ws-card" aria-label="Prompt de mazos">
            <div class="ws-card-head">
              <h4>Prompt de mazos</h4>
              <p class="muted">Construye un prompt con las preguntas y respuestas publicadas de tus mazos.</p>
            </div>
            <div class="form-grid">
              <label>Modo
                <select v-model="gMode">
                  <option value="familiar">Familiar</option>
                  <option value="adult">Adult</option>
                  <option value="chaos">Chaos</option>
                </select>
              </label>
              <label>Contenido
                <select v-model="gType">
                  <option value="questions">Preguntas</option>
                  <option value="answers">Respuestas</option>
                  <option value="both">Ambos</option>
                </select>
              </label>
              <label>Cantidad <input v-model.number="gCount" type="number" min="1" max="50" class="input" /></label>
              <label>Categoría <input v-model="gCategory" class="input" placeholder="Opcional" /></label>
              <label>Estilo de humor <input v-model="gStyle" class="input" placeholder="Ej: cotidiano, costumbrista" /></label>
              <label>Nivel de absurdo <input v-model="gAbsurd" class="input" placeholder="Ej: bajo, medio, alto" /></label>
            </div>
            <label>Restricciones adicionales <textarea v-model="gExtra" class="input" rows="2" maxlength="500" /></label>
            <div class="row">
              <button class="btn btn-primary btn-sm" :disabled="generating" @click="buildPrompt">{{ generating ? 'Generando…' : 'Construir prompt' }}</button>
              <button v-if="prompt" class="btn btn-secondary btn-sm" @click="copyPrompt">Copiar prompt</button>
            </div>
            <div v-if="prompt">
              <p class="muted">Mazo real incluido: {{ promptCounts?.questions }} preguntas, {{ promptCounts?.answers }} respuestas.</p>
              <textarea class="input prompt-box" rows="16" readonly :value="prompt" />
            </div>
          </section>

          <section class="ws-card" aria-label="Unidades editoriales">
            <div class="ws-card-head">
              <h4>Unidades editoriales (pregunta + respuestas)</h4>
              <p class="muted">Genera un prompt de unidad (<code>studio-proposals/2</code>): la IA devuelve cada pregunta con sus 5–10 respuestas propias. Se importa igual en Propuestas.</p>
            </div>
            <div class="form-grid">
              <label>Modo
                <select v-model="assistUnit.mode">
                  <option value="familiar">Familiar</option>
                  <option value="adult">Adult</option>
                  <option value="chaos">Chaos</option>
                </select>
              </label>
              <label>Tema <input v-model="assistUnit.topic" class="input" maxlength="120" placeholder="Opcional" /></label>
              <label>Tono <input v-model="assistUnit.tone" class="input" maxlength="200" placeholder="Ej: cotidiano" /></label>
              <label>N.º respuestas <input v-model.number="assistUnit.answerCount" class="input" type="number" min="5" max="10" /></label>
            </div>
            <label>Borrador de pregunta (opcional) <input v-model="assistUnit.questionDraft" class="input" maxlength="280" placeholder="Sin marcador ____" /></label>
            <label>Contexto <textarea v-model="assistUnit.context" class="input" rows="2" maxlength="500" /></label>
            <label>Preferencias <textarea v-model="assistUnit.preferences" class="input" rows="2" maxlength="500" /></label>
            <label class="check"><input v-model="assistUnit.allowFreeText" type="checkbox" /> Admite respuesta libre</label>
            <div class="row">
              <button class="btn btn-primary btn-sm" :disabled="assistingUnit" @click="buildAssistUnitPrompt">{{ assistingUnit ? 'Generando…' : 'Construir prompt de unidad' }}</button>
              <button v-if="assistUnitPrompt" class="btn btn-secondary btn-sm" @click="copyAssistUnitPrompt">Copiar prompt</button>
            </div>
            <div v-if="assistUnitPrompt">
              <textarea class="input prompt-box" rows="16" readonly :value="assistUnitPrompt" />
            </div>
          </section>
        </div>
      </section>

      <!-- PROPUESTAS -->
      <section v-if="tab === 'propuestas'" class="dashsec">
        <section class="ws-card" aria-label="Importar propuesta">
          <div class="ws-card-head">
            <h4>Importar propuesta de la IA</h4>
            <p class="muted">Pega el JSON validado. Nada se aprueba ni publica solo: cada ítem pasa por revisión manual.</p>
          </div>
          <label>JSON de la IA <textarea v-model="importText" class="input prompt-box" rows="6" placeholder='{"version":"studio-proposals/2",...}' /></label>
          <div class="row">
            <button class="btn btn-primary btn-sm" :disabled="!importText.trim() || busyId === 'import'" @click="importProposal">{{ busyId === 'import' ? 'Importando…' : 'Importar y validar' }}</button>
            <button class="btn btn-secondary btn-sm" @click="loadProposals">Recargar</button>
          </div>
        </section>
        <div class="workspace-grid proposals-grid">
          <section class="ws-card" aria-label="Propuestas importadas">
            <div class="ws-card-head">
              <h4>Propuestas importadas</h4>
              <p class="muted">{{ proposals.length }} propuestas en el flujo editorial.</p>
            </div>
            <ul v-if="proposals.length" class="card-list">
              <li v-for="p in proposals" :key="p.id" class="card-row">
                <div class="card-main">
                  <p class="card-text">{{ p.title || '(sin título)' }}</p>
                  <p class="card-meta"><code>{{ p.id.slice(0, 8) }}</code> · {{ p.mode }} · {{ p.status }} · {{ p.item_count }} ítems ({{ p.pending_count }} pendientes)</p>
                </div>
                <div class="card-actions"><button class="btn-mini accent" @click="openProp(p.id)">Abrir</button><ConfirmButton :disabled="!!busyId" action-label="Eliminar propuesta" @confirm="deleteProposal(p.id)" /></div>
              </li>
            </ul>
            <p v-else class="empty-inline">Sin propuestas todavía. Importa un JSON para empezar.</p>
          </section>
          <section class="ws-card" aria-label="Detalle de propuesta">
            <template v-if="openProposal">
              <div class="ws-card-head">
                <h4>Propuesta <code>{{ (openProposal.proposal.id as string).slice(0, 8) }}</code> ({{ openProposal.proposal.status }}) <button class="btn-mini" @click="openProposal = null; clearEditItem()">cerrar</button></h4>
                <div class="row"><ConfirmButton :disabled="!!busyId" action-label="Eliminar propuesta" @confirm="deleteProposal(openProposal.proposal.id as string)" /></div>
              </div>
              <ul class="card-list">
                <li v-for="it in openProposal.items" :key="it.id as string" class="card-row" :class="{ 'card-row-editing': editingItemId === (it.id as string) }">
                  <div class="card-main">
                    <template v-if="editingItemId === (it.id as string) && editingUnit">
                      <label class="field-label">Pregunta
                        <textarea v-model="editingUnit.text" class="input" rows="3" maxlength="280" />
                      </label>
                      <div class="row" style="gap:8px; margin:8px 0; flex-wrap:wrap;">
                        <label class="field-label" style="min-width:180px;">Categoría
                          <input v-model="editingUnit.category" class="input" maxlength="40" />
                        </label>
                        <label class="field-label" style="display:flex; align-items:center; gap:8px; margin-top:22px;">
                          <input v-model="editingUnit.allowFreeText" type="checkbox" /> Permitir respuesta libre
                        </label>
                      </div>
                      <div class="answers-editor">
                        <div class="answers-editor-head">
                          <strong>Respuestas de la pregunta</strong>
                          <span class="muted">{{ editingUnit.answers.length }} / 20</span>
                        </div>
                        <p class="muted" style="margin:4px 0 8px;">Se guarda la unidad completa. Cada respuesta pertenece solo a esta pregunta.</p>
                        <div v-for="(ans, ai) in editingUnit.answers" :key="ai" class="answer-edit-row">
                          <label class="field-label grow">Respuesta {{ ai + 1 }}
                            <input v-model="ans.text" class="input" maxlength="140" />
                          </label>
                          <label class="field-label" style="min-width:140px;">Categoría
                            <input v-model="ans.category" class="input" maxlength="40" />
                          </label>
                          <label class="field-label" style="min-width:180px;">Nota
                            <input v-model="ans.note" class="input" maxlength="280" />
                          </label>
                          <button type="button" class="btn-mini danger" :disabled="savingItemId === (it.id as string)" @click="removeProposalAnswer(ai)">Quitar</button>
                        </div>
                        <div class="row" style="margin-top:8px; gap:8px; flex-wrap:wrap;">
                          <button type="button" class="btn-mini" :disabled="savingItemId === (it.id as string) || editingUnit.answers.length >= 20" @click="addProposalAnswer">+ Añadir respuesta</button>
                          <p v-if="editingUnit.answers.length < 1" class="muted" style="margin:8px 0 0;">Añade al menos 1 respuesta para guardar.</p>
                          <button type="button" class="btn-mini accent" :disabled="savingItemId === (it.id as string) || editingUnit.answers.length < 1" @click="saveProposalItem(it.id as string)">{{ savingItemId === (it.id as string) ? 'Guardando…' : 'Guardar unidad' }}</button>
                          <button type="button" class="btn-mini" :disabled="savingItemId === (it.id as string)" @click="cancelEditItem">Cancelar</button>
                        </div>
                      </div>
                    </template>
                    <template v-else>
                      <p class="card-text">{{ it.text }}</p>
                      <p class="card-meta">{{ it.kind }}<span v-if="it.kind === 'question'"> · {{ it.response_format }}</span> · {{ it.category }} · <strong>{{ it.status }}</strong><span v-if="it.card_id"> → <code>{{ it.card_id }}</code></span><span v-if="it.allow_free_text !== null && it.allow_free_text !== undefined"> · libre: {{ it.allow_free_text ? 'sí' : 'no' }}</span></p>
                      <p v-if="it.note" class="muted">Nota IA: {{ it.note }}</p>
                      <ul v-if="proposalAnswers(it).length" class="muted" style="margin: 4px 0 0 16px; padding: 0;">
                        <li v-for="(a, i) in proposalAnswers(it)" :key="i">“{{ a.text }}”<span v-if="a.category"> ({{ a.category }})</span><span v-if="a.note" class="muted"> — {{ a.note }}</span></li>
                      </ul>
                    </template>
                  </div>
                  <div class="card-actions">
                    <button v-if="(it.status === 'pending' || it.status === 'edited') && editingItemId !== (it.id as string) && it.kind === 'question' && it.answers_json" class="btn-mini" :disabled="!!busyId || !!savingItemId || !!editingItemId" @click="startEditItem(it as Record<string, unknown>)">Editar unidad</button>
                    <button v-if="it.status === 'pending' || it.status === 'edited'" class="btn-mini accent" :disabled="busyId === 'approve-' + (it.id as string) || savingItemId === (it.id as string) || editingItemId === (it.id as string)" @click="approveItem(it.id as string)">Aprobar</button>
                    <ConfirmButton v-if="it.status === 'pending' || it.status === 'edited'" :disabled="!!busyId || savingItemId === (it.id as string) || editingItemId === (it.id as string)" label="Rechazar" confirm-label="Confirmar rechazo" action-label="Rechazar ítem" @confirm="rejectItem(it.id as string)" />
                  </div>
                </li>
              </ul>
            </template>
            <div v-else class="ws-placeholder"><p class="muted">Abre una propuesta de la izquierda para revisar y decidir sus ítems.</p></div>
          </section>
        </div>
      </section>

      <!-- ADMINISTRADORES (solo owner) + MI CUENTA (todos) -->
      <!-- VALORACIONES -->
      <section v-if="tab === 'ratings'" class="dashsec" aria-label="Valoraciones de preguntas">
        <div class="tabs">
          <button v-for="p in RATING_PRESETS" :key="p.id" :class="{ active: rPreset === p.id }" @click="rPreset = p.id; applyRatingFilters()">{{ p.label }}</button>
        </div>
        <div class="filters toolbar" role="search">
          <label>Modo
            <select v-model="rMode" @change="applyRatingFilters()">
              <option value="">Todos</option>
              <option value="familiar">Familiar</option>
              <option value="adult">Adulto</option>
              <option value="chaos">Caos</option>
            </select>
          </label>
          <label>Estado
            <select v-model="rStatus" @change="applyRatingFilters()">
              <option value="">Todos</option>
              <option value="draft">Borrador</option>
              <option value="pending">En revisión</option>
              <option value="approved">Aprobada</option>
              <option value="published">Publicada</option>
              <option value="archived">Archivada</option>
            </select>
          </label>
          <label>Orden
            <select v-model="rSort" @change="applyRatingFilters()">
              <option value="approval">% aprobación</option>
              <option value="total">N.º valoraciones</option>
              <option value="up">N.º 👍</option>
              <option value="down">N.º 👎</option>
            </select>
          </label>
          <label>Dirección
            <select v-model="rOrder" @change="applyRatingFilters()">
              <option value="desc">Desc</option>
              <option value="asc">Asc</option>
            </select>
          </label>
          <label class="grow">Buscar <input v-model="rSearch" class="input" placeholder="Texto…" @keyup.enter="applyRatingFilters()" /></label>
          <button class="btn btn-secondary btn-sm" @click="applyRatingFilters()">Filtrar</button>
          <button class="btn btn-secondary btn-sm" :disabled="busyId === 'reconcile'" @click="reconcileRatings">{{ busyId === 'reconcile' ? 'Reconciliando…' : 'Reconciliar contadores' }}</button>
        </div>
        <p class="muted">{{ ratedTotal }} preguntas · página {{ rPage }}</p>
        <ul class="card-list">
          <li v-for="c in ratedCards" :key="c.id" class="card-row">
            <div class="card-main">
              <p class="card-text">{{ c.text }}</p>
              <p class="card-meta"><code>{{ c.id.slice(0, 8) }}</code> · {{ MODE_LABEL[c.mode] ?? c.mode }} · {{ STATUS_LABEL[c.status as keyof typeof STATUS_LABEL] ?? c.status }} · {{ c.category }} · <strong>{{ ratingLabel(c.rating) }}</strong> <span v-if="c.rating.total > 0">· 👍 {{ c.rating.up }} · 👎 {{ c.rating.down }}</span></p>
            </div>
            <div class="card-actions"><button class="btn-mini accent" :disabled="!!busyId" @click="openFromRatings(c.id)">Abrir ficha</button></div>
          </li>
        </ul>
        <p v-if="!ratedCards.length" class="muted">Sin preguntas para este filtro.</p>
        <div class="row">
          <button class="btn-mini" :disabled="rPage <= 1" @click="rPage--; loadRated()">← Anterior</button>
          <button class="btn-mini" :disabled="ratedCards.length < pageSize" @click="rPage++; loadRated()">Siguiente →</button>
        </div>
      </section>

      <!-- ACTIVIDAD -->
      <section v-if="tab === 'metrics'" class="dashsec metrics-sec" aria-label="Actividad del juego">
        <div class="metrics-toolbar">
          <div class="tabs" role="group" aria-label="Periodo">
            <button v-for="p in (['7d', '30d', '90d', 'all'] as const)" :key="p" :class="{ active: mPeriod === p }" :disabled="mBaselineSaving !== null" @click="changeMetricsPeriod(p)">{{ p === 'all' ? 'Todo' : p === '7d' ? '7 días' : p === '30d' ? '30 días' : '90 días' }}</button>
          </div>
          <div class="metrics-toolbar-side">
            <span v-if="mLoading && mLoaded" class="range-chip" role="status">Actualizando…</span>
            <span v-if="mData && mLoaded && !mLoading" class="range-chip" title="Ventana temporal analizada">{{ mRangeText }}</span>
            <span v-if="mComparisonText && mLoaded && !mLoading" class="range-chip" title="Periodo de comparación">{{ mComparisonText }}</span>
            <button class="btn btn-secondary btn-sm" :disabled="mLoading || mBaselineSaving !== null" @click="loadMetrics">Recargar</button>
          </div>
        </div>
        <ActivityBaselinePanel
          :role="adminUser?.role ?? 'editor'"
          :applied-baseline-at="mData?.baselineAt ?? null"
          :settings="mBaseline"
          :loaded="mLoaded"
          :loading="mLoading"
          :saving="mBaselineSaving"
          :error="mBaselineError"
          :notice="mBaselineNotice"
          @now="activateBaselineNow"
          @set="setBaselineDate"
          @clear="clearBaseline"
          @retry="retryBaseline"
        />
        <template v-if="mData">
          <div class="metrics-kpis" role="group" aria-label="Indicadores">
            <article class="m-kpi">
              <div class="m-kpi-top"><span class="m-kicker">Salas creadas</span><span class="m-chip period">Periodo</span></div>
              <strong class="m-kpi-value">{{ mData.rooms.created }}</strong>
              <span class="m-kpi-sub">Cohorte del periodo<template v-if="mData.rooms.createdPrev !== null"> · {{ deltaLabel(mData.rooms.created, mData.rooms.createdPrev) }} vs anterior</template></span>
            </article>
            <article class="m-kpi">
              <div class="m-kpi-top"><span class="m-kicker">Partidas iniciadas</span><span class="m-chip stock">{{ mData.baselineAt ? 'Desde baseline' : 'Histórico' }}</span></div>
              <strong class="m-kpi-value">{{ mData.matches.startedTotal }}</strong>
              <span class="m-kpi-sub">Acumulado<template v-if="mData.baselineAt"> desde el inicio de la medición</template><template v-else> · nuevas con fecha de inicio; antiguas pueden no tenerla</template></span>
            </article>
            <article class="m-kpi">
              <div class="m-kpi-top"><span class="m-kicker">Finalizadas verificables en el periodo</span><span class="m-chip period">Periodo</span></div>
              <strong class="m-kpi-value">{{ mData.matches.completedInPeriod }}</strong>
              <span class="m-kpi-sub">Cierres con completedAt<template v-if="mData.matches.completedInPeriodPrev !== null"> · {{ deltaLabel(mData.matches.completedInPeriod, mData.matches.completedInPeriodPrev) }} vs anterior</template> · {{ mData.matches.completedTotal }} {{ mData.baselineAt ? 'desde baseline' : 'históricas' }}<template v-if="mData.matches.completedUndated > 0"> · {{ mData.matches.completedUndated }} sin fecha</template></span>
            </article>
            <article class="m-kpi">
              <div class="m-kpi-top"><span class="m-kicker">Partidas abandonadas</span><span class="m-chip stock">Ahora</span></div>
              <strong class="m-kpi-value">{{ mData.matches.abandoned }}</strong>
              <span class="m-kpi-sub">Iniciadas que no se completaron ni siguen en curso</span>
            </article>
            <article class="m-kpi">
              <div class="m-kpi-top"><span class="m-kicker">Salas expiradas</span><span class="m-chip stock">Ahora</span></div>
              <strong class="m-kpi-value">{{ mData.rooms.expired }}</strong>
              <span class="m-kpi-sub">{{ mData.rooms.expiredWithAttempt }} con intento · {{ mData.rooms.expiredNeverStarted }} sin partida</span>
            </article>
            <article class="m-kpi">
              <div class="m-kpi-top"><span class="m-kicker">Partidas en curso</span><span class="m-chip stock">Ahora</span></div>
              <strong class="m-kpi-value">{{ mData.matches.inProgress }}</strong>
              <span class="m-kpi-sub">Partida activa con la sala en curso</span>
            </article>
          </div>

          <div class="metrics-grid">
            <section class="m-card m-funnel" aria-label="Embudo de salas">
              <header class="m-card-head">
                <div><p class="m-eyebrow">Cohorte del periodo · estado acumulado</p><h4>Embudo de salas</h4></div>
                <span class="m-chip">Población: {{ mData.rooms.created }} salas</span>
              </header>
              <p class="muted m-help">Porcentajes sobre las <strong>{{ mData.rooms.created }}</strong> salas creadas en el periodo. El estado de cada sala es el acumulado hasta ahora, no solo lo ocurrido dentro del periodo.</p>
              <div class="funnel">
                <div class="funnel-row">
                  <div class="funnel-label"><span>Salas creadas</span><small>100% · base</small></div>
                  <div class="funnel-bar"><i :style="{ width: sharePct(mData.rooms.created, mData.rooms.created) + '%' }"></i></div>
                  <strong>{{ mData.rooms.created }}</strong>
                </div>
                <div class="funnel-row">
                  <div class="funnel-label"><span>Con partida iniciada</span><small>{{ formatPct(mData.rates.roomToStarted) }} de las salas</small></div>
                  <div class="funnel-bar"><i :style="{ width: sharePct(mData.rooms.started, mData.rooms.created) + '%' }"></i></div>
                  <strong>{{ mData.rooms.started }}</strong>
                </div>
                <div class="funnel-row">
                  <div class="funnel-label"><span>Con partida completada</span><small>{{ formatPct(mData.rates.roomToCompleted) }} de las salas</small></div>
                  <div class="funnel-bar done"><i :style="{ width: sharePct(mData.rooms.completed, mData.rooms.created) + '%' }"></i></div>
                  <strong>{{ mData.rooms.completed }}</strong>
                </div>
              </div>
              <div class="rate-grid">
                <div class="rate-box"><span>Salas → inicio</span><strong>{{ formatPct(mData.rates.roomToStarted) }}</strong><small>{{ mData.rooms.started }} / {{ mData.rooms.created }} salas</small></div>
                <div class="rate-box"><span>Salas → completada</span><strong>{{ formatPct(mData.rates.roomToCompleted) }}</strong><small>{{ mData.rooms.completed }} / {{ mData.rooms.created }} salas</small></div>
                <div class="rate-box"><span>Partidas → completada (histórico)</span><strong>{{ formatPct(mData.rates.matchCompletion) }}</strong><small>{{ mData.matches.completedTotal }} / {{ mData.matches.startedTotal }} partidas</small></div>
              </div>
            </section>

            <section class="m-card m-pace" aria-label="Ritmo de juego">
              <header class="m-card-head">
                <div><p class="m-eyebrow">Actividad en el periodo</p><h4>Ritmo de juego</h4></div>
                <span class="m-chip">Población: {{ mData.stats.matches }} partidas con actividad</span>
              </header>
              <p class="muted m-help">Partidas con actividad durante el periodo ({{ mData.stats.matches }}). Medias y distribución usan exactamente esta población.</p>
              <div class="stat-grid">
                <div><span>Rondas por partida</span><strong>{{ formatAvg(mData.avgRoundsPlayed) }}</strong></div>
                <div><span>Jugadores por partida</span><strong>{{ formatAvg(mData.avgPlayers) }}</strong></div>
                <div><span>Respuestas enviadas</span><strong>{{ mData.answersSubmitted }}</strong></div>
                <div><span>Votos emitidos</span><strong>{{ mData.votesCast }}</strong></div>
              </div>
              <div class="dist-block">
                <div class="dist-head"><h5>Rondas configuradas por partida</h5><span>{{ mDistTotal }} partidas</span></div>
                <div v-if="mData.roundsConfigDist.length" class="dist-list">
                  <div v-for="r in mData.roundsConfigDist" :key="r.rounds" class="dist-row">
                    <span>{{ r.rounds === 0 ? 'Sin configurar' : r.rounds === 1 ? '1 ronda' : `${r.rounds} rondas` }}</span>
                    <div class="dist-bar"><i :style="{ width: sharePct(r.count, mData.stats.matches) + '%' }"></i></div>
                    <strong>{{ r.count }}</strong>
                  </div>
                </div>
                <p v-else class="muted">Sin partidas con actividad en el periodo.</p>
                <p v-if="mData.stats.matches > 0" class="m-sum">Suma de la distribución: {{ mDistTotal }} / {{ mData.stats.matches }} partidas</p>
              </div>
            </section>

            <section class="m-card m-evo" aria-label="Evolución diaria">
              <header class="m-card-head">
                <div><p class="m-eyebrow">Serie del periodo</p><h4>Evolución diaria</h4></div>
                <span class="m-chip period">Periodo</span>
              </header>
              <p class="muted m-help">Salas creadas y finalizaciones verificables (completedAt) por día (UTC). La fecha de archivo no se cuenta como cierre.</p>
              <p v-if="mData.period === 'all'" class="m-footnote">
                <template v-if="mData.baselineAt">
                  En «Todo», la gráfica de evolución diaria muestra como máximo los últimos 120 días disponibles desde el inicio de la medición. Los KPIs y sus totales no cambian: incluyen todo lo posterior al baseline.
                </template>
                <template v-else>
                  En «Todo», la gráfica de evolución diaria muestra como máximo los últimos 120 días disponibles del histórico. Los KPIs y sus totales no cambian: siguen incluyendo todo el histórico.
                </template>
              </p>
              <div v-if="mData.evolution.length" class="evo" :class="{ dense: mData.evolution.length > 14, 'very-dense': mData.evolution.length > 45 }" role="img" aria-label="Salas creadas y finalizaciones verificables por día">
                <div v-for="(d, i) in mData.evolution" :key="d.day" class="evo-day" :title="`${d.day}: ${d.rooms} salas, ${d.completed} finalizaciones verificables`">
                  <div class="evo-bars">
                    <i class="evo-b rooms" :style="{ height: barHeight(d.rooms, mMaxDay) + '%' }"></i>
                    <i class="evo-b done" :style="{ height: barHeight(d.completed, mMaxDay) + '%' }"></i>
                  </div>
                  <span class="evo-d" :class="{ blank: i % mLabelEvery !== 0 && i !== mData.evolution.length - 1 }">{{ i % mLabelEvery === 0 || i === mData.evolution.length - 1 ? shortDayLabel(d.day) : '' }}</span>
                </div>
              </div>
              <p v-else class="muted">Sin actividad en el periodo.</p>
              <p class="legend-row"><span><i class="dot rooms"></i>Salas creadas</span><span><i class="dot done"></i>Finalizaciones verificables (completedAt)</span></p>
              <p v-if="mData.matches.archivedUndatedInPeriod > 0" class="m-footnote">Además, {{ mData.matches.archivedUndatedInPeriod }} {{ mData.matches.archivedUndatedInPeriod === 1 ? 'partida archivada en el periodo solo tiene fecha de archivo (finishedAt), no de finalización; no se cuenta como cierre.' : 'partidas archivadas en el periodo solo tienen fecha de archivo (finishedAt), no de finalización; no se cuentan como cierres.' }}</p>
            </section>

            <section class="m-card m-states" aria-label="Estados actuales">
              <header class="m-card-head">
                <div><p class="m-eyebrow">Stock actual</p><h4>Estados ahora</h4></div>
                <span class="m-chip stock">No depende del periodo</span>
              </header>
              <p class="muted m-help">Estado de partidas y salas en el momento de la consulta.</p>
              <div class="state-list">
                <div class="state-row"><span>Partidas en curso</span><strong>{{ mData.matches.inProgress }}</strong></div>
                <div class="state-row warn"><span>Partidas abandonadas</span><strong>{{ mData.matches.abandoned }}</strong></div>
                <div class="state-row"><span>Salas expiradas</span><strong>{{ mData.rooms.expired }}</strong></div>
              </div>
              <div class="state-break">
                <p><strong>Salas expiradas por desenlace</strong></p>
                <ul>
                  <li>{{ mData.rooms.expiredNeverStarted }} sin partida iniciada</li>
                  <li>{{ mData.rooms.expiredCompleted }} con partida completada</li>
                  <li>{{ mData.rooms.expiredAbandoned }} con partida abandonada</li>
                </ul>
              </div>
              <p class="m-footnote">Abandonadas y expiradas no son excluyentes: una sala expirada puede tener una partida completada o abandonada. El desglose suma {{ mData.rooms.expired }} salas.</p>
            </section>

            <section class="m-card m-rank" aria-label="Ranking de preguntas">
              <header class="m-card-head">
                <div><p class="m-eyebrow">Snapshots de ronda</p><h4>Ranking de preguntas</h4></div>
                <span class="m-chip">Población: {{ mData.stats.matches }} partidas con actividad</span>
              </header>
              <p class="muted m-help">Apariciones de cada pregunta en rondas de las partidas con actividad en el periodo. Se separan preguntas completas, plantillas legadas con hueco ____ y contenido a revisar.</p>
              <div class="rank-group">
                <div class="rank-group-head"><h5>Preguntas completas</h5><span>{{ mData.topQuestions.length }} en el top</span></div>
                <ul v-if="mData.topQuestions.length" class="rank-list">
                  <li v-for="(q, i) in mData.topQuestions" :key="q.id + '-' + i" class="rank-row">
                    <span class="rank-pos">{{ i + 1 }}</span>
                    <div class="rank-main">
                      <p class="card-text">{{ q.text }}</p>
                      <p class="card-meta"><code>{{ q.id }}</code><span v-if="q.responseFormat"> · {{ q.responseFormat }}</span> · servida {{ q.times }} {{ q.times === 1 ? 'vez' : 'veces' }}</p>
                    </div>
                    <strong class="rank-count">{{ q.times }}×</strong>
                  </li>
                </ul>
                <p v-else class="empty-inline">Sin preguntas completas en el periodo.</p>
              </div>
              <div class="rank-subs">
                <div class="rank-group templates">
                  <div class="rank-group-head"><h5>Plantillas legadas válidas</h5><span>{{ mData.templateQuestions.length }}</span></div>
                  <p class="muted small">Formato cartas/híbrido con un único hueco ____. Son válidas, no incompletas; se listan aparte para no mezclarlas con el ranking principal.</p>
                  <ul v-if="mData.templateQuestions.length" class="rank-list compact">
                    <li v-for="(q, i) in mData.templateQuestions" :key="'t-' + q.id + '-' + i" class="rank-row">
                      <div class="rank-main">
                        <p class="card-text">{{ q.text }}</p>
                        <p class="card-meta"><code>{{ q.id }}</code><span v-if="q.responseFormat"> · {{ q.responseFormat }}</span> · servida {{ q.times }} {{ q.times === 1 ? 'vez' : 'veces' }}</p>
                      </div>
                      <strong class="rank-count">{{ q.times }}×</strong>
                    </li>
                  </ul>
                  <p v-else class="empty-inline">Sin plantillas legadas en el periodo.</p>
                </div>
                <div class="rank-group incomplete">
                  <div class="rank-group-head"><h5>Revisar: incompletas</h5><span>{{ mData.incompleteQuestions.length }}</span></div>
                  <p class="muted small">Texto vacío o hueco con formato no válido (por ejemplo, free_text o una marca distinta de ____). Se muestran para revisión editorial; no se borran ni se ocultan.</p>
                  <ul v-if="mData.incompleteQuestions.length" class="rank-list compact">
                    <li v-for="(q, i) in mData.incompleteQuestions" :key="'x-' + q.id + '-' + i" class="rank-row">
                      <div class="rank-main">
                        <p class="card-text">{{ q.text }}</p>
                        <p class="card-meta"><code>{{ q.id }}</code><span v-if="q.responseFormat"> · {{ q.responseFormat }}</span> · servida {{ q.times }} {{ q.times === 1 ? 'vez' : 'veces' }}</p>
                      </div>
                      <strong class="rank-count">{{ q.times }}×</strong>
                    </li>
                  </ul>
                  <p v-else class="empty-inline">Sin contenido incompleto detectado en el periodo.</p>
                </div>
              </div>
            </section>

            <section class="m-card m-notes" aria-label="Definiciones y limitaciones">
              <details open>
                <summary>Definiciones y limitaciones de los datos</summary>
                <ul class="notes-list">
                  <li v-for="note in mData.notes" :key="note">{{ note }}</li>
                </ul>
              </details>
            </section>
          </div>
        </template>
        <p v-else-if="mLoading && !mLoaded" class="muted" role="status">Cargando actividad…</p>
        <p v-else-if="!mLoading && !mBaselineError" class="muted">Sin datos todavía.</p>
      </section>

      <section v-if="tab === 'users'" class="dashsec" aria-label="Gestión de administradores">
        <template v-if="isOwner">
          <div class="workspace-grid team-grid">
            <section class="ws-card" aria-label="Administradores">
              <div class="ws-card-head">
                <h4>Administradores</h4>
                <p class="muted">Cada colaborador entra con su propio usuario y contraseña. Nunca compartas tu cuenta.</p>
              </div>
              <div class="row">
                <button class="btn btn-primary btn-sm" @click="showNewAdmin = !showNewAdmin">{{ showNewAdmin ? 'Ocultar formulario' : '+ Invitar administrador' }}</button>
                <button class="btn btn-secondary btn-sm" :disabled="loadingUsers" @click="loadUsers">Recargar</button>
              </div>
              <div v-if="showNewAdmin" class="card-form">
                <h4>Nuevo administrador (alta segura)</h4>
                <div class="form-grid">
                  <label>Usuario <input v-model="newAdmin.username" class="input" maxlength="64" placeholder="Ej: maria.edita" autocomplete="off" /></label>
                  <label>Rol
                    <select v-model="newAdmin.role">
                      <option value="editor">Editor (recomendado)</option>
                      <option value="owner">Propietario</option>
                    </select>
                  </label>
                </div>
                <label>Contraseña temporal (mín. 12 caracteres; compártela por un canal seguro)
                  <input v-model="newAdmin.password" class="input" type="text" maxlength="256" placeholder="Se pide cambio al entrar" autocomplete="off" />
                </label>
                <div class="row">
                  <button class="btn btn-secondary btn-sm" @click="suggestPassword">Generar contraseña</button>
                  <button class="btn btn-primary btn-sm" :disabled="!newAdmin.username.trim() || newAdmin.password.length < 12 || busyId === 'new-admin'" @click="createAdminUser">{{ busyId === 'new-admin' ? 'Creando…' : 'Crear acceso' }}</button>
                </div>
                <p class="muted">El nuevo administrador debe cambiar su contraseña en «Mi cuenta» al entrar.</p>
              </div>
              <p v-if="loadingUsers" class="muted" role="status">Cargando administradores…</p>
              <ul v-else class="card-list team-list">
                <li v-for="u in users" :key="u.id" class="card-row">
                  <div class="card-main">
                    <p class="card-text">{{ u.username }} <span v-if="u.id === adminUser?.id" class="muted">(tú)</span></p>
                    <p class="badges">
                      <span class="badge" :class="u.role === 'owner' ? 'unit' : 'mode'">{{ u.role === 'owner' ? 'propietario' : 'editor' }}</span>
                      <span v-if="u.disabledAt" class="badge status" data-s="rejected">acceso revocado</span>
                      <span v-else class="badge status" data-s="published">activo</span>
                      <span class="badge cat">último acceso: {{ u.lastLoginAt ?? 'nunca' }}</span>
                    </p>
                  </div>
                  <div class="card-actions">
                    <button v-if="u.role !== 'owner'" class="btn-mini" :disabled="!!busyId || u.id === adminUser?.id" @click="setUserRole(u.id, 'owner')">Hacer propietario</button>
                    <button v-if="u.role !== 'editor'" class="btn-mini" :disabled="!!busyId || u.id === adminUser?.id" @click="setUserRole(u.id, 'editor')">Pasar a editor</button>
                    <button v-if="!u.disabledAt" class="btn-mini danger" :disabled="!!busyId || u.id === adminUser?.id" @click="setUserDisabled(u.id, true)">Revocar acceso</button>
                    <button v-else class="btn-mini accent" :disabled="!!busyId" @click="setUserDisabled(u.id, false)">Rehabilitar</button>
                    <button class="btn-mini" :disabled="!!busyId" @click="revokeSessions(u.id)">Cerrar sesiones</button>
                  </div>
                </li>
              </ul>
            </section>
            <section class="ws-card" aria-label="Mi cuenta">
              <div class="ws-card-head">
                <h4>Mi cuenta</h4>
                <p class="muted">Cambia tu contraseña de acceso al panel.</p>
              </div>
              <div class="form-grid">
                <label>Actual <input v-model="pwForm.current" class="input" type="password" autocomplete="current-password" /></label>
                <label>Nueva (mín. 12) <input v-model="pwForm.next" class="input" type="password" autocomplete="new-password" /></label>
                <label>Confirmar <input v-model="pwForm.confirm" class="input" type="password" autocomplete="new-password" @keyup.enter="changeOwnPassword" /></label>
              </div>
              <div class="row">
                <button class="btn btn-primary btn-sm" :disabled="!pwForm.current || pwForm.next.length < 12 || busyId === 'pw-change'" @click="changeOwnPassword">{{ busyId === 'pw-change' ? 'Guardando…' : 'Cambiar mi contraseña' }}</button>
              </div>
            </section>
          </div>
        </template>
        <template v-else>
          <section class="ws-card narrow-card" aria-label="Mi cuenta">
            <div class="ws-card-head">
              <h4>Mi cuenta</h4>
              <p class="muted">Has entrado como <strong>{{ adminUser?.username }}</strong> (editor).</p>
            </div>
            <div class="form-grid">
              <label>Actual <input v-model="pwForm.current" class="input" type="password" autocomplete="current-password" /></label>
              <label>Nueva (mín. 12) <input v-model="pwForm.next" class="input" type="password" autocomplete="new-password" /></label>
              <label>Confirmar <input v-model="pwForm.confirm" class="input" type="password" autocomplete="new-password" @keyup.enter="changeOwnPassword" /></label>
            </div>
            <div class="row">
              <button class="btn btn-primary btn-sm" :disabled="!pwForm.current || pwForm.next.length < 12 || busyId === 'pw-change'" @click="changeOwnPassword">{{ busyId === 'pw-change' ? 'Guardando…' : 'Cambiar mi contraseña' }}</button>
            </div>
          </section>
        </template>
      </section>
        </div>
      </div>

    </template>
  </div>
</template>

<style scoped>
.studio {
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
  max-width: none; width: 100%; margin: 0; padding: 20px 24px 48px; display: grid; gap: 18px; min-width: 0;
  color: var(--ink);
  /* Safari iOS infla el texto en horizontal si no se fija explícitamente. */
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
.banner { display: flex; gap: 10px; align-items: center; justify-content: space-between; background: rgba(31, 27, 43, .9); border: 1px solid var(--line); padding: 12px 16px; border-radius: 14px; font-weight: 600; }
.ok-banner { border-color: rgba(255, 210, 31, .45); }
.error-banner { border-color: rgba(251, 43, 129, .5); }
.link-btn { background: none; border: none; color: inherit; text-decoration: underline; cursor: pointer; font-size: inherit; padding: 2px 4px; }

/* Cabecera del dashboard */
.dash { display: grid; grid-template-columns: 244px minmax(0, 1fr); gap: 20px; align-items: start; min-width: 0; }
.side { position: sticky; top: 76px; background: rgba(31, 27, 43, .72); border: 1px solid var(--line); border-radius: 22px; padding: 20px 16px; display: grid; gap: 18px; align-content: start; max-height: calc(100vh - 96px); overflow: auto; }
.side-brand { display: flex; gap: 12px; align-items: center; padding: 4px 6px 8px; }
.side-brand .side-logo { height: 40px; width: auto; max-width: 120px; border-radius: 9px; flex-shrink: 0; }
.side-brand-text { min-width: 0; }
.side-brand-text .eyebrow { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-title { display: block; }
.eyebrow { color: var(--acid); font-weight: 700; text-transform: uppercase; letter-spacing: .14em; font-size: .68rem; margin: 0 0 2px; }
.side-title { font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: 1.02rem; letter-spacing: -.01em; }
.sidenav { display: grid; gap: 6px; }
.sidenav button { display: flex; align-items: center; gap: 10px; background: transparent; border: 0; color: var(--muted); border-radius: 12px; padding: 11px 14px; font-weight: 700; font-size: .9rem; cursor: pointer; text-align: left; border-left: 3px solid transparent; }
.sidenav button:hover { color: var(--ink); background: rgba(255, 255, 255, .04); }
.sidenav button.active { color: var(--ink); background: rgba(255, 210, 31, .08); border-left-color: var(--acid); }
.sidenav button:focus-visible { outline: 2px solid var(--acid); outline-offset: 2px; }
.nav-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; opacity: .45; flex-shrink: 0; }
.sidenav button.active .nav-dot { opacity: 1; color: var(--acid); }
.nav-label { flex: 1; }
.nav-count { background: rgba(255, 176, 32, .15); border: 1px solid rgba(255, 176, 32, .5); color: var(--orange); border-radius: 999px; padding: 1px 9px; font-size: .72rem; font-weight: 800; }
.side-foot { border-top: 1px solid var(--line); padding: 12px 6px 0; color: var(--muted); font-size: .78rem; }
.main { display: grid; gap: 16px; align-content: start; min-width: 0; }
.pagehead { display: flex; gap: 14px; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; }
.pagehead .crumb { color: var(--acid); font-weight: 700; text-transform: uppercase; letter-spacing: .14em; font-size: .7rem; margin: 0 0 4px; }
.pagehead h2 { margin: 0; font-size: clamp(1.6rem, 3vw, 2.2rem); font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; letter-spacing: -.02em; line-height: 1; }
.pagehead .muted { margin-top: 6px; max-width: 640px; }
.pagehead-side { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.dashsec { display: grid; gap: 16px; align-content: start; min-width: 0; }
.workspace-grid { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, .9fr); gap: 16px; align-items: start; min-width: 0; }
.proposals-grid { grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); }
.team-grid { grid-template-columns: minmax(0, 1.3fr) minmax(0, .7fr); }
.ws-card { background: rgba(31, 27, 43, .72); border: 1px solid var(--line); border-radius: 20px; padding: 18px; display: grid; gap: 14px; align-content: start; min-width: 0; }
.ws-card-head { display: grid; gap: 4px; }
.ws-card h4 { margin: 0; font-size: 1.05rem; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; letter-spacing: -.01em; }
.ws-card-head .muted { margin: 0; }
.ws-placeholder { border: 1px dashed var(--line); border-radius: 16px; padding: 20px; text-align: center; }
.narrow-card { max-width: 780px; }

/* KPIs editoriales */
.kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.kpi { background: rgba(255, 255, 255, .03); border: 1px solid var(--line); border-radius: 16px; padding: 12px 16px; display: grid; gap: 2px; text-align: left; color: inherit; cursor: pointer; transition: border-color .12s, transform .12s; font: inherit; }
.kpi:hover { border-color: rgba(255, 210, 31, .5); transform: translateY(-1px); }
.kpi.active { border-color: var(--acid); background: rgba(255, 210, 31, .07); }
.kpi-n { font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: 1.7rem; line-height: 1; }
.kpi-l { color: var(--muted); font-size: .76rem; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; }
.kpi.ok .kpi-n { color: #34d399; }
.kpi.warn .kpi-n { color: var(--orange); }

/* Pestañas de presets (valoraciones) */
.tabs { display: flex; gap: 8px; flex-wrap: wrap; }
.tabs button { background: transparent; color: var(--muted); border: 1px solid var(--line); padding: 9px 18px; border-radius: 999px; font-weight: 700; font-size: .85rem; cursor: pointer; min-height: 40px; }
.tabs button:hover { color: var(--ink); border-color: rgba(255, 210, 31, .5); }
.tabs button.active { background: var(--acid); color: #121018; border-color: var(--acid); font-weight: 800; }
.tabs button:focus-visible { outline: 2px solid var(--acid); outline-offset: 2px; }

/* Barra de herramientas */
.toolbar { background: rgba(31, 27, 43, .72); border: 1px solid var(--line); border-radius: 18px; padding: 14px 16px; }

/* Botones */
.btn { font: inherit; border-radius: 14px; padding: 12px 20px; font-size: .92rem; font-weight: 800; cursor: pointer; border: 0; transition: transform .12s, box-shadow .12s, opacity .15s; display: inline-flex; align-items: center; justify-content: center; min-height: 48px; }
.btn-primary { background: var(--acid); color: #121018; font-family: 'Bricolage Grotesque', sans-serif; box-shadow: 5px 5px 0 rgba(251, 43, 129, .55); }
.btn-primary:hover:not(:disabled) { transform: translate(-2px, -2px); box-shadow: 7px 7px 0 rgba(251, 43, 129, .55); }
.btn-primary:active:not(:disabled) { transform: translate(1px, 1px); box-shadow: 2px 2px 0 rgba(251, 43, 129, .55); }
.btn-secondary { background: transparent; color: var(--ink); border: 2px solid rgba(255, 255, 255, .25); box-shadow: none; }
.btn-secondary:hover { border-color: rgba(255, 210, 31, .6); }
.btn-danger { background: rgba(251, 43, 129, .14); color: #ff8a8a; border: 1px solid rgba(251, 43, 129, .5); box-shadow: none; }
.btn-danger:hover { background: rgba(251, 43, 129, .22); }
.btn-sm { padding: 9px 16px; font-size: .85rem; min-height: 40px; border-radius: 12px; }
.btn:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; transform: none; }
.btn:focus-visible { outline: 2px solid var(--acid); outline-offset: 2px; }

.btn-mini { font: inherit; background: rgba(255, 255, 255, .04); border: 1px solid rgba(255, 255, 255, .18); color: inherit; border-radius: 10px; padding: 8px 13px; font-size: .8rem; font-weight: 700; cursor: pointer; white-space: nowrap; min-height: 36px; transition: border-color .12s, background .12s; }
.btn-mini:hover { border-color: rgba(255, 210, 31, .6); }
.btn-mini.accent { border-color: rgba(255, 210, 31, .55); color: var(--acid); }
.btn-mini.danger { border-color: rgba(251, 43, 129, .5); color: #ff8a8a; }
.btn-mini:disabled { opacity: .45; cursor: not-allowed; }
.btn-mini:focus-visible { outline: 2px solid var(--acid); outline-offset: 2px; }

/* Filtros */
.filters { display: flex; gap: 12px; flex-wrap: wrap; align-items: flex-end; }
.filters label, .form-grid label, .field { display: grid; gap: 6px; font-size: .8rem; font-weight: 700; color: #e9e4f5; align-content: start; }
.filters label { min-width: 120px; }
.form-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); align-items: end; }
.grow { flex: 1; min-width: 170px; }
.chips { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.chip { display: inline-flex; gap: 6px; align-items: center; background: rgba(255, 210, 31, .1); border: 1px solid rgba(255, 210, 31, .4); border-radius: 999px; padding: 4px 6px 4px 12px; font-size: .78rem; font-weight: 700; }
.chip-x { background: none; border: none; color: inherit; cursor: pointer; font-size: .95rem; line-height: 1; padding: 0 4px; opacity: .8; }
.chip-x:hover { opacity: 1; }

/* Biblioteca: filas editoriales densas */
.card-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.card-row { background: rgba(255, 255, 255, .03); border: 1px solid var(--line); border-radius: 16px; padding: 12px 16px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: start; transition: border-color .12s, background .12s; overflow: hidden; }
.card-row.special { border-color: rgba(195, 30, 253, .45); background: rgba(120, 80, 200, .07); }
li.card-row:has(.row-open) { padding: 0; grid-template-columns: 1fr; }
li.card-row:has(.row-open):hover { border-color: rgba(255, 210, 31, .45); background: rgba(255, 210, 31, .03); }
.row-open { all: unset; display: grid; grid-template-columns: 4px minmax(0, 1fr) auto; gap: 14px; align-items: center; width: 100%; cursor: pointer; box-sizing: border-box; padding: 12px 16px 12px 12px; }
.row-open:focus-visible { outline: 2px solid var(--acid); outline-offset: 2px; }
.rail { width: 4px; align-self: stretch; border-radius: 99px; background: var(--muted); opacity: .5; }
.rail[data-s="published"] { background: #34d399; opacity: 1; }
.rail[data-s="approved"] { background: #7dd3fc; opacity: 1; }
.rail[data-s="pending"] { background: var(--orange); opacity: 1; }
.rail[data-s="draft"] { background: var(--muted); }
.rail[data-s="rejected"], .rail[data-s="inactive"], .rail[data-s="archived"] { background: transparent; border: 1px solid rgba(255, 255, 255, .25); }
.row-body { min-width: 0; display: grid; gap: 6px; }
.card-text { margin: 0; line-height: 1.35; overflow-wrap: anywhere; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 700; font-size: 1.04rem; letter-spacing: -.01em; }
.row-open:hover .card-text { color: var(--acid); }
.go { color: var(--muted); font-size: 1.4rem; font-weight: 800; line-height: 1; }
li.card-row:has(.row-open):hover .go { color: var(--acid); }
.badges { margin: 0; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.badge { display: inline-flex; gap: 6px; align-items: center; font-size: .7rem; font-weight: 800; letter-spacing: .04em; border-radius: 999px; padding: 3px 10px; border: 1px solid rgba(255, 255, 255, .16); background: rgba(255, 255, 255, .05); color: var(--muted); }
.badge.id { font-family: ui-monospace, monospace; font-weight: 400; }
.badge.mode { border-color: rgba(195, 30, 253, .5); color: #e9a8ff; }
.badge.kind { border-color: rgba(255, 210, 31, .45); color: var(--acid); }
.badge.fmt, .badge.effect { border-color: rgba(195, 30, 253, .55); color: #e9a8ff; }
.badge.unit { border-color: rgba(52, 211, 153, .55); color: #34d399; }
.badge.rating { border-color: rgba(255, 176, 32, .45); color: var(--orange); }
.badge.cat { opacity: .85; }
.badge.status::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.badge.status[data-s="published"] { border-color: rgba(52, 211, 153, .55); color: #34d399; }
.badge.status[data-s="approved"] { border-color: rgba(125, 211, 252, .55); color: #7dd3fc; }
.badge.status[data-s="pending"] { border-color: rgba(255, 176, 32, .55); color: var(--orange); }
.badge.status[data-s="draft"] { opacity: .75; }
.badge.status[data-s="rejected"], .badge.status[data-s="inactive"], .badge.status[data-s="archived"] { opacity: .6; }
.check { display: flex; gap: 10px; align-items: center; font-size: .85rem; }
.check input { width: 20px; height: 20px; accent-color: var(--pink); flex-shrink: 0; }
.card-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; align-items: center; }
.card-main { min-width: 0; display: grid; gap: 6px; }
.card-meta { color: var(--muted); font-size: .78rem; margin: 0; overflow-wrap: anywhere; }
code { font-family: ui-monospace, monospace; font-size: .78em; }
.empty { border: 1px dashed rgba(255, 255, 255, .25); border-radius: 18px; padding: 26px; text-align: center; color: var(--muted); }

/* Paginación */
.pager { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; justify-content: space-between; }
.page-size { display: flex; gap: 8px; align-items: center; font-size: .8rem; font-weight: 700; }
.page-size select { width: auto; }
.page-nav { display: flex; gap: 6px; align-items: center; }

/* Formularios y diálogo de confirmación */
.panel { background: rgba(31, 27, 43, .72); border: 1px solid var(--line); border-radius: 22px; padding: 20px; display: grid; gap: 16px; align-content: start; }
.panel.boxed { max-width: 560px; margin: 24px auto; }
.panel h3 { margin: 0; font-size: 1.2rem; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; }
.card-form { border: 1px dashed rgba(255, 210, 31, .45); border-radius: 18px; padding: 18px; display: grid; gap: 12px; align-content: start; background: rgba(0, 0, 0, .18); }
.card-form h4 { margin: 0; font-size: 1rem; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.row .grow { min-width: 0; }
.confirm-bar { border: 1px solid rgba(255, 176, 32, .55); background: rgba(255, 176, 32, .07); border-radius: 18px; padding: 14px 16px; display: grid; gap: 10px; }
.confirm-bar p { margin: 0; font-weight: 700; }
.prompt-box { font-family: ui-monospace, monospace; font-size: .78rem; width: 100%; }
.assist-box { margin-top: 4px; border-top: 1px dashed rgba(255, 255, 255, .18); padding-top: 14px; display: grid; gap: 12px; }
select, .input { background: #14121c; color: var(--ink); border: 2px solid rgba(255, 255, 255, .14); border-radius: 14px; padding: 11px 13px; font-size: .9rem; width: 100%; }
select:hover, .input:hover { border-color: rgba(255, 255, 255, .3); }
select:focus, .input:focus { outline: none; border-color: var(--acid); box-shadow: 0 0 0 4px rgba(255, 210, 31, .12); }
textarea.input { resize: vertical; line-height: 1.5; }
select:disabled, .input:disabled { opacity: .5; }

/* Actividad: métricas y visualizaciones */
.metrics-toolbar { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.metrics-toolbar-side { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.range-chip { background: rgba(255, 255, 255, .04); border: 1px solid var(--line); border-radius: 999px; padding: 7px 12px; font-size: .78rem; color: var(--muted); font-weight: 700; }
.metrics-kpis { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; min-width: 0; }
.m-kpi { background: rgba(31, 27, 43, .72); border: 1px solid var(--line); border-radius: 18px; padding: 14px; display: grid; gap: 8px; align-content: start; min-width: 0; }
.m-kpi-top { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; flex-wrap: wrap; }
.m-kicker { color: var(--muted); font-size: .72rem; font-weight: 800; text-transform: uppercase; letter-spacing: .07em; line-height: 1.25; }
.m-chip { display: inline-flex; align-items: center; gap: 4px; border-radius: 999px; padding: 3px 8px; font-size: .66rem; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; border: 1px solid rgba(255, 255, 255, .16); color: var(--muted); background: rgba(255, 255, 255, .04); white-space: nowrap; }
.m-chip.period { border-color: rgba(255, 210, 31, .45); color: var(--acid); background: rgba(255, 210, 31, .07); }
.m-chip.stock { border-color: rgba(125, 211, 252, .4); color: #7dd3fc; background: rgba(125, 211, 252, .06); }
.m-kpi-value { font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: clamp(1.8rem, 2.4vw, 2.2rem); line-height: 1; letter-spacing: -.02em; }
.m-kpi-sub { color: var(--muted); font-size: .76rem; line-height: 1.35; overflow-wrap: anywhere; }
.metrics-grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 14px; align-items: stretch; min-width: 0; }
.m-card { grid-column: span 12; background: rgba(31, 27, 43, .72); border: 1px solid var(--line); border-radius: 20px; padding: 18px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-content: start; min-width: 0; }
.m-funnel, .m-evo { grid-column: span 7; }
.m-pace, .m-states { grid-column: span 5; }
.m-card-head { display: flex; gap: 10px; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; }
.m-card-head h4 { margin: 0; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: 1.08rem; letter-spacing: -.01em; }
.m-eyebrow { margin: 0 0 3px; color: var(--acid); font-size: .68rem; font-weight: 800; text-transform: uppercase; letter-spacing: .12em; }
.m-help { margin: 0; font-size: .8rem; line-height: 1.45; }
.small { font-size: .78rem; line-height: 1.4; }
.funnel { display: grid; gap: 10px; }
.funnel-row { display: grid; grid-template-columns: minmax(140px, 1.1fr) minmax(80px, 2fr) auto; gap: 12px; align-items: center; font-size: .85rem; }
.funnel-label { display: grid; gap: 2px; min-width: 0; }
.funnel-label span { font-weight: 700; }
.funnel-label small { color: var(--muted); font-size: .74rem; }
.funnel-row > strong { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.15rem; min-width: 2.5ch; text-align: right; }
.funnel-bar { height: 14px; border-radius: 99px; background: rgba(255, 255, 255, .07); overflow: hidden; }
.funnel-bar > i { display: block; height: 100%; border-radius: 99px; background: var(--acid); opacity: .75; }
.funnel-bar.done > i { background: #34d399; opacity: 1; }
.rate-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; border-top: 1px dashed var(--line); padding-top: 12px; }
.rate-box { display: grid; gap: 3px; background: rgba(255, 255, 255, .03); border: 1px solid var(--line); border-radius: 14px; padding: 10px 12px; min-width: 0; }
.rate-box span { color: var(--muted); font-size: .72rem; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; }
.rate-box strong { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.25rem; line-height: 1.1; }
.rate-box small { color: var(--muted); font-size: .72rem; overflow-wrap: anywhere; }
.stat-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.stat-grid > div { background: rgba(255, 255, 255, .03); border: 1px solid var(--line); border-radius: 14px; padding: 10px 12px; display: grid; gap: 2px; min-width: 0; }
.stat-grid span { color: var(--muted); font-size: .72rem; font-weight: 700; }
.stat-grid strong { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.2rem; line-height: 1.1; }
.dist-block { border-top: 1px dashed var(--line); padding-top: 12px; display: grid; gap: 8px; }
.dist-head { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.dist-head h5 { margin: 0; font-size: .85rem; font-weight: 800; }
.dist-head span { color: var(--muted); font-size: .74rem; font-weight: 700; }
.dist-list { display: grid; gap: 6px; }
.dist-row { display: grid; grid-template-columns: 88px minmax(0, 1fr) auto; gap: 8px; align-items: center; font-size: .8rem; }
.dist-row > span { color: var(--muted); }
.dist-row > strong { font-family: 'Bricolage Grotesque', sans-serif; }
.dist-bar { height: 8px; border-radius: 99px; background: rgba(255, 255, 255, .07); overflow: hidden; }
.dist-bar > i { display: block; height: 100%; border-radius: 99px; background: var(--acid); opacity: .75; }
.m-sum { margin: 0; font-size: .74rem; color: var(--muted); }
.evo { display: flex; gap: 4px; align-items: end; min-height: 120px; padding: 0 2px 4px; width: 100%; min-width: 0; box-sizing: border-box; }
.evo.dense { gap: 2px; }
.evo.very-dense { gap: 1px; }
.evo-day { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; justify-items: center; min-width: 0; flex: 1 1 0; }
.evo-bars { display: flex; gap: 2px; align-items: flex-end; justify-content: center; height: 90px; width: 100%; min-width: 0; }
.evo.very-dense .evo-bars { gap: 0; }
.evo-b { flex: 1 1 0; min-width: 0; max-width: 8px; border-radius: 3px; background: var(--acid); opacity: .8; display: block; }
.evo-b.done { background: #34d399; }
.evo-d { font-size: .68rem; color: var(--muted); white-space: nowrap; min-height: 1em; line-height: 1; }
.evo-day:last-child .evo-d { justify-self: end; }
.evo-d.blank { overflow: hidden; }
.legend-row { display: flex; gap: 14px; flex-wrap: wrap; color: var(--muted); font-size: .78rem; margin: 0; }
.legend-row span { display: inline-flex; gap: 6px; align-items: center; }
.dot { width: 9px; height: 9px; border-radius: 3px; display: inline-block; background: var(--acid); }
.dot.done { background: #34d399; }
.state-list { display: grid; gap: 8px; }
.state-row { display: flex; justify-content: space-between; gap: 10px; align-items: center; background: rgba(255, 255, 255, .03); border: 1px solid var(--line); border-radius: 14px; padding: 10px 12px; }
.state-row span { font-weight: 700; font-size: .85rem; }
.state-row strong { font-family: 'Bricolage Grotesque', sans-serif; font-size: 1.3rem; }
.state-row.warn strong { color: var(--orange); }
.state-break { background: rgba(255, 176, 32, .05); border: 1px solid rgba(255, 176, 32, .22); border-radius: 14px; padding: 10px 12px; font-size: .8rem; }
.state-break p { margin: 0 0 4px; }
.state-break ul { margin: 0; padding-left: 18px; color: var(--muted); display: grid; gap: 2px; }
.m-footnote { margin: 0; color: var(--muted); font-size: .76rem; line-height: 1.45; }
.rank-group { display: grid; gap: 8px; min-width: 0; }
.rank-group-head { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.rank-group-head h5 { margin: 0; font-family: 'Bricolage Grotesque', sans-serif; font-size: .95rem; font-weight: 800; }
.rank-group-head span { color: var(--muted); font-size: .76rem; font-weight: 700; }
.rank-subs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; border-top: 1px dashed var(--line); padding-top: 14px; align-items: start; }
.rank-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.rank-row { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 10px; align-items: center; background: rgba(255, 255, 255, .03); border: 1px solid var(--line); border-radius: 14px; padding: 10px 12px; min-width: 0; }
.rank-list.compact .rank-row { grid-template-columns: minmax(0, 1fr) auto; }
.rank-pos { width: 26px; height: 26px; border-radius: 8px; background: rgba(255, 210, 31, .12); color: var(--acid); display: grid; place-items: center; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: .8rem; }
.rank-main { min-width: 0; display: grid; gap: 4px; }
.rank-main .card-text { font-size: .96rem; }
.rank-count { color: var(--acid); font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; font-size: 1rem; white-space: nowrap; }
.rank-group.templates { border: 1px solid rgba(195, 30, 253, .28); background: rgba(195, 30, 253, .04); border-radius: 16px; padding: 12px; }
.rank-group.incomplete { border: 1px solid rgba(255, 176, 32, .32); background: rgba(255, 176, 32, .04); border-radius: 16px; padding: 12px; }
.empty-inline { margin: 0; border: 1px dashed var(--line); border-radius: 12px; padding: 12px; color: var(--muted); font-size: .82rem; }
.m-notes details { display: grid; gap: 8px; }
.m-notes summary { cursor: pointer; font-weight: 800; font-size: .88rem; font-family: 'Bricolage Grotesque', sans-serif; }
.notes-list { margin: 10px 0 0; padding-left: 18px; display: grid; gap: 6px; color: var(--muted); font-size: .8rem; line-height: 1.45; }

/* Ficha de pregunta: 2 columnas en desktop */
.detail { display: grid; gap: 14px; align-content: start; }
.detail .back { justify-self: start; background: none; border: 0; color: var(--muted); font-weight: 700; padding: 8px 0; cursor: pointer; font-size: .92rem; min-height: 40px; }
.detail .back:hover { color: var(--ink); }
.detail .back { justify-self: start; background: none; border: 0; color: var(--muted); font-weight: 700; padding: 8px 0; cursor: pointer; font-size: .92rem; min-height: 40px; }
.detail .back:hover { color: var(--ink); }
.detail-grid { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr) 320px; align-items: start; }
.detail-main, .detail-side { display: grid; gap: 14px; align-content: start; min-width: 0; }
.detail-section { background: rgba(31, 27, 43, .72); border: 1px solid var(--line); border-radius: 20px; padding: 18px; display: grid; gap: 12px; align-content: start; }
.detail-section h4 { margin: 0; font-size: 1.02rem; font-family: 'Bricolage Grotesque', sans-serif; font-weight: 800; letter-spacing: -.01em; display: flex; gap: 8px; align-items: center; }
.card-label { font-size: .68rem; font-weight: 800; letter-spacing: .16em; color: var(--acid); display: block; margin-bottom: 2px; }
.qedit { font-family: 'Bricolage Grotesque', sans-serif !important; font-weight: 700; font-size: 1.15rem !important; line-height: 1.35 !important; }
.ans-n { display: inline-grid; place-items: center; min-width: 28px; height: 28px; border-radius: 9px; background: rgba(255, 210, 31, .12); color: var(--acid); font-weight: 800; font-size: .8rem; flex-shrink: 0; font-family: 'Bricolage Grotesque', sans-serif; }
.ans-row { display: flex; gap: 10px; align-items: flex-start; }
.ans-row .card-main { flex: 1; }
.ans-text { font-family: 'DM Sans', system-ui, sans-serif; font-weight: 600; font-size: .98rem; }
.preview-box { border-top: 1px dashed rgba(255, 255, 255, .18); padding-top: 12px; display: grid; gap: 8px; }
.preview-box h4 { margin: 0; font-size: .9rem; display: flex; gap: 8px; align-items: center; justify-content: space-between; font-family: 'Bricolage Grotesque', sans-serif; }

/* Listado: filas clicables */
.more-filters { width: 100%; }
.more-filters summary { cursor: pointer; font-size: .82rem; color: var(--muted); font-weight: 700; }
.more-filters summary:hover { color: var(--ink); }
.more-filters .filters { margin-top: 8px; }

@media (max-width: 1200px) {
  .metrics-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 1180px) {
  .m-funnel, .m-pace, .m-evo, .m-states { grid-column: span 6; }
}
@media (max-width: 1100px) {
  .detail-grid { grid-template-columns: 1fr; }
  .m-funnel, .m-pace, .m-evo, .m-states { grid-column: span 12; }
  .workspace-grid, .proposals-grid, .team-grid { grid-template-columns: 1fr; }
}
@media (max-width: 980px) {
  .studio { padding: 14px 12px 44px; }
  .dash { grid-template-columns: 1fr; gap: 12px; }
  .side { position: static; max-height: none; border-radius: 18px; padding: 10px 12px; gap: 10px; background: rgba(31, 27, 43, .72); }
  .side-brand { display: none; }
  .sidenav { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 2px; }
  .sidenav button { border: 1px solid var(--line); border-radius: 999px; padding: 8px 14px; border-left: 0; white-space: nowrap; min-height: 40px; }
  .sidenav button.active { border-color: var(--acid); }
  .nav-count { display: none; }
  .side-foot { border: 0; padding: 0; display: none; }
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rank-subs { grid-template-columns: 1fr; }
}
/* iOS Safari amplía al enfocar campos < 16px. No depende del ancho: una
   tablet táctil también lo hace, así que se aplica a cualquier puntero táctil
   grueso (el zoom manual del juego no se toca: esto es solo el Admin). */
@media (pointer: coarse) {
  select, .input, textarea.input { font-size: 16px; }
}
@media (max-width: 720px) {
  .studio { padding: 12px 12px 40px; }
  select, .input { font-size: 16px; }
  .panel { padding: 14px; border-radius: 20px; }
  .detail-section, .m-card, .ws-card { padding: 14px; border-radius: 18px; }
  .card-actions { justify-content: flex-start; }
  .ans-row .card-actions { justify-content: flex-start; }
  .team-list .card-row { grid-template-columns: minmax(0, 1fr); }
  .team-list .card-actions { justify-content: flex-start; }
  .filters label { min-width: 0; flex: 1 1 100%; }
  .form-grid { grid-template-columns: 1fr; }
  .card-row { grid-template-columns: minmax(0, 1fr); }
  .card-row .card-actions { justify-content: flex-start; }
  .answer-edit-row { flex-direction: column; align-items: stretch; }
  .answer-edit-row .grow { flex-basis: auto; }
  .dist-row { grid-template-columns: 64px minmax(0, 1fr) auto; }
  .pagehead-side, .metrics-toolbar-side { width: 100%; }
  .pagehead-side .btn, .pagehead-side .btn-mini, .metrics-toolbar-side .btn { flex: 1 1 auto; }
  textarea.input { min-height: 90px; }
  .prompt-box { font-size: .85rem; }
  .pager { flex-direction: column; align-items: stretch; }
  .page-nav { justify-content: center; }
  .qedit { font-size: 1.05rem !important; }
  .kpi-n { font-size: 1.4rem; }
  .metrics-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .m-kpi { padding: 12px; border-radius: 16px; }
  .m-kpi-value { font-size: 1.55rem; }
  .metrics-toolbar-side { width: 100%; justify-content: space-between; }
  .tabs button { padding: 8px 13px; font-size: .8rem; }
  .funnel-row { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 10px; }
  .funnel-label { grid-column: 1 / -1; }
  .funnel-bar { grid-column: 1 / 2; }
  .funnel-row > strong { grid-column: 2 / 3; }
  .rate-grid { grid-template-columns: 1fr; }
  .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dist-row { grid-template-columns: 78px minmax(0, 1fr) auto; }
  .rank-row { grid-template-columns: 24px minmax(0, 1fr) auto; padding: 10px; }
  .rank-list.compact .rank-row { grid-template-columns: minmax(0, 1fr) auto; }
}
@media (max-width: 380px) {
  .metrics-kpis { grid-template-columns: 1fr; }
}

.card-row-editing { align-items: flex-start; }
.answers-editor { margin-top: 10px; padding: 10px; border: 1px solid rgba(255,255,255,.12); border-radius: 10px; background: rgba(255,255,255,.02); }
.answers-editor-head { display:flex; justify-content:space-between; gap:8px; align-items:center; }
.answer-edit-row { display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap; padding:8px 0; border-bottom:1px solid rgba(255,255,255,.06); }
.answer-edit-row:last-child { border-bottom:0; }
.answer-edit-row .grow { flex: 1 1 260px; }
.field-label { display:flex; flex-direction:column; gap:4px; font-size:12px; }
</style>
