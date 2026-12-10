<template>
  <div class="report-audit" :class="{ 'mobile-detail-open': mobileDetailOpen }">
    <div class="audit-toolbar">
      <div class="filters">
        <select v-model="filters.status" class="filter-control" @change="applyFilters">
          <option value="">全部状态</option>
          <option value="0">待处理</option>
          <option value="1">确认违规</option>
          <option value="2">确认不违规</option>
        </select>
        <select v-model="filters.target_type" class="filter-control" @change="applyFilters">
          <option value="">全部类型</option>
          <option value="1">笔记</option>
          <option value="2">评论</option>
        </select>
        <button class="btn btn-outline" @click="applyFilters">筛选</button>
        <button class="btn btn-outline" @click="clearFilters">清空</button>
      </div>
      <div class="toolbar-actions">
        <span class="queue-count">{{ filters.status === '0' ? '待处理' : '工单' }} {{ pagination.total }}</span>
        <button class="btn btn-secondary" :disabled="loading" @click="loadList()">
          <SvgIcon name="reload" width="15" height="15" color="currentColor" />
          刷新
        </button>
      </div>
    </div>

    <div class="audit-layout">
      <section class="queue-panel">
        <div v-if="loading && !items.length" class="empty-state">正在读取举报...</div>
        <div v-else-if="!items.length" class="empty-state">
          <strong>没有举报工单</strong>
        </div>
        <div v-else class="queue-list">
          <button v-for="item in items" :key="item.id" class="queue-item"
            :class="{ active: item.id === activeId }" @click="selectItem(item, true)">
            <div class="queue-copy">
              <div class="queue-title">{{ queueTitle(item) }}</div>
              <div class="queue-tags">
                <span class="type-tag">{{ targetTypeLabel(item.target_type) }}</span>
                <span class="reason-tag">{{ item.reason || '未填写理由' }}</span>
                <span v-if="item.status !== 0" class="status-tag" :class="statusClass(item.status)">
                  {{ statusLabel(item.status) }}
                </span>
                <span v-if="item.ai_status === 1" class="ai-queue-tag">AI 评估中</span>
                <span v-else-if="item.ai_verdict" class="ai-queue-tag" :class="aiVerdictClass(item.ai_verdict)">
                  {{ aiVerdictLabel(item.ai_verdict) }}
                </span>
                <span v-else-if="item.ai_status === 3" class="ai-queue-tag failed">AI 评估失败</span>
              </div>
              <div class="queue-meta">{{ item.reporter_nickname || '匿名用户' }} · {{ formatTime(item.created_at) }}</div>
            </div>
          </button>
        </div>
        <div v-if="pagination.totalPages > 1" class="queue-pager">
          <button class="btn btn-outline btn-sm" :disabled="pagination.page <= 1 || loading" @click="changePage(-1)">上一页</button>
          <span>{{ pagination.page }} / {{ pagination.totalPages }}</span>
          <button class="btn btn-outline btn-sm" :disabled="pagination.page >= pagination.totalPages || loading"
            @click="changePage(1)">下一页</button>
        </div>
      </section>

      <section class="detail-panel">
        <div v-if="detailLoading" class="empty-state">正在读取举报详情...</div>
        <div v-else-if="!detail" class="empty-state">
          <strong>选择左侧工单查看详情</strong>
        </div>
        <template v-else>
          <header class="detail-head">
            <button class="mobile-back" @click="mobileDetailOpen = false">← 返回队列</button>
            <div class="detail-title-row">
              <h3>工单 #{{ detail.report.id }}</h3>
              <span class="status-pill" :class="statusClass(detail.report.status)">{{ statusLabel(detail.report.status) }}</span>
            </div>
            <div class="detail-meta">
              <span>{{ detail.report.reporter_nickname || '匿名用户' }}</span>
              <span>{{ targetTypeLabel(detail.report.target_type) }} #{{ detail.report.target_id }}</span>
              <span>{{ formatTime(detail.report.created_at) }}</span>
            </div>
          </header>

          <div class="detail-scroll">
            <section class="detail-section">
              <div class="section-title">举报理由</div>
              <div class="reason-row">
                <span class="reason-tag large">{{ detail.report.reason || '未填写理由' }}</span>
              </div>
              <p v-if="detail.report.detail" class="report-detail">{{ detail.report.detail }}</p>
            </section>

            <section v-if="detail.report.status !== 0" class="detail-section">
              <div class="section-title">处理结果</div>
              <div class="handle-box">
                <span class="status-tag" :class="statusClass(detail.report.status)">{{ statusLabel(detail.report.status) }}</span>
                <span>{{ formatTime(detail.report.handled_at) }}</span>
                <p v-if="detail.report.handle_note">{{ detail.report.handle_note }}</p>
              </div>
            </section>

            <AiAuditResult v-if="detail.report.ai_verdict || aiLoading" :verdict="detail.report.ai_verdict"
              :confidence="detail.report.ai_confidence" :reason="detail.report.ai_reason" :loading="aiLoading" />

            <section class="detail-section">
              <div class="section-title">被举报内容</div>
              <template v-if="detail.target">
                <div v-if="detail.report.target_type === 1" class="target-content">
                  <h4>{{ detail.target.title || '无标题' }}</h4>
                  <div class="target-meta">
                    <span>{{ detail.target.nickname || '匿名用户' }}</span>
                    <span v-if="detail.target.category">{{ detail.target.category }}</span>
                    <span>{{ targetStatusLabel(detail.target.status) }}</span>
                  </div>
                  <p class="content-text">{{ toPlainText(detail.target.content) || '（空）' }}</p>
                  <div v-if="detail.target.images && detail.target.images.length" class="image-grid">
                    <img v-for="(image, index) in detail.target.images" :key="index" :src="image" alt=""
                      class="audit-image" />
                  </div>
                  <button class="link-btn" @click="openReportPreview(detail.report, $event)">查看笔记详情</button>
                </div>
                <div v-else class="target-content">
                  <div class="comment-quote">{{ toPlainText(detail.target.content) || '（空）' }}</div>
                  <div class="target-meta">
                    <span>{{ detail.target.nickname || '匿名用户' }}</span>
                    <span>{{ commentStatusLabel(detail.target.status) }}</span>
                  </div>
                  <div v-if="detail.target.post_title" class="post-box clickable" title="打开笔记预览"                    @click="openReportPreview(detail.report, $event)">
                    <div class="post-copy">
                      <strong>{{ detail.target.post_title }}</strong>
                      <span>点击查看笔记详情</span>
                    </div>
                  </div>
                </div>
              </template>
              <span v-else class="muted-text">被举报内容已不存在</span>
            </section>
          </div>

          <footer class="detail-actions">
            <button class="btn btn-outline" :disabled="processing || aiLoading" @click="runAiAudit">
              <SvgIcon name="magic" width="15" height="15" color="currentColor" />
              {{ aiLoading ? 'AI 复核中...' : 'AI 复核' }}
            </button>
            <button class="btn btn-outline" :disabled="processing" @click="jumpToTarget(detail.report)">
              查看原内容
            </button>
            <template v-if="detail.report.status === 0">
              <button class="btn btn-danger" :disabled="processing" @click="confirmAction('violation')">确认违规</button>
              <button class="btn btn-success" :disabled="processing" @click="confirmAction('clean')">确认不违规</button>
            </template>
          </footer>
        </template>
      </section>
    </div>

    <div v-if="showProcessModal" class="process-overlay" @click.self="closeProcessModal">
      <div class="process-modal">
        <div class="process-header">
          <h3>{{ processTitle }}</h3>
          <button class="process-close" aria-label="关闭" @click="closeProcessModal">
            <SvgIcon name="close" width="20" height="20" />
          </button>
        </div>
        <div class="process-body">
          <p class="process-message">{{ processMessage }}</p>
          <textarea v-model="processNote" class="process-note" maxlength="255" rows="3"
            placeholder="处理备注（选填）"></textarea>
          <span class="process-count">{{ processNote.length }}/255</span>
        </div>
        <div class="process-actions">
          <button class="btn btn-outline" @click="closeProcessModal">取消</button>
          <button class="btn" :class="pendingVerdict === 'violation' ? 'btn-danger' : 'btn-success'"
            :disabled="processing" @click="handleConfirmProcess">
            {{ processing ? '处理中...' : confirmText }}
          </button>
        </div>
      </div>
    </div>

    <DetailCard v-if="showPreview" :item="previewItem" :click-position="previewClickPosition" :page-mode="false"
      :disable-auto-fetch="true" :target-comment-id="previewCommentId" :highlight-words="previewHighlightWords"
      readonly @close="closePreview" />

    <MessageToast v-if="showToast" :message="toastMessage" :type="toastType" @close="showToast = false" />
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import SvgIcon from '@/components/SvgIcon.vue'
import DetailCard from '@/components/DetailCard.vue'
import AiAuditResult from './components/AiAuditResult.vue'
import MessageToast from '@/components/MessageToast.vue'
import { apiConfig } from '@/config/api'
import { adminApi } from '@/api'
import { formatTime } from '@/utils/timeFormat'
import { toPlainText } from '@/utils/auditHighlight'
import { useAdminContentPreview } from './composables/useAdminContentPreview'

