<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { hasSeenOnboarding, markOnboardingSeen } from '../onboarding';

withDefaults(defineProps<{ context?: 'lobby' | 'game' }>(), { context: 'lobby' });
const open = ref(false);

onMounted(() => {
  if (!hasSeenOnboarding(window.localStorage)) {
    open.value = true;
    // Se marca al mostrar para no repetir al pasar de lobby a partida.
    markOnboardingSeen(window.localStorage);
  }
});

function dismiss() {
  markOnboardingSeen(window.localStorage);
  open.value = false;
}
</script>

<template>
  <section v-if="open" class="onboarding-card" data-testid="onboarding-tips" aria-label="Guía rápida para la primera partida">
    <div class="onboarding-head">
      <div class="onboarding-head-copy">
        <p class="eyebrow">Primera vez por aquí</p>
        <h2 class="onboarding-title">Guía rápida</h2>
      </div>
      <div class="onboarding-head-actions">
        <button type="button" class="cta ghost onboarding-ok" data-testid="onboarding-ok" @click="dismiss">Entendido</button>
        <button type="button" class="onboarding-dismiss" data-testid="onboarding-dismiss" aria-label="Cerrar guía" @click="dismiss">✕</button>
      </div>
    </div>
    <ul class="onboarding-list">
      <li class="onboarding-item">
        <span class="onboarding-icon" aria-hidden="true">✍️</span>
        <div>
          <strong>Responde</strong>
          <p>Elige una carta o escribe la tuya antes de que se acabe el tiempo.</p>
        </div>
      </li>
      <li class="onboarding-item">
        <span class="onboarding-icon" aria-hidden="true">🗳️</span>
        <div>
          <strong>Vota</strong>
          <p>Voto anónimo: elige la más graciosa. En mesas de 2 puedes votarte.</p>
        </div>
      </li>
      <li class="onboarding-item">
        <span class="onboarding-icon" aria-hidden="true">👍</span>
        <div>
          <strong>Valora la pregunta</strong>
          <p>Al final de cada ronda puedes dar 👍 o 👎. Las rondas avanzan solas.</p>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.onboarding-card {
  background: rgba(255, 255, 255, 0.96);
  color: #1a1028;
  border: 2px solid #1a1028;
  border-radius: 16px;
  padding: 12px 14px;
  box-shadow: 4px 4px 0 rgba(26, 16, 40, 0.18);
  margin: 8px 0 10px;
}
.onboarding-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.onboarding-head-copy { min-width: 0; }
.onboarding-head .eyebrow {
  margin: 0 0 2px;
  color: #7A5CFF;
}
.onboarding-title {
  margin: 0;
  font-size: 1.1rem;
  line-height: 1.1;
  font-weight: 900;
  color: #1a1028;
}
.onboarding-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
.onboarding-ok {
  min-height: 36px;
  padding: 6px 12px;
  font-size: 0.85rem;
  white-space: nowrap;
}
.onboarding-dismiss {
  flex: 0 0 auto;
  border: 2px solid #1a1028;
  background: #fff;
  color: #1a1028;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  font-weight: 800;
}
.onboarding-dismiss:hover { background: #f5f1ff; }
.onboarding-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.onboarding-item {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}
.onboarding-icon {
  flex: 0 0 auto;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #f3efff;
  border: 1px solid #ddd4ff;
  border-radius: 8px;
  font-size: 13px;
}
.onboarding-item strong {
  display: block;
  font-size: 0.9rem;
  line-height: 1.2;
  margin-bottom: 1px;
  color: #1a1028;
}
.onboarding-item p {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.3;
  color: #3f3552;
}
@media (max-width: 390px) {
  .onboarding-card { padding: 10px 10px; margin: 6px 0 8px; }
  .onboarding-title { font-size: 1rem; }
  .onboarding-item p { font-size: 0.78rem; line-height: 1.25; }
  .onboarding-ok { padding: 6px 10px; font-size: 0.82rem; }
}
@media (min-width: 900px) {
  .onboarding-card { padding: 18px 20px 16px; }
  .onboarding-list {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
  }
  .onboarding-item { gap: 10px; }
}
</style>
