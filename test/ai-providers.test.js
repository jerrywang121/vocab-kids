import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'
import * as providers from '../src/api/providers.js'

let server
let convertWordsToCards
let listModels
let useSettingsStore

before(async () => {
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  })
  ;({ convertWordsToCards, listModels } = await server.ssrLoadModule('/src/api/ai.js'))
  ;({ useSettingsStore } = await server.ssrLoadModule('/src/stores/useSettingsStore.js'))
})

after(async () => {
  await server?.close()
})

function configure(provider, overrides = {}) {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  settings.updateSettings({
    aiProvider: provider,
    aiApiKey: 'test-key',
    aiApiUrl: '',
    aiModel: '',
    aiCallsPerMinute: 0,
    ...overrides,
  })
  return settings
}

test('Cohere reads text from its v2 message content', async t => {
  configure('cohere')
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: 'response-id',
      finish_reason: 'COMPLETE',
      message: { role: 'assistant', content: [{ type: 'text', text: '[{"word":"cat"}]' }] },
      usage: { tokens: { input_tokens: 10, output_tokens: 10 } },
    }),
  }))

  const cards = await convertWordsToCards(['cat'])
  assert.equal(cards[0].word, 'cat')
})

test('Ollama uses the user-supplied server for both model listing and chat', async t => {
  configure('ollama', { aiApiUrl: 'http://example.test:11434/', aiModel: 'my-model' })
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push(url)
    return {
      ok: true,
      status: 200,
      json: async () => options.method === 'POST'
        ? { choices: [{ message: { content: '[{"word":"cat"}]' } }] }
        : { data: [{ id: 'my-model' }] },
    }
  })

  const models = await listModels({ aiProvider: 'ollama', aiApiUrl: 'http://example.test:11434/' })
  const cards = await convertWordsToCards(['cat'])
  assert.equal(models[0].id, 'my-model')
  assert.equal(cards[0].word, 'cat')
  assert.deepEqual(urls, [
    'http://example.test:11434/v1/models',
    'http://example.test:11434/v1/chat/completions',
  ])
})

test('fixed provider URLs ignore stale custom URLs', async t => {
  configure('openai', { aiApiUrl: 'https://other.example' })
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push(url)
    return { ok: true, status: 200, json: async () => options.method === 'POST'
      ? { choices: [{ message: { content: '[{"word":"cat"}]' } }] }
      : { data: [{ id: 'gpt-4o-mini' }] } }
  })

  await listModels({ aiProvider: 'openai', aiApiKey: 'test-key', aiApiUrl: 'https://other.example' })
  await convertWordsToCards(['cat'])
  assert.deepEqual(urls, ['https://api.openai.com/v1/models', 'https://api.openai.com/v1/chat/completions'])
})

test('Fireworks chat uses its documented inference endpoint', async t => {
  configure('fireworks', { aiModel: 'accounts/fireworks/models/kimi-k3' })
  let requestUrl
  t.mock.method(globalThis, 'fetch', async url => {
    requestUrl = url
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '[{"word":"cat"}]' } }] }) }
  })
  await convertWordsToCards(['cat'])
  assert.equal(requestUrl, 'https://api.fireworks.ai/inference/v1/chat/completions')
})

test('Fireworks lists serverless models across catalog pages', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    const page = new URL(url).searchParams.get('pageToken')
    return { ok: true, json: async () => page
      ? { models: [{ name: 'accounts/fireworks/models/model-b', displayName: 'Model B' }] }
      : { models: [{ name: 'accounts/fireworks/models/model-a', displayName: 'Model A' }], nextPageToken: 'next-page' } }
  })
  const models = await listModels({ aiProvider: 'fireworks', aiApiKey: 'test-key' })
  assert.deepEqual(models.map(model => model.id), ['accounts/fireworks/models/model-a', 'accounts/fireworks/models/model-b'])
  assert.equal(new URL(requests[0].url).origin + new URL(requests[0].url).pathname, 'https://api.fireworks.ai/v1/accounts/fireworks/models')
  assert.equal(new URL(requests[0].url).searchParams.get('filter'), 'supports_serverless=true')
  assert.equal(new URL(requests[1].url).searchParams.get('pageToken'), 'next-page')
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-key')
})

test('Anthropic requests include the documented direct browser access header', async t => {
  configure('anthropic')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    return { ok: true, status: 200, json: async () => options.method === 'POST'
      ? { content: [{ type: 'text', text: '[{"word":"cat"}]' }] }
      : { data: [{ id: 'claude-haiku-4-5-20251001' }] } }
  })
  await listModels({ aiProvider: 'anthropic', aiApiKey: 'test-key' })
  await convertWordsToCards(['cat'])
  for (const { options } of requests) {
    assert.equal(options.headers['anthropic-dangerous-direct-browser-access'], 'true')
    assert.equal(options.headers['x-api-key'], 'test-key')
  }
})

