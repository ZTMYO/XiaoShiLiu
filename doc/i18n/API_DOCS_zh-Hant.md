# API 接口文檔

## 專案資訊
- **專案名稱**: 小石榴圖文社區
- **版本**: v1.3.3
- **基礎URL**: `http://localhost:3001`
- **數據庫**: xiaoshiliu (MySQL)
- **更新時間**: 2026-12-09

## 通用說明

### 響應格式
所有API接口統一返回JSON格式，結構如下：

```json
{
  "code": 200,
  "message": "success",
  "data": {}
}
```

### 狀態碼說明
- `200`: 請求成功
- `400`: 請求參數錯誤
- `401`: 未授權，需要登錄
- `403`: 禁止訪問
- `404`: 資源不存在
- `409`: 資源衝突（如郵箱、用戶ID已被佔用）
- `500`: 伺服器內部錯誤

### 認證說明
需要認證的接口在請求頭中攜帶存取令牌：
```
Authorization: Bearer <access_token>
```

**令牌類型與有效期**

| 令牌 | 說明 | 有效期 |
|------|------|--------|
| `access_token` | 接口鑑權憑證，JWT 格式 | 7 天，由 `JWT_EXPIRES_IN` 配置，預設 `7d` |
| `refresh_token` | 用於換取新令牌，JWT 格式 | 30 天，由 `REFRESH_TOKEN_EXPIRES_IN` 配置，預設 `30d` |
| 服務端會話 | `user_sessions` 表記錄，登錄時寫入 | 7 天，每次刷新令牌後重新計時 |

> 實際可用時長取服務端會話與 JWT 有效期中的較短者。若連續 7 天未調用刷新接口，會話記錄先失效，刷新令牌即使未滿 30 天也無法繼續使用。

**刷新令牌**

存取令牌過期後，攜帶 `refresh_token` 調用 `POST /api/auth/refresh` 獲取新的一對令牌。刷新成功後服務端會把會話有效期重置為 7 天，`user_sessions` 中舊令牌同時被新令牌替換。

**鑑權失敗響應**

| 狀態碼 | 提示信息 | 觸發原因 |
|--------|----------|----------|
| 401 | 訪問令牌缺失 | 請求頭未攜帶 `Authorization` |
| 401 | 無效的訪問令牌 | 令牌格式錯誤、簽名校驗失敗或已過期 |
| 401 | 用戶不存在或已被禁用 | 令牌對應的用戶已刪除或被禁用 |
| 401 | 會話已過期，請重新登錄 | 會話記錄已失效（退出登錄、重新登錄、修改/重置密碼或超過有效期） |
| 403 | 賬戶已被禁用 | 登錄時檢測到 `is_active = 0` |

**單會話機制**

同一用戶同時只保留一個有效會話：調用登錄接口會把該用戶此前所有會話置為失效，舊設備上的令牌隨即返回 401。退出登錄只失效當前設備對應的會話。修改密碼會吊銷除當前設備外的全部會話；通過郵箱重置密碼會吊銷該賬號的全部會話，舊 `access_token` 與 `refresh_token` 同時失效。

**關於 `expires_in`**

登錄、註冊與刷新接口響應中的 `expires_in` 是 `access_token` 的實際有效期（秒），由 `JWT_EXPIRES_IN` 決定：預設 7 天即 `604800`，與該令牌 `exp - iat` 一致。服務端會話的 `expires_at` 與 `refresh_token` 有效期對齊（預設 30 天），在 `refresh_token` 有效期內均可調用刷新接口續期。

### 分頁參數
支持分頁的接口通用參數：
- `page`: 頁碼，預設為1
- `limit`: 每頁數量，預設為20

---

## 認證相關接口

### 1. 圖形驗證碼
**接口地址**: `GET /api/auth/captcha`

**功能說明**:
- 返回 SVG 格式的圖形驗證碼，用於註冊時的人機校驗
- 驗證碼 30 秒內有效，校驗成功後立即失效，超時或不存在均返回 400
- 已排除易混淆字符 `0`、`o`、`1`、`i`、`l`、`c`、`C`、`I`
- 字體從 `express-project/fonts` 目錄隨機載入，目錄不存在時使用預設字體

**請求示例**:
```http
GET /api/auth/captcha
```

**響應示例**:
```json
{
  "code": 200,
  "data": {
    "captchaId": "1725690000000a1b2c3d4e5",
    "captchaSvg": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"150\" height=\"50\">...</svg>"
  },
  "message": "驗證碼生成成功"
}
```

**響應欄位**:
| 名稱 | 類型 | 說明 |
|------|------|------|
| data.captchaId | string | 驗證碼ID，註冊時與 captchaText 一併提交 |
| data.captchaSvg | string | SVG 圖形驗證碼原文，前端直接渲染為圖片 |

### 2. 檢查小石榴號是否可用
**接口地址**: `GET /api/auth/check-user-id`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| user_id | string | 是 | 待檢查的小石榴號（query 參數） |

**功能說明**:
- 註冊頁即時校驗小石榴號是否已被佔用
- 僅查詢 users 表是否存在該 user_id，不做長度與字符格式校驗
- 小石榴號可用時 isUnique 為 true，已被佔用為 false

**請求示例**:
```http
GET /api/auth/check-user-id?user_id=user001
```

**響應示例**:
```json
{
  "code": 200,
  "data": {
    "isUnique": true
  },
  "message": "小石榴號可用"
}
```

**響應欄位**:
| 名稱 | 類型 | 說明 |
|------|------|------|
| data.isUnique | boolean | true 表示可用，false 表示已被佔用 |

### 3. 用戶註冊
**接口地址**: `POST /api/auth/register`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| user_id | string | 是 | 用戶ID（唯一，3-15位字母數字下劃線） |
| nickname | string | 是 | 昵稱（少於10位） |
| password | string | 是 | 密碼（6-20位） |
| captchaId | string | 是 | 圖形驗證碼ID |
| captchaText | string | 是 | 圖形驗證碼內容 |
| email | string | 條件必填 | 郵箱地址（郵件功能啟用時必填） |
| emailCode | string | 條件必填 | 郵箱驗證碼（郵件功能啟用時必填） |
| avatar | string | 否 | 頭像URL |
| bio | string | 否 | 個人簡介 |
| location | string | 否 | 所在地（如不提供，系統將自動根據IP獲取屬地） |

**功能說明**:
- 系統會自動通過第三方API獲取用戶屬地信息
- 如果用戶手動提供了location參數，則優先使用用戶提供的值
- 對於本地環境，location將顯示為"本地"
- 系統不會儲存用戶的IP地址，僅獲取屬地信息用於顯示
- 當郵件功能啟用時（`EMAIL_ENABLED=true`），需要提供email和emailCode參數
- 當郵件功能禁用時（`EMAIL_ENABLED=false`），email和emailCode參數可選，註冊時不需要郵箱驗證

**響應示例**:
```json
{
  "code": 200,
  "message": "註冊成功",
  "data": {
    "user": {
      "id": 1,
      "user_id": "user001",
      "nickname": "用戶1",
      "avatar": "https://example.com/avatar.jpg",
      "bio": "這是個人簡介",
      "location": "北京",
      "verified": 0
    },
    "tokens": {
      "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
      "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
      "expires_in": 604800
    }
  }
}
```

### 4. 用戶登錄
**接口地址**: `POST /api/auth/login`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| user_id | string | 是 | 小石榴號 |
| password | string | 是 | 密碼 |

**響應示例**:
```json
{
  "code": 200,
  "message": "登錄成功",
  "data": {
    "user": {
      "id": 1,
      "user_id": "user002",
      "nickname": "用戶2",
      "avatar": "http://example.com/avatar.jpg",
      "bio": "這是我的個人簡介",
      "location": "北京",
      "follow_count": 10,
      "fans_count": 20,
      "like_count": 100,
      "verified": 0
    },
    "tokens": {
      "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
      "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
      "expires_in": 604800
    }
  }
}
```

### 5. 刷新令牌
**接口地址**: `POST /api/auth/refresh`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| refresh_token | 字串 | 是 | 刷新令牌 |

**響應示例**:
```json
{
  "code": 200,
  "message": "令牌刷新成功",
  "data": {
    "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expires_in": 604800
  }
}
```

### 6. 退出登錄
**接口地址**: `POST /api/auth/logout`
**需要認證**: 是

**響應示例**:
```json
{
  "code": 200,
  "message": "退出成功"
}
```

### 7. 取得當前用戶信息
**接口地址**: `GET /api/auth/me`
**需要認證**: 是

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 1,
    "user_id": "user001",
    "nickname": "用戶1",
    "avatar": "https://example.com/avatar.jpg",
    "bio": "這是個人簡介",
    "location": "北京",
    "follow_count": 10,
    "fans_count": 20,
    "like_count": 100,
    "is_active": 1,
    "verified": 0,
    "created_at": "2025-08-30T00:00:00.000Z",
    "ban": null
  }
}
```

**被封禁用戶響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 1,
    "user_id": "user001",
    "nickname": "用戶1",
    "avatar": "https://example.com/avatar.jpg",
    "bio": "這是個人簡介",
    "location": "北京",
    "follow_count": 10,
    "fans_count": 20,
    "like_count": 100,
    "is_active": 1,
    "verified": 0,
    "created_at": "2025-08-30T00:00:00.000Z",
    "ban": {
      "end_time": "2026-03-31 23:59:59",
      "reason": "違反社區規定",
      "created_at": "2026-02-20T10:00:00.000Z"
    }
  }
}
```

### 8. 發送郵箱驗證碼
**接口地址**: `POST /api/auth/send-email-code`

**說明**: 僅在郵件功能啟用時可用（`EMAIL_ENABLED=true`）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| email | string | 是 | 郵箱地址（調用此接口時必填） |

**響應示例**:
```json
{
  "code": 200,
  "message": "驗證碼發送成功"
}
```

**錯誤響應**（郵件功能未啟用時）:
```json
{
  "code": 400,
  "message": "郵件功能未啟用"
}
```

### 9. 獲取郵件功能配置
**接口地址**: `GET /api/auth/email-config`

**說明**: 獲取當前郵件功能是否啟用，前端根據此配置決定是否顯示郵箱相關字段

**響應示例**:
```json
{
  "code": 200,
  "data": {
    "emailEnabled": true
  },
  "message": "success"
}
```

### 10. 綁定郵箱
**接口地址**: `POST /api/auth/bind-email`

**說明**: 為當前用戶綁定郵箱，僅在郵件功能啟用時可用

**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| email | string | 是 | 郵箱地址 |
| emailCode | string | 是 | 郵箱驗證碼 |

**響應示例**:
```json
{
  "code": 200,
  "message": "郵箱綁定成功"
}
```

### 11. 解除郵箱綁定
**接口地址**: `DELETE /api/auth/unbind-email`

