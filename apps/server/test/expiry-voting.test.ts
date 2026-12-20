import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { sweepExpiredSessions } from '../src/services/expiry-sweep.ts';
import { makeMongoConfig, closeTestMongo, publishUnits } from './mongo-test.ts';

after(async () => {
  await closeTestMongo();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await sleep(50);
  }
  throw new Error(`timeout tras ${timeoutMs} ms`);
}

async function setupVoting(opts?: { graceMs?: number; sweepMs?: number }) {
  const base = await makeMongoConfig();
  const built = await buildApp({
    ...base,
    reconnectGraceMs: opts?.graceMs ?? 120_000,
    expirySweepMs: opts?.sweepMs ?? 60_000,
  });
  await publishUnits(built.studioStore, built.matchService, { count: 2 });

  const host = await built.roomService.createRoom('Ana', {
    rounds: 1,
    voteSeconds: 10,
  });
  const code = host.session.roomCode;
  const joined = [
    await built.roomService.joinRoom(code, 'Beto'),
    await built.roomService.joinRoom(code, 'Carla'),
  ];
  const players = [
    {
      alias: 'Ana',
      token: host.session.sessionToken,
      id: host.session.playerId,
      epoch: host.connectionEpoch,
    },
    ...joined.map((j, i) => ({
      alias: ['Beto', 'Carla'][i]!,
      token: j.session.sessionToken,
      id: j.session.playerId,
      epoch: j.connectionEpoch,
    })),
  ];
  const room = await built.roomService.getRoomStateByCode(code);
  await built.matchService.startMatch(code, players[0]!.token);
  for (const p of players) {
    await built.matchService.submitAnswer(code, p.token, {
      kind: 'free_text',
      text: `Respuesta de ${p.alias}`,
    });
  }
  return { built, code, roomId: room.id, players };
}

type Built = Awaited<ReturnType<typeof setupVoting>>['built'];

async function stateOf(built: Built, roomId: string) {
  return (await built.gameStore.findMatch(roomId))!.state;
}

function otherAnon(
  state: Awaited<ReturnType<typeof stateOf>>,
  playerId: string,
): string {
  const round = state.rounds[state.currentRoundIndex]!;
  return Object.entries(round.anonymousToPlayerId).find(
    ([, pid]) => pid !== playerId,
  )![0]!;
}

async function voteOther(
  built: Built,
  code: string,
  roomId: string,
  player: { token: string; id: string },
) {
  const state = await stateOf(built, roomId);
  await built.matchService.castVote(
    code,
    player.token,
    otherAnon(state, player.id),
  );
}

test('barrido: expiración durante voting con los restantes ya votados -> results', async () => {
  const { built, code, roomId, players } = await setupVoting();
  try {
    const [ana, beto, carla] = players as [
      (typeof players)[0],
      (typeof players)[0],
      (typeof players)[0],
    ];
    await built.roomService.disconnectBySocket(carla.token, code, carla.epoch);
    await voteOther(built, code, roomId, ana);
    await voteOther(built, code, roomId, beto);

    // Dentro de la gracia: no se elimina al jugador ni se fuerza el avance.
    let view = await built.matchService.getPublicMatch(roomId);
    assert.equal(view!.round!.phase, 'voting');
    assert.equal(view!.players.filter((p) => p.active).length, 3);

    // Fuerza la expiración de la sesión y ejecuta el barrido global.
    const sessionC = await built.gameStore.findSessionByPlayerId(carla.id);
    assert.ok(sessionC);
    await built.gameStore.updateSession(sessionC._id, {
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    const swept = await sweepExpiredSessions({
      roomService: built.roomService,
      roomHub: built.roomHub,
    });
    assert.equal(swept, 1);

    view = await built.matchService.getPublicMatch(roomId);
    assert.equal(view!.round!.phase, 'results');
    assert.equal(view!.players.filter((p) => p.active).length, 2);
    const scores = view!.scoresByPlayerId;

    // Repetición: sin doble transición ni cambios de puntuación.
    await sweepExpiredSessions({
      roomService: built.roomService,
      roomHub: built.roomHub,
    });
    const again = await built.matchService.getPublicMatch(roomId);
    assert.equal(again!.round!.phase, 'results');
    assert.deepEqual(again!.scoresByPlayerId, scores);
  } finally {
    await built.app.close();
  }
});

test('barrido: si aún falta un voto activo, la votación continúa', async () => {
  const { built, code, roomId, players } = await setupVoting();
  try {
    const [ana, , carla] = players as [
      (typeof players)[0],
      (typeof players)[0],
      (typeof players)[0],
    ];
    await built.roomService.disconnectBySocket(carla.token, code, carla.epoch);
    await voteOther(built, code, roomId, ana);

    const sessionC = await built.gameStore.findSessionByPlayerId(carla.id);
    assert.ok(sessionC);
    await built.gameStore.updateSession(sessionC._id, {
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    await sweepExpiredSessions({
      roomService: built.roomService,
      roomHub: built.roomHub,
    });

    let view = await built.matchService.getPublicMatch(roomId);
    assert.equal(
      view!.round!.phase,
      'voting',
      'Beto sigue activo y no ha votado',
    );

    const beto = players[1]!;
    await voteOther(built, code, roomId, beto);
    view = await built.matchService.getPublicMatch(roomId);
    assert.equal(view!.round!.phase, 'results');
  } finally {
    await built.app.close();
  }
});

test('timer individual: expiración durante voting cierra sin esperar al deadline', async () => {
  const { built, code, roomId, players } = await setupVoting({
    graceMs: 150,
    sweepMs: 60_000,
  });
  try {
    const [ana, beto, carla] = players as [
      (typeof players)[0],
      (typeof players)[0],
      (typeof players)[0],
    ];
    await built.roomService.disconnectBySocket(carla.token, code, carla.epoch);
    await voteOther(built, code, roomId, ana);
    await voteOther(built, code, roomId, beto);
    assert.equal(
      (await built.matchService.getPublicMatch(roomId))!.round!.phase,
      'voting',
    );

    // Mismo timer privado que programa handleDisconnect al cerrar el socket.
    const hub = built.roomHub as unknown as {
      scheduleExpiry: (
        roomCode: string,
        playerId: string,
        sessionToken: string,
      ) => void;
    };
    hub.scheduleExpiry(code, carla.id, carla.token);

    await waitFor(
      async () =>
        (await built.matchService.getPublicMatch(roomId))!.round!.phase ===
        'results',
      3000,
    );
  } finally {
    await built.app.close();
  }
});
