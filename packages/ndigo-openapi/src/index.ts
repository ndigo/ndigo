/**
 * Public API of `@ndigo/openapi` — OpenAPI 3.0.3 document generation.
 *
 * Generates OpenAPI 3.0.3 documents from Ndigo route metadata and schemas.
 *
 * @example
 * ```ts
 * import { readFileSync } from 'node:fs';
 * import { OpenAPISpecGenerator, writeOpenAPISpec } from '@ndigo/openapi';
 *
 * const document = new OpenAPISpecGenerator().generate([], { title: 'Orders API' });
 * writeOpenAPISpec({ mappings: [], outPath: 'openapi.json', generatorOptions: { title: 'Orders API' } });
 *
 * const written = JSON.parse(readFileSync('openapi.json', 'utf8'));
 *
 * console.log(document.openapi); // '3.0.3'
 * console.log(written.info.title); // 'Orders API'
 * ```
 */
export * from './api-docs';
export * from './spec';
export * from './writer';
