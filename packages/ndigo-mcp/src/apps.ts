/**
 * Browser-safe MCP Apps entry (`@ndigo/mcp/apps`): protocol constants and
 * message types, the `postMessage` bridge, and `createUiResource`. Import
 * this subpath from a UI bundle so the Node server/transport modules are never
 * pulled into the iframe script.
 */
export * from './mcp-apps-protocol.js';
export * from './mcp-apps-bridge.js';
export * from './ui-resource.js';
