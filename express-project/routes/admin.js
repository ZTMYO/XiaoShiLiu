const express = require('express')
const router = express.Router()
const { HTTP_STATUS, RESPONSE_CODES } = require('../constants')
const { pool, features } = require('../config/config')
const { createCrudHandlers, createAdminListRoute } = require('../middleware/crudFactory')
const { recordExists } = require('../utils/dbHelper')
const { adminAuth } = require('../middleware/auth')
const {
  validateUserExists,
  validateLikeOrFavoriteData,
  validateFollowData
} = require('../utils/validationHelpers')
const { extractMentionedUsers, hasMentions } = require('../utils/mentionParser')
const NotificationHelper = require('../utils/notificationHelper')
const { getAiSettings, updateAiSettings } = require('../services/aiSettings')
const { evaluateContent } = require('../services/aiAudit')
const { enqueueImageDescriptions, clearImageDescriptionJobs } = require('../services/imageDescriptionJobs')
const { markPostIndexDirty } = require('../services/indexJobs')
const { findSensitiveWords, findSensitiveWordMatches } = require('../scripts/local-sensitive-word-check')

// 受限部署（演示站）统一拦截后台写操作；本地默认开启，线上用 FEATURE_ADMIN_WRITE=false 关闭
router.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || features.adminWrite) return next()
  return res.status(HTTP_STATUS.FORBIDDEN).json({
    code: RESPONSE_CODES.FORBIDDEN,
    message: '演示站已关闭后台写操作'
  })
})

// 实时诊断笔记的标题/内容/标签是否命中违规词，供审核页展示与管理员的判定依据
function diagnosePost(post) {
  const diagnosis = {}
  const words = new Set()

  const titleHits = findSensitiveWordMatches(post.title || '')
  if (titleHits.length > 0) {
    diagnosis.title = titleHits[0]
    titleHits.forEach(word => words.add(word))
  }

  const contentHits = findSensitiveWordMatches(post.content || '')
  if (contentHits.length > 0) {
    diagnosis.content = contentHits[0]
    contentHits.forEach(word => words.add(word))
  }

  const hitTags = (post.tags || []).filter(tag => findSensitiveWordMatches(tag.name).length > 0)
  if (hitTags.length > 0) {
    diagnosis.tags = hitTags.map(tag => ({ id: tag.id, name: tag.name }))
    hitTags.forEach(tag => words.add(tag.name))
  }

  if (words.size > 0) {
    const list = [...words].filter(Boolean)
    diagnosis.words = list.filter(word => !list.some(other =>
      other !== word && other.toLowerCase().includes(word.toLowerCase())
    ))
  }

  return diagnosis
}

