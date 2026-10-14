/**
 * All story text, in Swedish, keyed. Missions refer to these keys and never carry text themselves, so a rename or a
 * rewrite is a change in this file only. The 3x5 font is uppercase, and has no quotes or semicolons.
 */

export type Character = 'MICKE' | 'STEFAN' | 'VIKTOR' | 'ANNA' | 'ERIC';

export interface DialogueLine {
  /** Speaker; undefined = narration. */
  who?: Character;
  /** The line is heard over the phone (name tag gets TEL). */
  phone?: boolean;
  text: string;
}

export interface Choice {
  prompt: string;
  options: { text: string }[];
}

export interface PaperIssue {
  /** Masthead date line. */
  date: string;
  headlines: { title: string; body: string }[];
}

export const DIALOGUE: Record<string, DialogueLine[]> = {
  'demo.arrive': [
    { text: 'Rådhuset. Folk tittar upp mot det tomma tornet.' },
    { who: 'MICKE', text: 'Aj. Det surrar i öronen.' },
    { who: 'STEFAN', phone: true, text: 'Micke? Var är du? Leveranserna brådskar.' },
  ],
  'demo.done': [{ who: 'MICKE', text: 'Okej. Jag tar nästa.' }],
};

export const CHOICES: Record<string, Choice> = {
  'demo.offer': {
    prompt: 'Eric: Tänk dig en stad som aldrig gnisslar. Vill du vara med?',
    options: [{ text: 'Nej tack' }, { text: 'Ja, kanske' }],
  },
};

/** Short objective lines for the HUD. */
export const GOALS: Record<string, string> = {
  'demo.goto': 'Kör till Rådhuset',
};

/** Full-screen text cards (fade to black, text, fade back). */
export const CARDS: Record<string, string> = {
  'demo.card': 'Lägenheten i Haga\n\nTomflaskor. Oöppnad post.',
};

export const PAPERS: Record<string, PaperIssue> = {
  'demo.paper': {
    date: 'FREDAG',
    headlines: [
      { title: 'Gull-Olle spårlöst försvunnen', body: 'Polisen är förbryllad efter stölden från Rådhusets tak.' },
      { title: 'Han vill ta Norrköping till nya höjder', body: 'Eric har köpt budfirman och sägs ha blivit förälskad i staden.' },
    ],
  },
};
