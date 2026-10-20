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

/** Frames of the `story-icons` sheet: the little pictures beside a notice's title. */
export const ICON = { ball: 0, tram: 1, bike: 2, bottle: 3, star: 4, plate: 5, sun: 6, cone: 7, megaphone: 8, eric: 9 } as const;

/** A short item on the front page: a title (with a little picture beside it) over a few lines. */
export interface Notice {
  title: string;
  body: string;
  icon?: number;
  /** Drawn in a frame, like an advertisement. */
  boxed?: boolean;
}

/** A list on a clipboard: the day's delivery order, with the driver's name at the top. */
export interface OrderList {
  title: string;
  /** The label and the name in the driver line: FÖRARE: MICKE. */
  driverLabel: string;
  driver: string;
  rows: string[];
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
  /** Two more notices along the foot of the middle column. */
  bottom?: Notice[];
  /** A little crossword at the foot of the left column. */
  crossword?: boolean;
}

export const DIALOGUE: Record<string, DialogueLine[]> = {
  // 1. Vardagen: waking up in the Kaktusplanteringen.
  'ch1.ouch': [
    { who: 'MICKE', text: 'Aj!' },
    { text: 'Det bultar i pannan. Kaktustaggar över hela kroppen. Ett starkt surr i öronen som sakta klingar av.' },
    { who: 'MICKE', text: 'Var är jag? Vem är jag?' },
  ],
  // He gets into the van and finds the list of deliveries with his name at the top: from here on the name tag says MICKE.
  'ch1.name': [{ text: 'Förare: Micke. Det måste vara hans namn.', setFlag: 'knows.name' }],
  // The dog owner, to the dog (Bosse) who is barking at the man in the flower bed.
  'ch1.owner1': [{ who: 'HUNDÄGAREN', text: 'Vad är det du skäller på, Bosse?' }],
  'ch1.owner2': [{ who: 'HUNDÄGAREN', text: 'Nämen, usch! Håll dig borta från honom!' }],
  // Driving past the cordon at the Rådhuset: the paper was about the theft last night.
  'ch1.police': [{ who: 'MICKE', text: 'Polisen letar spår efter stölden i natt. Det var ju det som stod i tidningen.' }],
  // The phone is a new one with no name on the screen. The pocket holds only the car key.
  'ch1.call': [
    { who: 'MICKE', text: 'Hallå? Vem är det?' },
    { who: 'STEFAN', phone: true, text: 'Där är du ju. Det är jag, Stefan. Fick det här numret av chefen, du svarar ju inte på din mobil.' },
    { text: 'Han trevar i fickorna. Det finns bara en bilnyckel. Ingen plånbok, ingen mobil.' },
    { who: 'STEFAN', phone: true, text: 'Du är sen, du måste få ut dina leveranser nu. Skynda dig!' },
    { who: 'MICKE', text: 'Jag... jag är på väg.' },
  ],
};

export const CHOICES: Record<string, Choice> = {
};

/** Short objective lines for the HUD. */
export const GOALS: Record<string, string> = {
  'ch1.d1': 'Leverans 1: Stadsbiblioteket',
  'ch1.d2': 'Leverans 2: Kanelsnurran',
  'ch1.d3': 'Leverans 3: Strykjärnet',
  'ch1.d4': 'Leverans 4: Byggbjörnen',
  'ch1.d5': 'Leverans 5: Tidningshuset',
};

/** Full-screen text cards (fade to black, text, fade back). */
export const CARDS: Record<string, string> = {
  'run.late': 'För sent!\nKunden hann gå. Försök igen.',
  'run.wrecked': 'Bilen är körd i botten!\nDu får börja om från början.',
};

export const ORDERS: Record<string, OrderList> = {
  'ch1.orders': {
    title: 'Körorder fredag',
    driverLabel: 'Förare',
    driver: 'Micke',
    rows: ['Stadsbiblioteket: 1 paket', 'Kanelsnurran: 1 paket', 'Strykjärnet: 2 paket', 'Byggbjörnen: 1 paket', 'Tidningshuset: 1 kuvert'],
  },
};

export const PAPERS: Record<string, PaperIssue> = {
  'ch1.paper': {
    date: 'FREDAG',
    weather: 'SOLIGT, 14 GRADER',
    headlines: [
      {
        title: 'Gull-Olle spårlöst försvunnen',
        body: 'Polisen är förbryllad efter att statyn under natten lyftes från Rådhusets tak. Ingen har sett något och inga spår har hittats. En granne berättar att det surrade konstigt över torget i natt. Gull-Olle har tronat över staden i generationer, och Norrköpingsborna är chockade. Allmänheten uppmanas höra av sig till polisen.',
        picture: 'story-gullolle',
        caption: 'Gull-Olle saknas.',
      },
    ],
    left: [
      { title: 'Parken', body: 'Hemmamatch på lördag. Biljetter finns kvar.', icon: ICON.ball },
      { title: 'Spårvagn', body: 'Mindre förseningar på linje 3 vid resecentrum.', icon: ICON.tram },
      { title: 'Kulturnatten', body: 'Programmet är klart. Hela staden bjuds in.', icon: ICON.star },
    ],
    right: [
      // Eric's own place on the page: a framed feature at the top of the right column. Careful with what it says (no nickname, no mention of the firm).
      {
        title: 'Han vill ta Norrköping till nya höjder',
        body: 'Entreprenören och teknikfantasten Eric investerar i Norrköping och har stora visioner för staden. Läs mer om hans drömmar på sida 3.',
        icon: ICON.eric,
        boxed: true,
      },
      { title: 'Pant', body: 'Returpunkten på Söder har öppet till kl 18.', icon: ICON.bottle },
    ],
    bottom: [
      { title: 'Trafik', body: 'Vägarbeten längs Promenaderna från måndag. Räkna med omvägar och räkna med köer.', icon: ICON.cone },
      { title: 'Vädret', body: 'Fre: sol, 14, 3 m/s\nLör: moln, 12, 5 m/s\nSön: regn, 9, 8 m/s', icon: ICON.sun },
    ],
    crossword: true,
  },
};
