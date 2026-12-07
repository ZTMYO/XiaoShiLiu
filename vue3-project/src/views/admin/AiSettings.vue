<template>
  <div class="ai-settings">
    <header class="page-head">
      <div class="head-actions">
        <span v-if="saved" class="saved-text">已保存 {{ saved }}</span>
        <button class="btn btn-secondary" :disabled="loading || saving" @click="load()">
          <SvgIcon name="reload" width="16" height="16" color="currentColor" />
          刷新
        </button>
        <button class="btn btn-primary" :disabled="loading || saving" @click="save">
          {{ saving ? '保存中...' : '保存配置' }}
        </button>
      </div>
    </header>

    <div v-if="error" class="error-box">{{ error }}</div>
    <div v-if="loading" class="loading-box">正在读取配置...</div>

    <template v-else>
      <div class="workspace-grid">
        <section class="panel control-panel">
          <div class="panel-head">
            <div>
              <h3>能力控制</h3>
            </div>
            <span class="panel-badge" :class="{ 'is-on': masterOn }">{{ masterOn ? 'ON' : 'OFF' }}</span>
          </div>

          <div class="panel-body">
            <div class="master-control" :class="{ 'is-off': !masterOn }">
              <div class="master-copy">
                <h4>AI 总开关</h4>
              </div>
              <label class="switch">
                <input v-model="form.features.rag" type="checkbox" class="switch-input" />
                <span class="switch-track"></span>
              </label>
            </div>

            <div class="feature-list" :class="{ 'is-muted': !masterOn }">
              <label v-for="item in featureItems" :key="item.key" class="feature-row">
                <span class="feature-copy">
                  <strong>{{ item.label }}</strong>
                </span>
                <span class="switch">
                  <input v-model="form.features[item.key]" type="checkbox" class="switch-input" />
                  <span class="switch-track"></span>
                </span>
              </label>
            </div>
          </div>
        </section>

        <section class="panel service-panel">
          <div class="panel-head">
            <div>
              <h3>服务与参数</h3>
            </div>
          </div>

          <div class="panel-body">
            <div class="service-overview">
              <div class="overview-metric">
                <span class="metric-label">RAG 服务</span>
                <div class="metric-line">
                  <span class="service-dot" :class="service.ok && service.ready ? 'ok' : 'bad'"></span>
                  <strong class="metric-value" :class="service.ok && service.ready ? 'ok' : 'bad'">
                    {{ service.ok ? (service.ready ? '运行中' : '未就绪') : '不可用' }}
                  </strong>
                </div>
              </div>
              <span class="metric-divider"></span>
              <div class="overview-metric">
                <span class="metric-label">累计调用</span>
                <strong class="metric-value">{{ formatNumber(stats.usage.total) }}</strong>
              </div>
            </div>

            <label class="field">
              <span>服务地址</span>
              <input v-model.trim="form.rag.serviceUrl" type="url" placeholder="http://127.0.0.1:5175" />
            </label>

            <div class="field-row">
              <label class="field">
                <span>超时（毫秒）</span>
                <input v-model.number="form.rag.timeoutMs" type="number" min="1000" max="60000" />
              </label>
              <label class="field">
                <span>召回条数</span>
                <input v-model.number="form.rag.topK" type="number" min="1" max="50" />
              </label>
            </div>

            <div class="mode-list">
              <span v-for="mode in modeItems" :key="mode.key" class="mode-chip">
                {{ mode.label }} {{ formatNumber(mode.count) }}
              </span>
            </div>
          </div>
        </section>
      </div>

      <section class="panel rules-panel">
        <div class="panel-head">
          <div>
            <h3>站点补充审核规则</h3>
          </div>
        </div>
        <div class="panel-body">
          <textarea v-model="form.auditRules" class="rules-input" maxlength="1000" rows="5"
            placeholder="例如：禁止发布引流到其他平台的内容，包括微信号、二维码、诱导私信等。"></textarea>
          <div class="rules-count">{{ form.auditRules.length }}/1000</div>
        </div>
      </section>

      <section class="panel records-panel">
        <div class="panel-head">
          <div>
            <h3>运行记录</h3>
          </div>
          <div class="record-summary">
            <span>索引任务 {{ stats.jobs.total }}</span>
            <span>待处理 {{ (stats.jobs.pending || 0) + (stats.descriptionJobs?.pending || 0) }}</span>
            <span class="danger">失败 {{ (stats.jobs.failed || 0) + (stats.descriptionJobs?.failed || 0) }}</span>
          </div>
        </div>

        <div v-if="stats.recentUsage.length" class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>任务</th>
                <th>模型</th>
                <th>状态</th>
                <th>输入 / 输出 token</th>
                <th>成本（估算）</th>
                <th>耗时</th>
                <th>时间</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in stats.recentUsage" :key="row.id">
                <td>{{ taskLabel(row.task_type) }}</td>
                <td>{{ row.model || '-' }}</td>
                <td>
                  <span class="status-tag" :class="{ ok: row.status === 0 }">
                    {{ row.status === 0 ? '成功' : '异常' }}
                  </span>
                </td>
                <td>{{ formatNumber(row.input_tokens) }} / {{ formatNumber(row.output_tokens) }}</td>
                <td>¥{{ formatCost(row.cost) }}</td>
                <td>{{ row.latency_ms ? `${row.latency_ms} ms` : '-' }}</td>
                <td>{{ formatTime(row.created_at) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="empty-state">
          <strong>还没有 AI 调用记录</strong>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import SvgIcon from '@/components/SvgIcon.vue'
import apiConfig from '@/config/api.js'

const loading = ref(true)
const saving = ref(false)
const error = ref('')
const saved = ref('')

const form = ref({
  features: {
    rag: false,
    semanticSearch: false,
    imageDescription: false,
    qa: false,
    semanticModeration: false,
    aiContent: false
  },
  rag: {
    serviceUrl: 'http://127.0.0.1:5175',
    timeoutMs: 15000,
    topK: 50
  },
  auditRules: ''
})

const service = ref({ ok: false, ready: false, message: '' })
const stats = ref({
  usage: { total: 0, inputTokens: 0, outputTokens: 0, cost: 0 },
  jobs: { total: 0, pending: 0, failed: 0, done: 0 },
  descriptionJobs: { total: 0, pending: 0, failed: 0, done: 0 },
  recentUsage: []
})

const featureItems = [
  { key: 'semanticSearch', label: '混合检索' },
  { key: 'imageDescription', label: '图片描述生成' },
  { key: 'qa', label: '检索问答' },
  { key: 'semanticModeration', label: '语义审核' },
  { key: 'aiContent', label: 'AI 辅助创作' }
]

const masterOn = computed(() => !!form.value.features.rag)

function authHeaders() {
  return {
    Authorization: `Bearer ${localStorage.getItem('admin_token') || ''}`,
    'Content-Type': 'application/json'
  }
}

async function readJson(response) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok || data.code !== 200) {
    throw new Error(data.message || `请求失败（${response.status}）`)
  }
  return data.data
}

