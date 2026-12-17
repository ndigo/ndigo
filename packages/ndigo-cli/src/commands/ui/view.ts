/**
 * `ndigo ui view` — print one registry item and its README markup contract,
 * preferring the installed copy when it is available offline.
 */
import { buildCommand } from '@stricli/core';
import { resolveAppDir, usageError } from '../../helpers/app-scripts.js';
import { resolveRegistrySource } from '../../ui/config.js';
import { readInstalledItem } from '../../ui/installed.js';
import type { InstalledUIItem } from '../../ui/installed.js';
import { loadRegistry, readRegistryReadme } from '../../ui/registry.js';
import type { LocatedRegistryItem } from '../../ui/registry-types.js';
import { writeJson } from '../_output.js';

interface ViewFlags {
    dir?: string;
    registry?: string;
    json?: boolean;
}

/**
 * The item inspection command.
 */
export const viewUiCommand = buildCommand({
    async func(flags: ViewFlags, name: string) {
        const dir = flags.dir === undefined ? process.cwd() : resolveAppDir(flags.dir);
        if (flags.registry === undefined) {
            const installed = readInstalledItem(dir, name);
            if (installed !== undefined) {
                renderInstalled(installed, flags.json === true);
                return;
            }
        }

        const source = resolveRegistrySource(dir, flags.registry);
        const registry = await loadRegistry(source);
        const item = registry.items.find((candidate) => candidate.name === name);
        if (item === undefined) throw usageError(`unknown registry item '${name}'`);
        const readme = await readRegistryReadme(item);
        renderRegistryItem(item, readme, flags.json === true);
    },
    parameters: {
        flags: {
            dir: {
                kind: 'parsed',
                parse: (value: string) => value,
                brief: 'Application directory (default: current directory).',
                optional: true,
            },
            registry: {
                kind: 'parsed',
                parse: (value: string) => value,
                brief: 'Registry file, directory, or URL (default: config, then the ndigo.dev registry).',
                optional: true,
            },
            json: { kind: 'boolean', brief: 'Print the item with its README as JSON.', optional: true },
        },
        positional: {
            kind: 'tuple',
            parameters: [
                {
                    parse: (value: string) => value,
                    brief: 'Registry item name.',
                    placeholder: 'item',
                },
            ],
        },
    },
    docs: { brief: 'Show one registry item and its markup contract' },
});

function renderRegistryItem(item: LocatedRegistryItem, readme: string | undefined, json: boolean): void {
    if (json) {
        writeJson(readme === undefined ? item : { ...item, readme });
        return;
    }
    process.stdout.write(`${item.name} (${item.type})\n`);
    if (item.title !== undefined) process.stdout.write(`  ${item.title}\n`);
    if (item.description !== undefined) process.stdout.write(`  ${item.description}\n`);
    if (item.docs !== undefined) process.stdout.write(`  docs: ${item.docs}\n`);
    if (item.dependencies !== undefined && item.dependencies.length > 0) {
        process.stdout.write(`  dependencies: ${item.dependencies.join(', ')}\n`);
    }
    if (item.registryDependencies !== undefined && item.registryDependencies.length > 0) {
        process.stdout.write(`  registry: ${item.registryDependencies.join(', ')}\n`);
    }
    for (const file of item.files ?? []) {
        process.stdout.write(`  ${file.path}${file.target === undefined ? '' : ` → ${file.target}`}\n`);
    }
    writeReadme(readme);
}

function renderInstalled(installed: InstalledUIItem, json: boolean): void {
    if (json) {
        writeJson({
            name: installed.name,
            type: installed.type,
            installed: true,
            registry: installed.registry,
            ...(installed.docs === undefined ? {} : { docs: installed.docs }),
            installedAt: installed.installedAt,
            files: installed.files,
            ...(installed.readmeTarget === undefined ? {} : { readmePath: installed.readmeTarget }),
            ...(installed.readme === undefined ? {} : { readme: installed.readme }),
        });
        return;
    }
    process.stdout.write(`${installed.name} (${installed.type})\n`);
    if (installed.registry.length > 0) process.stdout.write(`  registry: ${installed.registry}\n`);
    if (installed.docs !== undefined) process.stdout.write(`  docs: ${installed.docs}\n`);
    if (installed.installedAt.length > 0) process.stdout.write(`  installed: ${installed.installedAt}\n`);
    for (const file of installed.files) process.stdout.write(`  ${file.target}\n`);
    if (installed.readme === undefined) {
        process.stdout.write(
            `  no installed README — re-run \`ndigo ui add ${installed.name}\` to capture its markup contract\n`
        );
        return;
    }
    writeReadme(installed.readme);
}

function writeReadme(readme: string | undefined): void {
    if (readme === undefined || readme.trim().length === 0) return;
    process.stdout.write(`\n${readme.trimEnd()}\n`);
}
