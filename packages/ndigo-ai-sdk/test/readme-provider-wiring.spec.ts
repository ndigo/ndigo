/**
 * README provider wiring: the documented `@ai-sdk/openai-compatible` +
 * `aiSdkModel` composition (the Getting Started fence) stays type-valid across
 * dependency bumps — a provider-package API rename breaks this spec before it
 * breaks a copy-pasted example.
 */
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { describe, expect, it } from 'vitest';
import { AISDKModel, aiSdkModel } from '../src';

describe('README provider wiring', () => {
    it('feeds createOpenAICompatible through aiSdkModel', () => {
        const provider = createOpenAICompatible({ name: 'lmstudio', baseURL: 'http://127.0.0.1:1234/v1' });
        const model = aiSdkModel(provider.chatModel('qwen3'), { provider: 'lmstudio', model: 'qwen3' });
        expect(model).toBeInstanceOf(AISDKModel);
    });
});
