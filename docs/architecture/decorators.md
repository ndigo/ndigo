# Decorators

The declarative surface: how Ndigo turns TC39 Stage 3 decorators into configuration, routing, lifecycle, validation, and view wiring.

### Overview

Decorators are a metaprogramming feature in JavaScript and TypeScript that allow behavior to be added to classes, methods, fields, or parameters at design time. They are functions that are invoked with the decorated item as an argument, enabling them to inspect, modify, or even replace the target.

In Ndigo, decorators are the primary mechanism for achieving **separation of concerns** and **reducing boilerplate**. They enable a declarative programming style where complex, cross-cutting logic—such as routing, dependency injection, and lifecycle management—is cleanly separated from core business logic. This directly supports the [Single Responsibility Principle](./design-principles.md#single-responsibility-principle-srp) by allowing each class to focus on its core purpose while decorators handle cross-cutting concerns.

By annotating a class or its members, you instruct the framework to apply specific behaviors, turning complex imperative setup into a simple, readable declaration. This is all accomplished using the official **TC39 Stage 3 decorator** standard, ensuring future compatibility and adherence to the JavaScript language evolution.

**One declaration model.** Every decorator that only records a fact (an [annotation](./annotation-and-transformer-model.md#annotation)) declares through the shared primitives in `@ndigo/core` — `methodAnnotation`, `classAnnotation`, `fieldAnnotation`, `dualAnnotation` — and every reader goes through the handle it returns. A decorator body never writes `Symbol.metadata` directly; the enforcement lives in the repo-only `internal/no-hand-rolled-annotations` rule.

### Decorators in Ndigo

Ndigo's decorator surface spans the core packages, each decorator addressing a common cross-cutting concern. Their key benefits include:

- **Declarative Configuration**: Define component behavior with simple annotations instead of complex setup code.
- **Metadata-Driven**: Decorators attach metadata to classes, which the framework uses at runtime to wire together behavior.
- **Separation of Concerns**: Keep routing, validation, and lifecycle logic out of your business components.
- **Reduced Boilerplate**: Eliminate repetitive setup code for common tasks like component registration and dependency wiring.

### Cross-Cutting Concerns

Ndigo decorators are organized around five key cross-cutting concerns:

#### 1. Configuration & Dependency Injection

These decorators manage application configuration and dependency injection, allowing components to receive their dependencies and configuration properties without needing to know where they come from.

- **Decorators**: `@configuration`, `@entry`, `@property`, `@propertySource`, `@whenProfile`
- **Problem Solved**: Eliminates manual dependency wiring, external configuration loading, and factory management.

**Example:**

```typescript
@configuration
class AppConfig {
    @property('database.url')
    dbUrl: string;

    @entry
    databaseConnection() {
        // This method's return value is automatically registered
        // as an injectable dependency in the application context.
        return new DatabaseConnection(this.dbUrl);
    }
}
```

#### 2. Request Routing & Dispatching

These decorators map incoming requests (e.g., HTTP requests) to specific controller methods, simplifying the creation of APIs and web controllers.

- **Decorators**: `@requestMapping`, `@getMapping`, `@postMapping`, `@putMapping`, `@patchMapping`, `@deleteMapping`, `@queryMapping`, `@errorMapping`, `@errorHandler`
- **Problem Solved**: Removes the need for manual route tables or large switch statements. Provides a declarative way to handle routing and errors.

**Example:**

```typescript
@requestMapping('/api/users')
class UserController {
    @getMapping('/:id')
    getUserById(@pathVariable('id') id: string) {
        return this.userService.findById(id);
    }

    @errorHandler(UserNotFoundError)
    handleNotFound(error: UserNotFoundError) {
        return { status: 404, message: error.message };
    }
}
```

#### 3. Lifecycle & Scope Management

These decorators control the instantiation and lifecycle of objects within the application context, defining whether an object is a singleton, a new instance per request, etc.

- **Decorators**: `@scope`, `@singletonScope`, `@prototypeScope`, `@hashScope`
- **Problem Solved**: Manages object lifecycles automatically, ensuring predictable and efficient use of resources.

**Example:**

```typescript
@singletonScope
class UserService {
    // A single instance of UserService is shared across the entire application.
}

@prototypeScope
class RequestHandler {
    // A new instance of RequestHandler is created for each request.
}
```

#### 4. Data Validation

Entity decorators carry validation metadata that the framework derives into a Zod schema — validation logic is co-located with the field it protects, and the derived schema is the single source of truth.

- **Decorators**: `@column({ schema })`, `@primaryColumn`, `@generatedColumn`
- **Problem Solved**: Keeps validation with the data it protects while producing a runtime schema _and_ a static type (`z.infer`) from one declaration. Route params use `validatedBy(schema, dataBinderValue('query'))` from `@ndigo/dispatcher`; domain components override `validationSchemas`.

**Example:**

```typescript
import { z } from 'zod';
import { entity, column, primaryColumn } from '@ndigo/orm';

@entity('users')
class User {
    @primaryColumn()
    id: number;

    @column({ type: 'varchar', schema: z.string().email() })
    email: string;

    @column({ type: 'varchar', schema: z.string().regex(/^[A-Za-z\s]+$/) })
    name: string;
}
```

#### 5. View Resolution

View decorators link components to their corresponding view templates or custom element tags, simplifying UI rendering.

- **Decorators**: `@viewMapping`, `@tagMapping`
- **Problem Solved**: Automates the registration of UI components and their association with specific views or DOM elements.

**Example:**

```typescript
@viewMapping('user-profile')
@tagMapping('user-profile')
class UserProfileComponent extends HTMLElement {
    // This class is automatically registered as the <user-profile>
    // custom element and linked to the 'user-profile' view.
}
```

### Decorator Metadata

Ndigo decorators work by recording annotations on the class's TC39
`Symbol.metadata` record. The annotation primitives in `@ndigo/core` are the
one declaration model: a decorator declares through a primitive and every
reader goes through the handle it returns. A decorator body never writes
`Symbol.metadata` directly; the repository rule
`internal/no-hand-rolled-annotations` enforces that.

The flow is as follows:

```mermaid
flowchart LR
    A[Annotation primitive] --> B[Symbol.metadata record]
    B --> C[Annotation handle / annotationOf reader]
    C --> D[Runtime behavior]

    style A fill:#e1f5ff
    style B fill:#fff4e1
    style D fill:#e8f5e9
```

**Annotation primitives and keys.** The name passed to a primitive is the
grammar-complete `<namespace>:<name>` pair; member declarations append
`:<member>`. Pick the primitive matching the declaration target:

| Primitive                                      | Target                                     | Stored key                                      |
| ---------------------------------------------- | ------------------------------------------ | ----------------------------------------------- |
| `classAnnotation<T>('orders:audited')`         | class                                      | `orders:audited`                                |
| `methodAnnotation<T>('orders:audited')`        | method                                     | `orders:audited:<method>`                       |
| `fieldAnnotation<T>('config:property')`        | field                                      | `config:property:<field>`                       |
| `dualAnnotation<T>('flags:feature')`           | class or method                            | bare key on a class, `key:<method>` on a method |
| `annotationHandle<T>('config:propertySource')` | imperative/accumulating read-write surface | `key` (no decorator factory)                    |

Every factory and `annotationHandle` returns an **annotation handle**: the
callable decorator factory (except `annotationHandle`) plus the shared
read/write surface:

- `of(target, member?)` — read the value, walking the class hierarchy
  (`nearest declaration wins`, instances accepted).
- `has(target, member?)` — presence check across the hierarchy.
- `members(target)` — every member name carrying the annotation.
- `define(target, value, member?)` / `delete(target, member?)` — imperative
  writes and removal for runtime twins (the primitives perform the write).
- `key` and `name` — the metadata key and unqualified annotation name;
  `annotationOf(target, handle, member?)` reads using that identity.

Pass `{ advised: false }` when a scanner, guard, or binder consumes the
annotation instead of a method-advice rule; otherwise the startup
`unadvisedAnnotationWarning` diagnostic reports it as unclaimed.

### Performance Considerations

While decorators are powerful, they introduce a small amount of overhead at
class definition time. To ensure optimal performance, follow these best
practices:

✅ **Do:**

- Define the annotation handle once at module scope and keep decorator calls
  lightweight; the primitive records the value and returns the target.
- Defer expensive logic (compiling a regex, fetching data, building derived
  indexes) to the runtime reader that consumes the annotation.
- Read through the handle (`of`/`has`/`members`) or `annotationOf` so inherited
  declarations resolve consistently.
- Use `{ advised: false }` on scanner/guard annotations that no advice rule
  should claim.

❌ **Don't:**

- Perform heavy computations or I/O operations inside a decorator body.
- Store large, complex objects or live instances in metadata — store the
  declaration data and let the reader resolve the rest.
- Write raw metadata records directly; declare through the primitives.
- Create a new annotation handle or decorator factory in a loop or on a
  high-frequency path.

**Example:**

```typescript
import { classAnnotation, methodAnnotation } from '@ndigo/core';

const audited = methodAnnotation<{ action: string }>('orders:audited');
const routePattern = classAnnotation<RegExp>('route:pattern');

// ✅ Good: lightweight declaration, read through the handle
class OrderService {
    @audited({ action: 'order.submit' })
    submit(): void {}
}

audited.of(OrderService, 'submit'); // { action: 'order.submit' }
audited.has(OrderService, 'submit'); // true

// ✅ Good: defer compiling derived data to the runtime reader
// ❌ Bad: compiling at class-definition time (the decorator runs per class)
function route(path: string) {
    return routePattern(compileComplexRoutePattern(path));
}
```

### Creating Custom Decorators

To create a custom decorator compatible with Ndigo, adhere to the following:

1.  **Define a handle once** with the primitive matching the target kind
    (`methodAnnotation`, `classAnnotation`, `fieldAnnotation`, `dualAnnotation`,
    or `annotationHandle`) and a `<namespace>:<name>` key.
2.  **Export the handle or a thin factory** that returns the decorator the
    primitive produces; the primitive writes the value and leaves the target
    unchanged.
3.  **Read through the handle** (`of`/`has`/`members`) or `annotationOf` — do
    not inspect `Symbol.metadata` keys directly.
4.  **Opt out of advice** with `{ advised: false }` when a scanner, guard, or
    binder consumes the annotation rather than a method-advice rule.
5.  **Keep it Lightweight**: defer heavy logic to a runtime processor that reads
    the annotation.

**Minimal Example:**

```typescript
import { methodAnnotation } from '@ndigo/core';

const audited = methodAnnotation<{ action: string }>('orders:audited');

export const audit = (action: string) => audited({ action });

class OrderService {
    @audit('order.submit')
    submit(): void {}
}

console.log(audited.of(OrderService, 'submit')); // { action: 'order.submit' }
console.log(audited.has(OrderService, 'submit')); // true
console.log(audited.members(OrderService)); // ['submit']
```

### Standards Compliance

Ndigo is fully compliant with modern JavaScript standards for decorators:

- **TC39 Stage 3 Decorators**: All framework decorators use the official TC39 Stage 3 decorator specification.
- **`Symbol.metadata`**: Metadata is stored in the standard `Symbol.metadata` property.
- **`@tsmetadata/polyfill`**: This polyfill is used to ensure `Symbol.metadata` is available across all supported JavaScript environments, providing a seamless and standards-compliant experience.
