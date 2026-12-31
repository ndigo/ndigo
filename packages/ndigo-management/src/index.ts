/**
 * Ndigo management endpoints — actuator-style `/health`, `/metrics`,
 * `/info`, `/loggers`, `/env` and `/configprops`.
 *
 * @example
 * ```ts
 * import { GenericApplicationContext } from '@ndigo/context';
 * import { HEALTH_REGISTRY, HealthController, HealthRegistry } from '@ndigo/management';
 *
 * const registry = new HealthRegistry();
 * registry.register({ name: 'database', check: () => ({ status: 'UP' }) });
 * const context = new GenericApplicationContext('app');
 * context.setValue(HEALTH_REGISTRY, registry);
 *
 * const controller = new HealthController();
 * controller.setApplicationContext(context);
 * const view = await controller.health();
 * const rendered = await view.renderTo();
 *
 * console.log(rendered.status); // 200
 * console.log(rendered.headers['Content-Type']); // 'application/json'
 * ```
 */
export { HealthRegistry } from './health';
export type { HealthRegistryInit, HealthState, HealthResult, HealthIndicator, HealthStatus } from './health';
export { HealthController, HealthResponseView } from './health-controller';
export { InfoRegistry } from './info';
export type { InfoContributor, InfoDocument } from './info';
export { InfoController } from './info-controller';
export { EnvironmentController } from './environment-controller';
export { ConfigurationPropertiesController } from './configuration-properties-controller';
export { LoggersController } from './loggers-controller';
export { MetricsController } from './metrics-controller';
export type { MetricsControllerInit } from './metrics-controller';
export { METRIC_AGGREGATOR } from './metric-aggregator-tokens';
export { HEALTH_REGISTRY } from './health-registry-tokens';
export { INFO_REGISTRY } from './info-registry-tokens';
export { TelemetryHealthIndicator } from './telemetry-health-indicator';
export { ManagementAutoConfiguration } from './management-auto-configuration';
export type { ManagementAutoConfigurationInit } from './management-auto-configuration';
export {
    DEFAULT_EXPOSURE,
    MANAGEMENT_ENDPOINT_IDS,
    endpointPath,
    isEndpointExposed,
    managementSchema,
    readManagementSettings,
    resolveExposure,
    resolveExposureState,
} from './management-properties';
export type { ManagementEndpointExposure, ManagementEndpointId, ManagementProperties } from './management-properties';
export { MANAGEMENT_EXPOSURE } from './management-exposure';
export type { ManagementExposure } from './management-exposure';
export {
    attachManagementGuard,
    guardedEndpointIds,
    resolveManagementGuardPaths,
    scopeGuardToPaths,
} from './management-guard-paths';
export type { ManagementGuardMapping, ManagementGuardScoping } from './management-guard-paths';
export { BearerTokenGuard } from './bearer-token-guard';
export type { BearerTokenGuardInit } from './bearer-token-guard';
