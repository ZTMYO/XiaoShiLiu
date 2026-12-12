#!/usr/bin/env node
/**
 * 媒体迁移工具：旧版 /api/files/* 存储 → 内容寻址 /api/media/:hash
 *
 * 背景（提交 101ceba「媒体访问统一为内容寻址的 /api/media/:hash」）：
 *   - 旧的访问地址 /api/files/images/<文件名>、/api/files/videos/<文件名> 已随 routes/files.js 一起删除；
 *   - 旧的存储布局 uploads/images/<文件名>、uploads/videos/<文件名> 不再被读取；
 *   - 新的唯一地址是 /api/media/<64 位 sha256>，文件落在
 *     <LOCAL_UPLOAD_DIR>/<hash 前2位>/<hash 第3-4位>/<hash>/<hash>.<ext>。
 * 升级后数据库里的旧地址和磁盘上的旧文件因此全部失效，本工具负责一次性补齐这两件事。
 *
 * 它做两件事：
 *   1. 本地文件：扫描 <LOCAL_UPLOAD_DIR>/images、/videos 下的旧文件，按内容算 sha256，
 *      移动到内容寻址布局；同内容重复文件只保留一份；扩展名按文件头修正（读取端只认白名单扩展名）。
 *   2. 数据表：把 post_images.image_url、post_videos.video_url / cover_url、
 *      comment_images.image_url、users.avatar 中的旧地址改写为 /api/media/<hash>。
 *      兼容相对地址、带域名的绝对地址、服务器绝对路径（含 Windows 反斜杠）以及
 *      「<hash>_<随机串>.<ext>」这类老文件名（文件名本身带哈希时直接取哈希）。
 *
 * 用法（在 express-project 目录执行）：
 *   node scripts/migrate-media-urls.js                     # 预览：只统计，不移动文件、不写库
 *   node scripts/migrate-media-urls.js --apply             # 执行迁移
 *   node scripts/migrate-media-urls.js --apply --skip-db   # 只迁移文件
 *   node scripts/migrate-media-urls.js --apply --skip-files # 只迁移数据表（需已有清单，见下）
 *   node scripts/migrate-media-urls.js --dir /data/uploads --report migrate-report.json
 *
 * 说明：
 *   - 默认只预览；--apply 才会真的移动文件 / 写数据库，建议先备份数据库与 uploads 目录
 *   - 幂等：可重复执行；已迁移的文件不在 images/videos 下，已改写的地址不再是旧地址
 *   - 先移动文件、再改数据表；两次之间失败时重跑即可（文件已迁移而库未改时用清单继续）
 *   - 每次 --apply 会在 uploads 根目录写清单 <LOCAL_UPLOAD_DIR>/.media-migration-manifest.json，
 *     记录「旧文件名 → 哈希」，--skip-files 时靠它把库里的旧地址对上文件
 *   - 数据库连接沿用 config/config.js 的 DB_* 配置；某张表不存在时自动跳过
 *   - 无法解析的旧地址不会被改写，会列在报告的 unresolved 中；加 --strict 时以退出码 2 结束
 */

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const HASH_PATTERN = /^[a-f0-9]{64}$/
// 与 utils/fileHelpers.js 的 EXTENSIONS 保持一致：不在其中的扩展名，/api/media 不会返回文件
const EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm']
const LEGACY_KINDS = ['images', 'videos']
const DEFAULT_BATCH_SIZE = 200
const MANIFEST_VERSION = 1
const MANIFEST_FILENAME = '.media-migration-manifest.json'

// 需要改写的媒体列；表不存在时跳过
const MEDIA_COLUMNS = [
  { table: 'post_images', column: 'image_url' },
  { table: 'post_videos', column: 'video_url' },
  { table: 'post_videos', column: 'cover_url' },
  { table: 'comment_images', column: 'image_url' },
  { table: 'users', column: 'avatar' }
]

