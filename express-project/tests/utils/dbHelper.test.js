const test = require('node:test')
const assert = require('node:assert/strict')

const { pool } = require('../../config/config')
const db = require('../../utils/dbHelper')

const originalExecute = pool.execute

test.afterEach(() => {
  pool.execute = originalExecute
})

test('recordExists 按条件查询并返回是否存在', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [params[0] === 'alice' ? [{ 1: 1 }] : []]
  }

  assert.equal(await db.recordExists('users', 'user_id', 'alice'), true)
  assert.equal(await db.recordExists('users', 'user_id', 'bob'), false)
  assert.equal(calls[0].sql, 'SELECT 1 FROM users WHERE user_id = ? LIMIT 1')
  assert.deepEqual(calls[0].params, ['alice'])
})

test('recordsExist 对空数组不发查询，并报告缺失值', async () => {
  let called = false
  pool.execute = async () => {
    called = true
    return [[]]
  }
  assert.deepEqual(await db.recordsExist('users', 'id', []), { existingCount: 0, missingValues: [] })
  assert.deepEqual(await db.recordsExist('users', 'id', null), { existingCount: 0, missingValues: [] })
  assert.equal(called, false)

  let captured
  pool.execute = async (sql, params) => {
    captured = { sql, params }
    return [[{ id: 1 }, { id: 3 }]]
  }
  const result = await db.recordsExist('users', 'id', [1, 2, 3])
  assert.deepEqual(result, { existingCount: 2, missingValues: [2] })
  assert.equal(captured.sql, 'SELECT id FROM users WHERE id IN (?,?,?)')
  assert.deepEqual(captured.params, [1, 2, 3])
})

test('isUnique 支持排除自身 ID，且 excludeId 为假值时不追加条件', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [params[0] === 'taken' ? [{ 1: 1 }] : []]
  }

  assert.equal(await db.isUnique('users', 'user_id', 'free'), true)
  assert.equal(await db.isUnique('users', 'user_id', 'taken'), false)
  assert.equal(calls[0].sql, 'SELECT 1 FROM users WHERE user_id = ?')
  assert.deepEqual(calls[0].params, ['free'])

  assert.equal(await db.isUnique('users', 'user_id', 'taken', 5), false)
  assert.equal(calls[2].sql, 'SELECT 1 FROM users WHERE user_id = ? AND id != ?')
  assert.deepEqual(calls[2].params, ['taken', 5])

  await db.isUnique('users', 'user_id', 'free', 0)
  assert.equal(calls[3].sql, 'SELECT 1 FROM users WHERE user_id = ?')
  assert.deepEqual(calls[3].params, ['free'])
})

test('createRecord 动态拼接字段并返回 insertId', async () => {
  let captured
  pool.execute = async (sql, params) => {
    captured = { sql, params }
    return [{ insertId: 42, affectedRows: 1 }]
  }

  const id = await db.createRecord('users', { user_id: 'alice', nickname: '小明' })
  assert.equal(id, 42)
  assert.equal(captured.sql, 'INSERT INTO users (user_id,nickname) VALUES (?,?)')
  assert.deepEqual(captured.params, ['alice', '小明'])
})

test('updateRecord 只更新传入字段并返回影响行数', async () => {
  let captured
  pool.execute = async (sql, params) => {
    captured = { sql, params }
    return [{ affectedRows: 1 }]
  }

  const affected = await db.updateRecord('users', 9, { nickname: '小红', avatar: null })
  assert.equal(affected, 1)
  assert.equal(captured.sql, 'UPDATE users SET nickname = ?, avatar = ? WHERE id = ?')
  assert.deepEqual(captured.params, ['小红', null, 9])
})

test('deleteRecord / deleteRecords 返回影响行数，空 ids 不执行 SQL', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [{ affectedRows: params.length }]
  }

  assert.equal(await db.deleteRecord('posts', 3), 1)
  assert.equal(calls[0].sql, 'DELETE FROM posts WHERE id = ?')
  assert.deepEqual(calls[0].params, [3])

  assert.equal(await db.deleteRecords('posts', []), 0)
  assert.equal(await db.deleteRecords('posts', null), 0)
  assert.equal(calls.length, 1, '空 ids 不应发 SQL')

  assert.equal(await db.deleteRecords('posts', [1, 2, 3]), 3)
  assert.equal(calls[1].sql, 'DELETE FROM posts WHERE id IN (?,?,?)')
  assert.deepEqual(calls[1].params, [1, 2, 3])
})

test('getRecord 找到返回首行，未找到返回 null', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [params[0] === 1 ? [{ id: 1, name: 'A' }] : []]
  }

  assert.deepEqual(await db.getRecord('tags', 1), { id: 1, name: 'A' })
  assert.equal(await db.getRecord('tags', 2, 'id, name'), null)
  assert.equal(calls[0].sql, 'SELECT * FROM tags WHERE id = ? LIMIT 1')
  assert.equal(calls[1].sql, 'SELECT id, name FROM tags WHERE id = ? LIMIT 1')
})

test('getRecords 返回分页信息并以字符串形式传 LIMIT/OFFSET', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    if (sql.startsWith('SELECT COUNT(*)')) return [[{ total: 5 }]]
    return [[{ id: 3 }, { id: 4 }]]
  }

  const result = await db.getRecords('posts', {
    page: 2,
    limit: 2,
    where: 'status = ?',
    params: [0],
    orderBy: 'id DESC',
    fields: 'id, title'
  })

  assert.deepEqual(result, {
    data: [{ id: 3 }, { id: 4 }],
    total: 5,
    page: 2,
    limit: 2,
    totalPages: 3
  })
  assert.equal(calls[0].sql, 'SELECT COUNT(*) as total FROM posts WHERE status = ?')
  assert.deepEqual(calls[0].params, [0])
  assert.equal(
    calls[1].sql,
    'SELECT id, title FROM posts WHERE status = ? ORDER BY id DESC LIMIT ? OFFSET ?'
  )
  assert.deepEqual(calls[1].params, [0, '2', '2'])
})

test('getRecords 使用默认分页与排序', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    if (sql.startsWith('SELECT COUNT(*)')) return [[{ total: 0 }]]
    return [[]]
  }

  const result = await db.getRecords('tags')
  assert.deepEqual(result, { data: [], total: 0, page: 1, limit: 20, totalPages: 0 })
  assert.equal(calls[0].sql, 'SELECT COUNT(*) as total FROM tags ')
  assert.equal(calls[1].sql, 'SELECT * FROM tags  ORDER BY created_at DESC LIMIT ? OFFSET ?')
  assert.deepEqual(calls[1].params, ['20', '0'])
})

test('cascadeDelete 对每个规则按 ID 列表执行删除并支持附加条件', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [{ affectedRows: 1 }]
  }

  await db.cascadeDelete([
    { table: 'comment_images', field: 'comment_id' },
    { table: 'likes', field: 'target_id', condition: 'target_type = 2' }
  ], [4, 5])

  assert.equal(calls.length, 2)
  assert.equal(calls[0].sql, 'DELETE FROM comment_images WHERE comment_id IN (?,?)')
  assert.deepEqual(calls[0].params, [4, 5])
  assert.equal(calls[1].sql, 'DELETE FROM likes WHERE target_id IN (?,?) AND target_type = 2')
  assert.deepEqual(calls[1].params, [4, 5])

  await db.cascadeDelete([{ table: 'post_images', field: 'post_id' }], 9)
  assert.equal(calls[2].sql, 'DELETE FROM post_images WHERE post_id IN (?)')
  assert.deepEqual(calls[2].params, [9])
})
