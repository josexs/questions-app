#!/usr/bin/env node
/**
 * Bootstrap seguro del primer administrador.
 *
 * - NO imprime la contraseña ni el hash.
 * - NO acepta la contraseña por argumento CLI (quedaría en ps/history).
 * - Lee MONGODB_URI/MONGODB_DB del entorno (o --env-file de Node).
 *
 * Uso (local / entorno seguro):
 *   node --env-file=.env apps/server/scripts/create-admin.mjs --username <usuario>
 *   (la contraseña se pide por stdin, sin eco)
 *
 * Alternativa no interactiva (solo en entorno controlado, sin dejar rastro en shell history):
 *   ADMIN_BOOTSTRAP_PASSWORD='...' node --env-file=.env apps/server/scripts/create-admin.mjs --username <usuario>
 */
import crypto from 'node:crypto';
import readline from 'node:readline';
import { MongoClient } from 'mongodb';
import argon2 from 'argon2';

function parseArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  return process.argv[i + 1];
}

function normalizeUsername(username) {
  return username.trim().toLowerCase();
}

function isValidUsername(usernameNormalized) {
  return usernameNormalized.length >= 3 && usernameNormalized.length <= 64 && /^[a-z0-9._-]+$/.test(usernameNormalized);
}

async function readPassword(prompt) {
  if (process.env.ADMIN_BOOTSTRAP_PASSWORD) {
    return process.env.ADMIN_BOOTSTRAP_PASSWORD;
  }
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const stdin = process.stdin;
  const onData = (buf) => {
    const s = buf.toString('utf8');
    if (s === '\n' || s === '\r' || s === '\u0004') return;
    if (process.stdout.isTTY) {
      process.stdout.clearLine?.(0);
      process.stdout.cursorTo?.(0);
      process.stdout.write(prompt);
    }
  };
  stdin.on('data', onData);
  const password = await new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      stdin.off('data', onData);
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
  return password;
}

async function main() {
  const username = parseArg('username');
  if (!username) {
    console.error('Falta --username <usuario>');
    process.exit(2);
  }
  const usernameNormalized = normalizeUsername(username);
  if (!isValidUsername(usernameNormalized)) {
    console.error('Usuario inválido: 3-64 chars, solo [a-z0-9._-].');
    process.exit(2);
  }

  const roleRaw = (parseArg('role') || 'owner').toLowerCase();
  const role = roleRaw === 'editor' ? 'editor' : 'owner';

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB || 'party';
  if (!uri) {
    console.error('Falta MONGODB_URI en el entorno.');
    process.exit(2);
  }

  const password = await readPassword('Contraseña admin (no se mostrará): ');
  if (password.length < 12 || password.length > 256) {
    console.error('Contraseña inválida: debe tener entre 12 y 256 caracteres.');
    process.exit(2);
  }

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  try {
    const db = client.db(dbName);
    const users = db.collection('admin_users');
    const existing = await users.findOne({ usernameNormalized });
    if (existing) {
      console.error('El usuario ya existe. No se ha modificado.');
      process.exit(1);
    }
    const now = new Date().toISOString();
    await users.insertOne({
      _id: crypto.randomUUID(),
      username: username.trim(),
      usernameNormalized,
      passwordHash,
      role,
      createdAt: now,
      updatedAt: now,
      disabledAt: null,
      lastLoginAt: null,
    });
    console.log(`Usuario admin creado: ${usernameNormalized} (rol: ${role})`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error('Error creando administrador:', err?.message ?? 'error desconocido');
  process.exit(1);
});
