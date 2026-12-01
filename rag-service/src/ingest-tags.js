/**
 * tag 名入库：把 MySQL tags 表里全部标签名向量化，写 LanceDB tag_vectors 表。
 *
 * 用途：输入一篇笔记的标题，用标题向量在 tag 表里找最近邻，做主题标签推荐。
 * tag 名是 2~8 字的短标签，直接按名字编码；和另两张表一样：
 *   · 增量入库，名字没变的标签复用旧向量不调模型
 *   · 算语料质心并剥离，查询侧剥离同一质心后检索（见 server.js /api/tag-recommend）
 *
 * 顺带导出 tag → 分类归属（post_tags ⋈ posts ⋈ categories）到 tag-categories.json，
 * 供分类建议按标签归属聚合，分类因此不需要建向量表。
 *
 * 用法：node src/ingest-tags.js
 */

import mysql from 'mysql2/promise'
import { embedBatch, EMBED_MODEL, PROVIDER, formatUsage } from './embed.js'
import {
  writeTable, saveCentroid, loadCentroidIfExists, loadVectorCache, DB_DIR,
  saveTagCategories, tagCategoriesFile
} from './store.js'
import { dot, meanVector, stripCentroid, unit } from './vector.js'

const BATCH_SIZE = 32

async function fetchTags() {
  const conn = await mysql.createConnection({
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    database: process.env.MYSQL_DATABASE
  })
  try {
    const [tags] = await conn.query(`
      SELECT id, name, use_count FROM tags
      WHERE name IS NOT NULL AND TRIM(name) <> ''
      ORDER BY id
    `)
    // tag 的历史归属：被哪些分类的笔记用过。只有进了 post_tags 的 tag 才有记录，
    // 这正是分类建议的实数据来源——没被用过的 tag 本就推不出分类
    const [pairs] = await conn.query(`
      SELECT t.name AS tag, c.name AS category, COUNT(*) AS cnt
      FROM post_tags pt
      JOIN tags t ON t.id = pt.tag_id
      JOIN posts p ON p.id = pt.post_id
      JOIN categories c ON c.id = p.category_id
      WHERE t.name IS NOT NULL AND TRIM(t.name) <> ''
        AND c.name IS NOT NULL AND TRIM(c.name) <> ''
      GROUP BY t.name, c.name
    `)
    const tagCategories = {}
    for (const row of pairs) {
      const tag = String(row.tag).trim()
      const category = String(row.category).trim()
      if (!tagCategories[tag]) tagCategories[tag] = {}
      tagCategories[tag][category] = Number(row.cnt)
    }
    return { tags, tagCategories }
  } finally {
    await conn.end()
  }
}

async function main() {
  const startedAt = Date.now()
  const { tags, tagCategories } = await fetchTags()
  if (!tags.length) {
    console.log('没有 tag，无需入库')
    return
  }
  console.log(`读取到 ${tags.length} 个 tag，使用 ${EMBED_MODEL}（${PROVIDER}）生成向量`)

  // 增量入库：按标签名比对旧向量，只有新 tag 或改过名的才真正调模型
  const stored = await loadVectorCache('tags', 'name', EMBED_MODEL)
  let centroid = stored.reusable ? loadCentroidIfExists('tags') : null
  const cache = centroid ? stored.cache : new Map()
  if (stored.rows) {
    console.log(cache.size
      ? `库中已有 ${stored.rows} 条，按标签名比对复用`
      : `库中已有的 ${stored.rows} 条是 ${stored.storedModel || '其他模型'} 生成的，向量空间不同，整表重建`)
  }

  const vectors = new Array(tags.length)
  const pending = []
  tags.forEach((tag, index) => {
    const name = String(tag.name).trim()
    const hit = cache.get(name)
    if (hit) vectors[index] = hit
    else pending.push(index)
  })
  console.log(`复用旧向量 ${tags.length - pending.length} 条，需要新算 ${pending.length} 条`)

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const slice = pending.slice(i, i + BATCH_SIZE)
    const fresh = await embedBatch(slice.map(index => tags[index].name))
    slice.forEach((index, offset) => { vectors[index] = fresh[offset] })
    process.stdout.write(`\r向量化进度 ${Math.min(i + BATCH_SIZE, pending.length)}/${pending.length}`)
  }
  if (pending.length) process.stdout.write('\n')

  const dim = vectors[0].length

  if (!centroid) {
    centroid = unit(meanVector(vectors, dim))
    saveCentroid('tags', centroid)
    const projection = vectors.reduce((sum, v) => sum + dot(v, centroid), 0) / vectors.length
    console.log(`已重算 tag 语料质心（${dim} 维），质心方向上的平均投影 ${projection.toFixed(3)}`)
  } else {
    console.log(`沿用已保存的 tag 质心（${dim} 维），新旧向量在同一空间`)
  }

  const rows = tags.map((tag, index) => ({
    id: Number(tag.id),
    name: String(tag.name).trim(),
    use_count: Number(tag.use_count),
    vector: stripCentroid(vectors[index], centroid),
    // 记录模型名：换 provider 后下次入库能发现向量空间变了，必须整表重建
    embed_model: EMBED_MODEL
  }))

  console.log(`写入 LanceDB（${DB_DIR}，维度 ${dim}）`)
  const table = await writeTable('tags', rows)
  console.log(`完成：${await table.countRows()} 个 tag，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)

  // 分类建议的实数据来源，随 tag 一起刷新，rebuild 时自动跟上
  saveTagCategories(tagCategories)
  console.log(`tag→分类归属 ${Object.keys(tagCategories).length} 条已写入 ${tagCategoriesFile()}`)

  console.log(formatUsage('tag 入库'))
}

main().catch(err => {
  console.error('\n入库失败：', err.message)
  process.exit(1)
})