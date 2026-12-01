/**
 * 笔记正文入库：语义分块 → 向量化 → 写 LanceDB
 *
 * 和 ingest.js（图片描述）的区别：
 *   · 检索单元是一篇笔记的**一个语义块**，不是一张图；一篇长笔记会产出多个块
 *   · 分块不是按字数硬切，而是按句子间的语义距离找天然边界，见 chunk.js
 *   · 每个块记了 char_start / char_end，命中后能定位回原文
 *
 * 用法：node src/ingest-chunks.js
 */

import mysql from 'mysql2/promise'
import * as lancedb from '@lancedb/lancedb'
import 'dotenv/config'
import { embedBatch, EMBED_MODEL, PROVIDER, formatUsage } from './embed.js'
import { writeTable, saveCentroid, loadCentroidIfExists, loadVectorCache, DB_DIR } from './store.js'
import { dot, meanVector, stripCentroid, unit } from './vector.js'
import { splitSentences, buildChunks } from './chunk.js'

const BATCH_SIZE = 16

async function fetchPosts() {
  const conn = await mysql.createConnection({
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    database: process.env.MYSQL_DATABASE
  })
  try {
    const [rows] = await conn.query(`
      SELECT id, title, content FROM posts
      WHERE status = 0 AND content IS NOT NULL AND TRIM(content) <> ''
      ORDER BY id
    `)
    return rows
  } finally {
    await conn.end()
  }
}

/** 分批向量化，边跑边报进度 */
async function embedAll(texts, label) {
  const vectors = []
  if (!texts.length) return vectors
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    vectors.push(...await embedBatch(texts.slice(i, i + BATCH_SIZE)))
    process.stdout.write(`\r${label} ${Math.min(i + BATCH_SIZE, texts.length)}/${texts.length}`)
  }
  process.stdout.write('\n')
  return vectors
}

/**
 * 旧块还能不能代表当前正文：块文本是原文的裸切片，逐个回到它记录的区间上比对即可。
 * 注意块与块之间允许夹着空白——句子边界会把句尾换行这类白字符切在块外，
 * 所以不能拿「拼接结果 == 整段切片」来判，那样多块笔记永远匹配不上。
 * 全部区间一字不差、缝隙只剩空白、首尾之外没有多余正文，才算正文没动过。
 * rows 需按 char_start 升序。
 */
function chunkCacheValid(source, rows) {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (source.slice(row.char_start, row.char_end) !== row.chunk_text) return false
    if (i + 1 < rows.length && source.slice(row.char_end, rows[i + 1].char_start).trim()) return false
  }
  return !source.slice(0, rows[0].char_start).trim() &&
    !source.slice(rows[rows.length - 1].char_end).trim()
}

