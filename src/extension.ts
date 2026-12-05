import * as vscode from 'vscode';
import { readZipEntries, readZipEntryData } from './zip';

class JmzDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri) {}

  dispose(): void {}
}

class JmzEditorProvider implements vscode.CustomReadonlyEditorProvider<JmzDocument> {
  openCustomDocument(uri: vscode.Uri): JmzDocument {
    return new JmzDocument(uri);
  }

  async resolveCustomEditor(
    document: JmzDocument,
    panel: vscode.WebviewPanel
  ): Promise<void> {
    const webview = panel.webview;
    webview.options = { enableScripts: true };

    let pages: Buffer[] = [];
    try {
      const buf = Buffer.from(await vscode.workspace.fs.readFile(document.uri));
      pages = readZipEntries(buf)
        .map((entry) => ({ entry, index: pageNumber(entry.name) }))
        .filter((item) => item.index !== undefined)
        .sort((a, b) => a.index! - b.index!)
        .map((item) => readZipEntryData(buf, item.entry));
    } catch (err) {
      webview.html = errorHtml(String(err instanceof Error ? err.message : err));
      return;
    }

    webview.html = viewerHtml(pages.length);

    webview.onDidReceiveMessage((message: { type?: string; index?: number }) => {
      if (message?.type !== 'page' || typeof message.index !== 'number') {
        return;
      }
      const page = pages[message.index];
      if (page) {
        webview.postMessage({
          type: 'page',
          index: message.index,
          data: page.toString('base64'),
        });
      }
    });
  }
}

/** 文件名中的数字即为渲染顺序 */
function pageNumber(name: string): number | undefined {
  const match = /^(\d+)\.webp$/i.exec(name.split('/').pop() ?? '');
  return match ? parseInt(match[1], 10) : undefined;
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider('jmz.viewer', new JmzEditorProvider(), {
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

function viewerHtml(count: number): string {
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
    gap: 0;
    padding: 8px 0;
  }
  img {
    display: block;
    width: 100%;
    max-width: 1100px;
    height: auto;
    min-height: 400px;
    background: #2b2b2b;
  }
  #bar {
    position: fixed;
    right: 16px;
    bottom: 16px;
    display: flex;
    align-items: center;
    gap: 4px;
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
  #empty {
    padding: 24px;
    color: #999;
    font: 13px/1.6 system-ui, sans-serif;
  }
</style>
</head>
<body>
${count > 0
  ? `<div id="bar">
  <input id="page" type="number" min="1" max="${count}" value="1" aria-label="跳转到页码">
  <span>/ ${count}</span>
</div>`
  : '<div id="empty">未找到可渲染的图片（需要形如 00001.webp 的文件）</div>'}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const total = ${count};
  // 当前页前后保留的页数，其余页面的图片会被释放以控制内存
  const KEEP_RANGE = 40;

  if (total > 0) {
    for (let i = 0; i < total; i++) {
      const img = document.createElement('img');
      img.dataset.index = String(i);
      document.body.appendChild(img);
    }

    const pageInput = document.getElementById('page');
    const images = Array.from(document.querySelectorAll('img'));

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
      if (message && message.type === 'page') {
        const img = document.querySelector('img[data-index="' + message.index + '"]');
        if (img) {
          delete img.dataset.pending;
          img.dataset.loaded = '1';
          img.src = 'data:image/webp;base64,' + message.data;
        }
      }
    });

    images.forEach((img) => {
      img.addEventListener('load', () => {
        if (img.naturalWidth && img.naturalHeight) {
          // 记住宽高比，释放图片后仍保持占位高度，避免滚动位置跳动
          img.style.aspectRatio = img.naturalWidth + ' / ' + img.naturalHeight;
        }
      });
      observer.observe(img);
    });

    function jumpToPage() {
      const value = parseInt(pageInput.value, 10);
      const index = Math.min(total, Math.max(1, isNaN(value) ? 1 : value));
      pageInput.value = String(index);
      images[index - 1].scrollIntoView({ block: 'start' });
    }

    pageInput.addEventListener('change', jumpToPage);
    pageInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        jumpToPage();
      }
    });

    // 滚动时同步页码，并释放远离视口的图片
    let ticking = false;
    window.addEventListener('scroll', () => {
      if (ticking) {
        return;
      }
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const top = window.scrollY + 100;
        let current = 1;
        for (let i = 0; i < images.length; i++) {
          if (images[i].offsetTop <= top) {
            current = i + 1;
          } else {
            break;
          }
        }
        if (document.activeElement !== pageInput) {
          pageInput.value = String(current);
        }
        for (let i = 0; i < images.length; i++) {
          if (Math.abs(i - (current - 1)) > KEEP_RANGE && images[i].dataset.loaded) {
            images[i].removeAttribute('src');
            delete images[i].dataset.loaded;
          }
        }
      });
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
