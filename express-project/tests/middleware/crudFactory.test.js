const test = require('node:test')
const assert = require('node:assert/strict')

const { pool } = require('../../config/config')
const { createCrudHandlers, createAdminListRoute } = require('../../middleware/crudFactory')

const originalExecute = pool.execute
const originalConsoleError = console.error

test.afterEach(() => {
  pool.execute = originalExecute
  console.error = originalConsoleError
})

function createRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    }
  }
}

/**
 * rules: Array<[RegExp, response | Error]>
 * response 是 pool.execute 的完整返回值，例如 [[{ id: 1 }]] 或 [{ insertId: 5 }]
 */
function stubPool(rules) {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    for (const [pattern, response] of rules) {
      if (!pattern.test(sql)) continue
      if (response instanceof Error) throw response
      return typeof response === 'function' ? response(sql, params) : response
    }
    throw new Error(`Unexpected SQL: ${sql}`)
  }
  return calls
}

function baseConfig(overrides = {}) {
  return {
    table: 'tags',
    name: '标签',
    requiredFields: ['name'],
    updateFields: ['name', 'description'],
    uniqueFields: ['name'],
    ...overrides
  }
}

test('createCrudHandlers.create 校验必填字段，缺字段时不访问数据库', async () => {
  let called = false
  pool.execute = async () => {
    called = true
    throw new Error('should not query')
  }
  const handlers = createCrudHandlers(baseConfig())
  const res = createRes()

  await handlers.create({ body: {} }, res)

  assert.equal(called, false)
  assert.equal(res.statusCode, 400)
  assert.deepEqual(res.body, { code: 400, message: '缺少必填字段: name' })
})

test('createCrudHandlers.create 检查唯一性、插入记录并调用 afterCreate', async () => {
  const afterArgs = []
  const handlers = createCrudHandlers(baseConfig({
    async afterCreate(id, data, req) {
      afterArgs.push(id, data, req)
    }
  }))
  const calls = stubPool([
    [/^SELECT 1 FROM tags WHERE name = \?$/, [[]]],
    [/^INSERT INTO tags \(name\) VALUES \(\?\)$/, [{ insertId: 5 }]]
  ])
  const req = { body: { name: '学习' } }
  const res = createRes()

  await handlers.create(req, res)

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { code: 200, message: '标签创建成功', data: { id: 5 } })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].params, ['学习'])
  assert.equal(calls[1].sql, 'INSERT INTO tags (name) VALUES (?)')
  assert.deepEqual(calls[1].params, ['学习'])
  assert.deepEqual(afterArgs, [5, req.body, req])
})

test('createCrudHandlers.create 对重复的唯一字段返回 409', async () => {
  const handlers = createCrudHandlers(baseConfig())
  const calls = stubPool([
    [/^SELECT 1 FROM tags WHERE name = \?$/, [[{ 1: 1 }]]]
  ])
  const res = createRes()

  await handlers.create({ body: { name: '学习' } }, res)

  assert.equal(res.statusCode, 409)
  assert.deepEqual(res.body, { code: 409, message: 'name已存在' })
  assert.equal(calls.length, 1, '冲突时不应执行 INSERT')
})

test('createCrudHandlers.create 尊重 beforeCreate 的自定义校验结果', async () => {
  const handlers = createCrudHandlers(baseConfig({
    async beforeCreate() {
      return { isValid: false, message: '名称不合规', code: 422 }
    }
  }))
  const calls = stubPool([
    [/^SELECT 1 FROM tags WHERE name = \?$/, [[]]]
  ])
  const res = createRes()

  await handlers.create({ body: { name: '学习' } }, res)

  assert.equal(res.statusCode, 422)
  assert.deepEqual(res.body, { code: 422, message: '名称不合规' })
  assert.equal(calls.length, 1, '自定义校验失败不应执行 INSERT')
})

