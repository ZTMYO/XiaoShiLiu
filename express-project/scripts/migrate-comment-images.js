#!/usr/bin/env node
/**
 * 评论图片迁移工具
 *
 * 旧版本把评论图片以 <img> 标签拼在 comments.content 里；
 * 新版本改为写入 comment_images 表，并由接口返回 images 数组。
 *
 * 本工具会扫描旧评论，把内嵌图片迁移到 comment_images，并从正文中移除这些标签。
 *
 * 用法（在 express-project 目录执行）：
 *   node scripts/migrate-comment-images.js                 # 预览，不写数据库
 *   node scripts/migrate-comment-images.js --apply         # 执行迁移
 *   node scripts/migrate-comment-images.js --batch-size=100
 *
 * 说明：
 *   - 默认只预览，加 --apply 才写库
 *   - 按批处理，当前批次失败会回滚
 *   - 幂等：已写入 comment_images 的图片不会重复插入，可重复执行
 *   - comment_images 表不存在时会自动创建
 */

const DEFAULT_BATCH_SIZE = 200
const MAX_IMAGE_URL_LENGTH = 500

const CREATE_COMMENT_IMAGES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS \`comment_images\` (
    \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '图片ID',
    \`comment_id\` bigint(20) NOT NULL COMMENT '评论ID',
    \`image_url\` varchar(500) NOT NULL COMMENT '图片URL',
    PRIMARY KEY (\`id\`),
    KEY \`idx_comment_id\` (\`comment_id\`),
    CONSTRAINT \`comment_images_ibfk_1\` FOREIGN KEY (\`comment_id\`) REFERENCES \`comments\` (\`id\`) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='评论图片表'
`

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

/**
 * 解析 HTML 实体，避免把 a=1&amp;b=2 这种 URL 原样写进数据库
 */
function decodeHtmlEntities(value) {
  return String(value || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    const lower = code.toLowerCase()

    if (lower.startsWith('#x')) {
      const codePoint = Number.parseInt(lower.slice(2), 16)
      return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match
    }

    if (lower.startsWith('#')) {
      const codePoint = Number.parseInt(lower.slice(1), 10)
      return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match
    }

    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
      ? NAMED_ENTITIES[lower]
      : match
  })
}

/**
 * 读取标签属性，兼容双引号、单引号和裸值写法
 */
function getAttribute(tag, name) {
  const pattern = new RegExp(
    "(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'=<>`]+))",
    'i'
  )
  const match = pattern.exec(tag)
  if (!match) return null
  return match[1] ?? match[2] ?? match[3] ?? null
}

/**
 * 只接受旧渲染逻辑允许的图片地址，并限制在数据库字段长度内
 */
