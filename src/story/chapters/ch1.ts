import type { Mission } from '../missions';

/**
 * Chapter 1, Vardagen (Friday). So far only the opening: Micke wakes face down in the Kaktusplanteringen with a bump on his head and a
 * ringing in his ears, reads the paper, takes a call from Stefan, and finds the van. Deliveries, the door, Broadway and the flat come next.
 */
export const CH1: Mission[] = [
  {
    id: 'ch1.wake',
    chapter: 1,
    start: { place: 'kaktus-van', heading: 35 },
    checkpoints: [0, 41], // the cutscene is replayed from its start; once the van is free, a restart picks up at the first delivery
    steps: [
      // Black screen, then the world fades in close up on a man lying in the flower bed. A dog is barking at him.
      { t: 'fade', dir: 'out', ms: 1 },
      { t: 'crowd', level: 'quiet' },
      { t: 'npc', id: 'MICKE', place: 'kaktusplanteringen', pose: 'prone' },
      { t: 'extra', id: 'owner', kind: 'adult', variant: 5, place: 'kaktus-agare', face: 'left' },
      { t: 'extra', id: 'dog', kind: 'dog', variant: 0, place: 'kaktus-hund', face: 'left', leash: 'owner' },
      { t: 'prop', id: 'paper', place: 'kaktus-tidning' },
      { t: 'focus', place: 'kaktusplanteringen', ms: 0 },
      { t: 'zoom', to: 3, ms: 0 },
      { t: 'fade', dir: 'in', ms: 2600 },
      { t: 'wait', seconds: 0.8 },
      { t: 'bark', id: 'dog', times: 2 },
      { t: 'wait', seconds: 1.0 },
      { t: 'shout', id: 'owner', key: 'ch1.owner1' },
      { t: 'wait', seconds: 2.0 },
      { t: 'bark', id: 'dog', times: 1 },
      { t: 'wait', seconds: 0.7 },
      // The owner spots the man in the flower bed, wants nothing to do with him, and pulls the dog back.
      { t: 'shout', id: 'owner', key: 'ch1.owner2' },
      { t: 'walk', id: 'dog', to: 'kaktus-agare', ms: 900, run: true },
      { t: 'wait', seconds: 1.4 },
      // They hurry off, not wanting to deal with a man sleeping it off in a flower bed, as the camera pulls back.
      { t: 'walk', id: 'owner', to: 'kaktus-bort', ms: 6500, run: true, wait: false },
      { t: 'walk', id: 'dog', to: 'kaktus-bort-hund', ms: 6500, run: true, wait: false },
      { t: 'zoom', to: 1, ms: 2800 },
      { t: 'bars', on: true },
      { t: 'sound', name: 'buzz' },
      { t: 'say', key: 'ch1.ouch' },
      // He gets up, takes a few steps and trips over a newspaper on the lawn.
      { t: 'npc', id: 'MICKE', pose: 'stand' },
      { t: 'wait', seconds: 0.4 },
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
      { t: 'follow' },
      { t: 'bars', on: false },
      { t: 'crowd', level: 'normal' },
      // Placeholder until the deliveries exist.
      { t: 'goTo', place: 'radhuset', goal: 'ch1.first' },
      { t: 'effect', effect: { flags: ['ch1.opening.done'] } },
    ],
  },
];
