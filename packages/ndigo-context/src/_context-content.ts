/**
 * Application-context content: content and message sources, theme resolution.
 *
 * This layer owns the context's content providers; hierarchy and identity
 * live in `_context-hierarchy.ts`. Lookups fall back through the parent
 * context, matching the content layer's key-as-fallback convention.
 */
import {
    ContentSource,
    LanguageCode,
    MessageParams,
    MessageSource,
    StaticContentSource,
    StaticThemeSource,
    Theme,
    ThemeSource,
} from '@ndigo/content';
import { AbstractContextHierarchy } from './_context-hierarchy';

/**
 * Base context layer that manages content sources, messages, and themes.
 */
export abstract class AbstractContextContent extends AbstractContextHierarchy {
    #contentSource: ContentSource;
    #customThemeSource: boolean;
    #messageSource: MessageSource | null;
    #themeName: string;
    #themeSource: ThemeSource | null;

    /**
     * Creates a new content layer.
     *
     * @param name - The optional context name.
     */
    constructor(name?: string) {
        super(name);

        this.#contentSource = new StaticContentSource();
        this.#customThemeSource = false;
        this.#messageSource = null;
        this.#themeName = 'default';
        this.#themeSource = null;
    }

    /**
     * The content source used to resolve theme content.
     */
    get contentSource(): ContentSource {
        return this.#contentSource;
    }

    /**
     * The default theme name associated with this context.
     */
    get themeName(): string {
        return this.#themeName;
    }

    /**
     * Resolves content locally and then delegates to the parent if needed.
     * Missing content resolves to the key itself, matching the content
     * layer's fallback convention.
     *
     * @param key - The content key.
     * @param language - The language identifier.
     * @returns The resolved content.
     */
    async getContent(key: string, language: string | LanguageCode): Promise<string> {
        const local = this.#contentSource ? await this.#contentSource.getContent(key, language) : undefined;

        if (local !== undefined && local !== key) {
            return local;
        }

        if (this.parent) {
            return this.parent.getContent(key, language);
        }

        return local ?? key;
    }

    /**
     * Resolves and formats a message, delegating to the registered message
     * source when present, the content source otherwise, and the parent
     * context last.
     *
     * @param key - The message key to resolve.
     * @param params - Optional formatting parameters.
     * @param language - The language to use.
     * @returns The formatted message, or the key when nothing resolves it.
     */
    async getMessage(key: string, params?: MessageParams, language?: string | LanguageCode): Promise<string> {
        let value: string | undefined;
        if (this.#messageSource) {
            value = await this.#messageSource.getMessage(key, params, language);
        }
        if (value === undefined || value === key) {
            value = await this.#contentSource.getContent(key, language ?? '');
        }
        if (value !== undefined && value !== key) {
            return value;
        }
        if (this.parent) {
            const parentValue = await this.parent.getMessage(key, params, language);
            if (parentValue !== undefined && parentValue !== key) {
                return parentValue;
            }
        }
        return key;
    }

    /**
     * Resolves a theme by name or the default theme.
     *
     * @param name - Optional theme name.
     * @returns The resolved theme.
     */
    getTheme(name?: string): Theme {
        if (!this.#themeSource) {
            this.#themeSource = this._createThemeSource();
        }

        return this.#themeSource.getTheme(name || this.#themeName);
    }

    /**
     * Replaces the content source used by this context.
     * @param contentSource - The content source.
     */
    setContentSource(contentSource: ContentSource): void {
        this.#contentSource = contentSource;

        if (!this.#customThemeSource) {
            this.#themeSource = null;
        }
    }

    /**
     * Replaces the message source used by message lookups.
     *
     * @param messageSource - The message source to attach.
     */
    setMessageSource(messageSource: MessageSource): void {
        this.#messageSource = messageSource;
    }

    /**
     * Updates the default theme name.
     * @param themeName - The theme name.
     */
    setThemeName(themeName: string): void {
        this.#themeName = themeName;
    }

    /**
     * Replaces the theme source used by this context.
     * @param themeSource - The theme source.
     */
    setThemeSource(themeSource: ThemeSource): void {
        this.#customThemeSource = true;
        this.#themeSource = themeSource;
    }

    /** Creates the theme source for this context. */
    protected _createThemeSource(): ThemeSource {
        return new StaticThemeSource(
            [
                {
                    name: this.#themeName,
                    contentSource: this.#contentSource,
                },
            ],
            this.#themeName
        );
    }
}
