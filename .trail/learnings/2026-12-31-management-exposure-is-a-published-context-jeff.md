---
title: "Management exposure is a published context snapshot, not a filtered route list"
author: Jeff
date: 2026-12-31
branch: chore/trail-learning-management-surface
id: l-554014d2
scope: repo
status: active
src: agent
---

## Decided
- Management controllers register their routes once and enforce exposure per request (disabled endpoints answer 404); `ManagementAutoConfiguration` publishes the effective `{ id, path, exposed }` rows sorted by id under `MANAGEMENT_EXPOSURE` (`managementExposure` context key), lazily resolved so config refreshes and the programmatic `exposure` override are reflected. `resolveExposureState(environment, options)` applies options per field over the `management.*` section.
- `@ndigo/inspect` reads the entry structurally into an additive optional `management.endpoints` manifest slice (version stays 1; omitted when management is not registered), and `ndigo routes --json/--toon` includes the same `management` block alongside `routes`. Management routes remain listed; `exposed: false` identifies the ones that answer 404.
- `finalizeInterceptorDenial` folds `InterceptorDenial.body` into the RFC 9457 problem document (status, known status title, and registered 401/403 type stay framework-owned); custom body fields appear as members/extension members.
- `/loggers` treats unknown names consistently: both GET and POST answer 404 when `LoggerFactory.hasLogger(name)` is false (a name becomes known via `getLogger` or programmatic `setLevel`); invalid level names are 422, not 400.

## Tried and ruled out
- Filtering disabled management routes out of the manifest/routes list: routes stay registered and are gated per request, and filtering would misreport programmatic exposure overrides or hide real 404 paths. Reporting exposure state is additive and accurate.
- Writing `denial.body` as a raw JSON response: would break the RFC 9457 problem-document contract for 401/403; folding body fields keeps canonical problem fields while making custom fields visible.

## Watch out
- `@ndigo/inspect` must not import `@ndigo/management`; the `managementExposure` string key is a structural contract equal to the `MANAGEMENT_EXPOSURE` token description — keep them aligned if the token changes.
- `MappedRouteHandlerInterceptor` glob includes like `/info/**` do not match the root `/info`; use `resolveManagementGuardPaths`/`scopeGuardToPaths` for the management surface.
- Programmatic `exposure` overrides apply per field: `{ include: ['*'] }` still inherits an `exclude` from the config section unless `exclude` is also overridden.
