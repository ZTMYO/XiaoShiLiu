const { pool } = require('../config/config');

let warned = false;

/**
 * 写入 AI 调用统计。失败只记警告，不影响搜索主流程。
 */
async function recordAiUsage({
  taskType = 'search',
  provider = 'dashscope',
  model = null,
  userId = null,
  postId = null,
  imageId = null,
  auditId = null,
  status = 0,
  inputTokens = 0,
  outputTokens = 0,
  cost = 0,
  latencyMs = 0,
  errorCode = null
} = {}) {
  try {
    await pool.execute(
      `INSERT INTO ai_usage_logs
        (task_type, provider, model, user_id, post_id, image_id, audit_id, status,
         input_tokens, output_tokens, cost, latency_ms, error_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(taskType).slice(0, 32),
        provider ? String(provider).slice(0, 32) : null,
        model ? String(model).slice(0, 64) : null,
        userId || null,
        postId || null,
        imageId || null,
        auditId || null,
        Number(status) || 0,
        Math.max(0, Math.floor(Number(inputTokens) || 0)),
        Math.max(0, Math.floor(Number(outputTokens) || 0)),
        Math.max(0, Number(cost) || 0),
        Math.max(0, Math.floor(Number(latencyMs) || 0)),
        errorCode ? String(errorCode).slice(0, 64) : null
      ]
    );
  } catch (error) {
    if (!warned) {
      warned = true;
      console.warn('写入 AI 用量日志失败，搜索继续:', error.message);
    }
  }
}

module.exports = { recordAiUsage };