**說明**: 解除當前用戶的郵箱綁定，僅在郵件功能啟用時可用

**需要認證**: 是

**響應示例**:
```json
{
  "code": 200,
  "message": "郵箱解綁成功"
}
```

### 12. 發送找回密碼驗證碼
**接口地址**: `POST /api/auth/send-reset-code`

**說明**: 發送找回密碼用郵箱驗證碼，僅在郵件功能啟用時可用

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| email | string | 是 | 已綁定的郵箱地址 |

**響應示例**:
```json
{
  "code": 200,
  "message": "驗證碼發送成功，請查收郵箱",
  "data": {
    "user_id": "user001"
  }
}
```

### 13. 驗證找回密碼驗證碼
**接口地址**: `POST /api/auth/verify-reset-code`

**說明**: 驗證找回密碼驗證碼是否正確，僅在郵件功能啟用時可用

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| email | string | 是 | 郵箱地址 |
| emailCode | string | 是 | 郵箱驗證碼 |

**響應示例**:
```json
{
  "code": 200,
  "message": "驗證碼驗證成功"
}
```

### 14. 重置密碼
**接口地址**: `POST /api/auth/reset-password`

**說明**: 通過郵箱驗證碼重置密碼，僅在郵件功能啟用時可用。重置會先吊銷該賬號的全部會話，再更新密碼，舊 `access_token` 與 `refresh_token` 立即失效。

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| email | string | 是 | 郵箱地址 |
| emailCode | string | 是 | 郵箱驗證碼 |
| newPassword | string | 是 | 新密碼（6-20位） |

**響應示例**:
```json
{
  "code": 200,
  "message": "密碼重置成功，請使用新密碼登錄"
}
```

---

## 用戶相關接口

### 1. 取得用戶列表
**接口地址**: `GET /api/users`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | 整數 | 否 | 頁碼，預設1 |
| limit | 整數 | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "users": [
      {
        "id": 1,
        "user_id": "user001",
        "nickname": "用戶1",
        "avatar": "https://example.com/avatar.jpg",
        "bio": "這是個人簡介",
        "location": "北京",
        "follow_count": 10,
        "fans_count": 20,
        "like_count": 100,
        "verified": 0,
        "created_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 100,
      "pages": 5
    }
  }
}
```

### 2. 取得用戶詳情
**接口地址**: `GET /api/users/:id`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | 整數 | 是 | 用戶ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 1,
    "user_id": "user001",
    "nickname": "用戶1",
    "avatar": "https://example.com/avatar.jpg",
    "bio": "這是個人簡介",
    "location": "北京",
    "follow_count": 10,
    "fans_count": 20,
    "like_count": 100,
    "verified": 0,
    "created_at": "2025-08-30T00:00:00.000Z",
    "ban": null
  }
}
```

**被封禁用戶響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 2,
    "user_id": "user002",
    "nickname": "用戶2",
    "avatar": "https://example.com/avatar2.jpg",
    "bio": "用戶2簡介",
    "location": "上海",
    "follow_count": 5,
    "fans_count": 8,
    "like_count": 20,
    "verified": 0,
    "created_at": "2025-08-31T00:00:00.000Z",
    "ban": {
      "end_time": "2026-03-31 23:59:59",
      "reason": "違反社區規定",
      "created_at": "2026-02-20T10:00:00.000Z"
    }
  }
}
```

### 3. 取得用戶收藏列表
**接口地址**: `GET /api/users/:id/collections`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | 整數 | 是 | 用戶ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | 整數 | 否 | 頁碼，預設1 |
| limit | 整數 | 否 | 每頁數量，預設20 |

### 4. 關注用戶
**接口地址**: `POST /api/users/:id/follow`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 被關注用戶ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "關注成功"
}
```

### 5. 取消關注用戶
**接口地址**: `DELETE /api/users/:id/follow`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 被關注用戶ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "取消關注成功"
}
```

### 6. 取得關注清單
**接口地址**: `GET /api/users/:id/following`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "following": [
      {
        "id": 2,
        "user_id": "user002",
        "nickname": "用戶2",
        "avatar": "https://example.com/avatar2.jpg",
        "bio": "個人簡介",
        "follow_count": 5,
        "fans_count": 10,
        "verified": 0,
        "followed_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 10,
      "pages": 1
    }
  }
}
```

### 7. 取得粉絲清單
**接口地址**: `GET /api/users/:id/followers`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "followers": [
      {
        "id": 3,
        "user_id": "user003",
        "nickname": "用戶3",
        "avatar": "https://example.com/avatar3.jpg",
        "bio": "個人簡介",
        "follow_count": 8,
        "fans_count": 15,
        "verified": 0,
        "followed_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 20,
      "pages": 1
    }
  }
}
```

### 8. 搜尋用戶
**接口地址**: `GET /api/users/search`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| keyword | string | 是 | 搜尋關鍵詞（支持昵稱和小石榴號搜尋） |
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "users": [
      {
        "id": 1,
        "user_id": "user001",
        "nickname": "用戶1",
        "avatar": "https://example.com/avatar.jpg",
        "bio": "這是個人簡介",
        "location": "北京",
        "follow_count": 10,
        "fans_count": 20,
        "like_count": 100,
        "post_count": 5,
        "verified": 0,
        "isFollowing": false,
        "isMutual": false,
        "buttonType": "follow",
        "created_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "pages": 1
    }
  }
}
```

### 9. 取得用戶個性標籤
**接口地址**: `GET /api/users/:id/personality-tags`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "tags": [
      {
        "id": 1,
        "name": "攝影愛好者",
        "color": "#FF6B6B"
      },
      {
        "id": 2,
        "name": "旅行達人",
        "color": "#4ECDC4"
      }
    ]
  }
}
```

### 10. 取得用戶發布的筆記
**接口地址**: `GET /api/users/:id/posts`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | string | 是 | 用戶小石榴號 |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| keyword | string | 否 | 搜尋關鍵詞（標題或內容） |
| category | string | 否 | 分類ID篩選 |
| sort | string | 否 | 排序字段（created_at, view_count, like_count等），預設created_at |

> 本接口不接受 `status` 參數，固定只返回已發布（0）的筆記。本人查看全部狀態請使用 `GET /api/users/me/posts`。

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "posts": [
      {
        "id": 1,
        "title": "美麗的風景",
        "content": "今天拍到了很美的風景",
        "images": ["https://example.com/image1.jpg"],
        "category_id": 1,
        "tags": ["風景", "攝影"],
        "like_count": 10,
        "comment_count": 5,
        "collection_count": 3,
        "view_count": 100,
        "isLiked": false,
        "isCollected": false,
        "created_at": "2025-08-30T00:00:00.000Z",
        "user": {
          "id": 1,
          "user_id": "user001",
          "nickname": "用戶1",
          "avatar": "https://example.com/avatar.jpg",
          "verified": 0
        }
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 5,
      "pages": 1
    }
  }
}
```

### 10-1. 取得本人發布的筆記（全部狀態）
**接口地址**: `GET /api/users/me/posts`
**需要認證**: 是

**說明**: 返回當前登錄用戶的筆記，包含已發布（0）、待審核（2）、審核未通過（3），用於筆記管理頁。不接受 `status`、`user_id` 參數，用戶由 Token 確定。

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| keyword | string | 否 | 搜尋關鍵詞（標題或內容） |
| category | string | 否 | 分類ID篩選 |
| sort | string | 否 | 排序字段，預設created_at |

**響應示例**: 與「10. 取得用戶發布的筆記」一致。

### 11. 取得用戶按讚的筆記
**接口地址**: `GET /api/users/:id/likes`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "posts": [
      {
        "id": 2,
        "title": "精彩的瞬間",
        "content": "記錄生活中的美好",
        "images": ["https://example.com/image2.jpg"],
        "category_id": 2,
        "tags": ["生活", "記錄"],
        "like_count": 15,
        "comment_count": 8,
        "collection_count": 5,
        "view_count": 150,
        "isLiked": true,
        "isCollected": false,
        "liked_at": "2025-01-02T00:00:00.000Z",
        "created_at": "2025-08-30T00:00:00.000Z",
        "user": {
          "id": 2,
          "user_id": "user002",
          "nickname": "用戶2",
          "avatar": "https://example.com/avatar2.jpg",
          "verified": 0
        }
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 3,
      "pages": 1
    }
  }
}
```

### 12. 查詢關注狀態
**接口地址**: `GET /api/users/:id/follow-status`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 目標用戶ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "成功",
  "data": {
    "isFollowing": true,
    "isMutual": false,
    "buttonType": "unfollow"
  }
}
```

### 13. 查詢互關列表
**接口地址**: `GET /api/users/:id/mutual-follows`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| 頁碼 | int | 否 | 頁碼，預設1 |
| 每頁數量 | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "成功",
  "data": {
    "mutualFollows": [
      {
        "id": 3,
        "user_id": "user003",
        "nickname": "用戶3",
        "avatar": "https://example.com/avatar3.jpg",
        "個人簡介": "個人簡介",
        "關注數": 8,
        "粉絲數": 15,
        "驗證": 0,
        "關注時間": "2025-08-30T00:00:00.000Z"
      }
    ],
    "分頁": {
      "頁碼": 1,
      "限制": 20,
      "總數": 5,
      "頁數": 1
    }
  }
}
```

### 14. 查詢用戶統計資訊
**接口地址**: `GET /api/users/:id/stats`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "成功",
  "data": {
    "posts_count": 25,
    "likes_count": 150,
    "collections_count": 80,
    "comments_count": 45,
    "followers_count": 120,
    "following_count": 85,
    "views_count": 2500
  }
}
```

### 15. 更新用戶資訊
**接口地址**: `PUT /api/users/:id`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| nickname | 字串 | 否 | 昵稱 |
| avatar | 字串 | 否 | 头像URL |
| bio | 字串 | 否 | 個人簡介 |
| location | 字串 | 否 | 所在地 |

**響應示例**:
```json
{
  "code": 200,
  "message": "用戶信息更新成功",
  "data": {
    "id": 1,
    "user_id": "user001",
    "nickname": "新昵稱",
    "avatar": "https://example.com/new_avatar.jpg",
    "bio": "新的個人情簡介",
    "location": "上海",
    "updated_at": "2025-01-02T00:00:00.000Z"
  }
}
```

### 16. 提交認證申請
**接口地址**: `POST /api/users/verification`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| type | 整數 | 是 | 認證類型：1=官方認證，2=個人認證 |
| real_name | 字串 | 是 | 真實姓名/機構名稱 |
| id_card | 字串 | 是 | 身份證號/營業執照號 |
| contact_name | 字串 | 否 | 聯繫人姓名（官方認證必填） |
| contact_phone | 字串 | 否 | 聯繫電話 |
| title | 字串 | 否 | 認證稱號（個人=職業/身份，官方=機構名稱） |
| description | 字串 | 否 | 認證理由 |

