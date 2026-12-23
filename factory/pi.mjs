// Never persist provider reasoning or signatures. Leave Pi's live messages untouched.
function visibleMessage(m) {
  if (m.role !== 'assistant' || !Array.isArray(m.content)) return m
  const content = m.content
    .filter((b) => b.type !== 'thinking')
    .map((b) => {
      if (b.type === 'text') return { type: 'text', text: b.text }
      if (b.type === 'toolCall') return { type: 'toolCall', name: b.name, id: b.id, arguments: b.arguments }
      return b
    })
  return { ...m, content }
}
// Wrap the Pi provider boundary, after context compression. Never serialize options/apiKey.
export function recordStream(stream, onDecision) {
  let turn = 0
  return async (model, context, options) => {
    const request = structuredClone({
      systemPrompt: context.systemPrompt,
      messages: context.messages,
      tools: context.tools?.map(({ name, description, parameters }) => ({ name, description, parameters })),
    })
    // Pi 1.11 declares tool additions and removals on system messages.
    const { getCurrentTools, normalizeContext } = await import('@earendil-works/pi-ai')
    const { messages } = normalizeContext(request)
    request.tools = getCurrentTools(messages)
    request.messages = messages.map(visibleMessage)
    delete request.systemPrompt
    const response = await stream(model, context, options)
    const index = ++turn
    let completion
    return {
      [Symbol.asyncIterator]: () => response[Symbol.asyncIterator](),
      result: () =>
        (completion ??= response.result().then(async (message) => {
          if (!['error', 'aborted', 'length'].includes(message.stopReason))
            await onDecision({
              turn: index,
              model: model.id,
              request,
              message: structuredClone(visibleMessage(message)),
            })
          return message
        })),
    }
  }
}

export function asMessage(message) {
  const role = message.role === 'toolResult' ? 'tool' : message.role
  const blocks =
    typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : visibleMessage(message).content
  if (!Array.isArray(blocks) || blocks.some((b) => !['text', 'toolCall'].includes(b.type)))
    throw Error('当前仅支持文本与工具调用，请先显式处理多模态或未知内容块')
  const content = blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
  const calls = blocks
    .filter((b) => b.type === 'toolCall')
    .map((b) => ({
      id: b.id,
      type: 'function',
      function: { name: b.name, arguments: JSON.stringify(b.arguments) },
    }))
  return {
    role,
    content,
    ...(calls.length ? { tool_calls: calls } : {}),
    ...(role === 'tool' ? { tool_call_id: message.toolCallId } : {}),
  }
}

export function fromPi(record, meta) {
  const { request, message, model, turn } = record
  return {
    ...meta,
    model,
    turn,
    history: [
      ...(request.systemPrompt ? [{ role: 'system', content: request.systemPrompt }] : []),
      ...request.messages.map(asMessage),
    ],
    tools: (request.tools ?? []).map((fn) => ({ type: 'function', function: fn })),
    original: asMessage(message),
  }
}

export function fromHarbor(run, turn, meta) {
  const step = run.training_trace?.turns?.[turn - 1]
  if (!step || step.response.finish_reason !== 'stop') throw Error('请选择完整的 Harbor 轮次')
  return {
    ...meta,
    turn,
    model: run.model,
    history: step.request.messages,
    original: { role: 'assistant', content: step.response.text },
  }
}
