const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');
const script = readFileSync(require.resolve('../content.js'), 'utf8');
const stylesheet = readFileSync(require.resolve('../content.css'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 45));
const tweet = handle => `<article data-testid="tweet"><div data-testid="User-Name"><a href="/${handle}">${handle}</a><a href="/${handle}">@${handle}</a></div><button data-testid="caret">More</button></article>`;

function setup(t, html = tweet('alice')) {
  const dom = new JSDOM(html, { url: 'https://x.com/home', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const observers = [];
  const NativeObserver = window.MutationObserver;
  window.MutationObserver = class extends NativeObserver {
    constructor(callback) { super(callback); observers.push(this); }
  };
  t.after(() => {
    observers.forEach(observer => observer.disconnect());
    dom.window.close();
  });
  const style = window.document.createElement('style');
  style.textContent = stylesheet;
  window.document.head.append(style);
  window.Element.prototype.getClientRects = function () {
    const article = this.closest('article');
    return this.isConnected && (!article || window.getComputedStyle(article).display !== 'none') ? [{}] : [];
  };
  window.eval(script);
  return window;
}

function nativeFlow(window, { menuHandle = 'alice', dialogHandle = 'alice', index = 0, onConfirm = () => {} } = {}) {
  const doc = window.document;
  const result = { menuClicks: 0, confirmations: 0 };
  doc.querySelectorAll('[data-testid="caret"]')[index].onclick = () => {
    const menu = doc.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `<button data-testid="block">Block @${menuHandle}</button>`;
    menu.querySelector('button').onclick = () => {
      result.menuClicks++;
      menu.remove();
      const dialog = doc.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = `<h2>Block @${dialogHandle}?</h2><button data-testid="confirmationSheetConfirm">Block</button>`;
      dialog.querySelector('button').onclick = () => {
        result.confirmations++;
        onConfirm();
        dialog.remove();
      };
      doc.body.append(dialog);
    };
    doc.body.append(menu);
  };
  return result;
}

test('adds one button per tweet/reply, not ordinary page links', async t => {
  const w = setup(t, tweet('alice') + tweet('bob') + '<a href="/charlie">charlie</a>');
  assert.equal(w.document.querySelectorAll('.xqb-button').length, 2);
  w.document.body.append(w.document.createElement('span'));
  await tick();
  assert.equal(w.document.querySelectorAll('.xqb-button').length, 2);
});

test('supports dynamically loaded replies and recycled tweet nodes', async t => {
  const w = setup(t);
  w.document.body.insertAdjacentHTML('beforeend', tweet('bob'));
  await tick();
  assert.equal(w.document.querySelectorAll('.xqb-button').length, 2);
  const name = w.document.querySelector('[data-testid="User-Name"]');
  name.querySelectorAll('a').forEach(link => link.href = '/charlie');
  await tick();
  const article = name.closest('article');
  assert.equal(article.querySelectorAll('.xqb-button').length, 1);
  assert.equal(article.querySelector('.xqb-button').dataset.handle, 'charlie');
});

test('places Block immediately after the Grok wrapper in the header actions', t => {
  const html = tweet('alice').replace('<button data-testid="caret">More</button>', `
    <div class="actions">
      <div><button data-testid="caret">More</button></div>
      <div class="grok-slot"><div><button data-testid="grokImgGen">Grok</button></div></div>
    </div>`);
  const { document } = setup(t, html);
  const block = document.querySelector('.xqb-button');
  assert.equal(block.previousElementSibling, document.querySelector('.grok-slot'));
  assert.equal(block, document.querySelector('.actions').lastElementChild);
});

test('anchors Block to More when Grok cannot be identified, not to the username', async t => {
  const html = ['alice', 'longer_handle'].map(handle => tweet(handle).replace(
    '<button data-testid="caret">More</button>',
    '<div class="actions"><div><button aria-label="询问">Grok</button></div><div class="more"><div><button data-testid="caret">More</button></div></div></div>'
  )).join('');
  const { document } = setup(t, html);
  for (const actions of document.querySelectorAll('.actions')) {
    const block = actions.lastElementChild;
    assert.ok(block.classList.contains('xqb-button-in-header'));
    assert.equal(block.previousElementSibling, actions.querySelector('.more'));
    assert.equal(block.classList.contains('xqb-button-by-grok'), false);
  }

  const actions = document.querySelector('.actions');
  const block = actions.lastElementChild;
  const grok = actions.querySelector('[aria-label]');
  grok.setAttribute('aria-label', 'Ask Grok');
  await tick();
  assert.equal(grok.parentElement.nextElementSibling, block);
  grok.setAttribute('aria-label', '询问');
  await tick();
  assert.equal(actions.lastElementChild, block);
  assert.equal(document.querySelectorAll('.xqb-button').length, 2);
});

test('uses native block and confirmation; disables duplicate account buttons', async t => {
  const w = setup(t, tweet('alice') + tweet('alice'));
  const result = nativeFlow(w);
  w.document.querySelector('.xqb-button').click();
  await tick();
  assert.equal(result.menuClicks, 1);
  assert.equal(result.confirmations, 1);
  assert.ok([...w.document.querySelectorAll('.xqb-button')].every(b => b.disabled && b.textContent === '已提交'));
});

test('queues accounts in order, deduplicates them, and paces native confirmations', { timeout: 6000 }, async t => {
  const bobHtml = tweet('bob').replace('</div>', '<a href="/bob/status/123"><time>Now</time></a></div>');
  const w = setup(t, tweet('alice') + bobHtml + tweet('Bob') + tweet('charlie'));
  const confirmations = [];
  let resolveBob;
  const bobConfirmed = new Promise(resolve => { resolveBob = resolve; });
  nativeFlow(w, { onConfirm: () => confirmations.push(['alice', w.performance.now()]) });
  const [alice, bob, duplicate, charlie] = w.document.querySelectorAll('.xqb-button');
  alice.click();
  const alicePost = alice.closest('article');
  const bobPost = bob.closest('article');
  assert.equal(w.getComputedStyle(alicePost).opacity, '0');
  assert.notEqual(w.getComputedStyle(alicePost).display, 'none');
  assert.equal(bob.disabled, false);
  bob.click();
  duplicate.click();
  charlie.click();
  assert.equal(w.getComputedStyle(bobPost).opacity, '0');
  assert.equal(w.getComputedStyle(charlie.closest('article')).opacity, '0');
  assert.notEqual(w.getComputedStyle(duplicate.closest('article')).opacity, '0');
  // Simulate X replacing one queued node and overwriting another's class list.
  bobPost.outerHTML = bobHtml;
  const newBobPost = w.document.querySelectorAll('article')[1];
  charlie.closest('article').removeAttribute('class');
  nativeFlow(w, { index: 1, menuHandle: 'bob', dialogHandle: 'bob', onConfirm: () => {
    confirmations.push(['bob', w.performance.now()]);
    resolveBob();
  } });
  const progress = w.document.querySelector('#xqb-progress');
  const ring = progress.querySelector('[role="progressbar"]');
  assert.equal(duplicate.textContent, 'Block');
  assert.equal(duplicate.disabled, true);
  assert.equal(ring.getAttribute('aria-valuemax'), '3');
  await tick();
  assert.equal(w.getComputedStyle(newBobPost).opacity, '0');
  assert.equal(w.getComputedStyle(charlie.closest('article')).opacity, '0');
  assert.deepEqual(confirmations.map(([handle]) => handle), ['alice']);
  assert.equal(ring.getAttribute('aria-valuenow'), '1');
  assert.match(progress.textContent, /待处理 2/);
  await bobConfirmed;
  await tick();
  assert.deepEqual(confirmations.map(([handle]) => handle), ['alice', 'bob']);
  assert.ok(confirmations[1][1] - confirmations[0][1] >= 3000);
  assert.equal(ring.getAttribute('aria-valuenow'), '2');
  assert.match(progress.textContent, /待处理 1 · 2\/3/);
  assert.equal(w.getComputedStyle(newBobPost).opacity, '0');
  assert.equal(w.getComputedStyle(charlie.closest('article')).opacity, '0');
});

test('a recycled article is not kept hidden for another post from the same author', async t => {
  const html = tweet('alice').replace('</div>', '<a href="/alice/status/123"><time>Now</time></a></div>');
  const w = setup(t, html);
  nativeFlow(w);
  const article = w.document.querySelector('article');
  article.querySelector('.xqb-button').click();
  await tick();
  assert.equal(article.classList.contains('xqb-hidden-post'), true);
  article.querySelector('time').closest('a').href = '/alice/status/456';
  await tick();
  assert.equal(article.classList.contains('xqb-hidden-post'), false);
});

test('never clicks block when menu names another user', async t => {
  const w = setup(t);
  const result = nativeFlow(w, { menuHandle: 'bob' });
  w.document.querySelector('.xqb-button').click();
  await tick();
  assert.equal(result.menuClicks, 0);
  assert.match(w.document.querySelector('#xqb-toast').textContent, /无法核对/);
  assert.match(w.document.querySelector('#xqb-progress').textContent, /未完成 1/);
  assert.equal(w.document.querySelector('.xqb-button').disabled, false);
  assert.equal(w.document.querySelector('article').classList.contains('xqb-hidden-post'), false);
});

test('never confirms a dialog for a different account', async t => {
  const w = setup(t);
  const result = nativeFlow(w, { dialogHandle: 'bob' });
  w.document.querySelector('.xqb-button').click();
  await tick();
  assert.equal(result.menuClicks, 1);
  assert.equal(result.confirmations, 0);
  assert.match(w.document.querySelector('#xqb-toast').textContent, /用户名不匹配/);
});

test('leaves pre-existing menus alone', async t => {
  const w = setup(t);
  const result = nativeFlow(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div role="menu">Existing menu</div>');
  w.document.querySelector('.xqb-button').click();
  await tick();
  assert.equal(result.menuClicks, 0);
  assert.equal(w.document.querySelectorAll('[role="menu"]').length, 1);
  assert.match(w.document.querySelector('#xqb-toast').textContent, /请先关闭/);
});

test('ignores non-profile links and foreign domains', t => {
  const w = setup(t, '<article data-testid="tweet"><div data-testid="User-Name"><a href="https://example.com/alice">Alice</a><a href="/home">Home</a><a href="/alice/status/123">Date</a></div></article>');
  assert.equal(w.document.querySelectorAll('.xqb-button').length, 0);
});
