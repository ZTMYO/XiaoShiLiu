const test = require('node:test')
const assert = require('node:assert/strict')

const {
  parseArgs,
  runMigration
} = require('../scripts/migrate-drop-users-verified')

const DEFAULT_STATS = {
  legacyTotal: 0,
  legacyOfficial: 0,
  legacyPersonal: 0,
  legacyUnknown: 0,
  approvedTotal: 0,
  orphanUsers: [],
  mismatchedUsers: [],
  newlyVerifiedCount: 0
}

/**
 * 最小可用的假连接：只应答本脚本会发出的 SQL，并记录执行情况。
 */
function createFakeConnection({ columnExists = true, tableExists = true, stats = {} } = {}) {
  const state = {
    columnExists,
    tableExists,
    queries: [],
    stats: { ...DEFAULT_STATS, ...stats }
  }

  async function query(sql) {
    const text = String(sql).replace(/\s+/g, ' ').trim()
    state.queries.push(text)

    if (/information_schema\.columns/i.test(text)) {
      return [state.columnExists ? [{ n: 1 }] : []]
    }
    if (/information_schema\.tables/i.test(text)) {
      return [state.tableExists ? [{ n: 1 }] : []]
    }
    if (/DROP COLUMN/i.test(text)) {
      assert.match(text, /ALTER TABLE users DROP COLUMN verified/)
      state.columnExists = false
      return [{ affectedRows: 0, warningStatus: 0 }]
    }
    if (/SUM\(verified = 1\)/i.test(text)) {
      return [[
        {
          total: state.stats.legacyTotal,
          official: state.stats.legacyOfficial,
          personal: state.stats.legacyPersonal,
          unknown: state.stats.legacyUnknown
        }
      ]]
    }
    if (/FROM user_verification WHERE status = 1/i.test(text)) {
      return [[{ total: state.stats.approvedTotal }]]
    }
    if (/uv\.id IS NULL/i.test(text)) {
      return [state.stats.orphanUsers]
    }
    if (/u\.verified <> uv\.type/i.test(text)) {
      return [state.stats.mismatchedUsers]
    }
    if (/u\.verified IS NULL OR u\.verified = 0/i.test(text)) {
      return [[{ total: state.stats.newlyVerifiedCount }]]
    }
    throw new Error(`未预期的 SQL: ${text}`)
  }

  return { state, query }
}

function createLogger() {
  const messages = []
  return {
    messages,
    log: (...args) => messages.push(args.join(' ')),
    warn: (...args) => messages.push(args.join(' '))
  }
}

test('parseArgs 默认预览，支持 --apply / --force / --help', () => {
  assert.deepEqual(parseArgs([]), { apply: false, force: false, help: false })
  assert.deepEqual(parseArgs(['--apply']), { apply: true, force: false, help: false })
  assert.deepEqual(parseArgs(['--apply', '--force']), { apply: true, force: true, help: false })
  assert.equal(parseArgs(['--help']).help, true)
  assert.equal(parseArgs(['-h']).help, true)
})

test('users.verified 已不存在时幂等结束，不执行 ALTER', async () => {
  const conn = createFakeConnection({ columnExists: false })
  const result = await runMigration(conn, { apply: true }, createLogger())

  assert.equal(result.status, 'already-migrated')
  assert.equal(conn.state.queries.some((sql) => /ALTER TABLE/i.test(sql)), false)
})

test('预览只报告不删除字段', async () => {
  const conn = createFakeConnection({
    stats: { legacyTotal: 2, legacyOfficial: 1, legacyPersonal: 1, approvedTotal: 2 }
  })
  const logger = createLogger()
  const result = await runMigration(conn, {}, logger)

  assert.equal(result.status, 'preview')
  assert.equal(conn.state.columnExists, true)
  assert.equal(conn.state.queries.some((sql) => /ALTER TABLE/i.test(sql)), false)
  assert.match(logger.messages.join('\n'), /已认证的用户：2/)
  assert.match(logger.messages.join('\n'), /--apply/)
})

test('--apply 且无孤儿数据时删除 users.verified', async () => {
  const conn = createFakeConnection({
    stats: { legacyTotal: 1, legacyOfficial: 1, approvedTotal: 1 }
  })
  const logger = createLogger()
  const result = await runMigration(conn, { apply: true }, logger)

  assert.equal(result.status, 'dropped')
  assert.equal(conn.state.columnExists, false)
  assert.equal(conn.state.queries.filter((sql) => /ALTER TABLE/i.test(sql)).length, 1)
  assert.match(logger.messages.join('\n'), /迁移完成/)
})

test('旧字段已认证但 user_verification 无通过记录时拒绝删除', async () => {
  const orphanUsers = [
    { id: 7, user_id: 'u7', nickname: '小明', verified: 1 }
  ]
  const conn = createFakeConnection({
    stats: { legacyTotal: 1, legacyOfficial: 1, approvedTotal: 0, orphanUsers }
  })
  const logger = createLogger()
  const result = await runMigration(conn, { apply: true }, logger)

  assert.equal(result.status, 'blocked')
  assert.equal(conn.state.columnExists, true)
  assert.equal(conn.state.queries.some((sql) => /ALTER TABLE/i.test(sql)), false)
  assert.match(logger.messages.join('\n'), /migrate-audit-to-verification/)
  assert.match(logger.messages.join('\n'), /id=7/)
})

test('--force 允许在存在孤儿数据时仍然删除字段', async () => {
  const orphanUsers = [
    { id: 7, user_id: 'u7', nickname: '小明', verified: 2 }
  ]
  const conn = createFakeConnection({
    stats: { legacyTotal: 1, legacyPersonal: 1, orphanUsers }
  })
  const result = await runMigration(conn, { apply: true, force: true }, createLogger())

  assert.equal(result.status, 'dropped')
  assert.equal(conn.state.columnExists, false)
})

test('新旧认证类型不一致只提示，不阻止 --apply', async () => {
  const mismatchedUsers = [{ id: 3, verified: 1, type: 2 }]
  const conn = createFakeConnection({
    stats: { legacyTotal: 1, legacyOfficial: 1, approvedTotal: 1, mismatchedUsers }
  })
  const logger = createLogger()
  const result = await runMigration(conn, { apply: true }, logger)

  assert.equal(result.status, 'dropped')
  assert.match(logger.messages.join('\n'), /user_verification\.type=2/)
})

test('user_verification 表不存在时不删除旧字段', async () => {
  const conn = createFakeConnection({ tableExists: false })
  const logger = createLogger()
  const result = await runMigration(conn, { apply: true }, logger)

  assert.equal(result.status, 'missing-verification-table')
  assert.equal(conn.state.columnExists, true)
  assert.equal(conn.state.queries.some((sql) => /ALTER TABLE/i.test(sql)), false)
})
