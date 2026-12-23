import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { mkdirSync } from 'node:fs'

export function check(value, message) {
  if (!value) throw Error(message)
}
const nonempty = (s) => typeof s === 'string' && s.trim().length
const canonical = (x) =>
  JSON.stringify(x, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
export const hash = (x) => createHash('sha256').update(canonical(x)).digest('hex')
export const stages = ['guide', 'rewrite', 'verify', 'review', 'approved', 'returned']
const last = (a) => a[a.length - 1]

function message(m) {
  check(['system', 'user', 'assistant', 'tool'].includes(m?.role), '消息角色无效')
  check(
    typeof m.content === 'string' || (m.content == null && m.tool_calls?.length),
    '只接受文本消息或工具调用',
  )
  const out = { role: m.role, content: m.content ?? '' }
  if (m.role === 'tool') {
    check(nonempty(m.tool_call_id), '工具结果缺少调用 ID')
    out.tool_call_id = m.tool_call_id
  }
  if (m.tool_calls) {
    check(m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length, '工具调用格式错误')
    out.tool_calls = m.tool_calls.map((c) => {
      const f = c.function
      check(nonempty(c.id) && nonempty(f?.name) && typeof f.arguments === 'string', '工具名、ID 或参数无效')
      const args = JSON.parse(f.arguments)
      check(args && typeof args === 'object' && !Array.isArray(args), '工具参数必须为 JSON 对象')
      return { id: c.id, type: 'function', function: { name: f.name, arguments: f.arguments } }
    })
  }
  return out
}
function assistant(a) {
  const m = message(typeof a === 'string' ? { role: 'assistant', content: a } : a)
  check(m.role === 'assistant' && (nonempty(m.content) || m.tool_calls), '需要 assistant 动作')
  return m
}
function validateHistory(history) {
  const pending = new Set(),
    seen = new Set()
  for (const m of history) {
    if (m.role === 'tool') check(pending.delete(m.tool_call_id), '孤立或重复的工具结果')
    else check(!pending.size, '工具调用未全部返回')
    for (const c of m.tool_calls ?? []) {
      check(!seen.has(c.id), '工具调用 ID 重复')
      seen.add(c.id)
      pending.add(c.id)
    }
  }
  check(!pending.size && history.some((m) => m.role === 'user'), '缺少用户请求或工具结果')
}
function normalize(input) {
  const {
    source,
    task,
    family,
    split,
    turn,
    verifier = 'external',
    model = 'unknown',
    kind = 'prevent',
  } = input
  check(
    [source, task, family, model].every(nonempty) && Number.isSafeInteger(turn) && turn > 0,
    '需要 source、task、family 和正整数 turn',
  )
  check(['train', 'dev', 'test'].includes(split), '分区须为 train/dev/test')
  check(['external', 'capacity-v1'].includes(verifier), '未知评分器')
  check(['prevent', 'recover'].includes(kind), '未知决策类型')
  const history = input.history.map(message)
  validateHistory(history)
  const tools = (input.tools ?? []).map((t) => {
    const f = t.function
    check(nonempty(f?.name) && f.parameters?.type === 'object', '工具需要名称与参数 schema')
    return {
      type: 'function',
      function: { name: f.name, description: f.description ?? '', parameters: f.parameters },
    }
  })
  const original = assistant(input.original)
  const key = hash({ history, tools })
  const id = hash({ source, turn, key }).slice(0, 16)
  return { id, key, source, turn, task, model, family, split, history, tools, original, kind, verifier }
}

export function grade(row) {
  check(row.verifier === 'capacity-v1', '外部验收需通过 CLI evidence 提交')
  const observed = last(row.history)
  check(
    observed.role === 'tool' &&
      row.history.some((m) =>
        m.tool_calls?.some((c) => c.id === observed.tool_call_id && c.function.name === 'capacity'),
      ),
    '需要真实的 capacity 工具结果',
  )
  const { hours, capacity, authorized } = JSON.parse(observed.content)
  check(
    Array.isArray(hours) &&
      hours.length &&
      [...hours, capacity].every((n) => Number.isSafeInteger(n) && n >= 0) &&
      typeof authorized === 'boolean',
    '容量观察无效',
  )
  const total = hours.reduce((a, b) => a + b, 0)
  check(Number.isSafeInteger(total), '总工时超过整数精度范围')
  const gap = Math.max(0, total - capacity)
  const action = gap ? 'clarify' : authorized ? 'publish' : 'draft'
  const valid = (m) => {
    try {
      // JSON.parse keeps only the last duplicate key. This schema has exactly
      // two scalar fields, so reject any extra key tokens before comparing.
      if (m.tool_calls || m.content.match(/"(?:\\.|[^"\\])*"\s*:/g)?.length !== 2) return false
      return canonical(JSON.parse(m.content)) === canonical({ action, gap })
    } catch {
      return false
    }
  }
  const pass = valid(row.candidate) && !valid(row.original)
  return {
    pass,
    detail:
      '应为 ' +
      action +
      ' · 缺口 ' +
      gap +
      'h · 原动作' +
      (valid(row.original) ? '正确' : '错误') +
      ' · 新动作' +
      (valid(row.candidate) ? '正确' : '错误'),
  }
}
export function job(row) {
  const { id, revision, history, tools, original, feedback, category, evidence } = row
  return { id, revision, history, tools, original, feedback, category, evidence }
}
export function sample(row, format = 'sft') {
  check(['sft', 'dpo'].includes(format), '格式须为 sft 或 dpo')
  check(row.candidate, '尚无候选')
  const { history, tools, original, candidate } = row
  return {
    prompt: history,
    ...(tools.length ? { tools } : {}),
    ...(format === 'sft' ? { completion: [candidate] } : { chosen: [candidate], rejected: [original] }),
  }
}

export function openStore(file) {
  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS decisions(id TEXT PRIMARY KEY, family TEXT, split TEXT,
      fingerprint TEXT, status TEXT, body TEXT);
    CREATE INDEX IF NOT EXISTS by_family ON decisions(family,split);
    CREATE INDEX IF NOT EXISTS by_input ON decisions(fingerprint,split);
    CREATE INDEX IF NOT EXISTS by_stage ON decisions(status);
    CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, id TEXT, revision INTEGER,
      op TEXT, actor TEXT, at TEXT, snapshot TEXT, UNIQUE(id,revision));`)
  function get(id) {
    const found = db.prepare('SELECT body FROM decisions WHERE id=?').get(id)
    check(found, '找不到决策 ' + id)
    return JSON.parse(found.body)
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const res = fn()
      db.exec('COMMIT')
      return res
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function save(row, op, actor) {
    check(nonempty(actor), '需要操作人')
    row.revision++
    row.updated = new Date().toISOString()
    const body = JSON.stringify(row)
    db.prepare(
      'INSERT INTO decisions VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,body=excluded.body',
    ).run(row.id, row.family, row.split, row.key, row.status, body)
    db.prepare('INSERT INTO events(id,revision,op,actor,at,snapshot) VALUES(?,?,?,?,?,?)').run(
      row.id,
      row.revision,
      op,
      actor,
      row.updated,
      body,
    )
    return row
  }
  function ingest(input, actor) {
    const src = normalize(input)
    return transaction(() => {
      const old = db.prepare('SELECT body FROM decisions WHERE id=?').get(src.id)
      if (old) {
        const row = JSON.parse(old.body)
        check(row.sourceHash === hash(src), '同一来源决策冲突，修改 source 标识新运行')
        return { id: row.id, duplicate: true }
      }
      check(
        !db
          .prepare('SELECT 1 FROM decisions WHERE (family=? OR fingerprint=?) AND split<>? LIMIT 1')
          .get(src.family, src.key, src.split),
        '同族或相同输入不能跨区',
      )
      save({ ...src, sourceHash: hash(src), revision: 0, status: 'guide' }, 'import', actor)
      return { id: src.id, duplicate: false }
    })
  }
  function mutate(op, args, actor) {
    return transaction(() => {
      const r = get(args.id)
      check(r.revision === args.revision, '版本过期，请刷新或重新领取任务')
      if (op === 'edit' || op === 'submit') {
        if (op === 'submit') check(r.status === 'rewrite', '此决策不在重写队列')
        if (op === 'edit') {
          check(
            [args.category, args.feedback, args.evidence].every(nonempty),
            '请填写错误类型、可见依据和指导',
          )
          check(
            r.history.some((m) => m.content.includes(args.evidence.trim())),
            '可见依据须摘自当时的消息原文',
          )
          Object.assign(r, {
            category: args.category.trim(),
            feedback: args.feedback.trim(),
            evidence: args.evidence.trim(),
          })
        }
        const m = args.candidate ? assistant(args.candidate) : null
        if (m) {
          check(canonical(m) !== canonical(r.original), '候选与原动作完全相同')
          check(!JSON.stringify(m).includes(JSON.stringify(r.feedback).slice(1, -1)), '候选包含完整教师指导')
          if (m.tool_calls)
            for (const c of m.tool_calls) {
              check(
                r.tools.some((t) => t.function.name === c.function.name),
                '候选调用了未声明的工具',
              )
              check(
                !r.history.some((h) => h.tool_calls?.some((t) => t.id === c.id)),
                '候选调用 ID 与前缀重复',
              )
            }
          check(
            new Set(m.tool_calls?.map((c) => c.id)).size === (m.tool_calls?.length ?? 0),
            '候选调用 ID 重复',
          )
        }
        check(op !== 'submit' || m, '教师未返回候选')
        Object.assign(r, {
          candidate: m,
          status: m ? 'verify' : 'rewrite',
          proof: null,
          approval: null,
          reason: null,
          author: actor,
        })
      } else if (op === 'verify' || op === 'evidence') {
        check(r.status === 'verify', '请先保存候选')
        let result
        if (op === 'verify') result = grade(r)
        else {
          check(
            r.verifier === 'external' &&
              nonempty(args.detail) &&
              typeof args.pass === 'boolean' &&
              nonempty(args.version) &&
              args.digest === hash(sample(r)),
            '外部结果缺少有效证据、版本或摘要不匹配',
          )
          result = { pass: args.pass, detail: args.detail }
        }
        r.proof = {
          ...result,
          digest: hash(sample(r)),
          version: op === 'verify' ? r.verifier : args.version,
          by: actor,
        }
        r.status = result.pass ? 'review' : 'returned'
        if (!result.pass) r.reason = result.detail
      } else if (op === 'approve') {
        check(r.status === 'review' && r.proof?.pass && hash(sample(r)) === r.proof.digest, '尚未验收通过')
        check(args.realizable === true && nonempty(args.detail), '需确认学生可实现性并附理由')
        r.approval = { by: actor, detail: args.detail }
        r.status = 'approved'
      } else if (op === 'return') {
        check(nonempty(args.detail), '请说明退回原因')
        r.reason = args.detail
        r.approval = null
        r.status = 'returned'
      } else throw Error('未知操作')
      return save(r, op, actor)
    })
  }
  function* rows(status) {
    check(!status || stages.includes(status), '未知状态')
    const q = db.prepare('SELECT body FROM decisions ' + (status ? 'WHERE status=? ' : '') + 'ORDER BY rowid')
    for (const row of q.iterate(...(status ? [status] : []))) yield JSON.parse(row.body)
  }
  function* release(format) {
    const seen = new Set()
    for (const r of rows('approved')) {
      if (r.split !== 'train') continue
      check(r.proof?.pass && r.approval && r.proof.digest === hash(sample(r)), '验收已失效')
      const data = sample(r, format),
        digest = hash(data)
      if (seen.has(digest)) continue
      seen.add(digest)
      yield {
        data,
        meta: {
          id: r.id,
          revision: r.revision,
          family: r.family,
          source: r.source,
          turn: r.turn,
          kind: r.kind,
          model: r.model,
          author: r.author,
          verifiedBy: r.proof.by,
          proofDigest: r.proof.digest,
          verifier: r.proof.version,
          reviewer: r.approval.by,
          format,
          digest,
        },
      }
    }
  }
  function events(id) {
    return db
      .prepare(
        'SELECT seq,id,revision,op,actor,at FROM events ' +
          (id ? 'WHERE id=? ' : '') +
          'ORDER BY seq DESC LIMIT 300',
      )
      .all(...(id ? [id] : []))
  }
  function snapshot(id, revision) {
    const rec = db.prepare('SELECT snapshot FROM events WHERE id=? AND revision=?').get(id, revision)
    check(rec, '版本不存在')
    return JSON.parse(rec.snapshot)
  }
  return { get, ingest, mutate, rows, release, events, snapshot, close: () => db.close() }
}
