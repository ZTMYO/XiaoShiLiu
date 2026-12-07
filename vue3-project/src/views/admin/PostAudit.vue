<template>
  <div class="post-audit" :class="{ 'mobile-detail-open': mobileDetailOpen }">
    <div class="audit-toolbar">
      <div class="filters">
        <select v-model="filters.diagnosis" class="filter-control" @change="applyFilters">
          <option value="">全部诊断</option>
          <option value="1">命中违规词</option>
          <option value="0">未命中</option>
        </select>
        <input v-model.trim="filters.user_display_id" class="filter-control account" placeholder="小石榴号"
          @keyup.enter="applyFilters" />
        <input v-model.trim="filters.keyword" class="filter-control keyword" placeholder="标题或内容"
          @keyup.enter="applyFilters" />
        <button class="btn btn-outline" @click="applyFilters">筛选</button>
        <button class="btn btn-outline" @click="clearFilters">清空</button>
      </div>
      <div class="toolbar-actions">
        <span class="queue-count">待审 {{ pagination.total }}</span>
        <button class="btn btn-secondary" :disabled="loading" @click="loadList()">
          <SvgIcon name="reload" width="15" height="15" color="currentColor" />
          刷新
        </button>
      </div>
    </div>

    <div class="audit-layout">
      <section class="queue-panel">
        <div v-if="loading && !items.length" class="empty-state">正在读取队列...</div>
        <div v-else-if="!items.length" class="empty-state">
          <strong>没有待审核笔记</strong>
        </div>
        <div v-else class="queue-list">
          <button v-for="item in items" :key="item.id" class="queue-item"
            :class="{ active: item.id === activeId, 'has-warning': hasDiagnosis(item) }"
            @click="selectItem(item, true)">
            <div class="queue-copy">
              <div class="queue-title-row">
                <SvgIcon v-if="hasDiagnosis(item)" name="alert" class="queue-warning" width="15" height="15"
                  color="#ff4d4f" />
                <div class="queue-title">{{ item.title || '无标题' }}</div>
              </div>
              <div class="queue-meta">{{ item.nickname || '匿名用户' }} · {{ formatTime(item.created_at) }}</div>
              <div v-if="item.type === 2 || item.report_reason || item.report_ai_verdict" class="queue-badges">
                <span v-if="item.report_reason" class="badge report">举报 · {{ item.report_reason }}</span>
                <span v-if="item.report_ai_verdict" class="badge ai" :class="aiVerdictClass(item.report_ai_verdict)">
                  {{ aiVerdictLabel(item.report_ai_verdict) }}
                </span>
                <span v-if="item.type === 2" class="badge muted">视频</span>
              </div>
            </div>
          </button>
        </div>
        <div v-if="pagination.pages > 1" class="queue-pager">
          <button class="btn btn-outline btn-sm" :disabled="pagination.page <= 1 || loading" @click="changePage(-1)">上一页</button>
          <span>{{ pagination.page }} / {{ pagination.pages }}</span>
          <button class="btn btn-outline btn-sm" :disabled="pagination.page >= pagination.pages || loading"
            @click="changePage(1)">下一页</button>
        </div>
      </section>

      <section class="detail-panel">
        <div v-if="detailLoading" class="empty-state">正在读取笔记...</div>
        <div v-else-if="!detail" class="empty-state">
          <strong>选择左侧笔记查看详情</strong>
        </div>
        <template v-else>
          <header class="detail-head">
            <button class="mobile-back" @click="mobileDetailOpen = false">← 返回队列</button>
            <div class="detail-title-row">
              <h3>
                <template v-if="detail.title">
                  <template v-for="(part, index) in titleParts" :key="index">
                    <mark v-if="part.hit" class="violation-mark">{{ part.text }}</mark>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </template>
                <template v-else>无标题</template>
              </h3>
              <span class="status-pill" :class="statusClass(detail.status)">{{ statusLabel(detail.status) }}</span>
            </div>
            <div class="detail-meta">
              <span>{{ detail.nickname || '匿名用户' }}</span>
              <span v-if="detail.category">{{ detail.category }}</span>
              <span>{{ formatTime(detail.created_at) }}</span>
            </div>
            <div v-if="detail.tags && detail.tags.length" class="header-tags">
              <span v-for="tag in detail.tags" :key="tag.id" class="tag-chip"
                :class="{ 'is-hit': isViolationTag(tag.name) }">{{ tag.name }}</span>
            </div>
          </header>

          <div class="detail-scroll">
            <section class="detail-section">
              <div class="section-title">违规诊断</div>
              <div v-if="violationWords.length" class="diagnosis-list">
                <span v-for="word in violationWords" :key="word" class="violation-tag">{{ word }}</span>
              </div>
              <span v-else class="diagnosis-ok">未命中违规词</span>
            </section>

            <section v-if="detail.report_reason" class="detail-section">
              <div class="section-title">举报信息</div>
              <div class="reason-row">
                <span class="report-tag">{{ detail.report_reason }}</span>
                <span v-if="detail.report_ai_verdict" class="badge ai" :class="aiVerdictClass(detail.report_ai_verdict)">
                  {{ aiVerdictLabel(detail.report_ai_verdict) }}
                </span>
              </div>
              <p v-if="detail.report_detail" class="report-note">{{ detail.report_detail }}</p>
              <p v-if="detail.report_handle_note" class="report-note">处理备注：{{ detail.report_handle_note }}</p>
            </section>

            <AiAuditResult v-if="detail.ai_verdict || aiLoading" :verdict="detail.ai_verdict"
              :confidence="detail.ai_confidence" :reason="detail.ai_reason" :loading="aiLoading" />

            <section class="detail-section">
              <div class="section-title">正文</div>
              <p class="content-text">
                <template v-if="detail.content">
                  <template v-for="(part, index) in contentParts" :key="index">
                    <mark v-if="part.hit" class="violation-mark">{{ part.text }}</mark>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </template>
                <template v-else>（空）</template>
              </p>
            </section>

            <section v-if="detail.type === 2 && detail.video_url" class="detail-section">
              <div class="section-title">视频</div>
              <video :src="detail.video_url" :poster="detail.cover_url || ''" controls class="audit-video"></video>
            </section>

            <section v-if="detail.image_items && detail.image_items.length" class="detail-section">
              <div class="section-title">配图</div>
              <div class="image-grid">
                <img v-for="image in detail.image_items" :key="image.id" :src="image.image_url" alt="" loading="lazy"
                  class="audit-image" @click="previewImage = image.image_url" />
              </div>
            </section>
          </div>

          <footer class="detail-actions">
            <button class="btn btn-outline" :disabled="acting || aiLoading" @click="runAiAudit">
              <SvgIcon name="magic" width="15" height="15" color="currentColor" />
              {{ aiLoading ? 'AI 评估中...' : 'AI 评估' }}
            </button>
            <button class="btn btn-success" :disabled="acting" @click="runAction('approve')">
              <SvgIcon name="passed" width="15" height="15" color="currentColor" />
              审核通过
            </button>
            <button class="btn btn-danger" :disabled="acting" @click="confirmAction('reject')">
              <SvgIcon name="close" width="15" height="15" color="currentColor" />
              拒绝发布
            </button>
            <button class="btn btn-outline" :disabled="acting" @click="confirmAction('delete')">
              <SvgIcon name="delete" width="15" height="15" color="currentColor" />
              删除
            </button>
          </footer>
        </template>
      </section>
    </div>

    <div v-if="previewImage" class="image-preview" @click="previewImage = ''">
      <img :src="previewImage" alt="" />
    </div>

    <MessageToast v-if="showToast" :message="toastMessage" :type="toastType" @close="showToast = false" />

    <ConfirmDialog v-model:visible="showConfirm" :title="confirmTitle" :message="confirmMessage" type="warning"
      :confirm-text="confirmType === 'delete' ? '删除' : '拒绝'" cancel-text="取消" @confirm="runAction(confirmType)"
      @cancel="showConfirm = false" />
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import SvgIcon from '@/components/SvgIcon.vue'
import AiAuditResult from './components/AiAuditResult.vue'
import MessageToast from '@/components/MessageToast.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { apiConfig } from '@/config/api'
import { formatTime } from '@/utils/timeFormat'
import { toPlainText, splitByViolationWords } from '@/utils/auditHighlight'