// 旧地址里出现过的媒体前缀。第一组是文件类别，第二组是旧文件名。
// 允许 / 与 \ 两种分隔符：老版本视频地址曾把服务器绝对路径写进库。
const LEGACY_URL_PATTERNS = [
  /(?:^|[\\/])api[\\/]files[\\/](images|videos)[\\/]([^\\/?#\s]+)/i,
  /(?:^|[\\/])(?:api[\\/])?uploads[\\/](images|videos)[\\/]([^\\/?#\s]+)/i
]

function log(message = '') {
  console.log(message)
}

/* ------------------------------------------------------------------ */
/* 地址解析                                                           */
/* ------------------------------------------------------------------ */

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * 判断数据库里的一个值是「已是新地址」「旧地址」还是「跟本地存储无关」。
 * 只依赖值本身，不查库、不读盘，便于单测。
 */
function classifyMediaValue(rawValue) {
  const value = String(rawValue ?? '').trim()
  if (!value) return { type: 'empty' }

  if (value.startsWith('/api/media/')) {
    const hash = value.slice('/api/media/'.length).split(/[?#]/)[0]
    return HASH_PATTERN.test(hash)
      ? { type: 'new', hash }
      : { type: 'other', reason: '不是合法的 /api/media/<sha256> 地址' }
  }

  if (HASH_PATTERN.test(value)) return { type: 'new', hash: value }

  for (const pattern of LEGACY_URL_PATTERNS) {
    const match = pattern.exec(value)
    if (!match) continue
    const name = safeDecodeURIComponent(match[2])
    return {
      type: 'legacy',
      kind: match[1].toLowerCase(),
      name,
      raw: value
    }
  }

  return { type: 'other' }
}

/**
 * 由旧文件名或索引得到内容哈希。
 * 优先用文件名里自带的哈希（04b78b9 起文件名是 <sha256>.<ext> 或 <sha256>_<随机串>.<ext>），
 * 否则查迁移索引（旧文件名 → 哈希）。
 */
function resolveLegacyHash(ref, index) {
  const { kind, name } = ref
  if (HASH_PATTERN.test(name)) return name

  // 04b78b9 之后的文件名是 <sha256>.<ext> 或 <sha256>_<随机串>.<ext>，哈希直接可用
  const hashPrefix = /^([a-f0-9]{64})(?:[._-]|$)/.exec(name)
  if (hashPrefix) return hashPrefix[1]

  const exact = index.get(kind, name)
  if (exact) return exact

  const decoded = safeDecodeURIComponent(name)
  if (decoded !== name) {
    const decodedHash = index.get(kind, decoded)
    if (decodedHash) return decodedHash
  }

  // 同名文件出现在另一个类别（例如 images 与 videos 同名）且哈希一致时才回退，
  // 多个不同哈希的候选一律视为无法判定，避免把引用改到错误的文件上
  return index.uniqueHash(name) || index.uniqueHash(decoded)
}

/* ------------------------------------------------------------------ */
/* 文件布局                                                           */
/* ------------------------------------------------------------------ */

function mediaDirectory(root, hash) {
  return path.join(root, hash.slice(0, 2), hash.slice(2, 4), hash)
}

function mediaFilePath(root, hash, ext) {
  return path.join(mediaDirectory(root, hash), `${hash}${ext}`)
}

/** 读文件头，用于按内容判断真实扩展名 */
async function readFileHeader(filePath, length = 32) {
  let handle
  try {
    handle = await fs.promises.open(filePath, 'r')
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    if (handle) await handle.close()
  }
}

function sniffExtension(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return '.jpg'
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png'
  if (buffer.length >= 6) {
    const head = buffer.subarray(0, 6).toString('latin1')
    if (head === 'GIF87a' || head === 'GIF89a') return '.gif'
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF') {
    const form = buffer.subarray(8, 12).toString('latin1')
    if (form === 'WEBP') return '.webp'
    if (form === 'AVI ') return '.avi'
  }
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1')
    return brand.startsWith('qt') ? '.mov' : '.mp4'
  }
  if (buffer.length >= 4) {
    const head = buffer.subarray(0, 4)
    if (head.equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return '.webm'
    if (head.equals(Buffer.from([0x30, 0x26, 0xb2, 0x75]))) return '.wmv'
    if (head.equals(Buffer.from([0x46, 0x4c, 0x56, 0x01]))) return '.flv'
  }
  return null
}

/**
 * 决定迁移后的扩展名：内容优先，其次原扩展名。
 * 读端只认 EXTENSIONS 白名单，返回 null 表示这个文件迁移后也无法通过 /api/media 访问。
 */
function detectExtension(fileName, header) {
  const sniffed = sniffExtension(header)
  if (sniffed) return sniffed
  const ext = path.extname(fileName).toLowerCase()
  return EXTENSIONS.includes(ext) ? ext : null
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function moveFile(source, target) {
  try {
    await fs.promises.rename(source, target)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    // 跨设备（例如 uploads 挂了独立磁盘）时退化为复制 + 删除
    await fs.promises.copyFile(source, target)
    await fs.promises.unlink(source)
  }
}

/** 扫描旧目录下的文件（只处理目录直接子文件，不递归） */
async function collectLegacyFiles(root, kinds = LEGACY_KINDS) {
  const files = []
  const skipped = []

  for (const kind of kinds) {
    const dir = path.join(root, kind)
    let entries
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }

    for (const entry of entries) {
      if (!entry.isFile()) {
        skipped.push({ kind, name: entry.name, reason: '跳过子目录' })
        continue
      }
      files.push({ kind, name: entry.name, filePath: path.join(dir, entry.name) })
    }
  }

  return { files, skipped }
}

/** 计算哈希 + 目标路径，得到迁移计划；不落盘 */
async function planFileMigrations(root, files, options = {}) {
  const operations = []
  const skipped = []

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]
    if (files.length > 200 && index % 200 === 0) log(`  已计算哈希 ${index}/${files.length}`)

    let hash
    let header
    try {
      hash = await hashFile(file.filePath)
      header = await readFileHeader(file.filePath)
    } catch (error) {
      skipped.push({ ...file, reason: `读取失败: ${error.message}` })
      continue
    }

    const ext = detectExtension(file.name, header)
    if (!ext) {
      skipped.push({
        ...file,
        hash,
        reason: `扩展名 ${path.extname(file.name) || '(无)'} 不在 /api/media 白名单内，迁移后也无法访问`
      })
      continue
    }

    operations.push({ ...file, hash, ext, targetPath: mediaFilePath(root, hash, ext) })
  }

  return { operations, skipped }
}

/**
 * 执行迁移计划。apply=false 时只打印计划。
 * 目标文件已存在且大小一致 → 同一内容已迁移过，删除旧文件（去重）；
 * 大小不一致只可能是 sha256 碰撞或磁盘异常，保守跳过并记录。
 */
async function applyFileMigrations(operations, options = {}) {
  const { apply = false, copy = false } = options
  const stats = { planned: 0, moved: 0, deduplicated: 0, copied: 0, skipped: [] }

  for (const operation of operations) {
    const relativeSource = path.relative(process.cwd(), operation.filePath)
    const relativeTarget = path.relative(process.cwd(), operation.targetPath)

    if (!apply) {
      stats.planned += 1
      if (stats.planned <= 10) log(`  [预览] ${relativeSource} -> ${relativeTarget}`)
      continue
    }

    await fs.promises.mkdir(path.dirname(operation.targetPath), { recursive: true })

    let targetSize = null
    try {
      targetSize = (await fs.promises.stat(operation.targetPath)).size
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }

    if (targetSize !== null) {
      const sourceSize = (await fs.promises.stat(operation.filePath)).size
      if (sourceSize !== targetSize) {
        stats.skipped.push({ ...operation, reason: '目标已存在且大小不同，未删除旧文件' })
        continue
      }
      if (!copy) await fs.promises.unlink(operation.filePath)
      stats.deduplicated += 1
      continue
    }

    if (copy) {
      await fs.promises.copyFile(operation.filePath, operation.targetPath)
      stats.copied += 1
    } else {
      await moveFile(operation.filePath, operation.targetPath)
      stats.moved += 1
    }
  }

  return stats
}

/* ------------------------------------------------------------------ */
/* 迁移清单：旧文件名 -> 哈希                                          */
/* ------------------------------------------------------------------ */

function createMediaIndex() {
  const byKind = new Map()
  const byName = new Map()

  return {
    add(kind, name, hash) {
      byKind.set(`${kind}/${name}`, hash)
      if (!byName.has(name)) byName.set(name, new Set())
      byName.get(name).add(hash)
    },
    get(kind, name) {
      return byKind.get(`${kind}/${name}`) || null
    },
    uniqueHash(name) {
      const hashes = byName.get(name)
      return hashes && hashes.size === 1 ? [...hashes][0] : null
    }
  }
}

function loadManifest(manifestPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!parsed || parsed.version !== MANIFEST_VERSION || typeof parsed.entries !== 'object') {
      return { entries: {}, loaded: false }
    }
    return { entries: parsed.entries, loaded: true }
  } catch {
    return { entries: {}, loaded: false }
  }
}

function saveManifest(manifestPath, entries) {
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify({ version: MANIFEST_VERSION, updatedAt: new Date().toISOString(), entries }, null, 2)}\n`
  )
}

function buildMediaIndex({ manifestEntries, operations }) {
  const index = createMediaIndex()

  for (const [key, entry] of Object.entries(manifestEntries || {})) {
    const [kind, ...nameParts] = key.split('/')
    const hash = typeof entry === 'string' ? entry : entry?.hash
    if (kind && nameParts.length > 0 && HASH_PATTERN.test(hash || '')) {
      index.add(kind, nameParts.join('/'), hash)
    }
  }

  for (const operation of operations) {
    if (operation.hash) index.add(operation.kind, operation.name, operation.hash)
  }

  return index
}

/* ------------------------------------------------------------------ */
/* 数据表改写                                                         */
/* ------------------------------------------------------------------ */

async function getTableNames(connection) {
  const [rows] = await connection.query('SHOW TABLES')
  return new Set(rows.map((row) => Object.values(row)[0]))
}

/**
 * 逐批处理一列的旧地址。
 * 用 LIKE 先把「大概相关」的行捞出来，再在 JS 里精确判定前缀，
 * 避免在 SQL 里处理反斜杠转义（Windows 绝对路径）。
 */
async function migrateColumn(connection, { table, column, batchSize, apply, index, stats, unresolved }) {
  let lastId = 0
  let scanned = 0
  const key = `${table}.${column}`
  stats[key] = { scanned: 0, updated: 0, ignored: 0 }

  while (true) {
    const [rows] = await connection.query(
      `SELECT id, \`${column}\` AS value FROM \`${table}\`
        WHERE id > ? AND \`${column}\` IS NOT NULL
          AND (\`${column}\` LIKE ? OR \`${column}\` LIKE ?)
        ORDER BY id LIMIT ?`,
      [lastId, '%files%', '%uploads%', batchSize]
    )
    if (rows.length === 0) break

    if (apply) await connection.beginTransaction()
    try {
      for (const row of rows) {
        scanned += 1
        stats[key].scanned += 1

        const ref = classifyMediaValue(row.value)
        if (ref.type === 'other' || ref.type === 'empty' || ref.type === 'new') {
          // 已迁移过、或云端/外链地址，保持原样
          if (ref.type === 'other' || ref.type === 'new') stats[key].ignored += 1
          continue
        }

        const hash = resolveLegacyHash(ref, index)
        if (!hash) {
          unresolved.push({ table, column, id: row.id, value: row.value, reason: '找不到对应的本地文件' })
          stats[key].ignored += 1
          continue
        }

        const newValue = `/api/media/${hash}`
        if (row.value === newValue) continue

        if (apply) {
          await connection.query(`UPDATE \`${table}\` SET \`${column}\` = ? WHERE id = ?`, [newValue, row.id])
        }
        stats[key].updated += 1
      }
      if (apply) await connection.commit()
    } catch (error) {
      if (apply) await connection.rollback()
      throw error
    }

    lastId = rows[rows.length - 1].id
  }

  return scanned
}

