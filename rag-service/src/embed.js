import 'dotenv/config'

/**
 * 百炼 qwen3-vl-embedding 客户端。
 * 查询向量必须与入库模型一致；更换模型后需要重建索引。
 */

const DASHSCOPE_URL = process.env.DASHSCOPE_EMBED_URL ||
  'https://dashscope.aliyuncs.com/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding'
const DASHSCOPE_KEY = process.env.DASHSCOPE_API_KEY
const DASHSCOPE_MODEL = process.env.DASHSCOPE_EMBED_MODEL || 'qwen3-vl-embedding'
// 留空表示用模型原生维度；改小会明显掉效果
const DASHSCOPE_DIM = Number(process.env.DASHSCOPE_EMBED_DIM) || 0
const DASHSCOPE_BATCH = 16

const PROVIDER = 'dashscope'
const EMBED_MODEL = DASHSCOPE_MODEL

const PRICE_TEXT_PER_1K = 0.0007
const PRICE_MEDIA_PER_1K = 0.0018

const usage = { calls: 0, textTokens: 0, mediaTokens: 0 }

function getUsage() {
  const costYuan = (usage.textTokens / 1000) * PRICE_TEXT_PER_1K +
    (usage.mediaTokens / 1000) * PRICE_MEDIA_PER_1K
  return { ...usage, costYuan }
}

function formatUsage(label = '本次') {
  const u = getUsage()
  return `${label} embedding：${u.calls} 次请求 / ${u.textTokens.toLocaleString()} 文本 token` +
    ` ≈ ${u.costYuan.toFixed(4)} 元`
}

// 统一归一化成单位向量后，检索用默认 L2 距离，排序结果与余弦相似度完全等价
function normalize(vec) {
  let sum = 0
  for (const v of vec) sum += v * v
  const norm = Math.sqrt(sum)
  return norm ? vec.map(v => v / norm) : vec
}

async function embedBatch(texts) {
  if (!DASHSCOPE_KEY) throw new Error('缺少 DASHSCOPE_API_KEY')

  const vectors = []
  for (let i = 0; i < texts.length; i += DASHSCOPE_BATCH) {
    const slice = texts.slice(i, i + DASHSCOPE_BATCH)
    const parameters = DASHSCOPE_DIM ? { dimension: DASHSCOPE_DIM } : {}
    const res = await fetch(DASHSCOPE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${DASHSCOPE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: DASHSCOPE_MODEL,
        input: { contents: slice.map(text => ({ text })) },
        parameters
      })
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      const detail = data ? JSON.stringify(data).slice(0, 200) : '响应不是 JSON'
      throw new Error(`百炼返回 ${res.status}：${detail}`)
    }
    const got = data.output?.embeddings
    if (!Array.isArray(got) || got.length !== slice.length) {
      throw new Error(`百炼返回 ${got?.length ?? 0} 条向量，期望 ${slice.length} 条`)
    }
    if (data.usage) {
      usage.calls++
      usage.textTokens += data.usage.input_tokens_details?.text_tokens ?? data.usage.input_tokens ?? 0
      usage.mediaTokens += data.usage.input_tokens_details?.image_tokens ?? data.usage.image_tokens ?? 0
    }
    vectors.push(...got.map(e => normalize(e.embedding)))
  }
  return vectors
}

async function embedText(text) {
  const [vector] = await embedBatch([text])
  return vector
}

async function embedQuery(text) {
  return embedText(text)
}

export {
  embedBatch, embedQuery,
  getUsage, formatUsage,
  EMBED_MODEL, PROVIDER
}
