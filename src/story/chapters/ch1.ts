import type { Mission, Step } from '../missions';

/**
 * Chapter 1, Vardagen (Friday). So far only the opening: Micke wakes face down in the Kaktusplanteringen with a bump on his head and a
 * ringing in his ears, reads the paper, takes a call from Stefan, and finds the van. Deliveries, the door, Broadway and the flat come next.
 */
const POLICE = { id: 'radhuset-police', key: 'ch1.police' };
const LEGS: Step[] = [
  // The library first (south), then back north: the cordon is passed on the way there or at the fourth stop, whichever comes first.
  { t: 'goTo', place: 'stadsbiblioteket', goal: 'ch1.d1', seconds: 90, see: POLICE },
  { t: 'goTo', place: 'kanelsnurran', goal: 'ch1.d2', seconds: 70 },
  { t: 'goTo', place: 'strykjarnet', goal: 'ch1.d3', seconds: 80 },
  { t: 'goTo', place: 'byggbjornen', goal: 'ch1.d4', seconds: 80, see: POLICE },
  { t: 'goTo', place: 'tidningshuset', goal: 'ch1.d5', seconds: 80 },
];

export const CH1: Mission[] = [
  {
    id: 'ch1.wake',
    chapter: 1,
    start: { place: 'kaktus-van', heading: 35 },
    checkpoints: [0, 46, 49, 52, 55, 58], // the cutscene is replayed from its start; after it, a restart picks up at the start of the leg it was on
    steps: [
      // Black screen, then the world fades in on a person walking a dog across the lawn. Micke is lying in the flower bed just out of frame.
      { t: 'fade', dir: 'out', ms: 1 },
      { t: 'effect', effect: { unflags: ['knows.name'] } }, // he does not know his name until Stefan says it on the phone
      { t: 'crowd', level: 'quiet' },
      { t: 'npc', id: 'MICKE', place: 'kaktusplanteringen', pose: 'prone' },
      { t: 'extra', id: 'owner', kind: 'adult', variant: 5, place: 'kaktus-agare-start', face: 'left' },
      { t: 'extra', id: 'dog', kind: 'dog', variant: 0, place: 'kaktus-hund-start', face: 'left', leash: 'owner' },
      { t: 'prop', id: 'paper', place: 'kaktus-tidning' },
      { t: 'focus', place: 'kaktus-agare-start', ms: 0, zoom: 2 },
      { t: 'track', id: 'owner' }, // the camera walks along with the dog owner
      { t: 'walk', id: 'owner', to: 'kaktus-agare', ms: 5200, wait: false },
      { t: 'walk', id: 'dog', to: 'kaktus-hund', ms: 5200, wait: false },
      { t: 'fade', dir: 'in', ms: 2600 },
      { t: 'wait', seconds: 2.6 },
      // The dog has noticed the man in the flower bed and barks at him.
      { t: 'bark', id: 'dog', times: 2 },
      { t: 'wait', seconds: 1.0 },
      { t: 'say', key: 'ch1.owner1' },
      { t: 'bark', id: 'dog', times: 1 },
      { t: 'wait', seconds: 0.8 },
      // The owner sees what the dog is barking at, wants nothing to do with him, and pulls the dog back.
      { t: 'say', key: 'ch1.owner2' },
      { t: 'walk', id: 'dog', to: 'kaktus-agare', ms: 900, run: true },
      { t: 'wait', seconds: 0.2 },
      // They hurry off while the camera moves in on the man in the bed. He stirs and gets up.
      { t: 'walk', id: 'owner', to: 'kaktus-bort', ms: 6500, run: true, wait: false },
      { t: 'walk', id: 'dog', to: 'kaktus-bort-hund', ms: 6500, run: true, wait: false },
      { t: 'focus', npc: 'MICKE', ms: 1600, zoom: 3 },
      { t: 'wait', seconds: 0.6 },
      { t: 'npc', id: 'MICKE', pose: 'stand' },
      { t: 'sound', name: 'buzz' },
      { t: 'say', key: 'ch1.ouch' },
      // The camera pulls back and the letterbox comes down as he goes for the paper.
      { t: 'zoom', to: 1, ms: 2400 },
      { t: 'bars', on: true },
      // He takes a few steps and trips over a newspaper on the lawn.
      { t: 'walk', id: 'MICKE', to: 'kaktus-tidning', ms: 1800 },
      { t: 'npc', id: 'MICKE', pose: 'stumble' },
      { t: 'prop', id: 'paper', remove: true },
      { t: 'paper', key: 'ch1.paper' },
      { t: 'wait', seconds: 0.8 },
      // The phone in his pocket rings: no name, a new number.
      { t: 'call', who: 'UNKNOWN', key: 'ch1.call' },
      { t: 'effect', effect: { flags: ['clue.buzz', 'clue.number', 'clue.pocket'] } },
      // He presses the key: the lights of the yellow van blink. He runs over and gets in.
      { t: 'focus', place: 'kaktus-van', ms: 900 },
      { t: 'flashVan' },
      { t: 'walk', id: 'MICKE', to: 'kaktus-van', ms: 1400, run: true },
      { t: 'npc', id: 'MICKE', remove: true },
      // In the van there is a list of the day's deliveries on the seat, with the driver's name at the top: Micke.
      { t: 'orders', key: 'ch1.orders' },
      { t: 'say', key: 'ch1.name' },
      { t: 'follow' },
      { t: 'bars', on: false },
      { t: 'crowd', level: 'normal' },
      // The five deliveries, north to south and back up. The Rådhuset is behind a police cordon for the rest of the day; each leg switches it on
      // again (it does nothing when it already is), so a reload at any leg still finds it.
      // After each leg the list opens with that stop ticked off and the next one marked; the next clock starts when it is closed.
      ...LEGS.flatMap((leg, i) => [{ t: 'dress', id: 'radhuset-police', on: true } as const, leg, { t: 'orders', key: 'ch1.orders', checked: i + 1, delivered: true } as const]),
      { t: 'effect', effect: { flags: ['ch1.deliveries.done'] } },
    ],
  },
];
