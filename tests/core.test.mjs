import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { openStore, hash, sample, job } from '../factory/core.mjs'
import { fromHarbor, fromPi, recordStream } from '../factory/pi.mjs'

const [src, other] = readFileSync('examples/decisions.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s))
const edit = { category: 'capacity', evidence: 'capacity', feedback: 'TEACHER_PRIVATE' }
const candidate = '{"action":"clarify","gap":4}'
const approval = { realizable: true, detail: 'visible capacity' }
function fixture(t, input = src) {
  const db = openStore(':memory:')
  t.after(() => db.close())
  const { id } = db.ingest(input, 'pi')
  const step = (op, args = {}) => db.mutate(op, { id, revision: db.get(id).revision, ...args }, 'expert')
  return { db, id, step }
}
test('clean prefix and DPO match, stale submissions and self-copies rejected', (t) => {
  const { db, id, step } = fixture(t)
  const r = step('edit', edit)
  assert.equal(job(r).feedback, edit.feedback)
  assert.throws(() => step('submit', { candidate: src.original }))
  assert.equal(db.get(id).revision, 2)
  step('submit', { candidate })
  assert.throws(() => step('submit', { revision: 2, candidate }), /过期/)
  assert.throws(() => step('approve', approval))
  step('verify')
  assert.throws(() => step('approve', { detail: 'no check' }))
  step('approve', approval)
  const [{ data, meta }] = [...db.release('sft')]
  assert.deepEqual(data.prompt, src.history)
  assert.equal(data.completion[0].content, candidate)
  assert(!JSON.stringify(data).includes('TEACHER_PRIVATE'))
  assert.equal(meta.digest, hash(data))
  const pair = [...db.release('dpo')][0].data
  assert.deepEqual(pair.chosen, data.completion)
  assert.deepEqual(pair.rejected, [src.original])
  step('edit', { ...edit, candidate })
  assert.equal(db.get(id).proof, null)
  assert.equal(db.snapshot(id, 5).status, 'approved')
  assert.equal([...db.release('sft')].length, 0)
  assert.equal(db.events(id).length, 6)
})
test('wrong but well-formed actions fail, decision can be returned', (t) => {
  const { step } = fixture(t)
  step('edit', { ...edit, candidate: '{}' })
  assert.equal(step('verify').status, 'returned')
  assert.throws(() => step('approve', approval))
  assert.equal(step('return', { detail: 'review' }).reason, 'review')
})
test('approval does not override dev partition', (t) => {
  const { db, step } = fixture(t, { ...src, split: 'dev' })
  step('edit', { ...edit, candidate })
  step('verify')
  step('approve', approval)
  assert.deepEqual([...db.release('sft')], [])
})
test('deduplication, family and visible input isolation', (t) => {
  const { db } = fixture(t)
  assert.equal(db.ingest(src, 'pi').duplicate, true)
  assert.throws(() => db.ingest({ ...src, original: 'changed' }, 'a'), /冲突/)
  assert.throws(() => db.ingest({ ...other, family: src.family, split: 'dev' }, 'a'), /跨区/)
  assert.throws(() => db.ingest({ ...src, source: 'new', family: 'other', split: 'test' }, 'a'), /跨区/)
})
test('reject missing tool result, forged evidence, duplicate calls, guidance echo', (t) => {
  const { db, step } = fixture(t)
  assert.throws(() => db.ingest({ ...src, history: src.history.slice(0, -1) }, 'm'))
  assert.throws(() => db.ingest({ ...src, history: [...src.history, src.history.at(-1)] }, 'm'))
  assert.throws(() => step('edit', { ...edit, evidence: 'INVISIBLE' }))
  assert.throws(() => step('edit', { ...edit, candidate: edit.feedback }))
  assert.throws(() => step('edit', { ...edit, candidate: src.history[2] }))
})
test('external evidence must match the actual candidate and revision', (t) => {
  const { step } = fixture(t, { ...src, verifier: 'external' })
  const s = step('edit', { ...edit, candidate })
  assert.throws(() => step('verify'))
  const proof = { version: 'v1', pass: true, detail: 'replayed' }
  assert.throws(() => step('evidence', { ...proof, digest: 'wrong' }))
  assert.equal(step('evidence', { ...proof, digest: hash(sample(s)) }).status, 'review')
})
test('Pi snapshot is captured before provider mutation, options never saved', async () => {
  let called = 0
  const msg = { role: 'assistant', content: [{ type: 'text', text: 'x' }] }
  const stream = recordStream(
    (_, ctx) => {
      ctx.messages[0].content = 'changed'
      return { result: async () => msg }
    },
    (record) => {
      called++
      assert.equal(fromPi(record, {}).history[0].content, 'hello')
      assert(!JSON.stringify(record).includes('SECRET'))
    },
  )
  const s = await stream(
    { id: 'abc' },
    { messages: [{ role: 'user', content: 'hello' }] },
    { apiKey: 'SECRET' },
  )
  assert.equal(await s.result(), msg)
  await s.result()
  assert.equal(called, 1)
})
test('Harbor isolates one request and excludes future turns', () => {
  const input = {
    training_trace: {
      turns: [
        { request: { messages: src.history }, response: { text: 'A', finish_reason: 'stop' } },
        { private: 'LATER' },
      ],
    },
  }
  assert(!JSON.stringify(fromHarbor(input, 1, {})).includes('LATER'))
  assert.throws(() => fromHarbor(input, 3, {}))
})
test('CLI streams partial failures, retries and creates atomic release', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function cli(args, input, expected = 0) {
    const p = spawnSync(process.execPath, ['factory/cli.mjs', '--db', join(dir, 'test.db'), ...args], {
      input,
      encoding: 'utf8',
    })
    assert.equal(p.status, expected, p.stderr)
    return p.stdout.trim() && JSON.parse(p.stdout)
  }
  const id = cli(['import', '-'], JSON.stringify(src) + '\n{', 1).id
  assert(cli(['import', '-'], JSON.stringify(src)).duplicate)
  cli(['edit', '-'], JSON.stringify({ id, revision: 1, ...edit, candidate }))
  cli(['verify', '-'], JSON.stringify({ id, revision: 2 }))
  cli(['approve', '-'], JSON.stringify({ id, revision: 3, ...approval }))
  const dev = cli(['import', '-'], JSON.stringify({ ...other, split: 'dev', family: 'held-out' }))
  cli(['edit', '-'], JSON.stringify({ id: dev.id, revision: 1, ...edit }))
  assert.equal(cli(['jobs']), '')
  assert.equal(cli(['jobs', 'dev']).id, dev.id)
  const path = join(dir, 'dpo')
  assert.equal(cli(['export', path, 'dpo']).count, 1)
  assert(JSON.parse(readFileSync(join(path, 'data.jsonl'))).chosen)
  cli(['export', path, 'dpo'], undefined, 1)
})

