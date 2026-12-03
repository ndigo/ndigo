/**
 * Command-reference extraction for agent-facing markdown.
 *
 * Agent content teaches commands as inline code (`ndigo lint`) and fenced
 * shell blocks. A renamed command turns that instruction into a dead end, so
 * `scripts/check-agent-commands.mjs` resolves every reference against the
 * real CLI route map. The parser is separate from the checker because a
 * later `skills.json` manifest consumes the same resolved command paths.
 */

/**
 * One routing node: a command, a route map, or the root.
 *
 * @typedef {object} CommandNode
 * @property {string} name - Verb as written in the route map.
 * @property {Map<string, CommandNode>} children - Child verbs and aliases.
 * @property {boolean} command - Whether the node is a leaf command.
 * @property {boolean} routeMap - Whether the node accepts subcommands.
 * @property {boolean} defaultCommand - Whether running the node alone runs a default command.
 */

/**
 * A command-looking span found in markdown.
 *
 * @typedef {object} CommandReference
 * @property {number} line - One-based line number.
 * @property {string} text - Inline code span or fenced-block line.
 */

/**
 * The outcome of resolving one `ndigo …` segment.
 *
 * @typedef {object} CommandResolution
 * @property {boolean} ok - Whether the segment names a registered command.
 * @property {readonly string[]} path - The longest registered verb path.
 * @property {string} [token] - The first verb that did not resolve.
 */

/**
 * Builds the command tree from the application's root route map.
 *
 * Hidden entries stay in the tree: `lint run` is the default command and is
 * still a valid way to write it. Aliases resolve to the same node.
 *
 * @param {object} routeMap - Stricli root route map.
 * @returns {CommandNode} The root node, named `ndigo`.
 */
export function buildCommandTree(routeMap) {
    const root = createNode('ndigo');
    addRouteMap(root, routeMap);
    return root;
}

/**
 * Collects every code span and fenced-block line that could hold a command.
 *
 * Fenced blocks are read line by line so bootstrap snippets are checked too;
 * comment-only lines are skipped. Prompt fences wrap commands in prose
 * (`Use \`ndigo add <id>\` here`), so inline spans inside a fenced line are
 * collected alongside the raw line. Prose outside code is not scanned.
 *
 * @param {string} markdown - File contents.
 * @returns {CommandReference[]} References in document order.
 */
