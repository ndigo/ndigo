/**
 * Logging-configuration ownership: the process-global LoggerFactory is
 * configured by ROOT contexts only — a child or feature context refreshing
 * later must not reconfigure logging for unrelated contexts (ARC-03).
 */
import { describe, test, expect, afterEach } from 'vitest';
import { LoggerFactory, levelToSeverityNumber } from '@ndigo/log';
import { GenericApplicationContext } from '../src/generic-application-context';
import { StandardEnvironment } from '../src/environment';

function environmentWith(properties: Record<string, unknown>): StandardEnvironment {
    const environment = new StandardEnvironment();
    environment.getPropertySources().addLast('test', properties as never);
    return environment;
}

afterEach(() => {
    LoggerFactory.reset();
});

describe('logging configuration ownership (ARC-03)', () => {
    test('a root context configures the global factory from its environment', () => {
        const context = new GenericApplicationContext('root');
        context.setEnvironment(environmentWith({ 'logging.threshold': 'error' }));

        context.refresh();

        expect(LoggerFactory.effectiveLevel('anything')).toBe(levelToSeverityNumber('error'));
        context.close();
    });

    test('a child context refreshing later does not reconfigure global logging', () => {
        const parent = new GenericApplicationContext('parent');
        parent.setEnvironment(environmentWith({ 'logging.threshold': 'error' }));
        parent.refresh();
        expect(LoggerFactory.effectiveLevel('anything')).toBe(levelToSeverityNumber('error'));

        const child = parent.newChild('feature') as GenericApplicationContext;
        child.setEnvironment(environmentWith({ 'logging.threshold': 'debug' }));
        child.refresh();

        // The child's refresh must not retune the process-wide factory.
        expect(LoggerFactory.effectiveLevel('anything')).toBe(levelToSeverityNumber('error'));
        child.close();
        parent.close();
    });

    test('an invalid threshold value never fails the refresh and is not applied', () => {
        LoggerFactory.configure({ threshold: levelToSeverityNumber('info') });
        const context = new GenericApplicationContext('root');
        context.setEnvironment(environmentWith({ 'logging.threshold': 'not-a-level' }));

        expect(() => context.refresh()).not.toThrow();
        expect(LoggerFactory.effectiveLevel('anything')).toBe(levelToSeverityNumber('info'));
        context.close();
    });

    test('absent logging keys leave the current settings untouched', () => {
        LoggerFactory.configure({ threshold: levelToSeverityNumber('warn') });
        const context = new GenericApplicationContext('root');

        context.refresh();

        expect(LoggerFactory.effectiveLevel('anything')).toBe(levelToSeverityNumber('warn'));
        context.close();
    });
});
