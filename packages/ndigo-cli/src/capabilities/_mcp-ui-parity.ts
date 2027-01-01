/**
 * MCP Apps UI-link parity for `ndigo verify`: compare each tool's manifest
 * `toolUi` with the `_meta.ui.resourceUri` reported by `tools/list`, and check
 * every linked `ui://` resource is listed and served as an MCP App document.
 */
import type { MCPProbeResult } from './_mcp-probe.js';

/** The SEP-1865 HTML resource media type. */
const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/**
 * Compares manifest `toolUi` links with the probed `tools/list` metadata and
 * resource responses.
 *
 * @param mapped - Manifest tool mappings, each optionally declaring `ui`.
 * @param probe - The stdio probe result.
 * @returns One human-readable problem per disagreement; empty when they agree.
 */
export function mcpUiProblems(mapped: ReadonlyMap<string, { readonly ui?: string }>, probe: MCPProbeResult): string[] {
    const problems: string[] = [];
    const expected = new Map<string, string>();
    for (const [tool, row] of mapped) {
        if (row.ui !== undefined) expected.set(tool, row.ui);
    }
    const observed = new Map((probe.uiLinks ?? []).map((link) => [link.tool, link.resourceUri]));

    for (const [tool, resourceUri] of observed) {
        if (!mapped.has(tool)) continue;
        const expectedUri = expected.get(tool);
        if (expectedUri === undefined) {
            problems.push(
                `tool '${tool}' links UI resource '${resourceUri}' in tools/list but the manifest has no toolUi`
            );
        } else if (expectedUri !== resourceUri) {
            problems.push(
                `tool '${tool}' links UI resource '${resourceUri}' in tools/list but the manifest declares '${expectedUri}'`
            );
        }
    }
    for (const [tool, resourceUri] of expected) {
        if (probe.tools.includes(tool) && observed.get(tool) === undefined) {
            problems.push(`tool '${tool}' is missing its UI resource '${resourceUri}' in tools/list`);
        }
    }

    const expectedUris = [...new Set([...expected.values(), ...observed.values()])];
    if (expectedUris.length === 0) return problems;
    if (probe.resourcesError !== undefined) {
        problems.push(probe.resourcesError);
        return problems;
    }
    const resources = new Map((probe.uiResources ?? []).map((entry) => [entry.uri, entry]));
    for (const uri of expectedUris) {
        const entry = resources.get(uri);
        if (entry === undefined) {
            if (probe.uiLinks !== undefined) {
                problems.push(`UI resource '${uri}' was not checked by the MCP probe`);
            }
            continue;
        }
        if (!entry.listed) {
            problems.push(`UI resource '${uri}' is missing from resources/list`);
        } else if (entry.listedMimeType !== undefined && entry.listedMimeType !== MCP_APP_MIME_TYPE) {
            problems.push(
                `UI resource '${uri}' is listed as '${entry.listedMimeType}' instead of '${MCP_APP_MIME_TYPE}'`
            );
        }
        if (entry.error !== undefined) {
            problems.push(`UI resource '${uri}' is not served: ${entry.error}`);
        } else if (entry.readMimeType !== MCP_APP_MIME_TYPE) {
            problems.push(
                `UI resource '${uri}' is served as '${entry.readMimeType ?? 'unknown'}' instead of '${MCP_APP_MIME_TYPE}'`
            );
        }
    }
    return problems;
}
