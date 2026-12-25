---
title: Worktrees cut mid-batch ride a stale main — fetch and rebase before implementing
author: Jeff
date: 2026-12-25
branch: main
id: l-0eefb44d
scope: repo
status: active
src: agent
---

## Watch out
A worktree's local `main` ref is whatever the repo last fetched — creating a worktree and cutting its branch right after another PR in the same batch squash-merges silently bases it on the pre-merge main. Symptom: the file you are editing shows the old shape of code the merged PR changed (hit on #1374: `deleteForUser` still had the pre-#1377 `expires_at > ?` predicate).

## Decided
Always `git fetch origin main && git rebase origin/main` in a fresh worktree before editing — and when mid-flight edits block the rebase, `git stash push`, rebase, `git stash pop` reconciles cleanly as long as the edits don't overlap the merged change (verify by grepping the merged file for the expected new shape before continuing).
