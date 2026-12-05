import { describe, expect, it } from 'vitest';
import { PushBus, type PushWindow } from '../src/main/platform/push';

function fakeWindow(id: number) {
  const got: [string, unknown][] = [];
  const win: PushWindow & { destroyed: boolean } = {
    id,
    destroyed: false,
    isDestroyed: () => win.destroyed,
    webContents: { send: (channel, payload) => void got.push([channel, payload]) },
  };
  return { win, got };
}

describe('pushes to windows', () => {
  it('reach every window that is open', () => {
    const a = fakeWindow(1);
    const b = fakeWindow(2);
    const bus = new PushBus(() => [a.win, b.win]);
    bus.send('prs:changed', undefined);
    expect(a.got).toEqual([['prs:changed', undefined]]);
    expect(b.got).toEqual([['prs:changed', undefined]]);
  });

  it('are kept for a hidden window and sent once per channel, with the last payload, when it is shown', () => {
    const main = fakeWindow(1);
    const popover = fakeWindow(2);
    const bus = new PushBus(() => [main.win, popover.win]);
    bus.windowHidden(1);
    bus.send('inbox:changed', { count: 1 });
    bus.send('prs:changed', undefined);
    bus.send('inbox:changed', { count: 3 });
    bus.send('prs:changed', undefined);
    expect(main.got).toEqual([]);
    // The other window is on screen and misses nothing.
    expect(popover.got).toHaveLength(4);

    bus.windowShown(1);
    expect(main.got).toEqual([
      ['inbox:changed', { count: 3 }],
      ['prs:changed', undefined],
    ]);
    // Nothing is sent twice, and the window is live again.
    bus.windowShown(1);
    bus.send('oncall:changed', undefined);
    expect(main.got).toHaveLength(3);
  });

  it('still send a hidden window the pieces of a reply and a navigation', () => {
    const main = fakeWindow(1);
    const bus = new PushBus(() => [main.win]);
    bus.windowHidden(1);
    bus.chatEvent('t1', 'c1', 'm1', { type: 'text_delta', text: 'Hel' });
    bus.chatEvent('t1', 'c1', 'm1', { type: 'text_delta', text: 'lo' });
    bus.flush();
    bus.send('app:navigate', { view: 'inbox' });
    expect(main.got.map(([channel]) => channel)).toEqual(['chat:event', 'app:navigate']);
    expect(main.got[0]![1]).toMatchObject({ turnId: 't1', events: [{ type: 'text_delta', text: 'Hello' }] });
  });

  it('send nothing to a window that was hidden and then closed', () => {
    const main = fakeWindow(1);
    const bus = new PushBus(() => (main.win.destroyed ? [] : [main.win]));
    bus.windowHidden(1);
    bus.send('prs:changed', undefined);
    main.win.destroyed = true;
    bus.windowClosed(1);
    bus.windowShown(1);
    expect(main.got).toEqual([]);
  });

  it('show a window that was shown without being hidden nothing extra', () => {
    const main = fakeWindow(1);
    const bus = new PushBus(() => [main.win]);
    bus.windowShown(1);
    expect(main.got).toEqual([]);
  });
});
