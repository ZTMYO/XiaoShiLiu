/**
 * 语义检索适配层。
 *
 * 前端仍然只调用 GET /api/search；这里在服务端决定走关键词还是 RAG，
 * 返回结构与原搜索接口保持一致，页面不需要知道检索模式。
 *
 * 排序以文章主题为主，正文语义次之，图片只做补充，避免背景元素影响结果。
 */
const { pool, features, rag } = require('../config/config');
const { recordAiUsage } = require('./aiUsage');

const RAG_SEARCH_PATH = '/api/search';
const RAG_TAG_PATH = '/api/tag-recommend';
const INTENT_CACHE_TTL = 10 * 60 * 1000;
const INTENT_CACHE_MAX = 200;
const TAG_INTENT_MIN = 0.3;
// 视觉属性兜底词表，按查询主题分组匹配。
const VISUAL_TERM_GROUPS = [
  {
    pattern: /肌肉|腹肌|胸肌|身材|健身|线条|体脂/,
    terms: ['肌肉', '胸肌', '腹肌', '赤裸上身', '健身', '身材', '线条', '体脂', '健硕', '体格']
  },
  {
    pattern: /帅哥|男生|男性|男孩|男人/,
    terms: ['帅哥', '年轻男性', '年轻男子', '男生', '少年', '俊朗', '男性', '男子']
  },
  {
    pattern: /美女|女生|女性|女孩|女人/,
    terms: ['美女', '年轻女性', '年轻女子', '女生', '少女', '漂亮', '女性', '女子']
  },
  {
    pattern: /穿搭|衣服|服装|搭配|穿着/,
    terms: ['穿搭', '上衣', '外套', '裙', '裤', '鞋', '服装', '搭配', '穿着']
  },
  {
    pattern: /颜值|脸|五官|长相|容貌/,
    terms: ['颜值', '面部', '五官', '容貌', '脸']
  },
  {
    pattern: /发型|头发/,
    terms: ['发型', '短发', '长发', '刘海', '卷发', '头发']
  },
  {
    pattern: /腿|长腿/,
    terms: ['腿', '长腿', '短裤', '裙']
  },
  {
    pattern: /写真|肖像/,
    terms: ['写真', '肖像', '人物']
  }
];

const intentCache = new Map();

function ragUrl() {
  return String(rag.serviceUrl || '').replace(/\/+$/, '');
}