// 创建笔记
// Posts CRUD 配置
const postsCrudConfig = {
  table: 'posts',
  name: '笔记',
  requiredFields: ['user_id', 'title', 'content'],
  updateFields: ['title', 'content', 'category_id', 'view_count', 'status'],
  cascadeRules: [
    { table: 'post_images', field: 'post_id' },
    { table: 'post_tags', field: 'post_id' },
    { table: 'comments', field: 'post_id' },
    { table: 'likes', field: 'target_id', condition: 'target_type = 1' },
    { table: 'collections', field: 'post_id' }
  ],
  searchFields: {
    title: { operator: 'LIKE' },
    user_display_id: { operator: '=' },
    category_id: { operator: '=' },
    type: {
      operator: '=',
      transform: (value) => parseInt(value) // 将字符串转换为数字
    },
    status: {
      operator: '=',
      transform: (value) => parseInt(value) // 将字符串转换为数字
    }
  },
  allowedSortFields: ['id', 'view_count', 'like_count', 'collect_count', 'comment_count', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 创建前的自定义验证和处理
  beforeCreate: async (data, req) => {
    const { user_id, images, tags, video_upload, video, video_url, cover_url } = data

    // 检查用户是否存在
    const [userResult] = await pool.execute('SELECT id FROM users WHERE id = ?', [String(user_id)])
    if (userResult.length === 0) {
      return { isValid: false, message: '用户不存在' }
    }

    // 确保分类ID存在
    if (!data.category_id) {
      data.category_id = null
    }

    // 保存关联数据到req对象，供afterCreate使用
    req._postData = {
      images,
      tags,
      video_upload,
      video,
      video_url,
      cover_url
    }

    // 删除不属于posts表的字段
    delete data.images
    delete data.tags
    delete data.video_upload
    delete data.video
    delete data.video_url
    delete data.cover_url

    return { isValid: true }
  },

  // 创建后的处理（处理图片和标签）
  afterCreate: async (postId, data, req) => {
    // 从req._postData获取关联数据（在beforeCreate中保存的）
    const postData = req._postData || {}
    const { images, tags } = postData
    // 处理图片信息
    if (images !== undefined) {
      // 收集所有有效的图片URL
      const allImages = []
      // 处理images字段
      if (images && Array.isArray(images)) {
        for (const image of images) {
          if (typeof image === 'string') {
            allImages.push(image)
          } else if (image && typeof image === 'object') {
            const possibleUrlProps = ['url', 'preview', 'src', 'path', 'link']
            for (const prop of possibleUrlProps) {
              if (image[prop] && typeof image[prop] === 'string') {
                allImages.push(image[prop])
                break
              }
            }
          }
        }
      }

      // 插入图片
      const imageIds = []
      const cleanImages = [...new Set(allImages
        .map(imageUrl => imageUrl ? imageUrl.trim().replace(/\`/g, '').replace(/\s+/g, '') : '')
        .filter(Boolean))]
      for (const [index, cleanUrl] of cleanImages.entries()) {
        const [imageResult] = await pool.execute(
          'INSERT INTO post_images (post_id, image_url, idx) VALUES (?, ?, ?)',
          [String(postId), cleanUrl, index]
        )
        imageIds.push(imageResult.insertId)
      }

      await enqueueImageDescriptions({ postId, imageIds }).catch(error => {
        console.warn('图片描述入队失败:', error.message)
      })
    }

    // 处理标签
    if (tags && tags.length > 0) {
      for (const tag of tags) {
        let tagId
        let tagName

        // 处理字符串格式的标签
        if (typeof tag === 'string') {
          tagName = tag
          // 查找现有标签
          const [existingTag] = await pool.execute(
            'SELECT id FROM tags WHERE name = ?',
            [tagName]
          )

          if (existingTag.length > 0) {
            tagId = String(existingTag[0].id)
          } else {
            // 创建新标签
            const [tagResult] = await pool.execute(
              'INSERT INTO tags (name) VALUES (?)',
              [tagName]
            )
            tagId = String(tagResult.insertId)
          }
        } else {
          // 处理对象格式的标签（向后兼容）
          tagId = tag.id
          tagName = tag.name

          // 如果是新标签，先创建标签
          if (tag.is_new || String(tag.id).startsWith('temp_')) {
            const [existingTag] = await pool.execute(
              'SELECT id FROM tags WHERE name = ?',
              [tag.name]
            )

            if (existingTag.length > 0) {
              tagId = String(existingTag[0].id)
            } else {
              const [tagResult] = await pool.execute(
                'INSERT INTO tags (name) VALUES (?)',
                [tag.name]
              )
              tagId = String(tagResult.insertId)
            }
          }
        }

        // 关联笔记和标签
        await pool.execute(
          'INSERT INTO post_tags (post_id, tag_id) VALUES (?, ?)',
          [String(postId), String(tagId)]
        )

        // 更新标签使用次数
        await pool.execute(
          'UPDATE tags SET use_count = use_count + 1 WHERE id = ?',
          [String(tagId)]
        )
      }
    }

    // 处理视频 - 存储到post_videos表
    const { video_url, cover_url } = postData
    if (video_url) {
      await pool.execute(
        'INSERT INTO post_videos (post_id, video_url, cover_url) VALUES (?, ?, ?)',
        [String(postId), video_url, cover_url || null]
      )
    }

    await markPostIndexDirty(postId)
  },

  // 更新前的处理
  beforeUpdate: async (data, id, req) => {
    // 确保浏览量不为负数
    if (data.view_count !== undefined && data.view_count !== null) {
      data.view_count = Math.max(0, parseInt(data.view_count) || 0)
    }

    return { isValid: true }
  },

  // 更新后的处理（处理图片和标签）
  afterUpdate: async (postId, data, req) => {
    const { images, image_urls, tags } = data

    // 更新图片信息
    if (images !== undefined || image_urls !== undefined) {
      // 后台可能只改标题，先把原有描述按 URL 留一份
      const [oldImageRows] = await pool.execute(
        `SELECT id, image_url, description, description_status, description_model,
                description_prompt_version, description_updated_at, description_meta
         FROM post_images WHERE post_id = ?`,
        [String(postId)]
      )
      const oldImages = new Map(oldImageRows.map(row => [row.image_url, row]))
      await clearImageDescriptionJobs(oldImageRows.map(row => row.id))
      await pool.execute('DELETE FROM post_images WHERE post_id = ?', [String(postId)])

      // 使用Set来避免重复的图片URL
      const allImagesSet = new Set()

      // 处理images字段
      if (images && Array.isArray(images)) {
        for (const image of images) {
          if (typeof image === 'string') {
            allImagesSet.add(image)
          } else if (image && typeof image === 'object') {
            const possibleUrlProps = ['url', 'preview', 'src', 'path', 'link']
            for (const prop of possibleUrlProps) {
              if (image[prop] && typeof image[prop] === 'string') {
                allImagesSet.add(image[prop])
                break
              }
            }
          }
        }
      }

      // 兼容旧版直接传 image_urls 的调用
      if (image_urls && Array.isArray(image_urls)) {
        image_urls.forEach(url => {
          if (url && typeof url === 'string') allImagesSet.add(url)
        })
      }

      // 插入新图片
      const allImages = Array.from(allImagesSet)
      const imageIds = []
      for (const [index, imageUrl] of allImages.entries()) {
        const cleanUrl = imageUrl ? imageUrl.trim().replace(/\`/g, '').replace(/\s+/g, '') : ''
        if (!cleanUrl) continue
        const old = oldImages.get(cleanUrl)
        const [imageResult] = await pool.execute(
          `INSERT INTO post_images
            (post_id, image_url, idx, description, description_status, description_model,
             description_prompt_version, description_updated_at, description_meta)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            postId,
            cleanUrl,
            index,
            old ? old.description : null,
            old && old.description ? 2 : 0,
            old ? old.description_model : null,
            old ? old.description_prompt_version : null,
            old ? old.description_updated_at : null,
            old ? old.description_meta : null
          ]
        )
        imageIds.push(imageResult.insertId)
      }

      await enqueueImageDescriptions({ postId, imageIds }).catch(error => {
        console.warn('图片描述入队失败:', error.message)
      })
    }

    // 处理视频更新 - 只要有任何视频相关字段就触发处理
    const hasVideoUpdate = data.video_url !== undefined || data.cover_url !== undefined || data.video !== undefined

    if (hasVideoUpdate) {
      // 获取原有视频记录用于清理文件
      const [oldVideoRows] = await pool.execute('SELECT video_url, cover_url FROM post_videos WHERE post_id = ?', [String(postId)])

      // 删除原有视频记录
      await pool.execute('DELETE FROM post_videos WHERE post_id = ?', [String(postId)])

      // 清理废弃的视频文件
      if (oldVideoRows.length > 0) {
        const { batchCleanupFiles } = require('../utils/fileCleanup')
        const oldVideoUrls = oldVideoRows.map(row => row.video_url).filter(url => url)
        const oldCoverUrls = oldVideoRows.map(row => row.cover_url).filter(url => url)

        // 异步清理文件，不阻塞响应
        batchCleanupFiles(oldVideoUrls, oldCoverUrls).then(result => {
          // 文件清理完成
        }).catch(error => {
          console.error('后台管理系统清理废弃视频文件失败:', error)
        })
      }

      // 插入新视频记录 - 优先使用video对象，然后是分离字段
      let videoUrl = null
      let coverUrl = null

      if (data.video && data.video.url) {
        // FormModal传递的video对象格式
        videoUrl = data.video.url
        coverUrl = data.video.coverUrl || ''
      } else if (data.video_url && data.video_url.trim() !== '') {
        // 分离字段格式
        videoUrl = data.video_url
        coverUrl = data.cover_url || ''
      }

      if (videoUrl) {
        await pool.execute(
          'INSERT INTO post_videos (post_id, video_url, cover_url) VALUES (?, ?, ?)',
          [postId, videoUrl, coverUrl]
        )
      }
    }

    // 更新标签信息
    if (tags !== undefined) {
      // 获取原有标签，用于更新使用次数
      const [oldTags] = await pool.execute(
        'SELECT tag_id FROM post_tags WHERE post_id = ?',
        [postId]
      )

      // 删除原有标签关联
      await pool.execute('DELETE FROM post_tags WHERE post_id = ?', [postId])

      // 减少原有标签的使用次数
      for (const oldTag of oldTags) {
        await pool.execute(
          'UPDATE tags SET use_count = GREATEST(use_count - 1, 0) WHERE id = ?',
          [oldTag.tag_id]
        )
      }

      // 处理新标签
      if (tags && tags.length > 0) {
        for (const tag of tags) {
          let tagId
          let tagName

          // 处理字符串格式的标签
          if (typeof tag === 'string') {
            tagName = tag
            // 查找现有标签
            const [existingTag] = await pool.execute(
              'SELECT id FROM tags WHERE name = ?',
              [tagName]
            )

            if (existingTag.length > 0) {
              tagId = existingTag[0].id
            } else {
              // 创建新标签
              const [tagResult] = await pool.execute(
                'INSERT INTO tags (name) VALUES (?)',
                [tagName]
              )
              tagId = tagResult.insertId
            }
          } else {
            // 处理对象格式的标签（向后兼容）
            tagId = tag.id
            tagName = tag.name

            // 如果是新标签，先创建标签
            if (tag.is_new || String(tag.id).startsWith('temp_')) {
              const [existingTag] = await pool.execute(
                'SELECT id FROM tags WHERE name = ?',
                [tag.name]
              )

              if (existingTag.length > 0) {
                tagId = existingTag[0].id
              } else {
                const [tagResult] = await pool.execute(
                  'INSERT INTO tags (name) VALUES (?)',
                  [tag.name]
                )
                tagId = tagResult.insertId
              }
            }
          }

          // 关联笔记和标签
          await pool.execute(
            'INSERT INTO post_tags (post_id, tag_id) VALUES (?, ?)',
            [String(postId), String(tagId)]
          )

          // 更新标签使用次数
          await pool.execute(
            'UPDATE tags SET use_count = use_count + 1 WHERE id = ?',
            [String(tagId)]
          )
        }
      }
    }

    await markPostIndexDirty(postId)
  },

  // 删除后让检索索引重建，旧内容才会从搜索结果里消失
  afterDelete: async (ids) => {
    for (const id of ids) {
      await pool.execute('DELETE FROM image_description_jobs WHERE post_id = ?', [id]).catch(() => {})
      await markPostIndexDirty(id, 1)
    }
  },

  // 删除前的处理（减少标签使用次数）
  beforeDelete: async (id) => {
    // 获取笔记关联的标签，减少标签使用次数
    const [tagResult] = await pool.execute(
      'SELECT tag_id FROM post_tags WHERE post_id = ?',
      [String(id)]
    )

    // 减少标签使用次数
    for (const tag of tagResult) {
      await pool.execute('UPDATE tags SET use_count = use_count - 1 WHERE id = ?', [String(tag.tag_id)])
    }
    // 返回验证结果
    return { isValid: true }
  },

  // 批量删除前的处理
  beforeDeleteMany: async (ids) => {
    const placeholders = ids.map(() => '?').join(',')

    // 获取所有笔记关联的标签，减少标签使用次数
    const [tagResult] = await pool.execute(
      `SELECT tag_id FROM post_tags WHERE post_id IN (${placeholders})`,
      ids.map(id => String(id))
    )

    // 减少标签使用次数
    for (const tag of tagResult) {
      await pool.execute('UPDATE tags SET use_count = use_count - 1 WHERE id = ?', [String(tag.tag_id)])
    }
  },

  // 自定义查询（获取详情和列表）
  customQueries: {
    getOne: async (req) => {
      const postId = req.params.id

      // 获取笔记基本信息
      const [postResult] = await pool.execute(`
        SELECT p.id, p.user_id, p.title, p.content, p.type, p.category_id, c.name as category,
               p.view_count, p.like_count, p.collect_count, p.comment_count,
               p.status, p.created_at,
               p.updated_at,
               p.ai_verdict, p.ai_risk, p.ai_confidence, p.ai_reason, p.ai_evidence, p.ai_model, p.ai_reviewed_at,
               u.nickname, u.avatar as user_avatar, COALESCE(u.user_id, CONCAT('user', LPAD(u.id, 3, '0'))) as user_display_id
        FROM posts p
        LEFT JOIN users u ON p.user_id = u.id
        LEFT JOIN categories c ON p.category_id = c.id
        WHERE p.id = ?
      `, [String(postId)])

      if (postResult.length === 0) {
        return null
      }

      const post = postResult[0]

      // 根据笔记类型获取媒体信息
      if (post.type === 2) {
        // 视频笔记：获取视频信息
        const [videos] = await pool.execute('SELECT video_url, cover_url FROM post_videos WHERE post_id = ?', [String(postId)])
        if (videos.length > 0) {
          post.video_url = videos[0].video_url
          post.cover_url = videos[0].cover_url
          post.images = [videos[0].video_url] // 将视频URL放入images数组以兼容现有逻辑
        } else {
          post.images = []
        }
      } else {
        // 图文笔记：获取图片信息，审核详情需要看到描述和生成状态
        const [images] = await pool.execute(
          `SELECT id, image_url, description, description_status, description_model, description_updated_at
           FROM post_images WHERE post_id = ? ORDER BY idx, id`,
          [String(postId)]
        )
        post.images = images.map(img => img.image_url)
        post.image_items = images
      }

      // 获取笔记标签
      const [tags] = await pool.execute(`
        SELECT t.id, t.name 
        FROM tags t 
        INNER JOIN post_tags pt ON t.id = pt.tag_id 
        WHERE pt.post_id = ?
      `, [String(postId)])
      post.tags = tags
      post.diagnosis = diagnosePost(post)

      // 只有当前最新审核周期来自举报时，才展示举报信息；用户整改后重新提交会开启新周期
      const [latestAudit] = await pool.execute(
        'SELECT source FROM audit WHERE type = 3 AND target_id = ? ORDER BY id DESC LIMIT 1',
        [String(postId)]
      )
      let reportRows = []
      if (latestAudit.length && latestAudit[0].source === 2) {
        [reportRows] = await pool.execute(
          `SELECT id, reason, detail, handle_note, handled_at,
                  ai_verdict, ai_confidence, ai_reason, ai_evidence
           FROM reports
           WHERE target_type = 1 AND target_id = ? AND status = 1
           ORDER BY id DESC
           LIMIT 1`,
          [String(postId)]
        )
      }
      if (reportRows.length) {
        post.report_id = reportRows[0].id
        post.report_reason = reportRows[0].reason
        post.report_detail = reportRows[0].detail
        post.report_handle_note = reportRows[0].handle_note
        post.report_ai_verdict = reportRows[0].ai_verdict
        post.report_ai_confidence = reportRows[0].ai_confidence
        post.report_ai_reason = reportRows[0].ai_reason
        post.report_ai_evidence = reportRows[0].ai_evidence
      }

      // 最近审核记录（只取本笔记）
      const [auditRows] = await pool.execute(
        `SELECT a.status, a.audit_time, a.admin_id, ad.username AS admin_name
         FROM audit a
         LEFT JOIN admin ad ON ad.id = a.admin_id
         WHERE a.type = 3 AND a.target_id = ?
         ORDER BY a.id DESC
         LIMIT 5`,
        [String(postId)]
      )
      post.audit_history = auditRows

      return post
    },

    getList: async (req) => {
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 搜索条件
      let whereClause = ''
      const params = []

      if (req.query.keyword) {
        whereClause += ' WHERE (p.title LIKE ? OR p.content LIKE ?)'
        params.push(`%${req.query.keyword}%`, `%${req.query.keyword}%`)
      }

      if (req.query.title) {
        whereClause += whereClause ? ' AND p.title LIKE ?' : ' WHERE p.title LIKE ?'
        params.push(`%${req.query.title}%`)
      }

      if (req.query.user_display_id) {
        whereClause += whereClause ? ' AND u.user_id LIKE ?' : ' WHERE u.user_id LIKE ?'
        params.push(`%${req.query.user_display_id}%`)
      }

      if (req.query.category_id) {
        if (req.query.category_id === 'null') {
          whereClause += whereClause ? ' AND p.category_id IS NULL' : ' WHERE p.category_id IS NULL'
        } else {
          whereClause += whereClause ? ' AND p.category_id = ?' : ' WHERE p.category_id = ?'
          params.push(req.query.category_id)
        }
      }

      if (req.query.type !== undefined && req.query.type !== '') {
        whereClause += whereClause ? ' AND p.type = ?' : ' WHERE p.type = ?'
        params.push(req.query.type)
      }

      if (req.query.status !== undefined && req.query.status !== '') {
        whereClause += whereClause ? ' AND p.status = ?' : ' WHERE p.status = ?'
        params.push(req.query.status)
      }

      // 违规诊断依赖内存词库实时计算，SQL 无法表达，先按条件取出候选集筛出命中ID再走原分页
      if (req.query.diagnosis !== undefined && req.query.diagnosis !== '') {
        const [candidateRows] = await pool.execute(
          `SELECT p.id, p.title, p.content
           FROM posts p
           LEFT JOIN users u ON p.user_id = u.id
           LEFT JOIN categories c ON p.category_id = c.id
           ${whereClause}`,
          params
        )

        const candidateIds = candidateRows.map(row => row.id)
        const tagMap = {}
        if (candidateIds.length > 0) {
          const tagPlaceholders = candidateIds.map(() => '?').join(',')
          const [tagRows] = await pool.execute(
            `SELECT pt.post_id, t.id, t.name
             FROM post_tags pt
             INNER JOIN tags t ON t.id = pt.tag_id
             WHERE pt.post_id IN (${tagPlaceholders})`,
            candidateIds.map(id => String(id))
          )
          tagRows.forEach(tag => {
            if (!tagMap[tag.post_id]) tagMap[tag.post_id] = []
            tagMap[tag.post_id].push({ id: tag.id, name: tag.name })
          })
        }

        const wantViolation = String(req.query.diagnosis) === '1'
        const matchedIds = candidateRows
          .filter(row => {
            const diagnosis = diagnosePost({ title: row.title, content: row.content, tags: tagMap[row.id] || [] })
            return (Object.keys(diagnosis).length > 0) === wantViolation
          })
          .map(row => row.id)

        if (matchedIds.length === 0) {
          return { data: [], pagination: { page, limit, total: 0, pages: 0 } }
        }

        whereClause += whereClause ? ` AND p.id IN (${matchedIds.map(() => '?').join(',')})` : ` WHERE p.id IN (${matchedIds.map(() => '?').join(',')})`
        params.push(...matchedIds)
      }

      // 获取总数
      const countQuery = `
        SELECT COUNT(*) as total 
        FROM posts p 
        LEFT JOIN users u ON p.user_id = u.id
        LEFT JOIN categories c ON p.category_id = c.id
        ${whereClause}
      `
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理 - 使用对象映射
      const allowedSortFields = {
        'id': 'p.id',
        'title': 'p.title',
        'view_count': 'p.view_count',
        'like_count': 'p.like_count',
        'collect_count': 'p.collect_count',
        'comment_count': 'p.comment_count',
        'created_at': 'p.created_at',
        'nickname': 'u.nickname'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 'p.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT p.id, p.user_id, p.title, p.content, p.type, p.category_id, c.name as category,
               p.view_count, p.like_count, p.collect_count, p.comment_count,
               p.status, p.created_at,
               p.ai_verdict, p.ai_risk, p.ai_confidence, p.ai_reason, p.ai_evidence, p.ai_reviewed_at,
               rep.id AS report_id, rep.reason AS report_reason,
               rep.detail AS report_detail, rep.handle_note AS report_handle_note,
               rep.ai_verdict AS report_ai_verdict, rep.ai_confidence AS report_ai_confidence,
               rep.ai_reason AS report_ai_reason, rep.ai_evidence AS report_ai_evidence,
               u.nickname, COALESCE(u.user_id, CONCAT('user', LPAD(u.id, 3, '0'))) as user_display_id
        FROM posts p
        LEFT JOIN users u ON p.user_id = u.id
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN audit latest_audit ON latest_audit.id = (
          SELECT MAX(a.id) FROM audit a
          WHERE a.type = 3 AND a.target_id = p.id
        )
        LEFT JOIN (
          SELECT r.target_id, r.id, r.reason, r.detail, r.handle_note, r.handled_at,
                 r.ai_verdict, r.ai_confidence, r.ai_reason, r.ai_evidence
          FROM reports r
          JOIN (
            SELECT target_id, MAX(id) AS id
            FROM reports
            WHERE target_type = 1 AND status = 1
            GROUP BY target_id
          ) latest ON latest.id = r.id
        ) rep ON rep.target_id = p.id AND latest_audit.source = 2
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [posts] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      // 为每个笔记批量获取图片信息和标签信息
      if (posts.length > 0) {
        const postIds = posts.map(p => p.id)

        // 批量获取图片
        const [images] = await pool.query('SELECT post_id, image_url FROM post_images WHERE post_id IN (?) ORDER BY post_id, id', [postIds])
        const imageMap = {}
        images.forEach(img => {
          if (!imageMap[img.post_id]) imageMap[img.post_id] = []
          imageMap[img.post_id].push(img.image_url)
        })

        // 批量获取标签
        const [tags] = await pool.query(`
          SELECT pt.post_id, t.id, t.name 
          FROM tags t 
          INNER JOIN post_tags pt ON t.id = pt.tag_id 
          WHERE pt.post_id IN (?)
        `, [postIds])
        const tagMap = {}
        tags.forEach(t => {
          if (!tagMap[t.post_id]) tagMap[t.post_id] = []
          tagMap[t.post_id].push({ id: t.id, name: t.name })
        })

        // 组装数据
        for (let post of posts) {
          post.images = imageMap[post.id] || []
          post.tags = tagMap[post.id] || []
          post.diagnosis = diagnosePost(post)
        }
      }

      return {
        data: posts,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

const postsHandlers = createCrudHandlers(postsCrudConfig)

// 笔记审核相关API

// 获取待审核笔记列表（复用 posts getList，固定 status=2）
router.get('/posts-audit', adminAuth, createAdminListRoute(postsCrudConfig, {
  errorMessage: '获取待审核笔记列表失败',
  fixedQuery: { status: 2 }
}))

// 笔记审核统计（待审数量与列表同源，均为 posts.status=2）
router.get('/posts-audit/stats', adminAuth, async (req, res) => {
  try {
    const [[pendingRow]] = await pool.execute('SELECT COUNT(*) AS pending FROM posts WHERE status = 2')
    const [rows] = await pool.execute(
      `SELECT SUM(status = 1) AS approved, SUM(status = 2) AS rejected
       FROM audit WHERE type = 3`
    )
    const stat = rows[0]
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        pending: Number(pendingRow.pending) || 0,
        approved: Number(stat.approved) || 0,
        rejected: Number(stat.rejected) || 0
      }
    })
  } catch (error) {
    console.error('获取笔记审核统计失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取笔记审核统计失败'
    })
  }
})

// 审核通过
router.put('/posts-audit/:id/approve', adminAuth, async (req, res) => {
  try {
    const postId = req.params.id
    const adminId = req.user.adminId

    // 检查笔记是否存在
    const [postResult] = await pool.execute('SELECT id FROM posts WHERE id = ?', [String(postId)])
    if (postResult.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '笔记不存在'
      })
    }

    // 更新笔记状态为已发布
    await pool.execute('UPDATE posts SET status = 0 WHERE id = ?', [String(postId)])

    // 检查笔记内容是否包含@用户，如果有，发送艾特通知
    const [postContentResult] = await pool.execute('SELECT user_id, content FROM posts WHERE id = ?', [String(postId)])
    if (postContentResult.length > 0) {
      const { user_id: userId, content } = postContentResult[0]

      // 处理@用户通知
      if (content && hasMentions(content)) {
        const mentionedUsers = extractMentionedUsers(content)

        for (const mentionedUser of mentionedUsers) {
          try {
            // 根据小石榴号查找用户的自增ID
            const [userRows] = await pool.execute('SELECT id FROM users WHERE user_id = ?', [mentionedUser.userId])

            if (userRows.length > 0) {
              const mentionedUserId = userRows[0].id

              // 不给自己发通知
              if (mentionedUserId !== userId) {
                // 创建@用户通知
                const mentionNotificationData = NotificationHelper.createNotificationData({
                  userId: mentionedUserId,
                  senderId: userId,
                  type: NotificationHelper.TYPES.MENTION,
                  targetId: postId
                })

                await NotificationHelper.insertNotification(pool, mentionNotificationData)
              }
            }
          } catch (error) {
            console.error('处理@用户通知失败 - 用户: %s:', mentionedUser.userId, error)
          }
        }
      }
    }

    // 更新audit表中的审核记录
    await pool.execute(
      'UPDATE audit SET status = 1, audit_time = NOW(), admin_id = ? WHERE type = 3 AND target_id = ?',
      [adminId, String(postId)]
    )

    await markPostIndexDirty(postId)

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '审核通过成功'
    })
  } catch (error) {
    console.error('审核通过失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '审核通过失败'
    })
  }
})

