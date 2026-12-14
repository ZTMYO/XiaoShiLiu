<template>
  <div class="verification-audit" :class="{ 'mobile-detail-open': mobileDetailOpen }">
    <div class="audit-toolbar">
      <div class="filters">
        <select v-model="filters.type" class="filter-control" @change="applyFilters">
          <option value="">全部类型</option>
          <option value="1">官方认证</option>
          <option value="2">个人认证</option>
        </select>
        <input v-model.trim="filters.user_display_id" class="filter-control account" placeholder="小石榴号"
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
          <strong>没有待审核认证</strong>
        </div>
        <div v-else class="queue-list">
          <button v-for="item in items" :key="item.id" class="queue-item"
            :class="{ active: item.id === activeId }" @click="selectItem(item, true)">
            <div class="queue-copy">
              <div class="queue-title">{{ item.nickname || '未知用户' }} · {{ typeText(item.type) }}</div>
              <div class="queue-meta">{{ item.user_display_id || '-' }} · {{ formatTime(item.created_at) }}</div>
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
        <div v-if="detailLoading" class="empty-state">正在读取认证申请...</div>
        <div v-else-if="!detail" class="empty-state">
          <strong>选择左侧认证申请查看详情</strong>
        </div>
        <template v-else>
          <header class="detail-head">
            <button class="mobile-back" @click="mobileDetailOpen = false">← 返回队列</button>
            <div class="detail-title-row">
              <h3>{{ detail.nickname || '未知用户' }} 的{{ typeText(detail.type) }}申请</h3>
              <span class="status-pill pending">待审核</span>
            </div>
            <div class="detail-meta">
              <span>小石榴号 {{ detail.user_display_id || '-' }}</span>
              <span>用户ID {{ detail.user_id }}</span>
              <span>{{ formatTime(detail.created_at) }}</span>
            </div>
          </header>

          <div class="detail-scroll">
            <section class="detail-section">
              <div class="section-title">认证类型</div>
              <span class="type-pill">
                <SvgIcon :name="typeIcon(detail.type)" width="14" height="14" color="currentColor" />
                {{ typeText(detail.type) }}
              </span>
            </section>

            <section class="detail-section">
              <div class="section-title">认证资料</div>
              <div v-if="infoRows.length" class="info-list">
                <div v-for="row in infoRows" :key="row.label" class="info-row">
                  <span class="info-label">{{ row.label }}</span>
                  <span class="info-value">{{ row.value }}</span>
                </div>
              </div>
              <span v-else class="muted-text">未填写认证资料</span>
            </section>

            <section v-if="detail.description" class="detail-section">
              <div class="section-title">认证理由</div>
              <p class="content-text">{{ detail.description }}</p>
            </section>
          </div>

          <footer class="detail-actions">
            <button class="btn btn-success" :disabled="acting" @click="runAction('approve')">
              <SvgIcon name="passed" width="15" height="15" color="currentColor" />
              审核通过
            </button>
            <button class="btn btn-danger" :disabled="acting" @click="confirmAction('reject')">
              <SvgIcon name="close" width="15" height="15" color="currentColor" />
              拒绝申请
            </button>
            <button class="btn btn-outline" :disabled="acting" @click="confirmAction('delete')">
              <SvgIcon name="delete" width="15" height="15" color="currentColor" />
              删除
            </button>
          </footer>
        </template>
      </section>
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
import MessageToast from '@/components/MessageToast.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { apiConfig } from '@/config/api'
import { formatTime } from '@/utils/timeFormat'

defineEmits(['closeFilter'])

const items = ref([])
const pagination = reactive({ page: 1, limit: 20, total: 0, pages: 0 })
const filters = reactive({ type: '', user_display_id: '' })

const loading = ref(false)
const detailLoading = ref(false)
const acting = ref(false)
const activeId = ref(null)
const detail = ref(null)
const mobileDetailOpen = ref(false)
let detailRequest = 0

const showToast = ref(false)
const toastMessage = ref('')
const toastType = ref('success')
const showConfirm = ref(false)
const confirmType = ref('')
const confirmTitle = ref('')
const confirmMessage = ref('')

const typeText = (type) => ({ 1: '官方认证', 2: '个人认证' }[Number(type)] || '认证')
const typeIcon = (type) => ({ 1: 'overified', 2: 'pverified' }[Number(type)] || 'verified')

