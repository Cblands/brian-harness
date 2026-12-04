import { describe, expect, it } from 'vitest';
import { errorHint } from '@shared/errorHints';

describe('agent logs and hints', () => {
  it('gives a next step for known failures', () => {
    expect(errorHint('API Error: 400 Claude Code 2.1.212 does not support this model; version 2.1.280 or newer is required.')).toMatch(
      /2\.1\.212.*2\.1\.280.*Command-line tools/,
    );
    expect(errorHint('gh is not logged in (run gh auth login)')).toMatch(/gh auth login/);
    expect(errorHint('something novel')).toBeNull();
  });
});