async function load(showLoading = true) {
  if (showLoading) loading.value = true
  error.value = ''
  try {
    const response = await fetch(`${apiConfig.baseURL}/admin/ai/settings`, {
      headers: authHeaders()
    })
    const data = await readJson(response)

    form.value.features = { ...form.value.features, ...(data.features || {}) }
    form.value.rag = { ...form.value.rag, ...(data.rag || {}) }
    form.value.auditRules = data.auditRules || ''
    service.value = data.service || { ok: false, ready: false, message: '没有返回服务状态' }
    stats.value = data.stats || stats.value
  } catch (err) {
    error.value = err.message || '读取 AI 配置失败'
  } finally {
    if (showLoading) loading.value = false
  }
}

async function save() {
  saving.value = true
  error.value = ''
  saved.value = ''
  try {
    const response = await fetch(`${apiConfig.baseURL}/admin/ai/settings`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({
        features: form.value.features,
        rag: form.value.rag,
        auditRules: form.value.auditRules
      })
    })
    const data = await readJson(response)
    form.value.features = { ...form.value.features, ...(data.features || {}) }
    form.value.rag = { ...form.value.rag, ...(data.rag || {}) }
    saved.value = new Date().toLocaleTimeString()
    await load(false)
  } catch (err) {
    error.value = err.message || '保存失败'
  } finally {
    saving.value = false
  }
}

