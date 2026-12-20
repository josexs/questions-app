#!/usr/bin/env node
/**
 * Ejecuta un comando duplicando su salida a consola y a un fichero de log.
 *
 * Uso:
 *   node scripts/with-log.mjs <nombre> -- <comando> [args...]
 *
 * Playwright lo usa como `command` de cada `webServer`: así los logs de Vite y
 * del backend QA quedan en `test-results/<nombre>.log` y se pueden adjuntar o
 * revisar cuando un test falla. Reenvía SIGINT/SIGTERM al hijo para que el
 * apagado ordenado (Mongo en memoria incluido) funcione.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const separator = args.indexOf('--');
const name = separator > 0 ? args[0] : undefined;
const command = separator > 0 ? args.slice(separator + 1) : [];

if (!name || command.length === 0) {
  console.error(
    'uso: node scripts/with-log.mjs <nombre> -- <comando> [args...]',
  );
  process.exit(2);
}

const outDir = path.resolve(here, '..', 'test-results');
fs.mkdirSync(outDir, { recursive: true });
const logPath = path.join(outDir, `${name}.log`);
const log = fs.createWriteStream(logPath, { flags: 'w' });

const child = spawn(command[0], command.slice(1), {
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let buffer = '';
function forward(chunk) {
  const text = chunk.toString();
  log.write(text);
  buffer += text;
  let newline;
  while ((newline = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    process.stdout.write(`[${name}] ${line}\n`);
  }
}

child.stdout.on('data', forward);
child.stderr.on('data', forward);

child.on('error', (err) => {
  log.write(`error: ${err.message}\n`);
  log.end();
  console.error(`[${name}] no se pudo ejecutar: ${err.message}`);
  process.exit(1);
});

let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  child.kill(signal);
}
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

child.on('exit', (code, signal) => {
  if (buffer) process.stdout.write(`[${name}] ${buffer}\n`);
  const exitCode =
    signal === 'SIGTERM' ? 143 : signal === 'SIGINT' ? 130 : (code ?? 0);
  // Esperar a que el log termine de escribirse antes de salir.
  log.end(() => process.exit(exitCode));
});
