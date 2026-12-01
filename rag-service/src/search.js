import { embedQuery } from './embed.js'
import { createRetriever } from './retrieve.js'
import { dot, stripCentroid } from './vector.js'
import { isTextCard } from './text-card.js'
import { pickRelevant } from './judge.js'

const VECTOR_TOP_K = 50
const FTS_TOP_K = 50
// 跨表复核的门槛：图片借正文库的 z 刻度判语义显著，与正文检索逐条过滤取同一档
const CROSS_Z = 3

/**
 * 两种检索共用一次「向量化查询 → 两路召回 → RRF 融合」的流程，
 * 差别只在语料预处理和阈值刻度。
 */
function makeSearch({ table, rows, centroid, prepare, retrieverOptions, defaultLimit, verify = null }) {
  const docs = prepare(rows)
  const retriever = createRetriever(docs, retrieverOptions)

  async function search(query, limit = defaultLimit) {
    const embedStart = Date.now()
    // 查询向量要和入库向量做同一变换：剥离质心。
    // rawVector 留着：跨表复核要按另一个库的质心再剥一次（见 createPostSearch）。
    const rawVector = await embedQuery(query)
    const queryVector = stripCentroid(rawVector, centroid)
    const embedMs = Date.now() - embedStart

    const searchStart = Date.now()
    const [vectorHits, ftsHits] = await Promise.all([
      table.search(queryVector).limit(VECTOR_TOP_K).toArray(),
      table.search(query, 'fts').limit(FTS_TOP_K).toArray()
    ])
    let outcome = retriever.fuse({ query, queryVector, vectorHits, ftsHits, limit })

    // 闸门判空时不直接放弃，再复核一次：区分「提问方式绕」和「库里真没有」。
    // 正文检索把候选交给模型指认；图片检索走注入的 verify（所属笔记正文的向量判定）
    let judged = false
    if (outcome.weak && outcome.preview.length) {
      const picked = verify
        ? verify(rawVector, outcome.preview)
        : await pickRelevant(query, outcome.preview.map(doc => ({
          id: doc.id,
          title: doc.post_title || '',
          // 两种语料的正文列不同，取到哪个算哪个
          text: String(doc.chunk_text || doc.description || '')
        })))
      if (picked.length) {
        const verified = retriever.fuse({
          query, queryVector, vectorHits, ftsHits, limit, allowIds: new Set(picked)
        })
        if (verified.results.length) {
          outcome = verified
          judged = true
        }
      }
    }
    const searchMs = Date.now() - searchStart

    return {
      query,
      embedMs,
      searchMs,
      vectorTopK: VECTOR_TOP_K,
      ftsTotal: ftsHits.length,
      judged,
      calibrated: { median: outcome.median, sigma: outcome.sigma, topZ: outcome.topZ, weak: outcome.weak },
      results: outcome.results
    }
  }

  // calibrate 带出去供 createPostSearch 复用：跨表复核要借正文库的刻度
  return { total: retriever.total, search, calibrate: retriever.calibrate }
}

/**
 * 图片描述检索：文字配图没有画面信息，不进向量路，只留 BM25 字面命中。
 * 闸门判空时不用 LLM 复核，改由 crossTable（正文库）按图片所属笔记的正文向量判定，
 * 见 createPostSearch 的 pickByPostText。
 */
export function createImageSearch({ table, rows, centroid, crossTable = null }) {
  return makeSearch({
    table,
    rows,
    centroid,
    defaultLimit: 10,
    prepare: (list) => list.map(row => ({
      id: row.id,
      post_id: row.post_id,
      post_title: row.post_title,
      image_url: row.image_url,
      description: row.description,
      index_text: row.index_text,
      textCard: isTextCard(row.description),
      vector: Array.from(row.vector)
    })),
    retrieverOptions: { exclude: doc => doc.textCard },
    verify: crossTable
  })
}

/** 笔记正文检索：检索单元是一个语义块，同一篇笔记可能命中多块 */
export function createPostSearch({ table, rows, centroid }) {
  const engine = makeSearch({
    table,
    rows,
    centroid,
    defaultLimit: 10,
    prepare: (list) => list.map(row => ({
      id: row.id,
      post_id: row.post_id,
      post_title: row.post_title,
      chunk_index: row.chunk_index,
      chunk_count: row.chunk_count,
      chunk_text: row.chunk_text,
      char_start: row.char_start,
      char_end: row.char_end,
      index_text: row.index_text,
      vector: Array.from(row.vector)
    }))
  })

  // 块向量按笔记归组：跨表复核要按「图片所属笔记」取它的正文向量
  const postVectors = new Map()
  for (const row of rows) {
    if (!row.post_id || !row.vector) continue
    const key = String(row.post_id)
    if (!postVectors.has(key)) postVectors.set(key, [])
    postVectors.get(key).push(Array.from(row.vector))
  }

  /**
   * 图片命中闸门判空时的复核：把查询切到正文空间（剥 post 质心），
   * 看候选图片所属笔记的正文块里有没有语义显著的那一块，有就放行该图片。
   *
   * 理由：图片描述只是「AI 看图的客观陈述」，描述式提问与它天然不搭；正文才是内容的语义主体。
   * 全程内存点积，不调 LLM、也不额外调 embedding，毫秒级。
   */
  function pickByPostText(rawQueryVector, preview) {
    const queryVector = stripCentroid(rawQueryVector, centroid)
    const { median, sigma } = engine.calibrate(queryVector)
    const zOf = value => (sigma > 0 ? (value - median) / sigma : 0)

    const verdict = new Map()
    const picked = []
    for (const doc of preview) {
      const key = String(doc.post_id)
      if (!key) continue
      // 同一篇笔记可能有多张图，判定结果按笔记缓存一次
      let pass = verdict.get(key)
      if (pass === undefined) {
        const blocks = postVectors.get(key)
        const best = blocks
          ? blocks.reduce((max, vector) => Math.max(max, dot(vector, queryVector)), -Infinity)
          : -Infinity
        pass = zOf(best) >= CROSS_Z
        verdict.set(key, pass)
      }
      if (pass) picked.push(doc.id)
    }
    return picked
  }

  return { total: engine.total, search: engine.search, pickByPostText }
}