// 拒绝发布
router.put('/posts-audit/:id/reject', adminAuth, async (req, res) => {
  try {
    const postId = req.params.id
    const adminId = req.user.adminId

    // 检查笔记是否存在
    const [postResult] = await pool.execute(
      'SELECT id, title, content FROM posts WHERE id = ?',
      [String(postId)]
    )
    if (postResult.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '笔记不存在'
      })
    }

    const post = postResult[0]

    // 按实时诊断结果替换命中违规词的字段
    const [tagRows] = await pool.execute(`
      SELECT t.id, t.name 
      FROM tags t 
      INNER JOIN post_tags pt ON t.id = pt.tag_id 
      WHERE pt.post_id = ?
    `, [String(postId)])
    const diagnosis = diagnosePost({ ...post, tags: tagRows })

    const updateFields = []
    const updateParams = []
    if (diagnosis.title) {
      updateFields.push('title = ?')
      updateParams.push('违规标题')
    }
    if (diagnosis.content) {
      updateFields.push('content = ?')
      updateParams.push('违规内容')
    }
    updateFields.push('status = 3')

    // 未过审时设置为未过审状态
    await pool.execute(
      `UPDATE posts SET ${updateFields.join(', ')} WHERE id = ?`,
      [...updateParams, String(postId)]
    )

    // 标签非笔记必需项，命中违规词的标签直接删除，并清理其与所有笔记的关联
    for (const tag of diagnosis.tags || []) {
      await pool.execute('DELETE FROM post_tags WHERE tag_id = ?', [String(tag.id)])
      await pool.execute('DELETE FROM tags WHERE id = ?', [String(tag.id)])
    }

    // 更新audit表中的审核记录
    await pool.execute(
      'UPDATE audit SET status = 2, audit_time = NOW(), admin_id = ? WHERE type = 3 AND target_id = ?',
      [adminId, String(postId)]
    )

    await markPostIndexDirty(postId, 1)

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '拒绝发布成功'
    })
  } catch (error) {
    console.error('拒绝发布失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '拒绝发布失败'
    })
  }
})

router.post('/posts-audit', adminAuth, postsHandlers.create)
router.delete('/posts-audit', adminAuth, postsHandlers.deleteMany)

// 注册 Posts CRUD 路由
router.post('/posts', adminAuth, postsHandlers.create)
router.put('/posts/:id', adminAuth, postsHandlers.update)
router.delete('/posts/:id', adminAuth, postsHandlers.deleteOne)
router.delete('/posts', adminAuth, postsHandlers.deleteMany)
router.get('/posts/:id', adminAuth, async (req, res) => {
  try {
    const result = await postsCrudConfig.customQueries.getOne(req)
    if (!result) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '笔记不存在'
      })
    }
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: result
    })
  } catch (error) {
    console.error('获取笔记详情失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取笔记详情失败'
    })
  }
})

router.get('/posts', adminAuth, createAdminListRoute(postsCrudConfig, { errorMessage: '获取笔记列表失败' }))

// 创建评论
// ===== COMMENTS CRUD (使用工厂模式) =====
const commentsCrudConfig = {
  table: 'comments',
  name: '评论',
  requiredFields: ['user_id', 'post_id', 'content'],
  updateFields: ['content'],
  cascadeRules: [
    { table: 'likes', field: 'target_id', condition: 'target_type = 2' },
    { table: 'comments', field: 'parent_id' } // 删除子评论
  ],
  searchFields: {
    post_id: { operator: '=' },
    user_display_id: { operator: '=' },
    content: { operator: 'LIKE' }
  },
  allowedSortFields: ['id', 'like_count', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义验证
  beforeCreate: async (data) => {
    const { user_id, post_id, parent_id } = data

    // 检查用户是否存在
    const [userResult] = await pool.execute('SELECT id FROM users WHERE id = ?', [String(user_id)])
    if (userResult.length === 0) {
      return { isValid: false, message: '用户不存在' }
    }

    // 检查笔记是否存在
    const [postResult] = await pool.execute('SELECT id FROM posts WHERE id = ?', [String(post_id)])
    if (postResult.length === 0) {
      return { isValid: false, message: '笔记不存在' }
    }

    // 如果是回复评论，检查父评论存在且属于同一笔记，并补写所属根评论
    if (parent_id) {
      const [parentResult] = await pool.execute('SELECT id, root_id FROM comments WHERE id = ? AND post_id = ?',[String(parent_id), String(post_id)])
      if (parentResult.length === 0) {
        return { isValid: false, message: '父评论不存在或不属于该笔记' }
      }
      data.root_id = parentResult[0].root_id || parentResult[0].id
    } else {
      // 顶级评论的 root_id 必须为空，避免请求体注入破坏不变量（顶层评论不应计入任何根的回复）
      delete data.root_id
    }

    return { isValid: true }
  },

  // 自定义查询（用于管理后台的复杂查询）
  customQueries: {
    getList: async (req) => {
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 搜索条件
      let whereClause = ''
      const params = []

      if (req.query.post_id) {
        whereClause += ' WHERE c.post_id = ?'
        params.push(req.query.post_id)
      }

      // 审核预览按评论ID精确取数（用于组装待审评论的父级上下文）
      if (req.query.id) {
        whereClause += whereClause ? ' AND c.id = ?' : ' WHERE c.id = ?'
        params.push(req.query.id)
      }

      if (req.query.user_display_id) {
        whereClause += whereClause ? ' AND u.user_id LIKE ?' : ' WHERE u.user_id LIKE ?'
        params.push(`%${req.query.user_display_id}%`)
      }

      if (req.query.content) {
        whereClause += whereClause ? ' AND c.content LIKE ?' : ' WHERE c.content LIKE ?'
        params.push(`%${req.query.content}%`)
      }

      // 审核子页通过 fixedQuery 传入 status，注意 0 是合法状态，不能用真值判断
      if (req.query.status !== undefined && req.query.status !== '') {
        whereClause += whereClause ? ' AND c.status = ?' : ' WHERE c.status = ?'
        params.push(req.query.status)
      }

      // 违规诊断依赖内存词库实时计算，SQL 无法表达，先按条件取出候选集筛出命中ID再走原分页
      if (req.query.diagnosis !== undefined && req.query.diagnosis !== '') {
        const [candidateRows] = await pool.execute(
          `SELECT c.id, c.content
           FROM comments c
           LEFT JOIN users u ON c.user_id = u.id
           LEFT JOIN posts p ON c.post_id = p.id
           ${whereClause}`,
          params
        )

        const wantViolation = String(req.query.diagnosis) === '1'
        const matchedIds = candidateRows
          .filter(row => (findSensitiveWords(row.content || '').length > 0) === wantViolation)
          .map(row => row.id)

        if (matchedIds.length === 0) {
          return { data: [], pagination: { page, limit, total: 0, pages: 0 } }
        }

        whereClause += whereClause ? ` AND c.id IN (${matchedIds.map(() => '?').join(',')})` : ` WHERE c.id IN (${matchedIds.map(() => '?').join(',')})`
        params.push(...matchedIds)
      }

      // 获取总数
      const countQuery = `
        SELECT COUNT(*) as total 
        FROM comments c 
        LEFT JOIN users u ON c.user_id = u.id
        LEFT JOIN posts p ON c.post_id = p.id
        ${whereClause}
      `
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理 - 使用对象映射
      const allowedSortFields = {
        'id': 'c.id',
        'content': 'c.content',
        'like_count': 'c.like_count',
        'created_at': 'c.created_at',
        'nickname': 'u.nickname'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 'c.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT c.id, c.content, c.parent_id, c.like_count, c.created_at, c.status, c.is_pinned,
               c.user_id, u.nickname, u.avatar as user_avatar, u.location as user_location,
               COALESCE(uv.type, 0) as verified, uv.title as verified_title, u.id as user_auto_id,
               c.ai_verdict, c.ai_risk, c.ai_confidence, c.ai_reason, c.ai_evidence, c.ai_reviewed_at,
               rep.id AS report_id, rep.reason AS report_reason,
               rep.detail AS report_detail, rep.handle_note AS report_handle_note,
               rep.ai_verdict AS report_ai_verdict, rep.ai_confidence AS report_ai_confidence,
               rep.ai_reason AS report_ai_reason, rep.ai_evidence AS report_ai_evidence,
               COALESCE(u.user_id, CONCAT('user', LPAD(u.id, 3, '0'))) as user_display_id,
               p.id as post_id, p.title as post_title
        FROM comments c
        LEFT JOIN users u ON c.user_id = u.id
        LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
        LEFT JOIN posts p ON c.post_id = p.id
        LEFT JOIN (
          SELECT r.target_id, r.id, r.reason, r.detail, r.handle_note,
                 r.ai_verdict, r.ai_confidence, r.ai_reason, r.ai_evidence
          FROM reports r
          JOIN (
            SELECT target_id, MAX(id) AS id
            FROM reports
            WHERE target_type = 2 AND status = 1
            GROUP BY target_id
          ) latest ON latest.id = r.id
        ) rep ON rep.target_id = c.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [comments] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      // 评论只有内容维度，命中后标记供审核页展示与高亮
      comments.forEach(comment => {
        const hits = findSensitiveWordMatches(comment.content || '')
        if (hits.length > 0) comment.diagnosis = { content: hits[0], words: hits }
      })

      // 批量加载评论图片，供管理后台图片列预览
      if (comments.length > 0) {
        const commentIds = comments.map(c => c.id)
        const [imgRows] = await pool.query(
          'SELECT comment_id, image_url FROM comment_images WHERE comment_id IN (?) ORDER BY comment_id, id',
          [commentIds]
        )
        const imageMap = {}
        imgRows.forEach(img => {
          if (!imageMap[img.comment_id]) imageMap[img.comment_id] = []
          imageMap[img.comment_id].push(img.image_url)
        })
        comments.forEach(comment => {
          comment.images = imageMap[comment.id] || []
        })
      }

      return {
        data: comments,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

const commentsHandlers = createCrudHandlers(commentsCrudConfig)

// 评论CRUD路由
router.post('/comments', adminAuth, commentsHandlers.create)
router.put('/comments/:id', adminAuth, commentsHandlers.update)
router.delete('/comments/:id', adminAuth, commentsHandlers.deleteOne)
router.delete('/comments', adminAuth, commentsHandlers.deleteMany)
router.get('/comments/:id', adminAuth, commentsHandlers.getOne)

router.get('/comments', adminAuth, createAdminListRoute(commentsCrudConfig, { errorMessage: '获取评论列表失败' }))

// ===== 评论审核（队列来源：发布时命中违规词，对应 audit.type = 4） =====

// 获取待审核评论列表（复用 comments getList，固定 status=0）
router.get('/comments-audit', adminAuth, createAdminListRoute(commentsCrudConfig, {
  errorMessage: '获取待审核评论列表失败',
  fixedQuery: { status: 0 }
}))

// 评论审核统计（待审数量与列表同源，均为 comments.status=0）
router.get('/comments-audit/stats', adminAuth, async (req, res) => {
  try {
    const [[pendingRow]] = await pool.execute('SELECT COUNT(*) AS pending FROM comments WHERE status = 0')
    const [rows] = await pool.execute(
      `SELECT SUM(status = 1) AS approved, SUM(status = 2) AS rejected
       FROM audit WHERE type = 4`
    )
    const stat = rows[0]
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        pending: Number(pendingRow.pending) || 0,
        approved: Number(stat.approved) || 0,
        rejected: Number(stat.rejected) || 0
      }
    })
  } catch (error) {
    console.error('获取评论审核统计失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取评论审核统计失败'
    })
  }
})

// 审核通过：评论恢复展示，并补记笔记评论数
router.put('/comments-audit/:id/approve', adminAuth, async (req, res) => {
  try {
    const commentId = req.params.id
    const adminId = req.user.adminId

    const [rows] = await pool.execute('SELECT id, post_id, status FROM comments WHERE id = ?', [String(commentId)])
    if (rows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '评论不存在'
      })
    }

    const comment = rows[0]

    await pool.execute('UPDATE comments SET status = 1 WHERE id = ?', [String(commentId)])

    // 待审评论此前未计入 comment_count，仅在首次转为已过审时补记
    if (comment.status !== 1) {
      await pool.execute('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?', [String(comment.post_id)])
    }

    await pool.execute(
      'UPDATE audit SET status = 1, audit_time = NOW(), admin_id = ? WHERE type = 4 AND target_id = ?',
      [adminId, String(commentId)]
    )

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '审核通过成功'
    })
  } catch (error) {
    console.error('评论审核通过失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '审核通过失败'
    })
  }
})

