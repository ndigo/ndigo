/**
 * Type-safe entry handles for the Node platform's shared entries.
 */
import { ContextToken } from '@ndigo/factory';
import type { ConversionService } from '@ndigo/core';
import type { LanguageResolver } from '@ndigo/dispatcher';
import type { HTTPServer } from './http-server';
import type { NodeSocketSessionRegistry } from './node-socket-session-registry';
import type { SocketRequestAuthenticator } from './node-http-server-adapter';
import type { FlagEvaluationContextResolver } from './flag-context-resolver';

/**
 * Token for the managed {@link HTTPServer} entry.
 */
export const HTTP_SERVER = new ContextToken<HTTPServer>('httpServer');

/**
 * Token for the request {@link LanguageResolver} entry.
 *
 * The dispatcher negotiates the render language from the same entry, so a
 * handler or service can resolve the request language exactly as the views
 * will see it instead of re-parsing `Accept-Language` by hand.
 */
export const LANGUAGE_RESOLVER = new ContextToken<LanguageResolver>('languageResolver');

/**
 * Token for the shared WebSocket session registry entry.
 */
export const SOCKET_SESSION_REGISTRY = new ContextToken<NodeSocketSessionRegistry>('socketSessionRegistry');

/**
 * Token for the socket upgrade authenticator entry.
 */
export const SOCKET_REQUEST_AUTHENTICATOR = new ContextToken<SocketRequestAuthenticator>('socketRequestAuthenticator');

/**
 * Token for the flag targeting-context resolver entry:
 * the default resolves the session-bag principal, then the client address.
 */
export const FLAG_CONTEXT_RESOLVER = new ContextToken<FlagEvaluationContextResolver>('flagContextResolver');

/**
 * Token for the shared conversion service entry (schema targets included)
 * — leaf conversions and schema-driven DTO projection in one entry.
 */
export const CONVERSION_SERVICE = new ContextToken<ConversionService>('conversionService');
