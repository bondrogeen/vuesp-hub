import { createRouter, createWebHistory } from 'vue-router';
import { routes, handleHotUpdate } from 'vue-router/auto-routes';

import { getMustChangePassword, isAuthenticated } from '@/utils/auth.ts';
import { useAccessStore } from '@/stores/AccessStore.ts';
import { withTrailingSlash, withoutTrailingSlash } from '@/utils/path.ts';
import { isChunkLoadError } from '@/utils/chunkLoadError.ts';

const isDisplayPath = (path: string): boolean => path === '/display' || path.startsWith('/display/');

const addMeta = (routeRecords: typeof routes): void => {
  for (const route of routeRecords) {
    route.meta ??= {};
    if (!route.meta.layout) {
      const routeName = typeof route.name === 'string' ? route.name : route.path;
      route.meta.layout = routeName.includes('/auth') || isDisplayPath(route.path) || isDisplayPath(routeName)
        ? 'LayoutEmpty'
        : 'LayoutMain';
    }
    if (route.children) addMeta(route.children as typeof routes);
  }
};

const appRoutes = [
  ...routes,
  { path: '/alisa/', redirect: '/modules/yandex/hub/' },
  { path: '/smart-home/', redirect: '/modules/yandex/hub/' },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/pages/404.vue'),
    meta: { layout: 'LayoutEmpty' },
  },
] as typeof routes;

addMeta(appRoutes);

const router = createRouter({
  linkActiveClass: 'text-cyan-main',
  linkExactActiveClass: 'text-cyan-main',
  history: createWebHistory('/'),
  routes: appRoutes,
  scrollBehavior() {
    return { top: 0, behavior: 'smooth' };
  },
});

router.beforeEach(async to => {
  // Every hub URL carries a trailing slash; normalize old links before routing.
  const pathWithSlash = withTrailingSlash(to.path);
  if (pathWithSlash !== to.path) {
    return { path: pathWithSlash, query: to.query, hash: to.hash, replace: true };
  }

  const path = withoutTrailingSlash(to.path);
  if (isDisplayPath(path)) return true;

  const token = isAuthenticated();
  const mustChangePassword = getMustChangePassword();
  const isAuthRoute = path.startsWith('/auth');

  if (isAuthRoute) {
    if (!token) {
      return path === '/auth/login' ? true : { path: '/auth/login/' };
    }
    if (mustChangePassword && path !== '/auth/change-password') {
      return { path: '/auth/change-password/' };
    }
    if (!mustChangePassword && path === '/auth/change-password') {
      return { path: '/' };
    }
    if (path === '/auth/login') return { path: mustChangePassword ? '/auth/change-password/' : '/' };
    return true;
  }

  if (!token) {
    return { path: '/auth/login/', query: { redirect: to.fullPath } };
  }

  if (mustChangePassword) {
    return { path: '/auth/change-password/' };
  }

  const access = useAccessStore();
  if (!access.loaded) await access.load();
  if (!access.can(to.path)) {
    return { path: '/403/', query: { from: to.fullPath } };
  }

  return true;
});

const CHUNK_RELOAD_GUARD_KEY = 'vuesp-hub:chunk-reload-at';
const CHUNK_RELOAD_COOLDOWN_MS = 10_000;

const reloadForChunkError = (target?: string): void => {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < CHUNK_RELOAD_COOLDOWN_MS) return;
    sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, String(now));
  } catch {
    // Without sessionStorage we cannot guarantee the loop guard, so stay put.
    return;
  }
  window.location.assign(target || `${window.location.pathname}${window.location.search}${window.location.hash}`);
};

router.onError((error, to) => {
  if (!isChunkLoadError(error)) return;
  reloadForChunkError(to?.fullPath);
});

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', event => {
    if (!isChunkLoadError(event)) return;
    event.preventDefault();
    reloadForChunkError();
  });
}

if (import.meta.hot) {
  handleHotUpdate(router);
}

export default router;
