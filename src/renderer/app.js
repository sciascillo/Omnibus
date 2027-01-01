'use strict';
/* Omnibus renderer: module rail + per-module account sidebar + panel matrix.
   Module definitions come from the core (bundled or verified updates);
   accounts/sessions are keyed by module+account and survive module updates. */

const STORAGE_KEY = 'omnibus-state-v1';
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const $ = (id) => document.getElementById(id);

let modules = []; // definitions from core
let coreInfo = { version: '', coreUpdateStatus: '', settings: { autoModuleUpdates: true } };
let view = 'workspace'; // 'workspace' | 'modules'

function defaultAccounts(moduleId) {
  const make = (service, label, url, color) => ({ id: uid(), service, label, url, color });
  if (moduleId === 'omniai') {
    return {
      layout: 4,
      accounts: [
        make('muse', 'Muse — Account 1', 'https://muse.ai', '#22d3ee'),
        make('muse', 'Muse — Account 2', 'https://muse.ai', '#38bdf8'),
        make('gemini', 'Gemini — Account 1', 'https://gemini.google.com/app', '#818cf8'),
        make('gemini', 'Gemini — Account 2', 'https://gemini.google.com/app', '#a78bfa')
      ]
    };
  }
  if (moduleId === 'omnichat') {
    return {
      layout: 2,
      accounts: [
        make('telegram', 'Telegram — Account 1', 'https://web.telegram.org/a/', '#2481cc'),
        make('whatsapp', 'WhatsApp — Account 1', 'https://web.whatsapp.com/', '#25d366')
      ]
    };
  }
  return {
    layout: 2,
    accounts: [
      make('facebook', 'Facebook — Account 1', 'https://www.facebook.com/', '#2f80ed'),
      make('messenger', 'Messenger — Account 1', 'https://www.facebook.com/messages/', '#9333ea')
    ]
  };
}

let state;
try { state = JSON.parse(localStorage.getItem(STORAGE_KEY)) || null; } catch { state = null; }
if (!state || typeof state !== 'object') {
  state = { activeModule: 'omniai', modules: {}, agents: [] };
}
if (!state.modules) state.modules = {};
if (!Array.isArray(state.agents)) state.agents = [];

function ensureModuleState(moduleId) {
  let entry = state.modules[moduleId];
  if (!entry || !Array.isArray(entry.accounts)) {
    const defaults = defaultAccounts(moduleId);
    entry = {
      accounts: defaults.accounts,
      layout: defaults.layout,
      slots: defaults.accounts.map((a) => a.id),
      activeSlot: 0
    };
    state.modules[moduleId] = entry;
  }
  if (!Array.isArray(entry.slots)) entry.slots = [null, null, null, null];
  while (entry.slots.length < 4) entry.slots.push(null);
  if (![1, 2, 4].includes(entry.layout)) entry.layout = 2;
  if (!Number.isInteger(entry.activeSlot) || entry.activeSlot >= entry.layout) entry.activeSlot = 0;
  return entry;
}
const save = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
const moduleById = (id) => modules.find((m) => m.id === id);
const activeModule = () => moduleById(state.activeModule) || modules[0];
const moduleState = (id) => ensureModuleState(id || state.activeModule);
const accountById = (moduleId, id) => moduleState(moduleId).accounts.find((a) => a.id === id);
const serviceOf = (module, serviceId) => module.services.find((s) => s.id === serviceId) || null;
const partitionOf = (moduleId, account) => `persist:omnibus-${moduleId}-${account.id}`;

/* Guest identity (clean Chrome UA + client hints) and the passkey guard
   are owned by the core main process; the renderer only asks it to
   prepare the account session before the panel navigates. */
const webviews = new Map(); // `${moduleId}:${accountId}` -> <webview>
const loaded = new Set();
const unread = new Map();

function serviceIcon(module, serviceId, className) {
  const service = serviceOf(module, serviceId);
  if (service && service.iconDataUrl) {
    const img = document.createElement('img');
    img.className = className;
    img.src = service.iconDataUrl;
    img.alt = service.name;
    img.draggable = false;
    return img;
  }
  const span = document.createElement('span');
  span.className = `${className} icon-fallback`;
  span.textContent = service && service.glyph ? service.glyph : '🌐';
  if (service) span.style.color = service.color;
  return span;
}

