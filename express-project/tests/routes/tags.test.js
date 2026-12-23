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

test('GET /api/tags 返回标签列表及浏览量汇总', async () => {
  const rows = [
    { id: 1, name: '学习', use_count: 3, view_sum: 120 },
    { id: 2, name: '美食', use_count: 0, view_sum: 0 }
  ]
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [rows]
  }

  const res = await request(app).get('/api/tags')

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: 'success', data: rows })
  assert.equal(calls.length, 1)
  assert.match(calls[0].sql, /FROM tags t/)
  assert.match(calls[0].sql, /ORDER BY t\.name ASC/)
})

test('GET /api/tags 数据库异常时返回 500', async () => {
  const restore = silenceConsoleError()
  try {
    pool.execute = async () => {
      throw new Error('db down')
    }
    const res = await request(app).get('/api/tags')
    assert.equal(res.status, 500)
    assert.deepEqual(res.body, { code: 500, message: '服务器内部错误' })
  } finally {
    restore()
  }
})

test('GET /api/tags/hot 按候选池查询并从池中抽取指定数量', async () => {
  const rows = [
    { id: 1, name: '学习', use_count: 5, view_sum: 1000 },
    { id: 2, name: '美食', use_count: 20, view_sum: 200 },
    { id: 3, name: '摄影', use_count: 8, view_sum: 600 }
  ]
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [rows]
  }

  const all = await request(app).get('/api/tags/hot').query({ limit: 10 })
  assert.equal(all.status, 200)
  assert.equal(all.body.code, 200)
  assert.equal(all.body.message, 'success')
  assert.equal(all.body.data.length, rows.length)
  assert.deepEqual(
    all.body.data.map((item) => item.id).sort((a, b) => a - b),
    [1, 2, 3]
  )
  for (const item of all.body.data) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'name'], '只返回前端需要的字段')
    assert.ok(rows.some((row) => row.id === item.id && row.name === item.name))
  }
  assert.equal(calls[0].sql.includes('LIMIT ?'), true)
  assert.deepEqual(calls[0].params, ['100'])
  assert.match(calls[0].sql, /HAVING view_sum > 0/)

  const single = await request(app).get('/api/tags/hot').query({ limit: 1 })
  assert.equal(single.status, 200)
  assert.equal(single.body.data.length, 1)
  assert.ok([1, 2, 3].includes(single.body.data[0].id))
})

test('GET /api/tags/hot 候选为空时返回空数组，非法 limit 走默认值', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [[]]
  }

  const res = await request(app).get('/api/tags/hot').query({ limit: 'abc' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: 'success', data: [] })
  assert.deepEqual(calls[0].params, ['100'])
})

test('GET /api/tags/hot 数据库异常时返回 500', async () => {
  const restore = silenceConsoleError()
  try {
    pool.execute = async () => {
      throw new Error('db down')
    }
    const res = await request(app).get('/api/tags/hot')
    assert.equal(res.status, 500)
    assert.deepEqual(res.body, { code: 500, message: '服务器内部错误' })
  } finally {
    restore()
  }
})
