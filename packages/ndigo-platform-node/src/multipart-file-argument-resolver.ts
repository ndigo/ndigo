/**
 * Argument resolver that binds uploaded multipart files.
 */
import {
    AbstractPlatformArgumentResolver,
    MethodParameter,
    MethodParameterType,
    passthroughArgumentValue,
} from '@ndigo/dispatcher';
import { Route } from '@ndigo/router';
import { getNodeRequest } from './node-request';

/**
 * Node.js multipart/form-data file-part argument resolver.
 *
 * Matches `fileValue()` (`MethodParameterType.MULTIPART_FILE`) parameters and
 * reads the parsed parts from `request.multipart.files`. The part name is the
 * extractor's folded client field (see `toMethodParameter`): the explicit
 * `fileValue('field')` name, or the method-argument name when inferred.
 *
 * A single upload binds to a lone file; several uploads under the same field
 * bind to an array — TypeScript types are erased at runtime, so arity is
 * disambiguated by part count. A missing part on a required parameter fails
 * like any other missing value (handled by the shared pipeline).
 *
 * @example
 * ```ts
 * import { Readable } from 'node:stream';
 * import { MethodParameter, MethodParameterType } from '@ndigo/dispatcher';
 * import { NODE_REQUEST_ATTRIBUTE, type MultipartFile } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 * import { NodeMultipartFileMethodArgumentResolver } from '@ndigo/platform-node';
 *
 * const file: MultipartFile = {
 *     name: 'avatar', originalFilename: 'me.png', size: 3, isEmpty: () => false,
 *     bytes: () => new Uint8Array([1, 2, 3]), stream: () => Readable.from([Buffer.from([1])]),
 *     transferTo: async () => {},
 * };
 * const route = new PathRoute('/upload');
 * route.attributes[NODE_REQUEST_ATTRIBUTE] = { headers: {}, body: {}, cookies: {}, session: {}, multipart: { fields: {}, files: new Map([['avatar', [file]]]), cleanup: async () => {} } };
 * const parameter = new MethodParameter(MethodParameterType.MULTIPART_FILE, 'avatar');
 * console.log((new NodeMultipartFileMethodArgumentResolver().resolveArgument(parameter, route, undefined) as MultipartFile).originalFilename); // 'me.png'
 * ```
 */
export class NodeMultipartFileMethodArgumentResolver extends AbstractPlatformArgumentResolver {
    constructor() {
        super(passthroughArgumentValue);
    }

    get [Symbol.toStringTag](): string {
        return 'NodeMultipartFileMethodArgumentResolver';
    }

    /**
     * Reads the uploaded file(s) bound to the parameter.
     *
     * @param _name - The value name (unused).
     * @param parameter - The method parameter.
     * @param route - The current route.
     * @param _mapping - The route mapping (unused).
     * @returns The file, an array of files, or `undefined`.
     */
    protected resolveName(_name: string, parameter: MethodParameter, route: Route, _mapping: unknown): unknown {
        const parts = getNodeRequest(route)?.multipart?.files.get(parameter.name);
        if (!parts || parts.length === 0) {
            return undefined;
        }
        // Erased types: one part → the file itself, several → an array.
        return parts.length === 1 ? parts[0] : parts;
    }

    /**
     * Whether this resolver supports multipart-file parameters.
     *
     * @param parameter - The method parameter to test.
     * @returns Whether the parameter type matches.
     */
    supportsParameter(parameter: MethodParameter): boolean {
        return MethodParameterType.MULTIPART_FILE.equals(parameter.type);
    }
}
