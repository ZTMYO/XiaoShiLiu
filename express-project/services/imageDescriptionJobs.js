/**
 * 图片描述任务队列。
 *
 * 发布/编辑只负责入队，视觉模型在后台跑；失败按次数退避，不阻塞主流程。
 * 已有同 URL 描述时直接复用，避免同一张图反复计费。
 */
const crypto = require('crypto');
const { pool, features, imageDescription: cfg } = require('../config/config');
const { describeImage } = require('./imageDescription');
const { recordAiUsage } = require('./aiUsage');
const { markPostIndexDirty } = require('./indexJobs');

let timer = null;
let running = false;
let warnedNoKey = false;

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function truncate(value, length) {
  return String(value || '').slice(0, length);
}

/**
 * 给一批图片入队。
 * 同一 URL 在其他笔记里已有描述时，直接复制，省一次视觉调用。
 */
async function enqueueImageDescriptions({ postId, imageIds = [] }) {
  const ids = imageIds.map(Number).filter(Number.isInteger);
  if (!ids.length) return;

  const [rows] = await pool.query(
    `SELECT id, post_id, image_url, description, description_status
     FROM post_images WHERE id IN (?)`,
    [ids]
  );

  for (const row of rows) {
    if (hasText(row.description)) {
      if (row.description_status !== 2) {
        await pool.execute(
          'UPDATE post_images SET description_status = 2 WHERE id = ?',
          [row.id]
        );
      }
      continue;
    }

    const [reusable] = await pool.execute(
      `SELECT description FROM post_images
       WHERE image_url = ? AND id <> ? AND description IS NOT NULL AND TRIM(description) <> ''
       ORDER BY description_status = 2 DESC, id DESC
       LIMIT 1`,
      [row.image_url, row.id]
    );

    if (reusable.length) {
      await pool.execute(
        `UPDATE post_images
         SET description = ?, description_status = 2, description_model = 'reused',
             description_prompt_version = 'reused', description_updated_at = NOW()
         WHERE id = ?`,
        [reusable[0].description, row.id]
      );
      await markPostIndexDirty(row.post_id);
      continue;
    }

    await pool.execute(
      `INSERT INTO image_description_jobs (image_id, post_id, status, attempts, next_run_at, image_hash)
       VALUES (?, ?, 0, 0, NOW(), ?)
       ON DUPLICATE KEY UPDATE
         post_id = VALUES(post_id),
         image_hash = VALUES(image_hash),
         updated_at = CURRENT_TIMESTAMP`,
      [row.id, row.post_id, truncate(crypto.createHash('sha256').update(String(row.image_url)).digest('hex'), 64)]
    );

    await pool.execute(
      'UPDATE post_images SET description_status = 1 WHERE id = ? AND (description IS NULL OR TRIM(description) = \'\')',
      [row.id]
    );
  }
}

/** 删除图片行之前清掉按 image_id 留下的任务与状态。 */
async function clearImageDescriptionJobs(imageIds = []) {
  const ids = imageIds.map(Number).filter(Number.isInteger);
  if (!ids.length) return;
  try {
    await pool.query('DELETE FROM image_description_jobs WHERE image_id IN (?)', [ids]);
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
  }
}

async function getTags(postId) {
  const [rows] = await pool.execute(
    `SELECT t.name FROM tags t
     JOIN post_tags pt ON pt.tag_id = t.id
     WHERE pt.post_id = ?
     ORDER BY t.use_count DESC
     LIMIT 8`,
    [postId]
  );
  return rows.map(row => row.name);
}

async function settleJob(row, status, errorMessage = null, nextRunAt = null) {
  await pool.execute(
    `UPDATE image_description_jobs
     SET status = ?, last_error = ?, next_run_at = COALESCE(?, next_run_at)
     WHERE id = ?`,
    [status, errorMessage ? truncate(errorMessage, 500) : null, nextRunAt, row.job_id]
  );
}

