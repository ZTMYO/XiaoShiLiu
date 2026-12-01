import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import * as lancedb from '@lancedb/lancedb'
import 'dotenv/config'

const DB_DIR = path.resolve(process.env.LANCEDB_DIR || './data/lancedb')

// 三张表服务于三种检索：图片描述（以图搜图）、笔记正文分块（知识库问答）、
// tag 名（标题→标签推荐）。分类不建向量表：它是笔记的属性而非可检索语料，
// 分类建议由推荐出的 tag 回落到它们历史被归到的分类上聚合（见 tagCategories）。
const TABLES = {
  image: process.env.LANCEDB_TABLE || 'image_desc',
  post: process.env.LANCEDB_POST_TABLE || 'post_chunks',
  tags: process.env.LANCEDB_TAGS_TABLE || 'tag_vectors'
}

async function connect() {
  return lancedb.connect(DB_DIR)
}

async function openTable(key = 'image') {
  const db = await connect()
  const names = await db.tableNames()
  if (!names.includes(TABLES[key])) return null
  return db.openTable(TABLES[key])
}

async function writeTable(key, rows) {
  const db = await connect()
  return db.createTable(TABLES[key], rows, { mode: 'overwrite' })
}

// 质心必须和向量一起留给检索侧：入库后的向量已经剥离过质心方向，光看它们反推不出来。
// 两张表各存一份，因为描述语料和正文语料的分布不同，质心不能共用。
function centroidFile(key) {
  return path.resolve(DB_DIR, '..', `centroid-${TABLES[key]}.json`)
}

function saveCentroid(key, centroid) {
  writeFileSync(centroidFile(key), JSON.stringify(centroid), 'utf8')
}

function loadCentroid(key = 'image') {
  const centroid = loadCentroidIfExists(key)
  if (!centroid) {
    throw new Error(`缺少质心文件 ${centroidFile(key)}，请先执行对应的 ingest`)
  }
  return centroid
}

/** 质心缺失时返回 null，供增量入库判断旧向量还能不能复用 */
function loadCentroidIfExists(key = 'image') {
  const file = centroidFile(key)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

// tag → 分类归属：每个 tag 历史上被哪些分类的笔记用过（来自 post_tags ⋈ posts ⋈ categories）。
// 只有真正被使用过的 tag 才有这份记录，分类建议完全建立在实数据上，无需给分类名建向量。
function tagCategoriesFile() {
  return path.resolve(DB_DIR, '..', 'tag-categories.json')
}

function saveTagCategories(map) {
  writeFileSync(tagCategoriesFile(), JSON.stringify(map), 'utf8')
}

function loadTagCategories() {
  const file = tagCategoriesFile()
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
}

/**
 * 读旧表，建「原文 → 已有向量」的缓存，供增量入库复用。
 * 重复跑 ingest 时文本没变的行直接拿旧向量，不再调用 embedding，这是省 token 的关键。
 *
 * 键用**入 source 的原始文本字段**（图片表是 description、正文表是 chunk_text），
 * 两侧保持一致即可；文本之前的清洗/剥离前缀发生在查表之后，不影响命中。
 *
 * 同时把旧表里记的模型名带出来：和当前 provider 不一致说明换了 embedding 模型，
 * 向量空间不同，必须整表重建，此时返回空缓存。
 */
async function loadVectorCache(key, textField, currentModel) {
  const table = await openTable(key)
  if (!table) return { cache: new Map(), records: [], rows: 0, reusable: false, storedModel: null }

  const records = await table.query().toArray()
  const storedModel = records.find(row => row.embed_model)?.embed_model || null
  // 旧表没记模型名（加这列之前建的）时按当前模型处理，下次写入就会补上
  const compatible = !storedModel || storedModel === currentModel

  const cache = new Map()
  if (compatible) {
    for (const row of records) {
      const text = row[textField]
      if (text && row.vector) cache.set(text, Array.from(row.vector))
    }
  }
  return { cache, records, rows: records.length, reusable: compatible, storedModel }
}

export {
  openTable, writeTable, saveCentroid, loadCentroid, loadCentroidIfExists,
  saveTagCategories, loadTagCategories, tagCategoriesFile,
  loadVectorCache, DB_DIR, TABLES
}
