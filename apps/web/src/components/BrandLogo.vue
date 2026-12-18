<template>
  <img
    class="brand-logo"
    :src="src"
    alt="Caos en la Mesa"
    draggable="false"
  />
</template>

<script setup lang="ts">
withDefaults(defineProps<{ src?: string }>(), {
  src: '/brand/logo.png',
});
</script>

<style scoped>
.brand-logo {
  display: block;
  height: 60px;
  width: auto;
  max-width: 190px;
  object-fit: contain;
  border-radius: 13px;
  user-select: none;
  -webkit-user-drag: none;
}

@media (max-width: 360px) {
  .brand-logo {
    height: 56px;
    border-radius: 12px;
  }
}

@media (min-width: 760px) {
  .brand-logo {
    height: 68px;
    border-radius: 14px;
  }
}

@media (min-width: 1024px) {
  .brand-logo {
    height: 72px;
  }
}
</style>