async function migrateDatabase(connection, options, index, stats, unresolved) {
  const tables = await getTableNames(connection)
  const columns = MEDIA_COLUMNS.filter(({ table }) => tables.has(table))
  const missing = MEDIA_COLUMNS.filter(({ table }) => !tables.has(table)).map(({ table }) => table)

  if (missing.length > 0) log(`  跳过不存在的表: ${[...new Set(missing)].join(', ')}`)

  for (const column of columns) {
    await migrateColumn(connection, {
      ...column,
      batchSize: options.batchSize,
      apply: options.apply,
      index,
      stats,
      unresolved
    })
  }

  return columns
}

/* ------------------------------------------------------------------ */
/* CLI                                                                */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const options = {
    apply: false,
    copy: false,
    skipFiles: false,
    skipDb: false,
    strict: false,
    dir: null,
    kinds: LEGACY_KINDS,
    batchSize: DEFAULT_BATCH_SIZE,
    manifest: null,
    report: null,
    json: false,
    help: false
  }

  const readValue = (index, arg) => {
    if (arg.includes('=')) return arg.slice(arg.indexOf('=') + 1)
    const value = argv[index + 1]
    if (value === undefined) throw new Error(`${arg} 缺少取值`)
    return value
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const name = arg.split('=')[0]

    switch (name) {
      case '--apply':
        options.apply = true
        break
      case '--dry-run':
        options.apply = false
        break
      case '--copy':
        options.copy = true
        break
      case '--skip-files':
        options.skipFiles = true
        break
      case '--skip-db':
        options.skipDb = true
        break
      case '--strict':
        options.strict = true
        break
      case '--dir':
        options.dir = readValue(index, arg)
        if (!arg.includes('=')) index += 1
        break
      case '--kinds':
        options.kinds = readValue(index, arg).split(',').map((item) => item.trim()).filter(Boolean)
        if (!arg.includes('=')) index += 1
        break
      case '--batch-size':
        options.batchSize = Number.parseInt(readValue(index, arg), 10)
        if (!arg.includes('=')) index += 1
        break
      case '--manifest':
        options.manifest = readValue(index, arg)
        if (!arg.includes('=')) index += 1
        break
      case '--report':
        options.report = readValue(index, arg)
        if (!arg.includes('=')) index += 1
        break
      case '--json':
        options.json = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        throw new Error(`未知参数: ${arg}`)
    }
  }

  if (!Number.isInteger(options.batchSize) || options.batchSize < 1 || options.batchSize > 5000) {
    throw new Error('--batch-size 必须是 1-5000 之间的整数')
  }
  if (options.kinds.length === 0) {
    throw new Error('--kinds 不能为空')
  }
  if (options.copy && !options.apply) {
    log('提示：--copy 只在 --apply 时生效')
  }

  return options
}

