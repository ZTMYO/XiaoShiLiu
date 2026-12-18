const express = require('express');
const router = express.Router();
const { HTTP_STATUS, RESPONSE_CODES, ERROR_MESSAGES } = require('../constants');
const { pool } = require('../config/config');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const NotificationHelper = require('../utils/notificationHelper');
const { extractMentionedUsers, hasMentions } = require('../utils/mentionParser');
const { sanitizeContent } = require('../utils/contentSecurity');
const { checkSensitiveWord, USER_WHITELIST } = require('../scripts/local-sensitive-word-check');

// 递归删除评论及其子评论，返回删除总数、其中计入 comment_count 的数量与全部被删ID
async function deleteCommentRecursive(commentId, status) {
  const [children] = await pool.execute('SELECT id, status FROM comments WHERE parent_id = ?', [commentId.toString()]);

  const acc = {
    deletedCount: 0,
    visibleCount: status === 1 ? 1 : 0,
    deletedIds: [commentId]
  };

  for (const child of children) {
    const childAcc = await deleteCommentRecursive(child.id, child.status);
    acc.deletedCount += childAcc.deletedCount;
    acc.visibleCount += childAcc.visibleCount;
    acc.deletedIds = acc.deletedIds.concat(childAcc.deletedIds);
  }

  // 删除当前评论的点赞记录
  await pool.execute('DELETE FROM likes WHERE target_type = 2 AND target_id = ?', [commentId.toString()]);

  // 删除当前评论
  await pool.execute('DELETE FROM comments WHERE id = ?', [commentId.toString()]);

  acc.deletedCount += 1;

  return acc;
}

