import type { StreamEvent } from '@shared/types';
import { MAX_TOOL_CALLS, type ToolCall, type TurnRequest } from './types';

/** A tool call the model asked for. `invalid` says why its input can't be used: the model gets that back and the tool doesn't run. */
export interface RequestedCall extends ToolCall {
  invalid?: string | null;
}

/** Function-call arguments as the OpenAI APIs send them: a JSON string that may be empty or malformed. */
export function parseToolArguments(json: string): Pick<RequestedCall, 'input' | 'invalid'> {
  try {
    return { input: json ? JSON.parse(json) : {}, invalid: null };
  } catch {
    return { input: {}, invalid: `Arguments were not valid JSON: ${json.slice(0, 200)}` };
  }
}

/**
 * One tool step of an API backend's loop: runs the calls in order, yielding each call and its
 * result, and gives every result to `append` to add to the next request in the vendor's format.
 * Calls past MAX_TOOL_CALLS are answered with an error instead of run. `used` is the turn's
 * call count before this step; the count after it is returned.
 */
export async function* runToolCalls(
  req: Pick<TurnRequest, 'runTool'>,
  requested: RequestedCall[],
  used: number,
  append: (call: RequestedCall, result: { output: string; isError: boolean }) => void,
): AsyncGenerator<StreamEvent, number> {
  let calls = used;
  for (const call of requested) {
    yield { type: 'tool_use', id: call.id, name: call.name, input: call.input };
    calls++;
    const r = call.invalid
      ? { output: call.invalid, isError: true }
      : calls > MAX_TOOL_CALLS
        ? { output: `Tool call limit (${MAX_TOOL_CALLS}) reached for this turn; answer with what you have.`, isError: true }
        : await req.runTool!({ id: call.id, name: call.name, input: call.input });
    yield { type: 'tool_result', toolUseId: call.id, output: r.output, isError: r.isError };
    append(call, r);
  }
  return calls;
}