async function main() {
  const startedAt = Date.now()

  const posts = await fetchPosts()
  if (!posts.length) {
    console.log('没有已发布的笔记，无需入库')
    return
  }
  const totalChars = posts.reduce((sum, p) => sum + String(p.content).length, 0)
  console.log(`读取到 ${posts.length} 篇笔记，共 ${totalChars} 字，使用 ${EMBED_MODEL}（${PROVIDER}）生成向量`)

  // 增量入库：先把库里能用的东西捞出来。旧块是按上一版质心剥离的，质心丢了就只能整表重建。
  const stored = await loadVectorCache('post', 'chunk_text', EMBED_MODEL)
  let centroid = stored.reusable ? loadCentroidIfExists('post') : null
  const cachedPosts = new Map()
  if (centroid) {
    for (const row of stored.records) {
      if (!row.chunk_text || !row.vector) continue
      const postId = Number(row.post_id)
      if (!cachedPosts.has(postId)) cachedPosts.set(postId, [])
      cachedPosts.get(postId).push({
        chunk_text: row.chunk_text,
        char_start: Number(row.char_start),
        char_end: Number(row.char_end),
        vector: Array.from(row.vector)
      })
    }
    for (const rows of cachedPosts.values()) rows.sort((a, b) => a.char_start - b.char_start)
  }
  const chunkCache = centroid ? stored.cache : new Map()
  if (stored.rows) {
    console.log(chunkCache.size
      ? `库中已有 ${stored.rows} 块 / ${cachedPosts.size} 篇，逐篇比对正文复用`
      : `库中已有的 ${stored.rows} 块是 ${stored.storedModel || '其他模型'} 生成的，向量空间不同，整表重建`)
  }

  // 逐篇判断：正文一个字没动就连分块都省了，分块用的句子向量也就不用再算
  const plan = posts.map(post => {
    const source = String(post.content)
    const hit = cachedPosts.get(Number(post.id))
    const reusable = hit && hit.length && chunkCacheValid(source, hit)
    return { post, source, sentences: null, rows: reusable ? hit : null }
  })
  const stale = plan.filter(item => !item.rows)
  console.log(`正文未变、整篇复用 ${plan.length - stale.length} 篇；需要重新分块 ${stale.length} 篇`)

  // 第一轮：句子向量。分块算法靠相邻句子的余弦距离找边界，只有新正文才需要算。
  const sentenceTexts = []
  for (const item of stale) {
    item.sentences = splitSentences(item.source)
    for (const sentence of item.sentences) sentenceTexts.push(sentence.text)
  }
  const sentenceVectors = await embedAll(sentenceTexts, '句子向量化进度')

  // 按篇分块，这里只做纯计算，不再请求模型
  let cursor = 0
  let singleChunk = 0
  for (const item of stale) {
    const vectors = sentenceVectors.slice(cursor, cursor + item.sentences.length)
    cursor += item.sentences.length

    const chunks = buildChunks({ source: item.source, sentences: item.sentences, sentenceVectors: vectors })
    if (chunks.length === 1) singleChunk++
    item.rows = chunks.map((chunk, index) => ({
      chunk_index: index,
      chunk_text: chunk.text,
      char_start: chunk.start,
      char_end: chunk.end,
      vector: null
    }))
  }
  if (stale.length) console.log(`重新分块完成：${stale.length} 篇（其中 ${singleChunk} 篇整篇一块）`)

  // 展平成行：复用的块和新建的块在这里汇合
  const drafts = []
  for (const item of plan) {
    item.rows.forEach((row, index) => {
      drafts.push({
        post_id: Number(item.post.id),
        post_title: item.post.title || '',
        chunk_index: index,
        chunk_count: item.rows.length,
        chunk_text: row.chunk_text,
        char_start: row.char_start,
        char_end: row.char_end,
        vector: row.vector
      })
    })
  }

  // 第二轮：块向量。块文本单独编码比拿句向量求平均更准，长块尤其明显；
  // 改过的笔记里没变动的块还能按块文本命中旧向量
  const waiting = []
  let hitChunks = 0
  drafts.forEach((draft, index) => {
    if (draft.vector) return
    const hit = chunkCache.get(draft.chunk_text)
    if (hit) {
      draft.vector = hit
      hitChunks++
      return
    }
    waiting.push(index)
  })
  const freshVectors = waiting.length
    ? await embedAll(waiting.map(index => drafts[index].chunk_text), '块向量化进度')
    : []
  waiting.forEach((index, offset) => { drafts[index].vector = freshVectors[offset] })
  console.log(`块向量：整篇复用 ${plan.length - stale.length} 篇，块级命中 ${hitChunks} 块，需要新算 ${waiting.length} 块`)

  const dim = drafts[0].vector.length

  // 剥离语料质心方向：embedding 各向异性校正，把「对任何查询都给中等分」的公共分量去掉。
  // 有复用就不能重算质心，否则旧向量（按旧质心剥离）和新向量会分处两个空间，只能沿用磁盘那份。
  if (!centroid) {
    centroid = unit(meanVector(drafts.map(d => d.vector), dim))
    saveCentroid('post', centroid)
    const projection = drafts.reduce((sum, d) => sum + dot(d.vector, centroid), 0) / drafts.length
    console.log(`已重算语料质心（${dim} 维），质心方向上的平均投影 ${projection.toFixed(3)}（原始空间）`)
  } else {
    console.log(`沿用已保存的语料质心（${dim} 维），新旧向量在同一空间`)
  }

  const rows = drafts.map((draft, index) => ({
    id: index + 1,
    post_id: draft.post_id,
    post_title: draft.post_title,
    chunk_index: draft.chunk_index,
    chunk_count: draft.chunk_count,
    chunk_text: draft.chunk_text,
    // 专供 BM25 的检索文本：标题里的专有名词正文里未必出现
    index_text: `${draft.chunk_text} ${draft.post_title}`.trim(),
    char_start: draft.char_start,
    char_end: draft.char_end,
    vector: stripCentroid(draft.vector, centroid),
    // 记下模型名：换 provider 后下次入库能自己发现向量空间变了，必须整表重建
    embed_model: EMBED_MODEL
  }))

  const sizes = rows.map(r => r.chunk_text.length).sort((a, b) => a - b)
  const at = p => sizes[Math.floor((sizes.length - 1) * p)]
  console.log(`块大小：min ${sizes[0]} / p50 ${at(0.5)} / p90 ${at(0.9)} / max ${sizes[sizes.length - 1]} 字`)

  console.log(`写入 LanceDB（${DB_DIR}，维度 ${dim}）`)
  const table = await writeTable('post', rows)

  // 关键词那一路交给 LanceDB 原生 BM25 全文索引，icu 分词器可直接切中文
  await table.createIndex('index_text', {
    config: lancedb.Index.fts({ baseTokenizer: 'icu' }),
    replace: true
  })

  console.log(`完成：${await table.countRows()} 块（含 BM25 全文索引），总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
  console.log(formatUsage('正文入库（含分块用的句子向量）'))
}

main().catch(err => {
  console.error('\n入库失败：', err.message)
  process.exit(1)
})
