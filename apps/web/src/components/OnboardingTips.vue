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
      <div>
        <p class="eyebrow">Primera vez por aquí</p>
        <h2 class="onboarding-title">Guía rápida</h2>
      </div>
      <button type="button" class="onboarding-dismiss" data-testid="onboarding-dismiss" aria-label="Cerrar guía" @click="dismiss">✕</button>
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
    <div class="onboarding-actions">
      <button type="button" class="cta ghost onboarding-ok" data-testid="onboarding-ok" @click="dismiss">Entendido</button>
    </div>
  </section>
</template>

<style scoped>
.onboarding-card {
  background: rgba(255, 255, 255, 0.96);
  color: #1a1028;
  border: 2px solid #1a1028;
  border-radius: 18px;
  padding: 16px 16px 14px;
  box-shadow: 6px 6px 0 rgba(26, 16, 40, 0.18);
  margin: 12px 0;
}
.onboarding-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}
.onboarding-head .eyebrow {
  margin: 0 0 4px;
  color: #7A5CFF;
}
.onboarding-title {
  margin: 0;
  font-size: 1.25rem;
  line-height: 1.1;
  font-weight: 900;
  color: #1a1028;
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
  gap: 10px;
}
.onboarding-item {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.onboarding-icon {
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #f3efff;
  border: 1px solid #ddd4ff;
  border-radius: 9px;
  font-size: 15px;
}
.onboarding-item strong {
  display: block;
  font-size: 0.95rem;
  line-height: 1.2;
  margin-bottom: 2px;
  color: #1a1028;
}
.onboarding-item p {
  margin: 0;
  font-size: 0.86rem;
  line-height: 1.35;
  color: #3f3552;
}
.onboarding-actions {
  margin-top: 12px;
  display: flex;
  justify-content: flex-start;
}
.onboarding-ok {
  min-height: 40px;
  padding: 8px 16px;
  font-size: 0.9rem;
}
@media (max-width: 390px) {
  .onboarding-card { padding: 14px 12px 12px; }
  .onboarding-title { font-size: 1.15rem; }
  .onboarding-item p { font-size: 0.84rem; }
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
