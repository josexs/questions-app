<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ActivityBaselineSettings, AdminRole } from './api';
import {
  baselineConfirmation,
  baselineView,
  toDateTimeLocalValue,
  validateBaselineDate,
  type BaselineAction,
} from './baseline';

const props = defineProps<{
  /** Rol efectivo de la sesión (/admin/auth/me). El backend exige owner en PUT. */
  role: AdminRole;
  /** Baseline aplicado a las métricas, tomado del overview. */
  appliedBaselineAt: string | null;
  /** Configuración leída de GET /admin/metrics/baseline. */
  settings: ActivityBaselineSettings | null;
  /** true solo tras una carga correcta (distingue "desconocido" de baseline=null confirmado). */
  loaded: boolean;
  loading: boolean;
  saving: BaselineAction | null;
  error: string | null;
  notice: string | null;
}>();

const emit = defineEmits<{
  (e: 'now'): void;
  (e: 'set', iso: string): void;
  (e: 'clear'): void;
  (e: 'retry'): void;
}>();

type Mode = 'idle' | 'confirm-now' | 'form-set' | 'confirm-clear';
const mode = ref<Mode>('idle');
const dateValue = ref('');
const validationError = ref('');

const view = computed(() => baselineView(props.role, props.appliedBaselineAt));
const canManage = computed(() => view.value.canManage);
const showConfirmedState = computed(() => props.loaded && props.settings !== null);
const showUnknownState = computed(() => !props.loaded && !props.error);
const confirmation = computed(() => {
  if (mode.value === 'confirm-now') return baselineConfirmation('now');
  if (mode.value === 'confirm-clear') return baselineConfirmation('clear');
  return null;
});
/** Aviso defensivo si configuración y overview no coinciden todavía. */
const mismatch = computed(
  () => props.settings !== null && props.settings.baselineAt !== props.appliedBaselineAt,
);
const maxLocal = computed(() => toDateTimeLocalValue(new Date()));
const busy = computed(() => props.saving !== null);

function cancel() {
  mode.value = 'idle';
  validationError.value = '';
}

function openNow() {
  validationError.value = '';
  mode.value = 'confirm-now';
}

function openClear() {
  validationError.value = '';
  mode.value = 'confirm-clear';
}

function openSet() {
  validationError.value = '';
  dateValue.value = props.appliedBaselineAt
    ? toDateTimeLocalValue(new Date(props.appliedBaselineAt))
    : toDateTimeLocalValue(new Date());
  mode.value = 'form-set';
}

function confirmNow() {
  if (busy.value) return;
  emit('now');
}

function confirmClear() {
  if (busy.value) return;
  emit('clear');
}

function submitSet() {
  if (busy.value) return;
  const checked = validateBaselineDate(dateValue.value, Date.now());
  if (!checked.ok) {
    validationError.value = checked.error;
    return;
  }
  validationError.value = '';
  emit('set', checked.iso);
}

// Al guardar con éxito, settings.updatedAt cambia y se cierra la confirmación.
watch(
  () => props.settings?.updatedAt,
  (next, prev) => {
    if (next && next !== prev) cancel();
  },
);
watch(
  () => props.role,
  (role) => {
    if (!baselineView(role, props.appliedBaselineAt).canManage) cancel();
  },
);
</script>