function getWebview(moduleId, account) {
  const key = `${moduleId}:${account.id}`;
  let viewEl = webviews.get(key);
  if (viewEl) return viewEl;
  viewEl = document.createElement('webview');
  viewEl.setAttribute('partition', partitionOf(moduleId, account));
  viewEl.setAttribute('allowpopups', '');
  // Prepare the session (identity, hints, passkey guard) BEFORE the first
  // navigation, so even the initial request is already clean.
  const initialUrl = account.url;
  window.omnibus.prepareSession(partitionOf(moduleId, account))
    .catch(() => {})
    .finally(() => {
      if (webviews.get(key) === viewEl && !viewEl.src) viewEl.src = initialUrl;
    });
  viewEl.addEventListener('dom-ready', () => {
    loaded.add(key);
    renderSidebar();
    updateSlotHeads();
    registerPanels();
  });
  viewEl.addEventListener('did-navigate', updateSlotHeads);
  viewEl.addEventListener('did-navigate-in-page', updateSlotHeads);
  viewEl.addEventListener('page-title-updated', (event) => {
    const match = /\((\d+)\)/.exec(event.title || '');
    const count = match ? Number(match[1]) : 0;
    if (unread.get(key) !== count) {
      unread.set(key, count);
      renderSidebar();
    }
  });
  webviews.set(key, viewEl);
  return viewEl;
}

function moduleIcon(module, className) {
  if (module.iconDataUrl) {
    const img = document.createElement('img');
    img.className = className;
    img.src = module.iconDataUrl;
    img.alt = module.name;
    img.draggable = false;
    return img;
  }
  const glyph = document.createElement('span');
  glyph.className = 'rail-glyph';
  glyph.textContent = module.glyph;
  glyph.style.color = module.accent;
  return glyph;
}

/* ---------- Rail ---------- */
function renderRail() {
  const list = $('rail-modules-list');
  list.innerHTML = '';
  for (const module of modules) {
    const btn = document.createElement('button');
    btn.className = 'rail-button' + (view === 'workspace' && state.activeModule === module.id ? ' active' : '');
    btn.style.setProperty('--rail-accent', module.accent);
    btn.title = `${module.name} ${module.version}`;
    btn.innerHTML = '<span class="rail-icon-wrap"></span><span class="rail-label"></span>';
    btn.querySelector('.rail-icon-wrap').appendChild(moduleIcon(module, 'rail-icon'));
    btn.querySelector('.rail-label').textContent = module.railLabel;
    btn.addEventListener('click', () => {
      state.activeModule = module.id;
      view = 'workspace';
      save();
      renderAll();
    });
    list.appendChild(btn);
  }
  $('rail-modules').classList.toggle('active', view === 'modules');
  $('rail-version').textContent = coreInfo.version ? `v${coreInfo.version}` : '';
  $('workspace').style.display = view === 'workspace' ? 'flex' : 'none';
  $('modules-view').hidden = view !== 'modules';
}
$('rail-modules').addEventListener('click', () => { view = 'modules'; renderAll(); });

