import { grade, hash } from './core.mjs'

// A provider can assign a new tool ID on every run. Preserve the call/result
// relationship and ignore incidental IDs and serialized argument key order.
function inputKey(history, tools) {
  const ids = new Map()
  const messages = history.map((m) => {
    if (m.tool_calls)
      return {
        ...m,
        tool_calls: m.tool_calls.map((c) => {
          ids.set(c.id, ids.size)
          return {
            ...c,
            id: ids.get(c.id),
            function: { ...c.function, arguments: JSON.parse(c.function.arguments) },
          }
        }),
      }
    return m.role === 'tool' ? { ...m, tool_call_id: ids.get(m.tool_call_id) } : m
  })
  return hash({ messages, tools })
}

export function audit(store) {
  const errors = [],
    warnings = [],
    heldout = new Set(),
    seen = new Map()
  const actions = { clarify: 0, publish: 0, draft: 0 }
  let rows = 0,
    withTools = 0,
    toolTargets = 0,
    capacityRows = 0,
    postTool = 0
  for (const r of store.rows()) if (r.split !== 'train') heldout.add(inputKey(r.history, r.tools))
  for (const { data, meta } of store.release('sft')) {
    const key = inputKey(data.prompt, data.tools ?? [])
    rows++
    if (heldout.has(key)) errors.push({ code: 'heldout_overlap', id: meta.id })
    if (seen.has(key)) warnings.push({ code: 'repeated_prompt', id: meta.id, other: seen.get(key) })
    seen.set(key, meta.id)
    if (data.tools?.length) withTools++
    if (data.prompt.at(-1).role === 'tool') postTool++
    if (data.completion[0].tool_calls?.length) toolTargets++
    const r = store.get(meta.id)
    if (r.verifier === 'capacity-v1') {
      capacityRows++
      try {
        if (!grade(r).pass) throw Error('invalid')
        actions[JSON.parse(r.candidate.content).action]++
      } catch {
        errors.push({ code: 'recheck_failed', id: meta.id })
      }
    }
  }
  if (!rows) errors.push({ code: 'no_training_rows' })
  if (withTools && !toolTargets) warnings.push({ code: 'no_tool_call_targets' })
  if (rows && postTool === rows) warnings.push({ code: 'post_tool_only' })
  if (capacityRows)
    for (const [action, n] of Object.entries(actions))
      if (!n) warnings.push({ code: 'missing_capacity_action', action })
  return { rows, withTools, toolTargets, postTool, capacityRows, actions, errors, warnings }
}