const emit = defineEmits(['audit-processed'])

const items = ref([])
const pagination = reactive({ page: 1, limit: 20, total: 0, pages: 0 })
const filters = reactive({ diagnosis: '', keyword: '', user_display_id: '' })

const loading = ref(false)
const detailLoading = ref(false)
const acting = ref(false)
const aiLoading = ref(false)
const activeId = ref(null)
const detail = ref(null)
const previewImage = ref('')
const mobileDetailOpen = ref(false)
let detailRequest = 0

const showToast = ref(false)
const toastMessage = ref('')
const toastType = ref('success')
const showConfirm = ref(false)
const confirmType = ref('')
const confirmTitle = ref('')
const confirmMessage = ref('')

const violationWords = computed(() => {
  const diagnosis = detail.value?.diagnosis || {}
  const words = new Set(diagnosis.words || [])
  if (!words.size) {
    if (diagnosis.title) words.add(diagnosis.title)
    if (diagnosis.content) words.add(diagnosis.content)
    ;(diagnosis.tags || []).forEach(tag => words.add(tag.name))
  }
  const list = [...words].filter(Boolean)
  return list.filter(word => !list.some(other =>
    other !== word && other.toLowerCase().includes(word.toLowerCase())
  ))
})

const titleParts = computed(() => splitByViolationWords(toPlainText(detail.value?.title), violationWords.value))
const contentParts = computed(() => splitByViolationWords(toPlainText(detail.value?.content), violationWords.value))
const isViolationTag = (name) => violationWords.value.some(word => word.toLowerCase() === String(name || '').toLowerCase())

