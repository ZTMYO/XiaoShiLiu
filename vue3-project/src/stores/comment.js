import { defineStore } from 'pinia'
import { ref } from 'vue'
import { commentApi } from '@/api/index.js'
import { formatTime } from '@/utils/timeFormat'
import { getDefaultAvatar } from '@/utils/imageUtils'

export const useCommentStore = defineStore('comment', () => {
    // 存储笔记的评论数据 { postId: { comments: Array, loading: boolean, loaded: boolean, hasMore: boolean, currentPage: number } }
    const postComments = ref(new Map())
    // 正在进行的回复请求，按评论 ID 复用，避免同一评论重复请求
    const pendingReplies = new Map()

    // 将后端回复数据转换为前端结构（后端已返回被回复者昵称 reply_to_nickname）
    const mapReply = (reply) => ({
        id: reply.id,
        user_id: reply.user_display_id || reply.user_id, // 小石榴号（用于导航）
        user_auto_id: reply.user_auto_id || reply.user_id, // 用户自增ID（用于权限判断）
        username: reply.nickname || '匿名用户',
        avatar: reply.user_avatar || getDefaultAvatar(reply.user_display_id || reply.user_id),
        verified: reply.verified || 0, // 认证状态
        verified_title: reply.verified_title || '', // 认证称号
        content: reply.content,
        time: formatTime(reply.created_at),
        location: reply.user_location || reply.location,
        likeCount: reply.like_count || 0,
        isLiked: reply.liked || false,
        pinned: reply.is_pinned == 1,
        status: reply.status,
        parent_id: reply.parent_id,
        root_id: reply.root_id,
        created_at: reply.created_at, // 保留原始时间，分页合并后按时间排序
        images: reply.images || [], // 评论图片
        replyTo: reply.reply_to_nickname || '未知用户', // 被回复者昵称
        replies: [], // 扁平化结构，回复不再嵌套
        isReply: true // 标记为回复
    })

    // 获取笔记评论
    const fetchComments = async (postId, params = {}) => {
        let { page = 1, limit = 5, loadMore = false, sort = 'desc', silentLoad = false } = params
        // 如果已经在加载中，则不重复请求
        if (postComments.value.get(postId)?.loading) {
            return postComments.value.get(postId)?.comments || []
        }
        const currentData = postComments.value.get(postId) || { comments: [], hasMore: true, currentPage: 0, sort: 'desc' }

        // 检查排序方式是否改变，如果改变则重置分页状态
        const sortChanged = currentData.sort !== sort
        if (sortChanged && loadMore) {
            // 排序改变时，loadMore应该被视为重新开始
            loadMore = false
            page = 1
        }

        // 如果是加载更多但没有更多数据，直接返回
        if (loadMore && !currentData.hasMore) {
            return currentData.comments
        }

        // 设置加载状态（静默加载时不显示loading状态）
        if (!silentLoad) {
            postComments.value.set(postId, {
                ...currentData,
                loading: true,
                loaded: false
            })
        }

        try {
            // 构建API参数，包含分页信息
            const apiParams = {
                ...params,
                page,
                limit
            }
            const response = await commentApi.getComments(postId, apiParams)

            // 检查响应是否存在
            if (!response) {
                console.error(`笔记[${postId}]评论获取失败，响应为空`)
                throw new Error('响应数据为空')
            }

            if (response.success && response.data && response.data.comments) {
                // 处理顶级评论数据格式
                const parentComments = response.data.comments.map(comment => ({
                    id: comment.id,
                    user_id: comment.user_display_id || comment.user_id, // 小石榴号（用于导航）
                    user_auto_id: comment.user_auto_id || comment.user_id, // 用户自增ID（用于权限判断）
                    username: comment.nickname || '匿名用户',
                    avatar: comment.user_avatar || getDefaultAvatar(comment.user_display_id || comment.user_id),
                    verified: comment.verified || 0, // 认证状态
                    verified_title: comment.verified_title || '', // 认证称号
                    content: comment.content,
                    time: formatTime(comment.created_at),
                    location: comment.user_location || comment.location,
                    likeCount: comment.like_count || 0,
                    isLiked: comment.liked || false,
                    pinned: comment.is_pinned == 1,
                    status: comment.status,
                    parent_id: comment.parent_id,
                    images: comment.images || [], // 评论图片
                    replies: [],
                    reply_count: comment.reply_count || 0, // 所有层级回复数量
                    // 回复分页状态：用户点击展开/加载更多时按需加载
                    repliesPage: 0,
                    repliesHasMore: false,
                    repliesLoaded: false,
                    repliesLoading: false,
                    isReply: false // 顶级评论
                }));

                // 判断是否还有更多评论
                const hasMore = parentComments.length === limit

                // 更新评论数据
                const existingComments = loadMore ? currentData.comments : []
                const updatedComments = loadMore ? [...existingComments, ...parentComments] : parentComments

                // 使用服务器返回的真实总数，而不是计算的总数
                const serverTotal = response.data.pagination ? response.data.pagination.total : 0

                postComments.value.set(postId, {
                    comments: updatedComments,
                    loading: false,
                    loaded: true,
                    total: serverTotal,
                    hasMore: hasMore,
                    currentPage: page,
                    sort: sort // 记录当前排序方式
                })

                return updatedComments
            } else {
                console.error(`笔记[${postId}]评论获取失败，响应结构:`, {
                    success: response.success,
                    hasData: !!response.data,
                    message: response.message || '未知错误'
                })

                // 设置加载失败状态
                postComments.value.set(postId, {
                    ...currentData,
                    loading: false,
                    loaded: false,
                    comments: loadMore ? currentData.comments : []
                })
                return loadMore ? currentData.comments : []
            }
        } catch (error) {
            console.error(`获取笔记[${postId}]评论失败:`, error)
            // 设置加载失败状态
            postComments.value.set(postId, {
                ...postComments.value.get(postId),
                loading: false,
                loaded: false,
                comments: []
            })
            return []
        }
    }

    // 分页获取某个顶级评论下的回复（一次只取一页，不再递归）
    const fetchReplies = async (postId, commentId, page = 1) => {
        const postData = postComments.value.get(postId)
        const comment = postData && postData.comments
            ? postData.comments.find(item => String(item.id) === String(commentId))
            : null

        if (!comment) {
            return []
        }
        // 同一评论已有请求在飞：先等它结束，避免把其他页码的数据当成这一页返回
        if (pendingReplies.has(String(commentId))) {
            await pendingReplies.get(String(commentId))
            // 等待期间目标页可能已经加载完成，直接复用结果，不再重复请求
            if (page <= (comment.repliesPage || 0)) {
                return comment.replies || []
            }
        }

        comment.repliesLoading = true
        const task = (async () => {
            try {
                // 显式传 limit，与后端默认值一致，避免后端调整默认分页后前后端页大小不一致
                const response = await commentApi.getReplies(commentId, { page, limit: 10 })

                if (response && response.success && response.data && response.data.comments) {
                    const pagination = response.data.pagination || {}
                    const pages = pagination.pages || 0
                    const replies = response.data.comments.map(mapReply)

                    // 去重后按时间排序合并：本地新增的回复与后续分页数据保持服务端顺序
                    const existingIds = new Set((comment.replies || []).map(reply => String(reply.id)))
                    const newReplies = replies.filter(reply => !existingIds.has(String(reply.id)))

                    comment.replies = (comment.replies || [])
                        .concat(newReplies)
                        .sort((a, b) => (new Date(a.created_at) - new Date(b.created_at)) || 0)
                    comment.repliesPage = page
                    comment.repliesHasMore = page < pages
                    comment.repliesLoaded = true

                    return comment.replies
                }
            } catch (error) {
                console.error(`获取评论[${commentId}]回复失败:`, error)
            } finally {
                comment.repliesLoading = false
                pendingReplies.delete(String(commentId))
            }

            return comment.replies || []
        })()

        pendingReplies.set(String(commentId), task)
        return task
    }

    // 添加评论
    const addComment = (postId, comment) => {
        const currentData = postComments.value.get(postId) || { comments: [], loading: false, loaded: true }
        const newComments = [comment, ...currentData.comments]

        postComments.value.set(postId, {
            ...currentData,
            comments: newComments,
            total: (currentData.total || 0) + 1
        })
    }

    // 更新评论数据
    const updateComments = (postId, newData) => {
        const currentData = postComments.value.get(postId) || { comments: [], loading: false, loaded: true }
        postComments.value.set(postId, {
            ...currentData,
            ...newData
        })
    }

    // 获取评论数据
    const getComments = (postId) => {
        return postComments.value.get(postId) || { comments: [], loading: false, loaded: false, total: 0 }
    }

    // 更新评论置顶状态，置顶评论优先展示
    const setCommentPinned = (postId, commentId, pinned) => {
        const currentData = postComments.value.get(postId)
        if (!currentData || !currentData.comments) return

        const updatedComments = currentData.comments.map(comment =>
            comment.id === commentId ? { ...comment, pinned: !!pinned } : comment
        )

        // 稳定排序：置顶评论排在前面，其余评论保持原有相对顺序
        updatedComments.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))

        postComments.value.set(postId, {
            ...currentData,
            comments: updatedComments
        })
    }

    // 清除评论数据
    const clearComments = (postId) => {
        if (postId) {
            postComments.value.delete(postId)
        } else {
            postComments.value.clear()
        }
    }



    return {
        fetchComments,
        fetchReplies,
        addComment,
        updateComments,
        getComments,
        setCommentPinned,
        clearComments
    }
})
