/**
 * The package layer ranks the repository-only lint rules enforce.
 *
 * Ranks are **derived from the runtime dependency graph**, not hand-picked:
 * `rank(p) = 1 + max(rank(d) for d in p's dependencies + peerDependencies)`,
 * with leaf packages at rank 0. `devDependencies` are deliberately excluded —
 * tests and benches may reach across layers. `test/layers.spec.ts` recomputes
 * the ranks from the package manifests and fails when this map drifts.
 *
 * The `no-upward-layer-imports` rule allows an import of `@ndigo/<target>`
 * only when `LAYER_RANK[target] <= LAYER_RANK[importer]`; equal ranks are free
 * to cross-import (siblings). Tooling packages are outside the layer system.
 */
export const LAYER_RANK: Record<string, number> = {
    // 0 — foundations: no framework imports
    log: 0,
    util: 0,
    // 1 — kernel primitives
    core: 1,
    // 2 — building blocks (signals joins: it depends on core/log/util — the
    // map had drifted; caught by the layers spec)
    'auth-core': 2,
    cluster: 2,
    collections: 2,
    factory: 2,
    signals: 2,
    // 3 — primitives
    advice: 3,
    content: 3,
    socket: 3,
    flags: 3,
    http: 3,
    locks: 3,
    'rate-limit': 3,
    // 4 — runtime layer
    ai: 4,
    orm: 4,
    'content-i18next': 4,
    context: 4,
    'flags-openfeature': 4,
    resilience: 4,
    router: 4,
    // 5 — runtime composition
    // auth-client sits here because the guard interceptor depends on router (rank 4)
    'auth-client': 5,
    'ai-sdk': 5,
    boot: 5,
    cache: 5,
    host: 5,
    jobs: 5,
    scheduler: 5,
    service: 5,
    view: 5,
    // 6 — integration layer
    dispatcher: 6,
    'orm-drizzle': 6,
    redis: 6,
    'view-ejs': 6,
    'view-toon': 6,
    // 7 — platform layer
    'auth-server': 7,
    inspect: 7,
    openapi: 7,
    telemetry: 7,
    'view-webcomponent': 7,
    // 8 — platform composition
    'platform-node': 8,
    'platform-web': 8,
    // 9 — application services
    management: 9,
    mcp: 9,
    'telemetry-node': 9,
    'telemetry-web': 9,
};

/**
 * Packages outside the runtime layer system — tooling that legitimately
 * reaches across any rank and is never a layer-ranked runtime dependency.
 */
export const TOOLING_PACKAGES: ReadonlySet<string> = new Set(['cli', 'oxlint-plugin', 'test']);