/* ---------- Sidebar ---------- */
function renderSidebar() {
  const module = activeModule();
  if (!module) return;
  const entry = moduleState(module.id);
  $('module-name').textContent = module.name;
  $('module-name').style.color = module.accent;
  $('module-sub').textContent = `Modulo ${module.version} · ${module.source === 'installed' ? 'aggiornato via GitHub' : 'incluso in Omnibus'}`;
  $('topbar-title').textContent = `${module.name} — pannelli multi-account`;
  $('open-migration').hidden = !module.features.agentMigration;
  $('broadcast').hidden = !module.features.broadcast;
  document.querySelectorAll('.layout-switch button').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.layout) === entry.layout);
  });

  const nav = $('accounts');
  const query = $('search').value.trim().toLowerCase();
  nav.innerHTML = '';
  const visibleIds = new Set(entry.slots.slice(0, entry.layout));
  const groups = module.services.map((s) => ({ id: s.id, name: s.name }));
  const known = new Set(groups.map((g) => g.id));
  for (const account of entry.accounts) {
    if (!known.has(account.service)) {
      groups.push({ id: account.service, name: account.service === 'custom' ? 'Personalizzato' : account.service });
      known.add(account.service);
    }
  }
  for (const group of groups) {
    const accounts = entry.accounts.filter((a) => a.service === group.id &&
      (!query || a.label.toLowerCase().includes(query) || group.name.toLowerCase().includes(query)));
    if (!accounts.length) continue;
    const wrap = document.createElement('div');
    const heading = document.createElement('div');
    heading.className = 'group-title';
    heading.appendChild(serviceIcon(module, group.id, 'group-icon'));
    const headingText = document.createElement('span');
    headingText.textContent = group.name;
    heading.appendChild(headingText);
    wrap.appendChild(heading);
    for (const account of accounts) {
      const item = document.createElement('button');
      item.className = 'account' + (visibleIds.has(account.id) ? ' visible' : '');
      item.innerHTML = `
        <span class="account-icon-wrap"></span>
        <span class="meta"><span class="label"></span><span class="service"></span></span>
        <span class="unread" hidden></span>
        <span class="remove" title="Elimina account e sessione">×</span>`;
      item.querySelector('.label').textContent = account.label;
      item.querySelector('.label').style.color = account.color;
      item.querySelector('.service').textContent = group.name;
      const iconWrap = item.querySelector('.account-icon-wrap');
      iconWrap.replaceChildren(serviceIcon(module, account.service, 'account-icon'));
      iconWrap.style.boxShadow = `0 0 0 2px ${account.color}`;
      iconWrap.classList.toggle('loaded', loaded.has(`${module.id}:${account.id}`));
      const count = unread.get(`${module.id}:${account.id}`) || 0;
      if (module.features.unreadBadges && count > 0) {
        const badge = item.querySelector('.unread');
        badge.hidden = false;
        badge.textContent = count > 99 ? '99+' : String(count);
      }
      item.addEventListener('click', () => openAccount(module.id, account.id));
      item.addEventListener('dblclick', () => openAccountDialog(module.id, account));
      item.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        openColorMenu(module.id, account, event.clientX, event.clientY);
      });
      item.querySelector('.remove').addEventListener('click', (event) => {
        event.stopPropagation();
        removeAccount(module.id, account.id);
      });
      wrap.appendChild(item);
    }
    nav.appendChild(wrap);
  }
  if (!entry.accounts.length) {
    nav.innerHTML = '<p class="hint">Nessun account in questo modulo.<br/>Aggiungine uno qui sotto.</p>';
  }
}

function openAccount(moduleId, accountId) {
  state.activeModule = moduleId;
  view = 'workspace';
  const entry = moduleState(moduleId);
  const existing = entry.slots.indexOf(accountId);
  if (existing >= 0 && existing < entry.layout) {
    entry.activeSlot = existing;
  } else {
    if (existing >= 0) entry.slots[existing] = null;
    entry.slots[entry.activeSlot] = accountId;
  }
  save();
  renderAll();
}

async function removeAccount(moduleId, accountId) {
  const account = accountById(moduleId, accountId);
  if (!account) return;
  if (!confirm(`Eliminare "${account.label}" e la sua sessione salvata?`)) return;
  const entry = moduleState(moduleId);
  entry.accounts = entry.accounts.filter((a) => a.id !== accountId);
  entry.slots = entry.slots.map((slot) => (slot === accountId ? null : slot));
  const key = `${moduleId}:${accountId}`;
  const viewEl = webviews.get(key);
  if (viewEl) viewEl.remove();
  webviews.delete(key);
  loaded.delete(key);
  unread.delete(key);
  await window.omnibus.clearSession(partitionOf(moduleId, account));
  save();
  renderAll();
}

/* ---------- Panel matrix ---------- */
const matrixEl = $('matrix');
const poolEl = $('pool');
const slotEls = [];

function buildSlots() {
  matrixEl.innerHTML = '';
  slotEls.length = 0;
  for (let i = 0; i < 4; i++) {
    const slot = document.createElement('section');
    slot.className = 'slot';
    slot.innerHTML = `
      <div class="slot-head">
        <span class="slot-icon-wrap"></span>
        <span class="title"></span>
        <span class="url"></span>
        <button data-act="back" title="Indietro">←</button>
        <button data-act="forward" title="Avanti">→</button>
        <button data-act="reload" title="Ricarica">↻</button>
        <button data-act="agent" title="Copia prompt di migrazione agente">⧉</button>
        <button data-act="external" title="Apri nel browser">↗</button>
        <button data-act="close" title="Chiudi pannello">×</button>
      </div>
      <div class="slot-body"></div>`;
    slot.addEventListener('mousedown', () => {
      const entry = moduleState();
      if (entry.activeSlot !== i) { entry.activeSlot = i; save(); renderMatrix(); }
    });
    slot.querySelector('.title').addEventListener('contextmenu', (event) => {
      const module = activeModule();
      const account = accountById(module.id, moduleState(module.id).slots[i]);
      if (!account) return;
      event.preventDefault();
      event.stopPropagation();
      openColorMenu(module.id, account, event.clientX, event.clientY);
    });
    slot.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        slotAction(i, btn.dataset.act);
      });
    });
    matrixEl.appendChild(slot);
    slotEls.push(slot);
  }
}