**響應示例**:
```json
{
  "code": 200,
  "message": "認證申請提交成功，請耐心等待審核",
  "data": {
    "verificationId": 1
  }
}
```

### 17. 取得認證申請狀態
**接口地址**: `GET /api/users/verification/status`
**需要認證**: 是

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 1,
    "type": 2,
    "status": 0,
    "real_name": "用戶1",
    "id_card": "110101199001011234",
    "contact_name": null,
    "contact_phone": "13800138000",
    "title": "學生",
    "audit_time": null,
    "remark": null,
    "created_at": "2025-01-02T00:00:00.000Z"
  }
}
```

**狀態說明**:
- `0`: 待審核
- `1`: 已通過
- `2`: 已拒絕

### 18. 撤回認證申請
**接口地址**: `DELETE /api/users/verification/revoke`
**需要認證**: 是

**功能說明**:
- 可以撤回待審核、已通過或已拒絕的認證申請
- 撤回已通過的認證申請會同時取消用戶的認證狀態
- 撤回後可以重新提交認證申請

**響應示例**:
```json
{
  "code": 200,
  "message": "認證申請已撤回"
}
```

---

## 分類管理接口

### 1. 取得分類列表
**接口地址**: `GET /api/categories`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| sortField | 字串 | 否 | 排序字段，可選值：id、name、created_at、post_count，預設id |
| sortOrder | 字串 | 否 | 排序方式，可選值：asc、desc，預設asc |
| name | 字串 | 否 | 按分類名稱模糊搜尋 |
| category_title | 字串 | 否 | 按英文標題模糊搜尋 |

**響應示例**:
```json
{
  "code": 200,
  "message": "取得成功",
  "data": [
    {
      "id": 1,
      "name": "學習",
      "category_title": "study",
      "created_at": "2025-01-01T00:00:00.000Z",
      "post_count": 15
    },
    {
      "id": 2,
      "name": "校園",
      "category_title": "campus",
      "created_at": "2025-01-01T00:00:00.000Z",
      "post_count": 8
    },
    {
      "id": 3,
      "name": "情感",
      "category_title": "emotion",
      "created_at": "2025-01-01T00:00:00.000Z",
      "post_count": 23
    }
  ]
}
```

### 2. 取得分類列表（管理員）
**接口地址**: `GET /api/admin/categories`
**需要認證**: 是（管理員權限）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | 整數 | 否 | 頁碼，預設1 |
| limit | 整數 | 否 | 每頁數量，預設10 |
| sortField | 字串 | 否 | 排序字段，可選值：id、name、category_title、created_at、post_count，預設id |
| sortOrder | 字串 | 否 | 排序方式，可選值：asc、desc，預設asc |
| name | 字串 | 否 | 按分類名稱模糊搜尋 |
| category_title | 字串 | 否 | 按英文標題模糊搜尋 |

**響應示例**:
```json
{
  "code": 200,
  "message": "取得成功",
  "data": [
    {
      "id": 1,
      "name": "學習",
      "category_title": "study",
      "created_at": "2025-01-01T00:00:00.000Z",
      "post_count": 15
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 10,
    "total": 5,
    "totalPages": 1
  }
}
```

### 3. 取得單個分類（管理員）
**接口地址**: `GET /api/admin/categories/:id`
**需要認證**: 是（管理員權限）

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | 整數 | 是 | 分類ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "取得成功",
  "data": {
    "id": 1,
    "name": "學習",
    "category_title": "study",
    "created_at": "2025-01-01T00:00:00.000Z"
  }
}
```

### 4. 創建分類
**接口地址**: `POST /api/admin/categories`
**需要認證**: 是（管理員權限）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| name | 字串 | 是 | 分類名稱 |
| category_title | 字串 | 是 | 英文標題，用於URL路由 |

**響應示例**:
```json
{
  "code": 200,
  "message": "分類創建成功",
  "data": {
    "id": 11,
    "name": "新分類",
    "category_title": "new_category",
    "created_at": "2025-01-02T00:00:00.000Z"
  }
}
```

### 5. 更新分類
**接口地址**: `PUT /api/admin/categories/:id`
**需要認證**: 是（管理員權限）

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 分類ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| name | string | 否 | 分類名稱 |
| category_title | string | 否 | 英文標題，用於URL路由 |

**響應示例**:
```json
{
  "code": 200,
  "message": "分類更新成功",
  "data": {
    "id": 1,
    "name": "更新後的分類名",
    "category_title": "updated_category",
    "created_at": "2025-01-01T00:00:00.000Z"
  }
}
```

### 6. 刪除分類
**接口地址**: `DELETE /api/admin/categories/:id`
**需要認證**: 是（管理員權限）

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 分類ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "分類刪除成功"
}
```

### 7. 批量刪除分類
**接口地址**: `DELETE /api/admin/categories`
**需要認證**: 是（管理員權限）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| ids | array | 是 | 分類ID陣列 |

**請求示例**:
```json
{
  "ids": [1, 2, 3]
}
```

**響應示例**:
```json
{
  "code": 200,
  "message": "成功刪除3個分類",
  "data": {
    "deletedCount": 3
  }
}
```

**錯誤響應**:
- 400: 請求參數錯誤（無效的分類ID陣列）
- 400: 部分分類下還有筆記，無法刪除
- 404: 未找到要刪除的分類

---

## 筆記相關接口

### 1. 獲取筆記清單
**接口地址**: `GET /api/posts`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| type | int | 否 | 筆記類型篩選，1=圖文，2=視頻 |
| seed | string | 否 | 推薦/分類頻道：翻頁時帶回上一頁的 `seed`，不傳則是新一批 |
| category | string | 否 | 分類ID篩選，支持"recommend"推薦頻道 |
| user_id | int | 否 | 用戶ID篩選（僅返回該用戶的已發布筆記） |

> 本接口不接受 `status` 參數，固定只返回已發布（0）的筆記；草稿請使用 `GET /api/posts/drafts`。

> `category=recommend`（按互動量×時間衰減）與普通分類頻道（按時間倒序）都會按 seed 洗牌：刷新換序、翻頁不重複，同頁同作者最多 2 篇；筆記很少也不會空頁。

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "posts": [
      {
        "id": 1,
        "user_id": 1,
        "title": "筆記標題",
        "content": "筆記內容",
        "category_id": 2,
        "view_count": 100,
        "like_count": 10,
        "comment_count": 5,
        "collect_count": 3,
        "created_at": "2025-08-30T00:00:00.000Z",
        "nickname": "用戶1",
        "user_avatar": "https://example.com/avatar.jpg",
        "verified": 0,
        "images": [
          "https://example.com/image1.jpg",
          "https://example.com/image2.jpg"
        ],
        "tags": [
          {
            "id": 1,
            "name": "標籤名"
          }
        ]
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 100,
      "pages": 5
    },
    "seed": "1984628289"
  }
}
```

### 2. 獲取關注用戶的筆記
**接口地址**: `GET /api/posts/following`
**需要認證**: 是

**功能說明**:
- 分頁獲取當前用戶所關注用戶發佈的筆記，按發佈時間倒序排列
- 如果用戶未登錄，返回空列表和 `needLogin` 標記

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "posts": [
      {
        "id": 1,
        "user_id": 2,
        "title": "關注的用戶發佈的筆記",
        "content": "筆記內容",
        "category_id": 1,
        "view_count": 100,
        "like_count": 10,
        "comment_count": 5,
        "collect_count": 3,
        "created_at": "2025-08-30T00:00:00.000Z",
        "nickname": "用戶2",
        "user_avatar": "https://example.com/avatar2.jpg",
        "verified": 0,
        "images": [
          "https://example.com/image1.jpg"
        ],
        "tags": [
          {
            "id": 1,
            "name": "標籤名"
          }
        ]
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 10,
      "pages": 1
    }
  }
}
```

### 3. 獲取筆記詳情
**接口地址**: `GET /api/posts/:id`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**權限說明**:
- 已發布的筆記（status=0）：所有人可查看
- 草稿（status=1）和待審核（status=2）的筆記：只有作者本人可以查看

**說明**: 存取筆記詳情會自動增加瀏覽量

### 4. 創建筆記
**接口地址**: `POST /api/posts`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| title | string | 否* | 筆記標題（發佈時必填，草稿時可選） |
| content | string | 否* | 筆記內容（發佈時必填，草稿時可選） |
| category_id | int | 否 | 分類ID |
| type | int | 否 | 筆記類型：1-圖文筆記（預設），2-視頻筆記 |
| images | array | 否 | 圖片URL陣列（圖文筆記使用） |
| imageDescriptions | object | 否 | 圖片描述映射，形如 `{"圖片URL": "描述"}`，寫入 post_images.description |
| video | object | 否 | 視頻資訊物件（視頻筆記使用） |
| tags | array | 否 | 標籤名稱陣列（字串陣列） |

> 筆記狀態由服務端決定：此介面建立的筆記固定為待審核（`status=2`），請求體中的 `status` 會被忽略；草稿請使用「建立草稿」介面。

**video物件結構**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| url | string | 是 | 視頻檔案URL |
| coverUrl | string | 否 | 視頻封面圖片URL |

**請求示例（圖文筆記）**:
```json
{
  "title": "分享一個美好的下午",
  "content": "今天天氣很好，在公園裡散步...",
  "category_id": 5,
  "type": 1,
  "images": [
    "https://example.com/image1.jpg",
    "https://example.com/image2.jpg"
  ],
  "tags": ["生活", "攝影", "分享"]
}
```

**請求示例（視頻筆記）**:
```json
{
  "title": "美麗的風景影片",
  "content": "記錄下這美好的一刻...",
  "category_id": 5,
  "type": 2,
  "video": {
    "url": "https://video.example.com/video.mp4",
    "coverUrl": "https://img.example.com/video_cover.jpg"
  },
  "tags": ["生活", "視頻", "分享"]
}
```

### 4.1 建立草稿
**接口地址**: `POST /api/posts/drafts`
**需要認證**: 是

**說明**: 請求參數與「建立筆記」相同，但標題、內容、分類都可以為空；`status` 會被忽略，建立的筆記固定為草稿（`status=1`），不進入審核佇列、不寫 audit 記錄。

**請求示例**:
```json
{
  "title": "未完成的草稿",
  "content": "",
  "category_id": null,
  "type": 1,
  "images": [],
  "tags": []
}
```

**響應示例**:
```json
{
  "code": 200,
  "message": "發布成功",
  "data": { "id": 12 }
}
```

### 5. 取得筆記評論
**接口地址**: `GET /api/posts/:id/comments`

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

### 6. 收藏筆記
**接口地址**: `POST /api/posts/:id/collect`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "收藏成功"
}
```