async function postRag(path, body, timeout = rag.timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(`${ragUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`RAG ${path} 返回 ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 汇总单次搜索的 AI 用量；单次 RAG 调用失败不影响主站搜索。 */
function emptyUsage() {
  return { inputTokens: 0, outputTokens: 0, cost: 0 };
}

function addUsage(target, usage) {
  if (!usage) return target;
  target.inputTokens += Number(usage.inputTokens) || 0;
  target.outputTokens += Number(usage.outputTokens) || 0;
  target.cost += Number(usage.cost) || 0;
  return target;
}

async function callRag(mode, query, limit) {
  const data = await postRag(RAG_SEARCH_PATH, {
    query,
    mode,
    limit
  });
  return {
    results: Array.isArray(data.results) ? data.results : [],
    usage: data.usage || emptyUsage(),
    model: data.model || null
  };
}

/**
 * 查询意图：用 tag 向量估计查询对应的主题标签和分类。
 * 结果只用于排序和过滤，不返回给前端。
 */
async function getQueryIntent(query) {
  const queryText = query.trim();
  const key = queryText;
  const cached = intentCache.get(key);
  if (cached && Date.now() - cached.at < INTENT_CACHE_TTL) {
    return { ...cached.value, usage: emptyUsage() };
  }

  try {
    const data = await postRag(RAG_TAG_PATH, {
      title: queryText.slice(0, 100),
      limit: 20
    }, Math.min(rag.timeoutMs || 3000, 3000));
    const value = {
      tags: (Array.isArray(data.tags) ? data.tags : [])
        .map(tag => ({ name: String(tag.name || '').trim(), cosine: Number(tag.cosine) || 0 }))
        .filter(tag => tag.name && tag.cosine > 0),
      categories: (Array.isArray(data.categories) ? data.categories : [])
        .map(category => ({ name: String(category.name || '').trim(), weight: Number(category.weight) || 0 }))
        .filter(category => category.name && category.weight > 0),
      model: data.model || null,
      usage: data.usage || emptyUsage()
    };
    if (!value.tags.length && !value.categories.length) return null;

    if (intentCache.size >= INTENT_CACHE_MAX) {
      intentCache.delete(intentCache.keys().next().value);
    }
    intentCache.set(key, {
      at: Date.now(),
      value: {
        tags: value.tags,
        categories: value.categories,
        model: value.model
      }
    });
    return value;
  } catch (error) {
    return null;
  }
}

/**
 * 两路检索各自按 post_id 归并。
 * 同一篇笔记可能命中多个正文块或图片，只保留最高分，避免重复卡片。
 */
function mergeHits(postHits, imageHits) {
  const byPost = new Map();

  const add = (hit, source) => {
    const postId = hit && hit.post_id != null ? String(hit.post_id) : '';
    if (!postId) return;

    const score = Number(hit.score) || 0;
    const strength = Number(hit.strength) || 0;
    const existing = byPost.get(postId);

    if (existing) {
      existing.score = Math.max(existing.score, score);
      existing.strength = Math.max(existing.strength, strength);
      existing.sources.add(source);
      if (source === 'image' && hit.image_url && strength >= existing.imageStrength) {
        existing.imageUrl = hit.image_url;
        existing.imageStrength = strength;
      }
      if (!existing.postTitle && hit.post_title) existing.postTitle = hit.post_title;
      return;
    }

    byPost.set(postId, {
      postId,
      postTitle: hit.post_title || '',
      score,
      strength,
      imageUrl: source === 'image' ? hit.image_url || null : null,
      imageStrength: source === 'image' ? strength : -1,
      sources: new Set([source])
    });
  };

  for (const hit of postHits) add(hit, 'text');
  for (const hit of imageHits) add(hit, 'image');

  return [...byPost.values()].sort((a, b) => b.score - a.score || b.strength - a.strength);
}

function matchesType(post, type) {
  if (type === 'posts') return Number(post.type) === 1;
  if (type === 'videos') return Number(post.type) === 2;
  return true;
}

/**
 * 按候选顺序回主库取完整卡片数据。
 * RAG 只负责“哪些 post_id 相关”，封面、作者、点赞状态、标签仍然以主库为准。
 */
async function hydratePosts(postIds, type, currentUserId) {
  if (!postIds.length) return [];

  const [rows] = await pool.query(
    `SELECT p.*, u.nickname, u.avatar AS user_avatar, u.user_id AS author_account, u.location,
            c.name AS category_name
     FROM posts p
     LEFT JOIN users u ON p.user_id = u.id
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.id IN (?) AND p.status = 0`,
    [postIds]
  );

  const byId = new Map(rows.map(post => [String(post.id), post]));
  const ordered = postIds
    .map(id => byId.get(String(id)))
    .filter(Boolean)
    .filter(post => matchesType(post, type));

  if (!ordered.length) return [];

  const ids = ordered.map(post => post.id);

  const [videos] = await pool.query(
    'SELECT post_id, video_url, cover_url FROM post_videos WHERE post_id IN (?)',
    [ids]
  );
  const videoMap = new Map(videos.map(video => [String(video.post_id), video]));

  const [images] = await pool.query(
    'SELECT post_id, image_url, description FROM post_images WHERE post_id IN (?)',
    [ids]
  );
  const imageMap = new Map();
  const imageDescMap = new Map();
  for (const image of images) {
    const key = String(image.post_id);
    if (!imageMap.has(key)) imageMap.set(key, []);
    imageMap.get(key).push(image.image_url);
    if (!imageDescMap.has(key)) imageDescMap.set(key, []);
    if (image.description) imageDescMap.get(key).push(image.description);
  }

  const [tags] = await pool.query(
    'SELECT pt.post_id, t.id, t.name FROM tags t JOIN post_tags pt ON t.id = pt.tag_id WHERE pt.post_id IN (?)',
    [ids]
  );
  const tagMap = new Map();
  for (const tag of tags) {
    const key = String(tag.post_id);
    if (!tagMap.has(key)) tagMap.set(key, []);
    tagMap.get(key).push({ id: tag.id, name: tag.name });
  }

  let likedPostIds = new Set();
  let collectedPostIds = new Set();
  if (currentUserId) {
    const [likes] = await pool.query(
      'SELECT target_id FROM likes WHERE user_id = ? AND target_type = 1 AND target_id IN (?)',
      [String(currentUserId), ids]
    );
    likedPostIds = new Set(likes.map(like => String(like.target_id)));

    const [collections] = await pool.query(
      'SELECT post_id FROM collections WHERE user_id = ? AND post_id IN (?)',
      [String(currentUserId), ids]
    );
    collectedPostIds = new Set(collections.map(collection => String(collection.post_id)));
  }

  for (const post of ordered) {
    const key = String(post.id);
    post.avatar = post.user_avatar;
    post.author = post.nickname;
    post.tags = tagMap.get(key) || [];
    post.liked = likedPostIds.has(key);
    post.collected = collectedPostIds.has(key);

    if (Number(post.type) === 2) {
      const video = videoMap.get(key);
      post.images = video && video.cover_url ? [video.cover_url] : [];
      post.video_url = video ? video.video_url : null;
      post.image = video && video.cover_url ? video.cover_url : null;
    } else {
      const postImages = imageMap.get(key) || [];
      post.images = postImages;
      post.image = postImages.length ? postImages[0] : null;
    }

    // 图片主体复核只在后端用，不随 JSON 返回给前端
    Object.defineProperty(post, '_imageDescriptions', {
      value: imageDescMap.get(key) || [],
      enumerable: false
    });
  }

  return ordered;
}

function normalize(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, '');
}

function queryTokens(query) {
  return String(query || '').split(/[\s,，、]+/).map(item => item.trim()).filter(Boolean);
}

/** 标题、标签、正文是否在字面上包含查询（多词查询要求每个词都出现） */
function includesQuery(text, query) {
  const source = normalize(text);
  const full = normalize(query);
  if (!source || !full) return false;
  if (source.includes(full)) return true;

  const tokens = queryTokens(query).map(normalize).filter(token => token.length >= 2);
  return tokens.length > 1 && tokens.every(token => source.includes(token));
}

/** 精确短语命中的笔记可能被向量召回漏掉，单独从主库补进来 */
async function fetchExactPostIds(query, type, limit) {
  const escaped = String(query).replace(/[\\%_]/g, '\\$&');
  const like = `%${escaped}%`;
  const conditions = ['p.status = 0', '(p.title LIKE ? OR p.content LIKE ?)'];
  const params = [like, like];

  if (type === 'posts') {
    conditions.push('p.type = 1');
  } else if (type === 'videos') {
    conditions.push('p.type = 2');
  }

  const [rows] = await pool.query(
    `SELECT p.id
     FROM posts p
     WHERE ${conditions.join(' AND ')}
     ORDER BY (p.title LIKE ?) DESC, (p.content LIKE ?) DESC, p.created_at DESC
     LIMIT ?`,
    [...params, like, like, Math.max(1, Math.min(limit, 50))]
  );

  return rows.map(row => String(row.id));
}

/** 文字类图片不作为视觉主体召回，避免把文字卡片里的装饰色块当成真实场景 */
function isTextImageDescription(description) {
  const text = String(description || '');
  if (text.startsWith('[文字配图]')) return true;
  const type = text.match(/图像类型\s*[：:]\s*([^\n\r]+)/)?.[1] || '';
  return /文字|排版|海报|表情包|便签|卡片|聊天界面/.test(type);
}

/** 取图片描述“主体：”整行；视觉属性可能写在人物后面的逗号里 */
function imageSubjectText(description) {
  if (isTextImageDescription(description)) return '';
  const text = String(description || '');
  const match = text.match(/主体\s*[：:]\s*([^\n\r]+)/);
  const line = match ? match[1] : text.split(/[\n\r]/)[0];
  return normalize(line);
}

/** 图片补召回只看主体第一段和内嵌文字；拼图后半段的背景场景不参与 */
function imageTextForMatch(description) {
  if (isTextImageDescription(description)) return '';
  const text = String(description || '');
  const subject = text.match(/主体\s*[：:]\s*([^\n\r]+)/)?.[1] || '';
  const primary = subject.split(/[；;]/)[0];
  const embedded = text.match(/图片内嵌文字\s*[：:]\s*([^\n\r]+)/)?.[1] || '';
  return normalize(`${primary} ${embedded}`);
}

function visualTermsForQuery(query) {
  const terms = new Set();
  for (const group of VISUAL_TERM_GROUPS) {
    if (!group.pattern.test(query)) continue;
    for (const term of group.terms) terms.add(normalize(term));
  }
  return [...terms];
}

function queryGender(query) {
  const text = normalize(query);
  const male = /男|帅哥|男生|男性|男友|大叔/.test(text);
  const female = /女|美女|女生|女性|女友|姐妹/.test(text);
  if (male && !female) return 'male';
  if (female && !male) return 'female';
  return null;
}

function postGenders(post) {
  const text = (post._imageDescriptions || []).map(imageSubjectText).join(' ');
  return {
    male: /男性|男子|男生|男孩|男人|男士|少年|大叔|老头/.test(text),
    female: /女性|女子|女生|女孩|女人|女士|少女|姐妹/.test(text)
  };
}

/** 查询明确要求性别时，过滤掉只有相反性别图片的笔记；描述没写性别时不拦 */
function matchesGender(post, query) {
  const wanted = queryGender(query);
  if (!wanted) return true;
  const genders = postGenders(post);
  if (!genders.male && !genders.female) return true;
  return wanted === 'male' ? genders.male : genders.female;
}

/**
 * 图片主体是否命中查询对应的具体视觉属性。
 * 只按明确属性词匹配，不做单字放行。
 */
function imagePrimaryMatches(query, descriptions) {
  const full = normalize(query);
  const terms = visualTermsForQuery(query);
  if (!full || !terms.length) return false;

  for (const description of descriptions || []) {
    const subject = imageSubjectText(description);
    if (!subject) continue;
    if (subject.includes(full)) return true;
    if (terms.some(term => subject.includes(term))) return true;
  }
  return false;
}

function subjectQueryTerms(query) {
  const full = normalize(query);
  if (!full) return [];
  const terms = [full];
  // 常见名词后缀归一化后再匹配主体，不按单字泛匹配。
  if (full.length > 1 && /[朵儿子]$/.test(full)) {
    terms.push(full.slice(0, -1));
  }
  return terms;
}

function imageSubjectLooseMatch(query, descriptions) {
  const terms = subjectQueryTerms(query);
  if (!terms.length) return false;

  for (const description of descriptions || []) {
    const text = imageTextForMatch(description);
    if (!text) continue;
    if (terms.some(term => text.includes(term))) return true;
  }
  return false;
}

function collectImageSubjectMatches(posts, hitMap, query, articleIds) {
  const matches = [];

  for (const post of posts) {
    const key = String(post.id);
    if (articleIds.has(key)) continue;
    if (!matchesGender(post, query)) continue;

    const hit = hitMap.get(key);
    if (!hit || !hit.sources.has('image')) continue;
    if (Number(hit.strength) < 0.45) continue;
    if (!imageSubjectLooseMatch(query, post._imageDescriptions)) continue;

    matches.push({
      post,
      strength: Number(hit.strength) || 0,
      score: Number(hit.score) || 0
    });
  }

  return matches
    .sort((a, b) => b.strength - a.strength || b.score - a.score)
    .map(item => item.post);
}

function collectVisualMatches(posts, hitMap, query, articleIds) {
  if (!visualTermsForQuery(query).length) return [];
  const visual = [];

  for (const post of posts) {
    const key = String(post.id);
    if (articleIds.has(key)) continue;
    if (!matchesGender(post, query)) continue;
    const hit = hitMap.get(key);
    if (!hit || !hit.sources.has('image')) continue;
    if (Number(hit.strength) < 0.45) continue;
    if (!imagePrimaryMatches(query, post._imageDescriptions)) continue;
    visual.push({ post, strength: Number(hit.strength) || 0, score: Number(hit.score) || 0 });
  }

  return visual
    .sort((a, b) => b.strength - a.strength || b.score - a.score)
    .map(item => item.post);
}

/** 文章标签和查询意图标签的重合度，取最大余弦，避免多个泛标签刷分 */
function scoreTagIntent(tags, intentTags) {
  let best = 0;
  for (const tag of tags || []) {
    const name = normalize(tag.name);
    if (!name) continue;
    for (const intent of intentTags) {
      const expected = normalize(intent.name);
      if (!expected) continue;
      if (name === expected || name.includes(expected) || expected.includes(name)) {
        best = Math.max(best, intent.cosine);
      }
    }
  }
  return best;
}

/**
 * 查询意图对应的分类白名单。
 * 意图分类不集中时不做硬过滤，避免误伤。
 */
function allowedCategories(intent) {
  if (!intent || !intent.categories.length) return null;

  const sorted = [...intent.categories].sort((a, b) => b.weight - a.weight);
  const top = sorted[0].weight;
  if (top < 0.3) return null;

  const threshold = Math.max(0.1, top * 0.25);
  const allowed = new Set(sorted.filter(item => item.weight >= threshold).map(item => item.name));
  return allowed.size ? allowed : null;
}

/**
 * 文章主信号排序。
 *
 * 短查询（≤6 个字）必须命中标题、标签或查询意图标签之一，否则即使图片
 * 描述里有这个词也不进候选；长查询允许正文语义命中，因为问题式表达很难
 * 在标题里逐字出现。
 */
function rankByArticle(posts, hitMap, query, intent) {
  const intentTags = intent ? intent.tags : [];
  const categorySet = allowedCategories(intent);
  const shortQuery = normalize(query).length <= 6;
  const ranked = [];

  for (const post of posts) {
    const hit = hitMap.get(String(post.id));
    if (!hit) continue;
    if (!matchesGender(post, query)) continue;

    const titleHit = includesQuery(post.title, query);
    const exactTitle = normalize(post.title) === normalize(query) ||
      (titleHit && normalize(query).length >= 8);
    // 只有长句才把正文原句当强信号，避免短词命中正文后压过标题和标签
    const exactPhraseQuery = normalize(query).length >= 6;
    const fullContentHit = exactPhraseQuery && normalize(post.content).includes(normalize(query));
    const contentHit = exactPhraseQuery && includesQuery(post.content, query);
    const tagLexical = (post.tags || []).some(tag => includesQuery(tag.name, query));
    const tagIntent = scoreTagIntent(post.tags, intentTags);
    const articleSignal = titleHit || tagLexical || tagIntent >= TAG_INTENT_MIN;
    const hasText = hit.sources.has('text');
    const hasImage = hit.sources.has('image');

    if (shortQuery && !articleSignal && !fullContentHit) continue;
    if (!hasText && !articleSignal && !contentHit) continue;
    const categoryMismatch = categorySet && post.category_name && !categorySet.has(post.category_name);
    const categoryPenalty = categoryMismatch ? 0.6 : 0;

    // 正文原句命中优先于普通语义命中，避免“搜原句却排不到第一”。
    const score =
      (fullContentHit ? 2.5 : contentHit ? 0.8 : 0) +
      (exactTitle ? 2 : 0) +
      (titleHit ? 0.8 : 0) +
      tagIntent +
      (hasText ? 0.35 : 0) +
      (hasImage ? 0.08 : 0) +
      (Number(hit.score) || 0) * 2 -
      categoryPenalty;

    ranked.push({ post, score, titleHit, exactTitle, tagIntent });
  }

  ranked.sort((a, b) => b.score - a.score || b.tagIntent - a.tagIntent);
  return ranked.map(item => item.post);
}

/**
 * 标签统计来自最终候选集，并按候选名次加权：
 * 越靠前的笔记里的标签权重越高，避免只有“出现次数”而没有相关性。
 */
function buildTagStats(posts, limit = 10) {
  const stats = new Map();

  posts.forEach((post, index) => {
    const rankWeight = 1 / (index + 1);
    for (const tag of post.tags || []) {
      const name = tag.name;
      if (!name) continue;
      const entry = stats.get(name) || { count: 0, weight: 0 };
      entry.count += 1;
      entry.weight += rankWeight;
      stats.set(name, entry);
    }
  });

  return [...stats.entries()]
    .sort((a, b) => b[1].weight - a[1].weight || b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, entry]) => ({
      id: name,
      label: name,
      count: entry.count
    }));
}

