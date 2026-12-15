#!/usr/bin/env node
/**
 * Simulador de jugadores para playtest.
 *
 * Conecta N bots a una sala existente como clientes WebSocket normales y
 * juega la partida completa: responden, votan y terminan. La partida la
 * empieza el humano desde el navegador.
 *
 *   npm run playtest:bots -- --room ABCDEF --bots 5 --profiles random,chaos,troll,conservative,varied --seed 42
 */
import { BotJoinError, SimBot } from './bot.js';
import { MAX_PLAYERS, assignProfiles, parseArgs, usage } from './config.js';

function log(alias: string, event: string, detail?: string): void {
  const stamp = new Date().toISOString().slice(11, 19);
  console.log(`[${stamp}] [${alias}] ${event}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<number> {
  let cfg;
  try {
    cfg = parseArgs(process.argv.slice(2));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === '__help__') {
      console.log(usage());
      return 0;
    }
    console.error(`Error: ${msg}\n\n${usage()}`);
    return 1;
  }

  const profiles = assignProfiles(cfg.botCount, cfg.profiles);
  console.log(`Sala: ${cfg.roomCode} · Bots solicitados: ${cfg.botCount} · Semilla: ${cfg.seed}`);
  console.log(`URL: ${cfg.url}${cfg.adultAccepted ? ' · +18 aceptado' : ''}`);
  profiles.forEach((p, i) => console.log(`  - ${cfg.aliasPrefix}-${i + 1} (${p})`));

  const bots: SimBot[] = profiles.map(
    (profile, i) =>
      new SimBot({
        url: cfg.url,
        roomCode: cfg.roomCode,
        alias: `${cfg.aliasPrefix}-${i + 1}`,
        profile,
        globalSeed: cfg.seed,
        botIndex: i,
        adultAccepted: cfg.adultAccepted,
        stay: cfg.stay,
        onEvent: log,
      }),
  );

  let stopping = false;
  const stopAll = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\nDeteniendo bots (salida limpia)…');
    await Promise.all(bots.map((b) => b.stop().catch(() => undefined)));
  };
  process.on('SIGINT', () => void stopAll().then(() => process.exit(130)));
  process.on('SIGTERM', () => void stopAll().then(() => process.exit(143)));

  // Incorporación secuencial: respeta el máximo de la sala en vivo.
  const active: SimBot[] = [];
  for (const bot of bots) {
    if (stopping) break;
    try {
      await bot.connect();
    } catch (e) {
      log(bot.alias, 'error', `sin conexión: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    try {
      await bot.join();
    } catch (e) {
      if (e instanceof BotJoinError && (e.code === 'ROOM_FULL' || e.code === 'ROOM_NOT_AVAILABLE')) {
        log(bot.alias, 'error', `la sala está llena (${e.code}); no entran más bots`);
        await bot.stop().catch(() => undefined);
        break;
      }
      log(bot.alias, 'error', `no pudo entrar: ${e instanceof Error ? e.message : String(e)}`);
      await bot.stop().catch(() => undefined);
      continue;
    }
    const info = bot.roomInfo;
    log(bot.alias, 'estado', `conectado e incorporado (${info?.players.length ?? '?'} / ${info?.maxPlayers ?? MAX_PLAYERS})`);
    active.push(bot);
    if (info && info.players.length >= info.maxPlayers) {
      console.log(`Sala llena (${info.players.length}/${info.maxPlayers}): no entran más bots.`);
      break;
    }
  }

  if (active.length === 0) {
    console.error('Ningún bot logró entrar en la sala.');
    return 1;
  }

  console.log(`\n${active.length} bot(s) en sala. Empieza la partida desde el navegador…\n`);
  const results = await Promise.all(
    active.map((b) =>
      b
        .waitFinished()
        .then((f) => ({ bot: b, ok: true as const, finish: f }))
        .catch((e: unknown) => ({ bot: b, ok: false as const, error: e instanceof Error ? e.message : String(e) })),
    ),
  );

  console.log('\n===== Resumen =====');
  let allOk = true;
  for (const r of results) {
    if (r.ok) {
      console.log(`  ${r.bot.alias} (${r.bot.profile}): ${r.finish.score} pts${r.finish.completed ? '' : ' (salida anticipada)'}`);
      if (!r.finish.completed) allOk = false;
    } else {
      console.log(`  ${r.bot.alias} (${r.bot.profile}): ERROR — ${r.error}`);
      allOk = false;
    }
  }
  const scored = results.filter((r) => r.ok).map((r) => ({ alias: (r as { bot: SimBot }).bot.alias, score: (r as { finish: { score: number } }).finish.score }));
  if (scored.length > 0) {
    const top = Math.max(...scored.map((s) => s.score));
    const winners = scored.filter((s) => s.score === top).map((s) => s.alias);
    console.log(`Ganador(es) bot: ${winners.join(', ')} (${top} pts)`);
  }
  if (cfg.stay) {
    console.log('\nBots en sala (modo --stay): pide la revancha desde el navegador. Ctrl+C para salir.');
    await new Promise(() => undefined);
  }
  await stopAll();
  return allOk ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`Error fatal: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