test('createCrudHandlers.update 过滤允许字段、排除自身后检查唯一性并更新', async () => {
  const beforeUpdates = []
  const afterUpdates = []
  const handlers = createCrudHandlers(baseConfig({
    async beforeUpdate(data) {
      beforeUpdates.push(data)
      return { isValid: true }
    },
    async afterUpdate(id, data, req) {
      afterUpdates.push(id, data, req)
    }
  }))
  const calls = stubPool([
    [/^SELECT 1 FROM tags WHERE id = \? LIMIT 1$/, [[{ 1: 1 }]]],
    [/^SELECT 1 FROM tags WHERE name = \? AND id != \?$/, [[]]],
    [/^UPDATE tags SET name = \?, description = \? WHERE id = \?$/, [{ affectedRows: 1 }]]
  ])
  const req = { params: { id: '5' }, body: { name: '新名', description: '描述', id: 999, hacker: 'x' } }
  const res = createRes()

  await handlers.update(req, res)

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { code: 200, message: '标签更新成功' })
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[0].params, ['5'])
  assert.deepEqual(calls[1].params, ['新名', '5'])
  assert.equal(calls[2].sql, 'UPDATE tags SET name = ?, description = ? WHERE id = ?')
  assert.deepEqual(calls[2].params, ['新名', '描述', '5'])
  assert.deepEqual(beforeUpdates, [{ name: '新名', description: '描述' }])
  assert.deepEqual(afterUpdates, ['5', req.body, req])
})

test('createCrudHandlers.update 对不存在的记录返回 404 且不更新', async () => {
  const handlers = createCrudHandlers(baseConfig())
  const calls = stubPool([
    [/^SELECT 1 FROM tags WHERE id = \? LIMIT 1$/, [[]]]
  ])
  const res = createRes()

  await handlers.update({ params: { id: '404' }, body: { name: '新名' } }, res)

  assert.equal(res.statusCode, 404)
  assert.deepEqual(res.body, { code: 404, message: '标签不存在' })
  assert.equal(calls.length, 1)
})

test('createCrudHandlers.deleteMany 校验 ID、检查缺失记录、级联删除并汇总数量', async () => {
  const deletedBatches = []
  const handlers = createCrudHandlers(baseConfig({
    cascadeRules: [{ table: 'post_tags', field: 'tag_id' }],
    async afterDelete(ids, req) {
      deletedBatches.push(ids, req)
    }
  }))
  const calls = stubPool([
    [/^SELECT id FROM tags WHERE id IN \(\?,\?\)$/, [[{ id: 1 }, { id: 2 }]]],
    [/^DELETE FROM post_tags WHERE tag_id IN \(\?,\?\)$/, [{ affectedRows: 2 }]],
    [/^DELETE FROM tags WHERE id IN \(\?,\?\)$/, [{ affectedRows: 2 }]]
  ])
  const req = { body: { ids: [1, 2] } }
  const res = createRes()

  await handlers.deleteMany(req, res)

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { code: 200, message: '成功删除2个标签', data: { deletedCount: 2 } })
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[1].params, [1, 2])
  assert.deepEqual(calls[2].params, [1, 2])
  assert.deepEqual(deletedBatches, [[1, 2], req])
})

test('createCrudHandlers.deleteMany 拒绝非法 ID 与不存在的记录', async () => {
  const handlers = createCrudHandlers(baseConfig())

  pool.execute = async () => {
    throw new Error('should not query')
  }
  const invalidRes = createRes()
  await handlers.deleteMany({ body: { ids: [1, 'abc'] } }, invalidRes)
  assert.equal(invalidRes.statusCode, 400)
  assert.deepEqual(invalidRes.body, { code: 400, message: '无效的标签ID: abc' })

  stubPool([
    [/^SELECT id FROM tags WHERE id IN \(\?,\?\)$/, [[{ id: 1 }]]]
  ])
  const missingRes = createRes()
  await handlers.deleteMany({ body: { ids: [1, 2] } }, missingRes)
  assert.equal(missingRes.statusCode, 404)
  assert.deepEqual(missingRes.body, { code: 404, message: '部分标签不存在: 2' })
})