test('capacity verifier rejects ambiguous duplicate fields, including escaped names', (t) => {
  for (const content of [
    '{"action":"publish","action":"clarify","gap":4}',
    '{"action":"clarify","gap":0,"gap":4}',
    '{"\\u0061ction":"publish","action":"clarify","gap":4}',
  ]) {
    const { step } = fixture(t)
    step('edit', { ...edit, candidate: content })
    assert.equal(step('verify').status, 'returned')
  }
  const { step } = fixture(t)
  step('edit', { ...edit, candidate: '{ "gap": 4, "action": "clarify" }' })
  assert.equal(step('verify').status, 'review')
})

test('audit checks student targets and detects held-out overlap under new tool IDs', async (t) => {
  const { audit } = await import('../factory/audit.mjs')
  const { db, step } = fixture(t)
  step('edit', { ...edit, candidate })
  step('verify')
  step('approve', approval)
  const report = audit(db)
  assert.deepEqual(report.errors, [])
  assert.equal(report.toolTargets, 0)
  assert.equal(report.actions.clarify, 1)
  assert(report.warnings.some((w) => w.code === 'no_tool_call_targets'))
  assert(report.warnings.some((w) => w.action === 'draft'))
  const clone = structuredClone(src)
  clone.history[2].tool_calls[0].id = clone.history[3].tool_call_id = 'other-id'
  db.ingest({ ...clone, source: 'other', family: 'second', split: 'dev' }, 'pi')
  assert.equal(audit(db).errors[0].code, 'heldout_overlap')
})
