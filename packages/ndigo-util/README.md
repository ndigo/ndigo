# @ndigo/util

> Zero-dependency Ndigo helpers: type guards, string utilities, environment access, and WebCrypto-backed tokens.

`@ndigo/util` is the framework's leaf toolkit. Everything in it is built on
native platform APIs — it has no third-party runtime dependencies — so every
layer can depend on it, including tooling packages that must stay lightweight.

## Installation

```bash
pnpm add @ndigo/util
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { getErrorMessage, isError } from '@ndigo/util';
import { isString, like } from '@ndigo/util/types';

getErrorMessage(new Error('boom')); // 'boom'
isError(workerError); // true even for a cross-realm (worker/VM) Error
isString('abc'); // true
like({ then: Function }, thenable); // true — duck-type check
```

## Usage

### Entry points

- **`@ndigo/util`** — `getErrorMessage`, `toError`, `isError`, `delay`, `getEnv`, `isDevMode`, `randomHex`, `randomToken`, `is`, `like`
- **`@ndigo/util/types`** — `is`, `like`, `isString`, `isNumber`, `isFunction`, `isNil`, `isNotNil`
- **`@ndigo/util/string`** — `toPascal`, `decodeURIComponent`, `encodeURIComponent`

### Notes

- `isNumber` accepts finite numbers (and boxed `Number`) only — `NaN` and
  `±Infinity` are rejected, unlike `typeof`.
- `randomToken`/`randomHex` use the Web Crypto CSPRNG. For UUIDs, call the
  platform's `crypto.randomUUID()` directly.
- `delay` is the framework's test-friendly timer; it settles under Vitest
  fake timers via `vi.advanceTimersByTimeAsync`.
- `isNil` covers both `null` and `undefined` in one check — prefer it over
  hand-rolled comparisons.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

## Development

```bash
pnpm --filter @ndigo/util build:lib
pnpm --filter @ndigo/util test
```

### Performance notes

`bench/like.bench.ts` guards the `like` descriptor cache against regression,
run via Vitest's benchmark runner (`vitest bench`).

## See Also

- [@ndigo/core](../ndigo-core/README.md) — foundational primitives

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
