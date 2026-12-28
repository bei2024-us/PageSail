import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/tinos/latin-400.css';
import '@fontsource/tinos/latin-400-italic.css';
import '@fontsource/tinos/latin-700.css';
import '@fontsource/noto-serif-sc/400.css';
import '@fontsource/noto-serif-sc/600.css';
import App from './App.tsx';
import './index.css';
import { ErrorBoundary } from './components/ErrorBoundary';
import { tryInitDeviceIdentity } from './utils/device';

const rootEl = document.getElementById('root')!;
const identity = tryInitDeviceIdentity();

if (!identity.ok) {
  rootEl.innerHTML = '';
  const panel = document.createElement('div');
  panel.setAttribute('role', 'alert');
  panel.style.cssText = 'max-width:460px;margin:18vh auto;padding:24px;border-radius:12px;border:1px solid #d6d3cd;background:#faf7f2;color:#1f2937;font-family:system-ui,-apple-system,sans-serif;line-height:1.6;';
  const title = document.createElement('h1');
  title.style.cssText = 'margin:0 0 8px;font-size:18px;font-weight:600;';
  title.textContent = '无法访问本机存储';
  const desc = document.createElement('p');
  desc.style.cssText = 'margin:0 0 16px;font-size:14px;color:#4b5563;';
  desc.textContent = '当前浏览器或 WebView 禁用了本地存储（localStorage），或存储空间已满，无法安全初始化设备身份。请检查隐私设置或清理空间后重试。';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = '重新加载';
  btn.style.cssText = 'padding:8px 16px;border-radius:8px;border:none;background:#1b4d5c;color:#fff;font-size:14px;cursor:pointer;';
  btn.addEventListener('click', () => window.location.reload());
  panel.append(title, desc, btn);
  rootEl.appendChild(panel);
} else {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
