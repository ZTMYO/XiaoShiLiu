/**
 * 应用层契约测试
 *
 * 用 supertest 直接驱动 app.js，不需要监听端口：supertest 会为每次请求
 * 临时起一个 server 并在响应后关闭。
 *
 * 这里只覆盖 app.js 自己负责的部分：健康检查、404 兜底、CORS、请求体解析。
 * 业务接口分别放在 tests/routes/ 下，纯函数工具放在 tests/utils/ 下。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const request = require('supertest')

const app = require('../app')
const { cors } = require('../config/config')

test('GET /api/health 返回 200 与健康状态', async () => {
  const res = await request(app).get('/api/health')

  assert.equal(res.status, 200)
  assert.equal(res.body.code, 200)
  assert.equal(res.body.message, 'OK')
  assert.equal(typeof res.body.timestamp, 'string')
  assert.ok(Number.isFinite(Date.parse(res.body.timestamp)), 'timestamp 应是可解析的 ISO 时间')
  assert.equal(typeof res.body.uptime, 'number')
})

test('未知接口返回统一结构的 404 JSON', async () => {
  const res = await request(app).get('/api/not-exist')

  assert.equal(res.status, 404)
  assert.deepEqual(res.body, { code: 404, message: '接口不存在' })
})

test('未注册的 HTTP 方法同样落到 404 JSON，而不是 HTML 错误页', async () => {
  const res = await request(app).post('/api/health').send({})

  assert.equal(res.status, 404)
  assert.equal(res.body.code, 404)
  assert.equal(res.body.message, '接口不存在')
})

test('CORS 预检：允许来源返回 204 与允许头', async () => {
  const origin = cors.origin[0]
  assert.ok(origin, '测试依赖配置里至少有一个允许的跨域来源')

  const res = await request(app)
    .options('/api/posts')
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'Content-Type,Authorization')

  assert.equal(res.status, 204)
  assert.equal(res.headers['access-control-allow-origin'], origin)
  assert.equal(res.headers['access-control-allow-credentials'], 'true')
  assert.match(res.headers['access-control-allow-methods'] || '', /POST/)
  assert.match(res.headers['access-control-allow-headers'] || '', /Authorization/i)
})

test('CORS 响应：允许来源的普通请求带允许头，未登记来源不带', async () => {
  const origin = cors.origin[0]

  const allowed = await request(app).get('/api/health').set('Origin', origin)
  assert.equal(allowed.headers['access-control-allow-origin'], origin)

  const denied = await request(app).get('/api/health').set('Origin', 'https://evil.example')
  assert.equal(denied.status, 200, 'CORS 由浏览器拦截，服务端仍正常响应')
  assert.equal(denied.headers['access-control-allow-origin'], undefined)
})

test('畸形 JSON 请求体', {
  todo: '已知缺陷：body-parser 的 400 被统一错误中间件覆盖成 500'
}, async () => {
  const res = await request(app)
    .post('/api/auth/login')
    .set('Content-Type', 'application/json')
    .send('{bad json')

  assert.equal(res.status, 400, '客户端请求体错误不应算作服务器内部错误')
  assert.equal(res.body.code, 400)
})
