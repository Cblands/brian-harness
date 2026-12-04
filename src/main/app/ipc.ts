import { createHandlers } from '../ipc/handlers';
import { registerIpc } from '../ipc/register';

/** Registers every channel. */
export function wireIpc(): void {
  registerIpc(createHandlers());
}
