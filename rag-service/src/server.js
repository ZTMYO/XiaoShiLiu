import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import express from 'express'
import { EMBED_MODEL, embedQuery, getUsage } from './embed.js'
import { getJudgeUsage } from './judge.js'
import { openTable, DB_DIR, TABLES, loadCentroid, loadTagCategories } from './store.js'
import { createImageSearch, createPostSearch } from './search.js'
import { stripCentroid } from './vector.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 5173)

const searches = {}
// 库里向量是哪个模型建的：查询必须和它一致，否则向量空间对不上
const storedModels = {}
// tag → 分类归属（ingest-tags 导出），分类建议靠它聚合，不给分类建向量表
let tagCategories = {}

const app = express()
app.use(express.json())

function usageSnapshot() {
  return { embedding: getUsage(), judge: getJudgeUsage() }
}

function usageDelta(before) {
  const embedding = getUsage()
  const judge = getJudgeUsage()
  return {
    inputTokens: (embedding.textTokens - before.embedding.textTokens) +
      (embedding.mediaTokens - before.embedding.mediaTokens),
    outputTokens: judge.outputTokens - before.judge.outputTokens,
    cost: embedding.costYuan - before.embedding.costYuan,
    embeddingCalls: embedding.calls - before.embedding.calls,
    judgeCalls: judge.calls - before.judge.calls
  }
}

app.get('/api/stats', (req, res) => {
  res.json({
    ready: Object.keys(searches).length > 0,
    dbDir: DB_DIR,
    model: EMBED_MODEL,
    modes: {
      image: searches.image ? { table: TABLES.image, count: searches.image.total } : null,
      post: searches.post ? { table: TABLES.post, count: searches.post.total } : null,
      tags: searches.tags ? { table: TABLES.tags, count: searches.tags.total } : null
    },
    tagCategories: Object.keys(tagCategories).length
  })
})

app.post('/api/search', async (req, res) => {
  const query = String(req.body?.query || '').trim()
  const mode = req.body?.mode === 'post' ? 'post' : 'image'
  const limit = Math.min(Math.max(Number(req.body?.limit) || 10, 1), 50)

  if (!query) {
    return res.status(400).json({ message: '查询内容不能为空' })
  }
  const search = searches[mode]
  if (!search) {
    return res.status(503).json({ message: `${mode} 向量表还没建，请先执行对应的 ingest` })
  }

  try {
    const before = usageSnapshot()
    const data = await search.search(query, limit)
    res.json({ mode, model: EMBED_MODEL, usage: usageDelta(before), ...data })
  } catch (err) {
    res.status(500).json({ message: err.message })
  }
})

/**
 * 分类建议：把命中的 tag 按相似度加权，投到它们历史所属的分类上。
 * 单个 tag 可能横跨多个分类（如"手工"既出现在兴趣类笔记也出现在生活类），
 * 就按它在各分类的出现比例分摊权重。没被使用过的 tag 没有归属记录，自然被跳过——
 * 分类建议只建立在 post_tags 里的真实归属上，比拿标题去撞 10 个粗粒度分类名可靠。
 */
function aggregateCategories(hits, limit = 3) {
  const scores = new Map()
  for (const hit of hits) {
    const dist = tagCategories[hit.name]
    if (!dist) continue
    const total = Object.values(dist).reduce((sum, count) => sum + count, 0)
    if (!total) continue
    // LanceDB 默认 L2 距离；向量已归一化，余弦 = 1 - d²/2（负相关不参与加权）
    const cosine = Math.max(1 - (hit._distance ** 2) / 2, 0)
    for (const [name, count] of Object.entries(dist)) {
      const entry = scores.get(name) || { name, score: 0, from_tags: [] }
      entry.score += cosine * (count / total)
      entry.from_tags.push(hit.name)
      scores.set(name, entry)
    }
  }
  const all = [...scores.values()].sort((a, b) => b.score - a.score)
  const sum = all.reduce((acc, item) => acc + item.score, 0)
  return all.slice(0, limit).map(({ name, score, from_tags }) => ({
    name,
    weight: sum ? score / sum : 0,
    from_tags
  }))
}

/**
 * Tag 推荐：输入一篇笔记的标题（≤100 字），把标题向量在 tag 表里找最近邻。
 * 分类不单独建向量库，直接由命中的 tag 反推（见 aggregateCategories）。
 */
