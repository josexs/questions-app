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
