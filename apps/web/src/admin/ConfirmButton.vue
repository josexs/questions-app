<script setup lang="ts">
import { onUnmounted, ref } from 'vue';

/**
 * Botón de acción destructiva con confirmación en dos pasos:
 * primera pulsación lo "arma" (pide confirmar), segunda ejecuta.
 * Estilos propios (no depende del componente padre).
 * Se desarma solo a los pocos segundos para evitar clics accidentales.
 */
const props = withDefaults(
  defineProps<{ label?: string; confirmLabel?: string; disabled?: boolean; actionLabel?: string }>(),
  { label: 'Eliminar', confirmLabel: 'Confirmar', disabled: false, actionLabel: 'Confirmar acción destructiva' },
);
const emit = defineEmits<{ (e: 'confirm'): void }>();

const armed = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;

function disarm() {
  armed.value = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function press() {
  if (props.disabled) return;
  if (!armed.value) {
    armed.value = true;
    timer = setTimeout(disarm, 5000);
    return;
  }
  disarm();
  emit('confirm');
}

onUnmounted(disarm);
</script>

<template>
  <span class="cb-wrap">
    <button v-if="!armed" class="cb-btn cb-danger" :disabled="disabled" :aria-label="actionLabel" @click="press">{{ label }}</button>
    <template v-else>
      <button class="cb-btn cb-armed" :aria-label="actionLabel + ': confirmar'" @click="press">{{ confirmLabel }}</button>
      <button class="cb-btn cb-cancel" aria-label="Cancelar" @click="disarm">✕</button>
    </template>
  </span>
</template>

<style scoped>
.cb-wrap { display: inline-flex; gap: 6px; align-items: center; }
.cb-btn {
  font: inherit;
  background: rgba(255, 255, 255, .04);
  border: 1px solid rgba(255, 255, 255, .18);
  color: inherit;
  border-radius: 10px;
  padding: 6px 11px;
  font-size: .78rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.cb-btn:hover { border-color: rgba(255, 210, 31, .6); }
.cb-btn:disabled { opacity: .45; cursor: not-allowed; }
.cb-btn:focus-visible { outline: 2px solid #ffd21f; outline-offset: 2px; }
.cb-danger { border-color: rgba(255, 92, 92, .5); color: #ff8a8a; }
.cb-danger:hover { border-color: rgba(255, 92, 92, .9); background: rgba(255, 92, 92, .12); }
.cb-armed { background: #ff5c5c; border-color: #ff5c5c; color: #2a0505; font-weight: 700; }
.cb-armed:hover { background: #ff7070; border-color: #ff7070; }
.cb-cancel { padding: 6px 9px; }
</style>
