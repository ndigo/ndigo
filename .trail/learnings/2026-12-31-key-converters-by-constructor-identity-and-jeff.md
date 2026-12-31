---
title: Key converters by constructor identity and normalize Date-family keys for fake timers
author: Jeff
date: 2026-12-31
branch: main
id: l-2b76079e
scope: repo
status: active
src: agent
---

## Decided
- `ConverterRegistry` keys converters by constructor identity (nested `Map`), never by constructor `.name`; same-named classes stay distinct.
- Date-family constructors (real `Date`, `vi.useFakeTimers()`'s `ClockDate` subclass, anything with `isFake === true`) normalize to one canonical key so built-in `String -> Date` conversion resolves under fake timers, whether the service was created before or during fake timers.
- Entity-derived schemas type as `EntitySchema<T> = z.ZodObject<EntitySchemaShape<T>>` (keys preserved via mapped `ZodType<T[K]>`) so `.pick()/.partial()/.extend()` compose typed request schemas; `insertSchemaForEntity` still omits generated/primary columns at runtime only.

## Tried and ruled out
- Keying by `${source.name}→${target.name}`: fake timers replace global Date with ClockDate so `convert(iso, Date)` threw `No converter registered for String → ClockDate`, and same-named classes collided.

## Watch out
- Don't alias unrelated same-named constructors — only Date-family constructors get the canonical key.
- `ConversionService.convert` constructor overload is `new (...args: never[]) => T`; schema overload must stay first so schema instances aren't treated as constructors.
