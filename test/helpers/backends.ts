import type { BackendId, StreamEvent } from '@shared/types';
import { BackendRegistry } from '../../src/main/backends/registry';
import type { BackendContext, ChatBackend, TurnRequest } from '../../src/main/backends/types';

/** The events one turn answers with; it must end with one `done` or `error` event. */
type Script = (req: TurnRequest, signal: AbortSignal) => AsyncIterable<StreamEvent>;

/**
 * A model backend that is installed and logged in, answers every turn from a script, and records the requests it is sent.
 * Give the script to the constructor, or override `script` in a subclass when the fake has state the test changes.
 */
export class FakeBackend implements ChatBackend {
  readonly provider: ChatBackend['provider'];
  readonly kind: ChatBackend['kind'];
  /** Every request streamed, oldest first. */
  readonly calls: TurnRequest[] = [];

  constructor(
    readonly id: BackendId,
    script?: Script,
  ) {
    this.provider = id === 'claude-cli' || id === 'anthropic-api' ? 'anthropic' : 'openai';
    this.kind = id.endsWith('-api') ? 'api' : 'cli';
    if (script) this.script = script;
  }

  /** The latest request, or null before the first turn. */
  get last(): TurnRequest | null {
    return this.calls.at(-1) ?? null;
  }

  /** The prompt of every request, oldest first. */
  get prompts(): string[] {
    return this.calls.map((c) => c.prompt);
  }

  async availability() {
    return { available: true };
  }

  async loginState() {
    return { status: 'logged_in' as const };
  }

  async listModels() {
    return [];
  }

  /** The events of one turn. With no script given or overridden, the turn ends at once with nothing said. */
  async *script(_req: TurnRequest, _signal: AbortSignal): AsyncIterable<StreamEvent> {
    yield { type: 'done' };
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    this.calls.push(req);
    yield* this.script(req, signal);
  }
}

/** A registry that serves each fake for its own backend id. The other ids get the real backends, built on `ctx` (empty unless given). */
export function testRegistry(backends: ChatBackend[] = [], ctx: Partial<BackendContext> = {}): BackendRegistry {
  return new BackendRegistry(ctx as BackendContext, Object.fromEntries(backends.map((b) => [b.id, b])));
}
