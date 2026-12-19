// ==UserScript==
// @name         AI 助手回答 Markdown 下载器 (DeepSeek & Kimi & Gemini)
// @namespace    http://tampermonkey.net/
// @version      1.15
// @description  重用 DeepSeek、Kimi 和 Gemini 原生的复制功能，将回答原样下载为 Markdown 文件
// @author       You
// @match        *://chat.deepseek.com/*
// @match        *://*.kimi.com/*
// @match        *://*.kimi.moonshot.cn/*
// @match        *://gemini.google.com/*
// @updateURL    https://raw.githubusercontent.com/macrochen/my-scripts/main/userscripts/ai-md-downloader.user.js
// @downloadURL  https://raw.githubusercontent.com/macrochen/my-scripts/main/userscripts/ai-md-downloader.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    console.log('[AI MD Downloader] 脚本已加载...');

    let pendingDownloadCount = 0;

    function armDownloadFlag() {
        pendingDownloadCount += 1;
        setTimeout(() => {
            pendingDownloadCount = Math.max(0, pendingDownloadCount - 1);
        }, 2500);
    }

    function consumeDownloadFlag() {
        if (pendingDownloadCount > 0) {
            pendingDownloadCount -= 1;
            return true;
        }
        return false;
    }

    const patchedClips = new WeakSet();

    function patchClipboard() {
        const clip = navigator.clipboard;
        if (!clip) return;
        // 同一个 clipboard 对象只包一次：其他脚本（如 ZenMark）后挂的包装层会把我们包在里面，
        // 反复重包会形成嵌套链，没必要且容易互相干扰。
        if (patchedClips.has(clip)) return;
        patchedClips.add(clip);

        if (typeof clip.writeText === 'function' && !clip.writeText._aiPatched) {
            const originalWriteText = clip.writeText.bind(clip);
            const wrappedWriteText = function(text) {
                if (consumeDownloadFlag()) {
                    downloadAsMarkdown(String(text ?? ''));
                    return Promise.resolve();
                }
                return originalWriteText(text);
            };
            wrappedWriteText._aiPatched = true;
            try { clip.writeText = wrappedWriteText; } catch (_) {}
        }

        if (typeof clip.write === 'function' && !clip.write._aiPatched) {
            const originalWrite = clip.write.bind(clip);
            const wrappedWrite = function(data) {
                if (consumeDownloadFlag() && Array.isArray(data) && data.length > 0) {
                    const item = data[0];
                    if (item && item.types && item.types.includes('text/plain')) {
                        return item.getType('text/plain').then(blob => blob.text()).then(text => {
                            downloadAsMarkdown(text);
                        });
                    }
                }
                return originalWrite(data);
            };
            wrappedWrite._aiPatched = true;
            try { clip.write = wrappedWrite; } catch (_) {}
        }
    }

    patchClipboard();

    // 兜底拦截 execCommand('copy')
    if (typeof document.execCommand === 'function' && !document.execCommand._aiPatched) {
        const originalExecCommand = document.execCommand.bind(document);
        const wrappedExecCommand = function(command, showUI, value) {
            if (command === 'copy' && pendingDownloadCount > 0) {
                const active = document.activeElement;
                const text = active && 'value' in active ? active.value : window.getSelection().toString();
                if (text) {
                    consumeDownloadFlag();
                    downloadAsMarkdown(text);
                    return true;
                }
            }
            return originalExecCommand(command, showUI, value);
        };
        wrappedExecCommand._aiPatched = true;
        try { document.execCommand = wrappedExecCommand; } catch (_) {}
    }

    function downloadAsMarkdown(content) {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const timestamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

        const hostname = window.location.hostname;
        const isKimi = hostname.includes('kimi') || hostname.includes('moonshot');
        const isGemini = hostname.includes('gemini');
        const platform = isKimi ? 'kimi' : (isGemini ? 'gemini' : 'deepseek');

        let filename = `${platform}-${timestamp}.md`;

        if (isGemini) {
            const title = document.title.trim();
            if (title && !/^https?:\/\//i.test(title) && !/^[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+(\/.*)?$/.test(title)) {
                const cleanTitle = title
                    .replace(/(?:\s*[-–—]\s*)?(?:Google\s*)?Gemini$/i, '')
                    .replace(/[\\/:*?"<>|]/g, '_')
                    .trim()
                    .slice(0, 100);
                if (cleanTitle) {
                    filename = `${cleanTitle}.md`;
                }
            }
        }

        const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        (document.body || document.documentElement).appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function createDownloadBtn(copyBtn) {
        const downloadBtn = document.createElement('button');
        downloadBtn.type = 'button';
        downloadBtn.textContent = '📥 MD';
        downloadBtn.className = 'ai-md-download-btn icon-button';
        downloadBtn.style.cssText = `
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-size: 13px;
            color: var(--text-secondary, #888);
            margin-left: 8px;
            font-weight: 600;
            user-select: none;
            white-space: nowrap;
            background: transparent;
            border: 1px solid rgba(136, 136, 136, 0.2);
            border-radius: 6px;
            padding: 4px 8px;
            z-index: 99;
        `;

        downloadBtn.onmouseenter = () => {
            downloadBtn.style.color = '#1890ff';
            downloadBtn.style.borderColor = '#1890ff';
        };
        downloadBtn.onmouseleave = () => {
            downloadBtn.style.color = 'var(--text-secondary, #888)';
            downloadBtn.style.borderColor = 'rgba(136, 136, 136, 0.2)';
        };

        downloadBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            patchClipboard();
            armDownloadFlag();
            copyBtn.click();
        });

        return downloadBtn;
    }

    function isInsideTopBar(el) {
        if (!el) return true;
        if (el.closest('header, nav, [role="banner"]')) return true;
        const rect = el.getBoundingClientRect();
        return rect.top < 80 && rect.height < 90;
    }

    // ================= DeepSeek 操作栏识别 ================= //
    // DeepSeek 的图标按钮常被再包一层 tooltip 容器，btn.parentElement 未必是整条操作栏；
    // 这里从复制按钮向上找到“短高度、含多个图标控件”的真正操作栏。

    const DS_EXCLUDE_ANCESTOR = 'header, nav, [role="banner"], pre, code';

    function isDSControlLike(child) {
        if (!child) return false;
        return child.tagName === 'BUTTON' ||
            child.getAttribute('role') === 'button' ||
            !!child.querySelector('button, [role="button"], svg');
    }

    function findDeepSeekToolbar(startEl) {
        let el = startEl && startEl.parentElement;
        for (let depth = 0; el && depth < 5; el = el.parentElement, depth++) {
            if (el === document.body || el === document.documentElement) return null;
            if (el.closest('header, nav, [role="banner"]')) return null;
            const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            if (rect && rect.height > 140) return null; // 已爬到消息正文/列表容器
            const controls = Array.from(el.children).filter(isDSControlLike);
            if (controls.length >= 3) return el;
        }
        return null;
    }

    function isDeepSeekCopyLabel(el) {
        const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.trim().toLowerCase();
        return label.includes('copy') || label.includes('复制');
    }

    function collectDeepSeekCopyTargets() {
        const results = [];
        const seenToolbars = [];

        // 1) 优先按复制按钮的 aria-label / title 找锚点
        Array.from(document.querySelectorAll('button, [role="button"], a')).forEach(btn => {
            if (btn.closest('.ai-md-download-btn, .ai-zenmark-btn')) return;
            if (btn.closest(DS_EXCLUDE_ANCESTOR)) return;
            if (!isDeepSeekCopyLabel(btn)) return;
            const toolbar = findDeepSeekToolbar(btn);
            if (!toolbar || seenToolbars.indexOf(toolbar) !== -1) return;
            seenToolbars.push(toolbar);
            results.push({ copyBtn: btn, toolbar });
        });

        // 2) 兜底：没有 aria-label 的复制按钮，按“操作栏第一个图标控件”识别
        Array.from(document.querySelectorAll('svg')).forEach(svg => {
            const btn = svg.closest('button, [role="button"], a');
            if (!btn || btn.closest('.ai-md-download-btn, .ai-zenmark-btn')) return;
            if (btn.closest(DS_EXCLUDE_ANCESTOR)) return;
            const toolbar = findDeepSeekToolbar(btn);
            if (!toolbar || seenToolbars.indexOf(toolbar) !== -1) return;
            const controls = Array.from(toolbar.children).filter(isDSControlLike);
            if (controls.length < 4) return;
            const first = controls[0];
            const firstBtn = first.matches('button, [role="button"], a')
                ? first
                : first.querySelector('button, [role="button"], a');
            if (!firstBtn) return;
            seenToolbars.push(toolbar);
            results.push({ copyBtn: firstBtn, toolbar });
        });

        return results;
    }

    function injectDeepSeekButtons() {
        collectDeepSeekCopyTargets().forEach(({ copyBtn, toolbar }) => {
            if (toolbar.querySelector('.ai-md-download-btn')) return;
            const downloadBtn = createDownloadBtn(copyBtn);
            // 找到复制按钮在操作栏里的顶层子节点，把 MD 按钮插到它后面，与整行图标同排
            let topChild = copyBtn;
            while (topChild.parentElement && topChild.parentElement !== toolbar) {
                topChild = topChild.parentElement;
            }
            if (topChild.parentElement === toolbar) {
                topChild.insertAdjacentElement('afterend', downloadBtn);
            } else {
                toolbar.appendChild(downloadBtn);
            }
        });
    }

    function injectDownloadButtons() {
        const hostname = window.location.hostname;

        if (hostname.includes('kimi.com') || hostname.includes('moonshot.cn')) {
            const actionBars = document.querySelectorAll('div.segment-assistant-actions-content');
            actionBars.forEach(actionBar => {
                if (!actionBar.querySelector('.ai-md-download-btn')) {
                    const copySvg = actionBar.querySelector('svg[name="Copy"]');
                    if (copySvg) {
                        const copyBtn = copySvg.closest('.icon-button') || copySvg.parentElement;
                        actionBar.appendChild(createDownloadBtn(copyBtn));
                    }
                }
            });
        } else if (hostname.includes('gemini.google.com')) {
            const actionBars = document.querySelectorAll('message-actions .buttons-container-v2, message-actions');
            actionBars.forEach(actionBar => {
                if (!actionBar.querySelector('.ai-md-download-btn')) {
                    const copyBtn = actionBar.querySelector('copy-button, button[aria-label*="Copy" i], button[aria-label*="复制" i], [data-test-id="copy-button"]');
                    if (copyBtn) {
                        const realClickTarget = copyBtn.querySelector('button') || copyBtn;
                        const btn = createDownloadBtn(realClickTarget);
                        copyBtn.after(btn);
                    }
                }
            });
        } else if (hostname.includes('deepseek.com')) {
            injectDeepSeekButtons();
        }
    }

    let timer;
    const observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            patchClipboard();
            injectDownloadButtons();
        }, 300);
    });

    function start() {
        if (!document.documentElement) return;
        observer.observe(document.documentElement, { childList: true, subtree: true });
        injectDownloadButtons();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();