app.post('/api/tag-recommend', async (req, res) => {
  const title = String(req.body?.title || '').trim()
  const limit = Math.min(Math.max(Number(req.body?.limit) || 8, 1), 30)

  if (!title) {
    return res.status(400).json({ message: '标题不能为空' })
  }
  if (title.length > 100) {
    return res.status(400).json({ message: `标题最多 100 字，当前 ${title.length} 字` })
  }
  const tags = searches.tags
  if (!tags) {
    return res.status(503).json({ message: 'tag 向量表还没建，请先执行 node src/ingest-tags.js' })
  }

  try {
    const before = usageSnapshot()
    const embedStart = Date.now()
    const rawVector = await embedQuery(title)
    const tagVector = stripCentroid(rawVector, tags.centroid)
    const embedMs = Date.now() - embedStart

    const searchStart = Date.now()
    const hits = await tags.table.search(tagVector).limit(limit).toArray()
    const searchMs = Date.now() - searchStart

    // LanceDB 默认 L2 距离；向量已归一化，余弦 = 1 - d²/2
    res.json({
      title,
      model: EMBED_MODEL,
      usage: usageDelta(before),
      embedMs,
      searchMs,
      tags: hits.map(hit => ({
        id: hit.id,
        name: hit.name,
        use_count: hit.use_count,
        cosine: 1 - (hit._distance ** 2) / 2
      })),
      categories: aggregateCategories(hits)
    })
  } catch (err) {
    res.status(500).json({ message: err.message })
  }
})

// —— 一键重建索引：按序跑三个 ingest，完成后重载内存（等价重启后端，但服务不断）——
const indexing = { running: false, log: [], exitCode: null }

function runIndexing() {
  return new Promise((resolve, reject) => {
    const root = path.join(__dirname, '..')
    const scripts = ['ingest.js', 'ingest-chunks.js', 'ingest-tags.js']
    const pump = (buf) => {
      for (const line of String(buf).split('\n').filter(Boolean)) {
        indexing.log.push(line)
      }
      if (indexing.log.length > 200) indexing.log.splice(0, indexing.log.length - 200)
    }
    const next = (i) => {
      if (i >= scripts.length) return resolve()
      const p = spawn(process.execPath, [path.join(__dirname, scripts[i])], { cwd: root, env: process.env })
      p.stdout.on('data', pump)
      p.stderr.on('data', pump)
      p.on('error', reject)
      p.on('close', (code) => {
        if (code !== 0) return reject(new Error(`${scripts[i]} 退出码 ${code}`))
        next(i + 1)
      })
    }
    next(0)
  })
}

app.post('/api/rebuild-index', async (req, res) => {
  if (indexing.running) return res.json({ ok: false, msg: '重建索引已在跑' })
  indexing.running = true
  indexing.log = []
  indexing.exitCode = null
  res.json({ ok: true })
  try {
    await runIndexing()
    await loadTables()
    indexing.exitCode = 0
  } catch (err) {
    indexing.exitCode = 1
    indexing.log.push(`[rebuild] 失败：${err.message}`)
  } finally {
    indexing.running = false
  }
})

app.get('/api/rebuild-index/status', (req, res) => {
  res.json({ running: indexing.running, exitCode: indexing.exitCode, log: indexing.log.slice(-80).join('\n') })
})

async function loadTables() {
  // post 排在 image 前面：图片闸门判空时的复核要借正文库的向量与刻度
  for (const mode of ['post', 'image', 'tags']) {
    const tbl = await openTable(mode)
    if (tbl) {
      const rows = await tbl.query().toArray()
      storedModels[mode] = rows.find(row => row.embed_model)?.embed_model || null
      if (mode === 'tags') {
        // tag 表不参与混合检索，只做最近邻推荐，这里只留表、条数和质心
        searches[mode] = { table: tbl, total: rows.length, centroid: loadCentroid(mode) }
      } else if (mode === 'image') {
        // crossTable 缺失（正文库没建）时退回原来的 LLM 复核
        searches.image = createImageSearch({
          table: tbl,
          rows,
          centroid: loadCentroid(mode),
          crossTable: searches.post?.pickByPostText || null
        })
      } else {
        searches[mode] = createPostSearch({ table: tbl, rows, centroid: loadCentroid(mode) })
      }
      const label = { image: '图片描述', post: '笔记正文', tags: 'Tag 名' }[mode]
      console.log(`${label}表 ${TABLES[mode]} 就绪，共 ${searches[mode].total} 条`)
    } else {
      delete searches[mode]
      const cmd = { image: 'ingest', post: 'ingest-post', tags: 'ingest-tags' }[mode]
      console.log(`未找到 ${TABLES[mode]}，执行 npm run ${cmd} 生成`)
    }
  }

  // 分类建议的数据源：由 ingest-tags 导出，随 tag 表一起刷新
  tagCategories = loadTagCategories()
  console.log(`tag→分类归属 ${Object.keys(tagCategories).length} 个已使用 tag 就绪（分类建议用）`)

  const indexed = Object.values(storedModels).filter(Boolean)
  if (indexed.length) {
    console.log(`索引由 ${[...new Set(indexed)].join(' / ')} 建立`)
    if (!indexed.every(model => model === EMBED_MODEL)) {
      console.warn(`当前查询模型 ${EMBED_MODEL} 与索引不一致，向量空间不同，检索结果不可信`)
    }
  }
}

app.listen(PORT, async () => {
  console.log(`RAG 服务已启动：http://localhost:${PORT}`)
  await loadTables()
})
