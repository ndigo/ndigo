/**
 * In-memory relation loading: the N+1 shape of `findAll({ relations })` with
 * inverse (one-to-many) relations, and the per-parent full-store scan.
 *
 * "Before" measurements for #948 — batched inverse loading replaces the
 * per-parent store scan with one grouped pass, and the count fast path
 * removes the full materialization. Rows are recorded here first so the
 * batching PR can prove the win.
 */
import { test } from 'vitest';
import '@tsmetadata/polyfill';
import { column, entity as entityDecorator, generatedColumn, oneToMany, primaryColumn } from '../src/decorators';
import type { Constructable } from '@ndigo/core';
import { InMemoryDataSource } from '../src/data-source';
import { InMemoryEntityManager } from '../src/entity-manager';
import { InMemoryRepository } from '../src/repository';
import { benchName, sink, assertEquivalent } from '../../../benchmarks/lib/verify';

const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;
type ClassType = Constructable<object>;
const retain = sink;

/** Parents in the medium fixture. */
const PARENTS = 200;
/** Children per parent in the medium fixture. */
const CHILDREN_PER = 5;
/** Parents in the large fixture. */
const LARGE_PARENTS = 1_000;

@entity('bench_authors')
class BenchAuthor {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    name: string;

    @oneToMany(() => BenchNote as unknown as ClassType, { inverseJoinColumn: 'authorId' })
    notes: BenchNote[] = [];

    constructor(name: string) {
        this.name = name;
    }
}

@entity('bench_notes')
class BenchNote {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    title: string;

    @column({ nullable: true })
    authorId: number | undefined;

    constructor(title: string, authorId: number | undefined) {
        this.title = title;
        this.authorId = authorId;
    }
}

function seed(authors: number, childrenPer: number): InMemoryRepository<BenchAuthor, number> {
    const dataSource = new InMemoryDataSource();
    const manager = new InMemoryEntityManager(dataSource);
    const repository = new InMemoryRepository<BenchAuthor, number>(BenchAuthor, manager);
    for (let authorIndex = 0; authorIndex < authors; authorIndex++) {
        const author = new BenchAuthor(`author-${authorIndex + 1}`);
        manager.persist(author);
        for (let noteIndex = 0; noteIndex < childrenPer; noteIndex++) {
            manager.persist(new BenchNote(`note-${noteIndex + 1}`, author.id));
        }
    }
    return repository;
}

const medium = seed(PARENTS, CHILDREN_PER);
const large = seed(LARGE_PARENTS, CHILDREN_PER);

test('relation parity — every parent gets its children', () => {
    const authors = medium.findAll();
    const loaded = medium.findAll({ relations: ['notes'] });
    assertEquivalent('parent count', loaded.length, authors.length);
    for (const author of loaded) {
        if ((author.notes as BenchNote[]).length !== CHILDREN_PER) {
            throw new Error(
                `author ${String(author.id)} expected ${CHILDREN_PER} notes, got ${String((author.notes as BenchNote[]).length)}`
            );
        }
    }
});

test('inverse relation loading, 200 parents × 5 children (N+1 scan)', async ({ bench }) => {
    await bench(benchName(`findAll relations, ${PARENTS}×${CHILDREN_PER}`, 10), () => {
        retain(medium.findAll({ relations: ['notes'] }).length);
    }).run();
});

test('inverse relation loading, 1000 parents × 5 children (N+1 scan)', async ({ bench }) => {
    await bench(benchName(`findAll relations, ${LARGE_PARENTS}×${CHILDREN_PER}`, 10), () => {
        retain(large.findAll({ relations: ['notes'] }).length);
    }).run();
});

test('plain findAll without relations, 200 parents (baseline)', async ({ bench }) => {
    await bench(benchName(`findAll plain, ${PARENTS} parents`, 10), () => {
        retain(medium.findAll().length);
    }).run();
});
