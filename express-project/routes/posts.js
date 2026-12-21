const express = require('express');
const router = express.Router();
const { HTTP_STATUS, RESPONSE_CODES, ERROR_MESSAGES } = require('../constants');
const { pool } = require('../config/config');
const { optionalAuth, authenticateToken } = require('../middleware/auth');
const NotificationHelper = require('../utils/notificationHelper');
const { batchCleanupFiles } = require('../utils/fileCleanup');
const { sanitizeContent } = require('../utils/contentSecurity');
const {
  CANDIDATE_SIZE, CATEGORY_POOL_LIMIT, hashSeed, buildRecommendOrder, buildCategoryOrder
} = require('../utils/recommendFeed');
const { enqueueImageDescriptions, clearImageDescriptionJobs } = require('../services/imageDescriptionJobs');
const { markPostIndexDirty } = require('../services/indexJobs');

// 笔记状态：0-已发布（审核通过）、1-草稿、2-待审核、3-未过审
// 发布侧接口只能写 1/2，0/3 只由管理端审核接口写入，客户端请求体中的 status 一律忽略
const POST_STATUS_DRAFT = 1;
const POST_STATUS_PENDING = 2;

// 获取笔记列表（公开流，固定只返回已发布笔记，不接受 status 参数；草稿走 /posts/drafts）
router.get('/', optionalAuth, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const category = req.query.category;
    const userId = req.query.user_id ? parseInt(req.query.user_id) : null;
    const type = req.query.type ? parseInt(req.query.type) : null;
    const currentUserId = req.user ? req.user.id : null;

    let query = `
      SELECT p.*, u.nickname, u.avatar as user_avatar, u.user_id as author_account, u.id as author_auto_id, u.location, COALESCE(uv.type, 0) as verified, uv.title as verified_title, c.name as category
      FROM posts p
      LEFT JOIN users u ON p.user_id = u.id
      LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.status = 0
    `;
    let queryParams = [];

    // 推荐流 / 分类频道：排序在 utils/recommendFeed.js 里做（打分/洗牌/同作者打散），这里只取候选与这一页。
    // 两者都用同一套 seed 机制：刷新不带 seed = 重新洗牌（换一批），翻页带回 seed = 序列不变（不重复）
    let rows;
    let recommendSeed = null;
    let feedTotal = null;         // 洗牌流的可用总量（与分页口径一致，前端 hasMore 才不会多请求一页）
    const rawSeed = req.query.seed;
    const shuffledSeed = rawSeed
      ? (/^\d+$/.test(String(rawSeed)) ? (Number(rawSeed) >>> 0) : hashSeed(rawSeed))
      : Math.floor(Math.random() * 2147483647);
    const isCategoryFeed = category && category !== 'general' && category !== 'recommend' && !userId;

    if (category === 'recommend') {
      // 同一个 seed 得到同一条序列（翻页沿用），换 seed 就是换一批（刷新/切频道）。
      // 注意纯数字的 seed 要按数字用，不能再哈希一遍——否则前端把 seed 原样带回来时序列会变，翻页就重复了
      const seed = shuffledSeed;
      recommendSeed = String(seed);

      const typeSql = type ? ' AND p.type = ?' : '';
      const typeParams = type ? [type] : [];

      // 候选池：按「互动量 × 时间衰减」粗排取前 CANDIDATE_SIZE 条。
      // 库里不足就自然全取——不设任何"必须有互动"的门槛，几篇笔记也能给几篇
      const scoreExpr = `(p.like_count * 3 + p.collect_count * 4 + p.comment_count * 3 + p.view_count * 0.05)
                         / POW(1 + TIMESTAMPDIFF(DAY, p.created_at, NOW()) / 30, 0.8)`;
      const [poolRows] = await pool.query(
        `SELECT p.id, p.user_id, p.category_id, p.view_count, p.like_count, p.collect_count, p.comment_count, p.created_at
           FROM posts p
          WHERE p.status = 0${typeSql}
          ORDER BY ${scoreExpr} DESC
          LIMIT ?`,
        [...typeParams, CANDIDATE_SIZE]
      );

      const { ids, total } = buildRecommendOrder({ posts: poolRows, seed, limit, offset });
      feedTotal = total;

      if (ids.length) {
        const [full] = await pool.query(
          `SELECT p.*, u.nickname, u.avatar as user_avatar, u.user_id as author_account, u.id as author_auto_id, u.location, COALESCE(uv.type, 0) as verified, uv.title as verified_title, c.name as category
             FROM posts p
             LEFT JOIN users u ON p.user_id = u.id
             LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
             LEFT JOIN categories c ON p.category_id = c.id
            WHERE p.id IN (?)`,
          [ids]
        );
        const byId = new Map(full.map(r => [Number(r.id), r]));
        rows = ids.map(id => byId.get(Number(id))).filter(Boolean);   // 保持排序顺序
      } else {
        rows = [];
      }
    } else if (isCategoryFeed) {
      // 分类频道：基础顺序按时间倒序（保持"新的在前"的性格），再按 seed 洗牌 + 同作者打散。
      // 池子是该分类的全部笔记（只用一个宽松上限防将来库变大），所以翻到哪都有内容、老笔记也不会漏
      recommendSeed = String(shuffledSeed);
      const typeSql = type ? ' AND p.type = ?' : '';
      const [poolRows] = await pool.query(
        `SELECT p.id, p.user_id
           FROM posts p
          WHERE p.status = 0 AND p.category_id = ?${typeSql}
          ORDER BY p.created_at DESC
          LIMIT ?`,
        [category, ...(type ? [type] : []), CATEGORY_POOL_LIMIT]
      );

      const { ids, total } = buildCategoryOrder({ posts: poolRows, seed: shuffledSeed, limit, offset });
      feedTotal = total;

      if (ids.length) {
        const [full] = await pool.query(
          `SELECT p.*, u.nickname, u.avatar as user_avatar, u.user_id as author_account, u.id as author_auto_id, u.location, COALESCE(uv.type, 0) as verified, uv.title as verified_title, c.name as category
             FROM posts p
             LEFT JOIN users u ON p.user_id = u.id
             LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
             LEFT JOIN categories c ON p.category_id = c.id
            WHERE p.id IN (?)`,
          [ids]
        );
        const byId = new Map(full.map(r => [Number(r.id), r]));
        rows = ids.map(id => byId.get(Number(id))).filter(Boolean);
      } else {
        rows = [];
      }
    } else {
      let whereConditions = [];
      let additionalParams = [];

      if (category) {
        whereConditions.push('p.category_id = ?');
        additionalParams.push(category);
      }

      if (userId) {
        whereConditions.push('p.user_id = ?');
        additionalParams.push(userId);
      }

      if (type) {
        whereConditions.push('p.type = ?');
        additionalParams.push(type);
      }

      if (whereConditions.length > 0) {
        query += ` AND ${whereConditions.join(' AND ')}`;
      }

      query += ` ORDER BY p.created_at DESC LIMIT ? OFFSET ?`;
      queryParams = [...additionalParams, limit.toString(), offset.toString()];

      const [normalRows] = await pool.execute(query, queryParams);
      rows = normalRows;
    }


    // 获取每个笔记的图片、标签和用户点赞收藏状态
    if (rows.length > 0) {
      const postIds = rows.map(p => p.id);
      
      // 批量获取视频信息
      const [videos] = await pool.query('SELECT post_id, video_url, cover_url FROM post_videos WHERE post_id IN (?)', [postIds]);
      const videoMap = {};
      videos.forEach(v => { videoMap[v.post_id] = v; });

      // 批量获取图片信息
      const [images] = await pool.query('SELECT post_id, image_url FROM post_images WHERE post_id IN (?) ORDER BY post_id, id', [postIds]);
      const imageMap = {};
      images.forEach(img => {
        if (!imageMap[img.post_id]) imageMap[img.post_id] = [];
        imageMap[img.post_id].push(img.image_url);
      });

      // 批量获取标签信息
      const [tags] = await pool.query(
        'SELECT pt.post_id, t.id, t.name FROM tags t JOIN post_tags pt ON t.id = pt.tag_id WHERE pt.post_id IN (?)',
        [postIds]
      );
      const tagMap = {};
      tags.forEach(t => {
        if (!tagMap[t.post_id]) tagMap[t.post_id] = [];
        tagMap[t.post_id].push({ id: t.id, name: t.name });
      });

      // 批量获取点赞状态
      let likedPostIds = new Set();
      if (currentUserId) {
        const [likes] = await pool.query(
          'SELECT target_id FROM likes WHERE user_id = ? AND target_type = 1 AND target_id IN (?)',
          [currentUserId.toString(), postIds]
        );
        likedPostIds = new Set(likes.map(l => l.target_id.toString()));
      }

      // 批量获取收藏状态
      let collectedPostIds = new Set();
      if (currentUserId) {
        const [collections] = await pool.query(
          'SELECT post_id FROM collections WHERE user_id = ? AND post_id IN (?)',
          [currentUserId.toString(), postIds]
        );
        collectedPostIds = new Set(collections.map(c => c.post_id.toString()));
      }

      // 组装数据
      for (let post of rows) {
        if (post.type === 2) {
          const video = videoMap[post.id];
          post.images = video && video.cover_url ? [video.cover_url] : [];
          post.video_url = video ? video.video_url : null;
          post.image = video && video.cover_url ? video.cover_url : null;
        } else {
          const postImages = imageMap[post.id] || [];
          post.images = postImages;
          post.image = postImages.length > 0 ? postImages[0] : null;
        }
        post.tags = tagMap[post.id] || [];
        post.liked = likedPostIds.has(post.id.toString());
        post.collected = collectedPostIds.has(post.id.toString());
      }
    }

    // 获取总数
    let total;
    if (feedTotal !== null) {
      // 洗牌流（推荐/分类）：可用总量就是候选池大小，和实际能翻到的页数一致，
      // 前端 hasMore 才不会在池子翻完之后还去多请求一页
      total = feedTotal;
    } else {
      let countQuery = 'SELECT COUNT(*) as total FROM posts WHERE status = 0';
      let countParams = [];
      let countWhereConditions = [];

      if (category) {
        countQuery = 'SELECT COUNT(*) as total FROM posts p LEFT JOIN categories c ON p.category_id = c.id WHERE p.status = 0';
        countWhereConditions.push('p.category_id = ?');
        countParams.push(category);
      }

      if (userId) {
        countWhereConditions.push('user_id = ?');
        countParams.push(userId);
      }

      if (type) {
        countWhereConditions.push('type = ?');
        countParams.push(type);
      }

      if (countWhereConditions.length > 0) {
        countQuery += ` AND ${countWhereConditions.join(' AND ')}`;
      }

      const [countResult] = await pool.execute(countQuery, countParams);
      total = countResult[0].total;
    }

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        posts: rows,
        // 推荐流的随机种子：前端翻页时原样带回，序列不变所以不会重复；
        // 不带 seed 请求第一页 = 重新洗牌，所以"刷新"就能换一批
        ...(recommendSeed ? { seed: recommendSeed } : {}),
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error) {
    console.error('获取笔记列表失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 获取草稿列表（固定只返回当前登录用户的草稿，不接受 status/user_id 参数）
router.get('/drafts', authenticateToken, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const category = req.query.category;
    const keyword = req.query.keyword;
    const type = req.query.type ? parseInt(req.query.type) : null;
    const forcedUserId = req.user.id;

    let query = `
      SELECT p.*, u.nickname, u.avatar as user_avatar, u.user_id as author_account, u.id as author_auto_id, u.location, COALESCE(uv.type, 0) as verified, uv.title as verified_title, c.name as category
      FROM posts p
      LEFT JOIN users u ON p.user_id = u.id
      LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.status = ? AND p.user_id = ?
    `;
    let queryParams = [POST_STATUS_DRAFT.toString(), forcedUserId.toString()];

    if (category) {
      query += ` AND p.category_id = ?`;
      queryParams.push(category);
    }

    if (keyword) {
      query += ` AND (p.title LIKE ? OR p.content LIKE ?)`;
      queryParams.push(`%${keyword}%`, `%${keyword}%`);
    }

    if (type) {
      query += ` AND p.type = ?`;
      queryParams.push(type);
    }

    query += ` ORDER BY p.created_at DESC LIMIT ? OFFSET ?`;
    queryParams.push(limit.toString(), offset.toString());

    const [rows] = await pool.execute(query, queryParams);

    if (rows.length > 0) {
      const postIds = rows.map(p => p.id);

      // 批量获取视频信息
      const [videos] = await pool.query('SELECT post_id, video_url, cover_url FROM post_videos WHERE post_id IN (?)', [postIds]);
      const videoMap = {};
      videos.forEach(v => { videoMap[v.post_id] = v; });

      // 批量获取图片信息
      const [images] = await pool.query('SELECT post_id, image_url FROM post_images WHERE post_id IN (?) ORDER BY post_id, id', [postIds]);
      const imageMap = {};
      images.forEach(img => {
        if (!imageMap[img.post_id]) imageMap[img.post_id] = [];
        imageMap[img.post_id].push(img.image_url);
      });

      // 批量获取标签信息
      const [tags] = await pool.query(
        'SELECT pt.post_id, t.id, t.name FROM tags t JOIN post_tags pt ON t.id = pt.tag_id WHERE pt.post_id IN (?)',
        [postIds]
      );
      const tagMap = {};
      tags.forEach(t => {
        if (!tagMap[t.post_id]) tagMap[t.post_id] = [];
        tagMap[t.post_id].push({ id: t.id, name: t.name });
      });

      // 组装数据
      for (let post of rows) {
        if (post.type === 2) {
          const video = videoMap[post.id];
          post.images = video && video.cover_url ? [video.cover_url] : [];
          post.video_url = video ? video.video_url : null;
          post.image = video && video.cover_url ? video.cover_url : null;
        } else {
          const postImages = imageMap[post.id] || [];
          post.images = postImages;
          post.image = postImages.length > 0 ? postImages[0] : null;
        }
        post.tags = tagMap[post.id] || [];
        post.liked = false;
        post.collected = false;
      }
    }

    // 获取草稿总数
    const [countResult] = await pool.execute(
      'SELECT COUNT(*) as total FROM posts p WHERE p.status = ? AND p.user_id = ?' +
      (category ? ' AND p.category_id = ?' : '') +
      (keyword ? ' AND (p.title LIKE ? OR p.content LIKE ?)' : '') +
      (type ? ' AND p.type = ?' : ''),
      [POST_STATUS_DRAFT.toString(), forcedUserId.toString(),
        ...(category ? [category] : []),
        ...(keyword ? [`%${keyword}%`, `%${keyword}%`] : []),
        ...(type ? [type] : [])]
    );
    const total = countResult[0].total;
    const pages = Math.ceil(total / limit);

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        posts: rows,
        pagination: {
          page,
          limit,
          total,
          pages
        }
      }
    });
  } catch (error) {
    console.error('获取草稿列表失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 获取关注用户的笔记
router.get('/following', authenticateToken, async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;

    // 获取当前用户关注的用户ID列表
    const [follows] = await pool.execute(
      'SELECT following_id FROM follows WHERE follower_id = ?',
      [currentUserId]
    );

    if (follows.length === 0) {
      return res.json({
        code: RESPONSE_CODES.SUCCESS,
        message: 'success',
        data: {
          posts: [],
          pagination: { page, limit, total: 0, pages: 0 }
        }
      });
    }

    const followingIds = follows.map(f => f.following_id);
    const placeholders = followingIds.map(() => '?').join(',');

    // 查询关注用户的已发布笔记
    const [rows] = await pool.execute(
      `SELECT p.*, u.nickname, u.avatar as user_avatar, u.user_id as author_account, u.id as author_auto_id, u.location, COALESCE(uv.type, 0) as verified, uv.title as verified_title, c.name as category
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
       LEFT JOIN categories c ON p.category_id = c.id
       WHERE p.status = 0 AND p.user_id IN (${placeholders})
       ORDER BY p.created_at DESC
       LIMIT ? OFFSET ?`,
      [...followingIds, limit.toString(), offset.toString()]
    );

    if (rows.length > 0) {
      const postIds = rows.map(p => p.id);

      // 批量获取视频信息
      const [videos] = await pool.query('SELECT post_id, video_url, cover_url FROM post_videos WHERE post_id IN (?)', [postIds]);
      const videoMap = {};
      videos.forEach(v => { videoMap[v.post_id] = v; });

      // 批量获取图片信息
      const [images] = await pool.query('SELECT post_id, image_url FROM post_images WHERE post_id IN (?) ORDER BY post_id, id', [postIds]);
      const imageMap = {};
      images.forEach(img => {
        if (!imageMap[img.post_id]) imageMap[img.post_id] = [];
        imageMap[img.post_id].push(img.image_url);
      });

      // 批量获取标签信息
      const [tags] = await pool.query(
        'SELECT pt.post_id, t.id, t.name FROM tags t JOIN post_tags pt ON t.id = pt.tag_id WHERE pt.post_id IN (?)',
        [postIds]
      );
      const tagMap = {};
      tags.forEach(t => {
        if (!tagMap[t.post_id]) tagMap[t.post_id] = [];
        tagMap[t.post_id].push({ id: t.id, name: t.name });
      });

      // 批量获取点赞和收藏状态
      const [likes] = await pool.query('SELECT target_id FROM likes WHERE user_id = ? AND target_type = 1 AND target_id IN (?)', [currentUserId, postIds]);
      const likedPostIds = new Set(likes.map(l => l.target_id.toString()));

      const [collections] = await pool.query('SELECT post_id FROM collections WHERE user_id = ? AND post_id IN (?)', [currentUserId, postIds]);
      const collectedPostIds = new Set(collections.map(c => c.post_id.toString()));

      // 组装数据
      for (let post of rows) {
        if (post.type === 2) {
          const video = videoMap[post.id];
          post.images = video && video.cover_url ? [video.cover_url] : [];
          post.video_url = video ? video.video_url : null;
          post.image = video && video.cover_url ? video.cover_url : null;
        } else {
          const postImages = imageMap[post.id] || [];
          post.images = postImages;
          post.image = postImages.length > 0 ? postImages[0] : null;
        }
        post.tags = tagMap[post.id] || [];
        post.liked = likedPostIds.has(post.id.toString());
        post.collected = collectedPostIds.has(post.id.toString());
      }
    }

    // 获取总数
    const [countResult] = await pool.execute(
      `SELECT COUNT(*) as total FROM posts WHERE status = 0 AND user_id IN (${placeholders})`,
      followingIds
    );
    const total = countResult[0].total;
    const pages = Math.ceil(total / limit);

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: {
        posts: rows,
        pagination: { page, limit, total, pages }
      }
    });
  } catch (error) {
    console.error('获取关注笔记失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 获取笔记详情
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const postId = req.params.id;
    const currentUserId = req.user ? req.user.id : null;

    // 获取笔记基本信息
    const [rows] = await pool.execute(
      `SELECT p.*, u.nickname, u.avatar as user_avatar, u.user_id as author_account, u.id as author_auto_id, u.location, COALESCE(uv.type, 0) as verified, uv.title as verified_title, c.name as category
       FROM posts p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
       LEFT JOIN categories c ON p.category_id = c.id
       WHERE p.id = ?`,
      [postId]
    );

    if (rows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    const post = rows[0];

    // 检查笔记状态权限
    // status: 0=已发布, 1=草稿, 2=待审核, 3=未过审
    // 只有已发布的笔记可以公开访问，其他状态的笔记只有作者本人可以查看
    if (post.status !== 0) {
      // 未发布的笔记，检查是否是作者本人
      if (!currentUserId || currentUserId !== post.user_id) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
      }
    }

    // 根据帖子类型获取对应的媒体文件
    if (post.type === 1) {
      // 图文类型：获取图片
      const [images] = await pool.execute('SELECT image_url FROM post_images WHERE post_id = ? ORDER BY id', [postId]);
      post.images = images.map(img => img.image_url);
    } else if (post.type === 2) {
      // 视频类型：获取视频
      const [videos] = await pool.execute('SELECT video_url, cover_url FROM post_videos WHERE post_id = ?', [postId]);
      post.videos = videos;
      // 将第一个视频的URL和封面提取到主对象中，方便前端使用
      if (videos.length > 0) {
        post.video_url = videos[0].video_url;
        post.cover_url = videos[0].cover_url;
      }
    }

    // 获取笔记标签
    const [tags] = await pool.execute(
      'SELECT t.id, t.name FROM tags t JOIN post_tags pt ON t.id = pt.tag_id WHERE pt.post_id = ?',
      [postId]
    );
    post.tags = tags;

    // 检查当前用户是否已点赞和收藏（仅在用户已登录时检查）
    if (currentUserId) {
      const [likeResult] = await pool.execute(
        'SELECT id FROM likes WHERE user_id = ? AND target_type = 1 AND target_id = ?',
        [currentUserId, postId]
      );
      post.liked = likeResult.length > 0;

      const [collectResult] = await pool.execute(
        'SELECT id FROM collections WHERE user_id = ? AND post_id = ?',
        [currentUserId, postId]
      );
      post.collected = collectResult.length > 0;
    } else {
      post.liked = false;
      post.collected = false;
    }

    // 检查是否跳过浏览量增加
    const skipViewCount = req.query.skipViewCount === 'true';

    if (!skipViewCount) {
      // 增加浏览量
      await pool.execute('UPDATE posts SET view_count = view_count + 1 WHERE id = ?', [postId]);
      post.view_count = post.view_count + 1;
    }


    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: 'success',
      data: post
    });
  } catch (error) {
    console.error('获取笔记详情失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 创建笔记
router.post('/', authenticateToken, async (req, res) => {
  const status = POST_STATUS_PENDING;
  try {
    const { title, content, category_id, images, video, tags, type, imageDescriptions } = req.body;
    const userId = req.user.id;
    const postType = type || 1; // 默认为图文类型

    console.log('=== 创建笔记请求 ===');
    console.log('用户ID:', userId);
    console.log('标题:', title);
    console.log('内容长度:', content ? content.length : 0);
    console.log('分类ID:', category_id);
    console.log('发布类型:', postType);
    console.log('笔记状态:', status);
    console.log('图片数量:', images ? images.length : 0);
    console.log('视频数据:', video ? JSON.stringify(video) : 'null');
    console.log('标签:', tags);

    // 验证必填字段：发布（待审核）时要求标题和内容，草稿不强制要求
    if (status !== POST_STATUS_DRAFT && (!title || !content)) {
      console.log('验证失败: 标题或内容为空');
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '发布时标题和内容不能为空' });
    }

    // 对内容进行安全过滤，防止XSS攻击
    const sanitizedContent = content ? sanitizeContent(content) : '';

    // 验证发布类型
    if (postType !== 1 && postType !== 2) {
      console.log('验证失败: 无效的发布类型');
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '无效的发布类型' });
    }

    // 插入笔记
    console.log('📝 开始插入笔记到数据库...');
    const [result] = await pool.execute(
      'INSERT INTO posts (user_id, title, content, category_id, status, type) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, title || '', sanitizedContent, category_id || null, status.toString(), postType]
    );

    const postId = result.insertId;
    console.log('笔记插入成功，ID:', postId);

    // 处理图片（图文类型）
    if (postType === 1 && images && images.length > 0) {
      const validUrls = []

      // 处理所有有效的URL
      for (const imageUrl of images) {
        if (imageUrl && typeof imageUrl === 'string') {
          validUrls.push(imageUrl)
        }
      }

      // imageDescriptions 是「图片URL → 描述」，目前只有文字配图会带
      const descOf = imageDescriptions || {}
      const imageIds = []

      // 插入所有有效的图片URL
      for (const [index, imageUrl] of validUrls.entries()) {
        const description = descOf[imageUrl] || null
        const [imageResult] = await pool.execute(
          `INSERT INTO post_images
            (post_id, image_url, idx, description, description_status, description_model,
             description_prompt_version, description_updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            postId.toString(),
            imageUrl,
            index,
            description,
            description ? 2 : 0,
            description ? 'frontend' : null,
            description ? 'text-card' : null,
            description ? new Date() : null
          ]
        )
        imageIds.push(imageResult.insertId)
      }

      await enqueueImageDescriptions({ postId, imageIds }).catch(error => {
        console.warn('图片描述入队失败:', error.message)
      })
    }

    // 处理视频（视频类型）- 修改为单个视频
    if (postType === 2 && video && video.url && typeof video.url === 'string') {
      console.log('🎥 开始处理视频数据...');
      console.log('视频URL:', video.url);
      console.log('封面URL:', video.coverUrl);

      let coverUrl = video.coverUrl || null;
      let duration = null;

      // 如果提供了视频缓冲区，提取封面
      if (video.buffer) {
        try {
          console.log('🖼️ 开始提取视频封面...');
          const thumbnailResult = await extractVideoThumbnail(video.buffer, video.filename || 'video.mp4');
          if (thumbnailResult.success) {
            coverUrl = thumbnailResult.coverUrl;
            console.log('视频封面提取成功:', coverUrl);
          } else {
            console.log('视频封面提取失败:', thumbnailResult.error);
          }
        } catch (error) {
          console.error('处理视频封面失败:', error);
        }
      }

      // 插入视频记录
      console.log('💾 插入视频记录到数据库...');
      await pool.execute(
        'INSERT INTO post_videos (post_id, video_url, cover_url) VALUES (?, ?, ?)',
        [postId.toString(), video.url, coverUrl]
      );
      console.log('视频记录插入成功');
    }

    // 处理标签
    if (tags && tags.length > 0) {
      for (const tagName of tags) {
        // 检查标签是否存在，不存在则创建
        let [tagRows] = await pool.execute('SELECT id FROM tags WHERE name = ?', [tagName]);
        let tagId;

        if (tagRows.length === 0) {
          const [tagResult] = await pool.execute('INSERT INTO tags (name) VALUES (?)', [tagName]);
          tagId = tagResult.insertId;
        } else {
          tagId = tagRows[0].id;
        }

        // 关联笔记和标签
        await pool.execute('INSERT INTO post_tags (post_id, tag_id) VALUES (?, ?)', [postId.toString(), tagId.toString()]);

        // 更新标签使用次数
        await pool.execute('UPDATE tags SET use_count = use_count + 1 WHERE id = ?', [tagId.toString()]);
      }
    }

    // @用户通知统一在管理端审核通过时发送（见 routes/admin.js 的 posts-audit approve），此处不再处理

    console.log(`创建笔记成功 - 用户ID: ${userId}, 笔记ID: ${postId}, 类型: ${postType}`);

    // 待审核的笔记在 audit 表中登记审核记录，草稿不登记
    if (status === POST_STATUS_PENDING) {
      try {
        await pool.execute(
          'INSERT INTO audit (type, target_id, status) VALUES (?, ?, ?)',
          [3, postId, 0]
        );
        console.log(`审核记录创建成功 - 笔记ID: ${postId}`);
      } catch (error) {
        console.error('创建审核记录失败:', error);
      }
    }

    // 已发布笔记进入检索索引；待审/草稿等审核通过后再入队
    if (status === 0) {
      await markPostIndexDirty(postId)
    }

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '发布成功',
      data: { id: postId }
    });
  } catch (error) {
    console.error('创建笔记失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 保存草稿
router.post('/drafts', authenticateToken, async (req, res) => {
  const status = POST_STATUS_DRAFT;
  try {
    const { title, content, category_id, images, video, tags, type, imageDescriptions } = req.body;
    const userId = req.user.id;
    const postType = type || 1; // 默认为图文类型

    console.log('=== 创建笔记请求 ===');
    console.log('用户ID:', userId);
    console.log('标题:', title);
    console.log('内容长度:', content ? content.length : 0);
    console.log('分类ID:', category_id);
    console.log('发布类型:', postType);
    console.log('笔记状态:', status);
    console.log('图片数量:', images ? images.length : 0);
    console.log('视频数据:', video ? JSON.stringify(video) : 'null');
    console.log('标签:', tags);

    // 验证必填字段：发布（待审核）时要求标题和内容，草稿不强制要求
    if (status !== POST_STATUS_DRAFT && (!title || !content)) {
      console.log('验证失败: 标题或内容为空');
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '发布时标题和内容不能为空' });
    }

    // 对内容进行安全过滤，防止XSS攻击
    const sanitizedContent = content ? sanitizeContent(content) : '';

    // 验证发布类型
    if (postType !== 1 && postType !== 2) {
      console.log('验证失败: 无效的发布类型');
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '无效的发布类型' });
    }

    // 插入笔记
    console.log('📝 开始插入笔记到数据库...');
    const [result] = await pool.execute(
      'INSERT INTO posts (user_id, title, content, category_id, status, type) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, title || '', sanitizedContent, category_id || null, status.toString(), postType]
    );

    const postId = result.insertId;
    console.log('笔记插入成功，ID:', postId);

    // 处理图片（图文类型）
    if (postType === 1 && images && images.length > 0) {
      const validUrls = []

      // 处理所有有效的URL
      for (const imageUrl of images) {
        if (imageUrl && typeof imageUrl === 'string') {
          validUrls.push(imageUrl)
        }
      }

      // imageDescriptions 是「图片URL → 描述」，目前只有文字配图会带
      const descOf = imageDescriptions || {}

      // 插入所有有效的图片URL
      // post_images 上是 UNIQUE(post_id, idx)，idx 不写会默认 0，第二张图必然唯一键冲突
      for (const [index, imageUrl] of validUrls.entries()) {
        await pool.execute(
          'INSERT INTO post_images (post_id, image_url, idx, description) VALUES (?, ?, ?, ?)',
          [postId.toString(), imageUrl, index, descOf[imageUrl] || null]
        );
      }
    }

    // 处理视频（视频类型）- 修改为单个视频
    if (postType === 2 && video && video.url && typeof video.url === 'string') {
      console.log('🎥 开始处理视频数据...');
      console.log('视频URL:', video.url);
      console.log('封面URL:', video.coverUrl);

      let coverUrl = video.coverUrl || null;
      let duration = null;

      // 如果提供了视频缓冲区，提取封面
      if (video.buffer) {
        try {
          console.log('🖼️ 开始提取视频封面...');
          const thumbnailResult = await extractVideoThumbnail(video.buffer, video.filename || 'video.mp4');
          if (thumbnailResult.success) {
            coverUrl = thumbnailResult.coverUrl;
            console.log('视频封面提取成功:', coverUrl);
          } else {
            console.log('视频封面提取失败:', thumbnailResult.error);
          }
        } catch (error) {
          console.error('处理视频封面失败:', error);
        }
      }

      // 插入视频记录
      console.log('💾 插入视频记录到数据库...');
      await pool.execute(
        'INSERT INTO post_videos (post_id, video_url, cover_url) VALUES (?, ?, ?)',
        [postId.toString(), video.url, coverUrl]
      );
      console.log('视频记录插入成功');
    }

    // 处理标签
    if (tags && tags.length > 0) {
      for (const tagName of tags) {
        // 检查标签是否存在，不存在则创建
        let [tagRows] = await pool.execute('SELECT id FROM tags WHERE name = ?', [tagName]);
        let tagId;

        if (tagRows.length === 0) {
          const [tagResult] = await pool.execute('INSERT INTO tags (name) VALUES (?)', [tagName]);
          tagId = tagResult.insertId;
        } else {
          tagId = tagRows[0].id;
        }

        // 关联笔记和标签
        await pool.execute('INSERT INTO post_tags (post_id, tag_id) VALUES (?, ?)', [postId.toString(), tagId.toString()]);

        // 更新标签使用次数
        await pool.execute('UPDATE tags SET use_count = use_count + 1 WHERE id = ?', [tagId.toString()]);
      }
    }

    // @用户通知统一在管理端审核通过时发送（见 routes/admin.js 的 posts-audit approve），此处不再处理

    console.log(`创建笔记成功 - 用户ID: ${userId}, 笔记ID: ${postId}, 类型: ${postType}`);

    // 待审核的笔记在 audit 表中登记审核记录，草稿不登记
    if (status === POST_STATUS_PENDING) {
      try {
        await pool.execute(
          'INSERT INTO audit (type, target_id, status) VALUES (?, ?, ?)',
          [3, postId, 0]
        );
        console.log(`审核记录创建成功 - 笔记ID: ${postId}`);
      } catch (error) {
        console.error('创建审核记录失败:', error);
      }
    }

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '发布成功',
      data: { id: postId }
    });
  } catch (error) {
    console.error('创建笔记失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 获取笔记评论列表
router.get('/:id/comments', optionalAuth, async (req, res) => {
  try {
    const postId = req.params.id;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const sort = req.query.sort || 'desc'; // 排序方式：desc（降序）或 asc（升序）
    const currentUserId = req.user ? req.user.id : null;

    console.log(`获取笔记评论列表 - 笔记ID: ${postId}, 页码: ${page}, 每页: ${limit}, 排序: ${sort}, 当前用户ID: ${currentUserId}`);

    // 验证笔记是否存在，且非公开笔记的评论仅作者本人可读取
    const [postRows] = await pool.execute('SELECT id, status, user_id FROM posts WHERE id = ?', [postId.toString()]);
    if (postRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }
    // 非公开笔记统一返回不存在，避免泄露其存在性
    if (postRows[0].status !== 0 && postRows[0].user_id !== currentUserId) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    // 获取顶级评论（parent_id为NULL）：他人只看已过审，本人可看自己的待审/未过审
    const orderBy = sort === 'asc' ? 'ASC' : 'DESC';
    const [rows] = await pool.execute(
      `SELECT c.*, u.nickname, u.avatar as user_avatar, u.id as user_auto_id, u.user_id as user_display_id, u.location as user_location, COALESCE(uv.type, 0) as verified, uv.title as verified_title
       FROM comments c
       LEFT JOIN users u ON c.user_id = u.id
       LEFT JOIN user_verification uv ON u.id = uv.user_id AND uv.status = 1
       WHERE c.post_id = ? AND c.parent_id IS NULL
         AND (c.status = 1 OR (c.user_id = ? AND c.status IN (0, 2)))
       ORDER BY c.is_pinned DESC, c.created_at ${orderBy}
       LIMIT ? OFFSET ?`,
      [postId, currentUserId, limit.toString(), offset.toString()]
    );

    // 为每个评论检查点赞状态
    if (rows.length > 0) {
      const commentIds = rows.map(c => c.id);

      // 批量获取点赞状态
      let likedCommentIds = new Set();
      if (currentUserId) {
        const [likes] = await pool.query(
          'SELECT target_id FROM likes WHERE user_id = ? AND target_type = 2 AND target_id IN (?)',
          [currentUserId.toString(), commentIds]
        );
        likedCommentIds = new Set(likes.map(l => l.target_id.toString()));
      }

      // 批量获取回复数量（按 root_id 统计所有层级的回复，与可见性规则保持一致）
      const [replyCounts] = await pool.query(
        'SELECT root_id, COUNT(*) as count FROM comments WHERE root_id IN (?) AND (status = 1 OR (user_id = ? AND status IN (0, 2))) GROUP BY root_id',
        [commentIds, currentUserId]
      );
      const replyCountMap = {};
      replyCounts.forEach(r => {
        replyCountMap[r.root_id] = r.count;
      });

      // 批量获取评论图片，按 comment_id 组装
      const [commentImgs] = await pool.query(
        'SELECT comment_id, image_url FROM comment_images WHERE comment_id IN (?) ORDER BY comment_id, id',
        [commentIds]
      );
      const commentImageMap = {};
      commentImgs.forEach(img => {
        if (!commentImageMap[img.comment_id]) commentImageMap[img.comment_id] = [];
        commentImageMap[img.comment_id].push(img.image_url);
      });

      // 组装数据
      for (let comment of rows) {
        comment.liked = likedCommentIds.has(comment.id.toString());
        comment.reply_count = replyCountMap[comment.id] || 0;
        comment.images = commentImageMap[comment.id] || [];
      }
    }

    // 获取总数（posts.comment_count 只统计已过审评论，与前台展示口径一致）
    const [countResult] = await pool.execute(
      'SELECT comment_count as total FROM posts WHERE id = ?',
      [postId]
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
    console.error('获取笔记评论列表失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});



// 收藏/取消收藏笔记
router.post('/:id/collect', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const userId = req.user.id;

    // 验证笔记是否存在
    const [postRows] = await pool.execute('SELECT id FROM posts WHERE id = ?', [postId]);
    if (postRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    // 检查是否已经收藏
    const [existingCollection] = await pool.execute(
      'SELECT id FROM collections WHERE user_id = ? AND post_id = ?',
      [userId.toString(), postId.toString()]
    );

    if (existingCollection.length > 0) {
      // 已收藏，执行取消收藏
      await pool.execute(
        'DELETE FROM collections WHERE user_id = ? AND post_id = ?',
        [userId.toString(), postId.toString()]
      );

      // 更新笔记收藏数
      await pool.execute('UPDATE posts SET collect_count = collect_count - 1 WHERE id = ?', [postId.toString()]);

      console.log(`取消收藏成功 - 用户ID: ${userId}, 笔记ID: ${postId}`);
      res.json({ code: RESPONSE_CODES.SUCCESS, message: '取消收藏成功', data: { collected: false } });
    } else {
      // 未收藏，执行收藏
      await pool.execute(
        'INSERT INTO collections (user_id, post_id) VALUES (?, ?)',
        [userId.toString(), postId.toString()]
      );

      // 更新笔记收藏数
      await pool.execute('UPDATE posts SET collect_count = collect_count + 1 WHERE id = ?', [postId.toString()]);

      // 获取笔记作者ID，用于创建通知
      const [postResult] = await pool.execute('SELECT user_id FROM posts WHERE id = ?', [postId.toString()]);
      if (postResult.length > 0) {
        const targetUserId = postResult[0].user_id;

        // 创建通知（不给自己发通知）
        if (targetUserId && targetUserId !== userId) {
          const notificationData = NotificationHelper.createCollectPostNotification(targetUserId, userId, postId);
          const notificationResult = await NotificationHelper.insertNotification(pool, notificationData);
        }
      }

      console.log(`收藏成功 - 用户ID: ${userId}, 笔记ID: ${postId}`);
      res.json({ code: RESPONSE_CODES.SUCCESS, message: '收藏成功', data: { collected: true } });
    }
  } catch (error) {
    console.error('笔记收藏操作失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 更新笔记
router.put('/:id', authenticateToken, async (req, res) => {
  const status = POST_STATUS_PENDING;
  try {
    const postId = req.params.id;
    const { title, content, category_id, images, video, video_url, cover_url, tags } = req.body;
    const userId = req.user.id;

    // 检查笔记是否存在且属于当前用户
    const [postRows] = await pool.execute(
      'SELECT user_id, type, status, title, content, category_id FROM posts WHERE id = ?',
      [postId.toString()]
    );

    if (postRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    if (postRows[0].user_id !== userId) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({ code: RESPONSE_CODES.FORBIDDEN, message: '无权限修改此笔记' });
    }

    const existingPost = postRows[0];
    // 只更新请求里出现的字段；缺省字段沿用库里的值，显式传空值才清空
    const nextTitle = title !== undefined ? (title || '') : existingPost.title;
    const nextContent = content !== undefined ? sanitizeContent(content || '') : existingPost.content;
    const nextCategoryId = category_id !== undefined ? (category_id || null) : existingPost.category_id;

    // 验证必填字段：合并缺省字段后，发布侧更新仍要求标题、内容和分类不能为空
    if (!nextTitle || !nextContent || !nextCategoryId) {
      console.log('验证失败 - 必填字段缺失:', { title: nextTitle, content: nextContent, category_id: nextCategoryId });
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ code: RESPONSE_CODES.VALIDATION_ERROR, message: '发布时标题、内容和分类不能为空' });
    }

    // 更新前的状态：已发布内容编辑后转入待审核，旧索引需要失效
    const originalStatus = existingPost.status;
    const postType = existingPost.type;

    // 更新笔记基本信息；状态由接口决定，编辑后的发布内容重新进入待审核
    await pool.execute(
      'UPDATE posts SET title = ?, content = ?, category_id = ?, status = ?, ai_verdict = NULL, ai_risk = NULL, ai_confidence = NULL, ai_reason = NULL, ai_evidence = NULL, ai_model = NULL, ai_reviewed_at = NULL WHERE id = ?',
      [nextTitle, nextContent, nextCategoryId, status.toString(), postId.toString()]
    );

    // 用户整改后重新提交会开启新的审核周期，旧举报信息不再挂到本轮队列
    if (status === POST_STATUS_PENDING) {
      await pool.execute(
        'INSERT INTO audit (type, target_id, status) VALUES (?, ?, ?)',
        [3, postId, 0]
      );
    }

    // 根据笔记类型处理媒体文件
    if (postType === 2) {
      // 视频笔记：检查是否有视频相关更新
      const hasVideoUpdate = video !== undefined || video_url !== undefined || cover_url !== undefined;

      if (hasVideoUpdate) {
        // 获取原有视频记录
        const [oldVideoRows] = await pool.execute('SELECT video_url, cover_url FROM post_videos WHERE post_id = ?', [postId.toString()]);
        const oldVideoData = oldVideoRows.length > 0 ? oldVideoRows[0] : null;

        let newVideoUrl = null;
        let newCoverUrl = null;
        let shouldCleanupVideo = false;

        if (video && video.url) {
          // 有完整的video对象，说明是新上传的视频
          newVideoUrl = video.url;
          newCoverUrl = video.coverUrl || null;
          shouldCleanupVideo = oldVideoData && oldVideoData.video_url !== newVideoUrl;
        } else if (video_url !== undefined) {
          // 有分离的video_url字段
          newVideoUrl = video_url;
          newCoverUrl = cover_url !== undefined ? cover_url : (oldVideoData ? oldVideoData.cover_url : null);
          shouldCleanupVideo = oldVideoData && oldVideoData.video_url !== newVideoUrl;
        } else if (cover_url !== undefined && oldVideoData) {
          // 仅更新封面，保持原视频URL不变
          newVideoUrl = oldVideoData.video_url;
          newCoverUrl = cover_url;
          shouldCleanupVideo = false; // 仅更新封面，不清理视频文件
        }

        // 更新数据库记录
        if (newVideoUrl) {
          // 删除原有记录
          await pool.execute('DELETE FROM post_videos WHERE post_id = ?', [postId.toString()]);

          // 插入新记录
          await pool.execute(
            'INSERT INTO post_videos (post_id, video_url, cover_url) VALUES (?, ?, ?)',
            [postId.toString(), newVideoUrl, newCoverUrl]
          );

          // 只有在视频URL发生变化时才清理旧视频文件
          if (shouldCleanupVideo && oldVideoData) {
            const oldVideoUrls = [oldVideoData.video_url].filter(url => url);
            const oldCoverUrls = [oldVideoData.cover_url].filter(url => url && url !== newCoverUrl);

            if (oldVideoUrls.length > 0 || oldCoverUrls.length > 0) {
              // 异步清理文件，不阻塞响应
              batchCleanupFiles(oldVideoUrls, oldCoverUrls).catch(error => {
                console.error('清理废弃视频文件失败:', error);
              });
            }
          }
        }
      }
    } else if (images !== undefined) {
      // 图文笔记：只在请求携带 images 时同步图片；未传时保留原图片及其描述
      // 前端不一定回传描述（比如只改了个标题），先留一份原有的，没给就沿用，别把描述弄丢
      const [oldImageRows] = await pool.execute(
        `SELECT id, image_url, description, description_status, description_model,
                description_prompt_version, description_updated_at, description_meta
         FROM post_images WHERE post_id = ?`,
        [postId.toString()]
      );
      const oldImages = new Map(oldImageRows.map(row => [row.image_url, row]));

      await clearImageDescriptionJobs(oldImageRows.map(row => row.id));
      await pool.execute('DELETE FROM post_images WHERE post_id = ?', [postId.toString()]);

      if (images && images.length > 0) {
        const validUrls = []

        // 处理所有有效的URL
        for (const imageUrl of images) {
          if (imageUrl && typeof imageUrl === 'string') {
            validUrls.push(imageUrl)
          }
        }

        const descOf = req.body.imageDescriptions || {}
        const imageIds = []

        // 插入所有有效的图片URL
        for (const [index, imageUrl] of validUrls.entries()) {
          const old = oldImages.get(imageUrl)
          const description = descOf[imageUrl] || (old && old.description) || null
          const status = description ? 2 : 0
          const [imageResult] = await pool.execute(
            `INSERT INTO post_images
              (post_id, image_url, idx, description, description_status, description_model,
               description_prompt_version, description_updated_at, description_meta)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              postId,
              imageUrl,
              index,
              description,
              status,
              descOf[imageUrl] ? 'frontend' : (old ? old.description_model : null),
              descOf[imageUrl] ? 'text-card' : (old ? old.description_prompt_version : null),
              description ? (old && old.description_updated_at ? old.description_updated_at : new Date()) : null,
              descOf[imageUrl] ? null : (old ? old.description_meta : null)
            ]
          )
          imageIds.push(imageResult.insertId)
        }

        await enqueueImageDescriptions({ postId, imageIds }).catch(error => {
          console.warn('图片描述入队失败:', error.message)
        })
      }
    }

    // 只在请求携带 tags 时同步标签；未传时保留原标签关联及使用次数
    if (tags !== undefined) {
      // 获取原有标签列表（在删除前）
      const [oldTagsResult] = await pool.execute(
        'SELECT t.id, t.name FROM tags t JOIN post_tags pt ON t.id = pt.tag_id WHERE pt.post_id = ?',
        [postId.toString()]
      );
      const oldTags = oldTagsResult.map(tag => tag.name);
      const oldTagIds = new Map(oldTagsResult.map(tag => [tag.name, tag.id]));

      // 新标签列表
      const newTags = tags || [];

      // 找出需要删除的标签（在旧标签中但不在新标签中）
      const tagsToRemove = oldTags.filter(tagName => !newTags.includes(tagName));

      // 找出需要新增的标签（在新标签中但不在旧标签中）
      const tagsToAdd = newTags.filter(tagName => !oldTags.includes(tagName));

      // 删除原有标签关联
      await pool.execute('DELETE FROM post_tags WHERE post_id = ?', [postId.toString()]);

      // 减少已删除标签的使用次数
      for (const tagName of tagsToRemove) {
        const tagId = oldTagIds.get(tagName);
        if (tagId) {
          await pool.execute('UPDATE tags SET use_count = GREATEST(use_count - 1, 0) WHERE id = ?', [tagId]);
        }
      }

      // 处理新标签
      if (newTags.length > 0) {
        for (const tagName of newTags) {
          // 检查标签是否存在，不存在则创建
          let [tagRows] = await pool.execute('SELECT id FROM tags WHERE name = ?', [tagName]);
          let tagId;

          if (tagRows.length === 0) {
            const [tagResult] = await pool.execute('INSERT INTO tags (name) VALUES (?)', [tagName]);
            tagId = tagResult.insertId;
          } else {
            tagId = tagRows[0].id;
          }

          // 关联笔记和标签
          await pool.execute('INSERT INTO post_tags (post_id, tag_id) VALUES (?, ?)', [postId, tagId]);

          // 只对新增的标签增加使用次数（不在旧标签列表中的）
          if (tagsToAdd.includes(tagName)) {
            await pool.execute('UPDATE tags SET use_count = use_count + 1 WHERE id = ?', [tagId]);
          }
        }
      }
    }

    // @用户通知统一在管理端审核通过时发送（见 routes/admin.js 的 posts-audit approve），此处不再处理

    console.log(`更新笔记成功 - 用户ID: ${userId}, 笔记ID: ${postId}`);

    // 已发布的笔记编辑后转入待审核，旧索引需要失效
    if (status === 0 || originalStatus === 0) {
      await markPostIndexDirty(postId)
    }

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '更新成功',
      data: { id: postId }
    });
  } catch (error) {
    console.error('更新笔记失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 更新草稿
router.put('/drafts/:id', authenticateToken, async (req, res) => {
  const status = POST_STATUS_DRAFT;
  try {
    const postId = req.params.id;
    const { title, content, category_id, images, video, video_url, cover_url, tags } = req.body;
    const userId = req.user.id;

    // 检查笔记是否存在且属于当前用户
    const [postRows] = await pool.execute(
      'SELECT user_id, type, status, title, content, category_id FROM posts WHERE id = ?',
      [postId.toString()]
    );

    if (postRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    if (postRows[0].user_id !== userId) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({ code: RESPONSE_CODES.FORBIDDEN, message: '无权限修改此笔记' });
    }

    const existingPost = postRows[0];
    // 草稿允许空字段，但仍要区分“没传”和“显式清空”：没传就沿用原值
    const nextTitle = title !== undefined ? (title || '') : existingPost.title;
    const nextContent = content !== undefined ? sanitizeContent(content || '') : existingPost.content;
    const nextCategoryId = category_id !== undefined ? (category_id || null) : existingPost.category_id;

    // 更新前的状态：发布态撤回为草稿时，旧索引需要失效
    const originalStatus = existingPost.status;
    const postType = existingPost.type;

    // 更新笔记基本信息；状态由接口决定，编辑后的发布内容重新进入待审核
    await pool.execute(
      'UPDATE posts SET title = ?, content = ?, category_id = ?, status = ?, ai_verdict = NULL, ai_risk = NULL, ai_confidence = NULL, ai_reason = NULL, ai_evidence = NULL, ai_model = NULL, ai_reviewed_at = NULL WHERE id = ?',
      [nextTitle, nextContent, nextCategoryId, status.toString(), postId.toString()]
    );

    // 用户整改后重新提交会开启新的审核周期，旧举报信息不再挂到本轮队列
    if (status === POST_STATUS_PENDING) {
      await pool.execute(
        'INSERT INTO audit (type, target_id, status) VALUES (?, ?, ?)',
        [3, postId, 0]
      );
    }

    // 根据笔记类型处理媒体文件
    if (postType === 2) {
      // 视频笔记：检查是否有视频相关更新
      const hasVideoUpdate = video !== undefined || video_url !== undefined || cover_url !== undefined;

      if (hasVideoUpdate) {
        // 获取原有视频记录
        const [oldVideoRows] = await pool.execute('SELECT video_url, cover_url FROM post_videos WHERE post_id = ?', [postId.toString()]);
        const oldVideoData = oldVideoRows.length > 0 ? oldVideoRows[0] : null;

        let newVideoUrl = null;
        let newCoverUrl = null;
        let shouldCleanupVideo = false;

        if (video && video.url) {
          // 有完整的video对象，说明是新上传的视频
          newVideoUrl = video.url;
          newCoverUrl = video.coverUrl || null;
          shouldCleanupVideo = oldVideoData && oldVideoData.video_url !== newVideoUrl;
        } else if (video_url !== undefined) {
          // 有分离的video_url字段
          newVideoUrl = video_url;
          newCoverUrl = cover_url !== undefined ? cover_url : (oldVideoData ? oldVideoData.cover_url : null);
          shouldCleanupVideo = oldVideoData && oldVideoData.video_url !== newVideoUrl;
        } else if (cover_url !== undefined && oldVideoData) {
          // 仅更新封面，保持原视频URL不变
          newVideoUrl = oldVideoData.video_url;
          newCoverUrl = cover_url;
          shouldCleanupVideo = false; // 仅更新封面，不清理视频文件
        }

        // 更新数据库记录
        if (newVideoUrl) {
          // 删除原有记录
          await pool.execute('DELETE FROM post_videos WHERE post_id = ?', [postId.toString()]);

          // 插入新记录
          await pool.execute(
            'INSERT INTO post_videos (post_id, video_url, cover_url) VALUES (?, ?, ?)',
            [postId.toString(), newVideoUrl, newCoverUrl]
          );

          // 只有在视频URL发生变化时才清理旧视频文件
          if (shouldCleanupVideo && oldVideoData) {
            const oldVideoUrls = [oldVideoData.video_url].filter(url => url);
            const oldCoverUrls = [oldVideoData.cover_url].filter(url => url && url !== newCoverUrl);

            if (oldVideoUrls.length > 0 || oldCoverUrls.length > 0) {
              // 异步清理文件，不阻塞响应
              batchCleanupFiles(oldVideoUrls, oldCoverUrls).catch(error => {
                console.error('清理废弃视频文件失败:', error);
              });
            }
          }
        }
      }
    } else if (images !== undefined) {
      // 图文笔记：只在请求携带 images 时同步图片；未传时保留原图片及其描述
      // 前端不一定回传描述（比如只改了个标题），先留一份原有的，没给就沿用，别把描述弄丢
      const [oldImageRows] = await pool.execute(
        'SELECT image_url, description FROM post_images WHERE post_id = ?', [postId.toString()]);
      const oldDesc = new Map(oldImageRows.map(row => [row.image_url, row.description]));

      await pool.execute('DELETE FROM post_images WHERE post_id = ?', [postId.toString()]);

      if (images && images.length > 0) {
        const validUrls = []

        // 处理所有有效的URL
        for (const imageUrl of images) {
          if (imageUrl && typeof imageUrl === 'string') {
            validUrls.push(imageUrl)
          }
        }

        const descOf = req.body.imageDescriptions || {}

        // 插入所有有效的图片URL
        // post_images 上是 UNIQUE(post_id, idx)，idx 不写会默认 0，第二张图必然唯一键冲突
        for (const [index, imageUrl] of validUrls.entries()) {
          await pool.execute(
            'INSERT INTO post_images (post_id, image_url, idx, description) VALUES (?, ?, ?, ?)',
            [postId, imageUrl, index, descOf[imageUrl] || oldDesc.get(imageUrl) || null]
          );
        }
      }
    }

    // 只在请求携带 tags 时同步标签；未传时保留原标签关联及使用次数
    if (tags !== undefined) {
      // 获取原有标签列表（在删除前）
      const [oldTagsResult] = await pool.execute(
        'SELECT t.id, t.name FROM tags t JOIN post_tags pt ON t.id = pt.tag_id WHERE pt.post_id = ?',
        [postId.toString()]
      );
      const oldTags = oldTagsResult.map(tag => tag.name);
      const oldTagIds = new Map(oldTagsResult.map(tag => [tag.name, tag.id]));

      // 新标签列表
      const newTags = tags || [];

      // 找出需要删除的标签（在旧标签中但不在新标签中）
      const tagsToRemove = oldTags.filter(tagName => !newTags.includes(tagName));

      // 找出需要新增的标签（在新标签中但不在旧标签中）
      const tagsToAdd = newTags.filter(tagName => !oldTags.includes(tagName));

      // 删除原有标签关联
      await pool.execute('DELETE FROM post_tags WHERE post_id = ?', [postId.toString()]);

      // 减少已删除标签的使用次数
      for (const tagName of tagsToRemove) {
        const tagId = oldTagIds.get(tagName);
        if (tagId) {
          await pool.execute('UPDATE tags SET use_count = GREATEST(use_count - 1, 0) WHERE id = ?', [tagId]);
        }
      }

      // 处理新标签
      if (newTags.length > 0) {
        for (const tagName of newTags) {
          // 检查标签是否存在，不存在则创建
          let [tagRows] = await pool.execute('SELECT id FROM tags WHERE name = ?', [tagName]);
          let tagId;

          if (tagRows.length === 0) {
            const [tagResult] = await pool.execute('INSERT INTO tags (name) VALUES (?)', [tagName]);
            tagId = tagResult.insertId;
          } else {
            tagId = tagRows[0].id;
          }

          // 关联笔记和标签
          await pool.execute('INSERT INTO post_tags (post_id, tag_id) VALUES (?, ?)', [postId, tagId]);

          // 只对新增的标签增加使用次数（不在旧标签列表中的）
          if (tagsToAdd.includes(tagName)) {
            await pool.execute('UPDATE tags SET use_count = use_count + 1 WHERE id = ?', [tagId]);
          }
        }
      }
    }

    // @用户通知统一在管理端审核通过时发送（见 routes/admin.js 的 posts-audit approve），此处不再处理

    console.log(`更新笔记成功 - 用户ID: ${userId}, 笔记ID: ${postId}`);

    // 发布态内容变化才需要重建索引；从发布态撤回/待审也要让旧索引失效
    if (status === 0 || originalStatus === 0) {
      await markPostIndexDirty(postId)
    }

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '更新成功',
      data: { id: postId }
    });
  } catch (error) {
    console.error('更新笔记失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 删除笔记
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const userId = req.user.id;

    // 检查笔记是否存在且属于当前用户
    const [postRows] = await pool.execute(
      'SELECT user_id FROM posts WHERE id = ?',
      [postId.toString()]
    );

    if (postRows.length === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '笔记不存在' });
    }

    if (postRows[0].user_id !== userId) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({ code: RESPONSE_CODES.FORBIDDEN, message: '无权限删除此笔记' });
    }

    // 获取笔记关联的标签，减少标签使用次数
    const [tagResult] = await pool.execute(
      'SELECT tag_id FROM post_tags WHERE post_id = ?',
      [postId.toString()]
    );

    // 减少标签使用次数
    for (const tag of tagResult) {
      await pool.execute('UPDATE tags SET use_count = GREATEST(use_count - 1, 0) WHERE id = ?', [tag.tag_id.toString()]);
    }

    // 获取笔记关联的视频文件，用于清理
    const [videoRows] = await pool.execute('SELECT video_url, cover_url FROM post_videos WHERE post_id = ?', [postId.toString()]);

    // 删除相关数据（由于外键约束，需要按顺序删除）
    const [imageRows] = await pool.execute('SELECT id FROM post_images WHERE post_id = ?', [postId.toString()]);
    await clearImageDescriptionJobs(imageRows.map(row => row.id));
    await pool.execute('DELETE FROM post_images WHERE post_id = ?', [postId.toString()]);
    await pool.execute('DELETE FROM post_videos WHERE post_id = ?', [postId.toString()]);
    await pool.execute('DELETE FROM post_tags WHERE post_id = ?', [postId.toString()]);
    await pool.execute('DELETE FROM likes WHERE target_type = 1 AND target_id = ?', [postId.toString()]);
    await pool.execute('DELETE FROM collections WHERE post_id = ?', [postId.toString()]);
    await pool.execute('DELETE FROM comments WHERE post_id = ?', [postId.toString()]);
    await pool.execute('DELETE FROM notifications WHERE target_id = ?', [postId.toString()]);

    // 清理关联的视频文件
    if (videoRows.length > 0) {
      const videoUrls = videoRows.map(row => row.video_url).filter(url => url);
      const coverUrls = videoRows.map(row => row.cover_url).filter(url => url);

      // 异步清理文件，不阻塞响应
      batchCleanupFiles(videoUrls, coverUrls).catch(error => {
        console.error('清理笔记关联视频文件失败:', error);
      });
    }

    // 最后删除笔记
    await pool.execute('DELETE FROM posts WHERE id = ?', [postId.toString()]);
    await markPostIndexDirty(postId, 1);

    console.log(`删除笔记成功 - 用户ID: ${userId}, 笔记ID: ${postId}`);

    res.json({
      code: RESPONSE_CODES.SUCCESS,
      message: '删除成功'
    });
  } catch (error) {
    console.error('删除笔记失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

// 取消收藏笔记
router.delete('/:id/collect', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const userId = req.user.id;

    console.log(`取消收藏 - 用户ID: ${userId}, 笔记ID: ${postId}`);

    // 删除收藏记录
    const [result] = await pool.execute(
      'DELETE FROM collections WHERE user_id = ? AND post_id = ?',
      [userId.toString(), postId.toString()]
    );

    if (result.affectedRows === 0) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '收藏记录不存在' });
    }

    // 更新笔记收藏数
    await pool.execute('UPDATE posts SET collect_count = collect_count - 1 WHERE id = ?', [postId.toString()]);

    console.log(`取消收藏成功 - 用户ID: ${userId}, 笔记ID: ${postId}`);
    res.json({ code: RESPONSE_CODES.SUCCESS, message: '取消收藏成功', data: { collected: false } });
  } catch (error) {
    console.error('取消笔记收藏失败:', error);
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ code: RESPONSE_CODES.ERROR, message: ERROR_MESSAGES.INTERNAL_SERVER_ERROR });
  }
});

module.exports = router;
