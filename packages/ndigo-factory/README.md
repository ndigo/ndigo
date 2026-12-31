# @ndigo/factory

> Inversion-of-control container and scope strategies for Ndigo — powers dependency injection in the application context.

`@ndigo/factory` provides the inversion-of-control (IoC) / dependency-injection foundation of Ndigo. Its `DefaultFactory` implementation backs the `GenericApplicationContext` container, and its interfaces (`FactoryAware`, `Initializable`, `Destroyable`) are integration points for other framework entities.

## Installation

```bash
pnpm add @ndigo/factory
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { DefaultFactory } from '@ndigo/factory';

class GreetingService {
    greet() {
        return 'hello';
    }
}

const factory = new DefaultFactory();
factory.setValue('greetingService', GreetingService);

factory.getValue<GreetingService>('greetingService').greet(); // 'hello'
```

## Usage

### Scopes

`AbstractFactory` resolves scopes via pluggable strategies:

- `@singletonScope` — one shared instance per factory (default when no scope is declared)
- `@prototypeScope` — a new instance on each `getValue()` resolution
- `@hashScope` — key-based contextual scope (explicit key activation required)
- `@refreshScope` — one cached instance per factory, discarded when the environment refreshes (`config:refresh`), so the next `getValue()` re-creates it — see [Live Configuration & Secrets §1](../../docs/guides/live-configuration-and-secrets.md#1-live-rebind--refreshscope)
- `@scope('<name>')` — custom scope marker

Built-in names: `singleton`, `prototype`, `route` (implemented using key-based hash scope), `hash`, `refresh`. Custom scopes register through `ScopedFactory`: `registerScope(name, scope)`, `getScope(name)`, `getScopeNames()`, `destroyScopedValue(scopeName, valueName)`. Custom implementations conform to the `Scope` interface and use an object-factory callback pattern for lazy creation.

### Lifecycle hooks

The same hook positions are available as method annotations (`@preInit`,
`@postInit`, `@preDestroy`). They are metadata-only declarations; the
container's processor invokes the declared method at the matching position.
Standalone `new` instances stay inert. See the [Environment & Configuration](../../docs/guides/environment-configuration.md) guide's lifecycle sections.

Standard `Symbol.dispose` / `Symbol.asyncDispose` resources bridge in
explicitly: `toDestroyable(resource)` / `toAsyncDestroyable(resource)` adapt
them onto `Destroyable` / `AsyncDestroyable` (idempotent, nullish-safe,
errors propagate; the sync adapter refuses an async-only resource). The
container never recognizes the symbols on its own — `using` is lexical
cleanup, and an entry the container owns should not also be bound with
`using`. See the disposal section of the [Environment & Configuration](../../docs/guides/environment-configuration.md) guide.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

## Development

```bash
pnpm --filter @ndigo/factory build:lib
pnpm --filter @ndigo/factory test
```

## See Also

- [@ndigo/context](../ndigo-context/README.md) — application context on top of the factory
- [@ndigo/boot](../ndigo-boot/README.md) — `ApplicationBuilder` on top of the context

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