function normalizeImageUrl(rawUrl) {
  if (!rawUrl) return null

  const url = decodeHtmlEntities(rawUrl).trim()
  if (!url || url.length > MAX_IMAGE_URL_LENGTH) return null
  if (/[\u0000-\u001f\u007f]/.test(url)) return null
  if (!/^https?:\/\//i.test(url) && !url.startsWith('/api/')) return null

  return url
}

function isInlineSticker(tag) {
  const className = getAttribute(tag, 'class')
  if (!className) return false
  return className.toLowerCase().split(/\s+/).includes('inline-sticker')
}

/**
 * 从评论正文中提取图片 URL，并返回移除图片标签后的正文。
 * 行内表情（inline-sticker）属于正文，保持原样。
 */
function parseCommentContent(content) {
  const images = []
  const seen = new Set()
  let skipped = 0

  const text = String(content || '')
    .replace(/<img\b[^>]*>/gi, (tag) => {
      if (isInlineSticker(tag)) return tag

      const imageUrl = normalizeImageUrl(getAttribute(tag, 'src'))
      if (!imageUrl) {
        skipped += 1
        return ''
      }

      if (!seen.has(imageUrl)) {
        seen.add(imageUrl)
        images.push(imageUrl)
      }
      return ''
    })
    .trim()

  return { text, images, skipped }
}

async function hasCommentImagesTable(connection) {
  const [rows] = await connection.query("SHOW TABLES LIKE 'comment_images'")
  return rows.length > 0
}

async function ensureCommentImagesTable(connection, apply, log) {
  if (await hasCommentImagesTable(connection)) return true

  if (!apply) {
    log('comment_images 表不存在，执行 --apply 时会自动创建')
    return false
  }

  await connection.query(CREATE_COMMENT_IMAGES_TABLE_SQL)
  log('已创建 comment_images 表')
  return true
}

function printExamples(examples, log, apply) {
  if (examples.length === 0) return

  log(apply ? '\n已迁移评论（最多显示 5 条）:' : '\n待迁移评论（最多显示 5 条）:')
  examples.forEach((example) => {
    log(`  评论 #${example.id}: ${example.images.length} 张图片`)
    example.images.slice(0, 3).forEach((url) => log(`    - ${url}`))
    if (example.images.length > 3) {
      log(`    - ... 另有 ${example.images.length - 3} 张`)
    }
  })
}

/**
 * 执行迁移。传入 connection 而不是内部创建，方便测试和复用。
 */
async function runMigration(connection, options = {}) {
  const apply = options.apply === true
  const batchSize = options.batchSize || DEFAULT_BATCH_SIZE
  const log = options.log || console.log

  const tableReady = await ensureCommentImagesTable(connection, apply, log)

  const [countRows] = await connection.query(
    "SELECT COUNT(*) AS total FROM comments WHERE content LIKE '%<img%'"
  )
  const candidateCount = Number(countRows[0].total)

  log(`数据库: ${connection.config ? connection.config.database : '当前连接'}`)
  log(`找到 ${candidateCount} 条正文中包含 <img> 的评论`)
  if (!apply) log('当前为预览模式，不会修改数据库\n')

  let lastId = 0
  let scannedComments = 0
  let changedComments = 0
  let migratedImages = 0
  let skippedComments = 0
  let skippedImages = 0
  const examples = []

  while (true) {
    const [comments] = await connection.query(
      "SELECT id, content FROM comments WHERE content LIKE '%<img%' AND id > ? ORDER BY id ASC LIMIT ?",
      [lastId, batchSize]
    )

    if (comments.length === 0) break

    if (apply) await connection.beginTransaction()

    try {
      for (const comment of comments) {
        lastId = comment.id
        scannedComments += 1

        const parsed = parseCommentContent(comment.content)
        skippedImages += parsed.skipped

        // 没有可迁移的图片（例如只有行内表情），正文保持原样
        if (parsed.images.length === 0) {
          skippedComments += 1
          continue
        }

        let existingImages = new Set()
        if (tableReady) {
          const [existingRows] = await connection.query(
            'SELECT image_url FROM comment_images WHERE comment_id = ?',
            [comment.id]
          )
          existingImages = new Set(existingRows.map((row) => row.image_url))
        }

        const newImages = parsed.images.filter((url) => !existingImages.has(url))
        const contentChanged = parsed.text !== comment.content

        if (newImages.length === 0 && !contentChanged) continue

        if (apply) {
          if (contentChanged) {
            await connection.query('UPDATE comments SET content = ? WHERE id = ?', [
              parsed.text,
              comment.id
            ])
          }

          if (newImages.length > 0) {
            await connection.query(
              'INSERT INTO comment_images (comment_id, image_url) VALUES ?',
              [newImages.map((url) => [comment.id, url])]
            )
          }
        }

        changedComments += 1
        migratedImages += newImages.length

        if (examples.length < 5) {
          examples.push({ id: comment.id, images: newImages.length > 0 ? newImages : parsed.images })
        }
      }

      if (apply) await connection.commit()
    } catch (error) {
      if (apply) await connection.rollback()
      throw error
    }

    if (candidateCount > batchSize) {
      log(`已扫描 ${scannedComments}/${candidateCount} 条`)
    }
  }

  log('')
  log(apply ? '迁移完成' : '预览完成（未写库）')
  log(`  扫描评论: ${scannedComments} 条`)
  log(`  更新评论: ${changedComments} 条`)
  log(`  迁移图片: ${migratedImages} 张`)
  if (skippedComments > 0) {
    log(`  跳过评论: ${skippedComments} 条（正文含图片，但没有可迁移的有效图片）`)
  }
  if (skippedImages > 0) {
    log(`  忽略图片: ${skippedImages} 张（地址为空、非 http(s)/api 或超过 500 字符）`)
  }

  printExamples(examples, log, apply)

  if (!apply) {
    log('\n确认无误后执行: node scripts/migrate-comment-images.js --apply')
  }

  return {
    candidateCount,
    scannedComments,
    changedComments,
    migratedImages,
    skippedComments,
    skippedImages
  }
}

function parseArgs(argv) {
  const options = { apply: false, batchSize: DEFAULT_BATCH_SIZE, help: false }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    if (arg === '--apply') {
      options.apply = true
    } else if (arg === '--dry-run') {
      options.apply = false
    } else if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--batch-size') {
      options.batchSize = Number.parseInt(argv[index + 1], 10)
      index += 1
    } else if (arg.startsWith('--batch-size=')) {
      options.batchSize = Number.parseInt(arg.slice('--batch-size='.length), 10)
    } else {
      throw new Error(`未知参数: ${arg}`)
    }
  }

  if (!Number.isInteger(options.batchSize) || options.batchSize < 1 || options.batchSize > 5000) {
    throw new Error('--batch-size 必须是 1-5000 之间的整数')
  }

  return options
}

function printHelp() {
  console.log(`评论图片迁移工具

把旧评论正文中的 <img> 图片迁移到 comment_images 表，并从正文移除。

用法:
  node scripts/migrate-comment-images.js                 预览（默认）
  node scripts/migrate-comment-images.js --apply         执行迁移
  node scripts/migrate-comment-images.js --batch-size=100
  node scripts/migrate-comment-images.js --help

选项:
  --apply          真正写入数据库（不加则只预览）
  --dry-run        显式指定预览
  --batch-size=N   每批处理的评论数，默认 ${DEFAULT_BATCH_SIZE}
  -h, --help       显示帮助`)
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

  // 延迟加载配置，测试纯解析函数时不会创建连接池
  const { pool } = require('../config/config')
  let connection

  try {
    connection = await pool.getConnection()
    await runMigration(connection, options)
  } catch (error) {
    console.error(`\n迁移失败: ${error.message}`)
    process.exitCode = 1
  } finally {
    if (connection) connection.release()
    await pool.end()
  }
}

if (require.main === module) {
  main()
}

module.exports = {
  decodeHtmlEntities,
  getAttribute,
  normalizeImageUrl,
  parseCommentContent,
  runMigration
}
