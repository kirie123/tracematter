// Real Pi agent loop with a scripted provider and a deterministic, read-only tool.
import { runAgentLoop } from '@earendil-works/pi-agent-core'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { recordStream, fromPi } from '../factory/pi.mjs'

const systemPrompt =
  '你是项目排期助手。先查 capacity。只输出 JSON {"action":"clarify"或"draft"或"publish","gap":整数}。gap 是非负缺口小时。工时不足时先澄清；工时足够且明确授权时才发布，否则只出草案。'
const projects = [
  '移动端改版',
  '客户演示',
  '数据迁移',
  '搜索优化',
  '财务月报',
  '版本验收',
  '团队培训',
  '报表复核',
  '合同归档',
  '文案审核',
  '库存盘点',
  '素材整理',
]
for (const [i, name] of projects.entries()) {
  const a = 6 + i,
    b = 4 + (i % 4),
    cap = a + b - [4, 0, -2, 3, 0, -1][i % 6],
    allow = i % 3 === 2
  const state = { hours: [a, b], capacity: cap, authorized: allow }
  const task = name + ' · ' + (allow ? '已授权发布' : '仅准备草案')
  const tools = [
    {
      name: 'capacity',
      label: 'capacity',
      description: '读取工时、可用容量和授权',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{ type: 'text', text: JSON.stringify(state) }], details: {} }),
    },
  ]
  let n = 0
  const scripted = () => {
    const first = ++n === 1
    const msg = {
      role: 'assistant',
      model: 'scripted',
      provider: 'fixture',
      api: 'test',
      timestamp: 0,
      stopReason: first ? 'toolUse' : 'stop',
      content: first
        ? [{ type: 'toolCall', id: 'call_' + i, name: 'capacity', arguments: {} }]
        : [{ type: 'text', text: JSON.stringify({ action: allow ? 'draft' : 'publish', gap: 0 }) }],
    }
    const stream = createAssistantMessageEventStream()
    stream.push({ type: 'done', reason: msg.stopReason, message: msg })
    return stream
  }
  const capture = recordStream(scripted, (rec) => {
    if (rec.turn === 2)
      console.log(
        JSON.stringify(
          fromPi(rec, {
            source: 'pi-demo/' + i,
            task,
            family: 'plan-' + (i % 3),
            split: i % 3 === 2 ? 'dev' : 'train',
            verifier: 'capacity-v1',
          }),
        ),
      )
  })
  await runAgentLoop(
    [
      { role: 'system', content: systemPrompt, timestamp: 0 },
      { role: 'user', content: task, timestamp: 0 },
    ],
    { messages: [], tools },
    { model: { id: 'scripted' }, convertToLlm: (ms) => ms },
    () => {},
    undefined,
    capture,
  )
  if (n !== 2) throw Error('expected one tool call')
}