const emit = defineEmits(['report-processed'])

const {
  showPreview,
  previewItem,
  previewCommentId,
  previewHighlightWords,
  previewClickPosition,
  openPreview,
  closePreview
} = useAdminContentPreview()

const items = ref([])
const pagination = reactive({ page: 1, limit: 20, total: 0, totalPages: 0 })
const filters = reactive({ status: '0', target_type: '' })

const loading = ref(false)
const detailLoading = ref(false)
const processing = ref(false)
const aiLoading = ref(false)
const activeId = ref(null)
const detail = ref(null)
const mobileDetailOpen = ref(false)
let detailRequest = 0

const showToast = ref(false)
const toastMessage = ref('')
const toastType = ref('success')

const showProcessModal = ref(false)
const pendingVerdict = ref('')
const processNote = ref('')
const processTitle = ref('')
const processMessage = ref('')

const confirmText = computed(() => pendingVerdict.value === 'violation' ? '确认违规' : '确认不违规')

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

const targetTypeLabel = (type) => (Number(type) === 2 ? '评论' : '笔记')
const statusLabel = (status) => ({ 0: '待处理', 1: '确认违规', 2: '确认不违规' }[Number(status)] || '未知')
const statusClass = (status) => ({ 0: 'pending', 1: 'violated', 2: 'clean' }[Number(status)] || '')
const aiVerdictLabel = (verdict) => ({
  violation: 'AI 支持举报',
  clean: 'AI 不支持举报',
  uncertain: 'AI 存疑'
}[verdict] || 'AI 未评估')
const aiVerdictClass = (verdict) => verdict || ''
const targetStatusLabel = (status) => ({ 0: '已发布', 1: '草稿', 2: '待审核', 3: '未过审' }[Number(status)] || '未知')
const commentStatusLabel = (status) => ({ 0: '待审核', 1: '已发布', 2: '已拒绝' }[Number(status)] || '未知')
const queueTitle = (item) => Number(item.target_type) === 2
  ? (item.target_summary || `评论 #${item.target_id}`)
  : (item.target_title || item.target_summary || `工单 #${item.id}`)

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
    const data = await readJson(await fetch(`${apiConfig.baseURL}/admin/reports?${params}`, {
      headers: getAuthHeaders()
    }))
    items.value = data.data || []
    Object.assign(pagination, data.pagination || { total: 0, totalPages: 0 })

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
    showMessage(error.message || '读取举报列表失败', 'error')
  } finally {
    loading.value = false
  }
}

