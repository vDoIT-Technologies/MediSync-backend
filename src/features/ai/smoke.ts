import { generateText } from 'ai'
import { env } from '../../config/env.js'
import { getChatLanguageModel, resolveLlmConfig } from './model.js'

async function main() {
  if (!env.LLM_API_KEY) {
    console.log(JSON.stringify({ status: 'error', error: 'LLM_API_KEY is not set' }))
    process.exit(1)
  }

  const config = resolveLlmConfig()
  try {
    const { model, provider, modelId } = getChatLanguageModel()
    await generateText({
      model,
      prompt: 'Reply with OK.',
      timeout: 15_000,
    })
    console.log(JSON.stringify({ provider, model: modelId, status: 'success' }))
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.log(
      JSON.stringify({
        provider: config.provider,
        model: config.model,
        status: 'error',
        error: message,
      }),
    )
    process.exit(1)
  }
}

main()