test('createCrudHandlers.getList 支持 LIKE 搜索、白名单排序和分页', async () => {
  const handlers = createCrudHandlers(baseConfig({
    searchFields: { name: { operator: 'LIKE' } },
    allowedSortFields: ['id', 'name'],
    defaultOrderBy: 'created_at DESC'
  }))
  const calls = stubPool([
    [/^SELECT COUNT\(\*\) as total FROM tags WHERE name LIKE \?$/, [[{ total: 6 }]]],
    [
      /^SELECT \* FROM tags WHERE name LIKE \? ORDER BY name ASC LIMIT \? OFFSET \?$/,
      [[{ id: 1, name: '学习' }]]
    ]
  ])
  const res = createRes()

  await handlers.getList({
    query: { page: '2', limit: '5', name: '学', sortField: 'name', sortOrder: 'asc' }
  }, res)

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, {
    code: 200,
    message: '操作成功',
    data: { data: [{ id: 1, name: '学习' }], total: 6, page: 2, limit: 5, totalPages: 2 }
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].params, ['%学%'])
  assert.deepEqual(calls[1].params, ['%学%', '5', '5'])
})

test('createCrudHandlers.getList 忽略不在白名单中的排序字段', async () => {
  const handlers = createCrudHandlers(baseConfig({
    allowedSortFields: ['id'],
    defaultOrderBy: 'created_at DESC'
  }))
  const calls = stubPool([
    [/^SELECT COUNT\(\*\) as total FROM tags $/, [[{ total: 0 }]]],
    [/^SELECT \* FROM tags  ORDER BY created_at DESC LIMIT \? OFFSET \?$/, [[]]]
  ])
  const res = createRes()

  await handlers.getList({ query: { sortField: 'name; DROP TABLE tags', sortOrder: 'ASC' } }, res)

  assert.equal(res.statusCode, 200)
  assert.ok(!/DROP/i.test(calls[1].sql))
  assert.match(calls[1].sql, /ORDER BY created_at DESC/)
  assert.deepEqual(calls[1].params, ['20', '0'])
})

test('createCrudHandlers 将数据库异常统一转为 500 JSON', async () => {
  console.error = () => {}
  const handlers = createCrudHandlers(baseConfig())
  stubPool([
    [/^SELECT 1 FROM tags WHERE name = \?$/, new Error('db down')]
  ])
  const res = createRes()

  await handlers.create({ body: { name: '学习' } }, res)

  assert.equal(res.statusCode, 500)
  assert.deepEqual(res.body, { code: 500, message: '服务器内部错误' })
})

test('createAdminListRoute 合并固定查询参数并支持 data 包装或顶层展开', async () => {
  const received = []
  const config = {
    customQueries: {
      async getList(req) {
        received.push(req.query)
        return { items: [{ id: 1 }], total: 1 }
      }
    }
  }

  const wrappedRes = createRes()
  await createAdminListRoute(config, {
    successMessage: '获取成功',
    fixedQuery: { status: 'pending' }
  })({ query: { page: '1' } }, wrappedRes)
  assert.equal(wrappedRes.statusCode, null)
  assert.deepEqual(wrappedRes.body, {
    code: 200,
    message: '获取成功',
    data: { items: [{ id: 1 }], total: 1 }
  })
  assert.deepEqual(received[0], { page: '1', status: 'pending' })

  const spreadRes = createRes()
  await createAdminListRoute(config, {
    successMessage: '列表',
    spreadData: true
  })({ query: { page: '2' } }, spreadRes)
  assert.deepEqual(spreadRes.body, {
    code: 200,
    message: '列表',
    items: [{ id: 1 }],
    total: 1
  })
})

test('createAdminListRoute 捕获异常并按 includeError 控制是否暴露错误详情', async () => {
  console.error = () => {}
  const config = {
    customQueries: {
      async getList() {
        throw new Error('query boom')
      }
    }
  }

  const hidden = createRes()
  await createAdminListRoute(config, { errorMessage: '获取列表失败' })({ query: {} }, hidden)
  assert.equal(hidden.statusCode, 500)
  assert.deepEqual(hidden.body, { code: 500, message: '获取列表失败' })

  const exposed = createRes()
  await createAdminListRoute(config, {
    errorMessage: '获取列表失败',
    includeError: true
  })({ query: {} }, exposed)
  assert.equal(exposed.statusCode, 500)
  assert.deepEqual(exposed.body, { code: 500, message: '获取列表失败', error: 'query boom' })
})
