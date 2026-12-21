const test = require('node:test')
const assert = require('node:assert/strict')

const {
  sanitizeContent,
  hasDangerousTags,
  hasDangerousAttributes,
  escapeHtml
} = require('../../utils/contentSecurity')

test('escapeHtml 转义五个 HTML 特殊字符', () => {
  assert.equal(escapeHtml(`<script>alert("x&y")</script>`), '&lt;script&gt;alert(&quot;x&amp;y&quot;)&lt;/script&gt;')
  assert.equal(escapeHtml("it's"), 'it&#39;s')
  assert.equal(escapeHtml(''), '')
  assert.equal(escapeHtml(null), '')
})

test('sanitizeContent 保留合法的 mention 链接并规范化输出', () => {
  const input = '<a href="/user/u1" class="mention-link" data-user-id="u1" contenteditable="false">@小明</a> 你好'

  assert.equal(sanitizeContent(input), input)
})

test('sanitizeContent 转义脚本与图片等非白名单标签', () => {
  const result = sanitizeContent('<script>alert(1)</script><img src=x onerror=alert(1)>')

  assert.equal(
    result,
    '&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;'
  )
})

test('sanitizeContent 保留换行与 <br>，且不重复转义', () => {
  const result = sanitizeContent('第一行\n第二行<br>第三行<br/>')

  assert.equal(result, '第一行<br>第二行<br>第三行<br>')
})

test('sanitizeContent 会转义伪造的 mention 链接而不是原样放行', () => {
  const result = sanitizeContent(
    '<a href="javascript:alert(1)" class="mention-link" data-user-id="u1">@x</a>'
  )

  assert.ok(!result.includes('<a '), '危险链接不应原样输出')
  assert.match(result, /^&lt;a href=&quot;javascript:alert\(1\)&quot;/)
})

test('sanitizeContent 会转义 data-user-id 含非法字符的 mention 链接', () => {
  const result = sanitizeContent(
    '<a href="/user/u1" class="mention-link" data-user-id="u1&quot; onclick=&quot;x">@x</a>'
  )

  assert.ok(!result.includes('<a '))
})

test('sanitizeContent 转义普通链接与占位符文本混用时的其余标签', () => {
  const result = sanitizeContent(
    '<a href="https://evil.example">点我</a>\n<a href="/user/u2" class="mention-link" data-user-id="u2" contenteditable="false">@小红</a>'
  )

  assert.equal(
    result,
    '&lt;a href=&quot;https://evil.example&quot;&gt;点我&lt;/a&gt;<br>' +
      '<a href="/user/u2" class="mention-link" data-user-id="u2" contenteditable="false">@小红</a>'
  )
})

test('sanitizeContent 对空内容返回空字符串', () => {
  assert.equal(sanitizeContent(''), '')
  assert.equal(sanitizeContent(null), '')
  assert.equal(sanitizeContent(undefined), '')
})

test('hasDangerousTags 识别危险标签且忽略大小写', () => {
  assert.equal(hasDangerousTags('<script>alert(1)</script>'), true)
  assert.equal(hasDangerousTags('<IFRAME src="x"></IFRAME>'), true)
  assert.equal(hasDangerousTags('<div>普通内容</div>'), false)
  assert.equal(hasDangerousTags('只有文字，没有标签'), false)
  assert.equal(hasDangerousTags(''), false)
})

test('hasDangerousAttributes 识别事件属性与 javascript: 协议', () => {
  assert.equal(hasDangerousAttributes('<img onerror="alert(1)">'), true)
  assert.equal(hasDangerousAttributes('<a href="JavaScript:alert(1)">x</a>'), true)
  assert.equal(hasDangerousAttributes('<p onclick="x">hi</p>'), true)
  assert.equal(hasDangerousAttributes('<p>安全文本</p>'), false)
  assert.equal(hasDangerousAttributes(null), false)
})
