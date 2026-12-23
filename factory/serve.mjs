import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { check, sample } from './core.mjs'
const root = fileURLToPath(new URL('../workbench-dist/', import.meta.url))
export function serve(store, port, actor) {
  check(existsSync(join(root, 'index.html')), '请先 npm run build')
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    )
    function send(obj) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify(obj))
    }
    try {
      const host = '127.0.0.1:' + server.address().port
      check(req.headers.host === host, '请使用 127.0.0.1 访问')
      const url = new URL(req.url, 'http://' + host),
        path = url.pathname
      if (req.method === 'POST') {
        check(
          req.headers.origin === 'http://' + host &&
            req.headers['content-type'] === 'application/json' &&
            path === '/api',
          '请求来源无效',
        )
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          raw += chunk
          check(raw.length < 10000000, '请使用 CLI 分批导入')
        }
        const { op, ...v } = JSON.parse(raw)
        if (op === 'import') {
          check(Array.isArray(v.rows), '需提供决策数组')
          return send(
            v.rows.map((row, i) => {
              try {
                return store.ingest(row, actor)
              } catch (e) {
                return { line: i + 1, error: e.message }
              }
            }),
          )
        }
        check(['edit', 'verify', 'approve', 'return'].includes(op), '操作不可用')
        return send(store.mutate(op, v, actor))
      }
      check(req.method === 'GET', '只支持 GET / POST')
      if (path === '/api') {
        const id = url.searchParams.get('id')
        if (id) {
          const r = store.get(id)
          return send({ ...r, preview: r.candidate ? sample(r) : null })
        }
        const list = Array.from(
          store.rows(),
          ({ id, task, turn, status, family, split, revision, updated, category, model }) => ({
            id,
            task,
            turn,
            status,
            family,
            split,
            revision,
            updated,
            category,
            model,
          }),
        )
        return send({ list, actor, events: store.events() })
      }
      if (path === '/export') {
        const format = url.searchParams.get('format') || 'sft'
        check(['sft', 'dpo'].includes(format), '格式错误')
        const payload = Array.from(store.release(format), (r) =>
          JSON.stringify(url.searchParams.has('manifest') ? r.meta : r.data),
        )
        check(payload.length, '没有可导出样本')
        res.setHeader('Content-Type', 'application/x-ndjson')
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="tracematter-' +
            format +
            (url.searchParams.has('manifest') ? '-manifest' : '') +
            '.jsonl"',
        )
        return res.end(payload.join('\n') + '\n')
      }
      const f = path === '/' ? 'index.html' : path.slice(1)
      if (f !== 'index.html' && !/^assets\/[a-zA-Z0-9_.-]+\.(js|css)$/.test(f)) {
        res.statusCode = 404
        return res.end()
      }
      const content = readFileSync(join(root, f))
      res.setHeader(
        'Content-Type',
        f.endsWith('js') ? 'text/javascript' : f.endsWith('css') ? 'text/css' : 'text/html; charset=utf-8',
      )
      res.end(content)
    } catch (e) {
      res.statusCode = 400
      send({ error: e.message })
    }
  })
  server.listen(port, '127.0.0.1', () => console.log('TraceMatter http://127.0.0.1:' + server.address().port))
  return server
}
