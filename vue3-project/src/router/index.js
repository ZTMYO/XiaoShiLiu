import { createRouter, createWebHistory } from 'vue-router'
import layout from '@/views/layout/index.vue'
import explore from '@/views/explore/index.vue'
import publish from '@/views/publish/index.vue'
import notification from '@/views/notification/index.vue'
import user from '@/views/user/index.vue'
import userProfile from '@/views/user/UserProfile.vue'
import FollowList from '@/views/user/FollowList.vue'
import ChannelPage from '@/views/explore/ChannelPage.vue'
import PostDetail from '@/views/PostDetail.vue'
import SearchResult from '@/views/search/SearchResult.vue'
import PostManagementPage from '@/views/post-management/index.vue'
import DraftBoxPage from '@/views/draft-box/index.vue'
import NotFound from '@/views/NotFound.vue'
import Download from '@/views/download/index.vue'
import Doc from '@/views/doc/index.vue'
import { getValidChannelPaths } from '@/config/channels'

// 后台管理系统组件
import AdminLogin from '@/views/admin/AdminLogin.vue'
import AdminLayout from '@/views/admin/AdminLayout.vue'
import AdminMonitor from '@/views/admin/AdminMonitor.vue'
import UserManagement from '@/views/admin/UserManagement.vue'
import PostManagement from '@/views/admin/PostManagement.vue'
import CommentManagement from '@/views/admin/CommentManagement.vue'
import CategoryManagement from '@/views/admin/CategoryManagement.vue'
import TagManagement from '@/views/admin/TagManagement.vue'
import LikeManagement from '@/views/admin/LikeManagement.vue'
import CollectionManagement from '@/views/admin/CollectionManagement.vue'
import FollowManagement from '@/views/admin/FollowManagement.vue'
import NotificationManagement from '@/views/admin/NotificationManagement.vue'
import SessionManagement from '@/views/admin/SessionManagement.vue'
import AdminSessionManagement from '@/views/admin/AdminSessionManagement.vue'
import AdminManagement from '@/views/admin/AdminManagement.vue'
import VerificationManagement from '@/views/admin/VerificationManagement.vue'
import VerificationAudit from '@/views/admin/VerificationAudit.vue'
import PostAudit from '@/views/admin/PostAudit.vue'
import CommentAudit from '@/views/admin/CommentAudit.vue'
import ReportAudit from '@/views/admin/ReportAudit.vue'
import AiSettings from '@/views/admin/AiSettings.vue'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  // 进入新页面回到顶部；后退/前进不接管，保留浏览器原生的滚动恢复
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return false
    return { top: 0 }
  },
  routes: [
    {
      path: '/',
      component: layout,
      redirect: '/explore',
      children: [
        {
          path: '/explore',
          name: 'explore',
          component: explore,
          children: [
            {
              path: '',
              name: 'recommend',
              component: ChannelPage
            },
            {
              path: '/explore/:channel',
              name: 'channel',
              component: ChannelPage,
              beforeEnter: (to, from, next) => {
                // 验证频道是否有效
                const validChannelPaths = getValidChannelPaths()
                if (validChannelPaths.includes(to.params.channel)) {
                  to.name = to.params.channel
                  next()
                } else {
                  // 无效频道重定向到推荐页
                  next('/explore')
                }
              }
            }
          ]
        },
        {
          path: '/post',
          name: 'post_detail',
          component: PostDetail
        },
        {
          path: 'publish',
          name: 'publish',
          component: publish,
        },
        {
          path: 'notification',
          name: 'notification',
          component: notification,
        },
        {
          path: 'user',
          name: 'user',
          component: user,
        },
        {
          path: 'user/:userId',
          name: 'user_profile',
          component: userProfile,
        },
        {
          path: 'follow/:type',
          name: 'follow_list',
          component: FollowList,
          beforeEnter: (to, from, next) => {
            // 验证type参数是否有效
            const validTypes = ['mutual', 'following', 'followers']
            if (validTypes.includes(to.params.type)) {
              next()
            } else {
              // 无效type重定向到following
              next({
                name: 'follow_list',
                params: { type: 'following' }
              })
            }
          }
        },
        {
          path: 'search_result',
          name: 'search_result',
          component: SearchResult,
          beforeEnter: (to, from, next) => {
            // 自动重定向到 "全部" tab
            next({
              name: 'search_result_tab',
              params: { tab: 'all' },
              query: to.query // 保持查询参数（如keyword）
            })
          }
        },
        {
          path: 'search_result/:tab',
          name: 'search_result_tab',
          component: SearchResult,
          beforeEnter: (to, from, next) => {
            // 验证tab参数是否有效
            const validTabs = ['all', 'post', 'video', 'user']
            if (validTabs.includes(to.params.tab)) {
              next()
            } else {
              // 无效tab重定向到all
              next({
                name: 'search_result_tab',
                params: { tab: 'all' },
                query: to.query
              })
            }
          }
        },
        {
          path: 'post-management',
          name: 'post_management',
          component: PostManagementPage
        },
        {
          path: 'draft-box',
          name: 'draft_box',
          component: DraftBoxPage
        },
        // 404页面 - 捕获所有未匹配的路由
        {
          path: '/:pathMatch(.*)*',
          name: 'not_found',
          component: NotFound
        }
      ]
    },
    // 下载页与文档页：独立布局，不使用主站 layout
    {
      path: '/download',
      name: 'download',
      component: Download
    },
    {
      path: '/doc/:name?',
      name: 'doc',
      component: Doc
    },
    // 文档页带语言层：/zh/doc/api、/en/doc/api、/zh-Hant/doc/api
    {
      path: '/:lang(zh|en|zh-Hant)/doc/:name?',
      name: 'doc_lang',
      component: Doc
    },
    // Admin登录页面
    {
      path: '/admin/login',
      name: 'admin_login',
      component: AdminLogin
    },
    // 后台管理系统路由
    {
      path: '/admin',
      component: AdminLayout,
      beforeEnter: (to, from, next) => {
        // 如果访问的是/admin根路径，重定向到动态监控
        if (to.path === '/admin') {
          next('/admin/monitor')
        } else {
          next()
        }
      },
      children: [
        {
          path: 'monitor',
          name: 'admin_monitor',
          component: AdminMonitor
        },
        {
          path: 'ai',
          name: 'admin_ai',
          component: AiSettings
        },
        {
          path: 'users',
          name: 'admin_users',
          component: UserManagement
        },
        {
          path: 'post-audit',
          name: 'admin_post_audit',
          component: PostAudit
        },
        {
          path: 'comment-audit',
          name: 'admin_comment_audit',
          component: CommentAudit
        },
        {
          path: 'reports',
          name: 'admin_reports',
          component: ReportAudit
        },
        {
          path: 'posts',
          name: 'admin_posts',
          component: PostManagement
        },
        {
          path: 'comments',
          name: 'admin_comments',
          component: CommentManagement
        },
        {
          path: 'categories',
          name: 'admin_categories',
          component: CategoryManagement
        },
        {
          path: 'tags',
          name: 'admin_tags',
          component: TagManagement
        },
        {
          path: 'likes',
          name: 'admin_likes',
          component: LikeManagement
        },
        {
          path: 'collections',
          name: 'admin_collections',
          component: CollectionManagement
        },
        {
          path: 'follows',
          name: 'admin_follows',
          component: FollowManagement
        },
        {
          path: 'notifications',
          name: 'admin_notifications',
          component: NotificationManagement
        },
        {
          path: 'sessions',
          name: 'admin_sessions',
          component: SessionManagement
        },
        {
          path: 'admin-sessions',
          name: 'admin_admin_sessions',
          component: AdminSessionManagement
        },
        {
          path: 'admins',
          name: 'admin_admins',
          component: AdminManagement
        },
        {
          path: 'verification',
          name: 'admin_verification',
          component: VerificationManagement
        },
        {
          path: 'verification-audit',
          name: 'admin_verification_audit',
          component: VerificationAudit
        }
      ]
    }
  ],
})

export default router