async function processJob(row) {
  const [claim] = await pool.execute(
    `UPDATE image_description_jobs
     SET status = 1, attempts = attempts + 1, last_error = NULL
     WHERE id = ? AND status IN (0, 3)`,
    [row.job_id]
  );
  if (!claim.affectedRows) return;
  const startedAt = Date.now();

  const attempt = Number(row.attempts) + 1;

  if (hasText(row.description)) {
    await pool.execute(
      'UPDATE post_images SET description_status = 2 WHERE id = ?',
      [row.image_id]
    );
    await settleJob(row, 2);
    return;
  }

  try {
    const tags = await getTags(row.post_id);
    const result = await describeImage({
      imageUrl: row.image_url,
      title: row.title,
      tags
    });

    await pool.execute(
      `UPDATE post_images
       SET description = ?, description_status = 2, description_model = ?,
           description_prompt_version = ?, description_updated_at = NOW(),
           description_meta = ?
       WHERE id = ?`,
      [
        result.description,
        truncate(result.model, 64),
        truncate(cfg.promptVersion, 16),
        JSON.stringify({
          provider: result.provider,
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          cost: result.cost,
          latencyMs: result.latencyMs
        }),
        row.image_id
      ]
    );
    await settleJob(row, 2);
    await markPostIndexDirty(row.post_id);
    await recordAiUsage({
      taskType: 'describe',
      provider: result.provider,
      model: result.model,
      postId: row.post_id,
      imageId: row.image_id,
      status: 0,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      cost: result.cost,
      latencyMs: Date.now() - startedAt
    });
  } catch (error) {
    const terminal = attempt >= cfg.maxAttempts;
    const backoffMs = Math.min(5 * 60 * 1000 * (2 ** (attempt - 1)), 60 * 60 * 1000);
    await pool.execute(
      'UPDATE post_images SET description_status = ? WHERE id = ?',
      [terminal ? 3 : 1, row.image_id]
    );
    await settleJob(
      row,
      terminal ? 3 : 0,
      error.message || '图片描述生成失败',
      terminal ? null : new Date(Date.now() + backoffMs)
    );
    await recordAiUsage({
      taskType: 'describe',
      provider: 'opencode',
      model: cfg.model,
      postId: row.post_id,
      imageId: row.image_id,
      status: 1,
      latencyMs: Date.now() - startedAt,
      errorCode: truncate(error.message, 64)
    });
    console.warn(`图片描述失败（图片 ${row.image_id}，第 ${attempt} 次）:`, error.message);
  }
}

async function resetStuckJobs() {
  try {
    await pool.query(
      `DELETE j FROM image_description_jobs j
       LEFT JOIN post_images i ON i.id = j.image_id
       WHERE i.id IS NULL`
    );
    await pool.query(
      `UPDATE image_description_jobs
       SET status = 0, next_run_at = NOW()
       WHERE status = 1 AND updated_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE)`
    );
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
  }
}

async function runOnce() {
  if (running) return;
  if (!features.imageDescription) return;
  if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) {
    if (!warnedNoKey) {
      warnedNoKey = true;
      console.warn('图片描述已开启，但 IMAGE_DESC_API_KEY/BASE_URL/MODEL 不完整，任务保持等待');
    }
    return;
  }

  running = true;
  try {
    await resetStuckJobs();
    const batchSize = Math.max(1, cfg.concurrency) * 4;
    const [jobs] = await pool.query(
      `SELECT j.id AS job_id, j.image_id, j.post_id, j.attempts,
              i.image_url, i.description, p.title
       FROM image_description_jobs j
       JOIN post_images i ON i.id = j.image_id
       JOIN posts p ON p.id = j.post_id
       WHERE j.status IN (0, 3)
         AND j.next_run_at <= NOW()
         AND j.attempts < ?
         AND p.status IN (0, 2)
       ORDER BY j.next_run_at ASC, j.id ASC
       LIMIT ?`,
      [cfg.maxAttempts, batchSize]
    );

    for (let i = 0; i < jobs.length; i += cfg.concurrency) {
      await Promise.all(jobs.slice(i, i + cfg.concurrency).map(processJob));
    }
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') {
      console.warn('图片描述队列执行失败:', error.message);
    }
  } finally {
    running = false;
  }
}

function startImageDescriptionWorker() {
  if (timer) return;
  const interval = Math.max(5000, Number(cfg.intervalMs) || 15000);
  timer = setInterval(runOnce, interval);
  if (typeof timer.unref === 'function') timer.unref();
  runOnce();
  console.log(`● 图片描述队列已启动（${interval}ms，并发 ${cfg.concurrency}）`);
}

module.exports = {
  enqueueImageDescriptions,
  clearImageDescriptionJobs,
  markPostIndexDirty,
  startImageDescriptionWorker,
  runOnce
};
