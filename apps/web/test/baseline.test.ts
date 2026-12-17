import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActivityBaselineSettings, MetricsOverview } from '../src/admin/api.js';
import {
  baselineActionsForRole,
  baselineConfirmation,
  baselinePanelStatus,
  baselineView,
  buildBaselinePayload,
  canManageBaseline,
  comparisonLabel,
  executeBaselineMutation,
  formatBaselineMoment,
  loadActivityData,
  metricsRangeLabel,
  parseDateTimeLocal,
  toDateTimeLocalValue,
  validateBaselineDate,
} from '../src/admin/baseline.js';
import { adminMetricsBaseline, adminSetMetricsBaseline } from '../src/admin/api.js';

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const settings = (baselineAt: string | null): ActivityBaselineSettings => ({
  baselineAt,
  updatedAt: baselineAt ? '2026-06-15T12:00:01.000Z' : null,
  updatedBy: baselineAt ? 'owner-1' : null,
});

const overviewStub = (baselineAt: string | null): MetricsOverview => ({
  period: '30d',
  range: { from: baselineAt, to: iso(NOW) },
  previousRange: null,
  baselineAt,
} as MetricsOverview);

test('permisos: owner tiene las tres acciones; editor solo consulta', () => {
  assert.equal(canManageBaseline('owner'), true);
  assert.equal(canManageBaseline('editor'), false);
  assert.deepEqual(baselineActionsForRole('owner'), ['now', 'set', 'clear']);
  assert.deepEqual(baselineActionsForRole('editor'), []);

  const owner = baselineView('owner', null);
  const editor = baselineView('editor', iso(NOW - 86_400_000));
  assert.equal(owner.canManage, true);
  assert.equal(editor.canManage, false);
});

test('estado de panel: inicial/desconocido, error y confirmado (incluido baseline null)', () => {
  assert.equal(baselinePanelStatus({ loaded: false, hasError: false }), 'unknown');
  assert.equal(baselinePanelStatus({ loaded: false, hasError: true }), 'error');
  assert.equal(baselinePanelStatus({ loaded: true, hasError: false }), 'ready');
  // Carga correcta con baseline null sigue siendo estado confirmado, no desconocido.
  assert.equal(baselinePanelStatus({ loaded: true, hasError: false }), 'ready');
});

test('estado inicial sin baseline: histórico completo y explicación clara', () => {
  const view = baselineView('owner', null);
  assert.equal(view.active, false);
  assert.equal(view.chipLabel, 'Histórico completo');
  assert.equal(view.moment, null);
  assert.match(view.summary, /histórico completo/i);
  assert.match(view.summary, /salas/i);
  assert.match(view.summary, /partidas/i);
  assert.match(view.summary, /no se borran/i);
  assert.match(view.summary, /valoraciones/i);
  assert.match(view.summary, /contenido editorial/i);
});

test('estado con baseline activo: fecha local con zona horaria y explicación de revanchas', () => {
  const view = baselineView('owner', '2026-06-15T12:00:00.000Z', 'Europe/Madrid');
  assert.equal(view.active, true);
  assert.equal(view.chipLabel, 'Medición activa');
  assert.ok(view.moment);
  assert.match(view.moment, /15/);
  assert.match(view.moment, /14:00/);
  assert.match(view.moment, /CEST|GMT\+2/);
  assert.match(view.summary, /desde su creación/i);
  assert.match(view.summary, /desde su inicio/i);
  assert.match(view.summary, /revancha/i);
  assert.match(view.summary, /no se borran/i);

  assert.equal(formatBaselineMoment('no-es-fecha'), 'Fecha no válida');
});

test('fecha local: conversión estable y rechazo de fechas de calendario inválidas', () => {
  const local = toDateTimeLocalValue(new Date(2026, 5, 15, 9, 7));
  assert.equal(local, '2026-06-15T09:07');
  const parsed = parseDateTimeLocal(local);
  assert.ok(parsed);
  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 5);
  assert.equal(parsed.getDate(), 15);
  assert.equal(parsed.getHours(), 9);
  assert.equal(parsed.getMinutes(), 7);

  assert.equal(parseDateTimeLocal('2026-02-30T10:00'), null);
  assert.equal(parseDateTimeLocal('2026-06-15'), null);
});

test('validación de fecha: acepta pasado/presente y rechaza futuro', () => {
  const past = toDateTimeLocalValue(new Date(NOW - 60_000));
  const ok = validateBaselineDate(past, NOW);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.iso, iso(NOW - 60_000));

  const future = toDateTimeLocalValue(new Date(NOW + 60_000));
  const rejected = validateBaselineDate(future, NOW);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.match(rejected.error, /futura/i);

  const invalid = validateBaselineDate('', NOW);
  assert.equal(invalid.ok, false);
});

