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
    checkpoints: [0, 25], // the cutscene is replayed from its start; once the van is free, a restart picks up at the first delivery
    steps: [
      // Black screen, then the world fades in on a man lying in the flower bed, close up. Only one person with a dog is about.
      { t: 'fade', dir: 'out', ms: 1 },
      { t: 'crowd', level: 'quiet', dogWalker: 'kaktus-hundrastare' },
      { t: 'npc', id: 'MICKE', place: 'kaktusplanteringen', pose: 'prone' },
      { t: 'focus', place: 'kaktusplanteringen', ms: 0 },
      { t: 'zoom', to: 3, ms: 0 },
      { t: 'sound', name: 'buzz' },
      { t: 'fade', dir: 'in', ms: 2600 },
      { t: 'wait', seconds: 1.8 },
      // Then the camera pulls back to show the park, and the letterbox comes down.
      { t: 'zoom', to: 1, ms: 2800 },
      { t: 'bars', on: true },
      { t: 'wait', seconds: 0.6 },
      { t: 'say', key: 'ch1.ouch' },
      { t: 'npc', id: 'MICKE', pose: 'stand' },
      { t: 'wait', seconds: 0.4 },
      // The paper on the ground, then the call on a phone he does not recognise.
      { t: 'paper', key: 'ch1.paper' },
      { t: 'call', who: 'STEFAN', key: 'ch1.call' },
      { t: 'say', key: 'ch1.phone' },
      { t: 'effect', effect: { flags: ['clue.buzz', 'clue.number'] } },
      { t: 'focus', place: 'kaktus-van', ms: 900 },
      { t: 'flashVan' },
      { t: 'say', key: 'ch1.van' },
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
