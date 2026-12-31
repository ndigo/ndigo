# @ndigo/signals

> Reactive state management for Ndigo — signals, computed values, and effects built on `@preact/signals-core` with a Ndigo decorator API.

Reactive state management with signals, computed values, and effects. Built on [`@preact/signals-core`](https://github.com/preactjs/signals) — the fastest, smallest signals library — with a Ndigo decorator API for declarative reactive state.

## Installation

```bash
pnpm add @ndigo/signals
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

### Core API (re-exported from `@preact/signals-core`)

```ts
import { signal, computed, effect, batch } from '@ndigo/signals';

const count = signal(0);
const doubled = computed(() => count.value * 2);

effect(() => {
    console.log(`Count is ${count.value}`);
});

count.value = 1; // logs "Count is 1"

batch(() => {
    count.value = 2;
    // effect won't fire until batch completes
});
```

## Usage

### Decorator API

```ts
import { signal, computed, effect, reactive } from '@ndigo/signals/decorators';

@reactive
class Counter {
    @signal count = 0;

    @computed get doubled() {
        return this.count * 2;
    }

    @effect log() {
        console.log(`count = ${this.count}`);
    }
}

const c = new Counter();
c.count++; // logs "count = 1"
```

**`@reactive` is required** — it activates the `@signal` and `@effect` decorators after the decorated class's fields are initialized.

While an instance is under construction, `@signal` and `@effect` stage their value and their bound methods under `Symbol.for('ndigo.signals.pending')`. `@reactive` drains that slot and removes it, so an activated instance carries no extra own properties and nothing extra appears in `Object.keys` or in JSON. The slot is visible only where it has not been drained — on an instance whose class is missing `@reactive`, which is what `getSignal` reports.

**Reactive members are not inherited.** `@reactive` activates the `@signal` and `@effect` members declared in its own class only — activation runs at the end of that class's construction, before subclass field initializers. A subclass that declares its own reactive members must apply `@reactive` as well:

```ts
@reactive
class Counter {
    @signal count = 0;
}

@reactive
class NamedCounter extends Counter {
    @signal label = 'unnamed';
}
```

Without the subclass `@reactive`, a subclass `@signal` field stays a plain property and subclass `@effect` methods never run; `getSignal` throws to point this out.

**Decorator order.** `@reactive` returns a subclass, so write it closest to the
class: it runs first, and every class decorator above it receives the
activated class. A decorator applied before it captures the undecorated class
— `@tagMapping`, which defines the custom element, would register that one:

```ts
@tagMapping('my-counter') // receives the activated subclass
@reactive // runs first
class MyCounter {
    @signal count = 0;
}
```

Applying `@reactive` twice to one class throws — each application wraps
construction again.

### Discovery

The decorators also **declare** what they activate, so tooling can find
reactive members without importing this package:

| Key                         | Written by  |
| :-------------------------- | :---------- |
| `signals:signal:<field>`    | `@signal`   |
| `signals:computed:<getter>` | `@computed` |
| `signals:effect:<method>`   | `@effect`   |
| `signals:reactive`          | `@reactive` |

The keys live on the class's `Symbol.metadata` record (readable through
`getSymbolMetadata` in `@ndigo/core`). A class that declares
`signals:signal`/`signals:effect` but carries no `signals:reactive` is missing
`@reactive` — the static twin of the `getSignal` diagnostic. Signal _values_
stay per instance; nothing value-bearing is recorded on the class.

### Lifecycle Disposal

```ts
@reactive
class Component {
    @signal value = 0;
    @effect track() {
        console.log(this.value);
    }
}

const c = new Component() as any;
c.dispose(); // tears down all effects and signals
```

If the class already has a `destroy()` method, cleanup is chained into it.

`using c = new Counter()` works too: `@reactive` installs `Symbol.dispose`
with the same one-shot teardown as `destroy()`/`dispose()`. Never `using` an
instance the container also owns (an entry, a scope-cached value) — the
teardown is idempotent, but the early release is still a bug.

### Accessing the Backing Signal

```ts
import { getSignal } from '@ndigo/signals/decorators';

@reactive
class Counter {
    @signal count = 0;
}

const c = new Counter() as any;
const sig = getSignal<number>(c, 'count');
sig.value; // read directly
```

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

### Core (`@ndigo/signals`)

| Export          | Description                                                  |
| --------------- | ------------------------------------------------------------ |
| `signal(value)` | Creates a writable signal with `.value` getter/setter        |
| `computed(fn)`  | Creates a read-only derived signal, lazily evaluated         |
| `effect(fn)`    | Runs a function, auto-tracks dependencies, re-runs on change |
| `batch(fn)`     | Batches multiple updates into a single notification          |
| `untracked(fn)` | Reads signals without subscribing                            |
| `Signal`        | Base class for writable signals                              |

### Decorators (`@ndigo/signals/decorators`)

| Decorator   | Target | Description                                                      |
| ----------- | ------ | ---------------------------------------------------------------- |
| `@reactive` | Class  | Activates `@signal`/`@effect` in its own class; adds `dispose()` |
| `@signal`   | Field  | Wraps field with reactive signal                                 |
| `@computed` | Getter | Wraps getter with memoized computed signal                       |
| `@effect`   | Method | Wraps method with reactive effect                                |

### Utilities

| Export                       | Description                                             |
| ---------------------------- | ------------------------------------------------------- |
| `getSignal(instance, field)` | Returns the raw `Signal` instance for a decorated field |
| `batch(fn)`                  | Also exported from decorators for convenience           |

## Development

```bash
pnpm --filter @ndigo/signals build:lib
pnpm --filter @ndigo/signals test
```

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