function slotAction(index, action) {
  const module = activeModule();
  const entry = moduleState(module.id);
  if (action === 'close') {
    entry.slots[index] = null;
    save();
    renderAll();
    return;
  }
  const account = accountById(module.id, entry.slots[index]);
  if (!account) return;
  const viewEl = getWebview(module.id, account);
  try {
    if (action === 'back' && viewEl.canGoBack()) viewEl.goBack();
    if (action === 'forward' && viewEl.canGoForward()) viewEl.goForward();
    if (action === 'reload') viewEl.reload();
    if (action === 'external') window.omnibus.openExternal(viewEl.getURL() || account.url);
  } catch { /* guest not ready */ }
  if (action === 'agent') {
    const agent = state.agents.find((a) => a.accountId === account.id);
    if (agent) copyText(migrationPrompt(agent));
  }
}

function updateSlotHeads() {
  const module = activeModule();
  if (!module) return;
  const entry = moduleState(module.id);
  slotEls.forEach((slot, i) => {
    const account = accountById(module.id, entry.slots[i]);
    const title = slot.querySelector('.title');
    const url = slot.querySelector('.url');
    const iconWrap = slot.querySelector('.slot-icon-wrap');
    const agentBtn = slot.querySelector('[data-act="agent"]');
    if (!account) {
      title.textContent = 'Pannello vuoto';
      title.style.color = '';
      url.textContent = '';
      iconWrap.replaceChildren();
      iconWrap.style.boxShadow = 'none';
      agentBtn.style.display = 'none';
      return;
    }
    agentBtn.style.display = state.agents.some((a) => a.accountId === account.id) ? '' : 'none';
    title.textContent = account.label;
    title.style.color = account.color;
    iconWrap.replaceChildren(serviceIcon(module, account.service, 'slot-icon'));
    iconWrap.style.boxShadow = `0 0 0 2px ${account.color}`;
    const viewEl = webviews.get(`${module.id}:${account.id}`);
    try { url.textContent = viewEl ? viewEl.getURL() : account.url; }
    catch { url.textContent = account.url; }
  });
}

function renderMatrix() {
  const module = activeModule();
  if (!module) return;
  const entry = moduleState(module.id);
  matrixEl.className = `layout-${entry.layout}`;
  const inUse = new Set();
  slotEls.forEach((slot, i) => {
    slot.classList.toggle('hidden-slot', i >= entry.layout);
    slot.classList.toggle('active', i === entry.activeSlot);
    const body = slot.querySelector('.slot-body');
    const account = accountById(module.id, entry.slots[i]);
    if (account && i < entry.layout) {
      const key = `${module.id}:${account.id}`;
      inUse.add(key);
      const viewEl = getWebview(module.id, account);
      if (viewEl.parentElement !== body) body.replaceChildren(viewEl);
    } else if (!account) {
      body.innerHTML = '<div class="empty-slot">Seleziona un account dalla barra laterale<br/>per aprirlo in questo pannello.</div>';
    }
  });
  // Park off-screen webviews (other modules included) so sessions stay
  // alive and cross-module send-selection keeps working.
  webviews.forEach((viewEl, key) => {
    if (!inUse.has(key) && viewEl.parentElement !== poolEl) poolEl.appendChild(viewEl);
  });
  updateSlotHeads();
  registerPanels();
}

function registerPanels() {
  const panels = [];
  for (const module of modules) {
    const entry = moduleState(module.id);
    entry.slots.slice(0, entry.layout).forEach((id, slot) => {
      const account = id && accountById(module.id, id);
      const viewEl = account && webviews.get(`${module.id}:${account.id}`);
      if (!account || !viewEl) return;
      try {
        panels.push({
          webContentsId: viewEl.getWebContentsId(),
          label: account.label,
          moduleId: module.id,
          moduleName: module.name,
          slot
        });
      } catch { /* webview not ready yet */ }
    });
  }
  window.omnibus.registerPanels(panels);
}

document.querySelectorAll('.layout-switch button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const entry = moduleState();
    entry.layout = Number(btn.dataset.layout);
    if (entry.activeSlot >= entry.layout) entry.activeSlot = 0;
    save();
    renderAll();
  });
});
$('search').addEventListener('input', renderSidebar);

