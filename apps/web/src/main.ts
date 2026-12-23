import { createApp } from 'vue';
import './style.css';

/**
 * Dual entry:
 *  - `/` (default)      -> real application (rooms / lobby / WebSocket)
 *  - `/prototype`       -> standalone visual prototype (mock data only)
 *
 * Both entries share one index.html so Vite needs no extra configuration.
 * The prototype is loaded lazily, so the real application bundle never
 * contains the prototype and vice versa.
 */
const PROTOTYPE_PATHS = new Set(['/prototype', '/prototype.html']);
const DEMO_PATHS = new Set(['/demo', '/demo.html']);

function currentPath(): string {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

function isPrototypeEntry(): boolean {
  if (PROTOTYPE_PATHS.has(currentPath())) return true;
  return window.location.hash.startsWith('#/prototype');
}

/**
 * Demo en solitario: una ronda con datos ficticios, sin crear sala real.
 * Es el mismo prototipo visual aislado, arrancado directamente en la ronda.
 */
function isDemoEntry(): boolean {
  if (DEMO_PATHS.has(currentPath())) return true;
  return window.location.hash.startsWith('#/demo');
}

function loadPrototypeFonts(): void {
  const preconnectGoogle = 'https://fonts.googleapis.com';
  const preconnectGstatic = 'https://fonts.gstatic.com';
  const stylesheet =
    'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@500;700;800&family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,700&display=swap';
  if (document.querySelector(`link[href="${stylesheet}"]`)) return;

  const pre1 = document.createElement('link');
  pre1.rel = 'preconnect';
  pre1.href = preconnectGoogle;
  const pre2 = document.createElement('link');
  pre2.rel = 'preconnect';
  pre2.href = preconnectGstatic;
  pre2.crossOrigin = 'anonymous';
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = stylesheet;
  document.head.append(pre1, pre2, css);
}

async function boot(): Promise<void> {
  const demo = isDemoEntry();
  if (demo || isPrototypeEntry()) {
    document.body.classList.add('prototype-mode');
    document.title = demo ? 'Caos en la Mesa — demo en solitario' : 'Caos en la Mesa — prototipo visual';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#121018');
    loadPrototypeFonts();
    await import('./prototype/base.css');
    const { default: PrototypeApp } = await import('./prototype/PrototypeApp.vue');
    createApp(PrototypeApp, demo ? { demo: true } : {}).mount('#app');
    return;
  }

  const { default: App } = await import('./App.vue');
  createApp(App).mount('#app');
}

void boot();
