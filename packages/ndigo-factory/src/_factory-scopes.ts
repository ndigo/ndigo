/**
 * Factory scope layer: registry-backed scope lookup and registration.
 */
import { HashScope, PossibleScope, PrototypeScope, RefreshScope, Scope, SingletonScope } from './scope';
import ScopeRegistry from './_scope-registry';
import { AbstractFactoryLifecycle } from './_factory-lifecycle';

/**
 * Base factory layer that manages the scope registry and default scopes.
 */
export abstract class AbstractFactoryScopes extends AbstractFactoryLifecycle {
    /**
     * The registry for managing different scopes.
     */
    #scopeRegistry: ScopeRegistry = new ScopeRegistry();

    /**
     * Creates a new factory layer and registers the default scopes.
     */
    constructor() {
        super();

        this.registerScope('prototype', new PrototypeScope());
        this.registerScope('route', new HashScope());
        this.registerScope('hash', this.getScope('route'));
        this.registerScope('singleton', new SingletonScope());
        // Refresh-scoped entries re-create on environment refresh.
        // Registered by default so @refreshScope works with zero wiring; the
        // owning context wires the config:refresh event to scope.clear().
        this.registerScope('refresh', new RefreshScope());
    }

    /**
     * Destroys a scoped value.
     * @param scopeName - The name of the scope.
     * @param valueName - The name of the value within the scope.
     */
    destroyScopedValue(scopeName: PossibleScope, valueName: string): void {
        this.#scopeRegistry.destroyScopedValue(scopeName, valueName);
    }

    /**
     * Retrieves a scope by its name.
     * @param name - The name of the scope.
     * @returns The Scope instance.
     */
    getScope(name: PossibleScope): Scope {
        return this.#scopeRegistry.getScope(name);
    }

    /**
     * Returns an array of all registered scope names.
     * @returns An array of PossibleScope names.
     */
    getScopeNames(): PossibleScope[] {
        return this.#scopeRegistry.getScopeNames();
    }

    /**
     * Registers a new scope with the factory.
     * @param name - The name of the scope.
     * @param scope - The Scope instance to register.
     */
    registerScope(name: PossibleScope, scope: Scope): void {
        this.#scopeRegistry.registerScope(name, scope);
    }
}
