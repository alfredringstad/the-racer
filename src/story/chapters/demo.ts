import type { Mission } from '../missions';

/** Phase 1 test mission: exercises goal, dialogue, cutscene helpers, card, newspaper, choice and effects. Replaced by chapter 1 in Phase 2. */
export const DEMO: Mission[] = [
  {
    id: 'demo',
    chapter: 0,
    steps: [
      { t: 'paper', key: 'demo.paper' },
      { t: 'goTo', place: 'radhuset', goal: 'demo.goto' },
      { t: 'bars', on: true },
      { t: 'look', place: 'radhuset', hold: 1.2 },
      { t: 'say', key: 'demo.arrive' },
      { t: 'bars', on: false },
      { t: 'card', key: 'demo.card' },
      { t: 'choose', key: 'demo.offer', effects: [{ flags: ['demo.no'], money: 50, memories: ['demo.buzz'] }, { flags: ['demo.yes'], trust: { drivers: 5 } }] },
      { t: 'say', key: 'demo.done', if: 'demo.no' },
      { t: 'effect', effect: { flags: ['demo.done'], day: { day: 5, time: 'day' } } },
    ],
  },
];