function resolveUploadRoot(options) {
  if (options.dir) return path.resolve(options.dir)
  const { config } = require('../config/config')
  return path.resolve(process.cwd(), config.upload.local.uploadDir)
}

function printHelp() {
  log(`媒体迁移工具（/api/files/* → /api/media/:hash）

本地文件：<uploadDir>/images、/videos → <uploadDir>/<h2>/<h4>/<hash>/<hash>.<ext>
数据表：post_images.image_url、post_videos.video_url / cover_url、
        comment_images.image_url、users.avatar 改写为 /api/media/<hash>

用法:
  node scripts/migrate-media-urls.js                          预览（默认）
  node scripts/migrate-media-urls.js --apply                  执行文件迁移 + 改库
  node scripts/migrate-media-urls.js --apply --skip-db        只迁移本地文件
  node scripts/migrate-media-urls.js --apply --skip-files     只改库（用清单或文件名里的哈希）
  node scripts/migrate-media-urls.js --apply --copy           复制文件而不是移动（旧文件保留）
  node scripts/migrate-media-urls.js --dir D:\\data\\uploads   指定 uploads 根目录
  node scripts/migrate-media-urls.js --report migrate.json    输出 JSON 报告

选项:
  --apply           真正执行；不加则只预览
  --dry-run         显式指定预览
  --copy            复制到新布局，保留旧文件（默认移动）
  --skip-files      跳过本地文件迁移
  --skip-db         跳过数据库改写
  --dir PATH        uploads 根目录，默认取配置 LOCAL_UPLOAD_DIR
  --kinds a,b       只扫描这些旧子目录，默认 images,videos
  --batch-size N    每批处理的数据库行数，默认 ${DEFAULT_BATCH_SIZE}
  --manifest PATH   迁移清单路径，默认 <uploadDir>/${MANIFEST_FILENAME}
  --report PATH     把统计与未解析清单写入 JSON
  --json            以 JSON 打印最终统计
  --strict          存在无法解析的旧地址时以退出码 2 结束
  -h, --help        显示帮助`)
}

