#!/usr/bin/env node
/**
 * 加宽会话表的令牌字段：token / refresh_token 从 varchar(255) 扩为 varchar(512)。
 *
 * 背景：
 *   - JWT 增加 jti（UUID，36 字符）后令牌明显变长：普通用户约 227~240 字符，
 *     管理员用户名较长时会超过 255（admin.username 最长为 50 字符，token 可到 336 字符）；
 *   - token 列太短时 INSERT/UPDATE 会报 Data too long，登录失败且旧会话已被吊销；
 *   - 512 是 utf8mb4 下 token 唯一索引（512 * 4 = 2048 字节）仍低于 InnoDB 3072 字节上限的安全长度。
 *
 * 用法（在 express-project 目录执行）：
 *   node scripts/migrate-widen-session-tokens.js           # 预览：只检查，不改库
 *   node scripts/migrate-widen-session-tokens.js --apply   # 执行 ALTER TABLE
 *   node scripts/migrate-widen-session-tokens.js --help
 *
 * 说明：
 *   - 幂等：长度已达到 512 的字段会跳过，可重复执行；不修改、不清空已有数据；
 *   - 新库由 init-database.js / init-database.sql 直接按 varchar(512) 创建，无需执行本脚本。
 */

const TARGET_LENGTH = 512

const TARGET_COLUMNS = [
  { table: 'user_sessions', column: 'token', comment: '访问令牌' },
  { table: 'user_sessions', column: 'refresh_token', comment: '刷新令牌' },
  { table: 'admin_sessions', column: 'token', comment: '访问令牌' },
  { table: 'admin_sessions', column: 'refresh_token', comment: '刷新令牌' }
]

/**
 * 解析命令行参数
 * @param {string[]} argv - 不含 node、脚本路径的参数
 */
function parseArgs(argv = []) {
  const args = new Set(argv)
  const help = args.has('--help') || args.has('-h')
  return {
    apply: args.has('--apply'),
    help
  }
}

function printHelp() {
  console.log(`
用法: node scripts/migrate-widen-session-tokens.js [选项]

选项:
  --apply    执行迁移，把 user_sessions / admin_sessions 的 token、refresh_token 扩为 varchar(512)
             不加时只预览检查结果
  --help,-h  显示本帮助

示例:
  npm run migrate-widen-session-tokens
  npm run migrate-widen-session-tokens -- --apply

执行 --apply 前请先备份数据库。`)
}

async function getTokenColumns(conn) {
  const [rows] = await conn.query(
    `SELECT table_name AS tableName, column_name AS columnName,
            character_maximum_length AS maxLength, is_nullable AS isNullable
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name IN ('user_sessions', 'admin_sessions')
       AND column_name IN ('token', 'refresh_token')`
  )
  return rows
}

/**
 * 根据 information_schema 查询结果，找出长度不足、需要加宽的字段。
 * @param {Array} rows
 * @param {number} targetLength
 */
function planWidening(rows, targetLength = TARGET_LENGTH) {
  return rows
    .filter((row) => Number(row.maxLength) < targetLength)
    .map((row) => {
      const target = TARGET_COLUMNS.find(
        (item) => item.table === row.tableName && item.column === row.columnName
      )
      return {
        table: row.tableName,
        column: row.columnName,
        currentLength: Number(row.maxLength),
        isNullable: row.isNullable === 'YES',
        comment: target.comment
      }
    })
}

/**
 * 执行迁移。
 * @param {import('mysql2/promise').Connection} conn - 已建立的数据库连接
 * @param {{ apply?: boolean }} options
 * @param {{ log: Function, warn: Function }} logger
 */
async function runMigration(conn, options = {}, logger = console) {
  const { apply = false } = options
  const log = typeof logger.log === 'function' ? logger.log.bind(logger) : () => {}
  const warn = typeof logger.warn === 'function' ? logger.warn.bind(logger) : log

  const rows = await getTokenColumns(conn)
  const found = new Set(rows.map((row) => `${row.tableName}.${row.columnName}`))
  for (const item of TARGET_COLUMNS) {
    if (!found.has(`${item.table}.${item.column}`)) {
      warn(`提示: ${item.table}.${item.column} 不存在，已跳过`)
    }
  }

  const pending = planWidening(rows)
  if (pending.length === 0) {
    log(`会话表令牌字段长度均已达到 varchar(${TARGET_LENGTH}) 或以上，无需迁移。`)
    return { status: 'already-widened', pending: [] }
  }

  for (const item of pending) {
    log(`${item.table}.${item.column} 当前长度 ${item.currentLength}，将扩为 ${TARGET_LENGTH}`)
  }

  if (!apply) {
    log('')
    log(`预览完成，未修改数据库；确认无误后加 --apply 执行（共 ${pending.length} 个字段）。`)
    return { status: 'preview', pending }
  }

  for (const item of pending) {
    const nullability = item.isNullable ? 'NULL' : 'NOT NULL'
    await conn.query(
      `ALTER TABLE \`${item.table}\` MODIFY COLUMN \`${item.column}\` varchar(${TARGET_LENGTH}) ${nullability} COMMENT '${item.comment}'`
    )
    log(`已加宽 ${item.table}.${item.column} 到 varchar(${TARGET_LENGTH})`)
  }

  const after = planWidening(await getTokenColumns(conn))
  if (after.length > 0) {
    warn('警告: ALTER 执行后仍有字段长度不足，请检查数据库权限或手动处理：' +
      after.map((item) => `${item.table}.${item.column}`).join(', '))
    return { status: 'verify-failed', pending: after }
  }

  log(`迁移完成: 已加宽 ${pending.length} 个令牌字段到 varchar(${TARGET_LENGTH})，已有数据保持不变。`)
  return { status: 'widened', pending }
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  if (options.help) {
    printHelp()
    return
  }

  // 延迟加载配置：测试纯函数时不需要连接数据库
  const mysql = require('mysql2/promise')
  const { database } = require('../config/config')
  const conn = await mysql.createConnection(database)
  try {
    const result = await runMigration(conn, options)
    if (result.status === 'verify-failed') {
      process.exitCode = 1
    }
  } finally {
    await conn.end()
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`加宽会话令牌字段迁移失败: ${error.message}`)
    process.exitCode = 1
  })
}

module.exports = {
  TARGET_LENGTH,
  TARGET_COLUMNS,
  parseArgs,
  getTokenColumns,
  planWidening,
  runMigration
}
