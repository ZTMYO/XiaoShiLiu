const fs = require('fs').promises;
const { getMediaDir } = require('./fileHelpers');

// 只处理本系统生成的 /api/media/<hash>，云端地址直接跳过
const MEDIA_URL_PATTERN = /^\/api\/media\/([a-f0-9]{64})$/;

/** 删除本地媒体文件；地址不匹配、文件不存在都视为成功（幂等） */
async function deleteLocalMedia(url) {
  const match = typeof url === 'string' && url.match(MEDIA_URL_PATTERN);
  if (!match) return true;

  try {
    await fs.rm(getMediaDir(match[1]), { recursive: true, force: true });
    return true;
  } catch (error) {
    console.error(`❌ 删除本地媒体失败: ${url}`, error.message);
    return false;
  }
}

/** 清理一组 URL，cloud/空值跳过，返回汇总结果 */
async function cleanupFiles(urls) {
  const result = { success: true, deletedCount: 0, failedCount: 0, errors: [] };
  for (const url of urls || []) {
    if (typeof url !== 'string' || !MEDIA_URL_PATTERN.test(url)) continue;
    if (await deleteLocalMedia(url)) {
      result.deletedCount++;
    } else {
      result.failedCount++;
      result.errors.push(`删除文件失败: ${url}`);
    }
  }
  result.success = result.failedCount === 0;
  return result;
}

/**
 * 批量清理视频与封面
 *
 * 接口契约（已随内容寻址重构调整，调用方需注意与旧版实现的差异）：
 * - 返回结构为 { success, deletedCount, failedCount, errors: string[], videoFiles, coverFiles }，
 *   其中 videoFiles / coverFiles 也是同样的结构（旧版为 { success, errors: <失败数量> }）
 * - 每个条目的删除都是幂等的：云端地址、非法地址、文件本已不存在都视为成功
 * - 单个文件删除失败不再抛出异常，而是计入 failedCount / errors；任一条失败时整体 success 为 false
 * - deletedCount 统计本地地址的删除尝试次数，云端/非法地址不计入
 */
async function batchCleanupFiles(videoUrls = [], coverUrls = []) {
  const [videoFiles, coverFiles] = await Promise.all([
    cleanupFiles(videoUrls),
    cleanupFiles(coverUrls)
  ]);

  return {
    success: videoFiles.success && coverFiles.success,
    deletedCount: videoFiles.deletedCount + coverFiles.deletedCount,
    failedCount: videoFiles.failedCount + coverFiles.failedCount,
    errors: [...videoFiles.errors, ...coverFiles.errors],
    videoFiles,
    coverFiles
  };
}

module.exports = {
  deleteLocalMedia,
  batchCleanupFiles
};
