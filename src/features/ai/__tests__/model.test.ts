import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LLM_MODELS,
  detectLlmProviderFromKey,
  resolveLlmConfig,
} from '../model.js'

describe('features/ai/model (provider detection & defaults)', () => {
  it('detects anthropic before openai when key starts with sk-ant-', () => {
    expect(detectLlmProviderFromKey('sk-ant-api03-test123')).toBe('anthropic')
    expect(detectLlmProviderFromKey('sk-proj-test123')).toBe('openai')
  })

  it('detects xai and gemini prefixes', () => {
    expect(detectLlmProviderFromKey('xai-test123')).toBe('xai')
    expect(detectLlmProviderFromKey('AIzaSyTest123')).toBe('gemini')
    expect(detectLlmProviderFromKey('AQ.Test123')).toBe('gemini')
  })

  it('returns null for unknown key prefix', () => {
    expect(detectLlmProviderFromKey('unknown-key-123')).toBeNull()
    expect(detectLlmProviderFromKey('')).toBeNull()
  })

  it('throws clear error for unknown key when LLM_PROVIDER is not set', () => {
    expect(() =>
      resolveLlmConfig({ apiKey: 'custom-unknown-key', provider: undefined }),
    ).toThrow(/Please set LLM_PROVIDER/)
  })

  it('uses explicit provider and default models when model is blank', () => {
    expect(resolveLlmConfig({ apiKey: 'custom-key', provider: 'gemini', model: '' })).toEqual({
      provider: 'gemini',
      model: DEFAULT_LLM_MODELS.gemini,
      apiKey: 'custom-key',
    })
    expect(resolveLlmConfig({ apiKey: 'sk-test', model: '' })).toEqual({
      provider: 'openai',
      model: DEFAULT_LLM_MODELS.openai,
      apiKey: 'sk-test',
    })
    expect(resolveLlmConfig({ apiKey: 'sk-ant-test', model: '' })).toEqual({
      provider: 'anthropic',
      model: DEFAULT_LLM_MODELS.anthropic,
      apiKey: 'sk-ant-test',
    })
    expect(resolveLlmConfig({ apiKey: 'xai-test', model: '' })).toEqual({
      provider: 'xai',
      model: DEFAULT_LLM_MODELS.xai,
      apiKey: 'xai-test',
    })
  })
})
