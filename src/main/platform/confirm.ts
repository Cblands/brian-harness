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

/**
 * A dialog has room for so much. A longer preview is cut, and the dialog says so and by how much:
 * an approval given there covers text it did not show, and the person approving has to know that.
 */
export function clip(text: string, max = 2000): string {
  if (text.length <= max) return text;
  const rest = (text.length - max).toLocaleString('en-US');
  return `${text.slice(0, max)}…\n\n[${rest} more characters are not shown in this dialog. If you have not read the whole text in Brian's window, cancel and read it there first.]`;
}
