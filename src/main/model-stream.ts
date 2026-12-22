import type { ModelPhase } from '../shared/types'

/** 阶段变化立即通知。思考和工具参数流只传活动信号，不把原文送进聊天或历史。 */
export function modelStream(notify: (value: ModelPhase, thinkingChars?: number) => void, emit: (text: string) => void) {
  let last: ModelPhase | undefined
  let updated = 0
  let thinkingChars = 0
  function phase(value: ModelPhase, chars = 0) {
    thinkingChars = value === 'thinking' ? thinkingChars + chars : 0
    const now = performance.now()
    if (value === last && (value === 'answering' || now - updated < 1000)) return
    last = value
    updated = now
    notify(value, thinkingChars || undefined)
  }
  const display = visibleText(text => {
    phase('answering')
    emit(text)
  }, chars => phase('thinking', chars))
  return { phase, display }
}

// Some compatible hosts put <think> tags in text deltas, even split across chunks.
// Hold only a possible tag prefix, never the contents of a private block.
function visibleText(emit: (text: string) => void, thinking: (chars: number) => void) {
  let prefix = ''
  let hidden = false
  return (delta: string, end = false) => {
    const input = prefix + delta
    prefix = ''
    let start = 0
    for (const tag of input.matchAll(/<(\/?)(?:think|thinking|reasoning)>/gi)) {
      if (hidden) thinking(tag.index - start)
      else if (tag.index > start) emit(input.slice(start, tag.index))
      hidden = !tag[1]
      start = tag.index + tag[0].length
    }
    const rest = input.slice(start)
    if (!end) prefix = rest.match(/<\/?[a-z]{0,9}$/i)?.[0] ?? ''
    if (hidden && !end) thinking(rest.length - prefix.length)
    else if (!hidden && rest.length > prefix.length) emit(rest.slice(0, rest.length - prefix.length))
    if (end) hidden = false
  }
}
