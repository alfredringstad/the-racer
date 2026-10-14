/** Something on screen that takes the confirm / up / down keys until it is finished (dialogue, card, newspaper). */
export interface Modal {
  confirm(): void;
  move(dir: -1 | 1): void;
}
