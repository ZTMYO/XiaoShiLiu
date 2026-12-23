const test = require('node:test')
const assert = require('node:assert/strict')

const {
  TARGET_LENGTH,
  parseArgs,
  planWidening,
  runMigration
} = require('../scripts/migrate-widen-session-tokens')

function createFakeConnection(overrides = {}) {
  const columns = {
    'user_sessions.token': { maxLength: 255, isNullable: false },
    'user_sessions.refresh_token': { maxLength: 255, isNullable: true },
    'admin_sessions.token': { maxLength: 255, isNullable: false },
    'admin_sessions.refresh_token': { maxLength: 255, isNullable: true },
    ...overrides
  }
  const alters = []

  return {
    columns,
    alters,
    async query(sql) {
      if (sql.includes('information_schema.columns')) {
        return [Object.entries(columns).map(([key, value]) => {
          const [tableName, columnName] = key.split('.')
          return {
            tableName,
            columnName,
            maxLength: value.maxLength,
            isNullable: value.isNullable ? 'YES' : 'NO'
          }
        })]
      }

      const match = sql.match(/^ALTER TABLE `(\w+)` MODIFY COLUMN `(\w+)` varchar\((\d+)\) (NOT NULL|NULL) COMMENT/)
      if (match) {
        const [, table, column, length, nullability] = match
        alters.push({ table, column, length: Number(length), nullability, sql })
        columns[`${table}.${column}`].maxLength = Number(length)
        return [{ affectedRows: 0 }]
      }

      throw new Error(`Unexpected SQL: ${sql}`)
    }
  }
}

const silentLogger = { log() {}, warn() {} }

test('parseArgs 默认预览，支持 --apply / --help', () => {
  assert.deepEqual(parseArgs([]), { apply: false, help: false })
  assert.deepEqual(parseArgs(['--apply']), { apply: true, help: false })
  assert.deepEqual(parseArgs(['--help']), { apply: false, help: true })
})

test('planWidening 只列出长度小于 512 的令牌字段', () => {
  const rows = [
    { tableName: 'user_sessions', columnName: 'token', maxLength: 255, isNullable: 'NO' },
    { tableName: 'user_sessions', columnName: 'refresh_token', maxLength: 512, isNullable: 'YES' },
    { tableName: 'admin_sessions', columnName: 'token', maxLength: 1024, isNullable: 'NO' }
  ]

  const pending = planWidening(rows)
  assert.equal(pending.length, 1)
  assert.equal(pending[0].table, 'user_sessions')
  assert.equal(pending[0].column, 'token')
  assert.equal(pending[0].currentLength, 255)
  assert.equal(pending[0].isNullable, false)
  assert.equal(pending[0].comment, '访问令牌')
})

test('默认只预览，不执行 ALTER', async () => {
  const conn = createFakeConnection()
  const result = await runMigration(conn, {}, silentLogger)

  assert.equal(result.status, 'preview')
  assert.equal(result.pending.length, 4)
  assert.equal(conn.alters.length, 0)
})

test('--apply 把四个令牌字段扩为 varchar(512) 并保留可空性', async () => {
  const conn = createFakeConnection()
  const result = await runMigration(conn, { apply: true }, silentLogger)

  assert.equal(result.status, 'widened')
  assert.equal(conn.alters.length, 4)
  assert.ok(conn.alters.every((item) => item.length === TARGET_LENGTH))

  const tokenAlter = conn.alters.find((item) => item.table === 'user_sessions' && item.column === 'token')
  assert.match(tokenAlter.sql, /NOT NULL/)
  const refreshAlter = conn.alters.find((item) => item.table === 'admin_sessions' && item.column === 'refresh_token')
  assert.match(refreshAlter.sql, / NULL COMMENT/)

  for (const value of Object.values(conn.columns)) {
    assert.ok(value.maxLength >= TARGET_LENGTH)
  }
})

test('已是新长度时幂等结束，不重复执行 ALTER', async () => {
  const conn = createFakeConnection({
    'user_sessions.token': { maxLength: 512, isNullable: false },
    'user_sessions.refresh_token': { maxLength: 512, isNullable: true },
    'admin_sessions.token': { maxLength: 512, isNullable: false },
    'admin_sessions.refresh_token': { maxLength: 512, isNullable: true }
  })

  const result = await runMigration(conn, { apply: true }, silentLogger)
  assert.equal(result.status, 'already-widened')
  assert.equal(conn.alters.length, 0)
})

test('只加宽仍然不足的字段，跳过已经达标的字段', async () => {
  const conn = createFakeConnection({
    'user_sessions.token': { maxLength: 512, isNullable: false }
  })

  const result = await runMigration(conn, { apply: true }, silentLogger)
  assert.equal(result.status, 'widened')
  assert.equal(conn.alters.length, 3)
  assert.ok(!conn.alters.some((item) => item.table === 'user_sessions' && item.column === 'token'))
})