async function loadDetail(id) {
  const requestId = ++detailRequest
  detailLoading.value = true
  try {
    const data = await readJson(await fetch(`${apiConfig.baseURL}/admin/reports/${id}`, {
      headers: getAuthHeaders()
    }))
    if (requestId !== detailRequest) return
    detail.value = data
    activeId.value = id
  } catch (error) {
    if (requestId !== detailRequest) return
    detail.value = null
    showMessage(error.message || '读取举报详情失败', 'error')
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
  filters.status = ''
  filters.target_type = ''
  applyFilters()
}

function changePage(offset) {
  const next = pagination.page + offset
  if (next < 1 || next > pagination.totalPages) return
  pagination.page = next
  loadList()
}

async function runAiAudit() {
  if (!detail.value || aiLoading.value) return
  const report = detail.value.report
  aiLoading.value = true
  try {
    const data = await readJson(await fetch(`${apiConfig.baseURL}/admin/ai/audit`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({
        target_type: report.target_type,
        target_id: report.target_id,
        report_id: report.id
      })
    }))
    Object.assign(report, {
      ai_verdict: data.verdict,
      ai_risk: data.risk,
      ai_confidence: data.confidence,
      ai_reason: data.reason,
      ai_evidence: data.evidence,
      ai_model: data.model,
      ai_reviewed_at: new Date().toISOString(),
      ai_status: 2
    })
    const item = items.value.find(entry => entry.id === report.id)
    if (item) Object.assign(item, report)
    showMessage('AI 复核完成')
  } catch (error) {
    showMessage(error.message || 'AI 复核失败', 'error')
  } finally {
    aiLoading.value = false
  }
}

