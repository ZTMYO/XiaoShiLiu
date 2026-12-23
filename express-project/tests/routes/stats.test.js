const test = require('node:test')
const assert = require('node:assert/strict')
const request = require('supertest')

const app = require('../../app')
const { pool } = require('../../config/config')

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

test('GET /api/stats 汇总用户、笔记、评论与点赞数量', async () => {
  const counts = { users: 8, posts: 3, comments: 21, likes: 55 }
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    const table = sql.match(/FROM (\w+)/)[1]
    return [[{ count: counts[table] }]]
  }

  const res = await request(app).get('/api/stats')

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, {
    code: 200,
    message: '获取统计信息成功',
    data: { users: 8, posts: 3, comments: 21, likes: 55 }
  })
  assert.equal(calls.length, 4)
  assert.deepEqual(
    calls.map((call) => call.sql.match(/FROM (\w+)/)[1]).sort(),
    ['comments', 'likes', 'posts', 'users']
  )
  assert.ok(calls.every((call) => call.sql.startsWith('SELECT COUNT(*) as count FROM ')))
})

test('GET /api/stats 数据库异常时返回 500', async () => {
  const restore = silenceConsoleError()
  try {
    pool.execute = async () => {
      throw new Error('db down')
    }
    const res = await request(app).get('/api/stats')
    assert.equal(res.status, 500)
    assert.deepEqual(res.body, { code: 500, message: '获取统计信息失败' })
  } finally {
    restore()
  }
})
