---
title: Hand-rolled browser entries need a jsdom runtime lane
author: Jeff
date: 2026-12-19
branch: feat/1114-browser-entry-runtime-lane
id: l-f188ebe7
scope: repo
status: active
src: agent
---

## Decided

`bootBrowserEntry({ markup, entry, fetch?, eventSource? })` installs server-rendered markup (parsed so a full document or a body fragment both work), stubs the network, runs the entry callback, and restores the page and globals in a `finally`-shaped path even when the entry throws. `entry` is a callback so the dynamic import resolves from the test file through its bundler, not from the helper.

## Tried and ruled out

Passing an entry path to the helper: a variable `import(path)` inside `@ndigo/test` resolves relative to the helper and bypasses Vite's TS transform. Also ruled out leaving `fetch` untouched: an entry that reaches the network should fail loudly by default, not hit it.

## Watch out

`@ndigo/no-browser-globals` only understands `typeof` guards that enclose the use (if-body, ternary branch, `&&` right side) — an early throw guard does not satisfy it, so this jsdom-only file carries a file-level disable with the reason.
