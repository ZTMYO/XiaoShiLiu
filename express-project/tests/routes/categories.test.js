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

test('GET /api/categories 返回分类列表与文章计数', async () => {
  const rows = [
    { id: 1, name: '推荐', category_title: '校园', created_at: '2026-01-01T00:00:00.000Z', post_count: 12 },
    { id: 2, name: '学习', category_title: '学习', created_at: '2026-01-02T00:00:00.000Z', post_count: 3 }
  ]
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [rows]
  }

  const res = await request(app).get('/api/categories')

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: '获取成功', data: rows })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].params, [])
  assert.match(calls[0].sql, /FROM categories c/)
  assert.match(calls[0].sql, /LEFT JOIN posts p ON c\.id = p\.category_id/)
  assert.match(calls[0].sql, /ORDER BY c\.id ASC/)
  assert.ok(!calls[0].sql.includes('WHERE'), '无筛选条件时不应生成 WHERE')
})

test('GET /api/categories 支持 name/category_title 模糊筛选与白名单排序', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [[]]
  }

  const res = await request(app).get('/api/categories').query({
    name: '  学习 ',
    category_title: ' 校园 ',
    sortField: 'post_count',
    sortOrder: 'DESC'
  })

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: '获取成功', data: [] })
  assert.deepEqual(calls[0].params, ['%学习%', '%校园%'])
  assert.match(calls[0].sql, /WHERE c\.name LIKE \? AND c\.category_title LIKE \?/)
  assert.match(calls[0].sql, /ORDER BY post_count DESC/)
})

test('GET /api/categories 对非法排序字段/方向回退到安全默认值', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [[]]
  }

  const res = await request(app).get('/api/categories').query({
    sortField: 'id; DROP TABLE users; --',
    sortOrder: 'asc; DROP TABLE users; --'
  })

  assert.equal(res.status, 200)
  assert.match(calls[0].sql, /ORDER BY c\.id ASC/)
  assert.ok(!/DROP/i.test(calls[0].sql), '排序参数不能拼接进 SQL')
})

test('GET /api/categories 忽略空白筛选条件', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [[]]
  }

  await request(app).get('/api/categories').query({ name: '   ', category_title: '  ' })

  assert.deepEqual(calls[0].params, [])
  assert.ok(!calls[0].sql.includes('WHERE'))
})

test('GET /api/categories 数据库异常时返回 500 与统一失败消息', async () => {
  const restore = silenceConsoleError()
  try {
    pool.execute = async () => {
      throw new Error('db down')
    }
    const res = await request(app).get('/api/categories')

    assert.equal(res.status, 500)
    assert.deepEqual(res.body, { code: 500, message: '获取分类列表失败' })
  } finally {
    restore()
  }
})
