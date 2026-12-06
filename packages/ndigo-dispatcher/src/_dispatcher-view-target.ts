/**
 * View-target resolution for the dispatch render pipeline.
 */
import { likeViewTarget } from '@ndigo/view';
import type { View, ViewTarget, ViewTargetingContext, ViewTargeter } from '@ndigo/view';
import { Route } from '@ndigo/router';
import { VIEW_TARGET_ATTRIBUTE } from './context-tokens';
import { getLogger } from '@ndigo/log';
import type { ModelAndView } from './model-and-view';

const logger = getLogger('ndigo-dispatcher:dispatcher');

export interface ViewTargetResolverDeps {
    viewTargeters?: readonly ViewTargeter[];
    fallback(route: Route): ViewTarget | null;
}

/**
 * Chooses the destination for one render pass.
 *
 * Precedence is strict and short-circuiting: an explicit result target,
 * then a route attribute, then the configured targeter chain, then the
 * platform fallback. Steps 1–2 validate their value so a stray string can
 * never reach a selector lookup; step 3 is skipped entirely — context
 * included — when no targeters are configured.
 */
export async function resolveViewTarget(
    deps: ViewTargetResolverDeps,
    result: ModelAndView,
    route: Route,
    viewName: string | null,
    view: View,
    language: string
): Promise<ViewTarget | null> {
    const explicitTarget = result.viewTarget;

    if (explicitTarget !== undefined) {
        if (likeViewTarget(explicitTarget)) {
            return explicitTarget;
        }
        logger.debug(`Ignoring a non-view-target result target on route "${route.path}"`);
    }

    const attributeTarget = route.attributes?.[VIEW_TARGET_ATTRIBUTE];

    if (attributeTarget !== undefined) {
        if (likeViewTarget(attributeTarget)) {
            return attributeTarget;
        }
        logger.debug(`Ignoring a non-view-target route attribute on route "${route.path}"`);
    }

    const targeters = deps.viewTargeters,
        length = targeters?.length ?? 0;

    if (targeters && length > 0) {
        const context: ViewTargetingContext = {
            route,
            viewName,
            view,
            model: result.model,
            language,
        };

        for (let index = 0; index < length; index++) {
            // oxlint-disable-next-line no-await-in-loop -- targeters run in priority order with first-match-wins; parallelizing would execute every targeter and change which destination wins.
            const target = await targeters[index].resolveViewTarget(context);
            if (target) {
                return target;
            }
        }
    }

    return deps.fallback(route);
}
