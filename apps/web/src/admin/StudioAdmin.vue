<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { adminFetch, adminLogin, adminLogout, adminMe, adminListUsers, adminCreateUser, adminUpdateUser, adminRevokeUserSessions, adminChangePassword, NEXT_STATUS, type AdminUser, type ManagedAdminUser, type StudioCard } from './api';
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, clampPage, pageCount, pageOffset, visibleRange } from './paging';
import ConfirmButton from './ConfirmButton.vue';

// ---------------------------------------------------------------- estado base
const username = ref('');
const password = ref('');
const adminUser = ref<AdminUser | null>(null);
const authed = ref(false);
const booting = ref(false);
const banner = ref<{ kind: 'ok' | 'err'; text: string } | null>(null);
const tab = ref<'biblio' | 'generar' | 'propuestas' | 'users'>('biblio');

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
    say('ok', `Sesión iniciada como ${res.user.username} (${res.user.role === 'owner' ? 'propietario' : 'editor'}).`);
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

/** Las publicadas y las especiales no se editan: se duplican o se archivan. */
function canEdit(c: StudioCard): boolean {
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

async function openUnit(id: string) {
  try {
    const res = await adminFetch<{ card: StudioCard }>(`/admin/cards/${id}`);
    unitCard.value = res.card;
    newAnswerText.value = '';
    newAnswerCategory.value = '';
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo abrir la unidad.');
  }
}

async function addAnswer() {
  if (!unitCard.value || answersBusy.value || !newAnswerText.value.trim()) return;
  answersBusy.value = true;
  try {
    const res = await adminFetch<{ card: StudioCard }>(`/admin/cards/${unitCard.value.id}/answers`, {
      method: 'POST',
      body: { text: newAnswerText.value.trim(), category: newAnswerCategory.value.trim() || undefined },
    });
    unitCard.value = res.card;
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
    editing.value = null;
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
    await loadCards();
    say('ok', `${id} eliminada.`);
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo eliminar.');
  } finally {
    busyId.value = null;
  }
}

async function showHistory(id: string) {
  try {
    const res = await adminFetch<{ card: StudioCard; history: Array<{ changed_at: string; change: string; note: string }> }>(`/admin/cards/${id}`);
    historyFor.value = id;
    historyRows.value = res.history;
  } catch (e) {
    say('err', e instanceof Error ? e.message : 'No se pudo cargar el historial.');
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

// ---------------------------------------------------------------- propuestas
const importText = ref('');
const proposals = ref<Array<{ id: string; mode: string; title: string; status: string; created_at: string; updated_at: string; item_count: number; pending_count: number }>>([]);
const openProposal = ref<{ proposal: Record<string, string>; items: Array<Record<string, string | boolean | null>> } | null>(null);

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
    openProposal.value = await adminFetch(`/admin/proposals/${id}`);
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

function effectId(c: StudioCard): string {
  const e = c.effect as { id?: unknown } | null | undefined;
  return typeof e?.id === 'string' ? e.id : '(sin efecto)';
}

onMounted(() => {
  void restoreSession();
});
</script>

<template>
  <div class="studio">
    <div class="studio-head">
      <div>
        <p class="eyebrow">Caos en la Mesa · solo equipo editorial</p>
        <h2>Content Studio</h2>
      </div>
      <div v-if="authed" class="studio-head-actions">
        <span v-if="adminUser" class="badge" :class="isOwner ? 'unit' : 'mode'">{{ adminUser.username }} · {{ isOwner ? 'propietario' : 'editor' }}</span>
        <span v-if="pendingCount" class="pending-chip">{{ pendingCount }} pendientes</span>
        <button class="btn btn-secondary btn-sm" @click="logout">Cerrar sesión</button>
      </div>
    </div>

    <p v-if="banner" class="banner" :class="banner.kind === 'ok' ? 'ok-banner' : 'error-banner'" role="status">
      {{ banner.text }} <button class="link-btn" @click="banner = null">cerrar</button>
    </p>

    <!-- Acceso -->
    <section v-if="!authed" class="panel">
      <h3>Acceso al panel editorial</h3>
      <p class="muted">Acceso solo para administradores. La sesión se guarda en una cookie HttpOnly del servidor.</p>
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
      <nav class="tabs" role="tablist" aria-label="Secciones del Content Studio">
        <button role="tab" :aria-selected="tab === 'biblio'" :class="{ active: tab === 'biblio' }" @click="tab = 'biblio'">Preguntas</button>
        <button role="tab" :aria-selected="tab === 'generar'" :class="{ active: tab === 'generar' }" @click="tab = 'generar'">Generar</button>
        <button role="tab" :aria-selected="tab === 'propuestas'" :class="{ active: tab === 'propuestas' }" @click="tab = 'propuestas'">Propuestas</button>
        <button role="tab" :aria-selected="tab === 'users'" :class="{ active: tab === 'users' }" @click="tab = 'users'; loadUsers()">{{ isOwner ? 'Administradores' : 'Mi cuenta' }}</button>
      </nav>

      <!-- BIBLIOTECA -->
      <section v-if="tab === 'biblio'" class="panel" aria-label="Preguntas de contenido">
        <p class="muted">Cada pregunta es una unidad editorial con sus propias respuestas. Crea la pregunta, añade al menos 5 respuestas y muévela por <strong>Borrador → En revisión → Aprobada → Publicada</strong>. Solo el propietario publica.</p>
        <div class="filters" role="search">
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
          <label class="grow">Buscar
            <input v-model="fSearch" class="input" placeholder="Texto… (Enter para buscar)" @keyup.enter="applyFilters" />
          </label>
          <button class="btn btn-secondary btn-sm" :disabled="loadingCards" @click="applyFilters">Filtrar</button>
          <button class="btn btn-secondary btn-sm" :disabled="!activeFilters.length" @click="clearFilters">Limpiar</button>
          <button class="btn btn-primary btn-sm" @click="showCreate = !showCreate">+ Nueva pregunta</button>
        </div>

        <div v-if="activeFilters.length" class="chips" aria-label="Filtros activos">
          <span v-for="f in activeFilters" :key="f.key" class="chip">{{ f.label }} <button class="chip-x" :aria-label="'Quitar filtro ' + f.label" @click="removeFilter(f.key)">×</button></span>
          <span class="muted">{{ totalCards }} resultado{{ totalCards === 1 ? '' : 's' }}</span>
        </div>

        <div v-if="confirmAsk && confirmAsk.action === 'status'" class="confirm-bar" role="alertdialog" aria-label="Confirmar cambio de estado">
          <p>{{ confirmAsk.label }}</p>
          <div class="row">
            <button class="btn btn-danger btn-sm" @click="confirmGo">Sí, continuar</button>
            <button class="btn btn-secondary btn-sm" @click="confirmAsk = null">Cancelar</button>
          </div>
        </div>

        <div v-if="showCreate" class="card-form">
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

        <p v-if="loadingCards" class="muted" role="status">Cargando…</p>
        <template v-else>
          <p v-if="!cards.length && totalCards > 0" class="empty" role="status">Sin resultados con estos filtros. <button class="link-btn" @click="clearFilters">Limpiar filtros</button></p>
          <p v-else-if="!cards.length" class="empty" role="status">No hay preguntas todavía. Crea tu primera pregunta arriba: entrará como borrador y se publicará solo tras revisión.</p>
          <template v-else>
            <ul class="card-list">
              <li v-for="c in cards" :key="c.id" class="card-row" :class="{ special: c.kind === 'special' }">
                <div class="card-main">
                  <p class="card-text">{{ c.text }}</p>
                  <p class="badges">
                    <code class="badge id">{{ c.id }}</code>
                    <span class="badge mode">{{ c.mode }}</span>
                    <span class="badge kind">{{ c.kind }}</span>
                    <span v-if="c.kind === 'question' && !c.is_unit" class="badge fmt">{{ c.response_format }}</span>
                    <span v-if="c.is_unit" class="badge unit">unidad · {{ c.answers?.length ?? 0 }} resp.</span>
                    <span v-if="c.kind === 'special'" class="badge effect">efecto {{ effectId(c) }}</span>
                    <span class="badge rating">{{ c.contentRating ?? '—' }}</span>
                    <span class="badge cat">{{ c.category }}</span>
                    <span class="badge status" :data-s="c.status">{{ STATUS_LABEL[c.status] ?? c.status }}</span>
                  </p>
                  <p v-if="c.kind === 'special'" class="muted">Solo lectura: conserva el efecto de juego original.</p>
                  <p v-else-if="c.status === 'published'" class="muted">Publicada: duplícala para editar sin tocar el mazo.</p>
                  <p v-else-if="c.is_unit" class="muted">Pregunta con {{ c.answers?.length ?? 0 }} respuestas propias · libre: {{ c.allow_free_text ? 'sí' : 'no' }}.</p>
                </div>
                <div class="card-actions">
                  <button v-if="canEdit(c)" class="btn-mini" :disabled="!!busyId" @click="editing = { ...c }">Editar</button>
                  <button v-if="c.kind !== 'special'" class="btn-mini" :disabled="busyId === 'dup-' + c.id" @click="duplicate(c.id)">Duplicar</button>
                  <button class="btn-mini" @click="showHistory(c.id)">Historial</button>
                    <ConfirmButton v-if="c.kind !== 'special' && c.status !== 'published'" :disabled="!!busyId" action-label="Eliminar carta" @confirm="deleteCard(c.id)" />
                  <button v-if="c.kind === 'question'" class="btn-mini" :disabled="combosBusy" @click="showCombos(c.id)">Vista previa</button>
                  <button v-if="c.is_unit" class="btn-mini accent" @click="openUnit(c.id)">Respuestas ({{ c.answers?.length ?? 0 }})</button>
                  <template v-for="s in (NEXT_STATUS[c.status] ?? [])" :key="s">
                    <button v-if="s !== 'published' || canPublish" class="btn-mini accent" :disabled="busyId === 'status-' + c.id" @click="askStatus(c.id, s)" :title="s === 'published' ? 'Publicar: entra en los mazos (solo propietario)' : 'Cambiar estado'">→ {{ STATUS_LABEL[s] ?? s }}</button>
                  </template>
                  <span v-if="(NEXT_STATUS[c.status] ?? []).includes('published') && !canPublish" class="muted">Publicar: solo propietario</span>
                </div>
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

        <div v-if="editing" class="card-form">
          <h4>Editando <code>{{ editing.id }}</code> ({{ editing.status }})</h4>
          <label>Texto <textarea v-model="editing.text" class="input" rows="2" maxlength="280" /></label>
          <div class="form-grid">
            <label>Categoría <input v-model="editing.category" class="input" maxlength="40" /></label>
            <label v-if="editing.kind === 'question' && !editing.is_unit">Formato
              <select v-model="editing.response_format">
                <option value="cards">cards</option>
                <option value="free_text">free_text</option>
                <option value="hybrid">hybrid</option>
              </select>
            </label>
            <label v-if="editing.is_unit" class="check"><input v-model="editing.allow_free_text" type="checkbox" /> Admite respuesta libre</label>
          </div>
          <p class="muted">Vista previa en partida: {{ editing.kind === 'question' ? editing.text : `Pregunta… ${editing.text}` }}</p>
          <div class="row">
            <button class="btn btn-primary btn-sm" :disabled="busyId === 'edit-' + editing.id" @click="saveEdit">{{ busyId === 'edit-' + editing.id ? 'Guardando…' : 'Guardar' }}</button>
            <button class="btn btn-secondary btn-sm" @click="editing = null">Cancelar</button>
          </div>
        </div>

        <div v-if="historyRows" class="card-form">
          <h4>Historial de <code>{{ historyFor }}</code> <button class="btn-mini" @click="historyRows = null">cerrar</button></h4>
          <ul>
            <li v-for="(h, i) in historyRows" :key="i" class="muted">{{ h.changed_at }} — {{ h.change }} {{ h.note }}</li>
          </ul>
          <p v-if="!historyRows.length" class="muted">Sin cambios registrados.</p>
        </div>

        <div v-if="combosPreview" class="card-form">
          <h4>Vista previa de <code>{{ combosPreview.id }}</code> <button class="btn-mini" @click="combosPreview = null">cerrar</button></h4>
          <p class="muted">Cómo quedaría con respuestas publicadas reales (revisión manual, no es IA).</p>
          <ul v-if="combosPreview.combos.length">
            <li v-for="combo in combosPreview.combos" :key="combo.answerId" class="muted">«{{ combo.rendered }}» <span class="card-meta">({{ combo.answerId }})</span></li>
          </ul>
          <p v-else class="muted">Sin respuestas publicadas en este modo todavía.</p>
        </div>

        <div v-if="unitCard?.is_unit" class="card-form">
          <h4>Respuestas de <code>{{ unitCard.id }}</code> ({{ unitCard.answers?.length ?? 0 }}) <button class="btn-mini" @click="unitCard = null">cerrar</button></h4>
          <p class="card-text">{{ unitCard.text }}</p>
          <p class="muted">Publicar exige al menos 5 respuestas. Libre: {{ unitCard.allow_free_text ? 'sí' : 'no' }}.</p>
          <ul v-if="(unitCard.answers ?? []).length" class="card-list">
            <li v-for="a in unitCard.answers" :key="a.id" class="card-row">
              <div class="card-main">
                <p v-if="editingAnswerId !== a.id" class="card-text">{{ a.text }}</p>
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
        </div>
      </section>

      <!-- GENERAR -->
      <section v-if="tab === 'generar'" class="panel">
        <h3>Generar prompt para IA externa</h3>
        <p class="muted">Sin integración ni costes: construye un prompt con tus mazos reales y cópialo a ChatGPT, OpenCode u otra IA. La salida es JSON importable en Propuestas.</p>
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

        <h3>Unidades editoriales (pregunta + respuestas)</h3>
        <p class="muted">Genera un prompt de unidad (<code>studio-proposals/2</code>): la IA devuelve cada pregunta con sus 5–10 respuestas propias. Se importa igual en Propuestas.</p>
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

      <!-- PROPUESTAS -->
      <section v-if="tab === 'propuestas'" class="panel">
        <h3>Bandeja de propuestas</h3>
        <p class="muted">Pega el JSON generado por la IA (formatos <code>studio-proposals/1</code> y <code>studio-proposals/2</code>). Se valida antes de guardar; nada se publica solo.</p>
        <label>JSON de la IA <textarea v-model="importText" class="input prompt-box" rows="6" placeholder='{"version":"studio-proposals/2",...}' /></label>
        <div class="row">
          <button class="btn btn-primary btn-sm" :disabled="!importText.trim() || busyId === 'import'" @click="importProposal">{{ busyId === 'import' ? 'Importando…' : 'Importar y validar' }}</button>
          <button class="btn btn-secondary btn-sm" @click="loadProposals">Recargar</button>
        </div>
        <ul class="card-list">
          <li v-for="p in proposals" :key="p.id" class="card-row">
            <div class="card-main">
              <p class="card-text">{{ p.title || '(sin título)' }}</p>
              <p class="card-meta"><code>{{ p.id.slice(0, 8) }}</code> · {{ p.mode }} · {{ p.status }} · {{ p.item_count }} ítems ({{ p.pending_count }} pendientes)</p>
            </div>
            <div class="card-actions"><button class="btn-mini accent" @click="openProp(p.id)">Abrir</button><ConfirmButton :disabled="!!busyId" action-label="Eliminar propuesta" @confirm="deleteProposal(p.id)" /></div>
          </li>
        </ul>
        <div v-if="openProposal" class="card-form">
          <h4>Propuesta <code>{{ (openProposal.proposal.id as string).slice(0, 8) }}</code> ({{ openProposal.proposal.status }}) <button class="btn-mini" @click="openProposal = null">cerrar</button>
            <ConfirmButton :disabled="!!busyId" action-label="Eliminar propuesta" @confirm="deleteProposal(openProposal.proposal.id as string)" /></h4>
          <ul class="card-list">
            <li v-for="it in openProposal.items" :key="it.id as string" class="card-row">
              <div class="card-main">
                <p class="card-text">{{ it.text }}</p>
                <p class="card-meta">{{ it.kind }}<span v-if="it.kind === 'question'"> · {{ it.response_format }}</span> · {{ it.category }} · <strong>{{ it.status }}</strong><span v-if="it.card_id"> → <code>{{ it.card_id }}</code></span><span v-if="it.allow_free_text !== null && it.allow_free_text !== undefined"> · libre: {{ it.allow_free_text ? 'sí' : 'no' }}</span></p>
                <p v-if="it.note" class="muted">Nota IA: {{ it.note }}</p>
                <ul v-if="proposalAnswers(it).length" class="muted" style="margin: 4px 0 0 16px; padding: 0;">
                  <li v-for="(a, i) in proposalAnswers(it)" :key="i">“{{ a.text }}”<span v-if="a.category"> ({{ a.category }})</span></li>
                </ul>
              </div>
              <div class="card-actions">
                <button v-if="it.status === 'pending' || it.status === 'edited'" class="btn-mini accent" :disabled="busyId === 'approve-' + (it.id as string)" @click="approveItem(it.id as string)">Aprobar</button>
                <ConfirmButton v-if="it.status === 'pending' || it.status === 'edited'" :disabled="!!busyId" label="Rechazar" confirm-label="Confirmar rechazo" action-label="Rechazar ítem" @confirm="rejectItem(it.id as string)" />
              </div>
            </li>
          </ul>
        </div>
      </section>

      <!-- ADMINISTRADORES (solo owner) + MI CUENTA (todos) -->
      <section v-if="tab === 'users'" class="panel" aria-label="Gestión de administradores">
        <template v-if="isOwner">
        <h3>Administradores</h3>
        <p class="muted">Cada colaborador entra con su propio usuario y contraseña. <strong>Editor</strong>: crea y edita preguntas, pero no publica ni gestiona usuarios. <strong>Propietario</strong>: publica y gestiona accesos. Nunca compartas tu cuenta.</p>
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
        <ul v-else class="card-list">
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
        <div class="card-form">
          <h4>Mi cuenta</h4>
          <div class="form-grid">
            <label>Actual <input v-model="pwForm.current" class="input" type="password" autocomplete="current-password" /></label>
            <label>Nueva (mín. 12) <input v-model="pwForm.next" class="input" type="password" autocomplete="new-password" /></label>
            <label>Confirmar <input v-model="pwForm.confirm" class="input" type="password" autocomplete="new-password" @keyup.enter="changeOwnPassword" /></label>
          </div>
          <div class="row">
            <button class="btn btn-primary btn-sm" :disabled="!pwForm.current || pwForm.next.length < 12 || busyId === 'pw-change'" @click="changeOwnPassword">{{ busyId === 'pw-change' ? 'Guardando…' : 'Cambiar mi contraseña' }}</button>
          </div>
        </div>
        </template>
        <template v-else>
          <h3>Mi cuenta</h3>
          <p class="muted">Has entrado como <strong>{{ adminUser?.username }}</strong> (editor). Puedes crear y editar preguntas, pero no publicar ni gestionar usuarios.</p>
          <div class="card-form">
            <h4>Cambiar mi contraseña</h4>
            <div class="form-grid">
              <label>Actual <input v-model="pwForm.current" class="input" type="password" autocomplete="current-password" /></label>
              <label>Nueva (mín. 12) <input v-model="pwForm.next" class="input" type="password" autocomplete="new-password" /></label>
              <label>Confirmar <input v-model="pwForm.confirm" class="input" type="password" autocomplete="new-password" @keyup.enter="changeOwnPassword" /></label>
            </div>
            <div class="row">
              <button class="btn btn-primary btn-sm" :disabled="!pwForm.current || pwForm.next.length < 12 || busyId === 'pw-change'" @click="changeOwnPassword">{{ busyId === 'pw-change' ? 'Guardando…' : 'Cambiar mi contraseña' }}</button>
            </div>
          </div>
        </template>
      </section>

    </template>
  </div>
</template>

<style scoped>
.studio { max-width: 1060px; margin: 0 auto; padding: 20px 16px 64px; display: grid; gap: 16px; }
.studio-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.studio-head h2 { margin: 0; font-size: 1.8rem; letter-spacing: -.01em; }
.studio-head-actions { display: flex; gap: 8px; align-items: center; }
.pending-chip { background: rgba(255, 210, 63, .15); border: 1px solid rgba(255, 210, 63, .5); color: #ffd23f; border-radius: 999px; padding: 4px 12px; font-size: .8rem; font-weight: 600; }
.panel { background: rgba(255, 255, 255, .03); border: 1px solid rgba(255, 255, 255, .09); border-radius: 18px; padding: 18px; display: grid; gap: 14px; }
.panel h3 { margin: 0; font-size: 1.1rem; }
.muted { opacity: .65; font-size: .85rem; margin: 0; }
.banner { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
.link-btn { background: none; border: none; color: inherit; text-decoration: underline; cursor: pointer; font-size: inherit; padding: 2px 4px; }

/* Pestañas */
.tabs { display: flex; gap: 8px; flex-wrap: wrap; }
.tabs button { background: transparent; border: 1px solid rgba(255, 255, 255, .15); color: inherit; border-radius: 999px; padding: 9px 18px; cursor: pointer; font-size: .9rem; }
.tabs button:hover { border-color: rgba(200, 243, 29, .6); }
.tabs button.active { background: #c8f31d; color: #111; border-color: #c8f31d; font-weight: 700; }
.tabs button:focus-visible { outline: 2px solid #c8f31d; outline-offset: 2px; }

/* Botones unificados */
.btn { font: inherit; border-radius: 12px; padding: 10px 18px; font-size: .92rem; font-weight: 600; cursor: pointer; border: 1px solid transparent; transition: opacity .15s, transform .05s; }
.btn:active { transform: translateY(1px); }
.btn-primary { background: #c8f31d; color: #111; border-color: #c8f31d; }
.btn-primary:hover { opacity: .92; }
.btn-secondary { background: transparent; color: inherit; border-color: rgba(255, 255, 255, .22); }
.btn-secondary:hover { border-color: rgba(200, 243, 29, .6); }
.btn-danger { background: rgba(255, 92, 92, .14); color: #ff8a8a; border-color: rgba(255, 92, 92, .5); }
.btn-danger:hover { background: rgba(255, 92, 92, .22); }
.btn-sm { padding: 8px 14px; font-size: .85rem; border-radius: 10px; }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn:focus-visible { outline: 2px solid #c8f31d; outline-offset: 2px; }

.btn-mini { font: inherit; background: rgba(255, 255, 255, .04); border: 1px solid rgba(255, 255, 255, .18); color: inherit; border-radius: 8px; padding: 6px 11px; font-size: .78rem; font-weight: 600; cursor: pointer; white-space: nowrap; }
.btn-mini:hover { border-color: rgba(200, 243, 29, .6); }
.btn-mini.accent { border-color: rgba(200, 243, 29, .55); color: #c8f31d; }
.btn-mini.danger { border-color: rgba(255, 92, 92, .5); color: #ff8a8a; }
.btn-mini:disabled { opacity: .45; cursor: not-allowed; }
.btn-mini:focus-visible { outline: 2px solid #c8f31d; outline-offset: 2px; }

/* Filtros */
.filters { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; }
.filters label, .form-grid label, .field { display: grid; gap: 5px; font-size: .78rem; font-weight: 600; opacity: 1; }
.filters label { min-width: 120px; }
.form-grid { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
.grow { flex: 1; min-width: 170px; }
.chips { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.chip { display: inline-flex; gap: 6px; align-items: center; background: rgba(200, 243, 29, .1); border: 1px solid rgba(200, 243, 29, .4); border-radius: 999px; padding: 3px 6px 3px 12px; font-size: .78rem; }
.chip-x { background: none; border: none; color: inherit; cursor: pointer; font-size: .95rem; line-height: 1; padding: 0 4px; opacity: .8; }
.chip-x:hover { opacity: 1; }

/* Lista de cartas */
.card-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.card-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: start; background: rgba(0, 0, 0, .25); border: 1px solid rgba(255, 255, 255, .08); border-radius: 14px; padding: 12px 14px; }
.card-row.special { border-color: rgba(200, 150, 255, .45); background: rgba(120, 80, 200, .07); }
.card-main { min-width: 0; display: grid; gap: 7px; }
.card-text { margin: 0; line-height: 1.4; overflow-wrap: anywhere; }
.badges { margin: 0; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.badge { display: inline-block; font-size: .72rem; font-weight: 600; border-radius: 999px; padding: 2px 10px; border: 1px solid rgba(255, 255, 255, .16); background: rgba(255, 255, 255, .05); }
.badge.id { font-family: ui-monospace, monospace; font-weight: 400; opacity: .85; }
.badge.mode { border-color: rgba(125, 211, 252, .45); color: #7dd3fc; }
.badge.kind { border-color: rgba(200, 243, 29, .45); color: #c8f31d; }
.badge.fmt, .badge.effect { border-color: rgba(200, 150, 255, .5); color: #d3b5ff; }
.badge.unit { border-color: rgba(52, 211, 153, .55); color: #34d399; }
.check { display: flex; gap: 8px; align-items: center; font-size: .85rem; }
.check input { width: auto; }
.badge.rating { border-color: rgba(255, 210, 63, .45); color: #ffd23f; }
.badge.cat { opacity: .8; }
.badge.status[data-s="published"] { border-color: rgba(52, 211, 153, .55); color: #34d399; }
.badge.status[data-s="approved"] { border-color: rgba(125, 211, 252, .55); color: #7dd3fc; }
.badge.status[data-s="pending"] { border-color: rgba(255, 210, 63, .55); color: #ffd23f; }
.badge.status[data-s="draft"] { opacity: .75; }
.badge.status[data-s="rejected"], .badge.status[data-s="inactive"] { border-color: rgba(255, 255, 255, .2); opacity: .65; }
.card-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; max-width: 300px; }
code { font-family: ui-monospace, monospace; font-size: .78em; }
.empty { border: 1px dashed rgba(255, 255, 255, .25); border-radius: 14px; padding: 22px; text-align: center; }

/* Paginación */
.pager { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; justify-content: space-between; }
.page-size { display: flex; gap: 8px; align-items: center; font-size: .8rem; font-weight: 600; }
.page-size select { width: auto; }
.page-nav { display: flex; gap: 6px; align-items: center; }

/* Formularios y diálogo de confirmación */
.card-form { border: 1px dashed rgba(200, 243, 29, .5); border-radius: 14px; padding: 14px; display: grid; gap: 10px; }
.card-form h4 { margin: 0; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.confirm-bar { border: 1px solid rgba(255, 210, 63, .55); background: rgba(255, 210, 63, .07); border-radius: 14px; padding: 12px 14px; display: grid; gap: 10px; }
.confirm-bar p { margin: 0; font-weight: 600; }
.prompt-box { font-family: ui-monospace, monospace; font-size: .78rem; width: 100%; }
.assist-box { margin-top: 12px; border-top: 1px dashed rgba(255, 255, 255, .18); padding-top: 12px; display: grid; gap: 10px; }
select, .input { background: rgba(0, 0, 0, .35); border: 1px solid rgba(255, 255, 255, .15); color: inherit; border-radius: 10px; padding: 9px 11px; font-size: .9rem; width: 100%; }
select:hover, .input:hover { border-color: rgba(255, 255, 255, .3); }
select:focus, .input:focus { outline: none; border-color: #c8f31d; }
textarea.input { resize: vertical; }
select:disabled, .input:disabled { opacity: .5; }

.ok-banner { border-color: rgba(52, 211, 153, .5); }
.error-banner { border-color: rgba(255, 92, 92, .5); }

@media (max-width: 720px) {
  .card-row { grid-template-columns: 1fr; }
  .card-actions { justify-content: flex-start; max-width: none; }
  .filters label { min-width: 0; flex: 1 1 45%; }
  .pager { flex-direction: column; align-items: stretch; }
  .page-nav { justify-content: center; }
}
</style>
