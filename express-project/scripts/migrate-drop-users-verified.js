#!/usr/bin/env node
/**
 * 删除 users.verified 字段（提交 6df2a2f：认证状态统一由 user_verification 派生）
 *
 * 背景：
 *   - 认证标识（verified / verified_title）现在全部由 user_verification.status = 1 的记录派生，
 *     所有读写 users.verified 的代码都已经移除；
 *   - 新库（init-database.js / init-database.sql）不再创建该字段；
 *   - 已有库里的 users.verified 成了没有代码维护的遗留字段，需要本脚本校验后删除，
 *     否则它和 user_verification 会逐渐不一致。
 *
 * 用法（在 express-project 目录执行）：
 *   node scripts/migrate-drop-users-verified.js                # 预览：只检查，不改库
 *   node scripts/migrate-drop-users-verified.js --apply        # 校验通过后删除 users.verified
 *   node scripts/migrate-drop-users-verified.js --apply --force # 存在孤儿认证数据时仍强制删除
 *   node scripts/migrate-drop-users-verified.js --help
 *
 * 删除前校验：
 *   - users.verified 为 1/2、但 user_verification 中没有已通过记录的用户，删列后会丢失认证标识，
 *     视为「孤儿认证数据」。默认拒绝执行删除，可先运行 migrate-audit-to-verification.js
 *     从 audit 表回填历史认证数据，或人工核对 user_verification 后重试；确认可以放弃这些标识时
 *     才加 --force。
 *   - user_verification 已通过、但 users.verified 为 0 或类型不同的用户只做提示，不阻止迁移：
 *     新接口以 user_verification 为准，这类差异会在删列后自动修正。
 *
 * 说明：
 *   - 幂等：users.verified 已不存在时直接结束（退出码 0），可重复执行
 *   - 先检查后执行：预览、--apply 都会执行同样的只读校验；只有 --apply 才会 ALTER TABLE
 *   - 删除字段不可逆，执行 --apply 前请先备份数据库
 */

/**
 * 解析命令行参数
 * @param {string[]} argv - 不含 node、脚本路径的参数
 */
function parseArgs(argv = []) {
  const args = new Set(argv)
  const help = args.has('--help') || args.has('-h')
  return {
    apply: args.has('--apply'),
    force: args.has('--force'),
    help
  }
}

function printHelp() {
  console.log(`
用法: node scripts/migrate-drop-users-verified.js [选项]

选项:
  --apply    执行迁移，删除 users.verified 字段（不加时只预览检查结果）
  --force    存在「users.verified 有值但 user_verification 无已通过记录」的用户时仍强制删除
  --help,-h  显示本帮助

示例:
  npm run migrate-drop-users-verified
  npm run migrate-drop-users-verified -- --apply
  npm run migrate-drop-users-verified -- --apply --force

执行 --apply 前请先备份数据库。`)
}

async function hasColumn(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
    [table, column]
  )
  return rows.length > 0
}

async function hasTable(conn, table) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = ?`,
    [table]
  )
  return rows.length > 0
}

/**
 * 收集删除 users.verified 前需要核对的数据。
 *
 * orphanUsers: users.verified 为 1/2，但 user_verification 没有 status = 1 的记录
 *   —— 删列后会丢失认证标识，必须提示。
 * mismatchedUsers: user_verification 已通过，但 users.verified 与它的 type 不一致
 *   —— 以 user_verification 为准，只做提示。
 * newlyVerifiedUsers: user_verification 已通过，但 users.verified 仍为 0/空
 *   —— 派生方案反而会显示认证，只做提示。
 */
async function getLegacyStats(conn) {
  const [[legacy]] = await conn.query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(verified = 1), 0) AS official,
            COALESCE(SUM(verified = 2), 0) AS personal,
            COALESCE(SUM(verified IS NOT NULL AND verified NOT IN (0, 1, 2)), 0) AS unknown
     FROM users`
  )
  const [[approved]] = await conn.query(
    'SELECT COUNT(*) AS total FROM user_verification WHERE status = 1'
  )
  const [orphanUsers] = await conn.query(
    `SELECT u.id, u.user_id, u.nickname, u.verified
     FROM users u
     LEFT JOIN user_verification uv ON uv.user_id = u.id AND uv.status = 1
     WHERE u.verified IN (1, 2) AND uv.id IS NULL
     ORDER BY u.id`
  )
  const [mismatchedUsers] = await conn.query(
    `SELECT u.id, u.verified, uv.type
     FROM users u
     JOIN user_verification uv ON uv.user_id = u.id AND uv.status = 1
     WHERE u.verified IN (1, 2) AND u.verified <> uv.type
     ORDER BY u.id`
  )
  const [[newlyVerified]] = await conn.query(
    `SELECT COUNT(*) AS total
     FROM users u
     JOIN user_verification uv ON uv.user_id = u.id AND uv.status = 1
     WHERE u.verified IS NULL OR u.verified = 0`
  )

  const toNumber = (value) => Number(value) || 0
  return {
    legacyTotal: toNumber(legacy.total),
    legacyOfficial: toNumber(legacy.official),
    legacyPersonal: toNumber(legacy.personal),
    legacyUnknown: toNumber(legacy.unknown),
    approvedTotal: toNumber(approved.total),
    orphanUsers,
    mismatchedUsers,
    newlyVerifiedCount: toNumber(newlyVerified.total)
  }
}

