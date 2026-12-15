/**
 * Configuración del CLI. Parsing manual sin dependencias.
 *
 * Ejemplo:
 *   npm run playtest:bots -- --room ABCDEF --bots 5 --profiles random,chaos,troll,conservative,varied --seed 42
 */
import { PROFILES, isProfileName, type ProfileName } from './personalities.js';

export const MAX_PLAYERS = 10;
/** Máximo de bots asumido dejando un hueco para el humano que dirige el playtest. */
export const MAX_BOTS = MAX_PLAYERS - 1;
export const DEFAULT_PROFILES: ProfileName[] = ['random', 'chaos', 'troll', 'conservative', 'varied'];
export const DEFAULT_URL = 'ws://localhost:3002/ws';
export const DEFAULT_ALIAS_PREFIX = 'Bot';

export interface BotsConfig {
  roomCode: string;
  botCount: number;
  profiles: ProfileName[];
  seed: number;
  url: string;
  aliasPrefix: string;
  adultAccepted: boolean;
  /** Los bots se quedan en sala al terminar (para probar revanchas manuales). */
  stay: boolean;
}

export function usage(): string {
  return `Uso:
  npm run playtest:bots -- --room CODIGO [--bots N] [--profiles p1,p2,...] [--seed N]
                            [--url WS_URL] [--alias-prefix PREFIJO] [--adult]

Opciones:
  --room CODIGO        Código de la sala existente (obligatorio).
  --bots N             Número de bots 1-${MAX_BOTS} (por defecto 4).
  --profiles LISTA     Perfiles separados por comas; se reparten en ciclo
                       (por defecto: ${DEFAULT_PROFILES.join(',')}).
                       Disponibles: ${PROFILES.join(', ')}.
  --seed N             Semilla para reproducir la partida (por defecto: aleatoria).
  --url WS_URL         URL del WebSocket (por defecto ${DEFAULT_URL}).
  --alias-prefix P     Prefijo de alias (por defecto "${DEFAULT_ALIAS_PREFIX}"; alias: P-1, P-2, …).
  --adult              Los bots aceptan el aviso +18 (solo salas Adulto, solo adultos).
  --stay               Al terminar, los bots se quedan en sala en vez de salir
                       (útil para probar la revancha desde el navegador; Ctrl+C para salir).

Notas:
  - La sala debe existir y estar en espera; la empieza el humano desde el navegador.
  - Si la sala se llena, los bots restantes no entran y se informa.
  - Nunca se imprimen tokens de sesión.`;
}

function intOption(raw: string | undefined, name: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`--${name} debe ser un entero (recibido: ${raw ?? 'vacío'})`);
  return n;
}

/** Parsea argv (sin el binario ni el script). Lanza Error con mensaje usable. */
export function parseArgs(argv: string[]): BotsConfig {
  const get = (name: string): string | undefined => {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i] as string;
      if (a === `--${name}`) return argv[i + 1] as string | undefined;
      if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
    }
    return undefined;
  };
  const has = (name: string): boolean => argv.includes(`--${name}`);

  if (has('help') || has('h')) throw new Error('__help__');

  const roomRaw = get('room');
  if (!roomRaw || roomRaw.trim() === '') throw new Error('falta --room CODIGO (la sala debe existir; créala desde el navegador)');
  const roomCode = roomRaw.trim().toUpperCase();

  const botCount = get('bots') !== undefined ? intOption(get('bots'), 'bots') : 4;
  if (botCount < 1 || botCount > MAX_BOTS) {
    throw new Error(`--bots debe estar entre 1 y ${MAX_BOTS} (máximo de sala: ${MAX_PLAYERS} jugadores incluyéndote a ti)`);
  }

  const profilesRaw = get('profiles');
  const rawProfiles: string[] = profilesRaw !== undefined
    ? profilesRaw.split(',').map((p) => p.trim().toLowerCase())
    : [...DEFAULT_PROFILES];
  if (rawProfiles.length === 0 || rawProfiles.some((p) => p === '')) throw new Error('--profiles no puede estar vacío');
  for (const p of rawProfiles) {
    if (!isProfileName(p)) throw new Error(`perfil desconocido: "${p}" (disponibles: ${PROFILES.join(', ')})`);
  }
  const profiles: ProfileName[] = rawProfiles.filter(isProfileName);

  const seed = get('seed') !== undefined ? intOption(get('seed'), 'seed') : Math.floor(Math.random() * 2 ** 31);
  const url = get('url') ?? process.env['PARTY_WS_URL'] ?? DEFAULT_URL;
  if (!/^wss?:\/\//.test(url)) throw new Error(`--url debe ser ws:// o wss:// (recibido: ${url})`);
  const aliasPrefix = (get('alias-prefix') ?? DEFAULT_ALIAS_PREFIX).trim() || DEFAULT_ALIAS_PREFIX;

  return { roomCode, botCount, profiles, seed, url, aliasPrefix, adultAccepted: has('adult'), stay: has('stay') };
}

/** Reparte perfiles en ciclo: con menos perfiles que bots, se repiten en orden. */
export function assignProfiles(count: number, profiles: ProfileName[]): ProfileName[] {
  const out: ProfileName[] = [];
  for (let i = 0; i < count; i++) out.push(profiles[i % profiles.length] as ProfileName);
  return out;
}