<template>
  <section class="baseline-panel" aria-label="Periodo de medición de actividad">
    <header class="baseline-head">
      <div class="baseline-title">
        <p class="baseline-eyebrow">Periodo de medición</p>
        <h4>{{ showConfirmedState ? view.chipLabel : 'Cargando…' }}</h4>
      </div>
      <span class="baseline-chip" :class="{ active: showConfirmedState && view.active, pending: showUnknownState }">
        {{ showConfirmedState ? (view.active ? 'Baseline activo' : 'Sin baseline') : 'Comprobando…' }}
      </span>
    </header>

    <p v-if="error" class="baseline-alert" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="baseline-link" :disabled="loading" @click="emit('retry')">Reintentar</button>
    </p>
    <p v-else-if="showUnknownState" class="baseline-muted" role="status">Cargando estado del periodo de medición…</p>

    <p v-if="notice" class="baseline-notice" role="status">{{ notice }}</p>
    <p v-if="showConfirmedState && loading" class="baseline-muted" role="status">Actualizando periodo de medición…</p>

    <template v-if="showConfirmedState">
      <p class="baseline-summary">{{ view.summary }}</p>
      <p v-if="view.moment" class="baseline-moment">
        Inicio de la medición: <strong>{{ view.moment }}</strong>
      </p>
      <p v-if="mismatch" class="baseline-hint">
        La configuración y las métricas aún no coinciden; recarga para sincronizar el estado.
      </p>

      <div v-if="canManage" class="baseline-actions" role="group" aria-label="Acciones del periodo de medición">
        <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="openNow">
          Activar ahora
        </button>
        <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="openSet">
          Establecer fecha
        </button>
        <button type="button" class="btn btn-secondary btn-sm baseline-danger" :disabled="busy" @click="openClear">
          Limpiar baseline
        </button>
      </div>
      <p v-else class="baseline-readonly">
        Solo el propietario puede activar, cambiar o limpiar el periodo de medición.
      </p>

      <div
        v-if="mode === 'confirm-now' && confirmation"
        class="baseline-confirm"
        role="alertdialog"
        aria-label="Confirmar activación del baseline"
      >
        <p><strong>{{ confirmation.title }}</strong></p>
        <p>{{ confirmation.description }}</p>
        <div class="baseline-confirm-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="busy" @click="confirmNow">
            {{ saving === 'now' ? 'Activando…' : confirmation.confirmLabel }}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="cancel">Cancelar</button>
        </div>
      </div>

      <form
        v-if="mode === 'form-set'"
        class="baseline-form"
        aria-label="Establecer fecha de inicio de medición"
        @submit.prevent="submitSet"
      >
        <label>
          Fecha y hora de inicio
          <input
            v-model="dateValue"
            class="input"
            type="datetime-local"
            :max="maxLocal"
            :disabled="busy"
            required
          />
        </label>
        <p class="baseline-hint">
          Se interpreta en tu zona horaria local y se muestra con referencia a ella. Una fecha anterior puede
          incluir actividad que ya existía desde ese momento.
        </p>
        <p v-if="validationError" class="baseline-error" role="alert">{{ validationError }}</p>
        <div class="baseline-confirm-actions">
          <button type="submit" class="btn btn-primary btn-sm" :disabled="busy">
            {{ saving === 'set' ? 'Guardando…' : 'Guardar fecha' }}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="cancel">Cancelar</button>
        </div>
      </form>

      <div
        v-if="mode === 'confirm-clear' && confirmation"
        class="baseline-confirm"
        role="alertdialog"
        aria-label="Confirmar limpieza del baseline"
      >
        <p><strong>{{ confirmation.title }}</strong></p>
        <p>{{ confirmation.description }}</p>
        <div class="baseline-confirm-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="busy" @click="confirmClear">
            {{ saving === 'clear' ? 'Limpiando…' : confirmation.confirmLabel }}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="cancel">Cancelar</button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
