#!/usr/bin/env node
/**
 * E2E de Questions sobre el protocolo WebSocket real (sin navegador).
 *
 * Tres clientes WebSocket independientes juegan una partida completa contra
 * un servidor ya levantado: crean sala, entran, configuran, juegan, votan,
 * terminan, hacen revancha y prueban reconexión, duplicados y concurrencia.
 * Uso:
 *   node scripts/qa/e2e.mjs [--ws ws://127.0.0.1:3200/ws]
 *
 * No toca Atlas ni datos reales: está pensado para el servidor aislado
 * (`npm run qa`, que lo levanta en memoria). Sale con código 0 si todos
 * los pasos superan, 1 en caso contrario, e imprime informe paso a paso.
 */
const WS_URL = process.argv.includes('--ws')
  ? process.argv[process.argv.indexOf('--ws') + 1]
  : (process.env.QA_WS_URL ?? 'ws://127.0.0.1:3200/ws');

const results = [];
function step(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASO OK  ' : 'PASO FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
function fail(name, detail) { step(name, false, detail); }

function connect(url) {
  const ws = new WebSocket(url);
  const messages = [];
  const waiters = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    messages.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) { const r = waiters[i].res; waiters.splice(i, 1); r(msg); }
    }
  });
  const open = new Promise((res, rej) => {
    ws.addEventListener('open', () => res());
    ws.addEventListener('error', rej);
  });
  const next = (pred, timeoutMs = 15000) => new Promise((res, rej) => {
    const found = messages.find(pred);
    if (found) return res(found);
    const timer = setTimeout(() => rej(new Error('timeout')), timeoutMs);
    waiters.push({ pred: (m) => { if (pred(m)) { clearTimeout(timer); return true; } return false; }, res });
  });
  const send = (msg) => ws.send(JSON.stringify(msg));
  const last = (type) => [...messages].reverse().find((m) => m.type === type);
  return { ws, messages, open, next, send, last, close: () => ws.close() };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // S1: salud del servidor.
  try {
    const httpUrl = WS_URL.replace(/^ws/, 'http').replace(/\/ws$/, '/health');
    const res = await fetch(httpUrl);
    const body = await res.json();
    if (body.status === 'ok' && body.checks?.db === 'ok') step('S1 salud del servidor', true, `mongo ${body.checks.mongo?.version ?? '?'}`);
    else fail('S1 salud del servidor', JSON.stringify(body).slice(0, 120));
  } catch (e) { fail('S1 salud del servidor', String(e).slice(0, 120)); process.exit(1); }

  const A = connect(WS_URL); await A.open;
  const B = connect(WS_URL); await B.open;
  const C = connect(WS_URL); await C.open;
  const socks = [A, B, C];
  const alias = ['QaHost', 'QaP2', 'QaP3'];

  // S2: crear sala.
  A.send({ v: '1.0', type: 'room.create', requestId: 'qa-c', payload: { alias: alias[0], config: { rounds: 2, resultsSeconds: 5 } } });
  const created = await A.next((m) => m.type === 'room.created').catch(() => null);
  if (!created || created.payload.room.code.length !== 6) { fail('S2 crear sala', 'sin room.created'); process.exit(1); }
  const code = created.payload.room.code;
  const tok = [created.payload.session.sessionToken];
  const pid = [created.payload.session.playerId];
  step('S2 crear sala', true, `código ${code}`);

  // S3: entran P2 y P3; el anfitrión los ve en tiempo real.
  for (let i = 1; i <= 2; i++) {
    socks[i].send({ v: '1.0', type: 'room.join', requestId: 'qa-j' + i, payload: { code, alias: alias[i] } });
    const joined = await socks[i].next((m) => m.type === 'room.joined').catch(() => null);
    if (!joined) { fail('S3 entrar jugadores', alias[i] + ' sin room.joined'); process.exit(1); }
    tok.push(joined.payload.session.sessionToken);
    pid.push(joined.payload.session.playerId);
  }
  await sleep(600);
  const lobbyA = A.last('room.state');
  const names = (lobbyA?.payload?.room?.players ?? []).map((p) => p.alias).sort().join(',');
  step('S3 entrar jugadores', names === 'QaHost,QaP2,QaP3', `lobby: ${names}`);
  const joinedBcast = A.messages.filter((m) => m.type === 'room.player_joined').length;
  step('S4 actualizaciones en tiempo real', joinedBcast >= 2, `${joinedBcast} avisos player_joined en anfitrión`);

  // S5: el anfitrión configura; los demás lo ven.
  A.send({ v: '1.0', type: 'room.update_config', requestId: 'qa-u1', payload: { roomCode: code, sessionToken: tok[0], config: { rounds: 1, resultsSeconds: 3 } } });
  const seenCfg = await B.next((m) => (m.type === 'room.config_updated' || m.type === 'room.state') && m.payload?.room?.config?.rounds === 1).catch(() => null);
  step('S5 configurar partida', !!seenCfg && seenCfg.payload.room.config.resultsSeconds === 3, seenCfg ? `rounds=1 results=${seenCfg.payload.room.config.resultsSeconds}s visibles para P2` : 'P2 no vio el cambio');

  // S6: invitado no puede configurar; valor inválido rechazado.
  B.send({ v: '1.0', type: 'room.update_config', requestId: 'qa-u2', payload: { roomCode: code, sessionToken: tok[1], config: { rounds: 2 } } });
  const rej1 = await B.next((m) => m.type === 'room.error').catch(() => null);
  step('S6a invitado no configura', !!rej1 && /UNAUTHORIZED/i.test(rej1.payload?.code ?? ''), rej1?.payload?.code ?? 'sin error');
  A.send({ v: '1.0', type: 'room.update_config', requestId: 'qa-u3', payload: { roomCode: code, sessionToken: tok[0], config: { rounds: 99 } } });
  const rej2 = await A.next((m) => m.type === 'room.error').catch(() => null);
  step('S6b config inválida rechazada', !!rej2, (rej2?.payload?.code ?? 'sin error') + ' (rechazo a nivel protocolo, sin requestId)');
  A.send({ v: '1.0', type: 'room.update_config', requestId: 'qa-u4', payload: { roomCode: code, sessionToken: tok[0], config: { mode: 'adult' } } });
  const rej3 = await A.next((m) => m.type === 'room.error' && (m.payload?.requestId === 'qa-u4' || m.requestId === 'qa-u4')).catch(() => null);
  step('S6c adulto sin confirmación rechazado', !!rej3 && /18|confirm/i.test(rej3.payload?.message ?? ''), rej3?.payload?.code ?? 'sin error');

  // S7: inicio; todos reciben el estado con la unidad activa.
  A.send({ v: '1.0', type: 'match.start', requestId: 'qa-s', payload: { roomCode: code, sessionToken: tok[0] } });
  const st0 = await A.next((m) => m.type === 'match.state' && m.payload?.match?.status === 'in_progress').catch(() => null);
  step('S7 iniciar partida', !!st0, st0 ? `fase=${st0.payload.match.round?.phase}` : 'sin match in_progress');
  for (const s of socks) s.send({ v: '1.0', type: 'match.get_state', requestId: 'qa-g', payload: { roomCode: code } });
  await sleep(900);
  // S8: la unidad ofrece las mismas respuestas a todos (6 opciones, sin autores,
  // idénticas en los 3 clientes; match.hand legado queda vacío).
  const offered = socks.map((s) => s.last('match.state')?.payload?.match?.round?.offeredAnswers ?? []);
  const offeredOk = offered.every((o) => o.length === 6);
  const identical = offered.every((o) => JSON.stringify(o.map((a) => a.id)) === JSON.stringify(offered[0].map((a) => a.id)));
  const noAuthors = offered.flat().every((a) => a.id && a.text && !('playerId' in a) && !('alias' in a));
  const handEmpty = socks.every((s) => (s.last('match.hand')?.payload?.hand ?? []).length === 0);
  step('S8 respuestas de la unidad', offeredOk && identical && noAuthors && handEmpty, `opciones=${offered.map((o) => o.length).join('/')} idénticas=${identical} manoVacía=${handEmpty}`);

  // S9: respuestas (cada jugador elige una carta distinta de la unidad).
  const submittedTexts = [];
  for (let i = 0; i < 3; i++) {
    const opts = socks[i].last('match.state')?.payload?.match?.round?.offeredAnswers ?? [];
    const pick = opts[i % Math.max(opts.length, 1)];
    submittedTexts.push(pick?.text ?? '');
    socks[i].send({ v: '1.0', type: 'match.submit_answer', requestId: 'qa-a' + i, payload: { roomCode: code, sessionToken: tok[i], kind: 'card', cardId: pick?.id } });
  }
  await sleep(1800);
  const voting = A.last('match.state');
  const revealed = voting?.payload?.match?.round?.revealedAnswers ?? [];
  const anonOk = revealed.length === 3 && revealed.every((a) => a.anonymousId && !('playerId' in a) && !('alias' in a));
  step('S9 respuestas y revelado anónimo', voting?.payload?.match?.round?.phase === 'voting' && anonOk, `reveladas=${revealed.length}`);

  // S10: auto-voto rechazado (cada uno vota la entrada con su propio texto;
  // el servidor la rechaza porque conoce la autoría interna sin revelarla).
  let selfRejected = 0, okVotes = 0;
  for (let i = 0; i < 3; i++) {
    const myIdx = revealed.findIndex((a) => a.text === submittedTexts[i]);
    const order = myIdx >= 0 ? [myIdx, ...[0, 1, 2].filter((x) => x !== myIdx)] : [0, 1, 2];
    if (myIdx >= 0) {
      socks[i].send({ v: '1.0', type: 'match.cast_vote', requestId: 'qa-self' + i, payload: { roomCode: code, sessionToken: tok[i], anonymousAnswerId: revealed[myIdx].anonymousId } });
      const err = await socks[i].next((m) => m.type === 'room.error').catch(() => null);
      if (err) selfRejected++;
    }
    for (const j of order) {
      if (j === myIdx) continue;
      socks[i].send({ v: '1.0', type: 'match.cast_vote', requestId: 'qa-v' + i + j, payload: { roomCode: code, sessionToken: tok[i], anonymousAnswerId: revealed[j].anonymousId } });
      await sleep(500);
      const cur = socks[i].last('match.state');
      if ((cur?.payload?.match?.round?.votedPlayerIds ?? []).includes(pid[i])) { okVotes++; break; }
    }
  }
  step('S10a auto-voto rechazado', selfRejected === 3, `rechazos=${selfRejected}/3`);
  step('S10b votos válidos', okVotes === 3, `${okVotes}/3 votaron`);

  // S11: voto duplicado rechazado.
  socks[0].send({ v: '1.0', type: 'match.cast_vote', requestId: 'qa-dup', payload: { roomCode: code, sessionToken: tok[0], anonymousAnswerId: revealed[0].anonymousId } });
  const dupErr = await socks[0].next((m) => m.type === 'room.error').catch(() => null);
  step('S11 voto duplicado rechazado', !!dupErr, dupErr?.payload?.code ?? 'sin error');

  // S12: resultados coherentes en los 3 clientes.
  await sleep(1200);
  const resViews = socks.map((s) => s.last('match.state')?.payload?.match);
  const allResults = resViews.every((m) => m?.round?.phase === 'results' && m?.round?.result);
  const winners = JSON.stringify(resViews[0]?.round?.result?.winnerPlayerIds);
  const sameWinners = resViews.every((m) => JSON.stringify(m?.round?.result?.winnerPlayerIds) === winners);
  step('S12 resultados y puntuación', allResults && sameWinners, `ganadores=${winners} puntos=${JSON.stringify(resViews[0]?.round?.result?.pointsByPlayerId)}`);

  // S13: final de partida.
  const fin = await A.next((m) => m.type === 'match.state' && m.payload?.match?.status === 'finished', 30000).catch(() => null);
  const oldId = fin?.payload?.match?.id;
  step('S13 final de partida', !!fin, oldId ? `id=${String(oldId).slice(0, 8)}…` : 'sin finished');

  // S14: revancha — no anfitrión rechazado, anfitrión OK con estado limpio.
  B.send({ v: '1.0', type: 'match.rematch', requestId: 'qa-rx', payload: { roomCode: code, sessionToken: tok[1] } });
  const rejR = await B.next((m) => m.type === 'room.error').catch(() => null);
  step('S14a revancha no-anfitrión rechazada', !!rejR && /UNAUTHORIZED|ROOM_NOT_AVAILABLE|INVALID_COMMAND/.test(rejR.payload?.code ?? ''), rejR?.payload?.code ?? 'sin error');
  A.send({ v: '1.0', type: 'match.rematch', requestId: 'qa-r1', payload: { roomCode: code, sessionToken: tok[0] } });
  const re = await A.next((m) => m.type === 'match.state' && m.payload?.match?.status === 'in_progress' && m.payload?.match?.id !== oldId, 15000).catch(() => null);
  const cleanState = re && re.payload.match.currentRoundIndex === 0 && Object.values(re.payload.match.scoresByPlayerId ?? {}).every((v) => v === 0);
  step('S14b revancha del anfitrión', !!re && !!cleanState, re ? `nuevo id, ronda 0, puntos a cero` : 'sin rematch');
  const stillValid = await B.next((m) => m.type === 'match.state' && m.payload?.match?.id === re?.payload?.match?.id, 8000).catch(() => null);
  step('S14c sesiones siguen válidas', !!stillValid, 'P2 ve la nueva partida');

  // S15: reconexión (simula recarga): cerrar socket y reconectar con el mismo token.
  C.close();
  await sleep(400);
  const C2 = connect(WS_URL); await C2.open;
  C2.send({ v: '1.0', type: 'room.reconnect', requestId: 'qa-re', payload: { roomCode: code, sessionToken: tok[2] } });
  const rejoined = await C2.next((m) => m.type === 'room.joined').catch(() => null);
  C2.send({ v: '1.0', type: 'match.get_state', requestId: 'qa-g2', payload: { roomCode: code } });
  await sleep(800);
  const reView = C2.last('match.state');
  step('S15 reconexión', !!rejoined && reView?.payload?.match?.id === re?.payload?.match?.id, 'P3 reconecta y ve la revancha');
  socks[2] = C2; // A partir de aquí P3 actúa con el socket reconectado (el anterior está cerrado).

  // S16: envío duplicado y concurrencia: P1 envía 2 veces (carta), P2 texto
  // libre y P3 carta, a la vez. Cada jugador conserva un solo envío.
  const opts16 = C2.last('match.state')?.payload?.match?.round?.offeredAnswers ?? [];
  const card16 = (idx) => ({ roomCode: code, sessionToken: tok[idx], kind: 'card', cardId: opts16[idx % Math.max(opts16.length, 1)]?.id });
  const free16 = (idx, tag) => ({ roomCode: code, sessionToken: tok[idx], kind: 'free_text', text: 'respuesta extra de ' + alias[idx] + ' ' + tag });
  socks[0].send({ v: '1.0', type: 'match.submit_answer', requestId: 'qa-d1', payload: card16(0) });
  socks[0].send({ v: '1.0', type: 'match.submit_answer', requestId: 'qa-d2', payload: card16(0) });
  await Promise.all([0, 1].map(() => sleep(200)));
  await Promise.all([
    (async () => socks[1].send({ v: '1.0', type: 'match.submit_answer', requestId: 'qa-cc1', payload: free16(1, 'c') }))(),
    (async () => socks[2].send({ v: '1.0', type: 'match.submit_answer', requestId: 'qa-cc2', payload: card16(2) }))(),
  ]);
  await sleep(1500);
  const afterDup = A.last('match.state');
  const submitted = afterDup?.payload?.match?.round?.submittedPlayerIds ?? [];
  step('S16 duplicados y concurrencia', new Set(submitted).size === 3 && afterDup?.payload?.match?.round?.phase === 'voting', `envíos únicos=${new Set(submitted).size}/3 fase=${afterDup?.payload?.match?.round?.phase}`);

  for (const s of [...socks, C2]) { try { s.close(); } catch { /* noop */ } }
  const failed = results.filter((r) => !r.ok);
  console.log(`\nINFORME: ${results.length - failed.length}/${results.length} pasos superados${failed.length ? ' — FALLAN: ' + failed.map((f) => f.name).join(', ') : ''}.`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('E2E_ERROR', String(e).slice(0, 200)); process.exit(1); });
