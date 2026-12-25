---
title: "A deleted PR head branch closes the PR — recover from the pull ref, re-push, reopen"
author: Jeff
date: 2026-12-25
branch: main
id: l-907a66e1
scope: repo
status: active
src: agent
---

## Decided
When `gh pr merge --squash` fails with "merge conflicts": resolve on the branch (merge origin/main, take main's `.agent-content.json`, regenerate with `agent-content:build`, commit, push), then retry the merge — and WAIT: GitHub's mergeability recompute is async, so a retry right after a push can still report conflicts. If the retry fails, do NOT delete the branch — deleting a PR's head branch CLOSES the PR.

## Tried and ruled out
Recovering a closed-by-branch-deletion PR: the commits are still fetchable via `git fetch origin pull/<n>/head`; re-push the same branch name and `gh pr reopen <n>` — the PR reattaches and merges normally. (Found the hard way on #1352: the branch was deleted on a stale mergeability failure and had to be recovered.)

## Watch out
- `gh pr merge --delete-branch` sometimes removes the worktree itself; check the worktree list before assuming paths still exist.
- `.trail/learnings/` files that have landed on main are TRACKED: never `rm` them again (they collide with `git pull` only while untracked, before their learning-PR merges).
