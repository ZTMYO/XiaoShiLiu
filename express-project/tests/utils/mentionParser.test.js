const test = require('node:test')
const assert = require('node:assert/strict')

const { extractMentionedUsers, hasMentions } = require('../../utils/mentionParser')

function mentionHtml(userId, nickname) {
  return `<a href="/user/${userId}" class="mention-link" data-user-id="${userId}" contenteditable="false">@${nickname}</a>`
}

test('extractMentionedUsers 解析 HTML 格式的 mention 链接', () => {
  const text = `你好 ${mentionHtml('u1', '小明')} 和 ${mentionHtml('u-2', '小红')}`

  assert.deepEqual(extractMentionedUsers(text), [
    { nickname: '小明', userId: 'u1' },
    { nickname: '小红', userId: 'u-2' }
  ])
})

test('extractMentionedUsers 兼容旧格式 [@nickname:user_id] 并去除首尾空白', () => {
  const result = extractMentionedUsers('你好[@ 张三 : 12 ]，再看[@李四:34]')

  assert.deepEqual(result, [
    { nickname: '张三', userId: '12' },
    { nickname: '李四', userId: '34' }
  ])
})

test('extractMentionedUsers 对同一用户去重，保留先出现的昵称', () => {
  const text = `${mentionHtml('u1', '小明')}[@小明:u1][@明明:u1][@小红:u2]`

  assert.deepEqual(extractMentionedUsers(text), [
    { nickname: '小明', userId: 'u1' },
    { nickname: '小红', userId: 'u2' }
  ])
})

test('extractMentionedUsers 忽略普通链接、不完整标记与空昵称/ID', () => {
  assert.deepEqual(extractMentionedUsers('<a href="/user/u1">@小明</a>'), [])
  assert.deepEqual(extractMentionedUsers('[@没有冒号或结尾'), [])
  assert.deepEqual(extractMentionedUsers('[@:1][@小明:][@ ]'), [])
  assert.deepEqual(extractMentionedUsers(''), [])
  assert.deepEqual(extractMentionedUsers(null), [])
})

test('extractMentionedUsers 只提取带 mention-link 样式的链接', () => {
  const text = '<a href="/user/u1" class="mention-link">@无ID</a>' +
    '<a href="/user/u2" class="mention-link" data-user-id="u2">@有ID</a>'

  assert.deepEqual(extractMentionedUsers(text), [{ nickname: '有ID', userId: 'u2' }])
})

test('hasMentions 同时识别新旧两种格式', () => {
  assert.equal(hasMentions(`hi ${mentionHtml('u1', '小明')}`), true)
  assert.equal(hasMentions('旧格式[@小明:u1]'), true)
  assert.equal(hasMentions('普通文本 @小明'), false)
  assert.equal(hasMentions(''), false)
  assert.equal(hasMentions(null), false)
})
