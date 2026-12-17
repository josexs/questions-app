import type { Db } from 'mongodb';

/** Documento único de configuración de métricas. `_id` fijo = singleton. */
export interface MetricsSettingsDoc {
  _id: 'activity';
  /** Inicio de la medición de actividad. `null` = sin baseline (histórico completo). */
  activityBaselineAt: string | null;
  updatedAt: string;
  /** ID del owner que hizo el último cambio; `null` para token legado sin usuario. */
  updatedBy: string | null;
}

/** Información pública del baseline de actividad. */
export interface ActivityBaselineSettings {
  baselineAt: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface SetActivityBaselineInput {
  baselineAt: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

const ACTIVITY_SETTINGS_ID = 'activity' as const;

export class MongoMetricsSettingsStore {
  constructor(private db: Db) {}

  private collection() {
    return this.db.collection<MetricsSettingsDoc>('metrics_settings');
  }

  /**
   * Lee el baseline. Si el documento no existe devuelve valores nulos sin
   * crear nada. Los errores de MongoDB se propagan sin convertirlos en `null`.
   */
  async getActivitySettings(): Promise<ActivityBaselineSettings> {
    const doc = await this.collection().findOne({ _id: ACTIVITY_SETTINGS_ID });
    if (!doc) return { baselineAt: null, updatedAt: null, updatedBy: null };
    return {
      baselineAt: doc.activityBaselineAt,
      updatedAt: doc.updatedAt,
      updatedBy: doc.updatedBy,
    };
  }

  /**
   * Establece o limpia el baseline con una única operación atómica.
   * Al limpiar (`baselineAt: null`) se conservan `updatedAt`/`updatedBy`
   * con los valores de la operación de limpieza para auditoría.
   */
  async setActivityBaseline(input: SetActivityBaselineInput): Promise<ActivityBaselineSettings> {
    const doc = await this.collection().findOneAndUpdate(
      { _id: ACTIVITY_SETTINGS_ID },
      {
        $set: {
          activityBaselineAt: input.baselineAt,
          updatedAt: input.updatedAt,
          updatedBy: input.updatedBy,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!doc) {
      throw new Error('No se pudo persistir la configuración de actividad.');
    }
    return {
      baselineAt: doc.activityBaselineAt,
      updatedAt: doc.updatedAt,
      updatedBy: doc.updatedBy,
    };
  }
}
