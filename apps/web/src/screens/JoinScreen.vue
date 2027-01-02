<script setup lang="ts">
defineProps<{ ui: any }>();
</script>

<template>
<!-- JOIN INVITE (direct link) -->
    <main v-if="ui.view === 'joinInvite'" class="screen join-invite">
      <button class="back" @click="ui.leaveJoinInvite()">← Volver</button>
      <div class="join-invite-shell">
        <p class="eyebrow">Invitación a la mesa</p>
        <h1 class="display join-invite-title">Entra a la <span class="acid">sala.</span></h1>
        <p v-if="ui.inviteModeLabel" class="muted-note join-invite-mode">Modo {{ ui.inviteModeLabel }}</p>
        <div class="panel join-invite-panel">
          <label class="field compact-field" for="join-invite-code">
            <span>Código de sala</span>
            <input id="join-invite-code" :value="ui.form.code.toUpperCase()" class="input code-input-full" readonly autocomplete="off" />
          </label>
          <label class="field compact-field" for="join-invite-alias">
            <span>Tu alias</span>
            <input id="join-invite-alias" v-model="ui.form.alias" class="input" placeholder="Ej: La Tía del Tupper" maxlength="16" autocomplete="nickname" @keyup.enter="!ui.joinInviteDisabled && ui.joinRoom()" />
          </label>
          <label v-if="ui.inviteRoomMode === 'adult'" class="check small-check" for="join-invite-adult">
            <input id="join-invite-adult" type="checkbox" v-model="ui.joinAdultAccepted" />
            <span>Acepto el aviso de contenido +18 (necesario en salas Adulto).</span>
          </label>
          <p v-else class="muted-note join-invite-note">Sin registro: solo tu alias y a jugar.</p>
          <p class="form-error-slot" :class="{ visible: !!ui.joinFormError }" role="status" aria-live="polite" aria-atomic="true"><span v-if="ui.joinFormError">{{ ui.joinFormError }}</span></p>
          <button class="cta big full-mobile" :disabled="ui.joinInviteDisabled" @click="ui.joinRoom()">Unirse a la partida</button>
        </div>
      </div>
    </main>

    
<!-- JOIN (confirm step) -->
    <main v-else-if="ui.view === 'join'" class="screen create">
      <button class="back" @click="ui.cancelJoin()">← Volver</button>
      <div class="section-head narrow">
        <p class="eyebrow">Unirse</p>
        <h1 class="display">{{ ui.joinWaitTimedOut ? 'No se ha podido entrar.' : 'Entrando…' }}</h1>
        <p class="lede">{{ ui.joinWaitTimedOut ? 'Comprueba tu conexión y reintenta. La sala sigue igual.' : `Conectando con la sala ${ui.form.code.toUpperCase()}.` }}</p>
      </div>
      <div class="panel">
        <p v-if="!ui.joinWaitTimedOut" class="muted-note">Si la sala es de modo Adulto, tu aceptación +18 ya viaja con la solicitud.</p>
        <button v-if="ui.joinWaitTimedOut" class="cta ghost" @click="ui.retryJoin()">Reintentar</button>
        <button v-else class="cta ghost" @click="ui.cancelJoin()">Cancelar</button>
      </div>
    </main>

    </template>
