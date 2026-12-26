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

export interface DemoRound {
  id: string;
  question: Question;
  hand: AnswerCard[];
  votingAnswers: { id: string; text: string; isMine: boolean }[];
  result: {
    winningText: string;
    winnerName: string;
    winnerEmoji: string;
    points: number;
    votes: number;
    yourVote: string;
    reactions: string[];
  };
}

export const PLAYERS: Player[] = [
  { id: 'p1', name: 'Tú', emoji: '😎', color: '#FF6B6B', isHost: true, connected: true, ready: true, score: 6, submitted: true, voted: true },
  { id: 'p2', name: 'Lau', emoji: '🌈', color: '#7C5CFF', connected: true, ready: true, score: 9, submitted: true, voted: true },
  { id: 'p3', name: 'Migue', emoji: '🔥', color: '#00C2A8', connected: true, ready: true, score: 3, submitted: false, voted: false },
  { id: 'p4', name: 'Sara', emoji: '🪩', color: '#FFB020', connected: true, ready: true, score: 6, submitted: true, voted: false },
  { id: 'p5', name: 'Rober', emoji: '🤘', color: '#4D9DFF', connected: false, ready: false, score: 0, submitted: false, voted: false },
];

// Demo rounds: complete questions + complete answer cards (no blanks). Rotated on each demo run.
export const DEMO_ROUNDS: DemoRound[] = [
  {
    id: 'd1',
    question: { id: 'dq1', text: '¿Qué llevarías a una cena familiar para arreglarlo todo?', format: 'cards', mode: 'familiar' },
    hand: [
      { id: 'd1a1', text: 'Mi dignidad, que ya iba de salida.' },
      { id: 'd1a2', text: 'Un tupper misterioso del fondo de la nevera.' },
      { id: 'd1a3', text: 'La audacia de alguien que no ha leído el chat.' },
      { id: 'd1a4', text: 'Un abrazo incómodamente largo.' },
      { id: 'd1a5', text: 'El Wi-Fi del vecino y una fe ciega.' },
      { id: 'd1a6', text: 'Una disculpa ensayada delante del espejo.' },
    ],
    votingAnswers: [
      { id: 'd1v1', text: 'Mi dignidad, que ya iba de salida.', isMine: true },
      { id: 'd1v2', text: 'Un tupper misterioso del fondo de la nevera.', isMine: false },
      { id: 'd1v3', text: 'La audacia de alguien que no ha leído el chat.', isMine: false },
      { id: 'd1v4', text: 'Un abrazo incómodamente largo.', isMine: false },
    ],
    result: { winningText: 'Un tupper misterioso del fondo de la nevera.', winnerName: 'Lau', winnerEmoji: '🌈', points: 3, votes: 3, yourVote: 'Lau', reactions: ['JAJAJA', 'CRIMINAL', '¿PERDÓN?'] },
  },
  {
    id: 'd2',
    question: { id: 'dq2', text: '¿Qué explicaría de verdad por qué el grupo de WhatsApp lleva tres días en silencio?', format: 'cards', mode: 'familiar' },
    hand: [
      { id: 'd2a1', text: 'Un audio de 4 minutos que nadie se atreve a abrir.' },
      { id: 'd2a2', text: 'Una encuesta sobre quién limpia que salió mal.' },
      { id: 'd2a3', text: 'Un sticker enviado al grupo equivocado.' },
      { id: 'd2a4', text: 'El primo que responde “jajaja” a un mensaje serio.' },
      { id: 'd2a5', text: 'Una discusión sobre tortillas que se fue de las manos.' },
      { id: 'd2a6', text: 'El miedo colectivo a quedar en persona.' },
    ],
    votingAnswers: [
      { id: 'd2v1', text: 'Un audio de 4 minutos que nadie se atreve a abrir.', isMine: false },
      { id: 'd2v2', text: 'Una encuesta sobre quién limpia que salió mal.', isMine: true },
      { id: 'd2v3', text: 'Un sticker enviado al grupo equivocado.', isMine: false },
      { id: 'd2v4', text: 'El miedo colectivo a quedar en persona.', isMine: false },
    ],
    result: { winningText: 'Un audio de 4 minutos que nadie se atreve a abrir.', winnerName: 'Migue', winnerEmoji: '🔥', points: 3, votes: 2, yourVote: 'Migue', reactions: ['MODO AVIÓN', 'CRIMINAL', 'TAL CUAL'] },
  },
  {
    id: 'd3',
    question: { id: 'dq3', text: '¿Qué harías para sobrevivir a una reunión familiar que se está alargando demasiado?', format: 'cards', mode: 'familiar' },
    hand: [
      { id: 'd3a1', text: 'Fingir que me llama el router de casa.' },
      { id: 'd3a2', text: 'Ofrecerme a fregar para escapar a la cocina.' },
      { id: 'd3a3', text: 'Asentir con cara de documental hasta desaparecer.' },
      { id: 'd3a4', text: 'Preguntar por la receta para desviar la conversación.' },
      { id: 'd3a5', text: 'Decir “vuelvo en un momento” y mudarme.' },
      { id: 'd3a6', text: 'Esconderme detrás de la bandeja de croquetas.' },
    ],
    votingAnswers: [
      { id: 'd3v1', text: 'Fingir que me llama el router de casa.', isMine: false },
      { id: 'd3v2', text: 'Ofrecerme a fregar para escapar a la cocina.', isMine: false },
      { id: 'd3v3', text: 'Asentir con cara de documental hasta desaparecer.', isMine: true },
      { id: 'd3v4', text: 'Esconderme detrás de la bandeja de croquetas.', isMine: false },
    ],
    result: { winningText: 'Esconderme detrás de la bandeja de croquetas.', winnerName: 'Sara', winnerEmoji: '🪩', points: 3, votes: 2, yourVote: 'Sara', reactions: ['JAJAJA', 'GENIO', 'ME REPRESENTA'] },
  },
  {
    id: 'd4',
    question: { id: 'dq4', text: '¿Qué objeto prohibirías en una despedida de soltero para evitar el desastre?', format: 'cards', mode: 'familiar' },
    hand: [
      { id: 'd4a1', text: 'El micrófono de karaoke después de medianoche.' },
      { id: 'd4a2', text: 'El grupo de WhatsApp con la familia dentro.' },
      { id: 'd4a3', text: 'Una bocina portátil con batería infinita.' },
      { id: 'd4a4', text: 'El amigo que dice “yo controlo”.' },
      { id: 'd4a5', text: 'Un megáfono con ideas propias.' },
      { id: 'd4a6', text: 'La tarjeta de crédito del optimista.' },
    ],
    votingAnswers: [
      { id: 'd4v1', text: 'El micrófono de karaoke después de medianoche.', isMine: true },
      { id: 'd4v2', text: 'El grupo de WhatsApp con la familia dentro.', isMine: false },
      { id: 'd4v3', text: 'El amigo que dice “yo controlo”.', isMine: false },
      { id: 'd4v4', text: 'Una bocina portátil con batería infinita.', isMine: false },
    ],
    result: { winningText: 'El amigo que dice “yo controlo”.', winnerName: 'Rober', winnerEmoji: '🤘', points: 3, votes: 3, yourVote: 'Rober', reactions: ['VERDAD', 'CRIMINAL', '¿PERDÓN?'] },
  },
];

export function pickDemoRound(previousId?: string): DemoRound {
  const pool = DEMO_ROUNDS.length > 1 ? DEMO_ROUNDS.filter((r) => r.id !== previousId) : DEMO_ROUNDS;
  return pool[Math.floor(Math.random() * pool.length)]!;
}

// Backwards-compatible named exports used by the prototype UI.
export const QUESTIONS: Question[] = DEMO_ROUNDS.map((r) => r.question);
export const HAND: AnswerCard[] = DEMO_ROUNDS[0]!.hand;
export const VOTING_ANSWERS = DEMO_ROUNDS[0]!.votingAnswers;
export const ROUND_RESULT = DEMO_ROUNDS[0]!.result;

export const MODE_INFO = {
  familiar: { label: 'Familiar', emoji: '🧸', desc: 'Absurdos aptos para la cena con tu tía.', color: '#7CFF6B' },
  adult: { label: 'Adulto +18', emoji: '🔥', desc: 'Humor picante. Solo para mayores.', color: '#FF6B6B' },
  chaos: { label: 'Caos', emoji: '🌀', desc: 'Reglas raras, risas peores.', color: '#B388FF' },
} as const;
