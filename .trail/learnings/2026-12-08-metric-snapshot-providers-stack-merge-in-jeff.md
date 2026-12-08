---
title: 'Metric snapshot providers stack; merge in the registry, not the renderers'
author: Jeff
date: 2026-12-08
branch: feat/72-metric-provider-stack
id: l-3b026c17
scope: repo
status: active
src: agent
---

## Decided

`@ndigo/telemetry`'s snapshot registry is a stack: `registerMetricSnapshotProvider` pushes (re-registering the same instance moves it to the top), `unregisterMetricSnapshotProvider(provider)` removes one registration and restores the previous, and `getMetricSnapshotProvider()` returns one stable composite over registrations newest-first plus `ManagementAutoConfiguration`'s feature-aggregator fallback. The composite merges by raw metric name in `_metric-snapshot-merge.ts`; `/metrics` renders the merged array unchanged, so Prometheus text and JSON stay two projections of one array.

## Tried and ruled out

Merging in the Prometheus renderer or the JSON projector. Both would need duplicate precedence logic, and the renderer already has a separate first-wins rule for two _different_ names that sanitize to the same exposition name. Keeping one source of truth in the registry makes both wire views merge identically.

Returning the raw provider when only one source is registered (preserving identity) was rejected — a dual code path for an identity guarantee that was never documented.

## Watch out

A repeat registration only moves the _same instance_; a new reader instance stacks on top. `configureTelemetry` is once-per-process, and a shut-down reader returns empty snapshots, so the fallback still answers. Feature counters are named `{feature}.{metric}` — the pre-AD-77 `{ features }` document and its jq examples are gone.