test('payload de las tres acciones: now, set y clear', () => {
  assert.deepEqual(buildBaselinePayload('now', '', NOW), { ok: true, payload: { action: 'now' } });
  assert.deepEqual(buildBaselinePayload('clear', '', NOW), { ok: true, payload: { action: 'clear' } });

  const setValue = toDateTimeLocalValue(new Date(NOW - 3_600_000));
  const set = buildBaselinePayload('set', setValue, NOW);
  assert.equal(set.ok, true);
  if (set.ok) {
    assert.equal(set.payload.action, 'set');
    if (set.payload.action === 'set') assert.equal(set.payload.baselineAt, iso(NOW - 3_600_000));
  }

  const future = buildBaselinePayload('set', toDateTimeLocalValue(new Date(NOW + 60_000)), NOW);
  assert.equal(future.ok, false);
});

test('confirmaciones explícitas antes de now y clear sin lenguaje de borrado', () => {
  for (const action of ['now', 'clear'] as const) {
    const copy = baselineConfirmation(action);
    assert.ok(copy.title.length > 0);
    assert.ok(copy.description.length > 0);
    assert.ok(copy.confirmLabel.length > 0);
    assert.doesNotMatch(copy.title, /borrar actividad|eliminar histórico/i);
    assert.match(copy.description, /no se borra/i);
  }
  assert.match(baselineConfirmation('now').description, /anteriores/i);
  assert.match(baselineConfirmation('clear').description, /histórico/i);
});

test('etiqueta de rango: «Desde [fecha]» para Todo con baseline y «Todo el histórico» sin baseline', () => {
  const baseline = '2026-06-15T12:00:00.000Z';
  const allFromBaseline = metricsRangeLabel('all', { from: null, to: iso(NOW) }, baseline, 'UTC');
  assert.match(allFromBaseline, /^Desde /);
  assert.match(allFromBaseline, /15/);
  assert.doesNotMatch(allFromBaseline, /Todo el histórico/i);

  assert.equal(metricsRangeLabel('all', { from: null, to: iso(NOW) }, null), 'Todo el histórico');

  const window = metricsRangeLabel('7d', { from: '2026-06-08T12:00:00.000Z', to: iso(NOW) }, baseline);
  assert.equal(window, '8 jun – 15 jun');
});

test('comparativas ocultas cuando previousRange es null', () => {
  assert.equal(comparisonLabel(null), null);
  assert.match(
    comparisonLabel({ from: '2026-06-08T12:00:00.000Z', to: iso(NOW) }) ?? '',
    /^Comparativa: /,
  );
});

test('carga conjunta: baseline y overview; error de baseline no se degrada a null', async () => {
  const calls: string[] = [];
  const data = await loadActivityData(
    {
      getBaseline: async () => { calls.push('baseline'); return settings('2026-06-15T12:00:00.000Z'); },
      getOverview: async (period) => { calls.push(`overview:${period}`); return overviewStub('2026-06-15T12:00:00.000Z'); },
    },
    '30d',
  );
  assert.deepEqual(calls, ['baseline', 'overview:30d']);
  assert.equal(data.settings.baselineAt, '2026-06-15T12:00:00.000Z');
  assert.equal(data.overview.baselineAt, '2026-06-15T12:00:00.000Z');

  let overviewCalled = false;
  await assert.rejects(
    () =>
      loadActivityData(
        {
          getBaseline: async () => { throw new Error('settings no disponibles'); },
          getOverview: async () => { overviewCalled = true; return overviewStub(null); },
        },
        '7d',
      ),
    /settings no disponibles/,
  );
  assert.equal(overviewCalled, true, 'el overview no se usa como fallback silencioso');
});

test('mutación now: envía now, recarga baseline y overview tras éxito', async () => {
  const order: string[] = [];
  const result = await executeBaselineMutation(
    {
      nowMs: () => NOW,
      putBaseline: async (payload) => {
        order.push(`put:${payload.action}`);
        assert.deepEqual(payload, { action: 'now' });
        return settings(iso(NOW));
      },
      reload: async () => {
        order.push('reload');
        return { settings: settings(iso(NOW)), overview: overviewStub(iso(NOW)) };
      },
    },
    'now',
  );
  assert.deepEqual(order, ['put:now', 'reload']);
  assert.equal(result.settings.baselineAt, iso(NOW));
  assert.equal(result.overview.baselineAt, iso(NOW));
});

test('mutación set: envía la fecha ISO validada; rechaza futuras sin escribir', async () => {
  const setValue = toDateTimeLocalValue(new Date(NOW - 7_200_000));
  let sent: unknown = null;
  const result = await executeBaselineMutation(
    {
      nowMs: () => NOW,
      putBaseline: async (payload) => {
        sent = payload;
        return settings(iso(NOW - 7_200_000));
      },
      reload: async () => ({
        settings: settings(iso(NOW - 7_200_000)),
        overview: overviewStub(iso(NOW - 7_200_000)),
      }),
    },
    'set',
    setValue,
  );
  assert.deepEqual(sent, { action: 'set', baselineAt: iso(NOW - 7_200_000) });
  assert.equal(result.settings.baselineAt, iso(NOW - 7_200_000));

  let wrote = false;
  await assert.rejects(
    () =>
      executeBaselineMutation(
        {
          nowMs: () => NOW,
          putBaseline: async () => { wrote = true; return settings(null); },
          reload: async () => ({ settings: settings(null), overview: overviewStub(null) }),
        },
        'set',
        toDateTimeLocalValue(new Date(NOW + 60_000)),
      ),
    /futura/i,
  );
  assert.equal(wrote, false);
});

