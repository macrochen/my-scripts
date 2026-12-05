// ==UserScript==
// @name         Gemini Notebook (NotebookLM) 批量删除助手
// @namespace    https://notebook.google.com/
// @version      1.1.0
// @description  为 notebook.google.com (原 NotebookLM) 添加复选框，支持多选、Shift连选、全选与批量删除 Notebook
// @author       macrochen
// @match        https://notebook.google.com/*
// @match        https://notebooklm.google.com/*
// @updateURL    https://raw.githubusercontent.com/macrochen/my-scripts/main/userscripts/notebooklm-batch-delete.user.js
// @downloadURL  https://raw.githubusercontent.com/macrochen/my-scripts/main/userscripts/notebooklm-batch-delete.user.js
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CSS = `
    .nlm-cb-card-wrap {
      position: absolute;
      top: 10px;
      left: 10px;
      z-index: 30;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.92);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
      cursor: pointer;
      transition: transform 0.12s ease, background 0.15s ease;
    }
    .nlm-cb-card-wrap:hover {
      transform: scale(1.06);
      background: #ffffff;
    }
    .nlm-cb-row-wrap {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin-right: 10px;
      padding: 4px;
      border-radius: 6px;
      vertical-align: middle;
      cursor: pointer;
      z-index: 20;
    }
    .nlm-cb-row-wrap:hover {
      background: rgba(128, 128, 128, 0.15);
    }
    .nlm-cb-input {
      width: 17px;
      height: 17px;
      margin: 0;
      cursor: pointer;
      accent-color: #d93025;
    }
    .nlm-item-selected {
      outline: 2px solid #d93025 !important;
      outline-offset: -2px;
    }
    body.nlm-batch-running .cdk-overlay-container,
    body.nlm-batch-running .cdk-overlay-container * {
      animation-duration: 0.01s !important;
      transition-duration: 0.01s !important;
    }
    #nlm-batch-toolbar {
      position: fixed;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 99999;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 16px;
      border-radius: 999px;
      background: #202124;
      color: #f1f3f4;
      font-family: "Google Sans", Roboto, Arial, sans-serif;
      font-size: 13px;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
      border: 1px solid rgba(255, 255, 255, 0.12);
      user-select: none;
    }
    #nlm-batch-toolbar.nlm-hidden {
      display: none !important;
    }
    .nlm-btn {
      border: none;
      border-radius: 999px;
      padding: 6px 14px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: opacity 0.15s, background 0.15s;
      white-space: nowrap;
    }
    .nlm-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .nlm-btn-ghost {
      background: rgba(255, 255, 255, 0.12);
      color: #f1f3f4;
    }
    .nlm-btn-ghost:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.22);
    }
    .nlm-btn-danger {
      background: #d93025;
      color: #ffffff;
    }
    .nlm-btn-danger:hover:not(:disabled) {
      background: #b3261e;
    }
    .nlm-btn-warn {
      background: #f9ab00;
      color: #202124;
    }
    .nlm-status-text {
      color: #bdc1c6;
      margin: 0 4px;
      white-space: nowrap;
    }
    .nlm-divider {
      width: 1px;
      height: 18px;
      background: rgba(255, 255, 255, 0.18);
    }
  `;

  function injectStyle(cssText) {
    if (typeof GM_addStyle === 'function') {
      GM_addStyle(cssText);
    } else {
      const style = document.createElement('style');
      style.textContent = cssText;
      (document.head || document.documentElement).appendChild(style);
    }
  }

  injectStyle(CSS);

  let uidCounter = 0;
  let isDeleting = false;
  let stopRequested = false;
  let lastClickedUid = null;
  const itemsMap = new Map();
  const selectedUids = new Set();
  let toolbarEl = null;
  let statusSpan = null;
  let selectAllBtn = null;
  let clearBtn = null;
  let deleteBtn = null;
  let stopBtn = null;
  let collapseBtn = null;
  let isCollapsed = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout = 3000, interval = 50) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const res = fn();
      if (res) return res;
      await sleep(interval);
    }
    return null;
  }

  function isHomePage() {
    return !/^\/notebook\//.test(location.pathname);
  }

  function isElementVisible(el) {
    if (!el || !document.contains(el)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  function getMenuButtons() {
    const candidates = new Set();
    const labelSelectors = [
      'button[aria-label="Project Actions Menu"]',
      'button[aria-label*="Actions Menu" i]',
      'button[aria-label*="More options" i]',
      'button[aria-label*="操作"]',
      'button[aria-label*="更多"]',
    ];
    document.querySelectorAll(labelSelectors.join(',')).forEach((b) => candidates.add(b));
    document.querySelectorAll('button').forEach((btn) => {
      if (candidates.has(btn)) return;
      const icons = btn.querySelectorAll('mat-icon, span.material-icons, span.google-symbols, span');
      for (const ic of icons) {
        if (ic.textContent.trim() === 'more_vert') {
          candidates.add(btn);
          break;
        }
      }
    });
    return Array.from(candidates).filter((btn) => {
      if (!isElementVisible(btn)) return false;
      if (btn.closest('#nlm-batch-toolbar, .cdk-overlay-container, header, nav, [role="banner"]')) {
        return false;
      }
      return true;
    });
  }

  function findContainerForButton(btn) {
    const container = btn.closest(
      'project-button, mat-card, tr.mat-mdc-row, tr[mat-row], tr, [role="row"]'
    );
    if (!container) return null;
    if (container.closest('thead') || container.querySelector('th, [role="columnheader"]')) {
      return null;
    }
    return container;
  }

  function extractTitle(container) {
    const titleEl = container.querySelector(
      'h3, h2, .project-button-title, [class*="title"], a[href*="/notebook/"]'
    );
    if (titleEl && titleEl.textContent.trim()) {
      return titleEl.textContent.trim().slice(0, 60);
    }
    const raw = (container.innerText || '')
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && s !== 'more_vert' && s !== 'public' && s !== 'lock');
    return (raw[0] || '未命名 Notebook').slice(0, 60);
  }

  function toggleSelection(uid, checked) {
    const item = itemsMap.get(uid);
    if (checked) {
      selectedUids.add(uid);
    } else {
      selectedUids.delete(uid);
    }
    if (item) {
      item.checkbox.checked = checked;
      item.container.classList.toggle('nlm-item-selected', checked);
    }
  }

  function handleCheckboxClick(e, uid) {
    e.stopPropagation();
    const item = itemsMap.get(uid);
    if (!item) return;
    const targetChecked = item.checkbox.checked;
    if (e.shiftKey && lastClickedUid && lastClickedUid !== uid && itemsMap.has(lastClickedUid)) {
      const orderedUids = Array.from(itemsMap.keys());
      const startIdx = orderedUids.indexOf(lastClickedUid);
      const endIdx = orderedUids.indexOf(uid);
      if (startIdx !== -1 && endIdx !== -1) {
        const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        for (let i = from; i <= to; i++) {
          toggleSelection(orderedUids[i], targetChecked);
        }
      }
    } else {
      toggleSelection(uid, targetChecked);
    }
    lastClickedUid = uid;
    updateToolbarUI();
  }

  function attachCheckbox(item) {
    const { uid, container } = item;
    const isRow = container.matches('tr, [role="row"]');
    const wrap = document.createElement('div');
    wrap.className = isRow ? 'nlm-cb-row-wrap' : 'nlm-cb-card-wrap';
    wrap.title = '勾选用于批量删除（支持 Shift 连选）';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'nlm-cb-input';
    cb.checked = selectedUids.has(uid);
    wrap.appendChild(cb);

    ['mousedown', 'pointerdown', 'mouseup'].forEach((evt) => {
      wrap.addEventListener(evt, (e) => e.stopPropagation(), true);
    });
    wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target !== cb) {
        e.preventDefault();
        cb.checked = !cb.checked;
        handleCheckboxClick(e, uid);
      }
    });
    cb.addEventListener('click', (e) => {
      handleCheckboxClick(e, uid);
    });

    if (isRow) {
      const firstCell = container.querySelector('td, [role="cell"]') || container;
      firstCell.insertBefore(wrap, firstCell.firstChild);
    } else {
      if (getComputedStyle(container).position === 'static') {
        container.style.position = 'relative';
      }
      container.appendChild(wrap);
    }

    item.checkbox = cb;
    container.classList.toggle('nlm-item-selected', cb.checked);
  }

  function scanNotebooks() {
    if (!isHomePage()) {
      if (toolbarEl) toolbarEl.classList.add('nlm-hidden');
      return;
    }
    const buttons = getMenuButtons();
    const seenContainers = new Set();
    const freshEntries = [];
    for (const btn of buttons) {
      const container = findContainerForButton(btn);
      if (!container || seenContainers.has(container)) continue;
      seenContainers.add(container);
      let uid = container.dataset.nlmBatchUid;
      if (!uid) {
        uid = `nlm-${++uidCounter}`;
        container.dataset.nlmBatchUid = uid;
      }
      const existingCb = container.querySelector('.nlm-cb-input');
      const entry = {
        uid,
        container,
        menuBtn: btn,
        checkbox: existingCb,
        title: extractTitle(container),
      };
      if (!existingCb) {
        attachCheckbox(entry);
      } else {
        existingCb.checked = selectedUids.has(uid);
        container.classList.toggle('nlm-item-selected', existingCb.checked);
      }
      freshEntries.push(entry);
    }
    itemsMap.clear();
    for (const entry of freshEntries) {
      itemsMap.set(entry.uid, entry);
    }
    for (const uid of Array.from(selectedUids)) {
      if (!itemsMap.has(uid)) {
        selectedUids.delete(uid);
      }
    }
    ensureToolbar();
    if (toolbarEl) {
      toolbarEl.classList.toggle('nlm-hidden', itemsMap.size === 0 && !isDeleting);
    }
    updateToolbarUI();
  }

  function createBtn(text, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `nlm-btn ${className}`;
    btn.textContent = text;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function ensureToolbar() {
    if (toolbarEl && document.body.contains(toolbarEl)) return;
    toolbarEl = document.createElement('div');
    toolbarEl.id = 'nlm-batch-toolbar';

    selectAllBtn = createBtn('全选当前', 'nlm-btn-ghost', () => {
      for (const uid of itemsMap.keys()) {
        toggleSelection(uid, true);
      }
      updateToolbarUI();
    });
    clearBtn = createBtn('取消全选', 'nlm-btn-ghost', () => {
      for (const uid of itemsMap.keys()) {
        toggleSelection(uid, false);
      }
      updateToolbarUI();
    });
    const divider = document.createElement('div');
    divider.className = 'nlm-divider';
    statusSpan = document.createElement('span');
    statusSpan.className = 'nlm-status-text';
    deleteBtn = createBtn('删除选中', 'nlm-btn-danger', startBatchDelete);
    stopBtn = createBtn('停止', 'nlm-btn-warn', () => {
      stopRequested = true;
      stopBtn.disabled = true;
      stopBtn.textContent = '正在停止...';
    });
    stopBtn.style.display = 'none';
    collapseBtn = createBtn('收起', 'nlm-btn-ghost', () => {
      isCollapsed = !isCollapsed;
      collapseBtn.textContent = isCollapsed ? '展开批量工具' : '收起';
      [selectAllBtn, clearBtn, divider, statusSpan, deleteBtn].forEach((el) => {
        el.style.display = isCollapsed ? 'none' : '';
      });
    });

    toolbarEl.append(
      selectAllBtn,
      clearBtn,
      divider,
      statusSpan,
      deleteBtn,
      stopBtn,
      collapseBtn
    );
    document.body.appendChild(toolbarEl);
  }

  function updateToolbarUI(progressText = null) {
    if (!toolbarEl) return;
    const total = itemsMap.size;
    const selectedCount = selectedUids.size;

    if (isDeleting) {
      selectAllBtn.disabled = true;
      clearBtn.disabled = true;
      deleteBtn.style.display = 'none';
      stopBtn.style.display = '';
      collapseBtn.style.display = 'none';
      statusSpan.textContent = progressText || '正在删除...';
      return;
    }

    selectAllBtn.disabled = total === 0;
    clearBtn.disabled = selectedCount === 0;
    deleteBtn.style.display = isCollapsed ? 'none' : '';
    deleteBtn.disabled = selectedCount === 0;
    deleteBtn.textContent = selectedCount > 0 ? `删除选中 (${selectedCount})` : '删除选中';
    stopBtn.style.display = 'none';
    stopBtn.disabled = false;
    stopBtn.textContent = '停止';
    collapseBtn.style.display = '';
    statusSpan.textContent = `已选 ${selectedCount} / ${total}`;
  }

  function findOpenDialogs() {
    const selectors = [
      'mat-dialog-container',
      '.mat-mdc-dialog-container',
      'cdk-dialog-container',
      '[role="dialog"]',
      '[role="alertdialog"]',
      'dialog[open]',
    ].join(',');
    return Array.from(document.querySelectorAll(selectors)).filter((d) => {
      if (d.closest('#nlm-batch-toolbar')) return false;
      if (!isElementVisible(d)) return false;
      const rect = d.getBoundingClientRect();
      return rect.width > 60 && rect.height > 60;
    });
  }

  function findOpenMenus() {
    const selectors = [
      '.cdk-overlay-pane .mat-mdc-menu-panel',
      '.cdk-overlay-pane .mat-menu-panel',
      '[role="menu"]',
    ].join(',');
    return Array.from(document.querySelectorAll(selectors)).filter((m) => {
      if (m.closest('#nlm-batch-toolbar')) return false;
      return isElementVisible(m);
    });
  }

  function dismissOverlays() {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })
    );
    document.querySelectorAll('.cdk-overlay-backdrop').forEach((b) => b.click());
  }

  function findDeleteMenuItem(menuPanel) {
    const items = Array.from(menuPanel.querySelectorAll('button, [role="menuitem"]'));
    for (const item of items) {
      const icons = item.querySelectorAll('mat-icon, span.material-icons, span.google-symbols, span');
      for (const ic of icons) {
        const iconName = ic.textContent.trim();
        if (iconName === 'delete' || iconName === 'delete_outline' || iconName === 'delete_forever') {
          return item;
        }
      }
    }
    for (const item of items) {
      const text = (item.textContent || '').trim();
      if (
        /(^|\s)(delete|删除|刪除|削除|삭제|eliminar|supprimer|löschen|elimina)/i.test(text) &&
        !/(history|chat|历史|对话|聊天)/i.test(text)
      ) {
        return item;
      }
    }
    return null;
  }

  function findConfirmButton(dialog) {
    const buttons = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter((b) => {
      if (!isElementVisible(b)) return false;
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
      return true;
    });
    const cancelRegex = /^(cancel|close|no|取消|关闭|關閉|キャンセル|취소|cancelar|annuler|abbrechen|annulla)$/i;
    const confirmRegex = /(delete|confirm|yes|remove|删除|刪除|确认|确定|移除|削除|삭제|eliminar|supprimer|löschen|elimina)/i;
    for (const btn of buttons) {
      const text = (btn.textContent || '').trim();
      const aria = (btn.getAttribute('aria-label') || '').trim();
      if (cancelRegex.test(text) || cancelRegex.test(aria)) continue;
      if (confirmRegex.test(text) || confirmRegex.test(aria)) return btn;
    }
    const warnBtn = buttons.find(
      (b) => b.getAttribute('color') === 'warn' || b.classList.contains('mat-warn')
    );
    if (warnBtn) return warnBtn;
    const nonCancel = buttons.filter((b) => {
      const text = (b.textContent || '').trim();
      const aria = (b.getAttribute('aria-label') || '').trim();
      return !cancelRegex.test(text) && !cancelRegex.test(aria) && text !== '' && text !== '×';
    });
    return nonCancel.length > 0 ? nonCancel[nonCancel.length - 1] : null;
  }

  async function deleteSingleItem(item) {
    if (!document.contains(item.container)) return false;

    // 确保上一个操作的弹窗和菜单完全关闭
    if (findOpenDialogs().length > 0 || findOpenMenus().length > 0) {
      dismissOverlays();
      await waitFor(() => findOpenDialogs().length === 0 && findOpenMenus().length === 0, 1500);
      await sleep(80);
    }

    item.container.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(60);

    const menuBtn =
      item.container.querySelector(
        'button[aria-label="Project Actions Menu"], button[aria-label*="Actions Menu" i], button[aria-label*="More options" i], button[aria-label*="操作"], button[aria-label*="更多"]'
      ) || item.menuBtn;
    if (!menuBtn || !document.contains(menuBtn)) return false;

    menuBtn.click();
    const menuPanel = await waitFor(() => {
      const menus = findOpenMenus();
      return menus.length > 0 ? menus[menus.length - 1] : null;
    }, 3000);
    if (!menuPanel) return false;

    const deleteItem = findDeleteMenuItem(menuPanel);
    if (!deleteItem) {
      dismissOverlays();
      await waitFor(() => findOpenMenus().length === 0, 1000);
      return false;
    }

    deleteItem.click();
    // 等待确认弹窗完全打开且可交互
    const dialog = await waitFor(() => {
      const dialogs = findOpenDialogs();
      if (dialogs.length === 0) return null;
      const topDialog = dialogs[dialogs.length - 1];
      return findConfirmButton(topDialog) ? topDialog : null;
    }, 3500);

    if (dialog) {
      // 给弹窗事件绑定与焦点切换留出稳定时间
      await sleep(120);
      // 最多尝试 3 次点击确认删除，防止刚打开时偶发吞点击
      for (let attempt = 0; attempt < 3; attempt++) {
        const activeDialogs = findOpenDialogs();
        if (activeDialogs.length === 0) break;
        const targetDialog = activeDialogs[activeDialogs.length - 1];
        const confirmBtn = findConfirmButton(targetDialog);
        if (!confirmBtn) break;
        confirmBtn.click();
        const closed = await waitFor(() => findOpenDialogs().length === 0, 900);
        if (closed) break;
        await sleep(150);
      }
    }

    // 等待该条目从列表中消失
    await waitFor(() => !document.contains(item.container), 3000);
    await sleep(180);
    return true;
  }

  async function startBatchDelete() {
    if (isDeleting || selectedUids.size === 0) return;

    const targets = Array.from(itemsMap.values())
      .filter((item) => selectedUids.has(item.uid))
      .reverse();
    if (targets.length === 0) return;

    const preview = targets
      .slice(-5)
      .reverse()
      .map((t) => `• ${t.title}`)
      .join('\n');
    const moreText = targets.length > 5 ? `\n...等共 ${targets.length} 个` : '';
    const confirmed = window.confirm(
      `确定要永久删除选中的 ${targets.length} 个 Notebook 吗？\n此操作不可恢复！\n\n${preview}${moreText}`
    );
    if (!confirmed) return;

    isDeleting = true;
    stopRequested = false;
    document.body.classList.add('nlm-batch-running');

    let successCount = 0;
    let skipCount = 0;

    try {
      for (let i = 0; i < targets.length; i++) {
        if (stopRequested) break;
        const target = targets[i];
        updateToolbarUI(`正在删除 ${i + 1} / ${targets.length}...`);
        try {
          const ok = await deleteSingleItem(target);
          if (ok) {
            successCount++;
          } else {
            skipCount++;
          }
        } catch (err) {
          console.error('[NLM Batch Delete]', err);
          skipCount++;
        }
        selectedUids.delete(target.uid);
      }
    } finally {
      isDeleting = false;
      stopRequested = false;
      document.body.classList.remove('nlm-batch-running');
      scanNotebooks();
      if (skipCount > 0 && statusSpan) {
        statusSpan.textContent = `完成：成功 ${successCount}，跳过 ${skipCount}`;
      }
    }
  }

  let scanTimer = null;
  function scheduleScan() {
    if (isDeleting) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanNotebooks, 250);
  }

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('popstate', scheduleScan);
  setInterval(() => {
    if (!isDeleting) scanNotebooks();
  }, 1500);
  setTimeout(scanNotebooks, 800);
})();
