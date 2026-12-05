/**
 * Application-context factory wiring: default processors and bootstrap passes.
 *
 * This layer owns the refresh-time factory passes — registering the default
 * aware/lifecycle processors, invoking registry processors, and eagerly
 * materializing scope entries. `refresh()` itself lives in
 * `_context-lifecycle.ts`.
 */
import { LifecycleAnnotationProcessor, likeEntryRegistryProcessor } from '@ndigo/factory';
import { ApplicationContext } from './context-interfaces';
import { ApplicationContextAwareProcessor } from './application-context-aware-processor';
import { ownKeys } from './context-shared';
import { AbstractContextLogging } from './_context-logging';

/**
 * Base context layer that wires processors and factory bootstrap passes.
 */
export abstract class AbstractContextFactoryWiring extends AbstractContextLogging {
    /** Post-processes the factory. */
    protected _postProcessFactory(): void {}

    /** Prepares the factory. */
    protected _prepareFactory(): void {
        const hasAwareProcessor = this.processors.some(
            (processor) => processor instanceof ApplicationContextAwareProcessor
        );

        if (!hasAwareProcessor) {
            // The layer is instantiated only through the final context; the
            // processor stores it as an `ApplicationContext`.
            this.addProcessor(new ApplicationContextAwareProcessor(this as unknown as ApplicationContext));
        }

        const hasLifecycleAnnotationProcessor = this.processors.some(
            (processor) => processor instanceof LifecycleAnnotationProcessor
        );

        if (!hasLifecycleAnnotationProcessor) {
            this.addProcessor(new LifecycleAnnotationProcessor());
        }
    }

    /** Invokes registry processors. */
    protected _invokeRegistryProcessors(): void {
        const { processors } = this;
        const length = processors.length;

        for (let index = 0; index < length; index++) {
            const processor = processors[index];

            if (likeEntryRegistryProcessor(processor)) {
                processor.processEntryRegistry(this);
            }
        }
    }

    /** Finishes factory initialization. */
    protected _finishFactoryInitialization(): void {
        for (const key of ownKeys(this)) {
            if (typeof key !== 'string' || !key.startsWith('$')) {
                continue;
            }

            const name = key.slice(1);

            // FACTORY-12: only eagerly instantiate scopes that support it —
            // hash/route scopes have no active key at refresh (getValue would
            // throw) and prototype entries would be created then discarded.
            // Singleton/refresh/custom scopes stay eager.
            if (name && this.hasValue(name) && this.shouldEagerlyInstantiate(name)) {
                this.getValue(name);
            }
        }
    }
}