/* ---------- Account colour / edit menu ---------- */
const COLOR_PALETTE = [
  '#22d3ee', '#38bdf8', '#818cf8', '#a78bfa', '#e879f9', '#f472b6',
  '#fb7185', '#f87171', '#fb923c', '#facc15', '#a3e635', '#34d399',
  '#2dd4bf', '#e2e8f0', '#94a3b8', '#ffffff'
];
let colorMenuEl = null;
function closeColorMenu() { if (colorMenuEl) colorMenuEl.remove(); colorMenuEl = null; }

function openColorMenu(moduleId, account, x, y) {
  closeColorMenu();
  const menu = document.createElement('div');
  menu.className = 'color-menu';
  const heading = document.createElement('div');
  heading.className = 'color-menu-title';
  heading.textContent = `Colore — ${account.label}`;
  menu.appendChild(heading);
  const grid = document.createElement('div');
  grid.className = 'color-grid';
  for (const color of COLOR_PALETTE) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'color-swatch' + (account.color === color ? ' selected' : '');
    swatch.style.background = color;
    swatch.title = color;
    swatch.addEventListener('click', () => {
      account.color = color;
      save();
      closeColorMenu();
      renderAll();
    });
    grid.appendChild(swatch);
  }
  menu.appendChild(grid);
  const custom = document.createElement('label');
  custom.className = 'color-custom';
  custom.textContent = 'Personalizzato ';
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.value = account.color;
  picker.addEventListener('input', () => { account.color = picker.value; save(); renderAll(); });
  custom.appendChild(picker);
  menu.appendChild(custom);
  const actions = document.createElement('div');
  actions.className = 'color-menu-actions';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.textContent = 'Rinomina / modifica';
  edit.addEventListener('click', () => { closeColorMenu(); openAccountDialog(moduleId, account); });
  actions.appendChild(edit);
  const agent = state.agents.find((a) => a.accountId === account.id);
  if (agent) {
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copia prompt agente';
    copy.addEventListener('click', () => { closeColorMenu(); copyText(migrationPrompt(agent)); });
    actions.appendChild(copy);
  }
  menu.appendChild(actions);
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  colorMenuEl = menu;
}
document.addEventListener('mousedown', (event) => {
  if (colorMenuEl && !colorMenuEl.contains(event.target)) closeColorMenu();
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeColorMenu(); });

/* ---------- Add / edit account dialog ---------- */
const accountDialog = $('account-dialog');
let editing = null; // { moduleId, accountId } | null

function openAccountDialog(moduleId, account) {
  const module = moduleById(moduleId);
  const select = $('field-service');
  select.innerHTML = '';
  for (const service of module.services) {
    const option = document.createElement('option');
    option.value = service.id;
    option.textContent = service.name;
    select.appendChild(option);
  }
  if (module.features.customService) {
    const option = document.createElement('option');
    option.value = 'custom';
    option.textContent = 'Personalizzato';
    select.appendChild(option);
  }
  editing = account ? { moduleId, accountId: account.id } : null;
  accountDialog.querySelector('h2').textContent = account ? 'Modifica account' : 'Aggiungi account';
  if (account) {
    select.value = account.service;
    $('field-label').value = account.label;
    $('field-url').value = account.url;
    $('field-color').value = account.color;
  } else {
    syncServiceFields(module);
  }
  accountDialog.showModal();
}

function syncServiceFields(module) {
  const select = $('field-service');
  const service = serviceOf(module, select.value);
  $('field-url').value = service ? service.url : '';
  $('field-color').value = service ? service.color : '#94a3b8';
  const count = moduleState(module.id).accounts.filter((a) => a.service === select.value).length + 1;
  $('field-label').value = service ? `${service.name} — Account ${count}` : '';
}
$('field-service').addEventListener('change', () => {
  if (!editing) syncServiceFields(activeModule());
});
$('add-account').addEventListener('click', () => openAccountDialog(state.activeModule, null));

$('account-form').addEventListener('submit', (event) => {
  if (event.submitter && event.submitter.value !== 'save') return;
  const moduleId = editing ? editing.moduleId : state.activeModule;
  const entry = moduleState(moduleId);
  const label = $('field-label').value.trim();
  const url = $('field-url').value.trim();
  if (!label || !/^https:\/\//i.test(url)) {
    event.preventDefault();
    alert('Servono un nome e un URL https valido.');
    return;
  }
  if (editing) {
    const account = accountById(moduleId, editing.accountId);
    if (account) {
      const urlChanged = account.url !== url;
      account.label = label;
      account.url = url;
      account.color = $('field-color').value;
      account.service = $('field-service').value;
      if (urlChanged) {
        const viewEl = webviews.get(`${moduleId}:${account.id}`);
        if (viewEl) viewEl.src = url;
      }
    }
  } else {
    const account = {
      id: uid(),
      service: $('field-service').value,
      label,
      url,
      color: $('field-color').value
    };
    entry.accounts.push(account);
    entry.slots[entry.activeSlot] = account.id;
  }
  editing = null;
  save();
  renderAll();
});

