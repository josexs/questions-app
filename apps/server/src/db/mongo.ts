import { MongoClient, type Db, type ObjectId } from 'mongodb';

export interface MongoConnection {
  client: MongoClient;
  db: Db;
  close: () => Promise<void>;
  /** true si la conexión responde. */
  ping: () => Promise<boolean>;
}

type IndexMigration = { id: string; up: (db: Db) => Promise<void> };

/**
 * Índices versionados. Se aplican en orden y solo una vez (registro en
 * `schema_migrations`). Aditivos: nunca borran datos.
 */
const INDEX_MIGRATIONS: IndexMigration[] = [
  {
    id: '001_game_core',
    up: async (db) => {
      await db.collection('rooms').createIndex({ code: 1 }, { unique: true, name: 'rooms_code_unique' });
      await db.collection('rooms').createIndex({ status: 1 }, { name: 'rooms_status' });
      await db.collection('players').createIndex(
        { roomId: 1, normalizedAlias: 1 },
        {
          unique: true,
          name: 'players_room_alias_unique',
          // Igual que el índice parcial SQLite: el alias solo debe ser único
          // entre jugadores activos. Solo igualdad ($eq implícita) está
          // permitida en partialFilterExpression: por eso existe el flag
          // `active` (false solo cuando connectionStatus pasa a 'left').
          partialFilterExpression: { active: true },
        },
      );
      await db.collection('players').createIndex({ roomId: 1, joinedAt: 1 }, { name: 'players_room_joined' });
      await db.collection('sessions').createIndex({ tokenHash: 1 }, { unique: true, name: 'sessions_token_unique' });
      await db.collection('sessions').createIndex({ roomId: 1 }, { name: 'sessions_room' });
      await db.collection('sessions').createIndex({ expiresAt: 1 }, { name: 'sessions_expires' });
      // matches usa _id = roomId; sin índices extra.
    },
  },
  {
    id: '002_studio_core',
    up: async (db) => {
      await db.collection('studio_cards').createIndex({ mode: 1, kind: 1 }, { name: 'cards_mode_kind' });
      await db.collection('studio_cards').createIndex({ status: 1 }, { name: 'cards_status' });
      await db.collection('studio_cards').createIndex({ mode: 1, kind: 1, status: 1 }, { name: 'cards_mode_kind_status' });
      await db.collection('studio_cards').createIndex({ category: 1 }, { name: 'cards_category' });
      await db.collection('studio_cards').createIndex({ contentRating: 1 }, { name: 'cards_rating' });
      await db.collection('studio_cards').createIndex({ updatedAt: -1 }, { name: 'cards_updated' });
      await db.collection('studio_card_history').createIndex({ cardId: 1 }, { name: 'history_card' });
      await db.collection('studio_proposals').createIndex({ updatedAt: -1 }, { name: 'proposals_updated' });
      await db.collection('studio_proposal_items').createIndex({ proposalId: 1 }, { name: 'items_proposal' });
      await db.collection('studio_lab_runs').createIndex({ createdAt: -1 }, { name: 'runs_created' });
      await db.collection('studio_lab_ratings').createIndex({ runId: 1 }, { name: 'ratings_run' });
      await db.collection('studio_publications').createIndex({ createdAt: -1 }, { name: 'pubs_created' });
    },
  },
  {
    id: '003_game_player_session',
    up: async (db) => {
      await db.collection('sessions').createIndex({ playerId: 1 }, { name: 'sessions_player' });
    },
  },
  {
    id: '004_match_history',
    up: async (db) => {
      await db.collection('match_history').createIndex({ roomId: 1, finishedAt: -1 }, { name: 'match_history_room' });
    },
  },
  {
    id: '005_proposal_item_card',
    up: async (db) => {
      await db.collection('studio_proposal_items').createIndex({ cardId: 1 }, { name: 'items_card' });
    },
  },
  {
    id: '006_admin_auth',
    up: async (db) => {
      await db.collection('admin_users').createIndex(
        { usernameNormalized: 1 },
        { unique: true, name: 'admin_users_username_unique' },
      );
      await db.collection('admin_users').createIndex({ disabledAt: 1 }, { name: 'admin_users_disabled' });
      await db.collection('admin_sessions').createIndex(
        { tokenHash: 1 },
        { unique: true, name: 'admin_sessions_token_unique' },
      );
      await db.collection('admin_sessions').createIndex({ userId: 1 }, { name: 'admin_sessions_user' });
      await db.collection('admin_sessions').createIndex({ expiresAt: 1 }, { name: 'admin_sessions_expires' });
      await db.collection('admin_sessions').createIndex({ revokedAt: 1 }, { name: 'admin_sessions_revoked' });
    },
  },
  {
    id: '007_metrics_activity_indexes',
    up: async (db) => {
      // Índices aditivos para las consultas del dashboard de Actividad.
      // No transforman ni migran documentos históricos.
      await db.collection('rooms').createIndex({ createdAt: 1 }, { name: 'rooms_created_at' });
      await db.collection('matches').createIndex({ updatedAt: 1 }, { name: 'matches_updated_at' });
      await db.collection('matches').createIndex({ completedAt: 1 }, { name: 'matches_completed_at' });
      await db.collection('match_history').createIndex({ completedAt: 1 }, { name: 'match_history_completed_at' });
    },
  },
  {
    id: '008_metrics_activity_baseline',
    up: async (db) => {
      // Índices aditivos para filtrar la población por `startedAt` cuando hay
      // baseline de actividad. No modifican documentos ni índices previos.
      await db.collection('matches').createIndex(
        { startedAt: 1, updatedAt: 1 },
        { name: 'matches_started_updated' },
      );
      await db.collection('matches').createIndex(
        { startedAt: 1, completedAt: 1 },
        { name: 'matches_started_completed' },
      );
      await db.collection('match_history').createIndex(
        { startedAt: 1, completedAt: 1 },
        { name: 'match_history_started_completed' },
      );
    },
  },
  {
    id: '009_retention_indexes',
    up: async (db) => {
      // Índices aditivos para el barrido de retención: candidatos por estado y
      // actividad, e historial archivado por fecha de archivado.
      await db.collection('rooms').createIndex({ status: 1, lastActivityAt: 1 }, { name: 'rooms_status_activity' });
      await db.collection('match_history').createIndex({ finishedAt: 1 }, { name: 'match_history_finished' });
    },
  },
  {
    id: '010_question_ratings_indexes',
    up: async (db) => {
      // Cascada y limpieza de valoraciones huérfanas: por matchId y por el id
      // de la partida vigente. Nombres estables para que un despliegue que ya
      // los tenga no cree índices duplicados.
      await db.collection('question_ratings').createIndex({ matchId: 1 }, { name: 'question_ratings_match' });
      await db.collection('matches').createIndex({ 'state.id': 1 }, { name: 'matches_state_id' });
    },
  },
];