/* Estilos base replicados: los estilos scoped del padre no alcanzan al hijo. */
.btn {
  font: inherit;
  border-radius: 14px;
  padding: 12px 20px;
  font-size: .92rem;
  font-weight: 800;
  cursor: pointer;
  border: 0;
  transition: transform .12s, box-shadow .12s, opacity .15s;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
}
.btn-primary {
  background: var(--acid, #ffd21f);
  color: #121018;
  font-family: 'Bricolage Grotesque', sans-serif;
  box-shadow: 5px 5px 0 rgba(251, 43, 129, .55);
}
.btn-primary:hover:not(:disabled) { transform: translate(-2px, -2px); box-shadow: 7px 7px 0 rgba(251, 43, 129, .55); }
.btn-primary:active:not(:disabled) { transform: translate(1px, 1px); box-shadow: 2px 2px 0 rgba(251, 43, 129, .55); }
.btn-secondary {
  background: transparent;
  color: var(--ink, #f6f2e8);
  border: 2px solid rgba(255, 255, 255, .25);
  box-shadow: none;
}
.btn-secondary:hover { border-color: rgba(255, 210, 31, .6); }
.btn-sm { padding: 9px 16px; font-size: .85rem; min-height: 40px; border-radius: 12px; }
.btn:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; transform: none; }
.btn:focus-visible { outline: 2px solid var(--acid, #ffd21f); outline-offset: 2px; }
.input {
  background: #14121c;
  color: var(--ink, #f6f2e8);
  border: 2px solid rgba(255, 255, 255, .14);
  border-radius: 12px;
  padding: 11px 13px;
  font-size: .9rem;
  width: 100%;
  box-sizing: border-box;
  color-scheme: dark;
}
.input:hover { border-color: rgba(255, 255, 255, .3); }
.input:focus { outline: none; border-color: var(--acid, #ffd21f); box-shadow: 0 0 0 4px rgba(255, 210, 31, .12); }
.input:disabled { opacity: .5; }

.baseline-panel {
  background: rgba(31, 27, 43, .72);
  border: 1px solid var(--line, rgba(255, 255, 255, .1));
  border-radius: 20px;
  padding: 16px 18px;
  display: grid;
  gap: 10px;
  min-width: 0;
}
.baseline-head {
  display: flex;
  gap: 10px;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
}
.baseline-title { min-width: 0; }
.baseline-eyebrow {
  margin: 0 0 3px;
  color: var(--acid, #ffd21f);
  font-size: .68rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .12em;
}
.baseline-title h4 {
  margin: 0;
  font-family: 'Bricolage Grotesque', sans-serif;
  font-weight: 800;
  font-size: 1.02rem;
  letter-spacing: -.01em;
}
.baseline-chip {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 3px 9px;
  font-size: .66rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .05em;
  border: 1px solid rgba(255, 255, 255, .16);
  color: var(--muted, #b8b2c9);
  background: rgba(255, 255, 255, .04);
  white-space: nowrap;
}
.baseline-chip.active {
  border-color: rgba(52, 211, 153, .5);
  color: #34d399;
  background: rgba(52, 211, 153, .08);
}
.baseline-chip.pending {
  border-color: rgba(255, 255, 255, .14);
  color: var(--muted, #b8b2c9);
  background: rgba(255, 255, 255, .03);
}
.baseline-summary,
.baseline-muted,
.baseline-hint,
.baseline-readonly {
  margin: 0;
  color: var(--muted, #b8b2c9);
  font-size: .8rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.baseline-moment {
  margin: 0;
  font-size: .85rem;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.baseline-moment strong { color: var(--ink, #f6f2e8); }
.baseline-notice {
  margin: 0;
  border: 1px solid rgba(255, 210, 31, .45);
  background: rgba(255, 210, 31, .07);
  border-radius: 12px;
  padding: 9px 11px;
  font-size: .8rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.baseline-alert {
  margin: 0;
  border: 1px solid rgba(251, 43, 129, .5);
  background: rgba(251, 43, 129, .08);
  border-radius: 12px;
  padding: 9px 11px;
  font-size: .8rem;
  line-height: 1.45;
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}
.baseline-link {
  background: none;
  border: 0;
  color: var(--acid, #ffd21f);
  font: inherit;
  font-weight: 700;
  text-decoration: underline;
  cursor: pointer;
  padding: 4px 2px;
  min-height: 32px;
}
.baseline-link:disabled { opacity: .45; cursor: not-allowed; }
.baseline-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.baseline-actions .btn { min-height: 40px; }
.baseline-danger {
  border-color: rgba(255, 92, 92, .5);
  color: #ff8a8a;
}
.baseline-danger:hover { border-color: rgba(255, 92, 92, .9); }
.baseline-confirm {
  border: 1px solid rgba(255, 176, 32, .55);
  background: rgba(255, 176, 32, .07);
  border-radius: 14px;
  padding: 12px;
  display: grid;
  gap: 8px;
  min-width: 0;
}
.baseline-confirm p { margin: 0; font-size: .82rem; line-height: 1.45; overflow-wrap: anywhere; }
.baseline-confirm-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.baseline-confirm-actions .btn { min-height: 40px; }
.baseline-form {
  border: 1px dashed rgba(255, 210, 31, .45);
  border-radius: 14px;
  padding: 12px;
  display: grid;
  gap: 8px;
  min-width: 0;
}
.baseline-form label {
  display: grid;
  gap: 6px;
  font-size: .8rem;
  font-weight: 700;
  min-width: 0;
}
.baseline-form .input { min-width: 0; width: 100%; box-sizing: border-box; }
.baseline-error {
  margin: 0;
  color: #ff8a8a;
  font-size: .8rem;
  line-height: 1.4;
}
@media (max-width: 720px) {
  /* iOS Safari amplía al enfocar campos < 16px: igualar el mínimo en móvil. */
  .input { font-size: 16px; }
  .baseline-panel { padding: 14px; border-radius: 18px; }
  .baseline-actions .btn { flex: 1 1 auto; }
}
@media (max-width: 380px) {
  .baseline-head { flex-direction: column; align-items: flex-start; }
  .baseline-actions { flex-direction: column; align-items: stretch; }
  .baseline-actions .btn { width: 100%; }
  .baseline-confirm-actions { flex-direction: column; align-items: stretch; }
  .baseline-confirm-actions .btn { width: 100%; }
}
</style>
