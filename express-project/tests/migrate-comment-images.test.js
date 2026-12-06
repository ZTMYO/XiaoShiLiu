const test = require('node:test')
const assert = require('node:assert/strict')

const {
  decodeHtmlEntities,
  normalizeImageUrl,
  parseCommentContent
} = require('../scripts/migrate-comment-images')

test('提取多张评论图片，保留正文和 @ 链接', () => {
  const content = [
    '<a href="/user/u1" class="mention-link" data-user-id="u1" contenteditable="false">@小明</a> 好看',
    '<img src="https://cdn.example.com/1.jpg" alt="评论图片" class="comment-image" />',
    "<img src='/api/uploads/2.png' class='comment-image' />"
  ].join('')

  const result = parseCommentContent(content)

  assert.deepEqual(result.images, [
    'https://cdn.example.com/1.jpg',
    '/api/uploads/2.png'
  ])
  assert.equal(
    result.text,
    '<a href="/user/u1" class="mention-link" data-user-id="u1" contenteditable="false">@小明</a> 好看'
  )
  assert.equal(result.skipped, 0)
})

test('纯图片评论迁移后正文为空', () => {
  const result = parseCommentContent(
    '<img src="https://cdn.example.com/1.jpg"><img src="https://cdn.example.com/2.jpg">'
  )

  assert.equal(result.text, '')
  assert.deepEqual(result.images, [
    'https://cdn.example.com/1.jpg',
    'https://cdn.example.com/2.jpg'
  ])
})

test('行内表情留在正文，不进入图片数组', () => {
  const content = '哈哈<img src="https://cdn.example.com/sticker.png" class="comment-image inline-sticker" />'
  const result = parseCommentContent(content)

  assert.deepEqual(result.images, [])
  assert.equal(result.text, content)
})

test('跳过不安全地址，不把 data-src 误当成 src', () => {
  const result = parseCommentContent(
    '<img src="javascript:alert(1)"><img data-src="https://cdn.example.com/1.jpg">正文'
  )

  assert.deepEqual(result.images, [])
  assert.equal(result.text, '正文')
  assert.equal(result.skipped, 2)
})

test('同一评论内的重复图片地址只迁移一次', () => {
  const result = parseCommentContent(
    '<img src="https://cdn.example.com/1.jpg"><img src="https://cdn.example.com/1.jpg">'
  )

  assert.deepEqual(result.images, ['https://cdn.example.com/1.jpg'])
})

test('URL 中的 HTML 实体会被还原', () => {
  const result = parseCommentContent(
    '<img src="https://cdn.example.com/1.jpg?w=100&amp;h=200">'
  )

  assert.deepEqual(result.images, ['https://cdn.example.com/1.jpg?w=100&h=200'])
  assert.equal(decodeHtmlEntities('&#47;api&#x2F;1.jpg'), '/api/1.jpg')
})

test('图片地址必须是 http(s) 或 /api/ 开头，且不超过 500 字符', () => {
  assert.equal(normalizeImageUrl('https://cdn.example.com/1.jpg'), 'https://cdn.example.com/1.jpg')
  assert.equal(normalizeImageUrl('/api/uploads/1.jpg'), '/api/uploads/1.jpg')
  assert.equal(normalizeImageUrl('ftp://cdn.example.com/1.jpg'), null)
  assert.equal(normalizeImageUrl('https://cdn.example.com/' + 'a'.repeat(500)), null)
})
