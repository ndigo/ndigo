---
title: 'Entry catalog is the scaffold install set, not the layer-6–7 list'
author: Jeff
date: 2026-12-07
branch: feat/77-entry-package-marker
id: l-e2ef44c7
scope: repo
status: active
src: agent
touches:
    - CHANGELOG.md
    - README.md
    - docs/architecture/package-map.md
    - docs/decisions/2026-11-01_AD85_APP_SCAFFOLDING.md
    - package.json
    - scripts/check-manifests.mjs
    - tools/generators/src/generators/app/files/browser/package.json.template
    - tools/generators/src/generators/app/files/node/package.json.template
    - tools/generators/src/generators/app/generator.ts
    - tools/generators/test/app-generator.spec.ts
---

## Decided

`entry-packages.json` lists exactly the packages the app generator installs per kind (node: context, dispatcher, inspect, log, platform-node, util; browser: context, dispatcher, platform-web, view-webcomponent). The Package Map Entry column, the generator manifests, and the manifest checker all read that one set. Feature packages (boot, orm, telemetry, auth, mcp) are opt-in and not entry-marked; D-4's broader layer-6–7 narrative was the starting point, not the enforceable install set.

## Tried and ruled out

Putting boot/orm/telemetry in the catalog and having the scaffold install a subset: the generated app would carry unused deps and fail the app dead-dependency rule. Splitting the catalog into base/recommended lists over-engineered a p3 rule.

## Watch out

`manifest:check` fails when the Package Map Entry cell and the JSON disagree in either direction, or when an app `package.json.template` restates `"@ndigo/..."` runtime deps instead of rendering `<%- entryDependencyLines %>`.