const modeItems = computed(() => {
  const modes = service.value.modes || {}
  return [
    { key: 'image', label: '图片', count: modes.image?.count || 0 },
    { key: 'post', label: '正文', count: modes.post?.count || 0 },
    { key: 'tags', label: '标签', count: modes.tags?.count || 0 }
  ]
})

function formatNumber(value) {
  return Number(value || 0).toLocaleString()
}

function formatCost(value) {
  return Number(value || 0).toFixed(6)
}

function formatTime(value) {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString()
}

function taskLabel(type) {
  return { search: '搜索', audit: '审核', qa: '问答', content: '创作', describe: '图片描述' }[type] || type || '-'
}

onMounted(load)
</script>

<style scoped>
.ai-settings {
  max-width: 1240px;
  margin: 0 auto;
  padding: 22px 24px 48px;
  color: var(--text-color-primary);
}

.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: flex-end;
  gap: 20px;
  margin-bottom: 18px;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.saved-text {
  color: #1f9d55;
  font-size: 12px;
  margin-right: 2px;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  border-radius: 4px;
  padding: 8px 16px;
  font-size: 14px;
  cursor: pointer;
  transition: background-color 0.15s ease, opacity 0.15s ease;
}

.btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.btn-secondary {
  background: var(--text-color-tertiary);
  color: #fff;
}

.btn-secondary:hover:not(:disabled) {
  background: var(--text-color-secondary);
}

.btn-primary {
  background: var(--primary-color);
  color: #fff;
}

.btn-primary:hover:not(:disabled) {
  background: var(--primary-color-dark);
}

.error-box,
.loading-box {
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--bg-color-secondary);
  color: var(--text-color-secondary);
  font-size: 13px;
  margin-bottom: 14px;
}

.error-box {
  color: #c0392b;
}

.service-overview {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 18px;
  padding: 0 0 14px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border-color-primary);
}

.overview-metric {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.metric-label {
  color: var(--text-color-secondary);
  font-size: 12px;
}

.metric-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.metric-value {
  font-size: 19px;
  line-height: 1.2;
}

.metric-value.ok {
  color: #1f9d55;
}

.metric-value.bad {
  color: #c0392b;
}

.metric-divider {
  width: 1px;
  height: 34px;
  background: var(--border-color-primary);
}

.workspace-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.82fr) minmax(0, 1.18fr);
  gap: 16px;
  align-items: stretch;
}

.panel {
  background: var(--bg-color-primary);
  border: 1px solid var(--border-color-primary);
  border-radius: 14px;
  overflow: hidden;
  margin-bottom: 16px;
}

.panel-head {
  padding: 16px 18px;
  border-bottom: 1px solid var(--border-color-primary);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}

.panel-head h3 {
  margin: 0 0 4px;
  font-size: 16px;
}

.panel-badge {
  flex: 0 0 auto;
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11px;
  background: var(--bg-color-secondary);
  color: var(--text-color-secondary);
}

.panel-badge.is-on {
  color: var(--primary-color);
  background: rgba(255, 36, 66, 0.08);
}

.panel-body {
  padding: 16px 18px 18px;
}

.service-panel {
  display: flex;
  flex-direction: column;
}

.service-panel .panel-body {
  flex: 1;
  display: flex;
  flex-direction: column;
}

.master-control {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 15px;
  border: 1px solid rgba(255, 36, 66, 0.22);
  border-radius: 12px;
  background: rgba(255, 36, 66, 0.035);
}

