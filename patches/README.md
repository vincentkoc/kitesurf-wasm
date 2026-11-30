# Browser runtime patches

`compiled-browser-wasm.patch` applies only to the upstream commit in `upstream.json`.
The build checks that commit and accepts either a clean checkout or exactly this patch.
It refuses unrelated tracked changes. The browser provenance records the patch SHA-256.
The file name is historical; the patch no longer touches WASM loading.

## What upstream now provides

At `0e8ee9984d32` upstream already contains everything the earlier package patch added
for performance, so those parts were dropped rather than ported:

- **Shared compiled WASM.** Page and renderer isolates receive the engine's imported
  `WebAssembly.Module` (`addStaticPageModules`, `addStaticRendererModules`) instead of copied
  bytes. Each worker still instantiates its own module with independent linear memory.
- **Retired page isolate release.** `PageIsolateHost` loads each page and renderer isolate in
  its own loopback request context, and `PageScriptRpcSession` releases the entrypoint once the
  kill settles. This replaces the package's former `PageScriptLoader`. The lifecycle
  measurement in CI checks retirement without a forced collection.
- **Post-eval page-task turns.** Upstream skips post-evaluation task turns when no page task is
  due and waits one native macrotask on that path (cloudflare/kitesurf#230).

## What the patch still changes

When a page generation retires, `PageScriptRpcSession.close()` asks the page to close its RPC
session and disposes the session stub after the reply. If the close RPC never settles, upstream
never disposes that stub. The stub keeps the isolate's `PageIsolateHost` request open, so a hung
close can keep a retired isolate resident until the connection ends. The patch disposes the
stub after the existing one-second teardown grace whether or not the close settles. Normal
close-before-kill ordering is preserved and a late acknowledgment does not dispose twice.

Seven regressions in `packages/engine/test/page-script-rpc-session.test.ts` cover hung
close/kill, rejected kill, immediate kill, close alone, late resolve, late reject and late
session arrival. All seven fail on stock upstream. CI runs the patched upstream file directly in
Node with `scripts/test-upstream-rpc.mjs`. This is a bounded cleanup correctness fix. It is not
evidence that the remaining memory growth is resolved, and an in-flight remote call can still
retain references independently.

## Runtime configuration (not part of the patch)

The generated workerd configuration sets `--no-flush-liftoff-code`. The pinned runtime
otherwise sends moderate memory pressure when creating each isolate, which can flush baseline
code from shared WASM modules and force compilation on every navigation. This stock V8 setting
retains baseline code without disabling ordinary garbage collection or changing page isolation.
The configuration does not pass `--expose-gc`, so upstream's `collectRetiredWorkers` is a no-op
here and no collection is forced.

The compiler is pinned to workerd 1.20260929.1, which includes the V8 correction from
[workerd PR #7554](https://github.com/cloudflare/workerd/pull/7554) that honors workerd's
requested atomic cppgc sweeping. The build rejects an installed compiler version that differs
from `upstream.json`. Upstream's own development lockfile uses a newer workerd. This package
keeps the compiler fixed so that source changes stay comparable with earlier measurements.

The production smoke checks navigation-global isolation, concurrent-tab isolation, input, click
handlers, rendering and tab closure. The evaluator measures the remaining memory growth
separately. Nothing here claims leak-free or constant-memory browsing.