const getAuthHeaders = () => {
  const headers = { 'Content-Type': 'application/json' }
  const token = localStorage.getItem('admin_token')
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

const showMessage = (message, type = 'success') => {
  toastMessage.value = message
  toastType.value = type
  showToast.value = true
}

async function readJson(response) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok || data.code !== 200) {
    throw new Error(data.message || `请求失败（${response.status}）`)
  }
  return data.data
}

const hasDiagnosis = (item) => {
  const diagnosis = item?.diagnosis
  return !!(diagnosis && (diagnosis.title || diagnosis.content || (diagnosis.tags && diagnosis.tags.length)))
}

const statusLabel = (status) => ({ 0: '已发布', 1: '草稿', 2: '待审核', 3: '未过审' }[Number(status)] || '未知')
const statusClass = (status) => ({ 0: 'published', 1: 'draft', 2: 'pending', 3: 'rejected' }[Number(status)] || '')
const aiVerdictLabel = (verdict) => ({
  violation: 'AI 支持举报',
  clean: 'AI 不支持举报',
  uncertain: 'AI 存疑'
}[verdict] || '')
const aiVerdictClass = (verdict) => verdict || ''

async function loadList(showLoading = true) {
  if (showLoading) loading.value = true
  try {
    const params = new URLSearchParams({
      page: String(pagination.page),
      limit: String(pagination.limit)
    })
    for (const [key, value] of Object.entries(filters)) {
      if (value !== '') params.set(key, value)
    }
    const data = await readJson(await fetch(`${apiConfig.baseURL}/admin/posts-audit?${params}`, {
      headers: getAuthHeaders()
    }))
    items.value = data.data || []
    Object.assign(pagination, data.pagination || { total: 0, pages: 0 })

    if (!items.value.length) {
      detail.value = null
      activeId.value = null
      mobileDetailOpen.value = false
      return
    }

    const current = items.value.find(item => item.id === activeId.value)
    if (current) {
      await loadDetail(current.id)
    } else {
      await selectItem(items.value[0])
    }
  } catch (error) {
    showMessage(error.message || '读取审核队列失败', 'error')
  } finally {
    loading.value = false
  }
}

