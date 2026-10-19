/**
 * All story text, in Swedish, keyed. Missions refer to these keys and never carry text themselves, so a rename or a
 * rewrite is a change in this file only. The 3x5 font is uppercase, and has no quotes or semicolons.
 */

export type Character = 'MICKE' | 'STEFAN' | 'VIKTOR' | 'ANNA' | 'ERIC';
/** Who can speak: the named characters and the anonymous people who say a line or two. */
export type Speaker = Character | 'HUNDÄGAREN';

/** What the name tag says over Micke's lines until he learns his name (flag `knows.name`). */
export const UNKNOWN_NAME = 'OKÄND MAN I GULT';

export interface DialogueLine {
  /** Speaker; undefined = narration. */
  who?: Speaker;
  /** The line is heard over the phone (name tag gets TEL). */
  phone?: boolean;
  /** A story flag set when this line is shown (an insight: later lines can depend on it). */
  setFlag?: string;
  text: string;
}

export interface Choice {
  prompt: string;
  options: { text: string }[];
}

/** A short item in a side column of the paper. */
export interface Notice {
  title: string;
  body: string;
}

export interface PaperIssue {
  /** Masthead date line. */
  date: string;
  /** Shown on the right of the date line. */
  weather?: string;
  /** The first headline may carry a picture (a texture key) with a caption. */
  headlines: { title: string; body: string; picture?: string; caption?: string }[];
  /** Small notices in the columns on each side of the front page. */
  left?: Notice[];
  right?: Notice[];
}

export const DIALOGUE: Record<string, DialogueLine[]> = {
  // 1. Vardagen: waking up in the Kaktusplanteringen.
  'ch1.ouch': [
    { who: 'MICKE', text: 'Aj!' },
    { text: 'Det bultar i pannan. Kaktustaggar över hela kroppen. Ett starkt surr i öronen som sakta klingar av.' },
    { who: 'MICKE', text: 'Var är jag? Vem är jag?' },
  ],
  // The dog owner, to the dog (Bosse) who is barking at the man in the flower bed.
  'ch1.owner1': [{ who: 'HUNDÄGAREN', text: 'Vad är det du skäller på, Bosse?' }],
  'ch1.owner2': [{ who: 'HUNDÄGAREN', text: 'Nämen, usch! Håll dig borta från honom!' }],
  // The phone is a new one with no name on the screen. The pocket holds only the car key.
  'ch1.call': [
    { who: 'MICKE', text: 'Hallå? Vem är det?' },
    { who: 'STEFAN', phone: true, text: 'Där är du ju, Micke. Det är jag, Stefan. Fick det här numret av chefen, du svarar ju inte på din mobil.' },
    // The name sinks in: from here on the name tag says MICKE.
    { text: 'Micke. Det är hans namn.', setFlag: 'knows.name' },
    { text: 'Han trevar i fickorna. Det finns bara en bilnyckel. Ingen plånbok, ingen mobil.' },
    { who: 'STEFAN', phone: true, text: 'Du är sen, du måste få ut dina leveranser nu. Skynda dig!' },
    { who: 'MICKE', text: 'Jag... jag är på väg.' },
  ],
  // The Phase 1 test mission.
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
  'demo.card': 'Lägenheten i Haga\n\nTomflaskor. Oöppnad post.',
};

export const PAPERS: Record<string, PaperIssue> = {
  'ch1.paper': {
    date: 'FREDAG',
    weather: 'SOLIGT, 14 GRADER',
    headlines: [
      {
        title: 'Gull-Olle spårlöst försvunnen',
        body: 'Polisen är förbryllad efter att statyn under natten lyftes från Rådhusets tak. Ingen har sett något och inga spår har hittats. Allmänheten uppmanas höra av sig.',
        picture: 'story-gullolle',
        caption: 'Gull-Olle saknas.',
      },
      {
        title: 'Han vill ta Norrköping till nya höjder',
        body: 'Teknikvisionären Eric, kallad Profeten av dem som känner honom, har köpt budfirman och sägs ha blivit förälskad i staden. Han lovar en ny framtid.',
      },
    ],
    left: [
      { title: 'Parken', body: 'Hemmamatch på lördag. Biljetter finns kvar.' },
      { title: 'Spårvagn', body: 'Mindre förseningar på linje 3 vid resecentrum.' },
      { title: 'Hittat', body: 'Cykel hittad vid Strömmen. Ring polisen.' },
    ],
    right: [
      { title: 'Pant', body: 'Returpunkten på Söder har öppet till kl 18.' },
      { title: 'Kulturnatten', body: 'Programmet är klart. Hela staden bjuds in.' },
      { title: 'Skolmat', body: 'Måndag: fiskgratäng. Tisdag: köttbullar.' },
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
