import 'dotenv/config'

/**
 * 闸门判空之后的语义复核。
 *
 * 把候选交给模型指认，而不是让模型凭空猜实体；只在正文检索
 * 闸门判空时调用，正常查询不产生额外开销。
 */

const LLM_BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '')
const LLM_KEY = process.env.DEEPSEEK_API_KEY
const LLM_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash'
const TIMEOUT_MS = Number(process.env.JUDGE_TIMEOUT_MS || 20000)

const usage = { calls: 0, inputTokens: 0, outputTokens: 0 }

function getJudgeUsage() {
  return { ...usage }
}

function taskText(query, candidates) {
  const list = candidates.map((item, index) =>
    `${index + 1}. 【${item.title || '无标题'}】${item.text.replace(/\s+/g, ' ').slice(0, 80)}`).join('\n')
  return `用户在校园社区笔记库里找一篇笔记，查询是：「${query}」

候选笔记：
${list}`
}

const ONLINE_PROMPT = (query, candidates) => `${taskText(query, candidates)}

请判断哪些候选是用户可能想找的。只输出序号，用逗号分隔（如 1,4）；一条都不符合就只输出"无"。不要解释。`

/** 按候选序号取回 id，越界的一律丢弃 */
function toIds(numbers, candidates) {
  return numbers.map(n => candidates[Number(n) - 1]).filter(Boolean).map(item => item.id)
}

/** 在线：DeepSeek，输出是自由文本里的序号 */
async function pickOnline(query, candidates) {
  const res = await fetch(`${LLM_BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${LLM_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [{ role: 'user', content: ONLINE_PROMPT(query, candidates) }],
      // deepseek-flash 是推理模型，思考过程也占输出 token，上限给小了正文会是空的
      max_tokens: 4000,
      temperature: 0
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 120)}`)
  const body = await res.json()
  if (body.usage) {
    usage.calls++
    usage.inputTokens += Number(body.usage.prompt_tokens || 0)
    usage.outputTokens += Number(body.usage.completion_tokens || 0)
  }
  const answer = String(body?.choices?.[0]?.message?.content || '')
  // 模型可能把序号写成"第 1、3 条"，只认数字
  return toIds([...answer.matchAll(/\d+/g)].map(match => match[0]), candidates)
}

/** 返回被选中的候选 id；判不出、调用失败一律返回空数组。 */
export async function pickRelevant(query, candidates) {
  if (!candidates.length || !LLM_KEY) return []
  try {
    return await pickOnline(query, candidates)
  } catch (err) {
    console.warn(`语义复核失败：${err.message}`)
    return []
  }
}

export { getJudgeUsage }