function responseFor({ keyword, tag, type, posts, tagStats, page, limit, total }) {
  const pagination = {
    page,
    limit,
    total,
    pages: Math.ceil(total / limit)
  };

  if (type === 'all') {
    return {
      keyword,
      tag,
      type,
      data: posts,
      tagStats,
      pagination
    };
  }

  return {
    keyword,
    tag,
    type,
    posts: {
      data: posts,
      tagStats,
      pagination
    }
  };
}

/**
 * 混合检索入口。
 * 返回 null 表示“本次不走语义检索”，由调用方继续执行原有关键词 SQL。
 */
async function searchSemantic({ keyword, tag, type, page, limit, currentUserId }) {
  if (!features.rag || !features.semanticSearch) return null;
  if (type === 'users') return null;
  if (!keyword || !keyword.trim()) return null;

  const query = keyword.trim();
  const requestLimit = Math.min(Math.max(Number(limit) * 3, 20), rag.topK || 50);
  const startedAt = Date.now();

  let postHits = [];
  let imageHits = [];
  let intent = null;
  const usage = emptyUsage();
  let model = null;
  let partialError = false;

  const logUsage = (status = 0, errorCode = null) => recordAiUsage({
    taskType: 'search',
    provider: 'dashscope',
    model,
    userId: currentUserId,
    status,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cost: usage.cost,
    latencyMs: Date.now() - startedAt,
    errorCode
  });

  try {
    const [postResult, imageResult, intentResult] = await Promise.allSettled([
      callRag('post', query, requestLimit),
      callRag('image', query, requestLimit),
      getQueryIntent(query)
    ]);

    if (postResult.status === 'fulfilled') {
      postHits = postResult.value.results;
      model = model || postResult.value.model;
      addUsage(usage, postResult.value.usage);
    } else {
      partialError = true;
    }

    if (imageResult.status === 'fulfilled') {
      imageHits = imageResult.value.results;
      model = model || imageResult.value.model;
      addUsage(usage, imageResult.value.usage);
    } else {
      partialError = true;
    }

    if (intentResult.status === 'fulfilled' && intentResult.value) {
      intent = intentResult.value;
      model = model || intentResult.value.model;
      addUsage(usage, intentResult.value.usage);
    }
  } catch (error) {
    console.warn('RAG 检索失败，回退关键词搜索:', error.message);
    return null;
  }

  const merged = mergeHits(postHits, imageHits);

  // 向量召回可能漏掉正文原句，单独补主库精确命中的 post_id
  if (normalize(query).length >= 6) {
    try {
      const exactIds = await fetchExactPostIds(query, type, requestLimit);
      const existing = new Set(merged.map(item => item.postId));
      for (const postId of exactIds) {
        if (existing.has(postId)) continue;
        existing.add(postId);
        merged.push({
          postId,
          postTitle: '',
          score: 0,
          strength: 0,
          imageUrl: null,
          imageStrength: -1,
          sources: new Set(['text'])
        });
      }
    } catch (error) {
      console.warn('精确短语补召回失败，不影响语义结果:', error.message);
    }
  }

  if (!merged.length) {
    await logUsage(partialError ? 1 : 0, partialError ? 'RAG_PARTIAL' : null);
    return null;
  }

  const hitMap = new Map(merged.map(item => [item.postId, item]));
  const posts = await hydratePosts(merged.map(item => item.postId), type, currentUserId);
  if (!posts.length) {
    await logUsage(partialError ? 1 : 0, partialError ? 'RAG_PARTIAL' : null);
    return null;
  }

  // 先按文章主题严格排；文章结果不足时，用图片主体补召回，避免小社区出现空页。
  const articleRanked = rankByArticle(posts, hitMap, query, intent);
  const visualRanked = collectVisualMatches(posts, hitMap, query, new Set(articleRanked.map(post => String(post.id))));
  const subjectRanked = collectImageSubjectMatches(posts, hitMap, query, new Set(articleRanked.map(post => String(post.id))));

  const imageFallback = [];
  const seen = new Set();
  for (const post of [...visualRanked, ...subjectRanked]) {
    const key = String(post.id);
    if (seen.has(key)) continue;
    seen.add(key);
    imageFallback.push(post);
  }

  // 图片兜底卡片使用命中的那张图做封面；缩略图由前端按 OSS 原图地址生成
  for (const post of imageFallback) {
    const hit = hitMap.get(String(post.id));
    if (hit?.imageUrl) post.image = hit.imageUrl;
  }

  if (!articleRanked.length && !imageFallback.length) {
    await logUsage(partialError ? 1 : 0, partialError ? 'RAG_PARTIAL' : null);
    return null;
  }

  // 图片兜底排在文章结果之后，且不参与文章标签统计。
  const tagStats = buildTagStats(articleRanked.length ? articleRanked : imageFallback);
  const combined = tag
    ? [...articleRanked, ...imageFallback].filter(post => (post.tags || []).some(item => item.name === tag))
    : [...articleRanked, ...imageFallback];
  const total = combined.length;
  const offset = (page - 1) * limit;
  const pagePosts = combined.slice(offset, offset + limit);

  await logUsage(0, partialError ? 'RAG_PARTIAL' : null);

  return responseFor({
    keyword,
    tag,
    type,
    posts: pagePosts,
    tagStats,
    page,
    limit,
    total
  });
}

module.exports = { searchSemantic };
