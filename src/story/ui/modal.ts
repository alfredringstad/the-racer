/** Something on screen that takes the confirm / up / down keys until it is finished (dialogue, card, newspaper). */
export interface Modal {
  confirm(): void;
  move(dir: -1 | 1): void;
  /** Removes whatever it put on screen, without finishing (a restart or a jump while it was open). */
  dispose?(): void;
}