### 7. 更新筆記
**接口地址**: `PUT /api/posts/:id`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| title | string | 否 | 筆記標題（發佈時必填，草稿時可選；不傳時保留原值） |
| content | string | 否 | 筆記內容（發佈時必填，草稿時可選；不傳時保留原值） |
| category_id | int | 否 | 分類ID（發佈時必填，草稿時可選；不傳時保留原值） |
| images | array | 否 | 圖片URL陣列（圖文筆記使用）；不傳時保留原圖片，傳空陣列時清空圖片 |
| imageDescriptions | object | 否 | 圖片描述映射，形如 `{"圖片URL": "描述"}`，寫入 post_images.description。不傳時沿用資料庫中既有的描述 |
| video | object | 否 | 視頻資訊物件（視頻筆記使用） |
| tags | array | 否 | 標籤名稱陣列（字串陣列）；不傳時保留原標籤，傳空陣列時清空標籤 |

> 筆記狀態由服務端決定：此介面更新後的筆記固定回到待審核（`status=2`），請求體中的 `status` 會被忽略；草稿請使用「更新草稿」介面。

**video物件結構**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| url | string | 是 | 視頻檔案URL |
| coverUrl | string | 否 | 視頻封面圖片URL |

**請求示例**:
```json
{
  "title": "更新後的標題",
  "content": "更新後的內容",
  "category_id": 2,
  "images": [
    "https://example.com/new_image1.jpg"
  ],
  "tags": ["生活", "日常", "分享"]
}
```

**響應示例**:
```json
{
  "code": 200,
  "message": "筆記更新成功",
  "data": {
    "id": 1,
    "title": "更新後的標題",
    "content": "更新後的內容",
    "category": "生活",
    "updated_at": "2025-01-02T00:00:00.000Z"
  }
}
```

### 7.1 更新草稿
**接口地址**: `PUT /api/posts/drafts/:id`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**說明**: 請求參數與「更新筆記」相同，但標題、內容、分類都可以為空；`status` 會被忽略，筆記固定保持草稿狀態（`status=1`）。

**響應示例**:
```json
{
  "code": 200,
  "message": "更新成功",
  "data": { "id": 12 }
}
```

### 8. 刪除筆記
**接口地址**: `DELETE /api/posts/:id`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "筆記刪除成功"
}
```

### 9. 取消收藏筆記
**接口地址**: `DELETE /api/posts/:id/collect`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "取消收藏成功"
}
```

### 10. 取得草稿列表
**接口地址**: `GET /api/posts/drafts`
**需要認證**: 是

**說明**: 固定只返回當前登錄用戶的草稿，不接受 `status`、`user_id` 參數。

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| keyword | string | 否 | 搜尋關鍵詞 |
| category | string | 否 | 分類ID篩選 |
| type | int | 否 | 筆記類型篩選，1=圖文，2=視頻 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "posts": [
      {
        "id": 1,
        "title": "草稿標題",
        "content": "草稿內容",
        "category": "生活",
        "images": ["image1.jpg", "image2.jpg"],
        "tags": ["標籤1", "標籤2"],
        "created_at": "2025-01-16T00:00:00.000Z",
        "updated_at": "2025-01-16T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 5,
      "pages": 1
    }
  }
}
```

---

## 評論相關接口

### 1. 取得評論清單
**接口地址**: `GET /api/posts/:id/comments`
**需要認證**: 否（選擇性）

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 記錄ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| sort | string | 否 | 排序方式：desc（降序，預設）或 asc（升序），置頂評論始終排在清單最前 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "comments": [
      {
        "id": 1,
        "content": "這是一條普通評論",
        "user_id": 1,
        "nickname": "用戶1",
        "user_avatar": "https://img.example.com/avatar1.jpg",
        "verified": 0,
        "user_auto_id": 1,
        "user_display_id": "user001",
        "post_id": 1,
        "parent_id": null,
        "created_at": "2025-08-30T00:00:00.000Z",
        "reply_count": 2,
        "images": [],
        "liked": false
      },
      {
        "id": 2,
        "content": "<a href=\"/user/user001\" data-user-id=\"user001\" class=\"mention-link\" contenteditable=\"false\">@用戶1</a> 你的作品真的很棒！",
        "user_id": 2,
        "nickname": "用戶2",
        "user_avatar": "https://img.example.com/avatar2.jpg",
        "verified": 0,
        "user_auto_id": 2,
        "user_display_id": "user002",
        "post_id": 1,
        "parent_id": null,
        "created_at": "2025-08-30T01:00:00.000Z",
        "reply_count": 0,
        "images": ["https://img.example.com/comment2.jpg"],
        "liked": false
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 50,
      "pages": 3
    }
  }
}
```

**說明**:
- `content` 欄位可能包含HTML格式的@用戶標籤
- `images` 欄位為評論圖片 URL 陣列（來自 `comment_images` 表），無圖片時為空陣列
- 前端需要正確渲染HTML內容以顯示@用戶連結，並獨立渲染 `images` 圖片網格
- @用戶連結包含 `href`、`data-user-id`、`class` 等屬性用於前端處理

### 2. 創建評論
**接口地址**: `POST /api/comments`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| post_id | int | 是 | 筆記ID |
| content | string | 否 | 評論內容（支持@功能的HTML格式），與 images 至少一項非空 |
| parent_id | int | 否 | 父評論ID（回覆評論時使用） |
| images | string[] | 否 | 評論圖片 URL 陣列（與筆記一致，僅收非空字串，不做協議/數量校驗） |

**@功能說明**:
- 評論內容支持@用戶功能
- @用戶的HTML格式：`<a href="/user/{user_id}" data-user-id="{user_id}" class="mention-link" contenteditable="false">@{nickname}</a>`
- 系統會自動解析@用戶標籤並發送通知給被@的用戶
- 支持在一條評論中@多個用戶

**請求示例**:

```json
{
  "post_id": 1,
  "content": "這是一條普通評論",
  "parent_id": null,
  "images": ["https://img.example.com/comment1.jpg"]
}
```

**包含@用戶的請求示例**:
```json
{
  "post_id": 1,
  "content": "<a href=\"/user/user001\" data-user-id=\"user001\" class=\"mention-link\" contenteditable=\"false\">@用戶1</a> 你的作品真的很棒！",
  "parent_id": null,
  "images": ["https://img.example.com/comment1.jpg"]
}
```

**響應示例**:
```json
{
  "code": 200,
  "message": "評論創建成功",
  "data": {
    "id": 1,
    "content": "<a href=\"/user/user001\" data-user-id=\"user001\" class=\"mention-link\" contenteditable=\"false\">@用戶1</a> 你的作品真的很棒！",
    "user_id": 1,
    "parent_id": null,
    "images": ["https://img.example.com/comment1.jpg"],
    "created_at": "2025-08-30T00:00:00.000Z"
  }
}
```

**說明**:
- 響應中的 `images` 為過濾後實際寫入 `comment_images` 表的圖片 URL 陣列，與請求傳入的一致；沒有圖片時為空陣列
- 純圖片評論（`content` 為空字串）時 `images` 非空，`content` 返回空字串

**@功能處理說明**:
- 當評論包含@用戶標籤時，系統會自動：
  1. 解析HTML中的`data-user-id`屬性獲取被@用戶的ID
  2. 驗證被@用戶是否存在
  3. 向被@用戶發送mention類型的通知
  4. 不會向自己發送@通知

### 3. 取得評論回覆
**接口地址**: `GET /api/comments/:id/replies`
**需要認證**: 否（選擇）

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 根評論ID（必須是頂級評論，回覆按 `root_id` 歸併到它） |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "comments": [
      {
        "id": 2,
        "content": "這是一條回覆",
        "user_id": 2,
        "nickname": "用戶2",
        "user_avatar": "https://img.example.com/avatar2.jpg",
        "verified": 0,
        "parent_id": 1,
        "root_id": 1,
        "created_at": "2025-08-30T01:00:00.000Z",
        "images": ["https://img.example.com/reply1.jpg"],
        "liked": false,
        "reply_to_nickname": "用戶1"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 10,
      "total": 5,
      "pages": 1
    }
  }
}
```

**說明**:
- 列表欄位名為 `comments`，與 `GET /api/posts/:id/comments` 保持一致
- 回傳該根評論下**所有層級**的回覆，按 `root_id` 歸併後扁平分頁：`parent_id` 是直接回覆對象，`root_id` 是所屬頂級評論 ID
- `reply_to_nickname` 為被回覆者暱稱（父評論缺失時為 `null`）
- `images` 為回覆圖片 URL 陣列（來自 `comment_images` 表），無圖片時為空陣列

### 4. 刪除評論
**接口地址**: `DELETE /api/comments/:id`
**需要認證**: 是

**功能說明**: 評論作者或帖子作者均可刪除評論；刪除父評論會同時刪除其下所有子評論。

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 評論ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "評論刪除成功"
}
```

### 5. 置頂/取消置頂評論
**接口地址**: `PUT /api/comments/:id/pin`
**需要認證**: 是（僅帖子作者）

**功能說明**: 帖子作者可對頂級評論進行置頂或取消置頂，置頂評論在評論區始終優先展示。

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 評論ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| pinned | boolean | 是 | 是否置頂（true-置頂，false-取消置頂） |

**響應示例**:
```json
{
  "code": 200,
  "message": "評論已置頂",
  "data": {
    "id": 12,
    "pinned": true
  }
}
```

---

## 通知相關接口

### 通知類型說明
通知系統支援以下類型：
- **1**: 按讚筆記
- **2**: 按讚評論
- **3**: 收藏筆記
- **4**: 評論筆記
- **5**: 回覆評論
- **6**: 關注用戶
- **7**: 評論提及（在評論中@用戶）
- **8**: 筆記提及（在筆記中@用戶）

### 1. 取得評論通知
**接口地址**: `GET /api/notifications/comments`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "notifications": [
      {
        "id": 1,
        "type": "comment",
        "sender_id": 2,
        "sender_nickname": "用戶2",
        "sender_avatar": "https://example.com/avatar2.jpg",
        "sender_verified": 0,
        "post_id": 1,
        "post_title": "筆記標題",
        "post_author_id": "author_001",
        "comment_content": "評論內容",
        "is_read": 0,
        "created_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 10,
      "pages": 1
    }
  }
}
```

### 2. 取得按讚通知
**接口地址**: `GET /api/notifications/likes`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "notifications": [
      {
        "id": 2,
        "type": "like",
        "sender_id": 3,
        "sender_nickname": "用戶3",
        "sender_avatar": "https://example.com/avatar3.jpg",
        "sender_verified": 0,
        "target_type": "post",
        "post_id": 1,
        "post_title": "筆記標題",
        "post_author_id": "author_001",
        "is_read": 0,
        "created_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 5,
      "pages": 1
    }
  }
}
```

