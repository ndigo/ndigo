/**
 * Compile-only fixture: the lexical-disposal surface (`using`) against the
 * context's `Symbol.dispose`. Never imported or executed — the spec typecheck
 * lane compiles it, so a regression in the published types fails `pnpm
 * typecheck` instead of a consumer's build.
 */
import { GenericApplicationContext } from '../src/generic-application-context';

export function scoped(): void {
    using ctx = new GenericApplicationContext('fixture');
    void ctx;
}
