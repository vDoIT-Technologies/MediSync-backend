import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createXai } from '@ai-sdk/xai'
import type { LanguageModel } from 'ai'
import { env } from '../../config/env.js'

export type LlmProvider = 'openai' | 'gemini' | 'anthropic' | 'xai'

export const DEFAULT_LLM_MODELS: Record<LlmProvider, string> = {
  openai: 'gpt-6-luna',
  gemini: 'gemini-3.5-flash-lite',
  anthropic: 'claude-haiku-5-5',
  xai: 'grok-4.3',
}

/**
 * Detects LLM provider from API key prefix in strict priority order:
 * 1. "sk-ant-" -> anthropic
 * 2. "xai-"    -> xai
 * 3. "AIza" or "AQ." -> gemini
 * 4. "sk-"     -> openai
 */
export function detectLlmProviderFromKey(apiKey: string): LlmProvider | null {
  const key = apiKey.trim()
  if (!key) return null
  if (key.startsWith('sk-ant-')) return 'anthropic'
  if (key.startsWith('xai-')) return 'xai'
  if (key.startsWith('AIza') || key.startsWith('AQ.')) return 'gemini'
  if (key.startsWith('sk-')) return 'openai'
  return null
}

export interface ResolvedLlmConfig {
  provider: LlmProvider
  model: string
  apiKey: string
}

export function resolveLlmConfig(overrides?: {
  apiKey?: string
  provider?: LlmProvider
  model?: string
}): ResolvedLlmConfig {
  const apiKey = (overrides?.apiKey ?? env.LLM_API_KEY ?? '').trim()
  if (!apiKey) {
    throw new Error('LLM_API_KEY is required when CHATBOT_ENABLED=true')
  }

  const explicitProvider = overrides?.provider ?? env.LLM_PROVIDER
  const provider = explicitProvider ?? detectLlmProviderFromKey(apiKey)

  if (!provider) {
    throw new Error(
      'Unable to detect LLM provider from LLM_API_KEY prefix. Please set LLM_PROVIDER (openai | gemini | anthropic | xai) in .env.',
    )
  }

  const explicitModel = (overrides?.model ?? env.LLM_MODEL ?? '').trim()
  const model = explicitModel || DEFAULT_LLM_MODELS[provider]

  return { provider, model, apiKey }
}

export function getChatLanguageModel(overrides?: {
  apiKey?: string
  provider?: LlmProvider
  model?: string
}): { model: LanguageModel; provider: LlmProvider; modelId: string } {
  const { provider, model, apiKey } = resolveLlmConfig(overrides)

  switch (provider) {
    case 'openai': {
      const openai = createOpenAI({ apiKey })
      return { model: openai(model), provider, modelId: model }
    }
    case 'gemini': {
      const google = createGoogleGenerativeAI({ apiKey })
      return { model: google(model), provider, modelId: model }
    }
    case 'anthropic': {
      const anthropic = createAnthropic({ apiKey })
      return { model: anthropic(model), provider, modelId: model }
    }
    case 'xai': {
      const xai = createXai({ apiKey })
      return { model: xai(model), provider, modelId: model }
    }
  }
}