### 3. 取得關注通知
**接口地址**: `GET /api/notifications/follows`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "notifications": [
      {
        "id": 3,
        "type": "follow",
        "sender_id": 4,
        "sender_nickname": "用戶4",
        "sender_avatar": "https://example.com/avatar4.jpg",
        "sender_verified": 0,
        "is_read": 0,
        "created_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 3,
      "pages": 1
    }
  }
}
```

### 4. 取得收藏通知
**接口地址**: `GET /api/notifications/collections`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "notifications": [
      {
        "id": 4,
        "type": "collection",
        "sender_id": 5,
        "sender_nickname": "用戶5",
        "sender_avatar": "https://example.com/avatar5.jpg",
        "sender_verified": 0,
        "post_id": 1,
        "post_title": "筆記標題",
        "post_image": "https://example.com/post_image.jpg",
        "is_read": 0,
        "created_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 2,
      "pages": 1
    }
  }
}
```

### 5. 取得所有通知
**接口地址**: `GET /api/notifications`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "notifications": [
      {
        "id": 1,
        "type": "comment",
        "sender_id": 2,
        "sender_nickname": "用戶2",
        "sender_avatar": "https://example.com/avatar2.jpg",
        "sender_verified": 0,
        "post_id": 1,
        "post_title": "筆記標題",
        "comment_content": "評論內容",
        "is_read": 0,
        "created_at": "2025-08-30T00:00:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 15,
      "pages": 1
    }
  }
}
```

### 6. 標記通知為已讀
**接口地址**: `PUT /api/notifications/:id/read`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 通知ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "標記成功"
}
```

### 7. 標記所有通知為已讀
**接口地址**: `PUT /api/notifications/read-all`
**需要認證**: 是

**響應示例**:
```json
{
  "code": 200,
  "message": "全部標記成功"
}
```

### 8. 刪除通知
**接口地址**: `DELETE /api/notifications/:id`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 通知ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "刪除成功"
}
```

### 9. 取得未讀通知數量
**接口地址**: `GET /api/notifications/unread-count`
**需要認證**: 是

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "unread_count": 5
  }
}
```

---

## 檢舉相關接口

### 1. 發起檢舉
**接口地址**: `POST /api/reports`
**需要認證**: 是（需登入）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| target_type | int | 是 | 目標類型，1-筆記，2-評論 |
| target_id | int | 是 | 目標 ID（筆記 ID 或評論 ID） |
| reason | string | 是 | 檢舉原因，可選值：廣告行銷、色情低俗、人身攻擊、侵權盜圖、其他 |
| detail | string | 否 | 補充說明，最長 500 字 |

**響應示例**:
```json
{
  "code": 200,
  "message": "檢舉已送出，我們會盡快處理",
  "data": {
    "id": 1
  }
}
```

**說明**：
- 不能檢舉自己發布的內容
- 同一使用者對同一內容（內容未變化時）僅可檢舉一次，重複檢舉回傳 `duplicate: true`
- 每日檢舉上限 20 次

---

## 圖片上傳接口

### 1. 單圖片上傳
**接口地址**: `POST /api/upload/single`
**需要認證**: 是

**請求參數**:
- 使用 `multipart/form-data` 格式
- 文件字段名: `file`
- 支持格式: jpg, jpeg, png, gif, webp
- 文件大小限制: 10MB

**響應示例**:
```json
{
  "code": 200,
  "message": "上傳成功",
  "data": {
    "originalname": "image.jpg",
    "size": 1024000,
    "url": "https://img.example.com/1640995200000_image.jpg"
  }
}
```

### 2. 多圖片上傳
**接口地址**: `POST /api/upload/multiple`
**需要認證**: 是

**請求參數**:
- 使用 `multipart/form-data` 格式
- 文件欄位名: `files`
- 最多支持9個文件
- 支持格式: jpg, jpeg, png, gif, webp
- 單文件大小限制: 10MB

**響應示例**:
```json
{
  "code": 200,
  "message": "所有圖片上傳成功",
  "data": {
    "uploaded": [
      {
        "originalname": "image1.jpg",
        "size": 1024000,
        "url": "https://img.example.com/1640995200000_image1.jpg"
      },
      {
        "originalname": "image2.jpg",
        "size": 2048000,
        "url": "https://img.example.com/1640995200001_image2.jpg"
      }
    ],
    "errors": [],
    "total": 2,
    "successCount": 2,
    "errorCount": 0
  }
}
```

> 部分文件上傳失敗時仍返回 `code: 200`，失敗明細見 `data.errors`；全部失敗或未收到文件時返回 `code: 400`。

### 3. 單視頻上傳
**接口地址**: `POST /api/upload/video`
**需要認證**: 是

**請求參數**:
- 使用 `multipart/form-data` 格式
- 文件字段名: `file`
- 可選封面字段名: `thumbnail`（圖片檔案，作為視頻封面）
- 支持格式: mp4, avi, mov, wmv, flv, webm
- 文件大小限制: 100MB

**響應示例**:
```json
{
  "code": 200,
  "message": "上傳成功",
  "data": {
    "originalname": "video.mp4",
    "size": 10240000,
    "url": "https://video.example.com/1640995200000_video.mp4",
    "coverUrl": "https://img.example.com/1640995200000_video_thumbnail.jpg"
  }
}
```

**說明**:
- `url`: 視頻文件的訪問URL，實際存儲位置由 `VIDEO_UPLOAD_STRATEGY` 決定（`local` 存在伺服器磁碟、`r2` 存到 Cloudflare R2、`aliyun` 存到阿里雲 OSS）
- `coverUrl`: 視頻封面圖片URL，由前端從視頻中截幀生成並隨 `thumbnail` 欄位一起上傳，未上傳時為 null

---

## 媒體存取接口

### 1. 獲取媒體檔案
**接口地址**: `GET /api/media/:hash`
**需要認證**: 否

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| hash | string | 是 | 檔案內容的 SHA-256（64 位小寫十六進位） |

**說明**:
- 圖片與影片共用同一存取入口，URL 中不帶副檔名
- 檔案按內容尋址儲存：`<uploadDir>/<hash 前2位>/<hash 第3-4位>/<hash>/<hash>.<ext>`，伺服器從雜湊目錄中的實際檔案決定副檔名
- 支援格式：圖片 jpg、jpeg、png、gif、webp；影片 mp4、avi、mov、wmv、flv、webm
- 自動設定正確的 Content-Type 響應標頭
- 支援瀏覽器快取（Cache-Control: public, max-age=31536000）
- 使用流式傳輸，最佳化大檔案處理的記憶體佔用

**響應**:
- 成功: 回傳檔案二進位數據
- 失敗: 回傳 JSON 格式的錯誤資訊（hash 格式錯誤回傳 400，檔案不存在回傳 404）

**錯誤示例**:
```json
{
  "code": 404,
  "message": "檔案存取失敗"
}
```

**安全特性**:
- 路徑參數必須是 64 位小寫十六進位 SHA-256，格式不符直接回傳 400，不參與任何路徑拼接，杜絕路徑遍歷
- 目標路徑完全由雜湊推導（`<uploadDir>/<hash 前2位>/<hash 第3-4位>/<hash>/`），介面不接受任何路徑片段或副檔名
- 副檔名白名單驗證：僅辨識 jpg、jpeg、png、gif、webp、mp4、avi、mov、wmv、flv、webm；雜湊目錄中沒有白名單副檔名的檔案一律視為不存在（404）
- 檔案存在性驗證：目標檔案不存在回傳 404
- Content-Type 由實際副檔名決定，Content-Length 由 `sendFile` 設定；支援 Range 請求（影片拖動進度、斷點續傳）
- 檔案大小上限不在本介面校驗：上傳介面依 `IMAGE_MAX_SIZE`（預設 10mb）/ `VIDEO_MAX_SIZE`（預設 100mb）限制，存取介面不做二次檢查
- 回應標頭 `Cache-Control: public, max-age=31536000, immutable`（365 天，內容尋址 URL 的內容不會改變）

---

## 互動相關接口

### 1. 按讚/取消按讚
**接口地址**: `POST /api/likes`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| target_type | int | 是 | 目標類型（1:筆記, 2:評論） |
| target_id | int | 是 | 目標ID |

**功能說明**:
- 如果用戶未按讚，則執行按讚操作
- 如果用戶已按讚，則執行取消按讚操作

**請求示例**:
```json
{
  "target_type": 1,
  "target_id": 1
}
```

**響應示例**:
```json
{
  "code": 200,
  "message": "按讚成功",
  "data": {
    "liked": true
  }
}
```

### 1.1 取消按讚（備用接口）
**接口地址**: `DELETE /api/likes`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| target_type | int | 是 | 目標類型（1:筆記, 2:評論） |
| target_id | int | 是 | 目標ID |

**請求示例**:
```json
{
  "target_type": 1,
  "target_id": 1
}
```

**響應示例**:
```json
{
  "code": 200,
  "message": "取消按讚成功"
}
```

### 2. 收藏/取消收藏
收藏與取消收藏由筆記接口提供，沒有獨立的 `/api/collections` 接口：
- 收藏：`POST /api/posts/:id/collect`，詳見「筆記相關接口 - 6. 收藏筆記」
- 取消收藏：`DELETE /api/posts/:id/collect`，詳見「筆記相關接口 - 9. 取消收藏筆記」

---

## 標籤相關接口

### 1. 取得所有標籤
**接口地址**: `GET /api/tags`
**需要認證**: 否

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": [
    {
      "id": 1,
      "name": "生活",
      "use_count": 100,
      "created_at": "2025-08-30T00:00:00.000Z"
    }
  ]
}
```

### 2. 取得熱門標籤
**接口地址**: `GET /api/tags/hot`
**需要認證**: 否

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| limit | int | 否 | 返回數量，預設10 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": [
    {
      "id": 1,
      "name": "生活",
      "use_count": 150,
      "created_at": "2025-08-30T00:00:00.000Z"
    }
  ]
}
```

---

## 統計相關接口

### 1. 取得系統統計資訊
**接口地址**: `GET /api/stats`
**需要認證**: 否

**響應示例**:
```json
{
  "code": 200,
  "message": "取得統計資訊成功",
  "data": {
    "users": 1250,
    "posts": 3420,
    "comments": 8750,
    "likes": 15600
  }
}
```

---

## 健康檢查接口

### 1. 健康檢查
**接口地址**: `GET /api/health`
**需要認證**: 否

**響應示例**:
```json
{
  "code": 200,
  "message": "OK",
  "timestamp": "2025-01-15T10:30:00.000Z",
  "uptime": 3600.5
}
```

### 2. 就緒檢查
**接口地址**: `GET /api/health/ready`
**需要認證**: 否

對 MySQL 執行 `SELECT 1`，查詢逾時時間為 `2000ms`。資料庫可用返回 `200`，連線失敗或逾時返回 `503`。`GET /api/health` 保持原行為；`/api/health/ready` 額外驗證資料庫連通性。

**成功響應示例**:
```json
{
  "code": 200,
  "message": "OK"
}
```