async function loadDetail(id) {
  const requestId = ++detailRequest
  detailLoading.value = true
  try {
    const data = await readJson(await fetch(`${apiConfig.baseURL}/admin/posts/${id}`, {
      headers: getAuthHeaders()
    }))
    if (requestId !== detailRequest) return
    detail.value = data
    activeId.value = id
  } catch (error) {
    if (requestId !== detailRequest) return
    detail.value = null
    showMessage(error.message || '读取笔记详情失败', 'error')
  } finally {
    if (requestId === detailRequest) detailLoading.value = false
  }
}

function selectItem(item, openMobile = false) {
  if (!item) return
  if (openMobile) mobileDetailOpen.value = true
  if (item.id === activeId.value) return
  activeId.value = item.id
  loadDetail(item.id)
}

function applyFilters() {
  pagination.page = 1
  loadList()
}

function clearFilters() {
  filters.diagnosis = ''
  filters.keyword = ''
  filters.user_display_id = ''
  applyFilters()
}

function changePage(offset) {
  const next = pagination.page + offset
  if (next < 1 || next > pagination.pages) return
  pagination.page = next
  loadList()
}

async function runAiAudit() {
  if (!detail.value || aiLoading.value) return
  aiLoading.value = true
  try {
    const data = await readJson(await fetch(`${apiConfig.baseURL}/admin/ai/audit`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ target_type: 1, target_id: detail.value.id })
    }))
    Object.assign(detail.value, {
      ai_verdict: data.verdict,
      ai_risk: data.risk,
      ai_confidence: data.confidence,
      ai_reason: data.reason,
      ai_evidence: data.evidence,
      ai_model: data.model,
      ai_reviewed_at: new Date().toISOString()
    })
    showMessage('AI 评估完成')
  } catch (error) {
    showMessage(error.message || 'AI 评估失败', 'error')
  } finally {
    aiLoading.value = false
  }
}

function confirmAction(type) {
  if (!detail.value) return
  confirmType.value = type
  confirmTitle.value = type === 'delete' ? '确认删除' : '确认拒绝'
  confirmMessage.value = type === 'delete'
    ? `确定删除笔记《${detail.value.title || detail.value.id}》吗？此操作不可撤销。`
    : `确定拒绝笔记《${detail.value.title || detail.value.id}》吗？命中的标题和正文会被替换为违规标记。`
  showConfirm.value = true
}

async function runAction(type) {
  if (!detail.value || acting.value) return
  const id = detail.value.id
  acting.value = true
  showConfirm.value = false
  try {
    const endpoint = type === 'delete'
      ? `${apiConfig.baseURL}/admin/posts/${id}`
      : `${apiConfig.baseURL}/admin/posts-audit/${id}/${type}`
    await readJson(await fetch(endpoint, {
      method: type === 'delete' ? 'DELETE' : 'PUT',
      headers: getAuthHeaders()
    }))

    showMessage(type === 'approve' ? '审核通过' : type === 'reject' ? '已拒绝' : '已删除')
    removeCurrent(id)
    emit('audit-processed')
  } catch (error) {
    showMessage(error.message || '操作失败', 'error')
  } finally {
    acting.value = false
  }
}