const infoRows = computed(() => {
  const item = detail.value
  if (!item) return []
  const rows = []
  const add = (label, value) => {
    if (value === undefined || value === null) return
    if (typeof value === 'string' && value.trim() === '') return
    rows.push({ label, value })
  }
  if (Number(item.type) === 1) {
    add('机构/企业名称', item.real_name)
    add('统一社会信用代码', item.id_card)
    add('联系人姓名', item.contact_name)
    add('联系电话', item.contact_phone)
  } else {
    add('真实姓名', item.real_name)
    add('身份证号', item.id_card)
    add('职业/身份', item.title)
  }
  return rows
})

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

async function loadList(showLoading = true) {
  if (showLoading) loading.value = true
  try {
    const params = new URLSearchParams({
      page: String(pagination.page),
      limit: String(pagination.limit),
      status: '0'
    })
    for (const [key, value] of Object.entries(filters)) {
      if (value !== '') params.set(key, value)
    }
    const result = await readJson(await fetch(`${apiConfig.baseURL}/admin/verification-audit?${params}`, {
      headers: getAuthHeaders()
    }))
    items.value = result.data || []
    const total = Number(result.total) || 0
    pagination.total = total
    pagination.pages = Math.ceil(total / pagination.limit)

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
    showMessage(error.message || '读取认证审核队列失败', 'error')
  } finally {
    loading.value = false
  }
}

async function loadDetail(id) {
  const requestId = ++detailRequest
  detailLoading.value = true
  try {
    const data = await readJson(await fetch(`${apiConfig.baseURL}/admin/verification-audit/${id}`, {
      headers: getAuthHeaders()
    }))
    if (requestId !== detailRequest) return
    detail.value = data
    activeId.value = id
  } catch (error) {
    if (requestId !== detailRequest) return
    detail.value = null
    showMessage(error.message || '读取认证申请详情失败', 'error')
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
  filters.type = ''
  filters.user_display_id = ''
  applyFilters()
}

function changePage(offset) {
  const next = pagination.page + offset
  if (next < 1 || next > pagination.pages) return
  pagination.page = next
  loadList()
}

function confirmAction(type) {
  if (!detail.value) return
  confirmType.value = type
  confirmTitle.value = type === 'delete' ? '确认删除' : '确认拒绝'
  confirmMessage.value = type === 'delete'
    ? `确定删除用户《${detail.value.nickname || detail.value.user_display_id}》的认证申请吗？此操作不可撤销。`
    : `确定拒绝用户《${detail.value.nickname || detail.value.user_display_id}》的认证申请吗？`
  showConfirm.value = true
}

async function runAction(type) {
  if (!detail.value || acting.value) return
  const id = detail.value.id
  acting.value = true
  showConfirm.value = false
  try {
    const endpoint = type === 'delete'
      ? `${apiConfig.baseURL}/admin/verification-audit/${id}`
      : `${apiConfig.baseURL}/admin/verification-audit/${id}/${type}`
    await readJson(await fetch(endpoint, {
      method: type === 'delete' ? 'DELETE' : 'PUT',
      headers: getAuthHeaders()
    }))

    showMessage(type === 'approve' ? '审核通过' : type === 'reject' ? '已拒绝' : '已删除')
    removeCurrent(id)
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
.verification-audit {
  max-width: 1360px;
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
  grid-template-columns: 320px minmax(0, 1fr);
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

.queue-item.active {
  background: var(--bg-color-secondary);
}

.queue-copy {
  min-width: 0;
}

.queue-title {
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.45;
}

.queue-meta {
  margin-top: 4px;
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
  min-height: 380px;
  display: flex;
  flex-direction: column;
}

.detail-head {
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--border-color-primary);
}

.detail-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.detail-title-row h3 {
  margin: 0;
  font-size: 18px;
}

.detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-color-tertiary);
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
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.detail-scroll {
  flex: 1;
  overflow-y: auto;
  max-height: calc(100vh - 300px);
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

.type-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--primary-color);
  background: var(--bg-color-secondary);
}

.info-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.info-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  font-size: 13px;
  line-height: 1.6;
}

.info-label {
  flex: none;
  width: 150px;
  color: var(--text-color-tertiary);
}

.info-value {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}

.content-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.75;
  white-space: pre-wrap;
  word-break: break-word;
}

.muted-text {
  font-size: 12px;
  color: var(--text-color-tertiary);
}

.detail-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border-color-primary);
}

.empty-state {
  padding: 48px 20px;
  text-align: center;
  color: var(--text-color-tertiary);
  font-size: 13px;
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
  .verification-audit {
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
  .filter-control.account {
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

  .verification-audit.mobile-detail-open .queue-panel {
    display: none;
  }

  .verification-audit.mobile-detail-open .detail-panel {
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

  .info-row {
    flex-direction: column;
    gap: 2px;
  }

  .info-label {
    width: auto;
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