/* ------------------------------------------------------------------ */
/* 主流程                                                             */
/* ------------------------------------------------------------------ */

async function runMigration(options)
{
  const root = resolveUploadRoot(options)
  const manifestPath = options.manifest
    ? path.resolve(options.manifest)
    : path.join(root, MANIFEST_FILENAME)

  log(`uploads 根目录: ${root}`)
  log(`模式: ${options.apply ? '执行迁移' : '预览（不移动文件、不写库）'}`)
  log('')

  let rootStat
  try {
    rootStat = await fs.promises.stat(root)
  } catch {
    throw new Error(`目录不存在: ${root}（可用 --dir 指定 uploads 根目录）`)
  }
  if (!rootStat.isDirectory()) throw new Error(`不是目录: ${root}`)

  const manifest = loadManifest(manifestPath)
  if (manifest.loaded) log(`已读取迁移清单: ${manifestPath}`)
  else if (fs.existsSync(manifestPath)) log(`警告：清单格式无法识别，已忽略: ${manifestPath}`)

  /* 1. 本地文件 */
  const fileStats = { planned: 0, moved: 0, deduplicated: 0, copied: 0, skipped: [] }
  let operations = []

  if (!options.skipFiles) {
    log('步骤 1/2：扫描本地旧文件')
    const { files, skipped } = await collectLegacyFiles(root, options.kinds)
    fileStats.skipped.push(...skipped)
    log(`  找到 ${files.length} 个旧文件`)

    const plan = await planFileMigrations(root, files, options)
    operations = plan.operations
    fileStats.skipped.push(...plan.skipped)
    if (plan.skipped.length > 0) {
      log(`  跳过 ${plan.skipped.length} 个文件（扩展名不在白名单或读取失败）`)
      for (const item of plan.skipped.slice(0, 5)) {
        log(`    - ${path.relative(root, item.filePath)}: ${item.reason}`)
      }
    }

    const applied = await applyFileMigrations(operations, { apply: options.apply, copy: options.copy })
    fileStats.planned = applied.planned
    fileStats.moved = applied.moved
    fileStats.deduplicated = applied.deduplicated
    fileStats.copied = applied.copied
    fileStats.skipped.push(...applied.skipped)
    if (options.apply) {
      log(`  文件迁移完成：移动 ${fileStats.moved}，去重 ${fileStats.deduplicated}，复制 ${fileStats.copied}，跳过 ${fileStats.skipped.length}`)
    } else {
      log(`  预览：将迁移 ${fileStats.planned} 个文件（重复内容会去重）`)
    }
  } else {
    log('步骤 1/2：已按 --skip-files 跳过本地文件')
  }

  /* 2. 迁移清单（供本轮改库，以及 --skip-files 的下一次执行） */
  const manifestEntries = { ...manifest.entries }
  for (const operation of operations) {
    if (operation.hash && (options.apply || !options.skipFiles)) {
      manifestEntries[`${operation.kind}/${operation.name}`] = {
        hash: operation.hash,
        ext: operation.ext
      }
    }
  }
  if (options.apply && !options.skipFiles) {
    try {
      saveManifest(manifestPath, manifestEntries)
      log(`  已更新迁移清单: ${manifestPath}`)
    } catch (error) {
      log(`  警告：写入迁移清单失败（不影响本次迁移）: ${error.message}`)
    }
  }

  const index = buildMediaIndex({ manifestEntries, operations })

  /* 3. 数据表 */
  const dbStats = {}
  const unresolved = []

  if (!options.skipDb) {
    log('')
    log('步骤 2/2：改写数据表中的旧媒体地址')
    const { pool } = require('../config/config')
    let connection
    try {
      connection = await pool.getConnection()
      const columns = await migrateDatabase(connection, { ...options }, index, dbStats, unresolved)
      for (const { table, column } of columns) {
        const stat = dbStats[`${table}.${column}`]
        log(`  ${table}.${column}: 检查 ${stat.scanned} 行，改写 ${stat.updated} 行，保持原样 ${stat.ignored} 行`)
      }
    } finally {
      if (connection) connection.release()
      await pool.end()
    }

    if (unresolved.length > 0) {
      log('')
      log(`无法解析的旧地址 ${unresolved.length} 条（保持原样，需人工处理）:`)
      for (const item of unresolved.slice(0, 20)) {
        log(`  - ${item.table}.${item.column} id=${item.id} ${item.value}`)
      }
      if (unresolved.length > 20) log(`  ... 其余 ${unresolved.length - 20} 条见报告`)
    }
  } else {
    log('步骤 2/2：已按 --skip-db 跳过数据库改写')
  }

  /* 4. 汇总 */
  const summary = {
    uploadRoot: root,
    apply: options.apply,
    files: {
      planned: fileStats.planned,
      moved: fileStats.moved,
      deduplicated: fileStats.deduplicated,
      copied: fileStats.copied,
      skipped: fileStats.skipped.length
    },
    database: dbStats,
    unresolved
  }

  log('')
  if (options.json) {
    log(JSON.stringify(summary, null, 2))
  } else {
    log(options.apply ? '迁移完成' : '预览完成（未改动任何文件或数据）')
  }
  if (!options.apply) {
    log('确认无误后执行: node scripts/migrate-media-urls.js --apply')
  }

  if (options.report) {
    const reportPath = path.resolve(options.report)
    fs.mkdirSync(path.dirname(reportPath), { recursive: true })
    fs.writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`)
    log(`报告已写入: ${reportPath}`)
  }

  return summary
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    printHelp()
    process.exitCode = 1
    return
  }

  if (options.help) {
    printHelp()
    return
  }

  try {
    const summary = await runMigration(options)
    if (options.strict && summary.unresolved.length > 0) process.exitCode = 2
  } catch (error) {
    console.error(`\n迁移失败: ${error.message}`)
    process.exitCode = 1
  }
}

if (require.main === module) {
  main()
}

module.exports = {
  HASH_PATTERN,
  EXTENSIONS,
  LEGACY_KINDS,
  MEDIA_COLUMNS,
  classifyMediaValue,
  resolveLegacyHash,
  createMediaIndex,
  sniffExtension,
  detectExtension,
  hashFile,
  collectLegacyFiles,
  planFileMigrations,
  applyFileMigrations,
  mediaDirectory,
  mediaFilePath,
  migrateColumn,
  parseArgs,
  runMigration
}