function removeCurrent(id) {
  const index = items.value.findIndex(item => item.id === id)
  if (index >= 0) items.value.splice(index, 1)
  pagination.total = Math.max(0, pagination.total - 1)

  if (items.value.length) {
    const next = items.value[Math.min(index, items.value.length - 1)]
    selectItem(next, mobileDetailOpen.value)
  } else if (pagination.page > 1) {
    pagination.page -= 1
    loadList()
  } else {
    detail.value = null
    activeId.value = null
    mobileDetailOpen.value = false
  }
}

onMounted(() => loadList())
</script>

<style scoped>
.post-audit {
  max-width: 1440px;
  margin: 0 auto;
  padding: 18px 22px 40px;
  color: var(--text-color-primary);
}

.audit-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.filter-control {
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--border-color-primary);
  border-radius: 8px;
  background: var(--bg-color-primary);
  color: var(--text-color-primary);
  font-size: 13px;
  outline: none;
}

.filter-control:focus {
  border-color: var(--primary-color);
}

.filter-control.keyword {
  width: 200px;
}

.filter-control.account {
  width: 150px;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.queue-count {
  font-size: 13px;
  color: var(--text-color-tertiary);
}

.audit-layout {
  display: grid;
  grid-template-columns: 340px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.queue-panel,
.detail-panel {
  background: var(--bg-color-primary);
  border: 1px solid var(--border-color-primary);
  border-radius: 14px;
  overflow: hidden;
}

.queue-panel {
  position: sticky;
  top: 16px;
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 150px);
}

.queue-list {
  overflow-y: auto;
  padding: 8px;
}

.queue-item {
  display: block;
  width: 100%;
  padding: 12px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.queue-item:hover {
  background: var(--bg-color-secondary);
}

.queue-item.has-warning {
  border-color: rgba(255, 77, 79, 0.35);
}

.queue-item.active {
  background: var(--bg-color-secondary);
}

.queue-item.active.has-warning {
  background: rgba(255, 77, 79, 0.16);
}

.queue-copy {
  min-width: 0;
}

.queue-title-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.queue-warning {
  flex: none;
  margin-top: 1px;
  color: #ff4d4f;
}

.queue-title {
  flex: 1;
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.45;
  font-weight: 600;
}

.queue-meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-color-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.queue-badges {
  display: flex;
  gap: 6px;
  margin-top: 5px;
}

.badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
}

.badge.muted {
  color: var(--text-color-tertiary);
  background: var(--bg-color-secondary);
}

.badge.report {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.badge.ai {
  color: var(--text-color-tertiary);
  background: var(--bg-color-secondary);
}

.badge.ai.violation {
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.badge.ai.clean {
  color: #1f9d55;
  background: rgba(31, 157, 85, 0.1);
}

.badge.ai.uncertain {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.queue-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid var(--border-color-primary);
  font-size: 12px;
  color: var(--text-color-tertiary);
}

.detail-panel {
  min-height: 420px;
  display: flex;
  flex-direction: column;
}

.detail-head {
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--border-color-primary);
}

.detail-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.detail-title-row h3 {
  margin: 0;
  font-size: 18px;
  line-height: 1.4;
}

.detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-color-tertiary);
}

.header-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.mobile-back {
  display: none;
  margin-bottom: 10px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-color-secondary);
  font-size: 13px;
  cursor: pointer;
}

.status-pill {
  flex: none;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--bg-color-secondary);
  color: var(--text-color-secondary);
}

.status-pill.published {
  color: #1f9d55;
  background: rgba(31, 157, 85, 0.1);
}

.status-pill.pending {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.status-pill.rejected {
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.detail-scroll {
  flex: 1;
  overflow-y: auto;
  max-height: calc(100vh - 310px);
  padding: 4px 20px 18px;
}

.detail-section {
  padding-top: 16px;
}

.section-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color-secondary);
}

.content-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.75;
  white-space: pre-wrap;
  word-break: break-word;
}

