import { openStore } from '../factory/core.mjs'
// Emit annotations only for the bundled scheduling exercise.
const store = openStore(process.env.TM_DB || '.tracematter/main.db')
for (const r of store.rows('guide')) {
  if (!r.source.startsWith('pi-demo/')) continue
  console.log(
    JSON.stringify({
      id: r.id,
      revision: r.revision,
      category: '容量与授权',
      evidence: r.history.at(-1).content,
      feedback:
        '先将 hours 数组求和，减去 capacity，若结果为负则记为零。缺口大于零时用 clarify。没有缺口时，authorized 为真才选 publish，否则选 draft。',
    }),
  )
}
store.close()
