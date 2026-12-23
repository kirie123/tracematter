import { useEffect, useState, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  PanelsTopLeft,
  Database,
  History,
  ArrowUpFromLine,
  Download,
  Search,
  RefreshCw,
  PencilLine,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Check,
  X,
  FileCode2,
  Fingerprint,
  Terminal,
  UserRound,
  Wrench,
  LockKeyhole,
  CircleCheck,
  Undo2,
  Save,
  FlaskConical,
  Files,
  ListFilter,
  Layers3,
  CircleDashed,
  ArrowRight,
  ClipboardCheck,
  ArrowUpRight,
} from 'lucide-react'
import './app.css'

const statuses = {
  guide: '待指导',
  rewrite: '待重写',
  verify: '待验收',
  review: '待核准',
  approved: '已通过',
  returned: '已退回',
}
type Stage = keyof typeof statuses
type Row = {
  id: string
  revision: number
  status: Stage
  task: string
  turn: number
  model: string
  family: string
  split: string
  category?: string
  updated: string
}
type Event = { seq: number; op: string; actor: string; id: string; revision: number; at: string }
type State = { list: Row[]; events: Event[]; actor: string }
type Message = {
  role: string
  content: string
  tool_calls?: { function: { name: string; arguments: string } }[]
  tool_call_id?: string
}
type Decision = Row & {
  history: Message[]
  source: string
  kind: string
  original: Message
  candidate?: Message
  feedback?: string
  evidence?: string
  verifier: string
  proof?: { pass: boolean; detail: string; version: string }
  approval?: { by: string; detail: string }
  reason?: string
  preview?: unknown
}
const labels: Record<string, string> = {
  import: '导入轨迹',
  edit: '更新指导',
  submit: '教师重写',
  verify: '规则验收',
  evidence: '外部验收',
  approve: '核准样本',
  return: '退回',
}
const routes = ['审阅工作台', '数据集', '操作记录']
const icons = [PanelsTopLeft, Database, History]
async function api(path = '', data?: object) {
  const res = await fetch(
    '/api' + path,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  )
  const value = await res.json()
  if (!res.ok) throw Error(value.error)
  return value
}
function Badge({ s }: { s: Stage }) {
  return (
    <span className={'badge ' + s}>
      <i />
      {statuses[s]}
    </span>
  )
}
const fmt = (obj: unknown) => JSON.stringify(obj, null, 2)
function display(m?: Message) {
  return m?.tool_calls ? fmt(m) : m?.content || ''
}
function nice(s: string) {
  try {
    return fmt(JSON.parse(s))
  } catch {
    return s
  }
}
function Entry({ m }: { m: Message }) {
  const Icon =
    m.role === 'system' ? Terminal : m.role === 'user' ? UserRound : m.role === 'tool' ? Wrench : Layers3
  const names: Record<string, string> = {
    user: '用户请求',
    system: '系统指令',
    assistant: '模型动作',
    tool: '工具返回',
  }
  return (
    <div className="entry">
      <span className="step">
        <Icon size={15} />
      </span>
      <div>
        <strong>{names[m.role]}</strong> <small>{m.tool_call_id}</small>
        {m.tool_calls?.map((c, i) => (
          <code key={i}>
            {c.function.name}({c.function.arguments})
          </code>
        ))}
        {m.content && (m.role === 'tool' ? <pre>{m.content}</pre> : <p>{m.content}</p>)}
      </div>
    </div>
  )
}
function Queue({
  rows,
  current,
  choose,
  query,
  search,
  stage,
  filter,
}: {
  rows: Row[]
  current: string
  choose: (id: string) => void
  query: string
  search: (q: string) => void
  stage: string
  filter: (s: string) => void
}) {
  return (
    <aside>
      <div className="qhead">
        <div className="line">
          <h3>
            决策队列 <small>{rows.length}</small>
          </h3>
          <label className="filter">
            <ListFilter size={15} />
            {stage ? statuses[stage as Stage] : '全部状态'}
            <ChevronDown size={13} />
            <select aria-label="状态" value={stage} onChange={(e) => filter(e.target.value)}>
              <option value="">全部状态</option>
              {Object.entries(statuses).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="search">
          <Search size={16} />
          <input placeholder="搜索任务、类别或 ID" value={query} onChange={(e) => search(e.target.value)} />
        </label>
      </div>
      <div className="scroll">
        {rows.map((r) => (
          <button
            key={r.id}
            className={'ticket ' + (r.id === current ? 'selected' : '')}
            onClick={() => choose(r.id)}
          >
            <div className="line">
              <small>
                #{r.id.slice(0, 6)} · {r.split}
              </small>
              <Badge s={r.status} />
            </div>
            <b>{r.task}</b>
            <span>
              {r.category || '未分类'} · 第 {r.turn} 轮
            </span>
          </button>
        ))}
        {!rows.length && <p className="empty">没有匹配的决策</p>}
      </div>
    </aside>
  )
}

function Editor({
  row: r,
  move,
  save,
  busy,
  dirty,
}: {
  row: Decision
  move: (n: number) => void
  save: (o: object) => void
  busy: boolean
  dirty: (v: boolean) => void
}) {
  const [tab, view] = useState(0),
    [category, categorySet] = useState(r.category || ''),
    [feedback, feedbackSet] = useState(r.feedback || '')
  const [evidence, evidenceSet] = useState(r.evidence || ''),
    [candidate, candidateSet] = useState(display(r.candidate))
  const [detail, reasonSet] = useState(''),
    [confirm, setConfirm] = useState(false),
    [tool, setTool] = useState(!!r.candidate?.tool_calls)
  const changed =
    category !== (r.category || '') ||
    feedback !== (r.feedback || '') ||
    evidence !== (r.evidence || '') ||
    candidate !== display(r.candidate) ||
    tool !== !!r.candidate?.tool_calls
  useEffect(() => dirty(changed || !!detail), [changed, detail])
  function submit() {
    let action: unknown = candidate
    if (tool && candidate) {
      try {
        action = JSON.parse(candidate)
      } catch {
        return alert('请输入完整的 assistant 工具消息 JSON')
      }
    }
    save({ op: 'edit', category, feedback, evidence, candidate: action })
  }
  return (
    <>
      <main className="reader">
        <div className="title">
          <div className="line">
            <div className="crumb">
              <Fingerprint size={16} /> {r.source} / {r.turn} <small>v{r.revision}</small>
            </div>
            <div className="buttons">
              <button title="上一条" onClick={() => move(-1)}>
                <ChevronLeft />
              </button>
              <button title="下一条" onClick={() => move(1)}>
                <ChevronRight />
              </button>
            </div>
          </div>
          <h2>{r.task}</h2>
          <div className="tags">
            <Badge s={r.status} />
            <small>
              {r.kind === 'recover' ? '错误恢复' : '错误预防'} · {r.model} · {r.split}
            </small>
          </div>
        </div>
        <div className="tabs">
          {['执行轨迹', '训练预览', '数据来源'].map((s, i) => (
            <button key={s} onClick={() => view(i)} className={i === tab ? 'active' : ''}>
              {s}
            </button>
          ))}
        </div>
        <div className="scroll paper">
          {tab === 0 ? (
            <>
              <div className="sub">
                学生可见上下文 <span>{r.history.length} 条消息</span>
              </div>
              <div className="thread">
                {r.history.map((m, i) => (
                  <Entry m={m} key={i} />
                ))}
              </div>
              <div className="cut">
                <i />
                决策点 · 第 {r.turn} 轮<i />
              </div>
              <div className="compare">
                {[display(r.original), candidate].map((s, i) => (
                  <div key={i} className={i ? 'good' : 'bad'}>
                    <b>
                      {i ? <PencilLine /> : <X />}
                      {i ? '修正动作' : '原始动作'}
                      <small>{i ? (changed ? '未保存' : '候选') : '不监督'}</small>
                    </b>
                    <pre>{s ? nice(s) : '等待重写'}</pre>
                  </div>
                ))}
              </div>
            </>
          ) : tab === 1 ? (
            <>
              <div className="sub">SFT · 仅监督 completion</div>
              <p>以下为已保存的学生视图。仅核准后的 train 样本可导出。</p>
              <pre>{r.preview ? fmt(r.preview) : '还没有保存候选动作。'}</pre>
            </>
          ) : (
            <>
              <div className="sub">决策血缘</div>
              <pre>
                {fmt({
                  id: r.id,
                  source: r.source,
                  model: r.model,
                  family: r.family,
                  split: r.split,
                  turn: r.turn,
                  updated: r.updated,
                  proof: r.proof,
                  approval: r.approval,
                })}
              </pre>
            </>
          )}
        </div>
      </main>
      <section className="editor">
        <div className="etop line">
          <h3>
            <PencilLine />
            专家工作区
          </h3>
          <span>
            <LockKeyhole />
            指导仅教师可见
          </span>
        </div>
        <div className="scroll form">
          <label>
            错误类型
            <input
              value={category}
              placeholder="例如：忽略约束"
              onChange={(e) => categorySet(e.target.value)}
            />
          </label>
          <label>
            可见依据
            <textarea
              value={evidence}
              placeholder="摘录当时的消息原文"
              rows={2}
              onChange={(e) => evidenceSet(e.target.value)}
            />
          </label>
          <label>
            专家指导
            <textarea
              value={feedback}
              placeholder="说明错误和适用的决策原则"
              rows={4}
              onChange={(e) => feedbackSet(e.target.value)}
            />
          </label>
          <div className="line">
            <b>修正动作</b>
            <label className="check">
              <input type="checkbox" checked={tool} onChange={(e) => setTool(e.target.checked)} />
              工具消息 JSON
            </label>
          </div>
          <textarea
            aria-label="修正动作"
            className="mono"
            rows={3}
            placeholder="手填新动作，或留空后保存为教师任务"
            value={candidate}
            onChange={(e) => candidateSet(e.target.value)}
          />
          <div className={'result ' + (changed ? '' : r.proof?.pass ? 'pass' : r.reason ? 'fail' : '')}>
            <b>
              <FlaskConical />
              {r.verifier}
            </b>
            <p>
              {changed
                ? '修改后需要重新验收'
                : r.reason ||
                  r.proof?.detail ||
                  (r.verifier === 'external' ? '通过 CLI 提交外部验收证据' : '待保存候选后运行规则验收')}
            </p>
            {r.approval && !changed && (
              <p>
                {r.approval.by} · {r.approval.detail}
              </p>
            )}
          </div>
          {!changed && (
            <>
              <label>
                审核意见
                <textarea
                  value={detail}
                  onChange={(e) => reasonSet(e.target.value)}
                  rows={2}
                  placeholder="核准依据或退回原因"
                />
              </label>
              {r.status === 'review' && (
                <label className="check">
                  <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
                  学生仅凭可见信息即可作出这个决策
                </label>
              )}
            </>
          )}
        </div>
        <footer>
          {!changed && (
            <button disabled={busy} onClick={() => save({ op: 'return', detail })}>
              <Undo2 />
              退回
            </button>
          )}
          {changed || r.status === 'guide' ? (
            <button className="primary" disabled={busy} onClick={submit}>
              <Save />
              {candidate ? '保存修正' : '保存指导'}
            </button>
          ) : r.status === 'review' ? (
            <button
              className="primary"
              disabled={busy || !confirm || !detail.trim()}
              onClick={() => save({ op: 'approve', realizable: confirm, detail })}
            >
              <Check />
              核准样本
            </button>
          ) : r.status === 'verify' && r.verifier === 'capacity-v1' ? (
            <button className="primary" disabled={busy} onClick={() => save({ op: 'verify' })}>
              <ClipboardCheck />
              运行验收
            </button>
          ) : (
            <button disabled={busy} onClick={() => move(1)}>
              下一条
              <ArrowRight />
            </button>
          )}
        </footer>
      </section>
    </>
  )
}

function App() {
  const [data, setData] = useState<State>({ list: [], events: [], actor: '' }),
    [row, setRow] = useState<Decision>(),
    [page, go] = useState(0)
  const [id, setId] = useState(''),
    [query, search] = useState(''),
    [stage, filter] = useState(''),
    [busy, wait] = useState(false)
  const [toast, tell] = useState(''),
    [dialog, open] = useState(''),
    [format, setFormat] = useState('sft'),
    [dirty, mark] = useState(false)
  const [importResult, report] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const allowed = () => !dirty || window.confirm('有未保存的编辑，确认放弃？')
  const rows = data.list.filter(
    (r) =>
      (!stage || stage === r.status) &&
      [r.id, r.task, r.category, r.family].join(' ').toLowerCase().includes(query.toLowerCase()),
  )
  const current = rows.find((r) => r.id === id) || rows.find((r) => r.status === 'review') || rows[0]
  const released = data.list.filter((r) => r.status === 'approved' && r.split === 'train')
  const counts = (s: string) => data.list.filter((r) => r.status === s).length
  async function refresh() {
    const state: State = await api()
    state.list.sort((a, b) => Number(b.status === 'review') - Number(a.status === 'review'))
    setData(state)
    return state
  }
  useEffect(() => {
    refresh().catch((e) => tell(e.message))
  }, [])
  useEffect(() => {
    let alive = true
    setRow(undefined)
    mark(false)
    if (current && page === 0)
      api('?id=' + current.id)
        .then((v) => {
          if (alive) setRow(v)
        })
        .catch((e) => tell(e.message))
    return () => {
      alive = false
    }
  }, [current?.id, current?.revision, page])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => tell(''), 4200)
    return () => clearTimeout(t)
  }, [toast])
  useEffect(() => {
    const prevent = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault()
    }
    window.addEventListener('beforeunload', prevent)
    return () => window.removeEventListener('beforeunload', prevent)
  }, [dirty])
  function select(i: string) {
    if (allowed()) {
      setId(i)
      go(0)
    }
  }
  async function change(op: object) {
    if (!row) return
    wait(true)
    try {
      const next = await api('', { id: row.id, revision: row.revision, ...op })
      mark(false)
      setId(row.id)
      await refresh()
      tell('已更新 · ' + statuses[next.status as Stage])
    } catch (e) {
      tell((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function upload(f: File) {
    try {
      const raw = (await f.text()).trim()
      const v = raw.startsWith('[')
        ? JSON.parse(raw)
        : raw
            .split(/\r?\n/)
            .filter(Boolean)
            .map((s) => JSON.parse(s))
      const result = await api('', { op: 'import', rows: v })
      const errors = result.filter((i: { error?: string }) => i.error)
      report(
        '新增 ' +
          result.filter((i: { duplicate?: boolean }) => i.duplicate === false).length +
          ' · 重复 ' +
          result.filter((i: { duplicate?: boolean }) => i.duplicate).length +
          ' · 错误 ' +
          errors.length +
          '\n' +
          errors
            .slice(0, 5)
            .map((i: { line: number; error: string }) => '第 ' + i.line + ' 条 · ' + i.error)
            .join('\n'),
      )
      await refresh()
    } catch (e) {
      report((e as Error).message)
    }
  }
  return (
    <>
      <header>
        <div className="brand">
          <svg width="31" height="31" viewBox="0 0 32 32" fill="none">
            <rect width="32" height="32" rx="9" fill="#ccf573" />
            <path d="M8 9H24M8 16H18V23M24 16V23M8 23H12" stroke="#173d34" strokeWidth="3.3" />
          </svg>
          TraceMatter
        </div>
        <nav>
          {routes.map((s, i) => {
            const Icon = icons[i]
            return (
              <button
                key={s}
                className={i === page ? 'active' : ''}
                onClick={() => {
                  if (i === page || allowed()) go(i)
                }}
              >
                <Icon />
                {s}
              </button>
            )
          })}
        </nav>
        <div className="local">
          <i />
          本地工作区
        </div>
      </header>
      <div className="toolbar line">
        <div className="stats">
          <strong>{data.list.length}</strong> 决策点 <em />
          <CircleDashed /> 待核准 <b>{counts('review')}</b>
          <em />
          <CircleCheck /> 已通过 <b>{counts('approved')}</b>
        </div>
        <div className="buttons">
          <button
            title="刷新队列"
            onClick={() => {
              if (allowed()) refresh().catch((e) => tell(e.message))
            }}
          >
            <RefreshCw />
          </button>
          <button
            onClick={() => {
              report('')
              open('导入决策')
            }}
          >
            <ArrowUpFromLine />
            导入
          </button>
          <button className="primary" onClick={() => open('导出数据集')}>
            <Download />
            导出数据集
          </button>
        </div>
      </div>
      {page === 0 ? (
        <div className="workspace">
          <Queue
            rows={rows}
            current={current?.id}
            choose={select}
            stage={stage}
            query={query}
            filter={(v) => {
              if (allowed()) filter(v)
            }}
            search={(v) => {
              if (allowed()) search(v)
            }}
          />
          {row && current?.id === row.id ? (
            <Editor
              key={row.id + row.revision}
              row={row}
              busy={busy}
              dirty={mark}
              save={change}
              move={(n) => select(rows[(rows.indexOf(current) + n + rows.length) % rows.length].id)}
            />
          ) : (
            <div className="welcome">
              <Files size={38} />
              <h2>{current ? '正在加载…' : data.list.length ? '没有匹配的决策' : '导入第一批决策'}</h2>
              <p>导入规范 JSONL，或用 CLI 采集 Pi 与 Harbor 数据。</p>
            </div>
          )}
        </div>
      ) : (
        <section className="wide scroll">
          <h2>{routes[page]}</h2>
          <p>
            {page === 1
              ? '仅列出已核准的训练分区决策，导出时按样本内容去重。'
              : '最近 300 次变更 · 点击记录查看决策当前版本。'}
          </p>
          {page === 1
            ? released.map((r) => (
                <button
                  className="record"
                  key={r.id}
                  onClick={() => {
                    filter('')
                    search('')
                    select(r.id)
                  }}
                >
                  <FileCode2 />
                  <b>{r.task}</b>
                  <small>{r.family}</small>
                  <span>v{r.revision}</span>
                  <Badge s={r.status} />
                  <ArrowUpRight />
                </button>
              ))
            : data.events.map((e) => (
                <button
                  className="record"
                  key={e.seq}
                  onClick={() => {
                    filter('')
                    search('')
                    select(e.id)
                  }}
                >
                  <History />
                  <b>
                    {labels[e.op]} · #{e.id.slice(0, 6)}
                  </b>
                  <span>{e.actor}</span>
                  <small>v{e.revision}</small>
                  <small>{new Date(e.at).toLocaleString()}</small>
                  <ChevronRight />
                </button>
              ))}
        </section>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {dialog && (
        <div className="veil" onClick={() => open('')}>
          <div className="modal" role="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="line">
              <h2>{dialog}</h2>
              <button title="关闭" onClick={() => open('')}>
                <X />
              </button>
            </div>
            {dialog === '导入决策' ? (
              <>
                <p>
                  选择规范 JSONL 或 JSON 数组。首次使用可以导入 examples/decisions.jsonl。重复决策将跳过。
                </p>
                <input
                  type="file"
                  ref={file}
                  accept=".json,.jsonl"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) upload(f)
                    e.target.value = ''
                  }}
                />
                {importResult && <pre>{importResult}</pre>}
              </>
            ) : (
              <>
                <p>可用训练决策 {released.length} 条，按内容去重。文件不含专家指导和未来观察。</p>
                <select value={format} onChange={(e) => setFormat(e.target.value)}>
                  <option value="sft">SFT · prompt / completion</option>
                  <option value="dpo">DPO · prompt / chosen / rejected</option>
                </select>
                {!!released.length && (
                  <footer>
                    <a href={'/export?format=' + format + '&manifest'}>下载血缘清单</a>
                    <a className="primary" href={'/export?format=' + format}>
                      <Download />
                      下载 JSONL
                    </a>
                  </footer>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
