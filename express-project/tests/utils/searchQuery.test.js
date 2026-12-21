const test = require('node:test')
const assert = require('node:assert/strict')

const { normalizeSearchKeyword } = require('../../utils/searchQuery')

test('normalizeSearchKeyword 合并多余空白并去掉首尾空白', () => {
  assert.equal(normalizeSearchKeyword('  校园   美食  '), '校园 美食')
  assert.equal(normalizeSearchKeyword('校园\u3000\u3000美食'), '校园 美食')
})

test('normalizeSearchKeyword 去掉零宽字符', () => {
  assert.equal(normalizeSearchKeyword('\u200B校园\u200D 美食\uFEFF'), '校园 美食')
})

test('normalizeSearchKeyword 去掉空的成对引号与括号', () => {
  assert.equal(normalizeSearchKeyword('校园（）'), '校园')
  assert.equal(normalizeSearchKeyword('校园()'), '校园')
  assert.equal(normalizeSearchKeyword('校园【】'), '校园')
  assert.equal(normalizeSearchKeyword('校园[]'), '校园')
  assert.equal(normalizeSearchKeyword('校园""'), '校园')
  assert.equal(normalizeSearchKeyword('校园「」'), '校园')
})

test('normalizeSearchKeyword 去掉首尾引号', () => {
  assert.equal(normalizeSearchKeyword('"校园"'), '校园')
  assert.equal(normalizeSearchKeyword('「校园」'), '校园')
  assert.equal(normalizeSearchKeyword('“校园美食”'), '校园美食')
})

test('normalizeSearchKeyword 去掉末尾标点但保留句中标点', () => {
  assert.equal(normalizeSearchKeyword('校园美食！！！'), '校园美食')
  assert.equal(normalizeSearchKeyword('校园美食？'), '校园美食')
  assert.equal(normalizeSearchKeyword('校园美食。。。'), '校园美食')
  assert.equal(normalizeSearchKeyword('校园,美食,好吃'), '校园,美食,好吃')
})

test('normalizeSearchKeyword 遇到纯标点或空白时不返回空查询', () => {
  assert.equal(normalizeSearchKeyword('？？？'), '？？？')
  assert.equal(normalizeSearchKeyword('""'), '""')
  assert.equal(normalizeSearchKeyword('   '), '')
})

test('normalizeSearchKeyword 对空值与数字做安全转换', () => {
  assert.equal(normalizeSearchKeyword(null), '')
  assert.equal(normalizeSearchKeyword(undefined), '')
  assert.equal(normalizeSearchKeyword(''), '')
  assert.equal(normalizeSearchKeyword(123), '123')
})
