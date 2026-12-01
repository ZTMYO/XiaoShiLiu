import mysql from 'mysql2/promise'
import * as lancedb from '@lancedb/lancedb'
import { embedBatch, EMBED_MODEL, PROVIDER, formatUsage } from './embed.js'
import { writeTable, saveCentroid, loadCentroidIfExists, loadVectorCache, DB_DIR } from './store.js'
import { dot, meanVector, stripCentroid, unit } from './vector.js'
import { isTextCard, stripTextCardPrefix } from './text-card.js'

const BATCH_SIZE = 8

async function fetchImageDescriptions() {
  const conn = await mysql.createConnection({
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    database: process.env.MYSQL_DATABASE
  })

  try {
    const [rows] = await conn.query(`
      SELECT pi.id, pi.post_id, pi.image_url, pi.description, p.title AS post_title
      FROM post_images pi
      JOIN posts p ON p.id = pi.post_id
      WHERE p.status = 0
        AND pi.description IS NOT NULL AND TRIM(pi.description) <> ''
      ORDER BY pi.id
    `)
    return rows
  } finally {
    await conn.end()
  }
}

async function main() {
  const startedAt = Date.now()

  const images = await fetchImageDescriptions()
  if (!images.length) {
    console.log('没有带描述词的图片，无需入库')
    return
  }
  console.log(`读取到 ${images.length} 张带描述词的图片，使用 ${EMBED_MODEL}（${PROVIDER}）生成向量`)

  // 文字卡片的描述文本要用去掉前缀的那段来向量化，否则前缀本身也成了语义
  const texts = images.map(item => stripTextCardPrefix(item.description))
  // 查缓存用的键必须是上次写进库的那个字段（带前缀的原始描述），两边对齐才能命中
  const keys = images.map(item => String(item.description).trim())

  // 增量入库：库里已有的文本直接复用旧向量，只有新增或改过描述的才真正调模型
  const stored = await loadVectorCache('image', 'description', EMBED_MODEL)
  // 复用成立的前提是质心还在——旧向量是按它剥离的，缺了就没法把新旧向量放进同一空间
  let centroid = stored.reusable ? loadCentroidIfExists('image') : null
  const cache = centroid ? stored.cache : new Map()
  if (stored.rows) {
    console.log(cache.size
      ? `库中已有 ${stored.rows} 条，按描述文本比对复用`
      : `库中已有的 ${stored.rows} 条是 ${stored.storedModel || '其他模型'} 生成的，向量空间不同，整表重建`)
  }

  const vectors = new Array(images.length)
  // 标记哪些是复用来的：缓存里的向量是上次写库时已经剥离过质心的，绝不能再剥一次
  // （每跑一次增量入库都多剥一层，全库相似度会整体塌陷，检索直接就搜不出来了）
  const reused = new Array(images.length).fill(false)
  const pending = []
  keys.forEach((key, index) => {
    const hit = cache.get(key)
    if (hit) { vectors[index] = hit; reused[index] = true }
    else pending.push(index)
  })
  console.log(`复用旧向量 ${images.length - pending.length} 条，需要新算 ${pending.length} 条`)

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const slice = pending.slice(i, i + BATCH_SIZE)
    const fresh = await embedBatch(slice.map(index => texts[index]))
    slice.forEach((index, offset) => { vectors[index] = fresh[offset] })
    process.stdout.write(`\r向量化进度 ${Math.min(i + BATCH_SIZE, pending.length)}/${pending.length}`)
  }
  if (pending.length) process.stdout.write('\n')

  const dim = vectors[0].length
  console.log(`其中文字配图 ${images.filter(item => isTextCard(item.description)).length} 张（只走字面命中，不参与向量召回）`)

  // 剥离语料质心方向：embedding 各向异性校正，把「对任何查询都给中等分」的公共分量去掉。
  // 有复用就不能重算质心，否则旧向量（按旧质心剥离）和新向量会分处两个空间，只能沿用磁盘那份。
  if (!centroid) {
    // 质心只按真正参与向量召回的照片算，文字卡片的短句会把质心带偏
    const photoVectors = vectors.filter((_, index) => !isTextCard(images[index].description))
    centroid = unit(meanVector(photoVectors.length ? photoVectors : vectors, dim))
    saveCentroid('image', centroid)
    const projection = vectors.reduce((sum, v) => sum + dot(v, centroid), 0) / vectors.length
    console.log(`已重算语料质心（${dim} 维），质心方向上的平均投影 ${projection.toFixed(3)}（原始空间）`)
  } else {
    console.log(`沿用已保存的语料质心（${dim} 维），新旧向量在同一空间`)
  }

  const rows = images.map((item, index) => ({
    id: Number(item.id),
    post_id: Number(item.post_id),
    post_title: item.post_title || '',
    image_url: item.image_url,
    // 库里保留带前缀的原始描述，检索侧靠它认出文字卡片
    description: item.description.trim(),
    // 专供 BM25 的检索文本：标题里的品牌、地名等专有名词描述里未必有（如"迪士尼"）
    index_text: `${texts[index]} ${item.post_title || ''}`.trim(),
    // 复用来的向量已经剥过质心，只有新算的才需要剥
    vector: reused[index] ? vectors[index] : stripCentroid(vectors[index], centroid),
    // 记下模型名：换 provider 后下次入库能自己发现向量空间变了，必须整表重建
    embed_model: EMBED_MODEL
  }))

  console.log(`写入 LanceDB（${DB_DIR}，维度 ${dim}）`)
  const table = await writeTable('image', rows)

  // 关键词那一路交给 LanceDB 原生 BM25 全文索引，icu 分词器可直接切中文
  await table.createIndex('index_text', {
    config: lancedb.Index.fts({ baseTokenizer: 'icu' }),
    replace: true
  })

  console.log(`完成：${await table.countRows()} 条（含 BM25 全文索引），总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
  console.log(formatUsage('图片描述入库'))
}

main().catch(err => {
  console.error('\n入库失败：', err.message)
  process.exit(1)
})