**失敗響應示例**:
```json
{
  "code": 503,
  "message": "Service Unavailable"
}
```

---

## 搜尋相關接口

### 1. 通用搜尋
**接口地址**: `GET /api/search`
**需要認證**: 否（選擇性）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| keyword | string | 否 | 搜尋關鍵詞 |
| tag | string | 否 | 標籤搜尋 |
| type | string | 否 | 搜尋類型：all（預設）、posts、users |
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |

> 當 `FEATURE_RAG` 與 `FEATURE_SEMANTIC_SEARCH` 同時開啟且 RAG 服務可用時，圖文搜尋會在服務端走「文章標題/標籤/分類優先，正文語義次之，圖片補充」的混合檢索；響應結構與關鍵詞搜尋一致，前端不需要切換模式。RAG 服務異常或沒有命中時自動回退關鍵詞 SQL。`tag` 仍用於在當前候選集裡篩選，`tagStats` 由候選筆記按相關性加權生成。

**響應示例**:
```json
{
  "code": 200,
  "message": "成功",
  "data": {
    "keyword": "生活",
    "tag": "",
    "type": "all",
    "data": {
      "posts": [
        {
          "id": 1,
          "title": "生活小記",
          "content": "今天的生活很美好",
          "author_id": 1,
          "author_name": "用戶1",
          "author_avatar": "https://img.example.com/avatar1.jpg",
          "created_at": "2025-08-30T00:00:00.000Z",
          "likes_count": 10,
          "comments_count": 5,
          "is_liked": false,
          "is_favorited": false
        }
      ],
      "users": [
        {
          "id": 1,
          "username": "用戶1",
          "nickname": "用戶1",
          "avatar": "https://img.example.com/avatar1.jpg",
          "bio": "熱愛生活",
          "verified": 0,
          "is_following": false
        }
      ]
    },
    "tagStats": [
      {
        "name": "生活",
        "count": 50
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 100,
      "totalPages": 5
    }
  }
}
```

---

### 2. 搜尋聯想

搜尋框輸入時的候選補全，候選來自服務端進程內存索引，不查詢資料庫。

**接口地址**: `GET /api/search/suggest`
**需要認證**: 否
**限流**: 60 秒 / 120 次 / IP

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| q | string | 否 | 輸入內容，長度 1~100（超出截斷） |
| limit | int | 否 | 每組返回條數，預設5，上限10 |

**匹配規則**: 先按整串匹配；輸入達到 5 個字元後再按中文分詞拆出關鍵詞片段補充召回（如「啊啊美食啊啊」可召回「美食荒漠」）。候選先按命中片段長度降序，再按命中方式（詞首優先）與熱度降序排列。中文按包含匹配；純字母數字輸入額外按拼音全拼前綴、首字母前綴匹配（如 `shipin`、`sp` 均可命中「視頻」）。響應中每項的 `matched` 是候選文本裡被命中的原文片段，供前端高亮；拼音或小石榴號命中時無法定位原文，該欄位為空字串。

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "tags": [
      {
        "text": "視頻剪輯",
        "count": 128,
        "matched": "視頻"
      }
    ],
    "posts": [
      {
        "text": "我的第一條視頻",
        "id": 1024,
        "count": 45,
        "matched": "視頻"
      }
    ],
    "users": [
      {
        "text": "用戶1",
        "userId": "user001",
        "count": 320,
        "matched": ""
      }
    ]
  }
}
```

**邊界行為**: `q` 為空、索引尚未構建完成或內部異常時，三組均返回空數組，不返回 5xx。

---

## 管理員相關接口

### 認證說明
管理員接口使用JWT認證方式：
- 管理員需要先透過登錄接口獲取JWT token
- 在後續請求中在請求頭中攜帶 `Authorization: Bearer <token>`
- 管理員令牌攜帶 `type: 'admin'` 聲明，會話記錄存放在 `admin_sessions` 表，與用戶端令牌互不通用，不能跨端調用
- 管理員會話有效期為7天，調用 `POST /api/auth/admin/refresh` 可刷新令牌並順延會話

### 1. 管理員登錄
**接口地址**: `POST /api/auth/admin/login`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| username | string | 是 | 管理員用戶名 |
| password | string | 是 | 管理員密碼 |

**響應示例**:
```json
{
  "code": 200,
  "message": "登錄成功",
  "data": {
    "admin": {
      "id": 1,
      "username": "admin"
    },
    "tokens": {
      "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
      "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
      "expires_in": 604800
    }
  }
}
```

### 2. 取得當前管理員信息
**接口地址**: `GET /api/auth/admin/me`
**需要認證**: 是（JWT）

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 1,
    "username": "admin"
  }
}
```

### 3. 管理員刷新令牌
**接口地址**: `POST /api/auth/admin/refresh`

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| refresh_token | string | 是 | 管理員刷新令牌 |

**響應示例**:
```json
{
  "code": 200,
  "message": "令牌刷新成功",
  "data": {
    "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expires_in": 604800
  }
}
```

### 4. 用戶管理

#### 4.1 獲取用戶清單
**接口地址**: `GET /api/admin/users`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| user_display_id | string | 否 | 小石榴號搜尋 |
| nickname | string | 否 | 昵稱搜尋 |
| status | int | 否 | 狀態篩選（1=活躍，0=禁用） |
| ban_status | string | 否 | 封禁狀態篩選（normal=正常，banned=封禁） |
| sortField | string | 否 | 排序字段（id, fans_count, like_count, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 4.2 創建用戶
**接口地址**: `POST /api/admin/users`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| user_id | string | 是 | 用戶ID |
| nickname | string | 是 | 昵稱 |
| password | string | 是 | 密碼 |
| avatar | string | 否 | 头像URL |
| bio | string | 否 | 個人簡介 |
| location | string | 否 | 所在地 |

#### 4.3 更新用戶
**接口地址**: `PUT /api/admin/users/:id`
**需要認證**: 是

#### 4.4 刪除用戶
**接口地址**: `DELETE /api/admin/users/:id`
**需要認證**: 是

#### 4.5 批量刪除用戶
**接口地址**: `DELETE /api/admin/users`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| ids | array | 是 | 用戶ID陣列 |

#### 4.6 封禁用戶
**接口地址**: `POST /api/admin/users/:id/ban`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| reason | string | 是 | 封禁原因 |
| end_time | string | 否 | 封禁結束時間（格式：YYYY-MM-DD HH:MM:SS，留空為永久封禁） |

**請求示例**:
```json
{
  "reason": "發布違規內容",
  "end_time": "2026-03-31 23:59:59"
}
```

**響應示例**:
```json
{
  "code": 200,
  "message": "用戶封禁成功"
}
```

**功能說明**:
- 封禁用戶會自動設置用戶的 is_active 為 0，禁止用戶登錄
- 封禁記錄會保存到 user_ban 表
- 如果指定了 end_time，系統會在到期時自動解封並恢復 is_active
- 如果不指定 end_time，則為永久封禁

