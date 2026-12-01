import { ref } from 'vue'
import { apiConfig } from '@/config/api'
import { formatTime } from '@/utils/timeFormat'
import { getDefaultAvatar } from '@/utils/imageUtils'
import { useCommentStore } from '@/stores/comment'
import { useCommentLikeStore } from '@/stores/commentLike'

/**
 * 审核后台打开前台 DetailCard 的只读预览。
 * 待审内容不在前台评论接口的可见范围内，先把目标评论注入 store 再渲染。
 */
export function useAdminContentPreview() {
  const commentStore = useCommentStore()
  const commentLikeStore = useCommentLikeStore()

  const showPreview = ref(false)
  const previewItem = ref(null)
  const previewCommentId = ref(null)
  const previewHighlightWords = ref([])
  const previewClickPosition = ref({ x: 0, y: 0 })

  const getAuthHeaders = () => {
    const headers = { 'Content-Type': 'application/json' }
    const token = localStorage.getItem('admin_token')
    if (token) headers.Authorization = `Bearer ${token}`
    return headers
  }

  const fetchJson = async (url) => {
    const response = await fetch(url, { headers: getAuthHeaders() })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data.code !== 200) {
      throw new Error(data.message || `请求失败（${response.status}）`)
    }
    return data.data
  }

  const fetchCommentRow = async (id) => {
    const data = await fetchJson(`${apiConfig.baseURL}/admin/comments?id=${id}`)
    return data?.data?.[0] || null
  }

  const toCommentData = (row, isReply = false, parentRow = null) => ({
    id: row.id,
    user_id: row.user_display_id || row.user_id,
    user_auto_id: row.user_auto_id || row.user_id,
    username: row.nickname || '匿名用户',
    avatar: row.user_avatar || getDefaultAvatar(row.user_display_id || row.user_id),
    verified: row.verified || 0,
    content: row.content,
    time: formatTime(row.created_at),
    location: row.user_location,
    likeCount: row.like_count || 0,
    isLiked: false,
    pinned: row.is_pinned == 1,
    status: row.status,
    parent_id: row.parent_id,
    replyTo: isReply ? (parentRow?.nickname || '未知用户') : undefined,
    replies: [],
    reply_count: isReply ? 0 : 1,
    isReply
  })

  const openPreview = async (postId, options = {}) => {
    if (!postId) throw new Error('缺少所属笔记')

    const post = await fetchJson(`${apiConfig.baseURL}/admin/posts/${postId}`)
    const commentId = options.commentId || null

    let injectedComments = []
    if (commentId) {
      const target = options.comment || await fetchCommentRow(commentId)
      if (!target) throw new Error('评论不存在')

      let rootRow = null
      let parentRow = null
      if (target.parent_id) {
        parentRow = await fetchCommentRow(target.parent_id)
        rootRow = parentRow
        let guard = 0
        while (rootRow && rootRow.parent_id && guard < 5) {
          const upperRow = await fetchCommentRow(rootRow.parent_id)
          if (!upperRow) break
          rootRow = upperRow
          guard++
        }
      }

      injectedComments = rootRow
        ? [{ ...toCommentData(rootRow), replies: [toCommentData(target, true, parentRow)] }]
        : [toCommentData(target)]
    }

    if (commentId) {
      commentStore.updateComments(post.id, {
        comments: injectedComments,
        loading: false,
        loaded: true,
        total: post.comment_count || 0,
        hasMore: false,
        currentPage: 1
      })
      commentLikeStore.initCommentsLikeStates(injectedComments)
    }

    previewClickPosition.value = {
      x: options.event?.clientX || 0,
      y: options.event?.clientY || 0
    }
    previewItem.value = post
    previewCommentId.value = commentId
    previewHighlightWords.value = options.highlightWords || []
    showPreview.value = true
  }

  const closePreview = () => {
    showPreview.value = false
    previewItem.value = null
    previewCommentId.value = null
    previewHighlightWords.value = []
  }

  return {
    showPreview,
    previewItem,
    previewCommentId,
    previewHighlightWords,
    previewClickPosition,
    openPreview,
    closePreview
  }
}