.master-control.is-off {
  border-color: var(--border-color-primary);
  background: var(--bg-color-secondary);
}

.master-copy h4 {
  margin: 0 0 4px;
  font-size: 15px;
}

.switch {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  cursor: pointer;
}

.switch-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.switch-track {
  width: 44px;
  height: 24px;
  border-radius: 999px;
  background: #d7d7d7;
  position: relative;
  transition: background 0.18s ease;
}

.switch-track::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
  transition: transform 0.18s ease;
}

.switch-input:checked + .switch-track {
  background: var(--primary-color);
}

.switch-input:checked + .switch-track::after {
  transform: translateX(20px);
}

.feature-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}

.feature-list.is-muted {
  opacity: 0.62;
}

.feature-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 52px;
  padding: 10px 12px;
  border: 1px solid var(--border-color-primary);
  border-radius: 10px;
  background: var(--bg-color-primary);
  cursor: pointer;
}

.feature-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.feature-copy strong {
  font-size: 13px;
}

.service-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: #c0392b;
}

.service-dot.ok {
  background: #1f9d55;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
  color: var(--text-color-secondary);
  font-size: 12px;
}

.field input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border-color-primary);
  border-radius: 8px;
  padding: 9px 10px;
  background: var(--bg-color-primary);
  color: var(--text-color-primary);
  font-size: 13px;
  outline: none;
}

.field input:focus {
  border-color: var(--primary-color);
}

.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.mode-list {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: auto;
  padding-top: 16px;
}

.mode-chip {
  border-radius: 999px;
  padding: 5px 9px;
  background: var(--bg-color-secondary);
  color: var(--text-color-secondary);
  font-size: 11px;
}

.records-panel {
  margin-bottom: 0;
}

.rules-panel {
  margin-top: 16px;
}

.rules-input {
  width: 100%;
  box-sizing: border-box;
  min-height: 120px;
  padding: 10px 12px;
  border: 1px solid var(--border-color-primary);
  border-radius: 8px;
  background: var(--bg-color-primary);
  color: var(--text-color-primary);
  font: inherit;
  font-size: 13px;
  line-height: 1.65;
  resize: vertical;
  outline: none;
}

.rules-input:focus {
  border-color: var(--primary-color);
}

.rules-count {
  margin-top: 4px;
  text-align: right;
  font-size: 11px;
  color: var(--text-color-quaternary);
}

.record-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  color: var(--text-color-secondary);
  font-size: 11px;
  padding-top: 2px;
}

.record-summary .danger {
  color: #c0392b;
}

.table-wrap {
  overflow-x: auto;
}

table {
  width: 100%;
  min-width: 760px;
  border-collapse: collapse;
  font-size: 12px;
}

th,
td {
  text-align: left;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-color-primary);
  white-space: nowrap;
}

th {
  color: var(--text-color-secondary);
  font-weight: 500;
  background: var(--bg-color-secondary);
}

td {
  color: var(--text-color-primary);
}

tbody tr:last-child td {
  border-bottom: none;
}

.status-tag {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 11px;
  color: #c0392b;
  background: rgba(192, 57, 43, 0.08);
}

.status-tag.ok {
  color: #1f9d55;
  background: rgba(31, 157, 85, 0.08);
}

.empty-state {
  padding: 42px 20px 46px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  color: var(--text-color-secondary);
  font-size: 12px;
}

.empty-state strong {
  color: var(--text-color-primary);
  font-size: 14px;
}

@media (max-width: 980px) {
  .workspace-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .ai-settings {
    padding: 16px 14px 36px;
  }

  .page-head {
    flex-direction: column;
  }

  .head-actions {
    width: 100%;
    justify-content: flex-start;
  }

  .feature-list,
  .field-row {
    grid-template-columns: 1fr;
  }

  .service-overview {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .metric-divider {
    width: 100%;
    height: 1px;
  }

  .panel-head {
    flex-direction: column;
  }

  .record-summary {
    padding-top: 8px;
  }
}
</style>