// 审核拒绝：评论不予展示，内容替换为违规标记
router.put('/comments-audit/:id/reject', adminAuth, async (req, res) => {
  try {
    const commentId = req.params.id
    const adminId = req.user.adminId

    const [rows] = await pool.execute('SELECT id, post_id, status FROM comments WHERE id = ?', [String(commentId)])
    if (rows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '评论不存在'
      })
    }

    const comment = rows[0]

    await pool.execute('UPDATE comments SET content = ?, status = 2 WHERE id = ?', ['违规评论', String(commentId)])

    // 已过审评论被驳回时需回退此前记入的评论数
    if (comment.status === 1) {
      await pool.execute('UPDATE posts SET comment_count = comment_count - 1 WHERE id = ?', [String(comment.post_id)])
    }

    await pool.execute(
      'UPDATE audit SET status = 2, audit_time = NOW(), admin_id = ? WHERE type = 4 AND target_id = ?',
      [adminId, String(commentId)]
    )

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '拒绝成功'
    })
  } catch (error) {
    console.error('评论审核拒绝失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '拒绝失败'
    })
  }
})

// 创建标签
// ==================== 标签管理（使用CRUD工厂重构） ====================

// 标签CRUD配置
const tagsCrudConfig = {
  table: 'tags',
  name: '标签',
  requiredFields: ['name'],
  updateFields: ['name', 'description'],
  uniqueFields: ['name'],
  cascadeRules: [
    { table: 'post_tags', field: 'tag_id' }
  ],
  searchFields: {
    name: { operator: 'LIKE' }
  },
  allowedSortFields: ['id', 'use_count', 'created_at'],
  defaultOrderBy: 'created_at DESC'
}

// 生成标签CRUD处理器
const tagsHandlers = createCrudHandlers(tagsCrudConfig)

// 标签路由
router.post('/tags', adminAuth, tagsHandlers.create)
router.put('/tags/:id', adminAuth, tagsHandlers.update)
router.delete('/tags/:id', adminAuth, tagsHandlers.deleteOne)
router.delete('/tags', adminAuth, tagsHandlers.deleteMany)
router.get('/tags/:id', adminAuth, tagsHandlers.getOne)
router.get('/tags', adminAuth, tagsHandlers.getList)

// ==================== 点赞管理（使用CRUD工厂重构） ====================

