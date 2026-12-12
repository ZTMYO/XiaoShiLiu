const fs = require('fs');
const path = require('path');
const config = require('../config/config');

// 内容寻址布局：<uploadDir>/<hash 前 2 位>/<hash 第 3-4 位>/<hash>/<hash>.<ext>
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm'];

/** 哈希对应的本地存储目录 */
function getMediaDir(hash) {
  const root = path.resolve(process.cwd(), config.upload.local.uploadDir);
  return path.join(root, hash.slice(0, 2), hash.slice(2, 4), hash);
}

/** 哈希对应的本地媒体文件路径；哈希非法或文件不存在时返回 null */
async function resolveMediaFile(hash) {
  if (typeof hash !== 'string' || !HASH_PATTERN.test(hash)) return null;

  const dir = getMediaDir(hash);
  // 目录只列一次，避免逐扩展名 existsSync；异步读取，避免媒体请求（含视频 Range 拖动）阻塞事件循环
  let entries;
  try {
    entries = await fs.promises.readdir(dir);
  } catch {
    return null;
  }

  // 同一份内容可能以多个白名单扩展名落盘，按 EXTENSIONS 顺序取第一个
  const ext = EXTENSIONS.find(ext => entries.includes(`${hash}${ext}`));
  return ext ? path.join(dir, `${hash}${ext}`) : null;
}

function parseSize(sizeStr) {
  const units = { b: 1, kb: 1024, mb: 1024 * 1024, gb: 1024 * 1024 * 1024 };
  const match = sizeStr.toString().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/);
  if (!match) return null;
  const value = parseFloat(match[1]);
  const unit = match[2] || 'b';
  return Math.floor(value * (units[unit] || 1));
}

module.exports = {
  getMediaDir,
  resolveMediaFile,
  parseSize
};