.diagnosis-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.violation-tag {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 12px;
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.violation-mark {
  padding: 0 2px;
  color: #d9001b;
  background: rgba(255, 77, 79, 0.12);
  border-radius: 3px;
  font-weight: inherit;
}

.tag-chip.is-hit {
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.diagnosis-ok {
  display: inline-block;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-color-tertiary);
  background: var(--bg-color-secondary);
}

.reason-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.report-tag {
  display: inline-block;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 12px;
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.report-note {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-color-secondary);
  white-space: pre-wrap;
}

.image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
}

.audit-image {
  display: block;
  width: 100%;
  height: 150px;
  border-radius: 10px;
  object-fit: cover;
  cursor: zoom-in;
  background: var(--bg-color-secondary);
}

.audit-video {
  display: block;
  width: 100%;
  max-height: 360px;
  border-radius: 10px;
  background: #000;
}

.tag-chip {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-color-secondary);
  background: var(--bg-color-secondary);
}

.detail-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border-color-primary);
  background: var(--bg-color-primary);
}

.empty-state {
  padding: 48px 20px;
  text-align: center;
  color: var(--text-color-tertiary);
  font-size: 13px;
}

.image-preview {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay-bg);
  cursor: zoom-out;
}

.image-preview img {
  max-width: 88vw;
  max-height: 88vh;
  border-radius: 10px;
  object-fit: contain;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border: none;
  border-radius: 8px;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s ease, opacity 0.15s ease;
}

.btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.btn-sm {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
}

.btn-secondary {
  color: var(--text-color-primary);
  background: var(--bg-color-secondary);
}

.btn-secondary:hover:not(:disabled) {
  background: var(--bg-color-tertiary);
}

.btn-outline {
  color: var(--text-color-secondary);
  background: transparent;
  border: 1px solid var(--border-color-primary);
}

.btn-outline:hover:not(:disabled) {
  background: var(--bg-color-secondary);
}

.btn-success {
  color: #fff;
  background: #1f9d55;
}

.btn-success:hover:not(:disabled) {
  background: #188047;
}

.btn-danger {
  color: #fff;
  background: var(--primary-color);
}

.btn-danger:hover:not(:disabled) {
  background: var(--primary-color-dark);
}

@media (max-width: 900px) {
  .post-audit {
    padding: 10px 10px 16px;
  }

  .audit-toolbar {
    gap: 10px;
    margin-bottom: 10px;
  }

  .filters {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    width: 100%;
  }

  .filter-control,
  .filter-control.keyword,
  .filter-control.account {
    width: 100%;
    height: 38px;
  }

  .filter-control.keyword {
    grid-column: 1 / -1;
  }

  .filters .btn {
    width: 100%;
    height: 38px;
  }

  .toolbar-actions {
    width: 100%;
    justify-content: space-between;
  }

  .audit-layout {
    display: block;
  }

  .queue-panel {
    position: static;
    max-height: none;
  }

  .queue-list {
    max-height: none;
    padding: 6px;
  }

  .queue-item {
    padding: 14px 10px;
  }

  .detail-panel {
    display: none;
    min-height: calc(100vh - 96px);
  }

  .post-audit.mobile-detail-open .queue-panel {
    display: none;
  }

  .post-audit.mobile-detail-open .detail-panel {
    display: flex;
  }

  .mobile-back {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
  }

  .detail-head {
    padding: 14px 14px 12px;
  }

  .detail-title-row h3 {
    font-size: 17px;
  }

  .detail-scroll {
    max-height: none;
    padding: 0 14px 16px;
  }

  .image-grid {
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
  }

  .audit-image {
    height: 120px;
  }

  .detail-actions {
    position: sticky;
    bottom: 0;
    z-index: 5;
    gap: 6px;
    padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
    box-shadow: 0 -6px 16px var(--shadow-color);
  }

  .detail-actions .btn {
    flex: 1;
    height: 44px;
    padding: 0 8px;
    font-size: 13px;
  }
}
</style>
