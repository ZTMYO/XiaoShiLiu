// 文字配图：我们自己那个「文字配图」工具生成的纯文字卡片，画面就是一张模版底图加几个字，
// 描述文本等于标题或用户填的那几个字，没有任何画面信息。
// 主项目在写库时就加了前缀，约定见 vue3-project/src/config/constants.js 与 backup/sim-scripts/note-card.js。
const TEXT_IMAGE_DESC_PREFIX = '[文字配图] '

function isTextCard(text) {
  return String(text || '').startsWith(TEXT_IMAGE_DESC_PREFIX)
}

function stripTextCardPrefix(text) {
  const value = String(text || '')
  return (value.startsWith(TEXT_IMAGE_DESC_PREFIX)
    ? value.slice(TEXT_IMAGE_DESC_PREFIX.length)
    : value).trim()
}

export { TEXT_IMAGE_DESC_PREFIX, isTextCard, stripTextCardPrefix }
