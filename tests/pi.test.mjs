import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { openStore } from '../factory/core.mjs'
import { recordStream, fromPi } from '../factory/pi.mjs'

test('Pi Agent executes the scheduling tool and reproduces all public decisions', () => {
  const parse = (text) =>
    text
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
  const live = parse(execFileSync(process.execPath, ['examples/pi-demo.mjs'], { encoding: 'utf8' }))
  assert.equal(live.length, 12)
  assert.deepEqual(live, parse(readFileSync('examples/decisions.jsonl', 'utf8')))
  const store = openStore(':memory:')
  try {
    for (const row of live) {
      assert.ok(row.history[0].content.includes('clarify'))
      assert.equal(row.tools[0].function.name, 'capacity')
      assert.equal(row.history.at(-1).role, 'tool')
      store.ingest(row, 'pi')
    }
    assert.equal(store.get('831da8fa38c3541d').source, 'pi-demo/0')
  } finally {
    store.close()
  }
})

test('Pi capture respects changes to the tools available at the current turn', async () => {
  const tool = (name) => ({ name, description: name, parameters: { type: 'object', properties: {} } })
  const capture = recordStream(
    () => ({ result: async () => ({ role: 'assistant', content: 'OK', stopReason: 'stop' }) }),
    (record) =>
      assert.deepEqual(
        fromPi(record, {}).tools.map((t) => t.function.name),
        ['read'],
      ),
  )
  const stream = await capture(
    { id: 'stub' },
    {
      messages: [
        { role: 'system', content: 'initial', toolsAdded: [tool('write')] },
        {
          role: 'system',
          content: 'read only',
          toolsRemoved: [{ name: 'write' }],
          toolsAdded: [tool('read')],
        },
        { role: 'user', content: 'hello' },
      ],
    },
  )
  await stream.result()
})

test('Pi keeps thinking on the live stream but removes it from both capture directions', async () => {
  const thinking = { type: 'thinking', thinking: 'PRIVATE', thinkingSignature: 'PRIVATE' }
  const reply = {
    role: 'assistant',
    content: [thinking, { type: 'text', text: 'ok', textSignature: 'PRIVATE' }],
  }
  const context = {
    messages: [
      {
        role: 'assistant',
        content: [
          thinking,
          { type: 'toolCall', id: 'id', name: 'read', arguments: {}, thoughtSignature: 'PRIVATE' },
        ],
      },
    ],
  }
  let saved
  const capture = recordStream(
    (m, c) => {
      assert.equal(c.messages[0].content[0], thinking)
      return { result: async () => reply }
    },
    (record) => {
      saved = record
    },
  )
  const live = await (await capture({ id: 'stub' }, context)).result()
  assert.equal(live.content[0], thinking)
  assert(!JSON.stringify(saved).includes('PRIVATE'))
  assert.equal(fromPi(saved, {}).history[0].tool_calls[0].function.name, 'read')
  assert.equal(fromPi(saved, {}).original.content, 'ok')
})

test('Pi skips incomplete responses and rejects unsupported multimodal input', async () => {
  for (const stopReason of ['aborted', 'error', 'length']) {
    const capture = recordStream(
      () => ({ result: async () => ({ stopReason }) }),
      () => assert.fail('incomplete response'),
    )
    await (await capture({ id: 'stub' }, { messages: [] })).result()
  }
  assert.throws(() => fromPi({ request: { messages: [{ role: 'user', content: [{ type: 'image' }] }] } }, {}))
})
