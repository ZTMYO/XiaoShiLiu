/**
 * 搜索词清洗：去掉零宽字符、空引号/空括号对、首尾引号和尾部标点。
 * 只作为原文零命中时的兜底，不直接替换用户输入。
 */
function normalizeSearchKeyword(value) {
  const original = String(value || '').trim();
  let query = original
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/["'“”‘’「」『』()（）【】[\]]{2}/g, '')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();

  query = query.replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, '').trim();
  query = query.replace(/[?？!！。.,，、；;:：]+$/g, '').trim();

  // 纯引号/纯标点查询不能被清空，保留原文按字面搜索
  return query || original;
}

module.exports = { normalizeSearchKeyword };
