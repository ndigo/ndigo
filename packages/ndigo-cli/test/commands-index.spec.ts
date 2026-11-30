// @vitest-environment node
/**
 * The command-index walker: route families, default commands, and hidden
 * routes, pinned on a synthetic Stricli route map so the identity and
 * visibility rules stay exact. The real CLI surface is covered by
 * `json.spec.ts` and the MCP `get_commands` probe.
 */
import { buildCommand, buildRouteMap } from '@stricli/core';
import { describe, expect, it } from 'vitest';

import { collectCommandIndex } from '../src/commands/_command-registry.js';

/** A no-op command with one optional positional. */
function probe(brief: string) {
    return buildCommand({
        async func() {
            // The walker never invokes commands; the body only has to typecheck.
        },
        parameters: { flags: {}, positional: { kind: 'tuple', parameters: [] } },
        docs: { brief },
    });
}

const root = buildRouteMap({
    routes: {
        lint: buildRouteMap({
            routes: {
                run: probe('Run the lint script'),
                init: probe('Write the lint config'),
                deep: buildRouteMap({
                    routes: { probe: probe('Probe nested') },
                    docs: { brief: 'Deep probes' },
                }),
            },
            defaultCommand: 'run',
            docs: { brief: 'Lint family', hideRoute: { run: true } },
        }),
        debug: probe('Hidden diagnostics'),
    },
    docs: { brief: 'Probe root', hideRoute: { debug: true } },
});

const index = collectCommandIndex(root);

describe('collectCommandIndex', () => {
    it('marks the hidden default command and keeps it under its family', () => {
        const run = index.commands.find((entry) => entry.command === 'lint run');
        expect(run).toMatchObject({ default: true, brief: 'Run the lint script' });
        const family = index.families.find((entry) => entry.command === 'lint');
        expect(family).toMatchObject({
            brief: 'Lint family',
            defaultCommand: 'lint run',
            children: expect.arrayContaining(['lint run', 'lint init', 'lint deep probe']),
        });
    });

    it('drops hidden non-default routes from commands and family children', () => {
        expect(index.commands.map((entry) => entry.command)).not.toContain('debug');
        for (const family of index.families) expect(family.children).not.toContain('debug');
    });

    it('emits one family per route map, nested families included', () => {
        const deep = index.families.find((entry) => entry.command === 'lint deep');
        expect(deep).toMatchObject({ brief: 'Deep probes', children: ['lint deep probe'] });
        expect(deep?.defaultCommand).toBeUndefined();
        // Every family without a default is a bare prefix an agent may run.
        expect(index.families.map((family) => family.command)).toContain('lint deep');
    });
});