function jumpToTarget(report) {
  if (!report) return
  const isComment = Number(report.target_type) === 2
  const postId = isComment ? (report.target_post_id || detail.value?.target?.post_id) : report.target_id
  if (!postId) return
  const url = isComment
    ? `${window.location.origin}/post?id=${postId}&targetCommentId=${report.target_id}`
    : `${window.location.origin}/post?id=${postId}`
  window.open(url, '_blank')
}

function openReportPreview(report, event) {
  if (!report || !detail.value?.target) return
  const target = detail.value.target
  const open = Number(report.target_type) === 2
    ? openPreview(target.post_id, { commentId: target.id, event })
    : openPreview(target.id, { event })
  open.catch(error => showMessage(error.message || '打开笔记预览失败', 'error'))
}

function confirmAction(verdict) {
  if (!detail.value || detail.value.report.status !== 0) return
  pendingVerdict.value = verdict
  processNote.value = ''
  const label = targetTypeLabel(detail.value.report.target_type)
  processTitle.value = verdict === 'violation' ? '确认违规' : '确认不违规'
  processMessage.value = verdict === 'violation'
    ? `确认该${label}违规？确认后会转入待审核队列，由审核页二次确认后下架。`
    : `确认该${label}不违规并结单？`
  showProcessModal.value = true
}

function closeProcessModal() {
  if (processing.value) return
  showProcessModal.value = false
  pendingVerdict.value = ''
  processNote.value = ''
}

async function handleConfirmProcess() {
  if (!detail.value || processing.value) return
  const id = detail.value.report.id
  processing.value = true
  try {
    const res = await adminApi.processReport(id, {
      verdict: pendingVerdict.value,
      note: processNote.value
    })
    if (!res.success) throw new Error(res.message || '操作失败')
    showMessage(res.message || (pendingVerdict.value === 'violation' ? '已确认违规' : '已确认不违规'))
    showProcessModal.value = false
    removeCurrent(id)
    emit('report-processed')
  } catch (error) {
    showMessage(error.message || '操作失败', 'error')
  } finally {
    processing.value = false
  }
}

function removeCurrent(id) {
  const index = items.value.findIndex(item => item.id === id)
  if (index >= 0) items.value.splice(index, 1)
  pagination.total = Math.max(0, pagination.total - 1)
  if (items.value.length) {
    selectItem(items.value[Math.min(index, items.value.length - 1)], mobileDetailOpen.value)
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
.report-audit {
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
  grid-template-columns: 330px minmax(0, 1fr);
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
  transition: background 0.15s ease;
}

.queue-item:hover,
.queue-item.active {
  background: var(--bg-color-secondary);
}

.queue-copy {
  min-width: 0;
}

.queue-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.45;
  font-weight: 600;
}

.queue-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 6px;
}

