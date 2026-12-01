# RAG 检索服务

独立于主 Express 的检索进程。主后端通过 `RAG_SERVICE_URL` 调用，不把 LanceDB 和 embedding 依赖塞进社区主服务。

## 本地启动

```bash
cd rag-service
cp .env.example .env
# 填 MYSQL_*、DASHSCOPE_API_KEY；不要把 .env 提交
npm install
npm run ingest        # 图片描述
npm run ingest-post   # 笔记正文语义块
npm run ingest-tags   # 标签向量
npm start             # 默认 5175
```

主项目 `express-project/.env`：

```env
FEATURE_RAG=true
FEATURE_SEMANTIC_SEARCH=true
RAG_SERVICE_URL=http://127.0.0.1:5175
```

主后端 `/api/search` 会在配置开启时调用本服务；服务不可用、索引为空或没有命中时自动回退关键词 SQL。前端不需要加按钮。

## 数据

- `data/` 存 LanceDB 索引、质心和 tag→分类归属，已加入 `.gitignore`。
- 全量重建直接重跑三条 ingest；文本没变的行会复用旧向量，不会重复调用 embedding。
- 后台 `/admin/ai` 可以切换 AI 开关、改服务地址和查询参数；配置写入 `system_settings`，保存后立即生效。
- 当前索引由百炼 `qwen3-vl-embedding` 构建；更换模型后需要重建三条索引。
- API Key 只放在本目录 `.env`，不写入数据库，也不在后台页面展示。

## 查询模式

- `post`：笔记正文语义块。
- `image`：图片描述；文字类图片只参与 BM25 字面命中。
- `tags`：标题→标签推荐，不参与主搜索。