async function runIndexMigrations(db: Db): Promise<string[]> {
  const coll = db.collection<{ _id: string; appliedAt: string }>('schema_migrations');
  const applied = new Set(
    (await coll.find({}, { projection: { _id: 1 } }).toArray()).map((d) => d._id),
  );
  const fresh: string[] = [];
  for (const m of INDEX_MIGRATIONS) {
    if (applied.has(m.id)) continue;
    await m.up(db);
    await coll.insertOne({ _id: m.id, appliedAt: new Date().toISOString() });
    fresh.push(m.id);
  }
  return fresh;
}

function redactUri(uri: string): string {
  // Nunca exponer credenciales: user:pass@host -> ***@host
  return uri.replace(/\/\/([^@/\s]+)@/, '//***@');
}

/**
 * Conecta a MongoDB (Atlas o local) y aplica migraciones de índices.
 * No crea bases de datos locales ni respaldos silenciosos: si la URI falla,
 * la promesa se rechaza y el arranque aborta con un error explícito.
 */
export async function connectMongo(uri: string, database: string): Promise<MongoConnection> {
  let client: MongoClient;
  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
    await client.connect();
  } catch (err) {
    throw new Error(`No se pudo conectar a MongoDB (${redactUri(uri)}): ${(err as Error).message}`);
  }
  const db = client.db(database);
  try {
    await db.command({ ping: 1 });
    await runIndexMigrations(db);
  } catch (err) {
    await client.close().catch(() => undefined);
    throw new Error(`MongoDB no disponible o migraciones fallidas (${redactUri(uri)}): ${(err as Error).message}`);
  }
  return {
    client,
    db,
    close: () => client.close(),
    ping: async () => {
      try {
        await db.command({ ping: 1 });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function mongoRedactedUri(uri: string): string {
  return redactUri(uri);
}