// 创建评论
router.post('/', authenticateToken, async (req, res) => {
  try {
    const { post_id, content, parent_id } = req.body;
    const userId = req.user.id;

    // 评论图片：与笔记一致，只取非空字符串 URL（无白名单、数量与长度限制）
    const images = Array.isArray(req.body.images)
      ? req.body.images.filter(url => url && typeof url === 'string')
      : [];

    // 验证必填字段：笔记ID必填，内容与图片至少一项非空
    if (!post_id) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '笔记ID不能为空' });
    }

    // 对内容进行安全过滤，防止XSS攻击（纯图片评论时内容可能为空或未传）
    const sanitizedContent = sanitizeContent(content || '');

    // 以将要入库的内容为准：过滤后仍为空且没有图片时拒绝
    if (!sanitizedContent && images.length === 0) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '评论内容或图片不能为空' });
    }

    // 验证笔记是否存在且已公开：非公开笔记（草稿/待审/未过审）仅作者本人可评论
    const [postRows] = await pool.execute('SELECT id, status, user_id FROM posts WHERE id = ?', [post_id.toString()]);
    if (postRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }
    // 非公开笔记统一返回不存在，避免泄露其存在性
    if (postRows[0].status !== 0 && postRows[0].user_id !== userId) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    // 如果是回复评论，验证父评论存在且属于同一笔记，并确定所属根评论
    let rootId = null;
    if (parent_id) {
      const [parentRows] = await pool.execute('SELECT id, root_id FROM comments WHERE id = ? AND post_id = ?',[parent_id.toString(), post_id.toString()]);
      if (parentRows.length === 0) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '父评论不存在或不属于该笔记' });
      }
      // 直接回复顶级评论时 root_id 为父评论ID，回复子评论时沿用父评论的 root_id
      rootId = parentRows[0].root_id || parentRows[0].id;
    }

    // 违规词检测：命中不修改内容，仅转为待审核；白名单用户豁免
    const isWhitelisted = USER_WHITELIST.includes(userId);
    const checkResult = isWhitelisted ? { hasSensitive: false } : checkSensitiveWord(sanitizedContent);
    const commentStatus = checkResult.hasSensitive ? 0 : 1;

    // 插入评论
    const [result] = await pool.execute(
      'INSERT INTO comments (post_id, user_id, content, parent_id, root_id, status) VALUES (?, ?, ?, ?, ?, ?)',
      [post_id.toString(), userId.toString(), sanitizedContent, parent_id ? parent_id.toString() : null, parent_id ? rootId.toString() : null, commentStatus]
    );

    const commentId = result.insertId;

    // 写入评论图片（评论待审核时同样入库，审核通过后随评论一并展示）
    if (images.length > 0) {
      for (const imageUrl of images) {
        await pool.execute(
          'INSERT INTO comment_images (comment_id, image_url) VALUES (?, ?)',
          [commentId.toString(), imageUrl]
        );
      }
    }

    if (commentStatus === 1) {
      // 更新笔记评论数
      await pool.execute('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?', [post_id.toString()]);

      // 创建通知
      if (parent_id) {
        // 回复评论，给被回复的评论作者发通知
        const [parentCommentResult] = await pool.execute('SELECT user_id FROM comments WHERE id = ?', [parent_id.toString()]);
        if (parentCommentResult.length > 0) {
          const parentUserId = parentCommentResult[0].user_id;
          // 不给自己发通知
          if (parentUserId !== userId) {
            const notificationData = NotificationHelper.createReplyCommentNotification(parentUserId, userId, post_id, commentId);
            await NotificationHelper.insertNotification(pool, notificationData);
          }
        }
      } else {
        // 评论笔记，给笔记作者发通知
        const [postResult] = await pool.execute('SELECT user_id FROM posts WHERE id = ?', [post_id.toString()]);
        if (postResult.length > 0) {
          const postUserId = postResult[0].user_id;
          // 不给自己发通知
          if (postUserId !== userId) {
            const notificationData = NotificationHelper.createCommentPostNotification(postUserId, userId, post_id, commentId);
            await NotificationHelper.insertNotification(pool, notificationData);
          }
        }
      }

      // 处理@用户通知
      if (hasMentions(content)) {
        const mentionedUsers = extractMentionedUsers(content);

        for (const mentionedUser of mentionedUsers) {
          try {
            // 根据小石榴号查找用户的自增ID
            const [userRows] = await pool.execute('SELECT id FROM users WHERE user_id = ?', [mentionedUser.userId]);

            if (userRows.length > 0) {
              const mentionedUserId = userRows[0].id;

              // 不给自己发通知
              if (mentionedUserId !== userId) {
                // 创建@用户通知
                const mentionNotificationData = NotificationHelper.createNotificationData({
                  userId: mentionedUserId,
                  senderId: userId,
                  type: NotificationHelper.TYPES.MENTION_COMMENT,
                  targetId: post_id,
                  commentId: commentId
                });

                await NotificationHelper.insertNotification(pool, mentionNotificationData);
              }
            }
          } catch (error) {
            console.error('处理@用户通知失败 - 用户: %s:', mentionedUser.userId, error);
          }
        }
      }
    } else {
      // 命中违规词：进入人工审核队列，不递增评论数
      await pool.execute(
        'INSERT INTO audit (type, target_id, status, source, remark) VALUES (?, ?, ?, ?, ?)',
        [4, commentId.toString(), 0, 1, checkResult.sensitiveWord ? `命中违规词：${checkResult.sensitiveWord}` : null]
      );
    }

    // 获取刚创建的评论的完整信息
    const [commentRows] = await pool.execute(
      `SELECT c.*, u.nickname, u.avatar as user_avatar, u.id as user_auto_id, u.user_id as user_display_id, u.location as user_location, COALESCE(uv.type, 0) as verified, uv.title as verified_title
       FROM comments c
       LEFT JOIN users u ON c.user_id = u.id
       LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
       WHERE c.id = ?`,
      [commentId.toString()]
    );

    const commentData = commentRows[0];
    commentData.liked = false; // 新创建的评论默认未点赞
    commentData.reply_count = 0; // 新创建的评论默认无回复
    commentData.images = images; // 评论图片 URL 数组

    console.log('创建评论成功 - 用户ID: %s, 评论ID: %s, 状态: %s', userId, commentId, commentStatus);

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: commentStatus === 1 ? '评论成功' : '评论已提交，审核通过后展示',
      data: commentData
    });
  } catch (error) {
    console.error('创建评论失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 获取根评论下的回复列表（所有层级扁平化，分页返回）
router.get('/:id/replies', optionalAuth, async (req, res) => {
  try {
    const parentId = req.params.id;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const currentUserId = req.user ? req.user.id : null;

    // 校验根评论所属笔记是否公开：非公开笔记仅作者本人可读取其评论
    const [rootRows] = await pool.execute(
      'SELECT p.status, p.user_id FROM comments c JOIN posts p ON c.post_id = p.id WHERE c.id = ?',
      [parentId.toString()]
    );
    if (rootRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '评论不存在' });
    }
    if (rootRows[0].status !== 0 && rootRows[0].user_id !== currentUserId) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '评论不存在' });
    }
    // 获取根评论下的所有回复（所有层级扁平化），他人只看已过审，本人可看自己的待审/未过审
    const [rows] = await pool.execute(
      `SELECT c.*, u.nickname, u.avatar as user_avatar, u.id as user_auto_id, u.user_id as user_display_id, u.location as user_location, COALESCE(uv.type, 0) as verified, uv.title as verified_title,
              pu.nickname as reply_to_nickname
       FROM comments c
       LEFT JOIN users u ON c.user_id = u.id
       LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
       LEFT JOIN comments pc ON c.parent_id = pc.id
       LEFT JOIN users pu ON pc.user_id = pu.id
       WHERE c.root_id = ?
         AND (c.status = 1 OR (c.user_id = ? AND c.status IN (0, 2)))
       ORDER BY c.created_at ASC, c.id ASC
       LIMIT ? OFFSET ?`,
      [parentId.toString(), currentUserId, limit.toString(), offset.toString()]
    );

    // 为每个评论检查点赞状态
    if (rows.length > 0 && currentUserId) {
      const commentIds = rows.map(c => c.id);
      const [likes] = await pool.query(
        'SELECT target_id FROM likes WHERE user_id = ? AND target_type = 2 AND target_id IN (?)',
        [currentUserId.toString(), commentIds]
      );
      const likedCommentIds = new Set(likes.map(l => l.target_id.toString()));

      for (let comment of rows) {
        comment.liked = likedCommentIds.has(comment.id.toString());
      }
    } else {
      for (let comment of rows) {
        comment.liked = false;
      }
    }

    // 批量获取评论图片，按 comment_id 组装
    const imageMap = {};
    if (rows.length > 0) {
      const replyIds = rows.map(c => c.id);
      const [imgRows] = await pool.query(
        'SELECT comment_id, image_url FROM comment_images WHERE comment_id IN (?) ORDER BY comment_id, id',
        [replyIds]
      );
      imgRows.forEach(img => {
        if (!imageMap[img.comment_id]) imageMap[img.comment_id] = [];
        imageMap[img.comment_id].push(img.image_url);
      });
    }
    for (const comment of rows) {
      comment.images = imageMap[comment.id] || [];
    }

    // 获取总数
    const [countResult] = await pool.execute(
      `SELECT COUNT(*) as total FROM comments
       WHERE root_id = ?
         AND (status = 1 OR (user_id = ? AND status IN (0, 2)))`,
      [parentId.toString(), currentUserId]
    );
    const total = countResult[0].total;


    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        comments: rows,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error) {
    console.error('获取子评论列表失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});



// 置顶/取消置顶评论（仅帖子作者可操作，且仅支持顶级评论）
router.put('/:id/pin', authenticateToken, async (req, res) => {
  try {
    const commentId = req.params.id;
    const userId = req.user.id;
    const pinned = req.body.pinned === true;

    // 验证评论是否存在
    const [commentRows] = await pool.execute(
      'SELECT id, post_id, parent_id FROM comments WHERE id = ?',
      [commentId.toString()]
    );

    if (commentRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '评论不存在' });
    }

    const comment = commentRows[0];

    // 仅顶级评论支持置顶
    if (comment.parent_id) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '只能置顶顶级评论' });
    }

    // 校验帖子作者身份
    const [postRows] = await pool.execute('SELECT user_id FROM posts WHERE id = ?', [comment.post_id.toString()]);
    if (postRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    if (postRows[0].user_id !== userId) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({ code: RESPONSE_CODES.FORBIDDEN, message: '只有帖子作者可以置顶评论' });
    }

    await pool.execute('UPDATE comments SET is_pinned = ? WHERE id = ?', [pinned ? 1 : 0, commentId.toString()]);

    console.log('%s评论成功 - 评论ID: %s, 操作者用户ID: %s', pinned ? '置顶' : '取消置顶', commentId, userId);

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: pinned ? '评论已置顶' : '已取消置顶',
      data: {
        id: commentId,
        pinned: pinned
      }
    });
  } catch (error) {
    console.error('置顶评论失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 删除评论
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const commentId = req.params.id;
    const userId = req.user.id;

    // 验证评论是否存在
    const [commentRows] = await pool.execute(
      'SELECT id, post_id, user_id, parent_id, status FROM comments WHERE id = ?',
      [commentId.toString()]
    );

    if (commentRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '评论不存在' });
    }

    const comment = commentRows[0];

    // 评论作者或帖子作者均可删除该评论
    let isAuthorized = comment.user_id === userId;
    if (!isAuthorized) {
      const [postRows] = await pool.execute('SELECT user_id FROM posts WHERE id = ?', [comment.post_id.toString()]);
      isAuthorized = postRows.length > 0 && postRows[0].user_id === userId;
    }
    if (!isAuthorized) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({ code: RESPONSE_CODES.FORBIDDEN, message: '只能删除自己发布的评论或自己帖子下的评论' });
    }

    // 使用递归删除函数删除评论及其所有子评论
    const deleteResult = await deleteCommentRecursive(commentId, comment.status);

    // comment_count 只统计已过审评论，此处仅回退其中真正计入过的数量
    await pool.execute('UPDATE posts SET comment_count = comment_count - ? WHERE id = ?', [deleteResult.visibleCount.toString(), comment.post_id.toString()]);

    console.log('删除评论成功 - 用户ID: %s, 评论ID: %s', userId, commentId);

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '删除成功',
      data: {
        id: commentId,
        deletedCount: deleteResult.deletedCount
      }
    });
  } catch (error) {
    console.error('删除评论失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

module.exports = router;