#### 4.7 解封用戶
**接口地址**: `POST /api/admin/users/:id/unban`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 用戶ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "用戶解封成功"
}
```

**功能說明**:
- 解封用戶會自動恢復用戶的 is_active 為 1，允許用戶登錄
- 所有活躍的封禁記錄狀態會更新為「管理員解封」
- 會顯示封禁的詳細信息（原因、結束時間、創建時間）

### 5. 筆記管理

#### 5.1 獲取筆記列表
**接口地址**: `GET /api/admin/posts`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| title | string | 否 | 標題搜尋 |
| user_display_id | string | 否 | 作者小石榴號篩選 |
| category_id | int | 否 | 分類ID篩選 |
| sortField | string | 否 | 排序字段（id, view_count, like_count, collect_count, comment_count, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 5.2 獲取筆記詳情
**接口地址**: `GET /api/admin/posts/:id`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**說明**: 管理員可查看所有狀態的筆記（包括草稿和待審核）

#### 5.3 創建筆記
**接口地址**: `POST /api/admin/posts`
**需要認證**: 是

#### 5.4 更新筆記
**接口地址**: `PUT /api/admin/posts/:id`
**需要認證**: 是

#### 5.5 刪除筆記
**接口地址**: `DELETE /api/admin/posts/:id`
**需要認證**: 是

#### 5.6 批量刪除筆記
**接口地址**: `DELETE /api/admin/posts`
**需要認證**: 是

### 6. 筆記審核管理

#### 6.1 獲取待審核筆記列表
**接口地址**: `GET /api/admin/posts-audit`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| keyword | string | 否 | 搜尋關鍵詞（標題或內容） |
| user_display_id | string | 否 | 按作者小石榴號篩選 |
| category_id | int/string | 否 | 分類ID篩選，傳"null"篩選未分類筆記 |

**響應數據**:
| 字段 | 類型 | 說明 |
|------|------|------|
| id | int | 筆記ID |
| title | string | 筆記標題 |
| content | string | 筆記內容 |
| type | int | 筆記類型：1-圖文，2-視頻 |
| category | string | 分類名稱 |
| status | int | 筆記狀態：2-待審核 |
| user_display_id | string | 作者小石榴號 |
| nickname | string | 作者昵稱 |
| tags | array | 標籤清單 |
| images | array | 圖片URL清單 |
| diagnosis | object | 違規診斷結果，僅命中時存在：`title`/`content` 為命中的違規詞，`tags` 為命中標籤數組，`words` 為命中的全部違規詞數組（用於預覽高亮） |
| created_at | datetime | 創建時間 |

#### 6.2 審核通過
**接口地址**: `PUT /api/admin/posts-audit/:id/approve`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**說明**: 將筆記狀態更新為已發布（status=0），同時更新審核記錄

#### 6.3 拒絕發布
**接口地址**: `PUT /api/admin/posts-audit/:id/reject`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 筆記ID |

**說明**: 將筆記狀態更新為未過審（status=3）。按實時診斷結果替換命中違規詞的字段：標題替換為「違規標題」、內容替換為「違規內容」、命中標籤改名為「違規標籤_隨機碼」，同時更新審核記錄

#### 6.4 批量刪除待審核筆記
**接口地址**: `DELETE /api/admin/posts-audit`
**需要認證**: 是

**請求體**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| ids | array | 是 | 要刪除的筆記ID數組 |

#### 6.5 獲取筆記審核統計
**接口地址**: `GET /api/admin/posts-audit/stats`
**需要認證**: 是

**響應數據**:
| 字段 | 類型 | 說明 |
|------|------|------|
| pending | int | 待審核數量（與 6.1 清單同源，即 `posts.status=2` 的筆記數） |
| approved | int | 審核通過數量（audit 記錄聚合） |
| rejected | int | 審核拒絕數量（audit 記錄聚合） |

### 7. 評論管理

#### 7.1 獲取評論清單
**接口地址**: `GET /api/admin/comments`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| content | string | 否 | 內容搜尋 |
| user_display_id | string | 否 | 評論者小石榴號篩選 |
| post_id | int | 否 | 記錄ID篩選 |
| id | int | 否 | 評論ID精確篩選 |
| status | int | 否 | 評論狀態篩選：0-待審核，1-正常顯示，2-未通過 |
| sortField | string | 否 | 排序字段（id, like_count, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 7.2 創建評論
**接口地址**: `POST /api/admin/comments`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| content | string | 是 | 評論內容 |
| user_id | int | 是 | 評論者ID |
| post_id | int | 是 | 筆記ID |
| parent_id | int | 否 | 父評論ID（回覆評論時使用） |

#### 7.3 更新評論
**接口地址**: `PUT /api/admin/comments/:id`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| content | string | 否 | 評論內容 |

#### 7.4 刪除評論
**接口地址**: `DELETE /api/admin/comments/:id`
**需要認證**: 是

#### 7.5 批量刪除評論
**接口地址**: `DELETE /api/admin/comments`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| ids | array | 是 | 評論ID陣列 |

#### 7.6 獲取單個評論詳情
**接口地址**: `GET /api/admin/comments/:id`
**需要認證**: 是

#### 7.7 獲取待審核評論清單
**接口地址**: `GET /api/admin/comments-audit`
**需要認證**: 是

**請求參數**: 同 7.1，固定 `status=0`

**響應數據**:
| 字段 | 類型 | 說明 |
|------|------|------|
| id | int | 評論ID |
| content | string | 評論內容 |
| status | int | 評論狀態：0-待審核 |
| user_id | int | 評論者用戶ID |
| user_display_id | string | 評論者小石榴號 |
| nickname | string | 評論者昵稱 |
| post_id | int | 所屬筆記ID |
| post_title | string | 所屬筆記標題 |
| parent_id | int | 父評論ID，可為空 |
| created_at | datetime | 評論時間 |
| images | string[] | 評論圖片 URL 陣列（來自 `comment_images` 表），無圖片時為空陣列 |
| diagnosis | object | 違規診斷結果，僅命中時存在：`content` 為命中的違規詞，`words` 為命中的全部違規詞數組（用於預覽高亮） |

#### 7.8 獲取評論審核統計
**接口地址**: `GET /api/admin/comments-audit/stats`
**需要認證**: 是

**響應數據**:
| 字段 | 類型 | 說明 |
|------|------|------|
| pending | int | 待審核數量（與 7.7 清單同源，即 `comments.status=0` 的評論數） |
| approved | int | 審核通過數量（audit 記錄聚合） |
| rejected | int | 審核拒絕數量（audit 記錄聚合） |

#### 7.9 評論審核通過
**接口地址**: `PUT /api/admin/comments-audit/:id/approve`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 評論ID |

**說明**: 評論狀態更新為正常顯示（status=1），補記所屬筆記的 `comment_count`，同時更新審核記錄

#### 7.10 評論審核拒絕
**接口地址**: `PUT /api/admin/comments-audit/:id/reject`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 評論ID |

**說明**: 評論內容替換為「違規評論」並更新為未通過狀態（status=2，僅作者本人可見）；若該評論此前已過審，則回退 `comment_count`，同時更新審核記錄

### 8. 標籤管理

#### 8.1 獲取標籤清單
**接口地址**: `GET /api/admin/tags`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| name | string | 否 | 標籤名稱搜尋 |
| sortField | string | 否 | 排序字段（id, use_count, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 8.2 創建標籤
**接口地址**: `POST /api/admin/tags`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| name | string | 是 | 標籤名稱 |
| description | string | 否 | 標籤描述 |

#### 8.3 更新標籤
**接口地址**: `PUT /api/admin/tags/:id`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| name | string | 否 | 標籤名稱 |
| description | string | 否 | 標籤描述 |

#### 8.4 刪除標籤
**接口地址**: `DELETE /api/admin/tags/:id`
**需要認證**: 是

#### 8.5 批量刪除標籤
**接口地址**: `DELETE /api/admin/tags`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| ids | array | 是 | 標籤ID陣列 |

#### 8.6 獲取單個標籤詳情
**接口地址**: `GET /api/admin/tags/:id`
**需要認證**: 是

### 9. 認證審核管理（verification-audit）

> 認證審核（`verification-audit`）與筆記審核（`posts-audit`）、評論審核（`comments-audit`）是相互獨立的審核資源。

#### 9.1 獲取認證申請列表
**接口地址**: `GET /api/admin/verification-audit`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| type | int | 否 | 認證類型篩選（1-個人認證，2-企業認證） |
| status | int | 否 | 審核狀態篩選（0-待審核，1-已通過，2-已拒絕） |
| user_display_id | string | 否 | 用戶小石榴號搜尋 |
| real_name | string | 否 | 真實姓名搜尋 |
| sortField | string | 否 | 排序字段（id, created_at, audit_time） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "audits": [
      {
        "id": 1,
        "user_id": 1,
        "type": 1,
        "real_name": "用戶1",
        "id_card": "110101199001011234",
        "id_card_front": "https://example.com/id_front.jpg",
        "id_card_back": "https://example.com/id_back.jpg",
        "contact_phone": "13800138000",
        "contact_email": "user001@example.com",
        "description": "申請個人認證",
        "status": 0,
        "audit_time": null,
        "remark": null,
        "created_at": "2025-01-02T00:00:00.000Z",
        "user": {
          "id": 1,
          "user_id": "user001",
          "nickname": "用戶1",
          "avatar": "https://example.com/avatar.jpg"
        }
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "pages": 1
    }
  }
}
```

#### 9.2 獲取認證申請詳情
**接口地址**: `GET /api/admin/verification-audit/:id`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 認證申請ID |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "id": 1,
    "user_id": 1,
    "type": 1,
    "real_name": "用戶1",
    "id_card": "110101199001011234",
    "id_card_front": "https://example.com/id_front.jpg",
    "id_card_back": "https://example.com/id_back.jpg",
    "contact_phone": "13800138000",
    "contact_email": "user001@example.com",
    "description": "申請個人認證",
    "status": 0,
    "audit_time": null,
    "reject_reason": null,
    "created_at": "2025-01-02T00:00:00.000Z",
    "user": {
      "id": 1,
      "user_id": "user001",
      "nickname": "用戶1",
      "avatar": "https://example.com/avatar.jpg",
      "verified": 0
    }
  }
}
```

#### 9.3 審核認證申請（通過）
**接口地址**: `PUT /api/admin/verification-audit/:id/approve`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 認證申請ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| remark | string | 否 | 審核備註 |

**功能說明**:
- 審核通過後，用戶的認證狀態會自動更新為已認證
- 系統會記錄審核時間和審核人
- 可選填寫審核備註

**響應示例**:
```json
{
  "code": 200,
  "message": "認證申請審核通過"
}
```

#### 9.4 審核認證申請（拒絕）
**接口地址**: `PUT /api/admin/verification-audit/:id/reject`
**需要認證**: 是

**路徑參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| id | int | 是 | 認證申請ID |

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| remark | string | 否 | 審核備註 |

**功能說明**:
- 審核拒絕後，用戶可以查看拒絕原因
- 用戶可以撤回申請後重新提交

**響應示例**:
```json
{
  "code": 200,
  "message": "認證申請已拒絕"
}
```

### 10. 按讚管理

#### 10.1 獲取按讚清單
**接口地址**: `GET /api/admin/likes`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| user_display_id | string | 否 | 用戶小石榴號篩選 |
| target_type | int | 否 | 目標類型（1=筆記，2=評論） |
| sortField | string | 否 | 排序字段（id, user_id, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 10.2 建立按讚
**接口地址**: `POST /api/admin/likes`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| user_id | int | 是 | 用戶ID |
| target_id | int | 是 | 目標ID（筆記ID或評論ID） |
| target_type | int | 是 | 目標類型（1=筆記，2=評論） |

#### 10.3 更新按讚
**接口地址**: `PUT /api/admin/likes/:id`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| target_type | int | 否 | 目標類型（1=筆記，2=評論） |

#### 10.4 刪除按讚
**接口地址**: `DELETE /api/admin/likes/:id`
**需要認證**: 是

#### 10.5 批量刪除按讚
**接口地址**: `DELETE /api/admin/likes`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| ids | array | 是 | 按讚ID陣列 |

#### 10.6 獲取單個按讚詳情
**接口地址**: `GET /api/admin/likes/:id`
**需要認證**: 是

### 11. 收藏管理

#### 11.1 獲取收藏清單
**接口地址**: `GET /api/admin/collections`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| user_display_id | string | 否 | 用戶小石榴號篩選 |
| sortBy | string | 否 | 排序字段（id, user_id, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 11.2 建立收藏
**接口地址**: `POST /api/admin/collections`
**需要認證**: 是

#### 11.3 刪除收藏
**接口地址**: `DELETE /api/admin/collections/:id`
**需要認證**: 是

#### 11.4 批量刪除收藏
**接口地址**: `DELETE /api/admin/collections`
**需要認證**: 是

### 12. 關注管理

#### 12.1 獲取關注清單
**接口地址**: `GET /api/admin/follows`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| user_display_id | string | 否 | 用戶小石榴號篩選 |
| sortField | string | 否 | 排序字段（id, follower_id, following_id, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 12.2 建立關注關係
**接口地址**: `POST /api/admin/follows`
**需要認證**: 是

#### 12.3 刪除關注關係
**接口地址**: `DELETE /api/admin/follows/:id`
**需要認證**: 是

#### 12.4 批量刪除關注關係
**接口地址**: `DELETE /api/admin/follows`
**需要認證**: 是

### 13. 通知管理

#### 13.1 獲取通知列表
**接口地址**: `GET /api/admin/notifications`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| user_display_id | string | 否 | 用戶小石榴號篩選 |
| type | string | 否 | 通知類型篩選 |
| is_read | int | 否 | 已讀狀態（0=未讀，1=已讀） |
| sortField | string | 否 | 排序字段（id, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 13.2 創建通知
**接口地址**: `POST /api/admin/notifications`
**需要認證**: 是

#### 13.3 更新通知
**接口地址**: `PUT /api/admin/notifications/:id`
**需要認證**: 是

#### 13.4 刪除通知
**接口地址**: `DELETE /api/admin/notifications/:id`
**需要認證**: 是

#### 13.5 批量刪除通知
**接口地址**: `DELETE /api/admin/notifications`
**需要認證**: 是

### 14. 會話管理

#### 14.1 獲取會話列表
**接口地址**: `GET /api/admin/sessions`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| user_display_id | string | 否 | 用戶小石榴號篩選 |
| is_active | int | 否 | 活躍狀態（0=非活躍，1=活躍） |
| sortField | string | 否 | 排序字段（id, is_active, expires_at, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 14.2 創建會話
**接口地址**: `POST /api/admin/sessions`
**需要認證**: 是

#### 14.3 更新會話
**接口地址**: `PUT /api/admin/sessions/:id`
**需要認證**: 是

#### 14.4 刪除會話
**接口地址**: `DELETE /api/admin/sessions/:id`
**需要認證**: 是

#### 14.5 批量刪除會話
**接口地址**: `DELETE /api/admin/sessions`
**需要認證**: 是

### 15. 管理員管理

#### 15.1 獲取管理員清單
**接口地址**: `GET /api/admin/admins`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| username | string | 否 | 用戶名搜尋 |
| sortField | string | 否 | 排序字段（username, created_at） |
| sortOrder | string | 否 | 排序方向（ASC, DESC） |

#### 15.2 創建管理員
**接口地址**: `POST /api/admin/admins`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| username | string | 是 | 管理員用戶名 |
| password | string | 是 | 管理員密碼（SHA2 加密存儲） |

#### 15.3 更新管理員
**接口地址**: `PUT /api/admin/admins/:id`
**需要認證**: 是

**說明**: 傳 `password` 字段可重置管理員密碼（SHA2 加密存儲）

#### 15.4 刪除管理員
**接口地址**: `DELETE /api/admin/admins/:id`
**需要認證**: 是

#### 15.5 批量刪除管理員
**接口地址**: `DELETE /api/admin/admins`
**需要認證**: 是

**說明**: 請求體為 `{ "ids": [...] }`

#### 15.6 獲取單個管理員
**接口地址**: `GET /api/admin/admins/:id`
**需要認證**: 是

### 16. 監控管理

#### 16.1 獲取系統活動監控
**接口地址**: `GET /api/admin/monitor/activities`
**需要認證**: 是

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設20 |
| date_from | string | 否 | 開始日期（YYYY-MM-DD） |
| date_to | string | 否 | 結束日期（YYYY-MM-DD） |
| activity_type | string | 否 | 活動類型篩選 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "activities": [
      {
        "date": "2025-01-15",
        "new_users": 25,
        "new_posts": 120,
        "new_comments": 350,
        "new_likes": 890
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 30,
      "pages": 2
    }
  }
}
```

