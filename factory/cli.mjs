#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createReadStream,
  readFileSync,
  mkdirSync,
  writeSync,
  openSync,
  closeSync,
  renameSync,
  rmSync,
  mkdtempSync,
  existsSync,
} from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { openStore, check, job, sample, hash } from './core.mjs'
import { fromPi, fromHarbor } from './pi.mjs'
import { audit } from './audit.mjs'
import { serve } from './serve.mjs'

const print = (x) => console.log(JSON.stringify(x))
const help = `TraceMatter | Node 24 | --db PATH --actor NAME
 import FILE.jsonl              one decision per line, "-" reads stdin
 capture FILE.jsonl             Pi recordStream output with meta
 harbor FILE.json TURN FAMILY SPLIT TASK
 list [STATUS] | show ID [REV] | events [ID]
 edit|submit|verify|evidence|approve|return FILE.jsonl
 jobs [train|dev|test|all]      pending teacher jobs on stdout
 checks [train|dev|test|all]    pending checks and digests
 preview ID [sft|dpo]           inspect student payload
 audit                          inspect SFT coverage and held-out overlap
 export NEW_DIR [sft|dpo]       approved train only + separate manifest
 serve [PORT]                   local workbench (default 4317)
Use JSONL {id,revision,...}. See docs/CLI.md for contracts.`

async function main() {
  const {
    positionals: [cmd, a, b, c, d, e],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      actor: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (!cmd || values.help || cmd === 'help') return console.log(help)
  const actor = values.actor || process.env.USERNAME || process.env.USER || 'local'
  const store = openStore(resolve(values.db || process.env.TM_DB || '.tracematter/main.db'))
  if (cmd === 'serve') return serve(store, Number(a || 4317), actor)
  try {
    if (cmd === 'audit') {
      const report = audit(store)
      print(report)
      if (report.errors.length) process.exitCode = 1
      return
    }
    if (cmd === 'harbor') {
      const input = JSON.parse(readFileSync(a, 'utf8').replace(/^\uFEFF/, ''))
      return print(
        store.ingest(
          fromHarbor(input, Number(b), {
            family: c,
            split: d,
            task: e,
            source: 'harbor/' + input.task_id + '/' + input.seed,
          }),
          actor,
        ),
      )
    }
    if (cmd === 'show') return print(b ? store.snapshot(a, Number(b)) : store.get(a))
    if (cmd === 'events') return store.events(a).forEach(print)
    if (cmd === 'preview') return print(sample(store.get(a), b))
    if (cmd === 'list' || cmd === 'jobs' || cmd === 'checks') {
      if (cmd !== 'list') check(['train', 'dev', 'test', 'all'].includes(a || 'train'), '未知分区')
      for (const r of store.rows(cmd === 'list' ? a : cmd === 'jobs' ? 'rewrite' : 'verify')) {
        if (cmd !== 'list' && a !== 'all' && r.split !== (a || 'train')) continue
        if (cmd === 'jobs') print(job(r))
        else if (cmd === 'checks')
          print({
            id: r.id,
            revision: r.revision,
            verifier: r.verifier,
            digest: hash(sample(r)),
            ...sample(r),
          })
        else print({ id: r.id, revision: r.revision, status: r.status, task: r.task, split: r.split })
      }
      return
    }
    if (cmd === 'export') {
      check(a && !existsSync(a), '请指定尚不存在的输出目录')
      check(!b || ['sft', 'dpo'].includes(b), '格式须为 sft 或 dpo')
      const dir = dirname(resolve(a))
      mkdirSync(dir, { recursive: true })
      const tmp = mkdtempSync(join(dir, '.tm-stage-'))
      let count = 0
      try {
        let data, meta
        try {
          data = openSync(join(tmp, 'data.jsonl'), 'wx')
          meta = openSync(join(tmp, 'manifest.jsonl'), 'wx')
          for (const row of store.release(b || 'sft')) {
            writeSync(data, JSON.stringify(row.data) + '\n')
            writeSync(meta, JSON.stringify(row.meta) + '\n')
            count++
          }
        } finally {
          if (data !== undefined) closeSync(data)
          if (meta !== undefined) closeSync(meta)
        }
        check(count, '没有已通过的训练样本')
        // Windows indexers may briefly hold a handle on a newly written file.
        for (let i = 0; ; i++) {
          check(!existsSync(a), '目标目录已存在')
          try {
            renameSync(tmp, a)
            break
          } catch (err) {
            if (i >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err
            await delay(50 * 2 ** i)
          }
        }
      } catch (err) {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 4 })
        throw err
      }
      return print({ directory: a, count })
    }
    check(
      a && ['import', 'capture', 'edit', 'submit', 'verify', 'evidence', 'approve', 'return'].includes(cmd),
      help,
    )
    let line = 0,
      ok = 0,
      errors = 0
    const input = a === '-' ? process.stdin : createReadStream(a, { encoding: 'utf8' })
    for await (const raw of createInterface({ input, crlfDelay: Infinity })) {
      line++
      if (!raw.trim()) continue
      try {
        const v = JSON.parse(raw.trim())
        if (cmd === 'import' || cmd === 'capture')
          print(store.ingest(cmd === 'capture' ? fromPi(v, v.meta) : v, actor))
        else {
          const r = store.mutate(cmd, v, actor)
          print({ id: r.id, revision: r.revision, status: r.status, reason: r.reason })
        }
        ok++
      } catch (err) {
        console.error(JSON.stringify({ line, error: err.message }))
        errors++
      }
    }
    console.error(JSON.stringify({ ok, errors }))
    if (errors) process.exitCode = 1
  } finally {
    store.close()
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
