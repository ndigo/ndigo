/**
 * Metadata keys and annotation handles used by the ORM entity decorators.
 *
 * The handles are the single home of each key's read/write surface: the
 * decorators write through them, `getEntityMetadata` reads through them.
 */
import { annotationHandle, classAnnotation } from '@ndigo/core';
import type { ColumnDefinition, EntityHookDefinition, RelationDefinition } from './metadata';

export const ENTITY_METADATA_KEY = 'orm:entity';
// Two-segment per the annotation grammar (`<namespace>:<name>`); the previous
// form, `orm:entity:name`, read like a member annotation.
export const ENTITY_NAME_METADATA_KEY = 'orm:entityName';
export const COLUMNS_METADATA_KEY = 'orm:columns';
export const PRIMARY_METADATA_KEY = 'orm:primary';
export const GENERATED_COLUMN_METADATA_KEY = 'orm:generatedColumn';
export const RELATIONS_METADATA_KEY = 'orm:relations';
export const ENTITY_HOOKS_METADATA_KEY = 'orm:entityHook';
export const TRANSACTIONAL_METADATA_KEY = 'orm:transactional';

/**
 * The entity handles. `orm:primary` has no decorator factory: the value is
 * captured from a `@primaryColumn` field's context but stored at class level,
 * so the decorator writes it through `writeMetadata`.
 */
export const entitySpec = classAnnotation<true>(ENTITY_METADATA_KEY, { advised: false }),
    entityNameSpec = classAnnotation<string>(ENTITY_NAME_METADATA_KEY, { advised: false }),
    columnsSpec = annotationHandle<ColumnDefinition[]>(COLUMNS_METADATA_KEY, { advised: false }),
    primarySpec = annotationHandle<string>(PRIMARY_METADATA_KEY, { advised: false }),
    generatedColumnsSpec = annotationHandle<string[]>(GENERATED_COLUMN_METADATA_KEY, { advised: false }),
    relationsSpec = annotationHandle<RelationDefinition[]>(RELATIONS_METADATA_KEY, { advised: false }),
    entityHooksSpec = annotationHandle<EntityHookDefinition[]>(ENTITY_HOOKS_METADATA_KEY, { advised: false });