test('MiniMax sends a token budget and lists models with the documented API key header', async t => {
  configure('minimax')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    return { ok: true, status: 200, json: async () => options.method === 'POST'
      ? { content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: '[{"word":"cat"}]' }] }
      : { data: [{ id: 'MiniMax-M3', type: 'model', display_name: 'MiniMax-M3', created_at: '2026-06-01T00:00:00Z' }], has_more: false } }
  })
  const models = await listModels({ aiProvider: 'minimax', aiApiKey: 'test-key' })
  const cards = await convertWordsToCards(['cat'])
  assert.equal(cards[0].word, 'cat')
  assert.equal(models[0].id, 'MiniMax-M3')
  assert.equal(requests[0].url, 'https://api.minimax.io/anthropic/v1/models')
  assert.equal(requests[0].options.headers['x-api-key'], 'test-key')
  assert.equal(requests[1].options.headers.Authorization, 'Bearer test-key')
  assert.equal(JSON.parse(requests[1].options.body).max_tokens, 4096)
})

test('Cohere fetches chat models from the v1 models endpoint', async t => {
  let url
  t.mock.method(globalThis, 'fetch', async requestUrl => {
    url = requestUrl
    return { ok: true, json: async () => ({ models: [{ name: 'command-a-03-2025', endpoints: ['chat'] }] }) }
  })
  const models = await listModels({ aiProvider: 'cohere', aiApiKey: 'test-key' })
  assert.equal(new URL(url).pathname, '/v1/models')
  assert.equal(models[0].id, 'command-a-03-2025')
})

test('Together accepts both documented and legacy model-list responses', async t => {
  let response = { object: 'list', data: [{ id: 'Qwen/Qwen3.5-9B', type: 'chat' }] }
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => response }))
  const settings = { aiProvider: 'together', aiApiKey: 'test-key' }
  assert.equal((await listModels(settings))[0].id, 'Qwen/Qwen3.5-9B')
  response = [{ id: 'Qwen/Qwen3.5-9B', type: 'chat' }]
  assert.equal((await listModels(settings))[0].id, 'Qwen/Qwen3.5-9B')
})

test('Perplexity lists models supported by the existing Sonar chat endpoint', async t => {
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('unexpected network request') })
  const models = await listModels({ aiProvider: 'perplexity', aiApiKey: 'test-key' })
  assert.equal(requests, 0)
  assert.deepEqual(models.map(model => model.id), ['sonar', 'sonar-pro', 'sonar-reasoning-pro', 'sonar-deep-research'])
})

const updatedDefaults = [
  ['openrouter', 'openrouter/free'],
  ['anthropic', 'claude-haiku-4-5-20251001'],
  ['gemini', 'gemini-3.5-flash'],
  ['vertex', 'google/gemini-3.5-flash'],
  ['groq', 'openai/gpt-oss-20b'],
  ['deepseek', 'deepseek-flash'],
  ['together', 'Qwen/Qwen3.5-9B'],
  ['xai', 'grok-4.3'],
  ['minimax', 'MiniMax-M3'],
]
for (const [provider, model] of updatedDefaults) {
  test(`${provider} uses its documented default model`, async t => {
    let submitted
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
      submitted = JSON.parse(options.body)
      return { ok: true, status: 200, json: async () => ({
        choices: [{ message: { content: '[{"word":"cat"}]' } }],
        content: [{ type: 'text', text: '[{"word":"cat"}]' }],
      }) }
    })
    configure(provider, { aiApiUrl: 'https://vertex.example' })
    await convertWordsToCards(['cat'])
    assert.equal(submitted.model, model, provider)
  })
}

test('a saved model overrides a provider default', async t => {
  configure('openrouter', { aiModel: 'my-saved-model' })
  let submitted
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    submitted = JSON.parse(options.body)
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '[{"word":"cat"}]' } }] }) }
  })
  await convertWordsToCards(['cat'])
  assert.equal(submitted.model, 'my-saved-model')
})

test('OpenRouter free router remains selectable even when omitted by the model API', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ data: [{ id: 'vendor/paid' }] }) }))
  const models = await listModels({ aiProvider: 'openrouter', aiApiKey: 'test-key' })
  assert.ok(models.some(model => model.id === 'openrouter/free'))
  assert.ok(models.some(model => model.id === 'vendor/paid'))
})