function formatSampleUsers(users, limit = 10) {
  return users
    .slice(0, limit)
    .map((user) => `  - 用户 id=${user.id}（小石榴号 ${user.user_id ?? '-'}，昵称 ${user.nickname ?? '-'}，users.verified=${user.verified}）`)
    .join('\n')
}

/**
 * 执行迁移。
 * @param {import('mysql2/promise').Connection} conn - 已建立的数据库连接
 * @param {{ apply?: boolean, force?: boolean }} options
 * @param {{ log: Function, warn: Function }} logger
 * @returns {Promise<{ status: string, stats?: object }>}
 */
async function runMigration(conn, options = {}, logger = console) {
  const { apply = false, force = false } = options
  const log = typeof logger.log === 'function' ? logger.log.bind(logger) : () => {}
  const warn = typeof logger.warn === 'function' ? logger.warn.bind(logger) : log

  if (!(await hasColumn(conn, 'users', 'verified'))) {
    log('users.verified 字段不存在，数据库已经是新结构，无需迁移。')
    return { status: 'already-migrated' }
  }

  if (!(await hasTable(conn, 'user_verification'))) {
    warn('user_verification 表不存在：认证状态需要由该表派生，暂不能删除 users.verified。')
    warn('请先执行 npm run migrate-audit-to-verification（或 init-database）补齐用户认证表。')
    return { status: 'missing-verification-table' }
  }

  const stats = await getLegacyStats(conn)

  log('users.verified 现状：')
  log(`  旧字段标记为已认证的用户：${stats.legacyTotal}（官方 ${stats.legacyOfficial} / 个人 ${stats.legacyPersonal}${stats.legacyUnknown ? ` / 未知值 ${stats.legacyUnknown}` : ''}）`)
  log(`  user_verification 已通过的认证记录：${stats.approvedTotal}`)
  log(`  删列后会丢失认证标识的用户（无已通过认证记录）：${stats.orphanUsers.length}`)
  log(`  新旧认证类型不一致的用户：${stats.mismatchedUsers.length}`)
  log(`  user_verification 已通过但旧字段未标记的用户：${stats.newlyVerifiedCount}`)

  if (stats.legacyUnknown > 0) {
    warn(`警告: 有 ${stats.legacyUnknown} 个用户的 users.verified 不是 0/1/2，无法判断其认证类型，删列后不再保留该值。`)
  }

  if (stats.mismatchedUsers.length > 0) {
    warn(`提示: 以下 ${stats.mismatchedUsers.length} 个用户新旧认证类型不同，删列后以 user_verification 为准：`)
    warn(stats.mismatchedUsers
      .slice(0, 10)
      .map((user) => `  - 用户 id=${user.id}：users.verified=${user.verified}，user_verification.type=${user.type}`)
      .join('\n'))
  }

  if (stats.orphanUsers.length > 0) {
    warn(`警告: 有 ${stats.orphanUsers.length} 个用户的 users.verified 为 1/2，但 user_verification 中没有已通过记录：`)
    warn(formatSampleUsers(stats.orphanUsers))
    if (stats.orphanUsers.length > 10) {
      warn(`  ... 另有 ${stats.orphanUsers.length - 10} 个用户未列出`)
    }
    warn('这些用户删除字段后会失去认证标识。请先执行 npm run migrate-audit-to-verification 回填历史认证数据，')
    warn('或人工核对这些用户的认证记录；确认放弃这些标识时可加 --force 强制删除。')
  }

  const hasBlockingData = stats.orphanUsers.length > 0 || stats.legacyUnknown > 0

  if (hasBlockingData && apply && !force) {
    warn('已中止: 未删除 users.verified 字段。请先处理上述数据，或确认放弃时加 --force。')
    return { status: 'blocked', stats }
  }

  if (!apply) {
    log('')
    log(hasBlockingData && !force
      ? '预览完成（存在无法由 user_verification 还原的遗留认证数据，--apply 默认会被拒绝；确认放弃时可加 --force）。'
      : '预览完成，未修改数据库；确认无误后加 --apply 执行删除 users.verified 字段。')
    return { status: 'preview', stats }
  }

  await conn.query('ALTER TABLE users DROP COLUMN verified')
  if (await hasColumn(conn, 'users', 'verified')) {
    throw new Error('ALTER TABLE 执行后 users.verified 仍然存在，请检查数据库权限或手动处理')
  }

  log('')
  log('迁移完成: users.verified 字段已删除，认证状态现在完全由 user_verification 表派生。')
  return { status: 'dropped', stats }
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
    if (result.status === 'blocked' || result.status === 'missing-verification-table') {
      process.exitCode = 1
    }
  } finally {
    await conn.end()
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`删除 users.verified 迁移失败: ${error.message}`)
    process.exitCode = 1
  })
}

module.exports = {
  parseArgs,
  hasColumn,
  hasTable,
  getLegacyStats,
  runMigration
}
