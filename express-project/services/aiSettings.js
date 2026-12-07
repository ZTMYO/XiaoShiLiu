/**
 * AI 配置与运行状态。
 *
 * 配置持久化在 system_settings，读取后合并到 config 的 features/rag 对象；
 * 不把 API Key 放进数据库，也不通过后台返回密钥。Key 仍然留在 rag-service/.env。
 */
const {
  pool,
  features,
  rag,
  aiAudit,
  loadRuntimeSettings,
  FEATURE_SETTING_KEYS,
  RAG_SETTING_KEYS,
  AI_AUDIT_SETTING_KEYS
} = require('../config/config');

function cloneSettings() {
  return {
    features: { ...features },
    rag: { ...rag },
    auditRules: aiAudit.rules || ''
  };
}

async function getRagHealth() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(rag.timeoutMs || 5000, 5000));

  try {
    const response = await fetch(`${String(rag.serviceUrl).replace(/\/+$/, '')}/api/stats`, {
      signal: controller.signal
    });
    if (!response.ok) {
      return { ok: false, message: `RAG 服务返回 ${response.status}` };
    }
    const data = await response.json();
    return {
      ok: true,
      ready: !!data.ready,
      model: data.model || null,
      modes: data.modes || null
    };
  } catch (error) {
    return {
      ok: false,
      message: error.name === 'AbortError' ? 'RAG 服务连接超时' : `RAG 服务不可用：${error.message}`
    };
  } finally {
    clearTimeout(timer);
  }
}

async function getAiStats() {
  const stats = {
    usage: {
      total: 0,
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
      lastAt: null
    },
    jobs: {
      total: 0,
      pending: 0,
      running: 0,
      failed: 0,
      done: 0
    },
    descriptionJobs: {
      total: 0,
      pending: 0,
      running: 0,
      failed: 0,
      done: 0
    },
    recentUsage: [],
    recentJobs: []
  };

  try {
    const [[usage]] = await pool.query(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cost), 0) AS cost,
              MAX(created_at) AS last_at
       FROM ai_usage_logs`
    );
    stats.usage = {
      total: Number(usage.total) || 0,
      inputTokens: Number(usage.input_tokens) || 0,
      outputTokens: Number(usage.output_tokens) || 0,
      cost: Number(usage.cost) || 0,
      lastAt: usage.last_at || null
    };

    const [recentUsage] = await pool.query(
      `SELECT id, task_type, provider, model, status, input_tokens, output_tokens, cost, latency_ms, error_code, created_at
       FROM ai_usage_logs
       ORDER BY id DESC
       LIMIT 8`
    );
    stats.recentUsage = recentUsage;
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
  }

  try {
    const [jobRows] = await pool.query(
      'SELECT status, COUNT(*) AS count FROM post_index_jobs GROUP BY status'
    );
    const counts = Object.fromEntries(jobRows.map(row => [Number(row.status), Number(row.count) || 0]));
    stats.jobs = {
      total: Object.values(counts).reduce((sum, count) => sum + count, 0),
      pending: counts[0] || 0,
      running: counts[1] || 0,
      done: counts[2] || 0,
      failed: counts[3] || 0
    };

    const [recentJobs] = await pool.query(
      `SELECT id, post_id, action, status, attempts, next_run_at, last_error, created_at, updated_at
       FROM post_index_jobs
       ORDER BY id DESC
       LIMIT 8`
    );
    stats.recentJobs = recentJobs;
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
  }

  try {
    const [jobRows] = await pool.query(
      'SELECT status, COUNT(*) AS count FROM image_description_jobs GROUP BY status'
    );
    const counts = Object.fromEntries(jobRows.map(row => [Number(row.status), Number(row.count) || 0]));
    stats.descriptionJobs = {
      total: Object.values(counts).reduce((sum, count) => sum + count, 0),
      pending: counts[0] || 0,
      running: counts[1] || 0,
      done: counts[2] || 0,
      failed: counts[3] || 0
    };
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
  }

  return stats;
}

function validateUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch (error) {
    return null;
  }
}

/**
 * 只接受已知字段，数值做范围限制。
 * 返回 { ok, message, updates }，由调用方决定如何落库。
 */
function normalizeSettings(payload) {
  const updates = [];
  const featureInput = payload && payload.features;
  const ragInput = payload && payload.rag;

  if (featureInput && typeof featureInput === 'object') {
    for (const [feature, key] of Object.entries(FEATURE_SETTING_KEYS)) {
      if (typeof featureInput[feature] !== 'boolean') continue;
      updates.push({ key, value: String(featureInput[feature]) });
    }
  }

  if (ragInput && typeof ragInput === 'object') {
    if (ragInput.serviceUrl !== undefined) {
      const serviceUrl = validateUrl(ragInput.serviceUrl);
      if (!serviceUrl) return { ok: false, message: 'RAG 服务地址必须是 http/https URL' };
      updates.push({ key: RAG_SETTING_KEYS.serviceUrl, value: serviceUrl });
    }

    if (ragInput.timeoutMs !== undefined) {
      const timeoutMs = Number(ragInput.timeoutMs);
      if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
        return { ok: false, message: '超时时间必须在 1000–60000 毫秒之间' };
      }
      updates.push({ key: RAG_SETTING_KEYS.timeoutMs, value: String(Math.floor(timeoutMs)) });
    }

    if (ragInput.topK !== undefined) {
      const topK = Number(ragInput.topK);
      if (!Number.isFinite(topK) || topK < 1 || topK > 50) {
        return { ok: false, message: '召回条数必须在 1–50 之间' };
      }
      updates.push({ key: RAG_SETTING_KEYS.topK, value: String(Math.floor(topK)) });
    }
  }

  if (payload && payload.auditRules !== undefined) {
    if (typeof payload.auditRules !== 'string') {
      return { ok: false, message: '审核规则必须是文本' };
    }
    const rules = payload.auditRules.trim().slice(0, 1000);
    updates.push({ key: AI_AUDIT_SETTING_KEYS.rules, value: rules });
  }

  return { ok: true, updates };
}

async function updateAiSettings(payload, adminId = null) {
  const normalized = normalizeSettings(payload);
  if (!normalized.ok) return normalized;
  if (!normalized.updates.length) {
    return { ok: false, message: '没有可更新的配置' };
  }

  for (const item of normalized.updates) {
    await pool.execute(
      `INSERT INTO system_settings (setting_key, setting_value, updated_by)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         setting_value = VALUES(setting_value),
         updated_by = VALUES(updated_by),
         updated_at = CURRENT_TIMESTAMP`,
      [item.key, item.value, adminId]
    );
  }

  await loadRuntimeSettings();
  return { ok: true, settings: cloneSettings() };
}

async function getAiSettings() {
  let rows = [];
  try {
    [rows] = await pool.query('SELECT setting_key, setting_value, updated_at FROM system_settings');
  } catch (error) {
    // 线上没建 system_settings 时仍然能打开页面查看 .env 默认值
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
  }
  return {
    ...cloneSettings(),
    savedAt: rows.reduce((latest, row) => {
      const time = row.updated_at ? new Date(row.updated_at).getTime() : 0;
      return time > latest ? time : latest;
    }, 0) || null,
    service: await getRagHealth(),
    stats: await getAiStats()
  };
}

module.exports = {
  getAiSettings,
  updateAiSettings,
  getRagHealth,
  getAiStats
};