// 点赞CRUD配置
const likesCrudConfig = {
  table: 'likes',
  name: '点赞',
  requiredFields: ['user_id', 'target_type', 'target_id'],
  updateFields: ['target_type', 'target_id'],
  searchFields: {
    user_id: { operator: '=' },
    target_type: { operator: '=' },
    target_id: { operator: '=' }
  },
  allowedSortFields: ['id', 'user_id', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义验证逻辑
  beforeCreate: async (data) => {
    await validateLikeOrFavoriteData(data)

    // 检查目标是否存在
    const targetTable = data.target_type == 1 ? 'posts' : 'comments'
    if (!(await recordExists(targetTable, 'id', data.target_id))) {
      return {
        isValid: false,
        message: data.target_type == 1 ? '笔记不存在' : '评论不存在',
        code: RESPONSE_CODES.NOT_FOUND
      }
    }

    return { isValid: true }
  },

  beforeUpdate: async (data, id) => {
    // 获取当前记录的用户ID（updateData 只含 updateFields，不含 user_id）
    const { pool } = require('../config/config')
    const [current] = await pool.execute(
      'SELECT user_id, target_type, target_id FROM likes WHERE id = ?',
      [String(id)]
    )
    if (current.length === 0) {
      return {
        isValid: false,
        message: '点赞记录不存在',
        code: RESPONSE_CODES.NOT_FOUND
      }
    }

    const updateData = {
      user_id: current[0].user_id,
      target_type: data.target_type ?? current[0].target_type,
      target_id: data.target_id ?? current[0].target_id
    }
    await validateLikeOrFavoriteData(updateData)

    return { isValid: true }
  },

  // 自定义查询（用于管理后台的复杂查询）
  customQueries: {
    getList: async (req) => {
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 搜索条件
      let whereClause = ''
      const params = []

      if (req.query.user_display_id) {
        whereClause += whereClause ? ' AND u.user_id LIKE ?' : 'WHERE u.user_id LIKE ?'
        params.push(`%${req.query.user_display_id}%`)
      }

      if (req.query.target_type) {
        whereClause += whereClause ? ' AND l.target_type = ?' : 'WHERE l.target_type = ?'
        params.push(req.query.target_type)
      }

      if (req.query.target_id) {
        whereClause += whereClause ? ' AND l.target_id = ?' : 'WHERE l.target_id = ?'
        params.push(req.query.target_id)
      }

      // 获取总数
      const countQuery = `SELECT COUNT(*) as total FROM likes l LEFT JOIN users u ON l.user_id = u.id ${whereClause}`
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理 - 使用对象映射
      const allowedSortFields = {
        'id': 'l.id',
        'user_id': 'l.user_id',
        'created_at': 'l.created_at'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 'l.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT l.id, l.user_id, l.target_type, l.target_id, l.created_at,
               u.nickname, 
               COALESCE(u.user_id, CONCAT('user', LPAD(u.id, 3, '0'))) as user_display_id
        FROM likes l
        LEFT JOIN users u ON l.user_id = u.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [likes] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      return {
        data: likes,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

// 生成点赞CRUD处理器
const likesHandlers = createCrudHandlers(likesCrudConfig)

// 点赞路由
router.post('/likes', adminAuth, likesHandlers.create)
router.put('/likes/:id', adminAuth, likesHandlers.update)
router.delete('/likes/:id', adminAuth, likesHandlers.deleteOne)
router.delete('/likes', adminAuth, likesHandlers.deleteMany)
router.get('/likes/:id', adminAuth, likesHandlers.getOne)

router.get('/likes', adminAuth, createAdminListRoute(likesCrudConfig, { errorMessage: '获取点赞列表失败' }))

// 创建收藏
// ==================== 收藏管理（使用CRUD工厂重构） ====================

// 收藏CRUD配置
const collectionsCrudConfig = {
  table: 'collections',
  name: '收藏',
  requiredFields: ['user_id', 'post_id'],
  updateFields: ['post_id'],
  searchFields: {
    user_id: { operator: '=' },
    post_id: { operator: '=' }
  },
  allowedSortFields: ['id', 'user_id', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义验证逻辑
  beforeCreate: async (data) => {
    // 检查用户是否存在
    if (!(await recordExists('users', 'id', data.user_id))) {
      return {
        isValid: false,
        message: '用户不存在',
        code: RESPONSE_CODES.NOT_FOUND
      }
    }

    // 检查笔记是否存在
    if (!(await recordExists('posts', 'id', data.post_id))) {
      return {
        isValid: false,
        message: '笔记不存在',
        code: RESPONSE_CODES.NOT_FOUND
      }
    }

    // 检查是否已经收藏
    const { pool } = require('../config/config')
    const [existing] = await pool.execute(
      'SELECT id FROM collections WHERE user_id = ? AND post_id = ?',
      [String(data.user_id), String(data.post_id)]
    )
    if (existing.length > 0) {
      return {
        isValid: false,
        message: '已经收藏过该笔记',
        code: RESPONSE_CODES.CONFLICT
      }
    }

    return { isValid: true }
  },

  beforeUpdate: async (data) => {
    // 检查笔记是否存在
    if (data.post_id && !(await recordExists('posts', 'id', data.post_id))) {
      return {
        isValid: false,
        message: '笔记不存在',
        code: RESPONSE_CODES.NOT_FOUND
      }
    }

    return { isValid: true }
  },

  // 自定义查询（用于管理后台的复杂查询）
  customQueries: {
    getList: async (req) => {
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 搜索条件
      let whereClause = ''
      const params = []

      if (req.query.user_display_id) {
        whereClause += whereClause ? ' AND u.user_id LIKE ?' : 'WHERE u.user_id LIKE ?'
        params.push(`%${req.query.user_display_id}%`)
      }

      if (req.query.post_id) {
        whereClause += whereClause ? ' AND c.post_id = ?' : 'WHERE c.post_id = ?'
        params.push(req.query.post_id)
      }

      // 获取总数
      const countQuery = `SELECT COUNT(*) as total FROM collections c LEFT JOIN users u ON c.user_id = u.id ${whereClause}`
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理 - 使用对象映射
      const allowedSortFields = {
        'id': 'c.id',
        'user_id': 'c.user_id',
        'created_at': 'c.created_at'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 'c.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT c.id, c.user_id, c.post_id, c.created_at,
               u.nickname, 
               COALESCE(u.user_id, CONCAT('user', LPAD(u.id, 3, '0'))) as user_display_id,
               p.title as post_title
        FROM collections c
        LEFT JOIN users u ON c.user_id = u.id
        LEFT JOIN posts p ON c.post_id = p.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [collections] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      return {
        data: collections,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

// 生成收藏CRUD处理器
const collectionsHandlers = createCrudHandlers(collectionsCrudConfig)

// 收藏路由
router.post('/collections', adminAuth, collectionsHandlers.create)
router.put('/collections/:id', adminAuth, collectionsHandlers.update)
router.delete('/collections/:id', adminAuth, collectionsHandlers.deleteOne)
router.delete('/collections', adminAuth, collectionsHandlers.deleteMany)
router.get('/collections/:id', adminAuth, collectionsHandlers.getOne)

router.get('/collections', adminAuth, createAdminListRoute(collectionsCrudConfig, { errorMessage: '获取收藏列表失败' }))

// 创建关注
// ==================== 关注管理（使用CRUD工厂重构） ====================

// 关注CRUD配置
const followsCrudConfig = {
  table: 'follows',
  name: '关注',
  requiredFields: ['follower_id', 'following_id'],
  updateFields: ['following_id'],
  searchFields: {
    follower_id: { operator: '=' },
    following_id: { operator: '=' }
  },
  allowedSortFields: ['id', 'follower_id', 'following_id', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义验证逻辑
  beforeCreate: async (data) => {
    await validateFollowData(data)

    // 检查是否已经关注
    const { pool } = require('../config/config')
    const [existing] = await pool.execute(
      'SELECT id FROM follows WHERE follower_id = ? AND following_id = ?',
      [String(data.follower_id), String(data.following_id)]
    )
    if (existing.length > 0) {
      return {
        isValid: false,
        message: '已经关注过了',
        code: RESPONSE_CODES.CONFLICT
      }
    }

    return { isValid: true }
  },

  beforeUpdate: async (data, id) => {
    if (data.following_id) {
      // 获取当前记录的关注者ID
      const { pool } = require('../config/config')
      const [current] = await pool.execute('SELECT follower_id FROM follows WHERE id = ?', [String(id)])
      if (current.length === 0) {
        return {
          isValid: false,
          message: '关注记录不存在',
          code: RESPONSE_CODES.NOT_FOUND
        }
      }

      const updateData = {
        follower_id: current[0].follower_id,
        following_id: data.following_id
      }
      await validateFollowData(updateData)
    }

    return { isValid: true }
  },

  // 自定义查询（用于管理后台的复杂查询）
  customQueries: {
    getList: async (req) => {
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 搜索条件
      let whereClause = ''
      const params = []

      if (req.query.follower_display_id) {
        // 根据关注者小石榴号查找用户ID
        const userQuery = 'SELECT id FROM users WHERE COALESCE(user_id, CONCAT(\'user\', LPAD(id, 3, \'0\'))) = ?'
        const [userResult] = await pool.execute(userQuery, [req.query.follower_display_id])
        if (userResult.length > 0) {
          whereClause += whereClause ? ' AND f.follower_id = ?' : 'WHERE f.follower_id = ?'
          params.push(userResult[0].id)
        } else {
          // 如果找不到用户，返回空结果
          return {
            data: [],
            pagination: {
              page: parseInt(req.query.page) || 1,
              limit: parseInt(req.query.limit) || 20,
              total: 0,
              pages: 0
            }
          }
        }
      }

      if (req.query.following_display_id) {
        // 根据被关注者小石榴号查找用户ID
        const userQuery = 'SELECT id FROM users WHERE COALESCE(user_id, CONCAT(\'user\', LPAD(id, 3, \'0\'))) = ?'
        const [userResult] = await pool.execute(userQuery, [req.query.following_display_id])
        if (userResult.length > 0) {
          whereClause += whereClause ? ' AND f.following_id = ?' : 'WHERE f.following_id = ?'
          params.push(userResult[0].id)
        } else {
          // 如果找不到用户，返回空结果
          return {
            data: [],
            pagination: {
              page: parseInt(req.query.page) || 1,
              limit: parseInt(req.query.limit) || 20,
              total: 0,
              pages: 0
            }
          }
        }
      }

      // 获取总数
      const countQuery = `SELECT COUNT(*) as total FROM follows f ${whereClause}`
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理
      const allowedSortFields = {
        'id': 'f.id',
        'follower_id': 'f.follower_id',
        'following_id': 'f.following_id',
        'created_at': 'f.created_at'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 'f.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT f.id, f.follower_id, f.following_id, f.created_at,
               u1.nickname as follower_nickname, 
               COALESCE(u1.user_id, CONCAT('user', LPAD(u1.id, 3, '0'))) as follower_display_id,
               u2.nickname as following_nickname, 
               COALESCE(u2.user_id, CONCAT('user', LPAD(u2.id, 3, '0'))) as following_display_id
        FROM follows f
        LEFT JOIN users u1 ON f.follower_id = u1.id
        LEFT JOIN users u2 ON f.following_id = u2.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [follows] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      return {
        data: follows,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

// 生成关注CRUD处理器
const followsHandlers = createCrudHandlers(followsCrudConfig)

// 关注路由
router.post('/follows', adminAuth, followsHandlers.create)
router.put('/follows/:id', adminAuth, followsHandlers.update)
router.delete('/follows/:id', adminAuth, followsHandlers.deleteOne)
router.delete('/follows', adminAuth, followsHandlers.deleteMany)
router.get('/follows/:id', adminAuth, followsHandlers.getOne)

router.get('/follows', adminAuth, createAdminListRoute(followsCrudConfig, { errorMessage: '获取关注列表失败' }))

// 通知管理 CRUD 配置
const notificationsCrudConfig = {
  table: 'notifications',
  name: '通知',
  requiredFields: ['user_id', 'sender_id', 'type', 'title'],
  updateFields: ['user_id', 'sender_id', 'type', 'title', 'target_id', 'comment_id', 'is_read'],
  searchFields: {
    user_id: { operator: '=' },
    type: { operator: '=' },
    is_read: { operator: '=' }
  },
  allowedSortFields: ['id', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义查询（用于管理后台的复杂查询）
  customQueries: {
    getList: async (req) => {
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 搜索条件
      let whereClause = ''
      const params = []

      if (req.query.user_display_id) {
        whereClause += whereClause ? ' AND u1.user_id LIKE ?' : 'WHERE u1.user_id LIKE ?'
        params.push(`%${req.query.user_display_id}%`)
      }

      if (req.query.type) {
        whereClause += whereClause ? ' AND n.type = ?' : 'WHERE n.type = ?'
        params.push(req.query.type)
      }

      if (req.query.is_read !== undefined) {
        whereClause += whereClause ? ' AND n.is_read = ?' : 'WHERE n.is_read = ?'
        params.push(req.query.is_read)
      }

      // 获取总数
      const countQuery = `SELECT COUNT(*) as total FROM notifications n LEFT JOIN users u1 ON n.user_id = u1.id ${whereClause}`
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理 - 使用对象映射
      const allowedSortFields = {
        'id': 'n.id',
        'created_at': 'n.created_at'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 'n.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT n.id, n.user_id, n.sender_id, n.type, n.title, n.target_id, n.comment_id, n.is_read, n.created_at,
               u1.nickname as user_nickname, 
               COALESCE(u1.user_id, CONCAT('user', LPAD(u1.id, 3, '0'))) as user_display_id,
               u2.nickname as sender_nickname, 
               COALESCE(u2.user_id, CONCAT('user', LPAD(u2.id, 3, '0'))) as sender_display_id
        FROM notifications n
        LEFT JOIN users u1 ON n.user_id = u1.id
        LEFT JOIN users u2 ON n.sender_id = u2.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [notifications] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      return {
        data: notifications,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

const notificationsHandlers = createCrudHandlers(notificationsCrudConfig)

// 通知管理路由
router.post('/notifications', adminAuth, notificationsHandlers.create)
router.put('/notifications/:id', adminAuth, notificationsHandlers.update)
router.delete('/notifications/:id', adminAuth, notificationsHandlers.deleteOne)
router.delete('/notifications', adminAuth, notificationsHandlers.deleteMany)
router.get('/notifications/:id', adminAuth, notificationsHandlers.getOne)

router.get('/notifications', adminAuth, createAdminListRoute(notificationsCrudConfig, { errorMessage: '获取通知列表失败' }))

// 会话管理 CRUD 配置
const sessionsCrudConfig = {
  table: 'user_sessions',
  name: '会话',
  requiredFields: ['user_id'],
  updateFields: ['user_agent', 'is_active'],
  searchFields: {
    user_id: { operator: '=' },
    is_active: { operator: '=' }
  },
  allowedSortFields: ['id', 'is_active', 'expires_at', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义创建前验证
  beforeCreate: async (data) => {
    await validateUserExists(data.user_id)

    // 生成refresh_token
    const crypto = require('crypto')
    data.refresh_token = crypto.randomBytes(32).toString('hex')

    // 设置过期时间（30天）
    const expires_at = new Date()
    expires_at.setDate(expires_at.getDate() + 30)
    data.expires_at = expires_at

    // 设置默认值
    data.user_agent = data.user_agent || ''
    data.is_active = data.is_active ? 1 : 0

    return { isValid: true }
  },

  // 自定义查询
  customQueries: {
    getList: async (req) => {
      const { pool } = require('../config/config')
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 构建搜索条件
      let whereClause = ''
      const params = []

      if (req.query.user_display_id) {
        whereClause += whereClause ? ' AND u.user_id LIKE ?' : 'WHERE u.user_id LIKE ?'
        params.push(`%${req.query.user_display_id}%`)
      }

      if (req.query.is_active !== undefined && req.query.is_active !== '') {
        whereClause += whereClause ? ' AND s.is_active = ?' : 'WHERE s.is_active = ?'
        params.push(req.query.is_active)
      }



      // 获取总数
      const countQuery = `SELECT COUNT(*) as total FROM user_sessions s LEFT JOIN users u ON s.user_id = u.id ${whereClause}`
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理 - 使用对象映射
      const allowedSortFields = {
        'id': 's.id',
        'is_active': 's.is_active',
        'expires_at': 's.expires_at',
        'created_at': 's.created_at'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 's.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT s.id, s.user_id, s.refresh_token, s.user_agent, s.is_active, s.expires_at, s.created_at,
               u.nickname, 
               COALESCE(u.user_id, CONCAT('user', LPAD(u.id, 3, '0'))) as user_display_id
        FROM user_sessions s
        LEFT JOIN users u ON s.user_id = u.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [sessions] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      return {
        data: sessions,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

const sessionsHandlers = createCrudHandlers(sessionsCrudConfig)

// 会话管理路由
router.post('/sessions', adminAuth, sessionsHandlers.create)

router.put('/sessions/:id', adminAuth, sessionsHandlers.update)
router.delete('/sessions/:id', adminAuth, sessionsHandlers.deleteOne)
router.delete('/sessions', adminAuth, sessionsHandlers.deleteMany)
router.get('/sessions/:id', adminAuth, sessionsHandlers.getOne)

router.get('/sessions', adminAuth, createAdminListRoute(sessionsCrudConfig, { errorMessage: '获取会话列表失败' }))

// 管理员会话管理 CRUD 配置
const adminSessionsCrudConfig = {
  table: 'admin_sessions',
  name: '管理员会话',
  requiredFields: ['admin_id'],
  updateFields: ['user_agent', 'is_active'],
  searchFields: {
    admin_id: { operator: '=' },
    is_active: { operator: '=' }
  },
  allowedSortFields: ['id', 'is_active', 'expires_at', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义查询
  customQueries: {
    getList: async (req) => {
      const { pool } = require('../config/config')
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 构建搜索条件
      let whereClause = ''
      const params = []

      if (req.query.username) {
        whereClause += whereClause ? ' AND a.username LIKE ?' : 'WHERE a.username LIKE ?'
        params.push(`%${req.query.username}%`)
      }

      if (req.query.is_active !== undefined && req.query.is_active !== '') {
        whereClause += whereClause ? ' AND s.is_active = ?' : 'WHERE s.is_active = ?'
        params.push(req.query.is_active)
      }

      // 获取总数
      const countQuery = `SELECT COUNT(*) as total FROM admin_sessions s LEFT JOIN admin a ON s.admin_id = a.id ${whereClause}`
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理 - 使用对象映射
      const allowedSortFields = {
        'id': 's.id',
        'is_active': 's.is_active',
        'expires_at': 's.expires_at',
        'created_at': 's.created_at'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 's.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据
      const dataQuery = `
        SELECT s.id, s.admin_id, s.refresh_token, s.user_agent, s.is_active, s.expires_at, s.created_at,
               a.username
        FROM admin_sessions s
        LEFT JOIN admin a ON s.admin_id = a.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [sessions] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      return {
        data: sessions,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    }
  }
}

const adminSessionsHandlers = createCrudHandlers(adminSessionsCrudConfig)

// 管理员会话管理路由
router.post('/admin-sessions', adminAuth, adminSessionsHandlers.create)
router.put('/admin-sessions/:id', adminAuth, adminSessionsHandlers.update)
router.delete('/admin-sessions/:id', adminAuth, adminSessionsHandlers.deleteOne)
router.delete('/admin-sessions', adminAuth, adminSessionsHandlers.deleteMany)
router.get('/admin-sessions/:id', adminAuth, adminSessionsHandlers.getOne)
router.get('/admin-sessions', adminAuth, createAdminListRoute(adminSessionsCrudConfig, { errorMessage: '获取管理员会话列表失败' }))



// ===== USERS CRUD (使用工厂模式) =====
const usersCrudConfig = {
  table: 'users',
  name: '用户',
  requiredFields: ['user_id', 'nickname'],
  updateFields: ['user_id', 'nickname', 'avatar', 'bio', 'location', 'is_active', 'gender', 'zodiac_sign', 'mbti', 'education', 'major', 'interests'],
  uniqueFields: ['user_id'],
  cascadeRules: [
    { table: 'posts', field: 'user_id' },
    { table: 'comments', field: 'user_id' },
    { table: 'likes', field: 'user_id' },
    { table: 'collections', field: 'user_id' },
    { table: 'follows', field: 'follower_id' },
    { table: 'follows', field: 'following_id' },
    { table: 'notifications', field: 'user_id' },
    { table: 'user_sessions', field: 'user_id' }
  ],
  searchFields: {
    user_id: { operator: 'LIKE' },
    nickname: { operator: 'LIKE' },
    location: { operator: 'LIKE' },
    is_active: { operator: '=' }
  },
  allowedSortFields: ['id', 'fans_count', 'like_count', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 自定义数据处理
  beforeCreate: async (data) => {
    // 处理interests字段（转换为JSON字符串）
    if (data.interests) {
      data.interests = Array.isArray(data.interests) ? JSON.stringify(data.interests) : data.interests
    }

    // 设置默认值
    // 如果没有提供密码，设置默认哈希密码（123456的SHA256哈希值）
    if (!data.password) {
      // 使用MySQL的SHA2函数生成默认密码的哈希值
      const [result] = await pool.execute('SELECT SHA2(?, 256) as hashed_password', [String('123456')])
      data.password = result[0].hashed_password
    } else {
      // 如果提供了密码，进行哈希处理
      const [result] = await pool.execute('SELECT SHA2(?, 256) as hashed_password', [String(data.password)])
      data.password = result[0].hashed_password
    }
    data.avatar = data.avatar || ''
    data.bio = data.bio || ''
    data.location = data.location || ''
    data.is_active = data.is_active ? 1 : 0

    return { isValid: true }
  },

  beforeUpdate: async (data) => {
    // 处理interests字段（转换为JSON字符串）
    if (data.interests) {
      data.interests = Array.isArray(data.interests) ? JSON.stringify(data.interests) : data.interests
    }

    // 处理is_active字段
    if (data.is_active !== undefined) {
      data.is_active = data.is_active ? 1 : 0
    }

    return { isValid: true }
  },

  // 自定义查询，关联用户封禁状态
  customQueries: {
    getList: async (req) => {
      const page = parseInt(req.query.page) || 1
      const limit = parseInt(req.query.limit) || 20
      const offset = (page - 1) * limit

      // 搜索条件
      let whereClause = ''
      const params = []

      if (req.query.user_id) {
        whereClause += ' WHERE u.user_id LIKE ?'
        params.push(`%${req.query.user_id}%`)
      }

      if (req.query.nickname) {
        whereClause += whereClause ? ' AND u.nickname LIKE ?' : ' WHERE u.nickname LIKE ?'
        params.push(`%${req.query.nickname}%`)
      }

      if (req.query.location) {
        whereClause += whereClause ? ' AND u.location LIKE ?' : ' WHERE u.location LIKE ?'
        params.push(`%${req.query.location}%`)
      }

      if (req.query.is_active !== undefined && req.query.is_active !== '') {
        whereClause += whereClause ? ' AND u.is_active = ?' : ' WHERE u.is_active = ?'
        params.push(req.query.is_active)
      }

      if (req.query.ban_status !== undefined && req.query.ban_status !== '') {
        const banStatus = req.query.ban_status
        if (banStatus === 'normal') {
          // 正常状态：没有活跃的封禁记录
          whereClause += whereClause ? ' AND ub.user_id IS NULL' : ' WHERE ub.user_id IS NULL'
        } else if (banStatus === 'banned') {
          // 封禁状态：有活跃的封禁记录
          whereClause += whereClause ? ' AND ub.user_id IS NOT NULL' : ' WHERE ub.user_id IS NOT NULL'
        }
      }

      // 获取总数（使用子查询确保计数准确）
      const countQuery = `
        SELECT COUNT(*) as total 
        FROM users u
        LEFT JOIN (
          SELECT user_id
          FROM user_ban
          WHERE id IN (
            SELECT MAX(id)
            FROM user_ban
            WHERE status IN (0, 3)
            GROUP BY user_id
          )
        ) ub ON u.id = ub.user_id
        ${whereClause}
      `
      const [countResult] = await pool.execute(countQuery, params)
      const total = countResult[0].total

      // 排序处理
      const allowedSortFields = {
        'id': 'u.id',
        'user_id': 'u.user_id',
        'nickname': 'u.nickname',
        'fans_count': 'u.fans_count',
        'like_count': 'u.like_count',
        'created_at': 'u.created_at'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[req.query.sortField] || 'u.created_at'
      const validSortOrder = allowedSortOrders[req.query.sortOrder?.toLowerCase()] || 'DESC'
      const orderClause = `ORDER BY ${validSortField} ${validSortOrder}`

      // 获取数据（使用子查询只获取每个用户最新的封禁记录）
      const dataQuery = `
        SELECT u.id,
               u.user_id,
               u.nickname,
               u.email,
               u.avatar,
               u.bio,
               u.location,
               u.follow_count,
               u.fans_count,
               u.like_count,
               u.is_active,
               u.last_login_at,
               u.created_at,
               u.updated_at,
               u.gender,
               u.zodiac_sign,
               u.mbti,
               u.education,
               u.major,
               u.interests,
               COALESCE(uv.type, 0) as verified,
               uv.title as verified_title,
               COALESCE(ub.status, -1) as ban_status,
               ub.reason as ban_reason,
               ub.end_time as ban_end_time,
               ub.created_at as ban_created_at
        FROM users u
        LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
        LEFT JOIN (
          SELECT user_id, status, reason, end_time, created_at
          FROM user_ban
          WHERE id IN (
            SELECT MAX(id)
            FROM user_ban
            WHERE status IN (0, 3)
            GROUP BY user_id
          )
        ) ub ON u.id = ub.user_id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `
      const [users] = await pool.execute(dataQuery, [...params, String(limit), String(offset)])

      // 处理用户数据
      for (let user of users) {
        // 处理interests字段
        if (user.interests) {
          try {
            user.interests = JSON.parse(user.interests)
          } catch (e) {
            user.interests = null
          }
        }

        // 合并封禁状态为完整状态文本
        if (user.ban_status === -1) {
          user.ban_status_display = '正常'
        } else if (user.ban_status === 0) {
          user.ban_status_display = '封禁中'
        } else if (user.ban_status === 3) {
          user.ban_status_display = '永久封禁'
        } else {
          user.ban_status_display = '正常'
        }
      }

      return {
        data: users,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    },

    getOne: async (req) => {
      const userId = req.params.id

      const [userResult] = await pool.execute(`
        SELECT u.id,
               u.user_id,
               u.nickname,
               u.email,
               u.avatar,
               u.bio,
               u.location,
               u.follow_count,
               u.fans_count,
               u.like_count,
               u.is_active,
               u.last_login_at,
               u.created_at,
               u.updated_at,
               u.gender,
               u.zodiac_sign,
               u.mbti,
               u.education,
               u.major,
               u.interests,
               COALESCE(uv.type, 0) as verified,
               uv.title as verified_title,
               COALESCE(ub.status, -1) as ban_status,
               ub.reason as ban_reason,
               ub.end_time as ban_end_time,
               ub.created_at as ban_created_at
        FROM users u
        LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
        LEFT JOIN (
          SELECT user_id, status, reason, end_time, created_at
          FROM user_ban
          WHERE id IN (
            SELECT MAX(id)
            FROM user_ban
            WHERE status IN (0, 3)
            GROUP BY user_id
          )
        ) ub ON u.id = ub.user_id
        WHERE u.id = ?
      `, [String(userId)])

      if (userResult.length === 0) {
        return null
      }

      const user = userResult[0]

      // 处理interests字段
      if (user.interests) {
        try {
          user.interests = JSON.parse(user.interests)
        } catch (e) {
          user.interests = null
        }
      }

      // 合并封禁状态为完整状态文本
      if (user.ban_status === -1) {
        user.ban_status_display = '正常'
      } else if (user.ban_status === 0) {
        user.ban_status_display = '封禁中'
      } else if (user.ban_status === 3) {
        user.ban_status_display = '永久封禁'
      } else {
        user.ban_status_display = '正常'
      }

      return user
    }
  }
}

const usersHandlers = createCrudHandlers(usersCrudConfig)

// 用户CRUD路由
router.post('/users', adminAuth, usersHandlers.create)
router.put('/users/:id', adminAuth, usersHandlers.update)
router.delete('/users/:id', adminAuth, usersHandlers.deleteOne)
router.delete('/users', adminAuth, usersHandlers.deleteMany)
router.get('/users/:id', adminAuth, async (req, res) => {
  try {
    const result = await usersCrudConfig.customQueries.getOne(req)
    if (!result) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '用户不存在'
      })
    }
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: result
    })
  } catch (error) {
    console.error('获取用户详情失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取用户详情失败'
    })
  }
})
router.get('/users', adminAuth, createAdminListRoute(usersCrudConfig, { errorMessage: '获取用户列表失败' }))

// 更新用户is_active状态的辅助函数
async function updateUserActiveStatus(userId, active, operatorId) {
  try {
    await pool.execute(
      'UPDATE users SET is_active = ? WHERE id = ?',
      [active ? 1 : 0, String(userId)]
    )
    console.log(`用户 ${userId} 的is_active状态已更新为 ${active ? 1 : 0}，操作人：${operatorId}`)
  } catch (error) {
    console.error('更新用户is_active状态失败:', error)
    throw error
  }
}

// 撤销现有封禁记录的辅助函数
async function revokeExistingBans(userId, operatorId) {
  try {
    // 检查是否已经有未解除的封禁记录
    const [existingBan] = await pool.execute(
      'SELECT id FROM user_ban WHERE user_id = ? AND status IN (0, 3)',
      [String(userId)]
    )

    // 如果有未解除的封禁记录，先将其状态改为"封禁撤销"
    if (existingBan.length > 0) {
      const updatePromises = existingBan.map(ban =>
        pool.execute(
          'UPDATE user_ban SET status = 4, operator = ? WHERE id = ?',
          [operatorId, ban.id]
        )
      )
      await Promise.all(updatePromises)

      console.log(`用户 ${userId} 的 ${existingBan.length} 条现有封禁记录已被撤销，操作人：${operatorId}`)

      // 恢复用户的is_active为1
      await updateUserActiveStatus(userId, true, operatorId)
    }

    return existingBan.length > 0
  } catch (error) {
    console.error('撤销现有封禁记录失败:', error)
    throw error
  }
}

// 用户封禁操作
router.post('/users/:id/ban', adminAuth, async (req, res) => {
  try {
    const userId = req.params.id
    const { reason, end_time } = req.body
    const adminId = req.user?.id || 0

    console.log(`开始封禁用户 ${userId}，操作人：${adminId}`)

    // 检查用户是否存在
    const [userResult] = await pool.execute('SELECT id FROM users WHERE id = ?', [String(userId)])
    if (userResult.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '用户不存在'
      })
    }

    // 撤销现有封禁记录
    await revokeExistingBans(userId, adminId)

    // 处理封禁数据
    const data = {
      user_id: userId,
      reason,
      end_time,

      status: 0
    }

    // 验证状态值
    const validStatuses = [0, 1, 2, 3, 4]
    const statusNum = data.status !== undefined ? Number(data.status) : 0
    if (!validStatuses.includes(statusNum)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        code: RESPONSE_CODES.VALIDATION_ERROR,
        message: '无效的状态值'
      })
    }

    // 设置状态值
    data.status = statusNum

    // 处理时间
    if (!data.end_time || data.end_time === '' || data.end_time === 'null' || data.end_time === 'undefined') {
      data.end_time = null
      // 无时间时，状态自动改为3（永久封禁）
      data.status = 3
    } else {
      // 有时间时，转换ISO格式的日期时间字符串为MySQL兼容格式
      if (typeof data.end_time === 'string' && data.end_time.includes('T')) {
        const date = new Date(data.end_time)
        data.end_time = date.toISOString().slice(0, 19).replace('T', ' ')
      }
      // 有时间时，状态自动改为0（封禁中）
      data.status = 0
    }

    // 设置操作人ID
    data.operator = adminId

    // 创建新的封禁记录
    await pool.execute(
      'INSERT INTO user_ban (user_id, reason, end_time, status, operator) VALUES (?, ?, ?, ?, ?)',
      [String(data.user_id), data.reason, data.end_time, data.status, String(data.operator)]
    )

    console.log(`用户 ${userId} 封禁记录已创建`)

    // 更新用户的is_active为0（限制登录）
    await updateUserActiveStatus(userId, false, adminId)

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '用户封禁成功'
    })
  } catch (error) {
    console.error('封禁用户失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '封禁用户失败'
    })
  }
})

// 解封用户的辅助函数
async function unbanUser(userId, operatorId) {
  try {
    // 查找用户的活跃封禁记录
    const [banResult] = await pool.execute(
      'SELECT id FROM user_ban WHERE user_id = ? AND status IN (0, 3)',
      [String(userId)]
    )

    if (banResult.length === 0) {
      throw new Error('该用户没有活跃的封禁记录')
    }

    // 更新所有活跃封禁记录为管理员解封
    const updatePromises = banResult.map(ban =>
      pool.execute(
        'UPDATE user_ban SET status = 1, operator = ? WHERE id = ?',
        [String(operatorId), ban.id]
      )
    )
    await Promise.all(updatePromises)

    console.log(`用户 ${userId} 的 ${banResult.length} 条封禁记录已被解封，操作人：${operatorId}`)

    // 恢复用户的is_active为1
    await updateUserActiveStatus(userId, true, operatorId)

    return {
      banCount: banResult.length
    }
  } catch (error) {
    console.error('解封用户失败:', error)
    throw error
  }
}

// 用户解封操作
router.post('/users/:id/unban', adminAuth, async (req, res) => {
  try {
    const userId = req.params.id
    const adminId = req.user?.id || 0

    console.log(`开始解封用户 ${userId}，操作人：${adminId}`)

    // 检查用户是否存在
    const [userResult] = await pool.execute('SELECT id FROM users WHERE id = ?', [String(userId)])
    if (userResult.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '用户不存在'
      })
    }

    // 执行解封操作
    await unbanUser(userId, adminId)

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '用户已成功解封'
    })
  } catch (error) {
    if (error.message === '该用户没有活跃的封禁记录') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        code: RESPONSE_CODES.VALIDATION_ERROR,
        message: error.message
      })
    }
    console.error('解封用户失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '解封用户失败'
    })
  }
})

// ===== ADMINS CRUD (使用工厂模式) =====
const adminsCrudConfig = {
  table: 'admin',
  name: '管理员',
  requiredFields: ['username', 'password'],
  updateFields: ['password'],
  uniqueFields: ['username'],
  searchFields: {
    username: { operator: 'LIKE' }
  },
  allowedSortFields: ['username', 'created_at'],
  defaultOrderBy: 'created_at DESC',

  // 创建前的自定义处理
  beforeCreate: async (data) => {
    // 对密码进行哈希加密
    if (data.password) {
      const [hashResult] = await pool.execute('SELECT SHA2(?, 256) as hashed_password', [data.password])
      data.password = hashResult[0].hashed_password
    }
    return { isValid: true }
  },

  // 更新前的自定义处理
  beforeUpdate: async (data) => {
    // 如果更新密码，进行哈希加密
    if (data.password) {
      const [hashResult] = await pool.execute('SELECT SHA2(?, 256) as hashed_password', [data.password])
      data.password = hashResult[0].hashed_password
    }
    return { isValid: true }
  },

  // 删除前的自定义校验：不允许删除当前登录的管理员账号
  beforeDelete: async (id, req) => {
    if (String(id) === String(req.user?.id)) {
      return { isValid: false, message: '不能删除当前登录的管理员账号' }
    }
    return { isValid: true }
  }
}

const adminsHandlers = createCrudHandlers(adminsCrudConfig)

// 管理员CRUD路由
router.post('/admins', adminAuth, adminsHandlers.create)
router.put('/admins/:id', adminAuth, adminsHandlers.update)
router.delete('/admins/:id', adminAuth, adminsHandlers.deleteOne)
router.delete('/admins', adminAuth, adminsHandlers.deleteMany)
router.get('/admins/:id', adminAuth, adminsHandlers.getOne)
router.get('/admins', adminAuth, adminsHandlers.getList)

// 监控页面API - 获取最近动态
router.get('/monitor/activities', adminAuth, async (req, res) => {
  try {
    const activities = []

    // 获取最近10个新注册用户
    const [newUsers] = await pool.execute(
      `SELECT id, user_id, nickname, avatar, created_at, 'user_register' as type
       FROM users
       ORDER BY created_at DESC
       LIMIT ?`,
      ['10']
    )

    // 获取最近10篇发布的笔记
    const [newPosts] = await pool.execute(
      `SELECT p.id, p.title, p.created_at, u.user_id, u.nickname, u.avatar, 'post_publish' as type
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
       WHERE p.status = 0
       ORDER BY p.created_at DESC
       LIMIT ?`,
      ['10']
    )

    // 获取最近10条评论
    const [newComments] = await pool.execute(
      `SELECT c.id, c.content, c.post_id, c.created_at, u.user_id, u.nickname, u.avatar, p.title as post_title, 'comment_publish' as type
       FROM comments c
       LEFT JOIN users u ON c.user_id = u.id
       LEFT JOIN posts p ON c.post_id = p.id
       ORDER BY c.created_at DESC
       LIMIT ?`,
      ['10']
    )

    // 合并所有动态
    newUsers.forEach(user => {
      activities.push({
        id: `user_${user.id}`,
        type: 'user_register',
        user_id: user.user_id,
        nickname: user.nickname,
        avatar: user.avatar,
        title: `新用户注册`,
        content: `用户 ${user.nickname} 注册了账号`,
        target_id: user.id,
        created_at: user.created_at
      })
    })

    newPosts.forEach(post => {
      activities.push({
        id: `post_${post.id}`,
        type: 'post_publish',
        user_id: post.user_id,
        nickname: post.nickname,
        avatar: post.avatar,
        title: post.title,
        content: `发布了笔记《${post.title}》`,
        target_id: post.id,
        created_at: post.created_at
      })
    })

    newComments.forEach(comment => {
      activities.push({
        id: comment.id,
        type: 'comment_publish',
        user_id: comment.user_id,
        nickname: comment.nickname,
        avatar: comment.avatar,
        title: comment.post_title,
        content: comment.content, // 原始评论内容，用于CommentImage组件渲染
        description: `在《${comment.post_title}》中发表了评论`,
        target_id: comment.post_id,
        created_at: comment.created_at
      })
    })

    // 按时间降序排序
    activities.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '获取动态成功',
      data: activities
    })
  } catch (error) {
    console.error('获取监控动态失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取动态失败',
      error: error.message
    })
  }
})

// 认证审核（verification-audit）CRUD 配置
// 数据表为 user_verification，与笔记审核（posts-audit）、评论审核（comments-audit）是相互独立的审核队列
const verificationAuditCrudConfig = {
  table: 'user_verification',
  name: '认证管理',
  requiredFields: ['user_id', 'type', 'real_name', 'id_card'],
  updateFields: ['type', 'status', 'real_name', 'id_card', 'contact_name', 'contact_phone', 'title', 'description'],
  searchFields: {
    user_id: { operator: '=' },
    type: { operator: '=' },
    status: { operator: '=' },
    user_display_id: { operator: '=' }
  },
  allowedSortFields: ['id', 'created_at', 'status'],
  defaultOrderBy: 'created_at DESC',

  // 创建后在audit表添加审核记录
  afterCreate: async (id, data, req) => {
    const { user_id, type } = data
    await pool.execute(
      'INSERT INTO audit (type, target_id, status, created_at) VALUES (?, ?, 0, NOW())',
      [type.toString(), user_id.toString()]
    )
  },

  // 自定义查询，从user_verification表获取数据
  customQueries: {
    getList: async (req) => {
      const { page = 1, limit = 10, sortBy = 'created_at', sortOrder = 'DESC', ...filters } = req.query
      const offset = (page - 1) * limit

      // 构建查询条件
      let whereClause = 'WHERE 1=1'
      const queryParams = []

      // 处理筛选条件
      if (filters.user_id) {
        whereClause += ` AND uv.user_id = ?`
        queryParams.push(filters.user_id)
      }

      if (filters.user_display_id) {
        whereClause += ` AND u.user_id LIKE ?`
        queryParams.push(`%${filters.user_display_id}%`)
      }

      if (filters.type) {
        whereClause += ` AND uv.type = ?`
        queryParams.push(filters.type)
      }

      if (filters.status !== undefined && filters.status !== '') {
        whereClause += ` AND uv.status = ?`
        queryParams.push(parseInt(filters.status))
      }

      // 构建排序
      const validSortFields = ['id', 'created_at', 'status']
      const sortField = validSortFields.includes(sortBy) ? sortBy : 'created_at'
      const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC'

      // 查询数据
      const dataQuery = `
        SELECT 
          uv.id,
          uv.user_id,
          uv.type,
          uv.status,
          uv.real_name,
          uv.id_card,
          uv.contact_name,
          uv.contact_phone,
          uv.title,
          uv.description,
          uv.created_at,
          u.user_id as user_display_id,
          u.nickname,
          u.avatar
        FROM user_verification uv
        LEFT JOIN users u ON uv.user_id = u.id
        ${whereClause}
        ORDER BY uv.${sortField} ${order}
        LIMIT ? OFFSET ?
      `

      // 查询总数
      const countQuery = `
        SELECT COUNT(*) as total
        FROM user_verification uv
        LEFT JOIN users u ON uv.user_id = u.id
        ${whereClause}
      `

      queryParams.push(parseInt(limit), offset)

      const [dataResult, countResult] = await Promise.all([
        pool.query(dataQuery, queryParams),
        pool.query(countQuery, queryParams.slice(0, -2))
      ])

      return {
        data: dataResult[0],
        total: parseInt(countResult[0][0].total),
        page: parseInt(page),
        limit: parseInt(limit)
      }
    },

    getOne: async (req) => {
      const { id } = req.params

      const query = `
        SELECT 
          uv.id,
          uv.user_id,
          uv.type,
          uv.status,
          uv.real_name,
          uv.id_card,
          uv.contact_name,
          uv.contact_phone,
          uv.title,
          uv.description,
          uv.created_at,
          u.user_id as user_display_id,
          u.nickname,
          u.avatar
        FROM user_verification uv
        LEFT JOIN users u ON uv.user_id = u.id
        WHERE uv.id = ?
      `

      const result = await pool.query(query, [id])
      return result[0][0] || null
    }
  }
}

const verificationAuditHandlers = createCrudHandlers(verificationAuditCrudConfig)

// 认证审核（verification-audit）路由
// 显式使用 verification-audit 前缀，避免与笔记审核（posts-audit）、评论审核（comments-audit）混淆
router.post('/verification-audit', adminAuth, verificationAuditHandlers.create)
router.put('/verification-audit/:id', adminAuth, verificationAuditHandlers.update)
router.delete('/verification-audit/:id', adminAuth, verificationAuditHandlers.deleteOne)
router.delete('/verification-audit', adminAuth, verificationAuditHandlers.deleteMany)

// 认证审核统计（必须注册在 /verification-audit/:id 之前，避免 stats 被当作 :id 拦截）
router.get('/verification-audit/stats', adminAuth, async (req, res) => {
  try {
    const [[pendingRow]] = await pool.execute('SELECT COUNT(*) AS pending FROM user_verification WHERE status = 0')
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        pending: Number(pendingRow.pending) || 0
      }
    })
  } catch (error) {
    console.error('获取认证审核统计失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取认证审核统计失败'
    })
  }
})

router.get('/verification-audit/:id', adminAuth, async (req, res) => {
  try {
    const result = await verificationAuditCrudConfig.customQueries.getOne(req)
    if (!result) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '认证记录不存在'
      })
    }
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '获取认证记录成功',
      data: result
    })
  } catch (error) {
    console.error('获取认证记录失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取认证记录失败',
      error: error.message
    })
  }
})

router.get('/verification-audit', adminAuth, createAdminListRoute(verificationAuditCrudConfig, {
  successMessage: '获取认证列表成功',
  errorMessage: '获取认证列表失败',
  includeError: true
}))

// 审核通过
router.put('/verification-audit/:id/approve', adminAuth, async (req, res) => {
  try {
    const { id } = req.params
    const { remark } = req.body
    const adminId = req.user.id

    // 获取认证记录信息
    const [verificationResult] = await pool.query('SELECT user_id, type FROM user_verification WHERE id = ?', [id])
    if (verificationResult.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '认证记录不存在'
      })
    }

    const { user_id, type } = verificationResult[0]

    // 事务必须绑定同一个池连接；pool.query 每次可能取到不同连接，不能用于事务
    const connection = await pool.getConnection()
    try {
      await connection.beginTransaction()

      // 更新认证状态为通过 (1)
      await connection.execute('UPDATE user_verification SET status = 1 WHERE id = ?', [id])

      // 认证标识由接口从 user_verification 表派生，无需再同步 users 表

      // 更新audit表中的审核记录
      await connection.execute(
        'UPDATE audit SET status = 1, admin_id = ?, audit_time = NOW() WHERE type = ? AND target_id = ? AND status = 0',
        [adminId, type, user_id]
      )

      await connection.commit()

      res.json({
        code: RESPONSE_CODES.SUCCESS,
        message: '审核通过成功'
      })
    } catch (error) {
      await connection.rollback()
      throw error
    } finally {
      connection.release()
    }
  } catch (error) {
    console.error('审核通过失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '审核通过失败',
      error: error.message
    })
  }
})

// 拒绝申请
router.put('/verification-audit/:id/reject', adminAuth, async (req, res) => {
  try {
    const { id } = req.params
    const { remark } = req.body
    const adminId = req.user.id

    // 获取认证记录信息
    const [verificationResult] = await pool.query('SELECT user_id, type FROM user_verification WHERE id = ?', [id])
    if (verificationResult.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '认证记录不存在'
      })
    }

    const { user_id, type } = verificationResult[0]

    // 事务必须绑定同一个池连接；pool.query 每次可能取到不同连接，不能用于事务
    const connection = await pool.getConnection()
    try {
      await connection.beginTransaction()

      // 更新认证状态为拒绝 (2)
      await connection.execute('UPDATE user_verification SET status = 2 WHERE id = ?', [id])

      // 认证标识由接口从 user_verification 表派生，拒绝后自动变为未认证

      // 更新audit表中的审核记录
      await connection.execute(
        'UPDATE audit SET status = 2, admin_id = ?, audit_time = NOW() WHERE type = ? AND target_id = ? AND status = 0',
        [adminId, type, user_id]
      )

      await connection.commit()

      res.json({
        code: RESPONSE_CODES.SUCCESS,
        message: '拒绝申请成功'
      })
    } catch (error) {
      await connection.rollback()
      throw error
    } finally {
      connection.release()
    }
  } catch (error) {
    console.error('拒绝申请失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '拒绝申请失败',
      error: error.message
    })
  }
})

// Categories CRUD 配置
const categoriesCrudConfig = {
  table: 'categories',
  name: '分类',
  requiredFields: ['name', 'category_title'],
  updateFields: ['name', 'category_title'],
  uniqueFields: ['name', 'category_title'],
  cascadeRules: [
    { table: 'posts', field: 'category_id' }
  ],
  searchFields: {
    name: { operator: 'LIKE' },
    category_title: { operator: 'LIKE' }
  },
  allowedSortFields: ['id', 'name', 'created_at'],
  defaultOrderBy: 'id ASC',

  // 创建前的自定义验证
  beforeCreate: async (data) => {
    const { name, category_title } = data

    if (!name || name.trim() === '') {
      return { isValid: false, message: '分类名称不能为空' }
    }

    if (!category_title || category_title.trim() === '') {
      return { isValid: false, message: '分类英文标题不能为空' }
    }

    // 检查分类名称是否已存在
    const [existingName] = await pool.execute(
      'SELECT id FROM categories WHERE name = ?',
      [name.trim()]
    )

    if (existingName.length > 0) {
      return { isValid: false, message: '分类名称已存在' }
    }

    // 检查分类英文标题是否已存在
    const [existingTitle] = await pool.execute(
      'SELECT id FROM categories WHERE category_title = ?',
      [category_title.trim()]
    )

    if (existingTitle.length > 0) {
      return { isValid: false, message: '分类英文标题已存在' }
    }

    // 清理数据
    data.name = name.trim()
    data.category_title = category_title.trim()

    return { isValid: true }
  },

  // 更新前的自定义验证
  beforeUpdate: async (data, id, req) => {
    const { name, category_title } = data

    if (name && name.trim() === '') {
      return { isValid: false, message: '分类名称不能为空' }
    }

    if (category_title && category_title.trim() === '') {
      return { isValid: false, message: '分类英文标题不能为空' }
    }

    if (name) {
      // 检查分类名称是否已存在（排除当前记录）
      const [existingName] = await pool.execute(
        'SELECT id FROM categories WHERE name = ? AND id != ?',
        [name.trim(), id]
      )

      if (existingName.length > 0) {
        return { isValid: false, message: '分类名称已存在' }
      }

      data.name = name.trim()
    }

    if (category_title) {
      // 检查分类英文标题是否已存在（排除当前记录）
      const [existingTitle] = await pool.execute(
        'SELECT id FROM categories WHERE category_title = ? AND id != ?',
        [category_title.trim(), id]
      )

      if (existingTitle.length > 0) {
        return { isValid: false, message: '分类英文标题已存在' }
      }

      data.category_title = category_title.trim()
    }

    return { isValid: true }
  },

  // 删除前检查
  beforeDelete: async (id) => {
    // 检查是否有笔记使用此分类
    const [posts] = await pool.execute(
      'SELECT COUNT(*) as count FROM posts WHERE category_id = ?',
      [id]
    )

    if (posts[0].count > 0) {
      return { isValid: false, message: `该分类下还有 ${posts[0].count} 篇笔记，无法删除` }
    }

    return { isValid: true }
  },

  // 批量删除前检查
  beforeDeleteMany: async (ids) => {
    const placeholders = ids.map(() => '?').join(',')
    const [posts] = await pool.execute(
      `SELECT category_id, COUNT(*) as count FROM posts WHERE category_id IN (${placeholders}) GROUP BY category_id`,
      ids
    )

    if (posts.length > 0) {
      const categoryIds = posts.map(p => p.category_id).join(', ')
      return { isValid: false, message: `分类 ${categoryIds} 下还有笔记，无法删除` }
    }

    return { isValid: true }
  },

  customQueries: {
    create: async (req) => {
      const { name, category_title } = req.body;

      if (!name || name.trim() === '') {
        throw new Error('分类名称不能为空');
      }

      if (!category_title || category_title.trim() === '') {
        throw new Error('分类英文标题不能为空');
      }

      // 检查分类名称是否已存在
      const [existingName] = await pool.execute(
        'SELECT id FROM categories WHERE name = ?',
        [name.trim()]
      );

      if (existingName.length > 0) {
        throw new Error('分类名称已存在');
      }

      // 检查分类英文标题是否已存在
      const [existingTitle] = await pool.execute(
        'SELECT id FROM categories WHERE category_title = ?',
        [category_title.trim()]
      );

      if (existingTitle.length > 0) {
        throw new Error('分类英文标题已存在');
      }

      // 创建分类
      const [result] = await pool.execute(
        'INSERT INTO categories (name, category_title) VALUES (?, ?)',
        [name.trim(), category_title.trim()]
      );

      return {
        id: result.insertId,
        name: name.trim(),
        category_title: category_title.trim()
      };
    },

    getList: async (req) => {
      const { page = 1, limit = 10, sortField = 'id', sortOrder = 'asc', name, category_title } = req.query
      const offset = (parseInt(page) - 1) * parseInt(limit)

      // 构建WHERE条件
      const conditions = []
      const queryParams = []

      if (name && typeof name === 'string' && name.trim()) {
        conditions.push('c.name LIKE ?')
        queryParams.push(`%${name.trim()}%`)
      }

      if (category_title && typeof category_title === 'string' && category_title.trim()) {
        conditions.push('c.category_title LIKE ?')
        queryParams.push(`%${category_title.trim()}%`)
      }

      const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''

      // 使用对象映射验证排序字段
      const allowedSortFields = {
        'id': 'c.id',
        'name': 'c.name',
        'category_title': 'c.category_title',
        'created_at': 'c.created_at',
        'post_count': 'post_count'
      }

      const allowedSortOrders = {
        'asc': 'ASC',
        'desc': 'DESC'
      }

      const validSortField = allowedSortFields[sortField] || allowedSortFields['id']
      const validSortOrder = allowedSortOrders[sortOrder?.toLowerCase()] || allowedSortOrders['asc']

      // 获取总数
      const [countResult] = await pool.execute(`
        SELECT COUNT(DISTINCT c.id) as total
        FROM categories c
        ${whereClause}
      `, queryParams)

      // 获取数据 - 直接拼接LIMIT和OFFSET
      const limitNum = parseInt(limit)
      const offsetNum = parseInt(offset)

      const [categories] = await pool.execute(`
        SELECT 
          c.id,
          c.name,
          c.category_title,
          c.created_at,
          COUNT(p.id) as post_count
        FROM categories c
        LEFT JOIN posts p ON c.id = p.category_id
        ${whereClause}
        GROUP BY c.id, c.name, c.category_title, c.created_at
        ORDER BY ${validSortField} ${validSortOrder}
        LIMIT ${limitNum} OFFSET ${offsetNum}
      `, queryParams); // 只传递WHERE条件的参数

      return {
        data: categories,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total: countResult[0].total,
          totalPages: Math.ceil(countResult[0].total / parseInt(limit))
        }
      }
    }
  }
}

const categoriesHandlers = createCrudHandlers(categoriesCrudConfig)

// Categories 路由
router.post('/categories', adminAuth, categoriesHandlers.create)
router.put('/categories/:id', adminAuth, categoriesHandlers.update)
router.delete('/categories/:id', adminAuth, categoriesHandlers.deleteOne)
router.delete('/categories', adminAuth, categoriesHandlers.deleteMany)
router.get('/categories/:id', adminAuth, categoriesHandlers.getOne)
router.get('/categories', adminAuth, createAdminListRoute(categoriesCrudConfig, {
  successMessage: '获取成功',
  errorMessage: '获取分类列表失败',
  spreadData: true
}))

// ===== 举报工单管理 =====

// 举报工单列表
router.get('/reports', adminAuth, async (req, res) => {
  try {
    const { page = 1, limit = 10, status, target_type } = req.query
    const pageNum = parseInt(page) || 1
    const limitNum = parseInt(limit) || 10
    const offset = (pageNum - 1) * limitNum

    const conditions = []
    const params = []

    const statusNum = parseInt(status)
    if (!Number.isNaN(statusNum) && [0, 1, 2].includes(statusNum)) {
      conditions.push('r.status = ?')
      params.push(statusNum)
    }

    const typeNum = parseInt(target_type)
    if (!Number.isNaN(typeNum) && [1, 2].includes(typeNum)) {
      conditions.push('r.target_type = ?')
      params.push(typeNum)
    }

    const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''

    const [countRows] = await pool.execute(
      `SELECT COUNT(*) AS total FROM reports r ${whereClause}`,
      params
    )

    const [rows] = await pool.execute(
      `SELECT
        r.id,
        r.reporter_id,
        r.target_type,
        r.target_id,
        r.reason,
        r.detail,
        r.status,
        r.handle_note,
        r.created_at,
        r.handled_at,
        r.ai_verdict,
        r.ai_risk,
        r.ai_confidence,
        r.ai_reason,
        r.ai_evidence,
        r.ai_model,
        r.ai_reviewed_at,
        r.ai_status,
        ru.user_id AS reporter_display_id,
        ru.nickname AS reporter_nickname,
        ru.avatar AS reporter_avatar,
        CASE r.target_type
          WHEN 1 THEN p.content
          ELSE c.content
        END AS target_summary,
        CASE r.target_type
          WHEN 1 THEN p.title
          ELSE cp.title
        END AS target_title,
        CASE r.target_type
          WHEN 1 THEN p.status
          ELSE c.status
        END AS target_status,
        CASE r.target_type
          WHEN 2 THEN c.post_id
          ELSE NULL
        END AS target_post_id
      FROM reports r
      LEFT JOIN users ru ON r.reporter_id = ru.id
      LEFT JOIN posts p ON r.target_type = 1 AND r.target_id = p.id
      LEFT JOIN comments c ON r.target_type = 2 AND r.target_id = c.id
      LEFT JOIN posts cp ON c.post_id = cp.id
      ${whereClause}
      ORDER BY r.created_at DESC
      LIMIT ${limitNum} OFFSET ${offset}`,
      params
    )

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        data: rows,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total: countRows[0].total,
          totalPages: Math.ceil(countRows[0].total / limitNum)
        }
      }
    })
  } catch (error) {
    console.error('获取举报工单列表失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取举报工单列表失败'
    })
  }
})

// 举报工单统计
router.get('/reports/stats', adminAuth, async (req, res) => {
  try {
    const [[row]] = await pool.execute(
      `SELECT
        SUM(status = 0) AS pending,
        SUM(status = 1) AS violated,
        SUM(status = 2) AS clean
       FROM reports`
    )
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        pending: Number(row.pending) || 0,
        violated: Number(row.violated) || 0,
        clean: Number(row.clean) || 0
      }
    })
  } catch (error) {
    console.error('获取举报工单统计失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取举报工单统计失败'
    })
  }
})

// 举报详情：工单信息 + 被举报内容，供审核页右侧详情展示
router.get('/reports/:id', adminAuth, async (req, res) => {
  try {
    const reportId = req.params.id
    const [reportRows] = await pool.execute(
      `SELECT r.id, r.reporter_id, r.target_type, r.target_id, r.reason, r.detail,
              r.status, r.handle_note, r.created_at, r.handled_at,
              r.ai_verdict, r.ai_risk, r.ai_confidence, r.ai_reason, r.ai_evidence, r.ai_model,
              r.ai_reviewed_at, r.ai_status,
              ru.user_id AS reporter_display_id, ru.nickname AS reporter_nickname,
              ru.avatar AS reporter_avatar
       FROM reports r
       LEFT JOIN users ru ON ru.id = r.reporter_id
       WHERE r.id = ?`,
      [String(reportId)]
    )

    if (!reportRows.length) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '举报工单不存在'
      })
    }

    const report = reportRows[0]
    let target = null

    if (report.target_type === 1) {
      const [postRows] = await pool.execute(
        `SELECT p.id, p.title, p.content, p.type, p.status, p.created_at,
                p.category_id, c.name AS category,
                u.nickname, u.user_id AS author_display_id
         FROM posts p
         LEFT JOIN users u ON u.id = p.user_id
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.id = ?`,
        [String(report.target_id)]
      )
      if (postRows.length) {
        target = postRows[0]
        const [images] = await pool.execute(
          'SELECT image_url FROM post_images WHERE post_id = ? ORDER BY idx, id',
          [String(report.target_id)]
        )
        target.images = images.map(image => image.image_url)
      }
    } else {
      const [commentRows] = await pool.execute(
        `SELECT c.id, c.content, c.status, c.created_at, c.post_id, c.parent_id,
                u.nickname, u.user_id AS author_display_id, p.title AS post_title
         FROM comments c
         LEFT JOIN users u ON u.id = c.user_id
         LEFT JOIN posts p ON p.id = c.post_id
         WHERE c.id = ?`,
        [String(report.target_id)]
      )
      if (commentRows.length) target = commentRows[0]
    }

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: { report, target }
    })
  } catch (error) {
    console.error('获取举报详情失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '获取举报详情失败'
    })
  }
})

// 处理举报工单：确认违规则目标转待审进入审核队列，确认不违规则结单
router.put('/reports/:id/process', adminAuth, async (req, res) => {
  try {
    const reportId = req.params.id
    const { verdict, note } = req.body

    if (!['violation', 'clean'].includes(verdict)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        code: RESPONSE_CODES.VALIDATION_ERROR,
        message: '无效的处理结果'
      })
    }
    const cleanNote = String(note || '').trim().slice(0, 255) || null

    const [targetRows] = await pool.execute(
      'SELECT id, target_type, target_id FROM reports WHERE id = ? AND status = 0',
      [String(reportId)]
    )
    if (targetRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: RESPONSE_CODES.NOT_FOUND,
        message: '工单不存在或已被处理'
      })
    }
    const report = targetRows[0]

    const connection = await pool.getConnection()
    try {
      await connection.beginTransaction()

      if (verdict === 'violation') {
        const targetId = String(report.target_id)
        const remark = cleanNote || '用户举报命中'

        if (report.target_type === 1) {
          await connection.execute('UPDATE posts SET status = 2 WHERE id = ?', [targetId])
          await connection.execute(
            'INSERT INTO audit (type, target_id, status, source, remark) VALUES (3, ?, 0, 2, ?)',
            [targetId, remark]
          )
        } else {
          const [commentRows] = await connection.execute(
            'SELECT post_id, status FROM comments WHERE id = ?',
            [targetId]
          )
          if (commentRows.length > 0) {
            const comment = commentRows[0]
            await connection.execute('UPDATE comments SET status = 0 WHERE id = ?', [targetId])
            // 已展示评论此前已计入笔记评论数，转待审时回退
            if (comment.status === 1 && comment.post_id) {
              await connection.execute(
                'UPDATE posts SET comment_count = comment_count - 1 WHERE id = ?',
                [String(comment.post_id)]
              )
            }
            await connection.execute(
              'INSERT INTO audit (type, target_id, status, source, remark) VALUES (4, ?, 0, 2, ?)',
              [targetId, remark]
            )
          }
        }
      }

      await connection.execute(
        'UPDATE reports SET status = ?, handle_note = ?, handled_at = NOW() WHERE id = ?',
        [verdict === 'violation' ? 1 : 2, cleanNote, String(reportId)]
      )

      await connection.commit()
      res.json({
        code: RESPONSE_CODES.SUCCESS,
        message: verdict === 'violation' ? '已确认违规，内容已转入待审核' : '已确认不违规'
      })
    } catch (error) {
      await connection.rollback()
      throw error
    } finally {
      connection.release()
    }
  } catch (error) {
    console.error('处理举报工单失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: '处理举报工单失败'
    })
  }
})

// AI 配置：开关和 RAG 参数持久化到 system_settings，保存后立即生效（无需重启）
router.get('/ai/settings', adminAuth, async (req, res) => {
  try {
    const data = await getAiSettings()
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data
    })
  } catch (error) {
    console.error('读取 AI 配置失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: error.code === 'ER_NO_SUCH_TABLE'
        ? 'system_settings 表不存在，请先执行数据库迁移'
        : '读取 AI 配置失败'
    })
  }
})

// AI 审核：人工在审核详情里按需触发；举报工单可带 report_id 复核举报理由
router.post('/ai/audit', adminAuth, async (req, res) => {
  try {
    const targetType = parseInt(req.body?.target_type)
    const targetId = parseInt(req.body?.target_id)
    const reportId = req.body?.report_id ? parseInt(req.body.report_id) : null

    if (![1, 2].includes(targetType) || !targetId) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        code: RESPONSE_CODES.VALIDATION_ERROR,
        message: '无效的审核目标'
      })
    }

    if (reportId) {
      const [rows] = await pool.execute(
        'SELECT id FROM reports WHERE id = ? AND target_type = ? AND target_id = ?',
        [String(reportId), targetType, String(targetId)]
      )
      if (!rows.length) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          code: RESPONSE_CODES.VALIDATION_ERROR,
          message: '举报工单与目标不匹配'
        })
      }
    }

    const result = await evaluateContent({
      targetType,
      targetId,
      reportId,
      source: 'manual'
    })

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'AI 评估完成',
      data: result
    })
  } catch (error) {
    console.error('AI 审核评估失败:', error)
    res.status(HTTP_STATUS.BAD_REQUEST).json({
      code: RESPONSE_CODES.ERROR,
      message: error.message || 'AI 审核评估失败'
    })
  }
})

router.put('/ai/settings', adminAuth, async (req, res) => {
  try {
    const result = await updateAiSettings(req.body, req.user?.adminId || req.user?.id || null)
    if (!result.ok) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        code: RESPONSE_CODES.ERROR,
        message: result.message
      })
    }
    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'AI 配置已保存',
      data: result.settings
    })
  } catch (error) {
    console.error('保存 AI 配置失败:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      code: RESPONSE_CODES.ERROR,
      message: error.code === 'ER_NO_SUCH_TABLE'
        ? 'system_settings 表不存在，请先执行数据库迁移'
        : '保存 AI 配置失败'
    })
  }
})

module.exports = router
