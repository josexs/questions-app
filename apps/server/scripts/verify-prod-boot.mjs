/**
 * Postbuild guard: the production command (`node --import tsx dist/index.js`,
 * same loader as `npm start`) must boot far enough to reach config
 * validation. Workspace imports (`@party/*`) resolve to TypeScript sources,
 * so any runtime resolution breakage (missing modules, unsupported syntax
 * for the loader) crashes here instead of on Render.
 *
 * This runs with MONGODB_URI empty on purpose: the expected outcome is the
 * explicit "Missing required MONGODB_URI" failure, which proves that module
 * resolution already succeeded. No network, no database, no writes.
 */
import { spawn } from 'node:child_process';

const child = spawn(process.execPath, ['--import', 'tsx', 'dist/index.js'], {
  env: { ...process.env, MONGODB_URI: '', PORT: '3219' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (d) => { output += String(d); });
child.stderr.on('data', (d) => { output += String(d); });

const timeout = setTimeout(() => {
  child.kill('SIGKILL');
  console.error('verify-prod-boot: TIMEOUT esperando el fallo explícito de config');
  process.exit(1);
}, 20_000);

child.on('close', () => {
  clearTimeout(timeout);
  if (/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|ERR_MODULE_NOT_FOUND|SyntaxError/.test(output)) {
    console.error('verify-prod-boot: FAIL resolución runtime de @party/* en el comando de producción:\n' + output);
    process.exit(1);
  }
  if (!output.includes('Missing required MONGODB_URI')) {
    console.error('verify-prod-boot: FAIL arranque inesperado (se esperaba Missing required MONGODB_URI):\n' + output);
    process.exit(1);
  }
  console.log('verify-prod-boot: OK (comando de producción resuelve @party/*; config falla explícito sin URI)');
});
