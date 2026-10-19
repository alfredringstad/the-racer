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
  // 1. Vardagen: waking up in the Kaktusplanteringen.
  'ch1.ouch': [
    { who: 'MICKE', text: 'Aj.' },
    { text: 'En bula i pannan. Ett surr i öronen som sakta klingar av.' },
  ],
  'ch1.call': [
    { who: 'STEFAN', phone: true, text: 'Micke! Äntligen. Chefen gav mig det här numret.' },
    { who: 'STEFAN', phone: true, text: 'Du är sen. Leveranserna ligger på kö, och han vill ha dem ute nu.' },
    { who: 'MICKE', text: 'Jag... ja. Jag är på väg.' },
    { who: 'STEFAN', phone: true, text: 'Bilen står väl vid parken? Paketen ligger i den. Första är Rådhuset. Kör!' },
  ],
  'ch1.phone': [
    { text: 'En telefon han inte känner igen. I fickan finns bara en bilnyckel.' },
  ],
  'ch1.van': [
    { text: 'En slarvigt parkerad budbil med trasig baklykta blinkar till.' },
  ],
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
  'ch1.first': 'Första leveransen: Rådhuset',
  'demo.goto': 'Kör till Rådhuset',
};

/** Full-screen text cards (fade to black, text, fade back). */
export const CARDS: Record<string, string> = {
  'ch1.title': '1. VARDAGEN\n\nFREDAG',
  'demo.card': 'Lägenheten i Haga\n\nTomflaskor. Oöppnad post.',
};

export const PAPERS: Record<string, PaperIssue> = {
  'ch1.paper': {
    date: 'FREDAG',
    headlines: [
      { title: 'Gull-Olle spårlöst försvunnen', body: 'Polisen är förbryllad. Statyn lyftes från Rådhusets tak under natten.' },
      { title: 'Han vill ta Norrköping till nya höjder', body: 'Teknikvisionären Eric har köpt budfirman och sägs ha blivit förälskad i staden.' },
    ],
  },
  'demo.paper': {
    date: 'FREDAG',
    headlines: [
      { title: 'Gull-Olle spårlöst försvunnen', body: 'Polisen är förbryllad efter stölden från Rådhusets tak.' },
      { title: 'Han vill ta Norrköping till nya höjder', body: 'Eric har köpt budfirman och sägs ha blivit förälskad i staden.' },
    ],
  },
};