### 17. 檢舉管理

#### 17.1 檢舉工單列表
**接口地址**: `GET /api/admin/reports`
**需要認證**: 是（管理員）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| page | int | 否 | 頁碼，預設1 |
| limit | int | 否 | 每頁數量，預設10 |
| status | int | 否 | 處理狀態篩選，0-待處理，1-已處理(違規)，2-已處理(不違規) |
| target_type | int | 否 | 目標類型篩選，1-筆記，2-評論 |

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "data": [
      {
        "id": 1,
        "reporter_id": 2,
        "reporter_nickname": "使用者2",
        "target_type": 1,
        "target_id": 10,
        "reason": "廣告行銷",
        "detail": null,
        "status": 0,
        "handle_note": null,
        "created_at": "2026-09-27T10:00:00.000Z",
        "handled_at": null,
        "target_summary": "筆記標題",
        "target_status": 2
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 10,
      "total": 1,
      "totalPages": 1
    }
  }
}
```

#### 17.2 檢舉工單統計
**接口地址**: `GET /api/admin/reports/stats`
**需要認證**: 是（管理員）

**響應示例**:
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "pending": 1,
    "violated": 0,
    "clean": 0
  }
}
```

#### 17.3 處理檢舉工單
**接口地址**: `PUT /api/admin/reports/:id/process`
**需要認證**: 是（管理員）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| verdict | string | 是 | 處理結果，`violation`-確認違規，`clean`-確認不違規 |
| note | string | 否 | 處理備註，最長 255 字 |

**響應示例**:
```json
{
  "code": 200,
  "message": "已確認違規，內容已轉入待審核"
}
```

**說明**：
- 確認違規時，筆記置 `status=2`（待審核）、評論置 `status=0`（待審核），並寫入審核佇列（audit 表 type=3/4、source=2），由管理員在審核頁二次確認
- 確認不違規時僅結單，不改變目標內容狀態
- 已被處理的工單不可重複處理

#### 17.4 AI 配置
**接口地址**: `GET /api/admin/ai/settings`
**需要認證**: 是（管理員）

返回當前 AI 功能開關、RAG 服務地址/查詢參數、服務健康狀態，以及 `ai_usage_logs` / `post_index_jobs` 的彙總。查詢模型固定為百煉 `qwen3-vl-embedding`。

**接口地址**: `PUT /api/admin/ai/settings`
**需要認證**: 是（管理員）

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| features.rag | boolean | 否 | RAG 總開關 |
| features.semanticSearch | boolean | 否 | 混合檢索開關 |
| features.qa | boolean | 否 | 檢索問答開關（未實現，預留） |
| features.semanticModeration | boolean | 否 | AI 輔助審核開關；已接入手動 AI 評估和舉報預審，不自動處置 |
| features.aiContent | boolean | 否 | AI 輔助創作開關（未接入，預留） |
| rag.serviceUrl | string | 否 | RAG 服務地址，必須為 http/https |
| rag.timeoutMs | int | 否 | 1000–60000 毫秒 |
| rag.topK | int | 否 | 1–50 |
| auditRules | string | 否 | 站點補充審核規則，最長 1000 字；寫入 AI 審核提示詞 |

保存後寫入 `system_settings` 並立即更新運行配置，不需要重啟；`.env` 只在沒有資料庫配置時作為預設值。API Key 不通過該接口讀寫。每次語義檢索或 AI 審核會寫入 `ai_usage_logs`，本接口返回的統計會隨之更新；`GET` 響應額外返回 `auditRules`、RAG 服務健康狀態和各任務隊列彙總。

#### 17.5 AI 審核評估
**接口地址**: `POST /api/admin/ai/audit`
**需要認證**: 是（管理員）

對一條筆記或評論按需執行 AI 審核評估。舉報預審由後台在舉報建立後自動觸發，不需要調用本接口。

**請求參數**:
| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| target_type | int | 是 | 目標類型：1-筆記，2-評論 |
| target_id | int | 是 | 筆記或評論 ID |
| report_id | int | 否 | 關聯舉報 ID；傳入時會校驗舉報與目標是否匹配，並按舉報理由覆核 |

**響應示例**:
```json
{
  "code": 200,
  "message": "AI 評估完成",
  "data": {
    "id": 12,
    "verdict": "clean",
    "risk": "low",
    "category": "other",
    "confidence": 0.95,
    "reason": "內容為日常分享，未發現違規信息。",
    "evidence": [],
    "suggestion": "pass",
    "model": "deepseek-v4.1-flash"
  }
}
```

**說明**：
- 每次評估追加一條 `ai_audit_logs`，並把最近結果摘要回填到 `posts` / `comments` / `reports` 的 `ai_*` 欄位
- `verdict` 為 `violation` / `clean` / `uncertain`，`risk` 為 `high` / `medium` / `low`；不確定時返回 `uncertain`，不會自動放行或處置
- AI 結果只作參考，內容狀態和舉報結論仍由管理員確認
- 未開啟 `features.semanticModeration` 時返回 400

### 管理員接口使用示例

```bash
# 管理員登錄
curl -X POST "http://localhost:3001/api/auth/admin/login" \
  -H "Content-Type: application/json" \
  -d '{"username": "admin", "password": "123456"}'

# 獲取用戶清單
curl -X GET "http://localhost:3001/api/admin/users?page=1&limit=10" \
  -H "Authorization: Bearer YOUR_ADMIN_JWT_TOKEN"

# 獲取管理員信息
curl -X GET "http://localhost:3001/api/auth/admin/me" \
  -H "Authorization: Bearer YOUR_ADMIN_JWT_TOKEN"

# 建立用戶
curl -X POST "http://localhost:3001/api/admin/users" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_ADMIN_JWT_TOKEN" \
  -d '{"user_id": "user001", "nickname": "用戶1", "password": "123456"}'

# 刪除筆記
curl -X DELETE "http://localhost:3001/api/admin/posts/1" \
  -H "Authorization: Bearer YOUR_ADMIN_JWT_TOKEN"

# 批量刪除評論
curl -X DELETE "http://localhost:3001/api/admin/comments" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_ADMIN_JWT_TOKEN" \
  -d '{"ids": [1, 2, 3]}'
```

---

## 錯誤碼說明

| 錯誤碼 | 說明 |
|------|------|
| 400 | 請求參數錯誤 |
| 404 | 資源不存在 |
| 500 | 伺服器內部錯誤 |

---

## 使用示例

### 使用 curl 測試接口

```bash
# 用戶註冊
curl -X POST "http://localhost:3001/api/auth/register" \
  -H "Content-Type: application/json" \
  -d '{"user_id": "user001", "nickname": "用戶1", "password": "123456"}'

# 用戶登錄
curl -X POST "http://localhost:3001/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"user_id": "user001", "password": "123456"}'

# 需要認證的接口統一攜帶 JWT
curl -X GET "http://localhost:3001/api/auth/me" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"

# 表單類請求（文件上傳）使用 multipart/form-data
curl -X POST "http://localhost:3001/api/upload/single" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -F "file=@/path/to/your/image.jpg"
```

### 使用 JavaScript 調用接口

```javascript
const API_BASE = 'http://localhost:3001';

async function apiRequest(url, options = {}) {
  const response = await fetch(`${API_BASE}${url}`, {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    ...options
  });
  return response.json();
}

async function example() {
  // 登錄並保存訪問令牌
  const login = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ user_id: 'user001', password: '123456' })
  });
  const token = login.data.tokens.access_token;

  // 攜帶令牌調用受保護接口
  const profile = await apiRequest('/api/auth/me', {
    headers: { Authorization: `Bearer ${token}` }
  });
  console.log(profile);
}

example();
```

---

## 注意事項

1. **認證要求**: 需要認證的接口必須在請求頭中攜帶有效的JWT token
2. **Token管理**: 存取令牌有效期為7天，刷新令牌有效期為30天，服務端會話7天且每次刷新令牌後順延，詳見「通用說明 - 認證說明」
3. **請求格式**: 所有POST/PUT請求需要設置`Content-Type: application/json`（文件上傳除外）
4. **圖片上傳**: 圖片上傳接口使用`multipart/form-data`格式，支持jpg、jpeg、png、gif、webp格式，單圖片最大10MB
5. **狀態切換**: 按讚、收藏、關注等操作支持切換狀態（已按讚則取消按讚）
6. **自動更新**: 訪問筆記詳情會自動增加瀏覽量，創建評論會自動更新筆記的評論數
7. **關係更新**: 關注操作會自動更新用戶的關注數和粉絲數
8. **搜尋功能**: 搜尋功能支持標題和內容的模糊匹配
9. **通知系統**: 評論、按讚、關注等操作會自動生成通知
10. **數據驗證**: 用戶註冊時會驗證用戶ID唯一性和密碼強度（6-20位）