/* ---------- Broadcast (OmniAi) ---------- */
$('broadcast-button').addEventListener('click', () => {
  const module = activeModule();
  const entry = moduleState(module.id);
  const text = $('broadcast-text').value;
  if (!text.trim()) return;
  const sendEnter = $('broadcast-send').checked;
  entry.slots.slice(0, entry.layout).forEach((id) => {
    const account = id && accountById(module.id, id);
    const viewEl = account && webviews.get(`${module.id}:${account.id}`);
    if (!viewEl) return;
    try {
      viewEl.focus();
      viewEl.insertText(text);
      if (sendEnter) {
        setTimeout(() => {
          try {
            viewEl.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
            viewEl.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
          } catch { /* guest gone */ }
        }, 250);
      }
    } catch { /* guest not ready */ }
  });
});

/* ---------- Agent migration (OmniAi) ---------- */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}
function migrationPrompt(agent) {
  const lines = [
    `Sei ${agent.name}. Da ora assumi questa identità e segui queste istruzioni in ogni risposta, finché non ti dico il contrario.`,
    '',
    '## Istruzioni e personalità',
    agent.instructions || '(nessuna istruzione fornita)'
  ];
  if (agent.memory) lines.push('', '## Memoria e contesto da ricordare', agent.memory);
  lines.push('', '## Conferma',
    'Rispondi con un breve riepilogo: chi sei, come ti comporterai e cosa hai memorizzato. Poi resta in attesa del mio primo compito.');
  return lines.join('\n');
}
const migrationDialog = $('migration-dialog');
function migrationStatus(message) { $('migration-status').textContent = message; }
function readAgentForm() {
  return {
    name: $('agent-name').value.trim(),
    service: $('agent-service').value,
    instructions: $('agent-instructions').value.trim(),
    memory: $('agent-memory').value.trim()
  };
}
function renderAgentList() {
  const list = $('agent-list');
  list.innerHTML = '';
  if (!state.agents.length) return;
  const heading = document.createElement('h3');
  heading.textContent = 'Agenti migrati';
  list.appendChild(heading);
  const module = moduleById('omniai');
  for (const agent of state.agents) {
    const row = document.createElement('div');
    row.className = 'agent-row';
    row.innerHTML = '<span class="grow"></span><button type="button">Copia prompt</button><button type="button">Apri pannello</button>';
    const service = module && serviceOf(module, agent.service);
    row.querySelector('.grow').textContent = `${agent.name} — ${service ? service.name : agent.service}`;
    row.children[1].addEventListener('click', async () => {
      migrationStatus(await copyText(migrationPrompt(agent))
        ? `Prompt di ${agent.name} copiato: incollalo nella chat del pannello (tasto destro → Incolla).`
        : 'Copia non riuscita.');
    });
    row.children[2].addEventListener('click', () => {
      migrationDialog.close();
      if (agent.accountId) openAccount('omniai', agent.accountId);
    });
    list.appendChild(row);
  }
}
$('open-migration').addEventListener('click', () => {
  const module = moduleById('omniai');
  const select = $('agent-service');
  select.innerHTML = '';
  for (const service of module.services) {
    const option = document.createElement('option');
    option.value = service.id;
    option.textContent = service.name;
    select.appendChild(option);
  }
  renderAgentList();
  migrationDialog.showModal();
});
$('migration-close').addEventListener('click', () => migrationDialog.close());
$('agent-copy-prompt').addEventListener('click', async () => {
  const agent = readAgentForm();
  if (!agent.name || !agent.instructions) { migrationStatus('Servono almeno nome agente e istruzioni.'); return; }
  migrationStatus(await copyText(migrationPrompt(agent))
    ? 'Prompt di migrazione copiato: incollalo nella chat di destinazione (tasto destro → Incolla).'
    : 'Copia non riuscita.');
});
$('agent-create').addEventListener('click', async () => {
  const form = readAgentForm();
  if (!form.name || !form.instructions) { migrationStatus('Servono almeno nome agente e istruzioni.'); return; }
  const module = moduleById('omniai');
  const service = serviceOf(module, form.service);
  const entry = moduleState('omniai');
  const account = { id: uid(), service: form.service, label: form.name, url: service.url, color: service.color };
  entry.accounts.push(account);
  entry.slots[entry.activeSlot] = account.id;
  state.agents.push({ id: uid(), accountId: account.id, ...form });
  save();
  renderAll();
  renderAgentList();
  const copied = await copyText(migrationPrompt(form));
  migrationStatus(`Pannello "${form.name}" creato su ${service.name}. ` + (copied
    ? 'Prompt copiato: fai login nel pannello, poi tasto destro → Incolla nella chat e invia.'
    : 'Fai login nel pannello e copia il prompt dal pulsante ⧉ nella testata.'));
});
$('agent-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const text = await file.text();
  let parsed = null;
  if (file.name.toLowerCase().endsWith('.json')) {
    try { parsed = JSON.parse(text); } catch { parsed = null; }
  }
  if (parsed && typeof parsed === 'object') {
    const data = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    $('agent-name').value = data.name || file.name.replace(/\.[^.]+$/, '');
    const instructions = [data.description, data.personality, data.system_prompt, data.instructions, data.scenario]
      .filter(Boolean).join('\n\n');
    $('agent-instructions').value = instructions || text;
    $('agent-memory').value = data.memory || data.first_mes || '';
  } else {
    $('agent-name').value = file.name.replace(/\.[^.]+$/, '');
    $('agent-instructions').value = text.trim();
  }
  migrationStatus(`Scheda importata da ${file.name}: controlla i campi, poi crea il pannello.`);
  event.target.value = '';
});
$('workspace-export').addEventListener('click', () => {
  const payload = {
    app: 'Omnibus', format: 1, exportedAt: new Date().toISOString(),
    activeModule: state.activeModule, modules: state.modules, agents: state.agents
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'omnibus-workspace.json';
  link.click();
  URL.revokeObjectURL(link.href);
  migrationStatus('Workspace esportato: account, layout e agenti di tutti i moduli. Le sessioni restano su questo PC.');
});
$('workspace-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data.modules !== 'object') throw new Error('formato non valido');
    if (!confirm('Importare il workspace? Gli account attuali verranno sostituiti (le sessioni esistenti non vengono toccate, ma servirà login per i nuovi account).')) return;
    const idMap = new Map();
    for (const module of modules) {
      const incoming = data.modules[module.id];
      if (!incoming || !Array.isArray(incoming.accounts)) continue;
      const entry = ensureModuleState(module.id);
      entry.accounts = incoming.accounts
        .filter((a) => a && typeof a.label === 'string' && /^https:\/\//i.test(a.url || ''))
        .map((a) => {
          const id = uid();
          idMap.set(a.id, id);
          return {
            id,
            service: typeof a.service === 'string' ? a.service : 'custom',
            label: a.label.slice(0, 60),
            url: a.url,
            color: /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#94a3b8'
          };
        });
      entry.layout = [1, 2, 4].includes(incoming.layout) ? incoming.layout : 2;
      entry.slots = (Array.isArray(incoming.slots) ? incoming.slots : []).slice(0, 4)
        .map((id) => idMap.get(id) || null);
      while (entry.slots.length < 4) entry.slots.push(null);
      entry.activeSlot = 0;
    }
    state.agents = (Array.isArray(data.agents) ? data.agents : []).map((agent) => ({
      ...agent, id: uid(), accountId: idMap.get(agent.accountId) || null
    }));
    save();
    renderAll();
    renderAgentList();
    migrationStatus('Workspace importato. Fai login una volta per account: le sessioni resteranno salvate.');
  } catch { migrationStatus('File workspace non valido.'); }
  event.target.value = '';
});

