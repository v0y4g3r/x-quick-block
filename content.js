(() => {
  'use strict';
  const BUTTON = 'xqb-button';
  const HIDDEN_POST = 'xqb-hidden-post';
  const hiddenPosts = new WeakMap();
  const BLOCK_INTERVAL_MS = 3000;
  const submitted = new Set();
  const pending = new Map();
  const queue = [];
  let draining = false;
  let nextBlockAt = 0;
  let batchTotal = 0;
  let batchFailed = 0;
  let scheduled = false;
  let toastTimer;
  let progressTimer;

  function handleFromLink(link) {
    try {
      const url = new URL(link.getAttribute('href'), location.origin);
      if (!['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(url.hostname)) return null;
      const match = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
      const reserved = /^(home|explore|notifications|messages|settings|search|compose|i|intent)$/i;
      return match && !reserved.test(match[1]) ? match[1] : null;
    } catch {
      return null;
    }
  }

  function author(article) {
    const name = article.querySelector('[data-testid="User-Name"]');
    if (!name) return null;
    for (const link of name.querySelectorAll('a[href]')) {
      const handle = handleFromLink(link);
      if (handle) return { name, handle, key: handle.toLowerCase() };
    }
    return null;
  }

  function visible(element) {
    return element && element.isConnected && element.getClientRects().length > 0;
  }

  function notify(message) {
    let toast = document.getElementById('xqb-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'xqb-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.append(toast);
    }
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 6000);
  }

  function waitFor(find, timeout = 5000) {
    return new Promise((resolve, reject) => {
      let observer;
      let timer;
      const check = () => {
        try {
          const result = find();
          if (!result) return;
          observer?.disconnect();
          clearTimeout(timer);
          resolve(result);
        } catch (error) {
          observer?.disconnect();
          clearTimeout(timer);
          reject(error);
        }
      };
      observer = new MutationObserver(check);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      timer = setTimeout(() => {
        observer.disconnect();
        reject(new Error('等待 X 界面超时；页面可能改版或网络较慢。请手动检查屏蔽结果。'));
      }, timeout);
      check();
    });
  }

  function refreshButtons() {
    for (const button of document.querySelectorAll(`.${BUTTON}`)) {
      const key = button.dataset.handle.toLowerCase();
      const done = submitted.has(key);
      const waiting = pending.has(key);
      button.disabled = done || waiting;
      button.textContent = done ? '已提交' : 'Block';
      button.title = done ? '已提交屏蔽，请以 X 的屏蔽列表为准'
        : waiting ? `@${button.dataset.handle} 已加入屏蔽队列` : `将 @${button.dataset.handle} 加入屏蔽队列（会自动确认）`;
      button.setAttribute('aria-label', button.title);
    }
  }

  function renderProgress() {
    let panel = document.getElementById('xqb-progress');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'xqb-progress';
      panel.innerHTML = '<div class="xqb-progress-ring" role="progressbar" aria-label="屏蔽队列进度" aria-valuemin="0"></div><span role="status"></span>';
      document.body.append(panel);
    }
    const [ring, status] = panel.children;
    const finished = batchTotal - pending.size;
    ring.style.setProperty('--xqb-progress', `${100 * finished / batchTotal}%`);
    ring.setAttribute('aria-valuemax', batchTotal);
    ring.setAttribute('aria-valuenow', finished);
    status.textContent = pending.size
      ? `待处理 ${pending.size} · ${finished}/${batchTotal}`
      : `已处理 ${finished}/${batchTotal}${batchFailed ? ` · 未完成 ${batchFailed}` : ''}`;
    panel.hidden = false;
  }

  function postId(article) {
    const href = article.querySelector('[data-testid="User-Name"] time')?.closest('a')?.getAttribute('href');
    return href?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1] ?? null;
  }

  function restorePost(entry) {
    const { article } = entry;
    if (hiddenPosts.get(article) !== entry) return;
    hiddenPosts.delete(article);
    article.classList.remove(HIDDEN_POST);
  }

  function hidePost(entry, article) {
    if (entry.article !== article) restorePost(entry);
    entry.article = article;
    hiddenPosts.set(article, entry);
    article.classList.add(HIDDEN_POST);
  }

  function enqueue(article, handle) {
    const key = handle.toLowerCase();
    if (pending.has(key) || submitted.has(key) || author(article)?.key !== key) return;
    if (!draining) {
      clearTimeout(progressTimer);
      batchTotal = 0;
      batchFailed = 0;
    }
    const entry = { article, handle, key, id: postId(article) };
    hidePost(entry, article);
    pending.set(key, entry);
    queue.push(entry);
    batchTotal++;
    refreshButtons();
    renderProgress();
    if (!draining) void drainQueue();
  }

  async function drainQueue() {
    draining = true;
    while (queue.length) {
      // Pace from the actual native confirmation, not from the time of enqueue.
      let delay;
      while ((delay = nextBlockAt - performance.now()) > 0) {
        await new Promise(resolve => setTimeout(resolve, Math.ceil(delay)));
      }
      const entry = queue.shift();
      // A timeline refresh can replace the queued article before the next frame.
      if (!entry.article.isConnected || hiddenPosts.get(entry.article) !== entry) scan();
      const { article, handle, key } = entry;
      const ok = await block(article, handle, entry.id);
      if (!ok) {
        batchFailed++;
        restorePost(entry);
      }
      pending.delete(key);
      refreshButtons();
      renderProgress();
    }
    draining = false;
    progressTimer = setTimeout(() => {
      const panel = document.getElementById('xqb-progress');
      if (panel) panel.hidden = true;
    }, 4000);
  }

  async function block(article, handle, expectedId) {
    const current = article.isConnected && author(article);
    const id = current && postId(article);
    if (!current || current.key !== handle.toLowerCase() || (expectedId && id && expectedId !== id)) {
      notify('推文已更新，请重新点击对应用户的 Block 按钮。');
      return;
    }
    // Never interact with a menu/dialog that the user already opened.
    if ([...document.querySelectorAll('[role="menu"], [role="dialog"], [data-testid="confirmationSheetDialog"]')].some(visible)) {
      notify('请先关闭已打开的菜单或对话框，再点击 Block。');
      return;
    }
    const caret = article.querySelector('[data-testid="caret"]');
    if (!visible(caret)) {
      notify('找不到这条推文的更多菜单，无法自动屏蔽。');
      return;
    }
    let ownedMenu = null;
    let clickedBlock = false;
    try {
      caret.click();
      ownedMenu = await waitFor(() => [...document.querySelectorAll('[role="menu"]')].find(visible));
      const item = await waitFor(() => {
        if (!ownedMenu.isConnected) throw new Error('菜单已关闭，操作已停止。');
        return [...ownedMenu.querySelectorAll('[data-testid="block"]')].find(visible);
      });
      // The native Block menu must explicitly name the requested account.
      // Do not infer blocking from translated text or click Unblock/other actions.
      const mentions = (item.textContent || '').match(/@[A-Za-z0-9_]+/g) || [];
      if (!mentions.some(value => value.slice(1).toLowerCase() === current.key)) {
        throw new Error('无法核对菜单中的目标用户名，已停止。请手动屏蔽。');
      }
      item.click();
      clickedBlock = true;
      const confirmation = await waitFor(() => {
        const confirm = [...document.querySelectorAll('[data-testid="confirmationSheetConfirm"]')].find(visible);
        if (!confirm) return null;
        const dialog = confirm.closest('[data-testid="confirmationSheetDialog"], [role="dialog"], [role="alertdialog"]');
        if (!dialog) return null;
        const mentions = (dialog.textContent || '').match(/@[A-Za-z0-9_]+/g) || [];
        if (!mentions.some(value => value.slice(1).toLowerCase() === current.key)) {
          throw new Error('确认框中的用户名不匹配，已停止。请手动检查。');
        }
        return { confirm, dialog };
      });
      try {
        confirmation.confirm.click();
      } finally {
        nextBlockAt = performance.now() + BLOCK_INTERVAL_MS;
      }
      await waitFor(() => !visible(confirmation.dialog), 10000);
      submitted.add(current.key);
      notify(`已通过 X 原生界面提交屏蔽 @${handle}；结果以 X 的提示和屏蔽列表为准。`);
      return true;
    } catch (error) {
      // Close only our own menu. Leave any confirmation open for manual review.
      if (!clickedBlock && visible(ownedMenu)) {
        ownedMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      }
      notify(error.message || '无法自动屏蔽，请使用 X 原生菜单。');
      return false;
    }
  }

  function headerSlot(article) {
    const caret = article.querySelector('[data-testid="caret"]');
    if (!caret || caret.closest('article') !== article) return null;
    const grok = article.querySelector('[data-testid="grokImgGen"], [aria-label*="Grok" i]:is(button, [role="button"])');
    if (grok?.closest('article') === article) {
      let slot = grok.closest('button, [role="button"]') || grok;
      // Use Grok only when it shares the header actions group with More.
      while (slot.parentElement !== article && !slot.parentElement.contains(caret)) {
        slot = slot.parentElement;
      }
      if (slot.parentElement !== article && !slot.contains(caret)) return { slot, byGrok: true };
    }
    // More is stable across localized Grok labels and X layout experiments.
    // Step outside native single-control wrappers before inserting Block.
    let slot = caret.closest('button, [role="button"]') || caret;
    while (slot.parentElement !== article && [...slot.parentElement.children].every(
      child => child === slot || child.classList.contains(BUTTON)
    )) {
      slot = slot.parentElement;
    }
    return { slot, byGrok: false };
  }

  function scan() {
    scheduled = false;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      const user = author(article);
      const hidden = hiddenPosts.get(article);
      if (hidden && hidden.key !== user?.key) {
        restorePost(hidden);
      } else if (hidden) {
        const id = postId(article);
        if (hidden.id && id && hidden.id !== id) restorePost(hidden);
        else hidden.id ??= id;
      }
      if (!user) continue;
      const waiting = pending.get(user.key);
      if (waiting && waiting.article !== article) {
        const id = postId(article);
        if (waiting.id ? id === waiting.id : !waiting.article.isConnected) {
          waiting.id ??= id;
          hidePost(waiting, article);
        }
      }
      if (hiddenPosts.has(article) && !article.classList.contains(HIDDEN_POST)) article.classList.add(HIDDEN_POST);
      let button = article.querySelector(`.${BUTTON}`);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = BUTTON;
        button.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          enqueue(article, button.dataset.handle);
        });
        // Prevent a click on this control from opening the tweet itself.
        button.addEventListener('pointerdown', event => event.stopPropagation());
      }
      button.dataset.handle = user.handle;
      const position = headerSlot(article);
      button.classList.toggle('xqb-button-in-header', Boolean(position));
      button.classList.toggle('xqb-button-by-grok', Boolean(position?.byGrok));
      if (position) {
        const { slot } = position;
        if (slot.nextElementSibling !== button) slot.after(button);
      } else if (button.parentElement !== user.name) {
        user.name.append(button);
      }
    }
    refreshButtons();
  }

  const observer = new MutationObserver(records => {
    // Ignore our own label/status changes to prevent observer feedback loops.
    if (!records.some(record => {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (record.attributeName === 'class') return hiddenPosts.has(target) && !target.classList.contains(HIDDEN_POST);
      return !target?.closest(`.${BUTTON}, #xqb-toast, #xqb-progress`);
    })) return;
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(scan);
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'data-testid', 'aria-label', 'class'] });
  scan();
})();
