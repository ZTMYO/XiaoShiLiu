import { quantile } from './vector.js'

const RRF_K = 60
// 刻度校准：把查询自身在整库上的余弦分布当标尺，噪声查询的 top1 只比中位数高出两三个稳健 σ
const Z_TOP = 4
const Z_ITEM = 3
const Z_STRENGTH = 8
// 关键词那一路的取数：短查询（品牌名、物件名）靠它救，长句查询它只会带进分词碎片
const FTS_KEEP_SHORT = 10
const FTS_KEEP_LONG = 3
const LONG_QUERY_CHARS = 6
// 闸门判空时交给语义复核的候选条数：正确答案基本都在向量前几名，给多了反而稀释判断
const JUDGE_TOP = 8

function ftsKeep(query) {
  return query.replace(/\s/g, '').length >= LONG_QUERY_CHARS ? FTS_KEEP_LONG : FTS_KEEP_SHORT
}

/**
 * 两路召回的融合器，图片描述和笔记正文共用同一套逻辑，差异靠参数注入：
 *   exclude  决定哪些行不参与向量召回（图片那边用于剔除文字配图）
 *   zTop/zItem/zStrength  阈值刻度，两套语料的分布不同，必须各自校准
 *
 * docs 里每条至少要有 id 和 vector，其余字段原样带到结果里。
 */
export function createRetriever(docs, { exclude = () => false, zTop = Z_TOP, zItem = Z_ITEM, zStrength = Z_STRENGTH } = {}) {
  const byId = new Map(docs.map(doc => [doc.id, doc]))

  function cosine(doc, queryVector) {
    let sum = 0
    for (let i = 0; i < queryVector.length; i++) sum += doc.vector[i] * queryVector[i]
    return sum
  }

  // 中位数 + IQR 稳健标准差，不受少量高分命中影响
  function calibrate(queryVector) {
    const spread = docs.map(doc => cosine(doc, queryVector)).sort((a, b) => a - b)
    const median = quantile(spread, 0.5)
    const sigma = (quantile(spread, 0.75) - quantile(spread, 0.25)) / 1.349
    return { median, sigma }
  }

  // RRF 融合两路召回：只加名次的倒数，天然不用给「余弦」和「BM25 分」做归一化
  // allowIds：语义复核指认出的条目，直接放行，详见 weak 分支
  function fuse({ query, queryVector, vectorHits, ftsHits, limit, allowIds = null }) {
    const { median, sigma } = calibrate(queryVector)
    const zOf = value => (sigma > 0 ? (value - median) / sigma : 0)

    const merged = new Map()

    vectorHits.forEach((hit, index) => {
      const doc = byId.get(hit.id)
      if (!doc || exclude(doc)) return
      merged.set(hit.id, { doc, rankVec: index + 1, rankFts: Infinity, bm25: null })
    })

    ftsHits.slice(0, ftsKeep(query)).forEach((hit, index) => {
      const item = merged.get(hit.id) ||
        { doc: byId.get(hit.id), rankVec: Infinity, rankFts: Infinity, bm25: null }
      item.rankFts = index + 1
      item.bm25 = hit._score ?? null
      merged.set(hit.id, item)
    })

    const candidates = [...merged.values()]
      .filter(item => item.doc)
      .map(item => {
        const semantic = cosine(item.doc, queryVector)
        return {
          ...item,
          semantic,
          z: zOf(semantic),
          rrf: (item.rankVec === Infinity ? 0 : 1 / (RRF_K + item.rankVec)) +
            (item.rankFts === Infinity ? 0 : 1 / (RRF_K + item.rankFts))
        }
      })

    const topZ = candidates.reduce((max, item) => Math.max(max, item.z), -Infinity)
    // 字面命中不看语义：专有名词（品牌、地名）的描述里未必有，但标题里有
    const verbatim = item => String(item.doc.index_text || '').includes(query)
    const hasVerbatim = candidates.some(verbatim)
    // 整批都没脱离本底，说明这次查询可能根本没有对应内容。
    // 但先别判死：描述式提问（元查询）也会掉到这里，把最像的几条候选带出去让上层复核，
    // 复核通过的原样返回；复核也不认，才真的算没有。
    if (topZ < zTop && !hasVerbatim && !allowIds) {
      const preview = [...candidates]
        .sort((a, b) => b.semantic - a.semantic)
        .slice(0, JUDGE_TOP)
        .map(item => item.doc)
      return { results: [], median, sigma, topZ, weak: true, preview }
    }

    const list = candidates
      // 复核指认过的条目直接放行——它对 z 阈值本来就不适用；其余仍按原规则逐条过滤
      .filter(item => (allowIds ? allowIds.has(item.doc.id) : (item.z >= zItem || verbatim(item))))
      .sort((a, b) => b.rrf - a.rrf || b.semantic - a.semantic)
      .slice(0, limit)
      .map(item => {
        // index_text 只服务于 BM25 匹配，vector 太大，都没必要回给前端
        const { index_text, vector, ...pub } = item.doc
        return {
          ...pub,
          semantic: item.semantic,
          strength: Math.min(1, Math.max(0, item.z / zStrength)),
          score: item.rrf,
          bm25: item.bm25,
          rankVec: item.rankVec,
          rankFts: item.rankFts
        }
      })

    return { results: list, median, sigma, topZ, weak: false }
  }

  // calibrate 一并带出：跨表复核（图片借正文库的刻度判语义）要复用同一套校准
  return { total: docs.length, fuse, calibrate }
}