/* ---------- Modules view ---------- */
function renderModulesView() {
  const cards = $('module-cards');
  cards.innerHTML = '';
  for (const module of modules) {
    const card = document.createElement('div');
    card.className = 'module-card';
    const sourceLabel = module.source === 'installed'
      ? `aggiornato via GitHub (incluso: ${module.bundledVersion})`
      : 'incluso nell\'installer';
    card.innerHTML = `
      <h2><span class="module-icon-wrap"></span><span class="module-title"></span></h2>
      <div class="version"></div>
      <p class="desc"></p>
      <div class="module-status"></div>
      <div class="module-actions">
        <button data-act="check">Controlla aggiornamento</button>
        <button data-act="rollback" hidden>Ripristina versione precedente</button>
      </div>`;
    card.querySelector('.module-icon-wrap').appendChild(moduleIcon(module, 'module-icon'));
    card.querySelector('.module-title').textContent = module.name;
    card.querySelector('.version').textContent =
      `Versione ${module.version} · ${sourceLabel} · repo ${module.repo} · ${module.services.length} servizi`;
    card.querySelector('.desc').textContent = module.description;
    const statusEl = card.querySelector('.module-status');
    statusEl.className = `module-status ${module.status.state}`;
    statusEl.textContent = module.status.message;
    const rollbackBtn = card.querySelector('[data-act="rollback"]');
    rollbackBtn.hidden = !(module.source === 'installed');
    rollbackBtn.textContent = module.previousVersion
      ? `Ripristina versione ${module.previousVersion}`
      : `Ripristina versione inclusa ${module.bundledVersion}`;
    card.querySelector('[data-act="check"]').addEventListener('click', async (event) => {
      event.target.disabled = true;
      statusEl.className = 'module-status';
      statusEl.textContent = 'Controllo aggiornamento modulo…';
      await window.omnibus.checkModuleUpdates(module.id);
      event.target.disabled = false;
    });
    rollbackBtn.addEventListener('click', async () => {
      if (confirm(`Ripristinare la versione precedente di ${module.name}? Le sessioni non vengono toccate.`)) {
        await window.omnibus.rollbackModule(module.id);
      }
    });
    cards.appendChild(card);
  }
  $('core-status').textContent = `Omnibus ${coreInfo.version} — ${coreInfo.coreUpdateStatus}`;
  $('auto-module-updates').checked = coreInfo.settings.autoModuleUpdates !== false;
}
$('check-all-modules').addEventListener('click', async (event) => {
  event.target.disabled = true;
  await window.omnibus.checkModuleUpdates(null);
  event.target.disabled = false;
});
$('check-core').addEventListener('click', () => window.omnibus.checkCoreUpdates());
$('auto-module-updates').addEventListener('change', async (event) => {
  coreInfo.settings = await window.omnibus.setSettings({ autoModuleUpdates: event.target.checked });
});

