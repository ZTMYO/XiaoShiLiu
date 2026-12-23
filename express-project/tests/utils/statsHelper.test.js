const test = require('node:test')
const assert = require('node:assert/strict')

const { pool } = require('../../config/config')
const {
  getTableCount,
  getMultipleTableStats,
  getPaginatedData
} = require('../../utils/statsHelper')

const originalExecute = pool.execute

test.afterEach(() => {
  pool.execute = originalExecute
})

function silenceConsoleError() {
  const original = console.error
  console.error = () => {}
  return () => {
    console.error = original
  }
}

test('getTableCount 返回统计值并传递 WHERE 条件与参数', async () => {
  let captured
  pool.execute = async (sql, params) => {
    captured = { sql, params }
    return [[{ count: 12 }]]
  }

  const count = await getTableCount('posts', 'WHERE status = ?', [0])
  assert.equal(count, 12)
  assert.equal(captured.sql, 'SELECT COUNT(*) as count FROM posts WHERE status = ?')
  assert.deepEqual(captured.params, [0])
})

test('getTableCount 在数据库失败时记录并重新抛出错误', async () => {
  const restore = silenceConsoleError()
  try {
    pool.execute = async () => {
      throw new Error('db down')
    }
    await assert.rejects(() => getTableCount('posts'), /db down/)
  } finally {
    restore()
  }
})

test('getMultipleTableStats 按配置顺序汇总，并支持 alias 与独立查询参数', async () => {
  const calls = []
  const counts = { users: 8, posts: 3, comments: 21 }
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    const table = Object.keys(counts).find((name) => sql.includes(`FROM ${name} `))
    return [[{ count: counts[table] }]]
  }

  const stats = await getMultipleTableStats([
    { table: 'users' },
    { table: 'posts', alias: 'publishedPosts', whereClause: 'WHERE status = ?', params: [0] },
    { table: 'comments', alias: 'comments' }
  ])

  assert.deepEqual(stats, { users: 8, publishedPosts: 3, comments: 21 })
  assert.equal(calls.length, 3)
  assert.equal(calls[1].sql, 'SELECT COUNT(*) as count FROM posts WHERE status = ?')
  assert.deepEqual(calls[1].params, [0])
})

test('getMultipleTableStats 空配置返回空对象', async () => {
  pool.execute = async () => {
    throw new Error('should not query')
  }
  assert.deepEqual(await getMultipleTableStats([]), {})
})

test('getPaginatedData 返回总数、分页数据与总页数', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    if (sql.startsWith('SELECT COUNT(*)')) return [[{ count: 7 }]]
    return [[{ id: 6 }, { id: 7 }]]
  }

  const result = await getPaginatedData('posts', {
    fields: 'id, title',
    whereClause: 'WHERE status = ?',
    params: [0],
    orderBy: 'id ASC',
    page: 3,
    limit: 2
  })

  assert.deepEqual(result, {
    total: 7,
    data: [{ id: 6 }, { id: 7 }],
    page: 3,
    limit: 2,
    totalPages: 4
  })
  assert.equal(calls[0].sql, 'SELECT COUNT(*) as count FROM posts WHERE status = ?')
  assert.deepEqual(calls[0].params, [0])
  assert.equal(
    calls[1].sql,
    'SELECT id, title FROM posts WHERE status = ? ORDER BY id ASC LIMIT ? OFFSET ?'
  )
  assert.deepEqual(calls[1].params, [0, '2', '4'])
})

test('getPaginatedData 对数据库错误向上抛出', async () => {
  const restore = silenceConsoleError()
  try {
    pool.execute = async () => {
      throw new Error('query failed')
    }
    await assert.rejects(() => getPaginatedData('posts'), /query failed/)
  } finally {
    restore()
  }
})
