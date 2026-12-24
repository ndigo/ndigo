/**
 * `ndigo inspect` — run the application's declared `inspect` script (the
 * introspection entry prints the app manifest without binding a
 * port). The introspection logic stays in `@ndigo/inspect`; the app owns
 * the wiring.
 */
import { buildCommand } from '@stricli/core';
import { jsonFlag } from './_output.js';
import { resolveAppDir, runAppOnce } from '../helpers/app-scripts.js';

/**
 * The application-manifest inspection command.
 */
export const inspectCommand = buildCommand({
    async func(_flags: { json?: boolean }, dir: string) {
        const resolved = resolveAppDir(dir);
        process.exitCode = await runAppOnce(
            resolved,
            'inspect',
            'add an "inspect" script that builds and prints the manifest, e.g. "inspect": "tsx src/inspect.ts"'
        );
    },
    parameters: {
        // The manifest is always printed as JSON; --json is accepted for
        // symmetry with `ndigo routes --json` / `ndigo commands --json`.
        flags: { json: jsonFlag },
        positional: {
            kind: 'tuple',
            parameters: [
                {
                    parse: (value: string) => value,
                    brief: 'Application directory (default: current directory).',
                    default: '.',
                    placeholder: 'dir',
                },
            ],
        },
    },
    docs: {
        brief: 'Print the application manifest (routes, mappings, config keys)',
        fullDescription:
            "Runs the app's scripts.inspect — the introspection entry " +
            'that builds the manifest without listening. The wiring lives in ' +
            'the app (choose its controllers/config classes); @ndigo/inspect owns ' +
            'the introspection. The output is always the manifest JSON; --json is ' +
            'accepted as an explicit alias.',
    },
});
