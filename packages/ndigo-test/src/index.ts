/**
 * Ndigo integration test harness — MockHTTP-style in-process dispatch.
 *
 * @example
 * ```ts
 * import { MemoryViewTarget, buildRoute, createMemoryResponse } from '@ndigo/test';
 *
 * const { response, sink } = createMemoryResponse();
 * const { route } = buildRoute({ path: '/account', query: { tab: 'billing' } }, sink);
 * const target = new MemoryViewTarget();
 *
 * await target.commit('<h1>Account</h1>', { section: 'overview' }, route);
 *
 * console.log(route.path); // '/account'
 * console.log(response.status); // 200
 * console.log(target.lastRender?.model); // { section: 'overview' }
 * ```
 */
export { MockHTTP, MockHTTPRequestBuilder } from './mock-http';
export type { MockResult } from './mock-http';
export { CookieJar } from './cookie-jar';
export type { MockRequest, PreparedRoute } from './request-builder';
export { buildRoute } from './request-builder';
export { createMemoryResponse } from './memory-response';
export type { MemoryResponse, ResponseSink } from './memory-response';
export { bootNodeApp, bootNodeAppWithHooks, cachedBootNodeApp, releaseCachedNodeApp } from './ndigo-test';
export type { BootNodeAppHooksOptions, BootNodeAppOptions, NdigoTestApp } from './ndigo-test';
export { SocketTestClient, startNodeServer } from './socket-test-client';
export type { SocketCloseInfo, SocketTestClientInit, TestServer } from './socket-test-client';
export { bootWebApp, MockWebClient } from './browser-mock-client';
export type { BrowserTestApp } from './browser-mock-client';
export { bootWebApplication } from './web-application';
export type { BootWebApplicationOptions, WebApplicationTestApp } from './web-application';
export { bootBrowserEntry } from './browser-entry';
export type { BrowserEntryContext, BrowserEntryOptions, BrowserEntryPage } from './browser-entry';
export { MemoryViewTarget } from './memory-view-target';
export type { CapturedRender } from './memory-view-target';
export { delay, installSynchronousAnimationFrames } from './timing';
export { installFormAssociatedFixture } from './form-associated-fixture';
export { installModelContext } from './model-context';
export type { ModelContextCallOptions, ModelContextRecorder, RecordedModelContextTool } from './model-context';
export { connectMcpHttp, connectMcpServer } from './mcp';
export type { MCPHTTPTestClientOptions, MCPTestClientOptions, MCPTestConnection } from './mcp';
export { RecordingAgentToolHost } from './agent-tool-host';
export type {
    AgentToolCallOptions,
    RecordedAgentToolCall,
    RecordedAgentToolRegistration,
    RecordingAgentToolHostInit,
} from './agent-tool-host';
export { AXE_JSDOM_OPTIONS, axe, runAxe } from './axe';
