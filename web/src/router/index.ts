import { createRouter, createWebHistory } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { onSessionEnd } from '@/lib/session'
import HomeView from '@/views/HomeView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: HomeView },
    { path: '/login', name: 'login', component: () => import('@/views/LoginView.vue') },
    { path: '/welcome', name: 'welcome', component: () => import('@/views/WelcomeView.vue') },
    { path: '/board', name: 'board', component: () => import('@/views/BoardView.vue') },
    { path: '/discussions', name: 'discussions', component: () => import('@/views/DiscussionsView.vue') },
    { path: '/discussions/:id', name: 'discussion', component: () => import('@/views/DiscussionView.vue') },
    { path: '/tasks/:id', name: 'task', component: () => import('@/views/TaskView.vue') },
    { path: '/tasks/:id/preview', name: 'preview', component: () => import('@/views/PreviewView.vue') },
    { path: '/review/new', name: 'review-start', component: () => import('@/views/ReviewStartView.vue') },
    // A review needs a key, a PR or a branch; without them, start one.
    { path: '/review', name: 'review', component: () => import('@/views/ReviewView.vue'),
      beforeEnter: (to) => (to.query.key || to.query.head || to.query.pr ? true : { path: '/review/new' }) },
    { path: '/repos/:id/settings', name: 'settings', component: () => import('@/views/SettingsView.vue') },
  ],
})

const { auth, load, forget } = useAuth()

// Nothing but the login and welcome pages until this browser is signed in.
router.beforeEach(async (to) => {
  // A server that can't be reached is not a sign-in problem: let the page show its own error.
  const a = auth.value ?? (await load().catch(() => null))
  if (a?.state === 'setup') return to.name === 'welcome' || { name: 'welcome' }
  if (a?.state === 'login') return to.name === 'login' || { name: 'login', query: { next: to.fullPath } }
  if (a && to.name === 'login') return { name: 'home' }
})

onSessionEnd(() => {
  forget()
  const to = router.currentRoute.value
  if (to.name !== 'login') void router.push({ name: 'login', query: { next: to.fullPath } })
})

export default router
