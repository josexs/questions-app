import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, loadRetentionConfig } from '../src/config.ts';

const base = { MONGODB_URI: 'mongodb://localhost:27017/test' };

test('reconexión: 120 s por defecto y mínimo de 120 s', () => {
  assert.equal(loadConfig({ ...base }).reconnectGraceMs, 120_000);
  assert.equal(
    loadConfig({ ...base, RECONNECT_GRACE_MS: '120000' }).reconnectGraceMs,
    120_000,
  );
  assert.equal(
    loadConfig({ ...base, RECONNECT_GRACE_MS: '180000' }).reconnectGraceMs,
    180_000,
  );
  // Antes se aceptaban 5 s; ya no puede quedar por debajo de lo declarado.
  assert.throws(
    () => loadConfig({ ...base, RECONNECT_GRACE_MS: '119999' }),
    /RECONNECT_GRACE_MS/,
  );
  assert.throws(
    () => loadConfig({ ...base, RECONNECT_GRACE_MS: '5000' }),
    /RECONNECT_GRACE_MS/,
  );
  assert.throws(
    () => loadConfig({ ...base, RECONNECT_GRACE_MS: 'abc' }),
    /RECONNECT_GRACE_MS/,
  );
});

test('retención: en producción corre a diario y borra sin variables', () => {
  const prod = loadRetentionConfig({ NODE_ENV: 'production' });
  assert.equal(prod.sweepMs, 24 * 60 * 60 * 1000);
  assert.equal(prod.dryRun, false);
  assert.equal(prod.singleInstance, true);

  // Las variables siguen mandando como override y como kill switch.
  assert.equal(
    loadRetentionConfig({ NODE_ENV: 'production', RETENTION_SWEEP_MS: '0' }).sweepMs,
    0,
  );
  assert.equal(
    loadRetentionConfig({ NODE_ENV: 'production', RETENTION_DRY_RUN: 'true' }).dryRun,
    true,
  );

  // Fuera de producción no se activa nada.
  assert.equal(loadRetentionConfig({ NODE_ENV: 'test' }).sweepMs, 0);
  assert.equal(loadRetentionConfig({ NODE_ENV: 'development' }).dryRun, true);
});

test('retención: desactivada por defecto, dry-run y single-instance fail-closed', () => {
  const off = loadRetentionConfig({});
  assert.equal(off.sweepMs, 0);
  assert.equal(off.dryRun, true);
  assert.equal(off.singleInstance, false);

  const real = loadRetentionConfig({
    RETENTION_SWEEP_MS: '1000',
    RETENTION_DRY_RUN: 'false',
    RETENTION_SINGLE_INSTANCE: 'true',
  });
  assert.equal(real.sweepMs, 1000);
  assert.equal(real.dryRun, false);
  assert.equal(real.singleInstance, true);

  // Sin declaración de instancia única, la purga real se queda en dry-run.
  const guarded = loadRetentionConfig({
    RETENTION_SWEEP_MS: '1000',
    RETENTION_DRY_RUN: 'false',
    RETENTION_SINGLE_INSTANCE: 'false',
  });
  assert.equal(guarded.dryRun, true);
  assert.match(guarded.notes.join(' '), /SINGLE_INSTANCE/);
});
