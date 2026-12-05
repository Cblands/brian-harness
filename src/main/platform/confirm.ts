import { CANCELLED } from '@shared/confirm';

/**
 * A question only the main process asks, in a dialog of its own. The window's page cannot answer it,
 * draw over it or skip it, which is the point: a call from the page says what the page wants, and
 * this is where the person at the keyboard says yes.
 */
export interface Confirmation {
  /** The question, in one line. */
  message: string;
  /** What will happen, in full. Built in the main process from stored state, never from text the page sent. */
  detail?: string;
  /** The label of the button that goes ahead. */
  action: string;
  /** The label of the other button, when "Cancel" would mislead (a no that still does the rest). */
  decline?: string;
}

export type Confirm = (c: Confirmation) => Promise<boolean>;

/** Thrown when the user said no. The window shows nothing for it. */
export class Cancelled extends Error {
  constructor() {
    super(CANCELLED);
  }
}

/** Long previews are cut for the dialog; the full text is in the proposal. */
export function clip(text: string, max = 1500): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
