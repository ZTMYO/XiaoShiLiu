/**
 * RAG 索引任务：内容变化只标脏，等一段时间没有新变化再触发一次重建。
 *
 * RAG 服务的 ingest 会复用未变化文本的旧向量，重建成本主要是进程启动和写表，
 * 因此这里按笔记合并任务，不做逐篇增量接口。
 */
const { pool, features, rag } = require('../config/config');

let timer = null;
let running = false;
let lastWarn = '';

const INTERVAL_MS = Math.max(10000, Number(process.env.RAG_INDEX_INTERVAL_MS) || 30000);
const DEBOUNCE_MS = Math.max(1000, Number(process.env.RAG_INDEX_DEBOUNCE_MS) || 120000);
const MAX_ATTEMPTS = Math.max(1, Number(process.env.RAG_INDEX_MAX_ATTEMPTS) || 5);

async function markPostIndexDirty(postId, action = 0) {
  const nextRunAt = new Date(Date.now() + DEBOUNCE_MS);
  try {
    await pool.execute(
      `INSERT INTO post_index_jobs (post_id, action, status, attempts, next_run_at)
       VALUES (?, ?, 0, 0, ?)
       ON DUPLICATE KEY UPDATE
         action = VALUES(action),
         status = 0,
         attempts = 0,
         next_run_at = VALUES(next_run_at),
         last_error = NULL`,
      [postId, action ? 1 : 0, nextRunAt]
    );
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') {
      console.warn('标记索引任务失败:', error.message);
    }
  }
}

async function ragRequest(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${String(rag.serviceUrl).replace(/\/+$/, '')}${path}`, {
      ...options,
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`RAG 服务返回 ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForRebuild() {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 20 * 60 * 1000) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    const status = await ragRequest('/api/rebuild-index/status');
    if (!status.running) {
      if (status.exitCode === 0) return;
      throw new Error(String(status.log || '').split('\n').filter(Boolean).slice(-1)[0] || 'RAG 重建索引失败');
    }
  }
  throw new Error('RAG 重建索引超时');
}

async function runOnce() {
  if (running || !features.rag) return;
  running = true;

  let claimed = [];
  try {
    const [jobs] = await pool.query(
      `SELECT id, post_id, attempts
       FROM post_index_jobs
       WHERE status = 0 AND next_run_at <= NOW() AND attempts < ?
       ORDER BY next_run_at ASC, id ASC
       LIMIT 50`,
      [MAX_ATTEMPTS]
    );
    if (!jobs.length) return;

    const ids = jobs.map(job => job.id);
    const [claim] = await pool.query(
      `UPDATE post_index_jobs
       SET status = 1, attempts = attempts + 1
       WHERE id IN (?) AND status = 0`,
      [ids]
    );
    if (!claim.affectedRows) return;
    claimed = jobs;

    await ragRequest('/api/rebuild-index', { method: 'POST' });
    await waitForRebuild();

    await pool.query(
      `UPDATE post_index_jobs SET status = 2, last_error = NULL WHERE id IN (?)`,
      [ids]
    );
  } catch (error) {
    const message = String(error.name === 'AbortError' ? 'RAG 服务连接超时' : error.message).slice(0, 500);
    if (message !== lastWarn) {
      lastWarn = message;
      console.warn('RAG 索引任务失败:', message);
    }

    for (const job of claimed) {
      const attempt = Number(job.attempts) + 1;
      const terminal = attempt >= MAX_ATTEMPTS;
      await pool.execute(
        `UPDATE post_index_jobs
         SET status = ?, last_error = ?, next_run_at = ?
         WHERE id = ?`,
        [
          terminal ? 3 : 0,
          message,
          terminal ? new Date() : new Date(Date.now() + Math.min(5 * 60 * 1000 * (2 ** (attempt - 1)), 60 * 60 * 1000)),
          job.id
        ]
      ).catch(() => {});
    }
  } finally {
    running = false;
  }
}

function startIndexWorker() {
  if (timer) return;
  timer = setInterval(runOnce, INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  runOnce();
  console.log(`● RAG 索引队列已启动（${INTERVAL_MS}ms，防抖 ${DEBOUNCE_MS}ms）`);
}

module.exports = {
  markPostIndexDirty,
  startIndexWorker,
  runOnce
};
