// ==UserScript==
// @name         AI 助手回答 Markdown 下载器 (DeepSeek & Kimi & Gemini)
// @namespace    http://tampermonkey.net/
// @version      1.16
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

    let pendingDownloadCount = 0;
    let deepseekRetryTimer = null;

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

    function patchClipboard() {
        const clip = navigator.clipboard;
        if (!clip) return;

        if (typeof clip.writeText === 'function' && !clip.writeText._aiMdPatched) {
            const originalWriteText = clip.writeText.bind(clip);
            const wrappedWriteText = function(text) {
                if (consumeDownloadFlag()) {
                    downloadAsMarkdown(String(text ?? ''));
                    return Promise.resolve();
                }
                return originalWriteText(text);
            };
            wrappedWriteText._aiMdPatched = true;
            try { clip.writeText = wrappedWriteText; } catch (_) {}
        }

        if (typeof clip.write === 'function' && !clip.write._aiMdPatched) {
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
            wrappedWrite._aiMdPatched = true;
            try { clip.write = wrappedWrite; } catch (_) {}
        }
    }

    patchClipboard();

    if (typeof document.execCommand === 'function' && !document.execCommand._aiMdPatched) {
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
        wrappedExecCommand._aiMdPatched = true;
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

    function findDeepSeekCopyButtons() {
        const candidates = Array.from(document.querySelectorAll('button, [role="button"]'));
        return candidates.filter(btn => {
            if (isInsideTopBar(btn)) return false;
            if (btn.closest('.ai-md-download-btn, .ai-zenmark-btn')) return false;

            const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''}`.toLowerCase();
            if (label.includes('copy') || label.includes('复制')) return true;

            const bar = btn.parentElement;
            if (!bar || isInsideTopBar(bar)) return false;

            const barButtons = Array.from(bar.querySelectorAll('button, [role="button"]')).filter(
                b => !b.classList.contains('ai-md-download-btn') && !b.classList.contains('ai-zenmark-btn')
            );
            return barButtons.length >= 3 && btn === barButtons[0];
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
            const copyButtons = findDeepSeekCopyButtons();
            copyButtons.forEach(copyBtn => {
                const bar = copyBtn.parentElement;
                if (!bar || isInsideTopBar(bar)) return;
                if (bar.querySelector('.ai-md-download-btn')) return;
                const btn = createDownloadBtn(copyBtn);
                copyBtn.insertAdjacentElement('afterend', btn);
            });
        }
    }

    function scheduleDeepSeekSync() {
        clearTimeout(deepseekRetryTimer);
        let attempts = 0;
        const tick = () => {
            attempts += 1;
            patchClipboard();
            injectDownloadButtons();
            if (attempts < 6) {
                deepseekRetryTimer = setTimeout(tick, 700);
            }
        };
        deepseekRetryTimer = setTimeout(tick, 250);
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
        scheduleDeepSeekSync();

        window.addEventListener('popstate', scheduleDeepSeekSync);
        const origPushState = history.pushState;
        history.pushState = function() {
            const res = origPushState.apply(this, arguments);
            scheduleDeepSeekSync();
            return res;
        };
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();