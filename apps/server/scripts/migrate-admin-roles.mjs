#!/usr/bin/env node
/**
 * Migración de roles de administración: 'admin' legado -> 'owner'.
 *
 * - Idempotente: solo actualiza documentos con role 'admin' o sin role.
 * - No toca contraseñas, sesiones ni contenido editorial.
 * - Verifica que quede al menos un owner activo.
 *
 * Uso:
 *   node --env-file=.env apps/server/scripts/migrate-admin-roles.mjs
 */
import { MongoClient } from 'mongodb';

async function main() {
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB || 'party';
  if (!uri) {
    console.error('Falta MONGODB_URI en el entorno.');
    process.exit(2);
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  try {
    const db = client.db(dbName);
    const users = db.collection('admin_users');
    const legacy = await users.countDocuments({ role: 'admin' });
    const missing = await users.countDocuments({ role: { $exists: false } });
    if (legacy > 0) {
      await users.updateMany({ role: 'admin' }, { $set: { role: 'owner', updatedAt: new Date().toISOString() } });
    }
    if (missing > 0) {
      await users.updateMany({ role: { $exists: false } }, { $set: { role: 'owner', updatedAt: new Date().toISOString() } });
    }
    const owners = await users.countDocuments({ role: 'owner', disabledAt: null });
    console.log(`Migración de roles: ${legacy + missing} actualizados a owner; owners activos: ${owners}.`);
    if (owners < 1) {
      console.error('ATENCIÓN: no queda ningún owner activo. Crea uno con scripts/create-admin.mjs --username <usuario> --role owner.');
      process.exit(1);
    }
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error('Error migrando roles:', err?.message ?? 'error desconocido');
  process.exit(1);
});
