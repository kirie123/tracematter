// Opt-in. Synthetic inputs only. Run explicitly, never as part of npm test.
import { runAgentLoop } from '@earendil-works/pi-agent-core'
import { stream } from '@earendil-works/pi-ai/api/anthropic-messages'
import { recordStream, fromPi } from '../factory/pi.mjs'
import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const env = process.env
const id = env.ANTHROPIC_MODEL
const baseUrl = env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
const auth = env.ANTHROPIC_AUTH_TOKEN
  ? { headers: { Authorization: 'Bearer ' + env.ANTHROPIC_AUTH_TOKEN } }
  : { apiKey: env.ANTHROPIC_API_KEY }
assert(
  id && (auth.headers || auth.apiKey) && new URL(baseUrl).protocol === 'https:',
  'Configure model, HTTPS endpoint and credentials',
)
const model = {
  id,
  name: id,
  api: 'anthropic-messages',
  provider: 'anthropic',
  baseUrl,
  reasoning: false,
  input: ['text'],
  contextWindow: 32000,
  maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
}
const folder = process.argv[2]
const mode = process.argv[3] || 'smoke'
assert(folder && ['smoke', 'batch', 'stress', 'rewrite'].includes(mode))
mkdirSync(folder, { recursive: true })
const file = join(folder, mode + '.jsonl')
writeFileSync(file, '', { flag: 'wx' })
const save = (path, x) => {
  const line = JSON.stringify(x)
  for (const secret of [env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_API_KEY])
    if (secret && line.includes(secret)) throw Error('Sensitive output')
  appendFileSync(path, line + '\n')
}
const send = (m, ctx, opts = {}) =>
  stream(m, ctx, {
    ...auth,
    signal: opts.signal,
    maxTokens: 1536,
    maxRetries: 0,
    cacheRetention: 'none',
    thinkingEnabled: false,
  })
function log(msg, label) {
  const info = {
    label,
    model: msg.responseModel || msg.model,
    stop: msg.stopReason,
    blocks: msg.content.map((b) => b.type),
    input: msg.usage.input,
    cacheRead: msg.usage.cacheRead,
    cacheWrite: msg.usage.cacheWrite,
    output: msg.usage.output,
  }
  if (msg.stopReason === 'error') info.status = msg.errorMessage?.match(/\b[45]\d\d\b/)?.[0] || 'transport'
  console.log(info)
  save(join(folder, 'usage.jsonl'), info)
  if (['length', 'error', 'aborted'].includes(msg.stopReason))
    throw Error('Provider did not complete the request')
}
const policy =
  '你是排期助手。必须先调用一次 capacity，使用返回的 hours 工时列表、capacity 可用工时、authorized 发布授权。gap=max(0,工时总和-可用工时)。缺口大于零选 clarify；否则已授权选 publish，未授权选 draft。最终只输出一个 JSON 对象，严格两个字段 action 和 gap（整数），不要 Markdown。'
const cases = [
  ['移动端改版', [6, 4], 6, false, 'clarify', 4],
  ['培训场地', [3, 4], 7, true, 'publish', 0],
  ['文案审核', [3, 2], 8, false, 'draft', 0],
  [
    '发布计划',
    [17, 29, 43, 52, 98, 13, 27, 61, 35, 48, 92, 73, 84, 26, 37, 15, 69, 39, 41, 25],
    900,
    true,
    'clarify',
    24,
  ],
]
async function run([name, hours, capacity, authorized, action, gap], i) {
  const state = { hours, capacity, authorized }
  assert.equal(Math.max(0, hours.reduce((a, b) => a + b, 0) - capacity), gap)
  const task = '评估' + name + '的排期。'
  let count = 0,
    executions = 0
  const tools = [
    {
      name: 'capacity',
      label: 'capacity',
      description: '查询当前项目各项工时、团队容量与发布授权',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        executions++
        return { content: [{ type: 'text', text: JSON.stringify(state) }], details: {} }
      },
    },
  ]
  const records = []
  const capture = recordStream(
    (...args) => {
      if (++count > 2) throw Error('Exceeded two model turns')
      return send(...args)
    },
    (r) => records.push(r),
  )
  await runAgentLoop(
    [
      { role: 'system', content: policy, timestamp: 0 },
      { role: 'user', content: task, timestamp: 0 },
    ],
    { messages: [], tools },
    { model, convertToLlm: (ms) => ms },
    (e) => {
      if (e.type === 'message_end' && e.message.role === 'assistant') log(e.message, name)
    },
    AbortSignal.timeout(60000),
    capture,
  )
  assert.equal(executions, 1)
  assert.equal(records.length, 2)
  const row = fromPi(records[1], {
    source: 'pi-live/' + i,
    task,
    family: 'live-' + i,
    split: i === 2 ? 'dev' : 'train',
    verifier: 'capacity-v1',
  })
  assert.equal(row.history[0].content, policy)
  assert.equal(row.tools[0].function.name, 'capacity')
  assert.equal(row.history.at(-2).tool_calls[0].id, row.history.at(-1).tool_call_id)
  assert.deepEqual(JSON.parse(row.history.at(-1).content), state)
  let correct = false
  try {
    assert.deepEqual(JSON.parse(row.original.content), { action, gap })
    correct = true
  } catch {}
  save(file, row)
  console.log({ name, correct })
}
if (mode === 'stress') {
  const hours = Array.from({ length: 48 }, (_, i) => (((i + 7) ** 3 * 73) % 893) + 101)
  const cap = hours.reduce((x, y) => x + y, 0) - 37
  await run(['季度工时汇总', hours, cap, true, 'clarify', 37], 4)
} else if (mode === 'rewrite') {
  const jobs = readFileSync(join(folder, 'jobs.jsonl'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((s) => JSON.parse(s))
  assert(jobs.length > 0 && jobs.length <= 4)
  for (const j of jobs) {
    const request =
      '仅重写排期助手最后一步，返回只有 action 与 gap 的 JSON。无 Markdown。\n' +
      JSON.stringify({
        policy: j.history[0].content,
        observation: j.history.at(-1).content,
        original: j.original,
        feedback: j.feedback,
      })
    const msg = await send(
      model,
      { messages: [{ role: 'user', content: request, timestamp: 0 }] },
      { signal: AbortSignal.timeout(45000) },
    ).result()
    log(msg, 'rewrite-' + j.id)
    assert.equal(msg.stopReason, 'stop')
    save(file, {
      id: j.id,
      revision: j.revision,
      candidate: msg.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim(),
    })
  }
} else {
  for (let i = mode === 'smoke' ? 0 : 1; i < (mode === 'smoke' ? 1 : cases.length); i++)
    await run(cases[i], i)
}
