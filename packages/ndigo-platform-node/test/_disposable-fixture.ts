/**
 * Compile-only fixture: `await using` against the application handle's
 * `Symbol.asyncDispose`. Never imported or executed — the spec typecheck lane
 * compiles it.
 */
import type { NodeApplication } from '../src/node-application';

export async function scopedApp(app: NodeApplication): Promise<void> {
    await using handle = app;
    void handle;
}
