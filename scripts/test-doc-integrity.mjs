/**
 * Root-tooling lane for `check-doc-integrity.mjs`: fixture repositories prove
 * wrong statuses, missing index entries, and broken index links fail.
 *
 * Runs under `pnpm test:tooling` (`node --test` — no vitest, no nx).
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { checkDocIntegrity } from './check-doc-integrity.mjs';

function write(root, relativePath, content) {
    const full = join(root, relativePath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
}

function fixture() {
    const root = mkdtempSync(join(tmpdir(), 'ndigo-doc-integrity-'));
    write(
        root,
        'docs/decisions/README.md',
        [
            '# Decisions',
            '',
            '- **Status legend**: _Accepted_ (current) · _Superseded_ (history) · _Superseded in part_ (partial) · _Reviewed_ (no change)',
            '',
            '| AD | Date | Status | Record |',
            '| :-- | :-- | :-- | :-- |',
            '| **AD-01** | 2026-01-01 | Accepted | [One](2026-01-01_AD01_ONE.md) |',
            '| **AD-02** | 2026-01-02 | Superseded in part | [Two](archive/2026-01-02_AD02_TWO.md) |',
            '',
        ].join('\n')
    );
    write(root, 'docs/decisions/2026-01-01_AD01_ONE.md', '**Status:** Accepted — current.\n');
    write(root, 'docs/decisions/archive/2026-01-02_AD02_TWO.md', '**Status:** Superseded in part — D-1 replaced.\n');
    write(root, 'docs/migrations/README.md', '# Migrations\n\n- [One](./2026-01-01_ONE.md)\n');
    write(root, 'docs/migrations/2026-01-01_ONE.md', '# One\n');
    write(root, 'docs/architecture/README.md', '# Architecture\n\n- [One](./one.md)\n');
    write(root, 'docs/architecture/one.md', '# One\n');
    return root;
}

function withFixture(run) {
    const root = fixture();
    try {
        return run(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

void test('a complete fixture passes every structural check', () => {
    withFixture((root) => {
        const result = checkDocIntegrity(root);
        assert.deepEqual(result.errors, []);
        assert.deepEqual(result.counts, { decisions: 2, migrations: 1, architecture: 1 });
    });
});

void test('a status mismatch between index and record is rejected', () => {
    withFixture((root) => {
        write(root, 'docs/decisions/2026-01-01_AD01_ONE.md', '**Status:** Superseded — changed later.\n');
        const { errors } = checkDocIntegrity(root);
        assert.ok(
            errors.some((error) => /AD-01 status mismatch: index "Accepted" vs record "Superseded"/u.test(error))
        );
    });
});

void test('a status outside the legend is rejected', () => {
    withFixture((root) => {
        write(root, 'docs/decisions/2026-01-01_AD01_ONE.md', '**Status:** Implemented — not in the legend.\n');
        write(
            root,
            'docs/decisions/README.md',
            [
                '# Decisions',
                '',
                '- **Status legend**: _Accepted_ (current) · _Superseded_ (history)',
                '',
                '| AD | Date | Status | Record |',
                '| :-- | :-- | :-- | :-- |',
                '| **AD-01** | 2026-01-01 | Implemented | [One](2026-01-01_AD01_ONE.md) |',
                '',
            ].join('\n')
        );
        const { errors } = checkDocIntegrity(root);
        assert.ok(errors.some((error) => /undefined status "Implemented"/u.test(error)));
        assert.ok(errors.some((error) => /record uses undefined status: Implemented/u.test(error)));
    });
});

void test('a decision record missing from the index is rejected', () => {
    withFixture((root) => {
        write(root, 'docs/decisions/2026-01-03_AD03_UNLINKED.md', '**Status:** Accepted — orphan.\n');
        const { errors } = checkDocIntegrity(root);
        assert.ok(
            errors.some((error) =>
                /decisions index is missing docs\/decisions\/2026-01-03_AD03_UNLINKED\.md/u.test(error)
            )
        );
    });
});

void test('missing migration and architecture index entries are rejected', () => {
    withFixture((root) => {
        write(root, 'docs/migrations/2026-01-02_EXTRA.md', '# Extra\n');
        write(root, 'docs/architecture/extra.md', '# Extra\n');
        const { errors } = checkDocIntegrity(root);
        assert.ok(
            errors.some((error) => /migrations index is missing docs\/migrations\/2026-01-02_EXTRA\.md/u.test(error))
        );
        assert.ok(errors.some((error) => /architecture index is missing docs\/architecture\/extra\.md/u.test(error)));
    });
});

void test('a broken index link is rejected', () => {
    withFixture((root) => {
        write(root, 'docs/migrations/README.md', '# Migrations\n\n- [Gone](./missing.md)\n');
        const { errors } = checkDocIntegrity(root);
        assert.ok(errors.some((error) => /docs\/migrations\/README\.md -> \.\/missing\.md \(missing\)/u.test(error)));
    });
});
