// Mock data for visual prototype only. No backend / no real multiplayer.

export type GameMode = 'familiar' | 'adult' | 'chaos';
export type Screen = 'home' | 'design-lab' | 'create' | 'lobby' | 'round' | 'voting' | 'results';

export interface Player {
  id: string;
  name: string;
  emoji: string;
  color: string;
  isHost?: boolean;
  connected: boolean;
  ready?: boolean;
  score: number;
  submitted?: boolean;
  voted?: boolean;
}

export interface AnswerCard {
  id: string;
  text: string;
  tone?: 'normal' | 'spicy' | 'chaos';
}

export interface Question {
  id: string;
  text: string;
  format: 'cards' | 'free_text' | 'hybrid';
  mode: GameMode;
}

export const PLAYERS: Player[] = [
  { id: 'p1', name: 'Tú', emoji: '😎', color: '#FF6B6B', isHost: true, connected: true, ready: true, score: 6, submitted: true, voted: true },
  { id: 'p2', name: 'Lau', emoji: '🌈', color: '#7C5CFF', connected: true, ready: true, score: 9, submitted: true, voted: true },
  { id: 'p3', name: 'Migue', emoji: '🔥', color: '#00C2A8', connected: true, ready: true, score: 3, submitted: false, voted: false },
  { id: 'p4', name: 'Sara', emoji: '🪩', color: '#FFB020', connected: true, ready: true, score: 6, submitted: true, voted: false },
  { id: 'p5', name: 'Rober', emoji: '🤘', color: '#4D9DFF', connected: false, ready: false, score: 0, submitted: false, voted: false },
];

export const HAND: AnswerCard[] = [
  { id: 'a1', text: 'Mi dignidad, que ya iba de salida.' },
  { id: 'a2', text: 'Un tupper misterioso del fondo de la nevera.' },
  { id: 'a3', text: 'La audacia de alguien que no ha leído el chat.' },
  { id: 'a4', text: 'Un abrazo incómodamente largo.' },
  { id: 'a5', text: 'El Wi-Fi del vecino y una fe ciega.' },
  { id: 'a6', text: 'Una decisión tomada a las 3:00 AM.' },
];

export const QUESTIONS: Question[] = [
  { id: 'q1', text: '¿Qué llevó ____ a la cena familiar para arreglarlo todo?', format: 'cards', mode: 'familiar' },
  { id: 'q2', text: 'El verdadero motivo por el que el grupo de WhatsApp lleva 3 días en silencio es ____.', format: 'cards', mode: 'familiar' },
  { id: 'q3', text: 'En modo Caos, la única forma de sobrevivir a esta ronda es ____.', format: 'hybrid', mode: 'chaos' },
];

export const VOTING_ANSWERS = [
  { id: 'v1', text: 'Mi dignidad, que ya iba de salida.', isMine: true },
  { id: 'v2', text: 'Un tupper misterioso del fondo de la nevera.', isMine: false },
  { id: 'v3', text: 'La audacia de alguien que no ha leído el chat.', isMine: false },
  { id: 'v4', text: 'Un abrazo incómodamente largo.', isMine: false },
];

export const ROUND_RESULT = {
  winningText: 'Un tupper misterioso del fondo de la nevera.',
  winnerName: 'Lau',
  winnerEmoji: '🌈',
  points: 3,
  votes: 3,
  yourVote: 'Lau',
  reactions: ['JAJAJA', 'CRIMINAL', '¿PERDÓN?'],
};

export const MODE_INFO = {
  familiar: { label: 'Familiar', emoji: '🧸', desc: 'Absurdos aptos para la cena con tu tía.', color: '#7CFF6B' },
  adult: { label: 'Adulto +18', emoji: '🔥', desc: 'Humor picante. Solo para mayores.', color: '#FF6B6B' },
  chaos: { label: 'Caos', emoji: '🌀', desc: 'Reglas raras, risas peores.', color: '#B388FF' },
} as const;
