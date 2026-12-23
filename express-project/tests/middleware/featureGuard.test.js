const test = require('node:test')
const assert = require('node:assert/strict')

const config = require('../../config/config')
const { requireFeature } = require('../../middleware/featureGuard')

const FEATURE = 'userUpload'
const originalValue = config.features[FEATURE]
const originalHasKey = Object.prototype.hasOwnProperty.call(config.features, FEATURE)

test.afterEach(() => {
  if (originalHasKey) {
    config.features[FEATURE] = originalValue
  } else {
    delete config.features[FEATURE]
  }
  delete config.features.__missingFeatureForTest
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

test('requireFeature 在功能开启时放行', () => {
  config.features[FEATURE] = true
  const res = createRes()
  let nextCount = 0

  requireFeature(FEATURE)({}, res, () => {
    nextCount++
  })

  assert.equal(nextCount, 1)
  assert.equal(res.statusCode, null)
  assert.equal(res.body, null)
})

test('requireFeature 在功能关闭时返回 403 与默认提示', () => {
  config.features[FEATURE] = false
  const res = createRes()
  let nextCount = 0

  requireFeature(FEATURE)({}, res, () => {
    nextCount++
  })

  assert.equal(nextCount, 0)
  assert.equal(res.statusCode, 403)
  assert.deepEqual(res.body, { code: 403, message: '该功能在当前部署中未启用' })
})

test('requireFeature 支持自定义提示文案，未配置的功能默认关闭', () => {
  config.features[FEATURE] = false
  const res = createRes()
  requireFeature(FEATURE, '上传功能已关闭')({}, res, () => {})
  assert.equal(res.statusCode, 403)
  assert.equal(res.body.message, '上传功能已关闭')

  delete config.features.__missingFeatureForTest
  const missingRes = createRes()
  let nextCount = 0
  requireFeature('__missingFeatureForTest')({}, missingRes, () => {
    nextCount++
  })
  assert.equal(nextCount, 0)
  assert.equal(missingRes.statusCode, 403)
  assert.equal(missingRes.body.code, 403)
})
