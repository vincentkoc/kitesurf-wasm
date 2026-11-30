import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const adapter = resolve(process.argv[2], 'packages/engine/src/eval/page-script-rpc-session.ts');
const { openPageScriptRpcSession } = await import(pathToFileURL(adapter));

// Upstream covers a hung kill and late acknowledgement after open. Exercise independent
// kill outcomes with a late rejection and check that each retired stub is released once.
for (const outcome of ['close only', 'rejected kill', 'immediate kill']) {
  test(outcome, { timeout: 5_000 }, async () => {
    const closing = Promise.withResolvers();
    let count = 0;
    let killed = false;
    const session = openPageScriptRpcSession({
      openSession: async () => ({
        call: async () => ({}),
        close: () => closing.promise,
        [Symbol.dispose]() { count++; },
      }),
      killIsolate: async () => {
        killed = true;
        if (outcome === 'rejected kill') throw new Error('kill failed');
      },
    });
    await session.syncCookies('warm=up');
    session.close();
    const killing = outcome === 'close only' ? undefined
      : session.killIsolate('retired', { atOnce: outcome === 'immediate kill' });
    if (outcome === 'immediate kill') {
      await killing;
      assert.equal(count, 0);
    }
    await Promise.all([killing, setTimeout(1_100)]);
    assert.equal(killed, outcome !== 'close only');
    assert.equal(count, 1);
    closing.reject(new Error('late close failure'));
    await setImmediate();
    session.close();
    assert.equal(count, 1);
  });
}
