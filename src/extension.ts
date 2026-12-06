import * as vscode from 'vscode';
import {
  ZipEntry,
  readZipEntries,
  readZipEntryData,
  readZipEntryRaw,
  webpDimensions,
} from './zip';

interface PageMeta {
  width?: number;
  height?: number;
}

interface ViewerMessage {
  type?: string;
  index?: number;
  page?: number;
}

class JmzDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri) {}

  dispose(): void {}
}

class JmzEditorProvider implements vscode.CustomReadonlyEditorProvider<JmzDocument> {
  constructor(private readonly context: vscode.ExtensionContext) {}

  openCustomDocument(uri: vscode.Uri): JmzDocument {
    return new JmzDocument(uri);
  }

  async resolveCustomEditor(
    document: JmzDocument,
    panel: vscode.WebviewPanel
  ): Promise<void> {
    const webview = panel.webview;
    webview.options = { enableScripts: true };
    panel.title = document.uri.path.split('/').pop() || 'JMZ';

    let buf: Buffer;
    let pages: ZipEntry[];
    let metas: PageMeta[];
    try {
      buf = Buffer.from(await vscode.workspace.fs.readFile(document.uri));
      pages = readZipEntries(buf)
        .map((entry) => ({ entry, index: pageNumber(entry.name) }))
        .filter((item) => item.index !== undefined)
        .sort((a, b) => a.index! - b.index!)
        .map((item) => item.entry);

      metas = pages.map((entry) => {
        // stored 条目可直接从压缩数据读取尺寸；deflate 条目退回加载后测量
        if (entry.method !== 0) {
          return {};
        }
        const dim = webpDimensions(readZipEntryRaw(buf, entry).subarray(0, 64));
        return dim ? { width: dim.width, height: dim.height } : {};
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      webview.html = errorHtml(message);
      return;
    }

    const saved = this.context.globalState.get<number>(lastPageKey(document.uri));
    const initialPage = saved && saved >= 1 && saved <= pages.length ? saved : 1;

    webview.html = viewerHtml(metas, initialPage);

    webview.onDidReceiveMessage((message: ViewerMessage) => {
      if (!message) {
        return;
      }
      if (message.type === 'page' && typeof message.index === 'number') {
        // 按需解压：只有真正浏览到的页才解压
        const entry = pages[message.index];
        if (!entry) {
          return;
        }
        try {
          webview.postMessage({
            type: 'page',
            index: message.index,
            data: readZipEntryData(buf, entry).toString('base64'),
          });
        } catch (err) {
          webview.postMessage({
            type: 'pageError',
            index: message.index,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (message.type === 'progress' && typeof message.page === 'number') {
        this.context.globalState.update(lastPageKey(document.uri), message.page);
      }
    });
  }
}

function lastPageKey(uri: vscode.Uri): string {
  return `jmz.lastPage:${uri.toString()}`;
}

/** 文件名中的数字即为渲染顺序 */
function pageNumber(name: string): number | undefined {
  const match = /^(\d+)\.webp$/i.exec(name.split('/').pop() ?? '');
  return match ? parseInt(match[1], 10) : undefined;
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new JmzEditorProvider(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider('jmz.viewer', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );
}

function errorHtml(message: string): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>body{margin:0;padding:16px;color:#f48771;font-family:var(--vscode-font-family);white-space:pre-wrap}</style>
</head><body>无法打开 JMZ 文件：${escapeHtml(message)}</body></html>`;
}

function viewerHtml(metas: PageMeta[], initialPage: number): string {
  const count = metas.length;
  const nonce = randomNonce();
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  html, body {
    margin: 0;
    padding: 0;
    background: #1e1e1e;
  }
  body {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  img {
    display: block;
    background: #2b2b2b;
  }
  body.fit-width img {
    width: 100%;
    max-width: 1100px;
    height: auto;
  }
  body.fit-height img {
    height: 100vh;
    width: auto;
    max-width: none;
  }
  body.actual {
    align-items: stretch;
  }
  body.actual img {
    width: auto;
    height: auto;
    max-width: none;
    margin: 0 auto;
  }
  #bar {
    position: fixed;
    right: 16px;
    bottom: 16px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-radius: 4px;
    background: rgba(50, 50, 50, 0.92);
    color: #ddd;
    font: 12px/1.4 system-ui, sans-serif;
    opacity: 0.35;
    transition: opacity 0.15s;
  }
  #bar:hover, #bar:focus-within {
    opacity: 1;
  }
  #page {
    width: 52px;
    padding: 2px 4px;
    border: 1px solid #555;
    border-radius: 3px;
    background: #1e1e1e;
    color: inherit;
    font: inherit;
    text-align: center;
  }
  #zoom {
    border: 1px solid #555;
    border-radius: 3px;
    background: #1e1e1e;
    color: inherit;
    font: inherit;
  }
  #empty {
    padding: 24px;
    color: #999;
    font: 13px/1.6 system-ui, sans-serif;
  }
</style>
</head>
<body class="fit-width">
${
  count > 0
    ? `<div id="bar">
  <select id="zoom" aria-label="缩放模式">
    <option value="fit-width">适应宽度</option>
    <option value="fit-height">适应高度</option>
    <option value="actual">原始大小</option>
  </select>
  <input id="page" type="number" min="1" max="${count}" value="${initialPage}" aria-label="跳转到页码">
  <span>/ ${count}</span>
</div>`
    : '<div id="empty">未找到可渲染的图片（需要形如 00001.webp 的文件）</div>'
}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const total = ${count};
  const metas = ${JSON.stringify(metas)};
  // 当前页前后保留的页数，其余页面的图片会被释放以控制内存
  const KEEP_RANGE = 40;

  if (total > 0) {
    const pageInput = document.getElementById('page');
    const zoomSelect = document.getElementById('zoom');
    const images = [];

    for (let i = 0; i < total; i++) {
      const img = document.createElement('img');
      img.dataset.index = String(i);
      const meta = metas[i] || {};
      if (meta.width && meta.height) {
        // 提前写入宽高比，图片未加载时也能保持稳定布局
        img.style.aspectRatio = meta.width + ' / ' + meta.height;
      }
      document.body.appendChild(img);
      images.push(img);
    }

    function requestPage(img) {
      if (img.dataset.loaded || img.dataset.pending) {
        return;
      }
      img.dataset.pending = '1';
      vscode.postMessage({ type: 'page', index: Number(img.dataset.index) });
    }

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          requestPage(entry.target);
        }
      }
    }, { rootMargin: '2000px' });

    window.addEventListener('message', (event) => {
      const message = event.data;
      if (!message) {
        return;
      }
      const img = document.querySelector('img[data-index="' + message.index + '"]');
      if (!img) {
        return;
      }
      delete img.dataset.pending;
      if (message.type === 'page') {
        img.dataset.loaded = '1';
        img.src = 'data:image/webp;base64,' + message.data;
      } else if (message.type === 'pageError') {
        img.alt = '第 ' + (Number(message.index) + 1) + ' 页加载失败：' + message.message;
      }
    });

    images.forEach((img) => {
      img.addEventListener('load', () => {
        if (!img.style.aspectRatio && img.naturalWidth && img.naturalHeight) {
          img.style.aspectRatio = img.naturalWidth + ' / ' + img.naturalHeight;
        }
      });
      img.addEventListener('error', () => {
        delete img.dataset.pending;
        delete img.dataset.loaded;
      });
      observer.observe(img);
    });

    function setZoom(mode) {
      document.body.className = mode;
      zoomSelect.value = mode;
    }

    zoomSelect.addEventListener('change', () => {
      setZoom(zoomSelect.value);
      const state = vscode.getState() || {};
      vscode.setState(Object.assign({}, state, { zoom: zoomSelect.value }));
    });

    document.addEventListener('dblclick', () => {
      setZoom(document.body.classList.contains('actual') ? 'fit-width' : 'actual');
    });

    // 二分查找当前视口所在的页
    function currentPage() {
      const top = window.scrollY + 100;
      let lo = 0;
      let hi = images.length - 1;
      let found = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (images[mid].offsetTop <= top) {
          found = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return found + 1;
    }

    function scrollToPage(page) {
      const index = Math.min(total, Math.max(1, page));
      pageInput.value = String(index);
      // 目标页邻近的几页立即取图，避免占位高度变化导致落点偏移
      for (let i = index - 3; i <= index + 1; i++) {
        if (images[i]) {
          requestPage(images[i]);
        }
      }
      images[index - 1].scrollIntoView({ block: 'start' });
    }

    function jumpToPage() {
      const value = parseInt(pageInput.value, 10);
      scrollToPage(isNaN(value) ? 1 : value);
    }

    pageInput.addEventListener('change', jumpToPage);
    pageInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        jumpToPage();
      }
    });

    window.addEventListener('keydown', (event) => {
      if (document.activeElement === pageInput || document.activeElement === zoomSelect) {
        return;
      }
      if (event.key === 'PageDown' || event.key === ' ') {
        event.preventDefault();
        scrollToPage(currentPage() + 1);
      } else if (event.key === 'PageUp') {
        event.preventDefault();
        scrollToPage(currentPage() - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        scrollToPage(1);
      } else if (event.key === 'End') {
        event.preventDefault();
        scrollToPage(total);
      }
    });

    // 滚动时同步页码，释放远离视口的图片，并记录阅读进度
    let ticking = false;
    let reported = 0;
    let saveTimer = 0;
    window.addEventListener('scroll', () => {
      if (ticking) {
        return;
      }
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const page = currentPage();
        if (document.activeElement !== pageInput) {
          pageInput.value = String(page);
        }
        for (let i = 0; i < images.length; i++) {
          if (Math.abs(i - (page - 1)) > KEEP_RANGE && images[i].dataset.loaded) {
            images[i].removeAttribute('src');
            delete images[i].dataset.loaded;
          }
        }
        if (page !== reported) {
          reported = page;
          clearTimeout(saveTimer);
          saveTimer = setTimeout(() => {
            vscode.postMessage({ type: 'progress', page: page });
          }, 800);
        }
      });
    });

    const state = vscode.getState();
    if (state && state.zoom) {
      setZoom(state.zoom);
    }
    pageInput.value = String(Math.min(total, Math.max(1, ${initialPage})));
    requestAnimationFrame(() => {
      scrollToPage(${initialPage});
    });
  }
</script>
</body>
</html>`;
}

function randomNonce(): string {
  return Array.from({ length: 32 }, () =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.charAt(
      Math.floor(Math.random() * 62)
    )
  ).join('');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