/* ---------- Downloads toast ---------- */
let downloadToast = null;
let downloadToastTimer = null;
function showDownloadToast(message, filePath) {
  if (!downloadToast) {
    downloadToast = document.createElement('div');
    downloadToast.className = 'download-toast';
    document.body.appendChild(downloadToast);
  }
  downloadToast.innerHTML = '';
  const text = document.createElement('span');
  text.textContent = message;
  downloadToast.appendChild(text);
  if (filePath) {
    const show = document.createElement('button');
    show.type = 'button';
    show.textContent = 'Mostra nella cartella';
    show.addEventListener('click', () => window.omnibus.showDownload(filePath));
    downloadToast.appendChild(show);
  }
  const open = document.createElement('button');
  open.type = 'button';
  open.textContent = 'Apri Download';
  open.addEventListener('click', () => window.omnibus.openDownloads());
  downloadToast.appendChild(open);
  downloadToast.classList.add('visible');
  clearTimeout(downloadToastTimer);
  downloadToastTimer = setTimeout(() => downloadToast.classList.remove('visible'), 8000);
}
window.omnibus.onDownloadStatus(({ state: dlState, filename, path: filePath }) => {
  if (dlState === 'started') showDownloadToast(`Download in corso: ${filename}`);
  else if (dlState === 'completed') showDownloadToast(`Scaricato in Download: ${filename}`, filePath);
  else if (dlState === 'cancelled') showDownloadToast(`Download annullato: ${filename}`);
  else showDownloadToast(`Download non riuscito: ${filename}`);
});

/* ---------- Core events ---------- */
window.omnibus.onCoreUpdateStatus((message) => {
  coreInfo.coreUpdateStatus = message;
  if (view === 'modules') renderModulesView();
});
window.omnibus.onModulesChanged((updated) => {
  modules = updated;
  for (const module of modules) ensureModuleState(module.id);
  renderAll();
});
window.omnibus.onActivatePanel(({ moduleId, slot }) => {
  if (!moduleById(moduleId)) return;
  state.activeModule = moduleId;
  view = 'workspace';
  const entry = moduleState(moduleId);
  if (slot < entry.layout) entry.activeSlot = slot;
  save();
  renderAll();
});

function renderAll() {
  renderRail();
  renderSidebar();
  renderMatrix();
  if (view === 'modules') renderModulesView();
}

(async function init() {
  coreInfo = await window.omnibus.getInfo();
  modules = await window.omnibus.listModules();
  for (const module of modules) ensureModuleState(module.id);
  if (!moduleById(state.activeModule)) state.activeModule = modules[0].id;
  save();
  buildSlots();
  renderAll();
})();
