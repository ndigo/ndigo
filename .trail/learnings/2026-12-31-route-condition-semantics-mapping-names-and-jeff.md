---
title: "Route-condition semantics, mapping names, and unmatched OPTIONS fallback"
author: Jeff
date: 2026-12-31
branch: chore/trail-learning-route-conditions
id: l-787d879d
scope: repo
status: active
src: agent
---

## Decided
- Condition builders have only `negate` (names/values always case-sensitive); `matrixParams` has no segment selector and matches when any route segment carries the expression. `/loggers` style docs aside, 405 `Allow` is computed after query/matrix filtering: only candidates passing non-method conditions contribute their method, so an unrelated unconstrained method can yield `405 Allow: POST` for an unmatched query value.
- OpenAPI dedups by variant identity (method+path+conditions+name+handler); colliding conditioned handlers keep the first mapping as the operation and place full operation objects in `x-ndigo-variants`, each with `x-ndigo-handler`/`x-ndigo-mappingName` and its own query/matrix extensions. Inspect mapping rows expose explicit `name`/`queryParams`/`matrixParams`; route rows expose condition metadata when declared.
- Explicit `@routeMapping({ name })` survives into `RouteMappingInfo.name`/`explicitName` and the mapping registry; method-level wins over class-level, and it overrides the derived path name. Same-path variants need explicit names so `RouteRegistry` keys do not collide (last registration wins otherwise).
- `AbstractDispatcher.dispatch` treats the mapping strategy's empty fallback chain as no handler after `preHandle`: completion hooks run and it returns without adapter/error resolution, letting Node/MockHTTP write their documented 404 fallback (an unmatched OPTIONS with a pass-through interceptor is 404, not 500).

## Tried and ruled out
- Dropping colliding OpenAPI operations or raw-body denial `InterceptorDenial.body`: both hide valid handler variants/fields; additive extensions/problem members keep the protocol shape.
- Implementing per-segment matrix condition binding/segment selector: grammar has no selector, so documented all-segment matching was the compatible fix.

## Watch out
- `@ndigo/inspect` reads `managementExposure` structurally by key; keep the string aligned with `MANAGEMENT_EXPOSURE`.
- In `dispatch`, empty-handler detection uses `Object.keys(handler).length === 0` (same sentinel as platform adapters).