test('Ollama Cloud defaults to its official hosted API when no URL is supplied', async t => {
  configure('ollama-cloud', { aiModel: 'my-cloud-model' })
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push(url)
    return { ok: true, status: 200, json: async () => options.method === 'POST'
      ? { choices: [{ message: { content: '[{"word":"cat"}]' } }] }
      : { models: [{ name: 'my-cloud-model' }] } }
  })
  const models = await listModels({ aiProvider: 'ollama-cloud', aiApiKey: 'test-key' })
  await convertWordsToCards(['cat'])
  assert.deepEqual(models.map(model => model.id), ['my-cloud-model'])
  assert.deepEqual(urls, ['https://ollama.com/api/tags', 'https://ollama.com/v1/chat/completions'])
})

test('Vertex fallback models use currently documented Gemini IDs', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  const models = await listModels({ aiProvider: 'vertex', aiApiKey: 'test-key', aiApiUrl: 'https://vertex.example' })
  assert.ok(models.some(model => model.id === 'google/gemini-3.5-flash'))
  assert.ok(!models.some(model => /gemini-(1\.5|2\.0|2\.5)/.test(model.id)))
})

test('MiniMax model listing excludes models unsupported by its Anthropic-compatible endpoint', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ data: [
    { id: 'MiniMax-M3', type: 'model' },
    { id: 'MiniMax-M2.5', type: 'model' },
  ] }) }))
  const models = await listModels({ aiProvider: 'minimax', aiApiKey: 'test-key' })
  assert.deepEqual(models.map(model => model.id), ['MiniMax-M3'])
})

for (const [provider, first, second] of [
  ['anthropic', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-5'],
  ['minimax', 'MiniMax-M3', 'MiniMax-M3.1-Flash'],
]) {
  test(`${provider} follows model-list cursors only when more results exist`, async t => {
    const urls = []
    t.mock.method(globalThis, 'fetch', async url => {
      urls.push(url)
      const after = new URL(url).searchParams.get('after_id')
      return { ok: true, json: async () => after
        ? { data: [{ id: second }], has_more: false, last_id: second }
        : { data: [{ id: first }], has_more: true, last_id: first } }
    })
    const models = await listModels({ aiProvider: provider, aiApiKey: 'test-key' })
    assert.deepEqual(models.map(m => m.id).sort(), [first, second].sort())
    assert.equal(urls.length, 2)
    assert.equal(new URL(urls[1]).searchParams.get('after_id'), first)
  })
}

test('Azure uses the supplied deployment name rather than listing base model names', async t => {
  configure('azure', { aiApiUrl: 'https://resource.openai.azure.com/openai', aiModel: 'my-deployment' })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '[{"word":"cat"}]' } }] }) }
  })
  const models = await listModels({ aiProvider: 'azure', aiApiKey: 'test-key', aiApiUrl: 'https://resource.openai.azure.com/openai' })
  const cards = await convertWordsToCards(['cat'])
  assert.deepEqual(models, [])
  assert.equal(cards[0].word, 'cat')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://resource.openai.azure.com/openai/deployments/my-deployment/chat/completions?api-version=2024-10-21')
  assert.equal(requests[0].options.headers['api-key'], 'test-key')
  assert.equal('temperature' in JSON.parse(requests[0].options.body), false)
})

for (const model of ['o3', 'gpt-5.2', 'gpt-6.1']) {
  test(`OpenAI reasoning model ${model} does not receive an unsupported temperature`, async t => {
    configure('openai', { aiModel: model })
    let body
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
      body = JSON.parse(options.body)
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '[{"word":"cat"}]' } }] }) }
    })
    await convertWordsToCards(['cat'])
    assert.equal('temperature' in body, false)
  })
}

test('a saved model remains visible when absent from the fetched model list', () => {
  assert.equal(typeof providers.retainSelectedModel, 'function')
  const fetched = [{ id: 'new-model', name: 'New model' }]
  assert.deepEqual(providers.retainSelectedModel(fetched, 'saved-model'), [
    { id: 'saved-model', name: 'saved-model' },
    ...fetched,
  ])
  assert.deepEqual(providers.retainSelectedModel(fetched, 'new-model'), fetched)
  assert.deepEqual(providers.retainSelectedModel(fetched, ''), fetched)
})

test('DeepSeek uses its documented model and chat endpoints', async t => {
  configure('deepseek')
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push(url)
    return { ok: true, status: 200, json: async () => options.method === 'POST'
      ? { choices: [{ message: { content: '[{"word":"cat"}]' } }] }
      : { data: [{ id: 'deepseek-flash' }] } }
  })
  const models = await listModels({ aiProvider: 'deepseek', aiApiKey: 'test-key' })
  await convertWordsToCards(['cat'])
  assert.equal(models[0].id, 'deepseek-flash')
  assert.deepEqual(urls, ['https://api.deepseek.com/models', 'https://api.deepseek.com/chat/completions'])
})