.type-tag,
.reason-tag,
.status-tag {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
}

.type-tag {
  color: var(--text-color-secondary);
  background: var(--bg-color-secondary);
}

.reason-tag {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.reason-tag.large {
  padding: 3px 10px;
  font-size: 12px;
}

.status-tag.pending {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.status-tag.violated {
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.status-tag.clean {
  color: #1f9d55;
  background: rgba(31, 157, 85, 0.1);
}

.ai-queue-tag {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--text-color-tertiary);
  background: var(--bg-color-secondary);
}

.ai-queue-tag.violation {
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.ai-queue-tag.clean {
  color: #1f9d55;
  background: rgba(31, 157, 85, 0.1);
}

.ai-queue-tag.uncertain {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.ai-queue-tag.failed {
  color: var(--text-color-tertiary);
}

.queue-meta {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-color-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.status-pill {
  flex: none;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--bg-color-secondary);
  color: var(--text-color-secondary);
}

.status-pill.pending {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.status-pill.violated {
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.status-pill.clean {
  color: #1f9d55;
  background: rgba(31, 157, 85, 0.1);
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

.reason-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.report-detail {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-color-secondary);
  white-space: pre-wrap;
}

.handle-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-color-tertiary);
}

.handle-box p {
  flex-basis: 100%;
  margin: 4px 0 0;
  color: var(--text-color-secondary);
  white-space: pre-wrap;
}

.target-content h4 {
  margin: 0 0 6px;
  font-size: 15px;
}

.target-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-color-tertiary);
}

.content-text,
.comment-quote {
  margin: 0;
  font-size: 14px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}

.comment-quote {
  padding: 12px;
  border-radius: 10px;
  background: var(--bg-color-secondary);
}

.link-btn {
  margin-top: 10px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--primary-color);
  font-size: 13px;
  cursor: pointer;
}

.post-box {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-color-primary);
  border-radius: 10px;
}

.post-box.clickable {
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.post-box.clickable:hover {
  background: var(--bg-color-secondary);
  border-color: var(--primary-color);
}

.post-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-color-tertiary);
}

.post-copy strong {
  overflow: hidden;
  color: var(--text-color-primary);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.audit-image {
  display: block;
  width: 100%;
  height: 130px;
  border-radius: 8px;
  object-fit: cover;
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

.muted-text {
  font-size: 12px;
  color: var(--text-color-tertiary);
}

.process-overlay {
  position: fixed;
  inset: 0;
  background: var(--overlay-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.process-modal {
  background: var(--bg-color-primary);
  border-radius: 12px;
  width: 420px;
  max-width: 92vw;
  max-height: 90vh;
  overflow: hidden;
  border: 1px solid var(--border-color-primary);
  display: flex;
  flex-direction: column;
}

.process-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color-primary);
}

.process-header h3 {
  margin: 0;
  font-size: 16px;
}

.process-close {
  background: none;
  border: none;
  color: var(--text-color-secondary);
  cursor: pointer;
  padding: 4px;
}

.process-body {
  padding: 16px 20px;
}

.process-message {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-color-secondary);
}

.process-note {
  width: 100%;
  box-sizing: border-box;
  padding: 10px;
  border: 1px solid var(--border-color-primary);
  border-radius: 8px;
  background: var(--bg-color-secondary);
  color: var(--text-color-primary);
  font-size: 13px;
  resize: vertical;
  outline: none;
}

.process-count {
  display: block;
  margin-top: 4px;
  text-align: right;
  font-size: 11px;
  color: var(--text-color-tertiary);
}

.process-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border-color-primary);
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

.btn-danger {
  color: #fff;
  background: var(--primary-color);
}

@media (max-width: 900px) {
  .report-audit {
    padding: 10px 10px 16px;
  }

  .filters {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    width: 100%;
  }

  .filter-control {
    width: 100%;
    height: 38px;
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

  .report-audit.mobile-detail-open .queue-panel {
    display: none;
  }

  .report-audit.mobile-detail-open .detail-panel {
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