export function collectCommandReferences(markdown) {
    const references = [];
    let fenced = false;
    const lines = markdown.split('\n');
    for (const [index, line] of lines.entries()) {
        if (/^\s*```/u.test(line)) {
            fenced = !fenced;
            continue;
        }
        if (fenced) {
            const text = line.trim();
            if (text !== '' && !text.startsWith('#')) references.push({ line: index + 1, text });
            for (const match of line.matchAll(/`([^`\n]+)`/gu)) {
                references.push({ line: index + 1, text: match[1] });
            }
            continue;
        }
        for (const match of line.matchAll(/`([^`\n]+)`/gu)) {
            references.push({ line: index + 1, text: match[1] });
        }
    }
    return references;
}

/**
 * Splits a code span or shell line into `ndigo` command segments.
 *
 * Chains break on `&&`, `||`, `;`, and `|`; the escaped `\|` used inside
 * markdown tables becomes a separator first. The `pnpm exec ndigo` invocation
 * form used in prompts normalizes to a bare `ndigo` segment. Segments that do
 * not start with `ndigo` are other programs and are ignored.
 *
 * @param {string} text - Inline code span or fenced-block line.
 * @returns {string[]} Trimmed segments that start with `ndigo`.
 */
export function parseCommandSegments(text) {
    const normalized = text
        .replace(/^\s*\$\s+/u, '')
        .replace(/^pnpm exec\s+(?=ndigo(?:\s|$))/u, '')
        .replace(/\\\|/gu, '|');
    return normalized
        .split(/&&|\|\||;|\|/u)
        .map((segment) => segment.trim())
        .filter((segment) => /^ndigo(?:\s|$)/u.test(segment));
}

/**
 * Extracts the verb tokens that follow `ndigo`.
 *
 * Flags, placeholders (`<id>`, `[dir]`, `...`), quotes, and shell
 * continuation marks are dropped; positional values after a leaf command are
 * left to resolution, which accepts them as arguments.
 *
 * @param {string} segment - A segment from {@link parseCommandSegments}.
 * @returns {string[]} Candidate verb tokens.
 */
export function commandTokens(segment) {
    return segment
        .split(/\s+/u)
        .slice(1)
        .map((token) => token.replace(/^['"`]+|['"`]+$/gu, ''))
        .filter((token) => token !== '' && token !== '\\' && !isFlag(token) && !isPlaceholder(token));
}

/**
 * Resolves verb tokens against the command tree.
 *
 * The longest registered path wins. An unknown token stops at a leaf command
 * or a route map with a default command — both take positional arguments — and
 * fails anywhere else, so a misspelled subcommand cannot hide behind a valid
 * prefix.
 *
 * @param {CommandNode} tree - Root node from {@link buildCommandTree}.
 * @param {readonly string[]} tokens - Tokens from {@link commandTokens}.
 * @returns {CommandResolution} The resolution outcome.
 */
export function resolveCommand(tree, tokens) {
    let node = tree;
    const path = [];
    for (const token of tokens) {
        const child = node.children.get(token);
        if (child !== undefined) {
            node = child;
            path.push(token);
            continue;
        }
        if (node.command || node.defaultCommand) return { ok: true, path };
        return { ok: false, path, token };
    }
    return { ok: true, path };
}

/**
 * Collects the catalog ids a command segment refers to, so the checker can
 * resolve them against the shipped catalog: `ndigo add <id>`,
 * `ndigo verify --capability <id>`, and `ndigo capabilities get <id>`.
 * Placeholders (`<id>`) are prose, not references, and are skipped.
 *
 * @param {string} segment - A segment from {@link parseCommandSegments}.
 * @returns {{ kind: 'capability' | 'any', id: string }[]} Referenced ids.
 */
export function collectCatalogReferences(segment) {
    const tokens = commandTokens(segment);
    const references = [];
    if (tokens[0] === 'add' && tokens[1] !== undefined) {
        references.push({ kind: 'capability', id: tokens[1] });
    }
    if (tokens[0] === 'verify') {
        const match = /--capability(?:[=\s]+)(\S+)/u.exec(segment);
        const id = match?.[1]?.replace(/^['"`]+|['"`]+$/gu, '');
        if (id !== undefined && !isPlaceholder(id)) references.push({ kind: 'capability', id });
    }
    if (tokens[0] === 'capabilities' && tokens[1] === 'get' && tokens[2] !== undefined) {
        references.push({ kind: 'any', id: tokens[2] });
    }
    return references;
}

/**
 * Creates an empty routing node.
 *
 * @param {string} name - Verb name.
 * @returns {CommandNode} The node.
 */
function createNode(name) {
    return { name, children: new Map(), command: false, routeMap: false, defaultCommand: false };
}

/**
 * Marks a node as a route map and adds its entries.
 *
 * @param {CommandNode} node - Node to fill.
 * @param {object} routeMap - Stricli route map.
 */
function addRouteMap(node, routeMap) {
    node.routeMap = true;
    node.defaultCommand =
        typeof routeMap.getDefaultCommand === 'function' && routeMap.getDefaultCommand() !== undefined;
    for (const entry of routeMap.getAllEntries()) addEntry(node, entry);
}

/**
 * Adds one route-map entry, recursing into nested route maps.
 *
 * @param {CommandNode} parent - Enclosing node.
 * @param {object} entry - Stricli route-map entry.
 */
function addEntry(parent, entry) {
    const node = createNode(entry.name.original);
    parent.children.set(entry.name.original, node);
    for (const alias of entry.aliases ?? []) {
        const name = typeof alias === 'string' ? alias : alias?.original;
        if (typeof name === 'string') parent.children.set(name, node);
    }
    if (typeof entry.target.getAllEntries === 'function') addRouteMap(node, entry.target);
    else node.command = true;
}

/** Whether a token is a flag rather than a verb. */
function isFlag(token) {
    return token.startsWith('-');
}

/** Whether a token is a placeholder, not a literal verb. */
function isPlaceholder(token) {
    return token.startsWith('<') || token.startsWith('[') || token === '...' || token.endsWith('...');
}