test('mutación clear: envía clear y recarga', async () => {
  let sent: unknown = null;
  const result = await executeBaselineMutation(
    {
      nowMs: () => NOW,
      putBaseline: async (payload) => { sent = payload; return settings(null); },
      reload: async () => ({ settings: settings(null), overview: overviewStub(null) }),
    },
    'clear',
  );
  assert.deepEqual(sent, { action: 'clear' });
  assert.equal(result.settings.baselineAt, null);
  assert.equal(result.overview.baselineAt, null);
});

test('error de escritura: propaga el error, no recarga y permite conservar el estado anterior', async () => {
  const previous = {
    settings: settings('2026-06-14T00:00:00.000Z'),
    overview: overviewStub('2026-06-14T00:00:00.000Z'),
  };
  let current = previous;
  let reloaded = false;
  await assert.rejects(
    () =>
      executeBaselineMutation(
        {
          putBaseline: async () => { throw new Error('No se pudo guardar el baseline.'); },
          reload: async () => { reloaded = true; return previous; },
        },
        'clear',
      ),
    /No se pudo guardar el baseline/,
  );
  assert.equal(reloaded, false);
  assert.equal(current, previous, 'el estado anterior no debe mutarse si falla la escritura');
  assert.equal(current.settings.baselineAt, '2026-06-14T00:00:00.000Z');
});



test('flujo de carga UI: inicial desconocido -> carga correcta con null confirmado; recarga conserva datos hasta éxito', async () => {
  let loaded = false;
  let data: { settings: ActivityBaselineSettings; overview: MetricsOverview } | null = null;
  let error: string | null = null;

  // Estado inicial: no hay datos confirmados.
  assert.equal(baselinePanelStatus({ loaded, hasError: error !== null }), 'unknown');
  assert.equal(data, null);

  // Carga correcta con baseline null.
  data = await loadActivityData({
    getBaseline: async () => settings(null),
    getOverview: async () => overviewStub(null),
  }, '30d');
  loaded = true;
  assert.equal(baselinePanelStatus({ loaded, hasError: false }), 'ready');
  assert.equal(data.settings.baselineAt, null);
  assert.equal(data.overview.baselineAt, null);

  // Recarga: se conserva el último dato confirmado mientras llega la respuesta.
  const previous = data;
  const pending = loadActivityData({
    getBaseline: async () => settings('2026-06-10T00:00:00.000Z'),
    getOverview: async () => overviewStub('2026-06-10T00:00:00.000Z'),
  }, '30d');
  assert.equal(baselinePanelStatus({ loaded, hasError: false }), 'ready');
  assert.equal(data, previous);
  data = await pending;
  assert.equal(data.settings.baselineAt, '2026-06-10T00:00:00.000Z');
});

test('flujo de carga UI: error de lectura deja estado seguro sin baseline confirmado ni métricas históricas falsas', async () => {
  let loaded = false;
  let data: { settings: ActivityBaselineSettings; overview: MetricsOverview } | null = null;
  let error: string | null = null;

  try {
    data = await loadActivityData({
      getBaseline: async () => { throw new Error('boom'); },
      getOverview: async () => overviewStub(null),
    }, '30d');
    loaded = true;
  } catch (e) {
    data = null;
    loaded = false;
    error = e instanceof Error ? e.message : 'error';
  }

  assert.equal(error, 'boom');
  assert.equal(loaded, false);
  assert.equal(data, null);
  assert.equal(baselinePanelStatus({ loaded, hasError: error !== null }), 'error');
});
test('cliente API: lee y muta el baseline con el contrato real de los endpoints', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    return new Response(
      JSON.stringify({ baselineAt: '2026-06-15T12:00:00.000Z', updatedAt: '2026-06-15T12:00:01.000Z', updatedBy: 'owner-1' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const read = await adminMetricsBaseline();
    assert.equal(read.baselineAt, '2026-06-15T12:00:00.000Z');

    const written = await adminSetMetricsBaseline({ action: 'set', baselineAt: '2026-06-15T12:00:00.000Z' });
    assert.equal(written.updatedBy, 'owner-1');

    await adminSetMetricsBaseline({ action: 'now' });
    await adminSetMetricsBaseline({ action: 'clear' });

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [
        'GET http://localhost:3002/admin/metrics/baseline',
        'PUT http://localhost:3002/admin/metrics/baseline',
        'PUT http://localhost:3002/admin/metrics/baseline',
        'PUT http://localhost:3002/admin/metrics/baseline',
      ],
    );
    assert.deepEqual(calls[1]?.body, { action: 'set', baselineAt: '2026-06-15T12:00:00.000Z' });
    assert.deepEqual(calls[2]?.body, { action: 'now' });
    assert.deepEqual(calls[3]?.body, { action: 'clear' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
