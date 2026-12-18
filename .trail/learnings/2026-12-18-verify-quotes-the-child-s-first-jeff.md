---
title: "verify quotes the child's first error header, not its stack tail"
author: Jeff
date: 2026-12-18
branch: fix/1099-openapi-schema-error
id: l-f2679021
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-cli/src/capabilities/verify.ts
---

## Decided

`ndigo verify` failure messages append the child command's first error *header*
line (`Error:`, `FrameworkError:`, `error TS…`) instead of the last five lines of
combined output. The route-parity check now reads
`"openapi" exited 1: Error: OpenAPI schema projection failed for POST /api/echo …`.

## Tried and ruled out

Quoting the tail hid the actual error behind a stack; quoting the first stderr
line picked Node's source snippet (`file:///…:1`, `throw …`, caret) because Node
prints the throwing line before `Error: …`. Taking the first line that matches an
error-header pattern, then falling back to the first non-empty line, handles
both Node and tsc-style diagnostics.

## Watch out

App scripts run without a shell, so stderr is exactly the child's own; still
strip ANSI SGR sequences (some tools colorize even when piped), and keep the
quoted line bounded (300 chars here) so one giant message cannot flood the report.
