/**
 * Public options for the static-resource handler.
 */
import type { StaticMimeTypes } from './static-resource-resolver-types.js';

/** Options for an SPA history fallback. */
export interface StaticSpaFallbackInit {
    /**
     * Also rewrite extension-bearing paths such as `/assets/missing.js` to the
     * base index. Default `false`: those look like asset requests and keep
     * their 404 instead of silently returning HTML.
     */
    includeFileExtensions?: boolean;
}

/** Handler options — defaults preserve today's plain-file behavior. */
export interface StaticHandlerInit {
    /** `Cache-Control` value on success; `null` omits the header. Default `'public, max-age=3600'`. */
    cacheControl?: string | null;
    /** Directory index files, tried in order for a directory path. Default `['index.html']`. */
    indexNames?: readonly string[];
    /** Serve a generated HTML listing for directories with no index match. Default `false`. */
    listDirectories?: boolean;
    /**
     * 404 file miss + HTML-accepting GET/HEAD → serve the base index. Default
     * `false`. A missing path whose last segment has a file extension (e.g.
     * `/assets/missing.js`) stays 404 unless `{ includeFileExtensions: true }`
     * is passed.
     */
    spaFallback?: boolean | StaticSpaFallbackInit;
    /** Reject files larger than this many bytes, checked at stat time before the file is opened. `0` = unlimited. Default `0`. */
    maxFileSizeBytes?: number;
    /**
     * Serve dotfiles (any path segment beginning with `.`). Default `false`:
     * dotfile requests answer 403. The standard `.well-known` namespace is
     * always served as the built-in opt-in exception.
     */
    serveDotfiles?: boolean;
    /**
     * Extension-to-media-type overrides merged over the built-in allowlist,
     * e.g. `{ '.map': 'application/json' }` to opt into source maps.
     */
    mimeTypes?: StaticMimeTypes;
}
