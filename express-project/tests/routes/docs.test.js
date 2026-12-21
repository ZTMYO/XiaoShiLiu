const test = require('node:test')
const assert = require('node:assert/strict')
const request = require('supertest')

const app = require('../../app')

test('GET /api/system/docs 返回文档清单、可用语言且禁用缓存', async () => {
  const res = await request(app).get('/api/system/docs')

  assert.equal(res.status, 200)
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.body.code, 200)
  assert.equal(res.body.message, 'success')
  const { items } = res.body.data
  assert.ok(Array.isArray(items))
  assert.ok(items.length >= 9)
  const names = new Set(items.map((item) => item.name))
  for (const name of [
    'overview',
    'api',
    'deployment',
    'developer',
    'structure',
    'database',
    'user-agreement',
    'privacy-policy',
    'community-convention'
  ]) {
    assert.ok(names.has(name), `文档清单应包含 ${name}`)
  }
  assert.equal(items[0].name, 'overview')
  assert.equal(items[0].title, '文档总览')
  assert.equal(items[0].file, 'OVERVIEW.md')
  for (const item of items) {
    assert.ok(item.languages.includes('zh'))
    assert.ok(item.languages.includes('en'))
    assert.ok(item.languages.includes('zh-Hant'))
    assert.ok(Number.isFinite(Date.parse(item.updatedAt)))
  }
})

test('GET /api/system/docs 支持语言切换，非法语言回退中文', async () => {
  const english = await request(app).get('/api/system/docs').query({ lang: 'en' })
  assert.equal(english.status, 200)
  const overviewEn = english.body.data.items.find((item) => item.name === 'overview')
  assert.equal(overviewEn.title, 'Documentation Overview')

  const traditional = await request(app).get('/api/system/docs').query({ lang: 'zh-Hant' })
  assert.equal(traditional.status, 200)
  const overviewHant = traditional.body.data.items.find((item) => item.name === 'overview')
  assert.equal(overviewHant.title, '文檔總覽')

  const invalid = await request(app).get('/api/system/docs').query({ lang: 'fr' })
  assert.equal(invalid.status, 200)
  assert.equal(invalid.body.data.items[0].title, '文档总览')
})

test('GET /api/system/docs/:name 返回指定语言的 Markdown 原文', async () => {
  const res = await request(app).get('/api/system/docs/overview')

  assert.equal(res.status, 200)
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.body.code, 200)
  assert.equal(res.body.data.name, 'overview')
  assert.equal(res.body.data.title, '文档总览')
  assert.equal(res.body.data.lang, 'zh')
  assert.equal(typeof res.body.data.content, 'string')
  assert.ok(res.body.data.content.trim().length > 50)
  assert.ok(Number.isFinite(Date.parse(res.body.data.updatedAt)))

  const english = await request(app).get('/api/system/docs/api').query({ lang: 'en' })
  assert.equal(english.status, 200)
  assert.equal(english.body.data.lang, 'en')
  assert.equal(english.body.data.title, 'API Documentation')
  assert.match(english.body.data.content, /API/)
})

test('GET /api/system/docs/:name 对未知文档、路径穿越与不支持语言返回 4xx', async () => {
  const missing = await request(app).get('/api/system/docs/not-exist')
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.body, { code: 404, message: '文档不存在' })

  const traversal = await request(app).get(`/api/system/docs/${encodeURIComponent('../../package.json')}`)
  assert.equal(traversal.status, 404)
  assert.equal(traversal.body.code, 404)

  const badLang = await request(app).get('/api/system/docs/overview').query({ lang: 'fr' })
  assert.equal(badLang.status, 400)
  assert.deepEqual(badLang.body, { code: 400, message: '不支持的语言版本' })
})
