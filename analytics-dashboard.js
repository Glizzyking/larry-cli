#!/usr/bin/env node
/**
 * analytics-dashboard — TikTok analytics web UI
 *
 * Usage: node analytics-dashboard.js
 * Opens: http://localhost:3002
 *
 * Reads per-account data from ~/.larry-cli/accounts/<name>/analytics.json
 * "Refresh" button runs `node analytics.js fetch` and streams output live.
 */

"use strict";

const http   = require("http");
const fs     = require("fs");
const path   = require("path");
const os     = require("os");
const { spawn } = require("child_process");

const CONFIG_DIR   = path.join(os.homedir(), ".larry-cli");
const CONFIG_FILE  = path.join(CONFIG_DIR,  "config.json");
const ACCOUNTS_DIR = path.join(CONFIG_DIR,  "accounts");
const ANALYTICS_JS = path.join(__dirname,   "analytics.js");
const PORT         = 3002;

// ─── Data helpers ─────────────────────────────────────────────────────────────
function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return {};
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); } catch { return {}; }
}

function listAccounts() {
  if (!fs.existsSync(ACCOUNTS_DIR)) return [];
  return fs.readdirSync(ACCOUNTS_DIR)
    .filter(d => fs.statSync(path.join(ACCOUNTS_DIR, d)).isDirectory());
}

function loadAnalytics(name) {
  const f = path.join(ACCOUNTS_DIR, name, "analytics.json");
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
}

function loadAccountProfile(name) {
  const f = path.join(ACCOUNTS_DIR, name, "profile.json");
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
}

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(body);
}

function sseHeaders(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });
}

function sseWrite(res, data) {
  try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch {}
}

// ─── HTML ─────────────────────────────────────────────────────────────────────
const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>analytics — larry</title>
<style>
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
:root {
  --bg:      #0a0a0f;
  --card:    #111118;
  --sidebar: #1a1a24;
  --border:  rgba(255,255,255,0.08);
  --primary: #7c3aed;
  --ph:      #6d28d9;
  --success: #10b981;
  --error:   #ef4444;
  --warning: #f59e0b;
  --cyan:    #06b6d4;
  --pink:    #ec4899;
  --muted:   rgba(255,255,255,0.4);
  --text:    rgba(255,255,255,0.9);
  --radius:  12px;
  --sw:      230px;
}
html, body { height: 100%; background: var(--bg); color: var(--text); font-family: system-ui,-apple-system,sans-serif; font-size: 14px; }
#app { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }

/* topbar */
#topbar {
  display: flex; align-items: center; gap: 14px;
  padding: 0 24px; height: 56px;
  background: var(--card); border-bottom: 1px solid var(--border);
  flex-shrink: 0; z-index: 10;
}
#logo { font-size: 18px; font-weight: 700; color: var(--primary); letter-spacing: -.5px; }
#logo span { color: var(--text); }
.spacer { flex: 1; }
.top-btn {
  display: flex; align-items: center; gap: 6px; padding: 6px 14px;
  border: 1px solid var(--border); border-radius: 8px; cursor: pointer;
  background: var(--sidebar); color: var(--text); font-size: 13px; font-weight: 500;
  transition: border-color .15s, background .15s;
}
.top-btn:hover { border-color: var(--primary); background: rgba(124,58,237,0.1); }
.top-btn.primary { background: var(--primary); border-color: var(--primary); }
.top-btn.primary:hover { background: var(--ph); }
#refresh-status { font-size: 12px; color: var(--muted); }

/* body */
#body { display: flex; flex: 1; overflow: hidden; }

/* sidebar */
#sidebar {
  width: var(--sw); background: var(--sidebar);
  border-right: 1px solid var(--border); flex-shrink: 0;
  display: flex; flex-direction: column; overflow-y: auto;
}
.sidebar-label {
  font-size: 11px; font-weight: 600; text-transform: uppercase;
  letter-spacing: .08em; color: var(--muted); padding: 16px 20px 8px;
}
.acc-item {
  display: flex; flex-direction: column; gap: 2px;
  padding: 10px 20px; cursor: pointer; border-radius: 8px;
  margin: 2px 8px; transition: background .15s, color .15s;
}
.acc-item:hover { background: rgba(255,255,255,0.05); }
.acc-item.active { background: rgba(124,58,237,0.15); }
.acc-name { font-weight: 600; font-size: 13px; color: var(--text); }
.acc-item.active .acc-name { color: var(--primary); }
.acc-meta { font-size: 11px; color: var(--muted); }
.acc-niche { font-size: 10px; color: rgba(124,58,237,0.8); margin-top: 2px; }
.acc-connect-btn {
  display: inline-flex; align-items: center; gap: 4px;
  margin-top: 6px; padding: 4px 10px; border-radius: 6px;
  font-size: 11px; font-weight: 600; cursor: pointer;
  background: rgba(124,58,237,0.15); border: 1px solid rgba(124,58,237,0.4);
  color: var(--primary); transition: background .15s; width: 100%;
  justify-content: center;
}
.acc-connect-btn:hover { background: rgba(124,58,237,0.25); }
.sidebar-divider { height: 1px; background: var(--border); margin: 8px 16px; }
.view-item {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 20px; cursor: pointer; border-radius: 8px;
  margin: 2px 8px; color: var(--muted); font-weight: 500; font-size: 13px;
  transition: background .15s, color .15s;
}
.view-item:hover { background: rgba(255,255,255,0.05); color: var(--text); }
.view-item.active { background: rgba(124,58,237,0.15); color: var(--primary); }

/* main */
#main { flex: 1; overflow-y: auto; padding: 24px; }
.section { display: none; animation: fadeIn .25s ease; }
.section.active { display: block; }
@keyframes fadeIn { from { opacity:0; transform:translateY(6px); } to { opacity:1; transform:none; } }

/* page title */
.pg-title { font-size: 20px; font-weight: 700; margin-bottom: 4px; }
.pg-sub { font-size: 13px; color: var(--muted); margin-bottom: 24px; }

/* stat cards */
.stats-row { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 24px; }
.stat-card {
  background: var(--card); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 16px 20px; flex: 1; min-width: 120px;
}
.stat-card .sv { font-size: 26px; font-weight: 700; }
.stat-card .sl { font-size: 11px; color: var(--muted); margin-top: 4px; text-transform: uppercase; letter-spacing: .05em; }
.stat-card .sd { font-size: 11px; margin-top: 6px; }
.sd.up   { color: var(--success); }
.sd.down { color: var(--error); }

/* card */
.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 20px; margin-bottom: 20px; }
.card-hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.card-title { font-size: 15px; font-weight: 600; }
.card-action { font-size: 12px; color: var(--cyan); cursor: pointer; }
.card-action:hover { text-decoration: underline; }

/* table */
.tbl-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; padding: 8px 12px; font-size: 11px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .05em; border-bottom: 1px solid var(--border); white-space: nowrap; cursor: pointer; user-select: none; }
th:hover { color: var(--text); }
th.sorted { color: var(--primary); }
td { padding: 10px 12px; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 13px; vertical-align: middle; }
tr:hover td { background: rgba(255,255,255,0.02); }
.views-high { color: var(--success); font-weight: 600; }
.views-mid  { color: var(--warning); }
.larry-badge {
  display: inline-flex; align-items: center; gap: 3px;
  background: rgba(124,58,237,0.2); color: var(--primary);
  border: 1px solid rgba(124,58,237,0.4); border-radius: 4px;
  font-size: 10px; font-weight: 700; padding: 1px 5px; margin-left: 5px;
}
.video-title { max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.video-link { color: var(--cyan); text-decoration: none; font-size: 12px; }
.video-link:hover { text-decoration: underline; }

/* chart */
.chart-wrap { position: relative; height: 180px; margin-bottom: 4px; }
canvas { width: 100% !important; }
.chart-legend { display: flex; gap: 16px; margin-top: 8px; }
.chart-legend-item { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
.legend-dot { width: 8px; height: 8px; border-radius: 50%; }

/* top videos */
.top-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
.top-card {
  background: rgba(255,255,255,0.03); border: 1px solid var(--border);
  border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 8px;
  transition: border-color .15s;
}
.top-card:hover { border-color: rgba(124,58,237,0.4); }
.top-rank { font-size: 11px; color: var(--muted); font-weight: 600; }
.top-views { font-size: 22px; font-weight: 700; color: var(--primary); }
.top-title { font-size: 12px; color: var(--muted); line-height: 1.4; }
.top-stats { display: flex; gap: 8px; font-size: 11px; color: var(--muted); flex-wrap: wrap; }
.top-stats span { display: flex; align-items: center; gap: 3px; }

/* compare table */
.compare-best { color: var(--success); font-weight: 600; }

/* log panel */
#log-panel {
  position: fixed; bottom: 0; left: 0; right: 0;
  background: #080810; border-top: 1px solid var(--border);
  height: 200px; font-family: monospace; font-size: 12px;
  display: none; flex-direction: column; z-index: 100;
}
#log-panel.open { display: flex; }
#log-hdr { display: flex; align-items: center; gap: 10px; padding: 6px 16px; border-bottom: 1px solid var(--border); background: var(--card); }
#log-hdr span { font-size: 12px; font-weight: 600; }
#log-close { margin-left: auto; cursor: pointer; color: var(--muted); font-size: 16px; }
#log-close:hover { color: var(--text); }
#log-body { flex: 1; overflow-y: auto; padding: 10px 16px; }
.log-line { color: rgba(255,255,255,0.6); line-height: 1.5; white-space: pre-wrap; word-break: break-all; }
.log-line.ok   { color: var(--success); }
.log-line.err  { color: var(--error); }
.log-line.info { color: var(--cyan); }

/* empty state */
.empty { text-align: center; padding: 60px 20px; color: var(--muted); }
.empty h3 { font-size: 16px; margin-bottom: 8px; color: var(--text); }
.empty p  { font-size: 13px; line-height: 1.6; }
.empty code { background: var(--sidebar); padding: 2px 6px; border-radius: 4px; color: var(--cyan); }

/* no-data */
.no-data { color: var(--muted); font-size: 13px; padding: 20px 0; text-align: center; }

/* pill sort selector */
.sort-pills { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
.sort-pill {
  padding: 4px 10px; border-radius: 20px; font-size: 12px; cursor: pointer;
  border: 1px solid var(--border); color: var(--muted); transition: all .15s;
}
.sort-pill:hover { color: var(--text); border-color: rgba(255,255,255,0.2); }
.sort-pill.active { background: rgba(124,58,237,0.2); border-color: var(--primary); color: var(--primary); }

/* scrollbar */
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 3px; }
::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.2); }
</style>
</head>
<body>
<div id="app">

  <!-- Topbar -->
  <div id="topbar">
    <div id="logo">larry<span> analytics</span></div>
    <span id="refresh-status"></span>
    <div class="spacer"></div>
    <button class="top-btn" onclick="exportCSV()">⬇ Export CSV</button>
    <button class="top-btn primary" onclick="startRefresh()">↻ Refresh</button>
  </div>

  <div id="body">

    <!-- Sidebar -->
    <div id="sidebar">
      <div class="sidebar-label">Accounts</div>
      <div id="acc-list"></div>
      <div class="sidebar-divider"></div>
      <div class="sidebar-label">Views</div>
      <div class="view-item active" id="view-overview"  onclick="setView('overview')">📊 Overview</div>
      <div class="view-item"        id="view-videos"    onclick="setView('videos')">🎬 All Videos</div>
      <div class="view-item"        id="view-top"       onclick="setView('top')">🔥 Top Videos</div>
      <div class="view-item"        id="view-growth"    onclick="setView('growth')">📈 Growth</div>
      <div class="view-item"        id="view-compare"   onclick="setView('compare')">⚖ Compare</div>
    </div>

    <!-- Main -->
    <div id="main">

      <!-- Overview -->
      <div class="section active" id="sec-overview">
        <div class="pg-title" id="ov-title">Overview</div>
        <div class="pg-sub"   id="ov-sub"></div>
        <div class="stats-row" id="ov-stats"></div>
        <div class="card">
          <div class="card-hdr">
            <span class="card-title">Views over time</span>
            <span class="chart-legend" id="chart-legend"></span>
          </div>
          <div class="chart-wrap"><canvas id="chart-views"></canvas></div>
        </div>
        <div class="card" id="ov-larry-card" style="display:none">
          <div class="card-hdr">
            <span class="card-title">★ larry upload posts</span>
          </div>
          <div class="tbl-wrap"><table id="ov-larry-tbl">
            <thead><tr><th>Title</th><th>Views</th><th>Likes</th><th>ER</th><th>Date</th><th></th></tr></thead>
            <tbody></tbody>
          </table></div>
        </div>
      </div>

      <!-- Videos -->
      <div class="section" id="sec-videos">
        <div class="pg-title">All Videos</div>
        <div class="pg-sub" id="vids-sub"></div>
        <div class="sort-pills" id="sort-pills">
          <div class="sort-pill active" onclick="sortVideos('views',this)">Views</div>
          <div class="sort-pill" onclick="sortVideos('likes',this)">Likes</div>
          <div class="sort-pill" onclick="sortVideos('comments',this)">Comments</div>
          <div class="sort-pill" onclick="sortVideos('shares',this)">Shares</div>
          <div class="sort-pill" onclick="sortVideos('er',this)">Eng. Rate</div>
          <div class="sort-pill" onclick="sortVideos('createTime',this)">Newest</div>
        </div>
        <div class="card" style="padding:0">
          <div class="tbl-wrap">
            <table id="videos-tbl">
              <thead><tr>
                <th>#</th>
                <th>Title</th>
                <th onclick="sortVideos('views',null,'views-th')"   id="views-th">Views</th>
                <th onclick="sortVideos('likes',null,'likes-th')"   id="likes-th">Likes</th>
                <th onclick="sortVideos('comments',null,'cmts-th')" id="cmts-th">Cmts</th>
                <th onclick="sortVideos('shares',null,'shrs-th')"   id="shrs-th">Shrs</th>
                <th onclick="sortVideos('er',null,'er-th')"         id="er-th">ER %</th>
                <th onclick="sortVideos('createTime',null,'date-th')" id="date-th">Date</th>
                <th></th>
              </tr></thead>
              <tbody id="videos-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- Top -->
      <div class="section" id="sec-top">
        <div class="pg-title">Top Videos</div>
        <div class="pg-sub" id="top-sub"></div>
        <div class="top-grid" id="top-grid"></div>
      </div>

      <!-- Growth -->
      <div class="section" id="sec-growth">
        <div class="pg-title">Follower Growth</div>
        <div class="pg-sub" id="growth-sub"></div>
        <div class="card">
          <div class="card-title">Followers over time</div>
          <div class="chart-wrap" style="height:220px"><canvas id="chart-followers"></canvas></div>
        </div>
        <div class="card">
          <div class="card-title">Total views over time</div>
          <div class="chart-wrap" style="height:220px"><canvas id="chart-total-views"></canvas></div>
        </div>
        <div class="card">
          <div class="card-hdr"><span class="card-title">Growth log</span></div>
          <div class="tbl-wrap"><table id="growth-tbl">
            <thead><tr><th>Date</th><th>Followers</th><th>Δ Followers</th><th>Total Views</th><th>Videos</th></tr></thead>
            <tbody id="growth-tbody"></tbody>
          </table></div>
        </div>
      </div>

      <!-- Compare -->
      <div class="section" id="sec-compare">
        <div class="pg-title">Account Comparison</div>
        <div class="pg-sub">All accounts side by side</div>
        <div class="card" style="padding:0">
          <div class="tbl-wrap"><table id="compare-tbl">
            <thead><tr>
              <th>Account</th><th>Followers</th><th>Videos</th>
              <th>Total Views</th><th>Avg Views</th><th>Top Video</th>
              <th>Larry Posts</th><th>Last Fetched</th>
            </tr></thead>
            <tbody id="compare-tbody"></tbody>
          </table></div>
        </div>
      </div>

    </div>
  </div>
</div>

<!-- Log panel -->
<div id="log-panel">
  <div id="log-hdr">
    <span>Live output</span>
    <span id="log-status" style="color:var(--muted);font-size:11px"></span>
    <span id="log-close" onclick="closeLog()">✕</span>
  </div>
  <div id="log-body"></div>
</div>

<script>
// ─── State ────────────────────────────────────────────────────────────────────
let allData     = {};   // { accountName: analyticsData }
let currentAcct = null;
let currentView = 'overview';
let currentSort = 'views';

// ─── Boot ─────────────────────────────────────────────────────────────────────
async function boot() {
  await loadAllData();
  buildSidebar();
  buildCompare();

  const names = Object.keys(allData);
  if (names.length === 0) {
    // No accounts at all — show setup guide
    showSetupBanner('No TikTok accounts found. Run <code>node larry.js init</code> then <code>node analytics.js auth</code> to get started.');
    return;
  }

  const first = names[0];
  selectAccount(first);

  // If the first account has no data, show the fetch banner
  if (allData[first]?.needsFetch || !allData[first]?.lastFetched) {
    showSetupBanner('Account found but no data yet. Click <strong>↻ Refresh</strong> above to fetch your TikTok analytics.');
  }
}

function showSetupBanner(html) {
  const banner = document.createElement('div');
  banner.id = 'setup-banner';
  banner.style.cssText = 'background:rgba(124,58,237,0.12);border:1px solid rgba(124,58,237,0.35);border-radius:10px;padding:16px 20px;margin-bottom:20px;font-size:13px;line-height:1.6;';
  banner.innerHTML = '💡 ' + html;
  const main = document.getElementById('sec-overview');
  if (main) main.insertBefore(banner, main.firstChild);
}

// ─── Data ─────────────────────────────────────────────────────────────────────
async function loadAllData() {
  try {
    const res = await fetch('/api/accounts');
    allData = await res.json();
  } catch(e) {
    console.error('Failed to load data:', e);
  }
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────
function buildSidebar() {
  const list = document.getElementById('acc-list');
  list.innerHTML = '';
  for (const [name, d] of Object.entries(allData)) {
    const followers = d?.profile?.followers ?? 0;
    const fetched   = d?.lastFetched ? new Date(d.lastFetched).toLocaleDateString() : 'no data';
    const ap        = d?.accountProfile;
    const niche     = ap?.niche || '';
    const noData    = !d?.lastFetched;

    const el = document.createElement('div');
    el.className = 'acc-item';
    el.id = 'acc-' + name;
    el.innerHTML = \`
      <div class="acc-name" onclick="selectAccount('\${esc(name)}')">\${esc(name)}</div>
      <div class="acc-meta" onclick="selectAccount('\${esc(name)}')">\${followers ? fmt(followers) + ' followers · ' : ''}\${fetched}</div>
      \${niche ? \`<div class="acc-niche">✦ \${esc(niche)}</div>\` : ''}
      \${noData ? \`<button class="acc-connect-btn" onclick="connectAccount('\${esc(name)}')">🔗 Connect Account</button>\` : ''}\`;
    list.appendChild(el);
  }

  // Add New Account button at bottom of sidebar
  const addBtn = document.createElement('div');
  addBtn.style.cssText = 'padding: 8px 16px;';
  addBtn.innerHTML = \`<button class="acc-connect-btn" onclick="window.open('http://localhost:3001/#accounts')">➕ New Account</button>\`;
  list.appendChild(addBtn);
}

function connectAccount(name) {
  const logPanel = document.getElementById('log-panel');
  const logBody  = document.getElementById('log-body');
  const status   = document.getElementById('log-status');
  logPanel.classList.add('open');
  logBody.innerHTML = '';
  if (status) status.textContent = \`Connecting \${name}…\`;

  const es = new EventSource(\`/api/connect?account=\${encodeURIComponent(name)}\`);
  es.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.line) appendLogLine(d.line);
    if (d.done) {
      es.close();
      if (status) status.textContent = 'Done';
      setTimeout(() => { loadAllData().then(() => { buildSidebar(); buildCompare(); }); }, 1000);
    }
  };
  es.onerror = () => { es.close(); if (status) status.textContent = 'Error'; };
}

function appendLogLine(line) {
  const body = document.getElementById('log-body');
  const el   = document.createElement('div');
  el.className = 'log-line' +
    (line.includes('[✓]') ? ' ok' : line.includes('[✗]') ? ' err' : line.includes('[!]') ? ' warn' : '');
  el.textContent = line.replace(/\x1b\[[0-9;]*m/g, '');
  body.appendChild(el);
  body.scrollTop = body.scrollHeight;
}

function selectAccount(name) {
  currentAcct = name;
  document.querySelectorAll('.acc-item').forEach(el => el.classList.remove('active'));
  const el = document.getElementById('acc-' + name);
  if (el) el.classList.add('active');
  renderCurrentView();
}

// ─── View routing ─────────────────────────────────────────────────────────────
function setView(v) {
  currentView = v;
  document.querySelectorAll('.view-item').forEach(el => el.classList.remove('active'));
  const el = document.getElementById('view-' + v);
  if (el) el.classList.add('active');
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  const sec = document.getElementById('sec-' + v);
  if (sec) sec.classList.add('active');
  renderCurrentView();
}

function renderCurrentView() {
  if (!currentAcct) return;
  const d = allData[currentAcct];
  if (!d) return;
  if (currentView === 'overview') renderOverview(d);
  if (currentView === 'videos')   renderVideos(d);
  if (currentView === 'top')      renderTop(d);
  if (currentView === 'growth')   renderGrowth(d);
  if (currentView === 'compare')  buildCompare();
}

// ─── Overview ─────────────────────────────────────────────────────────────────
function renderOverview(d) {
  if (!d || d.needsFetch || !d.lastFetched) {
    document.getElementById('ov-stats').innerHTML = '';
    document.getElementById('ov-larry-card').style.display = 'none';
    return;
  }
  const p      = d.profile || {};
  const videos = d.videos  || [];
  const hist   = d.history || [];

  const totalViews    = videos.reduce((s, v) => s + (v.views    || 0), 0);
  const totalLikes    = videos.reduce((s, v) => s + (v.likes    || 0), 0);
  const totalComments = videos.reduce((s, v) => s + (v.comments || 0), 0);
  const avgViews      = videos.length ? Math.round(totalViews / videos.length) : 0;
  const topVideo      = [...videos].sort((a,b) => b.views - a.views)[0];
  const larryVids     = videos.filter(v => v.fromLarry);

  document.getElementById('ov-title').textContent = p.displayName || currentAcct;
  document.getElementById('ov-sub').textContent =
    p.bio ? p.bio.slice(0, 100) : (d.lastFetched ? 'Last fetched: ' + new Date(d.lastFetched).toLocaleString() : '');

  // Growth delta from history
  let followerDelta = null;
  if (hist.length >= 2) {
    followerDelta = hist[hist.length-1].followers - hist[hist.length-2].followers;
  }

  document.getElementById('ov-stats').innerHTML = [
    statCard(fmt(p.followers || 0), 'Followers',    followerDelta != null ? followerDelta : null, 'var(--primary)'),
    statCard(fmt(totalViews),       'Total Views',   null, 'var(--cyan)'),
    statCard(fmt(totalLikes),       'Total Likes',   null, 'var(--pink)'),
    statCard(fmt(p.videoCount || videos.length), 'Videos', null, 'var(--success)'),
    statCard(fmt(avgViews),         'Avg Views',     null, 'var(--warning)'),
    larryVids.length ? statCard(larryVids.length, 'Larry Posts', null, 'var(--primary)') : '',
  ].join('');

  // Views chart from history
  drawLineChart('chart-views', hist, [
    { key: 'totalViews', color: 'var(--cyan)',    label: 'Total Views' },
  ]);
  document.getElementById('chart-legend').innerHTML = \`
    <div class="chart-legend-item"><div class="legend-dot" style="background:var(--cyan)"></div>Total Views</div>\`;

  // Larry posts table
  const larryCard = document.getElementById('ov-larry-card');
  if (larryVids.length) {
    larryCard.style.display = '';
    const tbody = larryCard.querySelector('tbody');
    tbody.innerHTML = [...larryVids].sort((a,b) => b.views - a.views).map(v => {
      const er = v.views > 0 ? ((v.likes / v.views) * 100).toFixed(1) : '0.0';
      const date = v.createTime ? new Date(v.createTime * 1000).toLocaleDateString() : '—';
      return \`<tr>
        <td class="video-title">\${esc(v.title || v.id)}</td>
        <td class="\${viewClass(v.views)}">\${fmt(v.views)}</td>
        <td>\${fmt(v.likes)}</td>
        <td>\${er}%</td>
        <td>\${date}</td>
        <td>\${v.shareUrl ? '<a class="video-link" href="' + esc(v.shareUrl) + '" target="_blank">↗</a>' : ''}</td>
      </tr>\`;
    }).join('');
  } else {
    larryCard.style.display = 'none';
  }
}

// ─── Videos table ─────────────────────────────────────────────────────────────
function renderVideos(d) {
  const videos = d.videos || [];
  document.getElementById('vids-sub').textContent = videos.length + ' videos';
  sortVideosData(videos, currentSort);
}

function sortVideos(key, pillEl, thId) {
  currentSort = key;
  document.querySelectorAll('.sort-pill').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('th').forEach(th => th.classList.remove('sorted'));
  if (pillEl) pillEl.classList.add('active');
  if (thId)   document.getElementById(thId)?.classList.add('sorted');
  if (currentAcct && allData[currentAcct]) renderVideos(allData[currentAcct]);
}

function sortVideosData(videos, key) {
  const sorted = [...videos].sort((a, b) => {
    if (key === 'er') {
      const ea = a.views > 0 ? a.likes / a.views : 0;
      const eb = b.views > 0 ? b.likes / b.views : 0;
      return eb - ea;
    }
    if (key === 'createTime') return b.createTime - a.createTime;
    return (b[key] || 0) - (a[key] || 0);
  });

  const tbody = document.getElementById('videos-tbody');
  tbody.innerHTML = sorted.map((v, i) => {
    const er   = v.views > 0 ? ((v.likes / v.views) * 100).toFixed(1) : '0.0';
    const date = v.createTime ? new Date(v.createTime * 1000).toLocaleDateString() : '—';
    const tag  = v.fromLarry ? '<span class="larry-badge">★ larry</span>' : '';
    return \`<tr>
      <td style="color:var(--muted);width:40px">\${i+1}</td>
      <td><span class="video-title">\${esc(v.title || v.id)}\${tag}</span></td>
      <td class="\${viewClass(v.views)}">\${fmt(v.views)}</td>
      <td>\${fmt(v.likes)}</td>
      <td>\${fmt(v.comments)}</td>
      <td>\${fmt(v.shares)}</td>
      <td>\${er}%</td>
      <td style="color:var(--muted)">\${date}</td>
      <td>\${v.shareUrl ? '<a class="video-link" href="' + esc(v.shareUrl) + '" target="_blank">↗</a>' : ''}</td>
    </tr>\`;
  }).join('');
}

// ─── Top videos ───────────────────────────────────────────────────────────────
function renderTop(d) {
  const videos = d.videos || [];
  const top    = [...videos].sort((a,b) => b.views - a.views).slice(0, 12);
  document.getElementById('top-sub').textContent = 'Top ' + top.length + ' by views';

  document.getElementById('top-grid').innerHTML = top.map((v, i) => {
    const er   = v.views > 0 ? ((v.likes / v.views) * 100).toFixed(1) : '0.0';
    const date = v.createTime ? new Date(v.createTime * 1000).toLocaleDateString() : '';
    const tag  = v.fromLarry ? '<span class="larry-badge">★ larry</span>' : '';
    return \`<div class="top-card">
      <div class="top-rank">#\${i+1} \${tag}</div>
      <div class="top-views">\${fmt(v.views)}</div>
      <div class="top-title">\${esc((v.title || v.id || '').slice(0, 80))}</div>
      <div class="top-stats">
        <span>❤ \${fmt(v.likes)}</span>
        <span>💬 \${fmt(v.comments)}</span>
        <span>↗ \${fmt(v.shares)}</span>
        <span>ER \${er}%</span>
        \${date ? '<span>' + date + '</span>' : ''}
      </div>
      \${v.shareUrl ? '<a class="video-link" href="' + esc(v.shareUrl) + '" target="_blank">Open on TikTok ↗</a>' : ''}
    </div>\`;
  }).join('');
}

// ─── Growth ───────────────────────────────────────────────────────────────────
function renderGrowth(d) {
  const hist = d.history || [];
  document.getElementById('growth-sub').textContent =
    hist.length + ' data point' + (hist.length !== 1 ? 's' : '');

  drawLineChart('chart-followers',   hist, [{ key: 'followers',  color: 'var(--primary)', label: 'Followers'   }]);
  drawLineChart('chart-total-views', hist, [{ key: 'totalViews', color: 'var(--cyan)',    label: 'Total Views' }]);

  const tbody = document.getElementById('growth-tbody');
  if (!hist.length) { tbody.innerHTML = '<tr><td colspan="5" class="no-data">No history yet</td></tr>'; return; }

  tbody.innerHTML = [...hist].reverse().map((h, i, arr) => {
    const prev  = arr[i + 1];
    const delta = prev != null ? h.followers - prev.followers : null;
    const date  = h.fetchedAt ? new Date(h.fetchedAt).toLocaleDateString() : '—';
    const dStr  = delta == null ? '—'
                : delta >= 0   ? '<span style="color:var(--success)">+' + fmt(delta) + '</span>'
                :                '<span style="color:var(--error)">'   + fmt(delta) + '</span>';
    return \`<tr>
      <td style="color:var(--muted)">\${date}</td>
      <td>\${fmt(h.followers || 0)}</td>
      <td>\${dStr}</td>
      <td>\${fmt(h.totalViews || 0)}</td>
      <td>\${fmt(h.videoCount || 0)}</td>
    </tr>\`;
  }).join('');
}

// ─── Compare ──────────────────────────────────────────────────────────────────
function buildCompare() {
  const rows = Object.entries(allData).map(([name, d]) => {
    const p  = d?.profile || {};
    const vs = d?.videos  || [];
    return {
      name,
      followers:   p.followers || 0,
      videos:      vs.length,
      totalViews:  vs.reduce((s, v) => s + (v.views || 0), 0),
      avgViews:    vs.length ? Math.round(vs.reduce((s,v) => s+(v.views||0), 0) / vs.length) : 0,
      topViews:    vs.length ? Math.max(...vs.map(v => v.views || 0)) : 0,
      larryPosts:  vs.filter(v => v.fromLarry).length,
      fetched:     d?.lastFetched ? new Date(d.lastFetched).toLocaleDateString() : 'never',
    };
  });

  const bestViews = Math.max(...rows.map(r => r.totalViews));

  document.getElementById('compare-tbody').innerHTML = rows.map(r => \`<tr>
    <td><strong>\${esc(r.name)}</strong></td>
    <td>\${fmt(r.followers)}</td>
    <td>\${r.videos}</td>
    <td class="\${r.totalViews === bestViews ? 'compare-best' : ''}">\${fmt(r.totalViews)}</td>
    <td>\${fmt(r.avgViews)}</td>
    <td>\${fmt(r.topViews)}</td>
    <td>\${r.larryPosts || '—'}</td>
    <td style="color:var(--muted)">\${r.fetched}</td>
  </tr>\`).join('');
}

// ─── Canvas chart ─────────────────────────────────────────────────────────────
function drawLineChart(canvasId, history, series) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const W = canvas.offsetWidth  || canvas.parentElement.offsetWidth  || 600;
  const H = canvas.offsetHeight || canvas.parentElement.offsetHeight || 180;
  canvas.width  = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  if (!history.length) {
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.font = '13px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('No history yet — run fetch to collect data', W/2, H/2);
    return;
  }

  const PAD = { top: 20, right: 20, bottom: 30, left: 54 };
  const cW   = W - PAD.left - PAD.right;
  const cH   = H - PAD.top  - PAD.bottom;

  series.forEach(({ key, color }) => {
    const vals = history.map(h => h[key] || 0);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const range = maxV - minV || 1;

    const pts = history.map((h, i) => ({
      x: PAD.left + (i / Math.max(history.length - 1, 1)) * cW,
      y: PAD.top  + cH - ((( h[key] || 0) - minV) / range) * cH,
    }));

    // Fill gradient
    const grad = ctx.createLinearGradient(0, PAD.top, 0, PAD.top + cH);
    grad.addColorStop(0, color.replace('var(--primary)', '#7c3aed')
                              .replace('var(--cyan)',    '#06b6d4')
                              .replace('var(--pink)',    '#ec4899')
                              .replace('var(--success)', '#10b981') + '44');
    grad.addColorStop(1, 'transparent');

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      const cp1x = (pts[i-1].x + pts[i].x) / 2;
      ctx.bezierCurveTo(cp1x, pts[i-1].y, cp1x, pts[i].y, pts[i].x, pts[i].y);
    }
    ctx.lineTo(pts[pts.length-1].x, PAD.top + cH);
    ctx.lineTo(pts[0].x, PAD.top + cH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Line
    const lineColor = color.replace(/var\(--(\w+(-\w+)?)\)/, (_, name) => ({
      primary: '#7c3aed', cyan: '#06b6d4', pink: '#ec4899',
      success: '#10b981', warning: '#f59e0b',
    }[name] || '#7c3aed'));
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      const cp1x = (pts[i-1].x + pts[i].x) / 2;
      ctx.bezierCurveTo(cp1x, pts[i-1].y, cp1x, pts[i].y, pts[i].x, pts[i].y);
    }
    ctx.strokeStyle = lineColor;
    ctx.lineWidth   = 2;
    ctx.stroke();

    // Dots
    ctx.fillStyle = lineColor;
    pts.forEach(pt => {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
      ctx.fill();
    });

    // Y-axis labels
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.font = '11px system-ui';
    ctx.textAlign = 'right';
    ctx.fillText(fmtShort(maxV), PAD.left - 6, PAD.top + 5);
    ctx.fillText(fmtShort(minV), PAD.left - 6, PAD.top + cH);

    // X-axis labels (first, mid, last)
    ctx.textAlign = 'center';
    const idxs = history.length > 2 ? [0, Math.floor((history.length-1)/2), history.length-1] : [0, history.length-1];
    idxs.forEach(idx => {
      const d = history[idx]?.fetchedAt ? new Date(history[idx].fetchedAt).toLocaleDateString(undefined, { month:'short', day:'numeric' }) : '';
      ctx.fillText(d, pts[idx].x, PAD.top + cH + 18);
    });
  });
}

// ─── Refresh ──────────────────────────────────────────────────────────────────
function startRefresh() {
  const acct = currentAcct || 'default';
  openLog();
  clearLog();
  addLog('[analytics] Fetching ' + acct + '...', 'info');
  document.getElementById('refresh-status').textContent = 'Refreshing...';

  const es = new EventSource('/api/fetch?account=' + encodeURIComponent(acct));
  es.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.line) addLog(d.line.replace(/\\n$/, ''));
    if (d.done) {
      es.close();
      document.getElementById('refresh-status').textContent = 'Done ✓';
      setTimeout(() => document.getElementById('refresh-status').textContent = '', 3000);
      loadAllData().then(() => { buildSidebar(); renderCurrentView(); buildCompare(); });
    }
  };
  es.onerror = () => {
    es.close();
    addLog('Connection error', 'err');
    document.getElementById('refresh-status').textContent = '';
  };
}

// ─── Export CSV ───────────────────────────────────────────────────────────────
function exportCSV() {
  if (!currentAcct || !allData[currentAcct]) return;
  const videos = allData[currentAcct].videos || [];
  const header = 'id,title,date,views,likes,comments,shares,engagement_rate,larry_post,share_url';
  const rows   = videos.map(v => {
    const er   = v.views > 0 ? ((v.likes / v.views) * 100).toFixed(2) : '0.00';
    const date = v.createTime ? new Date(v.createTime * 1000).toISOString().split('T')[0] : '';
    const esc2 = s => '"' + String(s || '').replace(/"/g, '""') + '"';
    return [v.id, esc2(v.title), date, v.views, v.likes, v.comments, v.shares, er, v.fromLarry ? 1 : 0, esc2(v.shareUrl)].join(',');
  });
  const csv  = [header, ...rows].join('\\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = 'tiktok-' + currentAcct + '-' + Date.now() + '.csv';
  a.click(); URL.revokeObjectURL(url);
}

// ─── Log panel ────────────────────────────────────────────────────────────────
function openLog()  { document.getElementById('log-panel').classList.add('open'); }
function closeLog() { document.getElementById('log-panel').classList.remove('open'); }
function clearLog() { document.getElementById('log-body').innerHTML = ''; }
function addLog(line, type) {
  const el = document.createElement('div');
  el.className = 'log-line' + (type ? ' ' + type : '');
  if (line.includes('[✓]') || line.includes('[ok]'))  el.classList.add('ok');
  if (line.includes('[✗]') || line.includes('error')) el.classList.add('err');
  if (line.includes('[analytics]') || line.includes('[→]')) el.classList.add('info');
  el.textContent = line;
  const body = document.getElementById('log-body');
  body.appendChild(el);
  body.scrollTop = body.scrollHeight;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function statCard(val, label, delta, color) {
  let dHtml = '';
  if (delta != null) {
    const cls = delta >= 0 ? 'up' : 'down';
    dHtml = '<div class="sd ' + cls + '">' + (delta >= 0 ? '▲ +' : '▼ ') + fmt(delta) + ' since last fetch</div>';
  }
  return '<div class="stat-card"><div class="sv" style="color:' + color + '">' + val + '</div><div class="sl">' + label + '</div>' + dHtml + '</div>';
}

function viewClass(v) {
  return v > 10000 ? 'views-high' : v > 1000 ? 'views-mid' : '';
}

function fmt(n) {
  n = Number(n) || 0;
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}

function fmtShort(n) {
  n = Number(n) || 0;
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(0) + 'K';
  return String(n);
}

function esc(s) {
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

boot();
</script>
</body>
</html>`;

// ─── Server ───────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url    = req.url.split("?")[0];
  const params = new URL(req.url, `http://localhost:${PORT}`).searchParams;
  const method = req.method;

  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  // ── GET / ──────────────────────────────────────────────────────────────────
  if (method === "GET" && url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(HTML);
    return;
  }

  // ── GET /api/accounts ─────────────────────────────────────────────────────
  if (method === "GET" && url === "/api/accounts") {
    const cfg        = loadConfig();
    const fromTokens = Object.keys(cfg.tokens || {});
    const fromDirs   = listAccounts();
    const allNames   = [...new Set([...fromTokens, ...fromDirs])];

    const result = {};
    for (const name of allNames) {
      const d       = loadAnalytics(name);
      const profile = loadAccountProfile(name);
      result[name] = d || { account: name, profile: null, videos: [], history: [], lastFetched: null, needsFetch: true };
      if (profile) result[name].accountProfile = profile;
    }
    sendJSON(res, 200, result);
    return;
  }

  // ── GET /api/connect (SSE) — runs `node larry.js connect <account>` ───────
  if (method === "GET" && url === "/api/connect") {
    const acct = params.get("account") || "";
    if (!acct) { res.writeHead(400); res.end("account required"); return; }
    const LARRY_JS = path.join(__dirname, "larry.js");
    res.writeHead(200, {
      "Content-Type":  "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection":    "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    const proc = spawn("node", [LARRY_JS, "connect", acct], {
      cwd: __dirname, stdio: ["ignore", "pipe", "pipe"],
    });
    const onData = chunk => {
      try { res.write(`data: ${JSON.stringify({ line: chunk.toString() })}\n\n`); } catch {}
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("exit", code => {
      try { res.write(`data: ${JSON.stringify({ done: true, exitCode: code })}\n\n`); } catch {}
      res.end();
    });
    req.on("close", () => proc.kill());
    return;
  }

  // ── GET /api/fetch?account=name ───────────────────────────────────────────
  // Streams `node analytics.js fetch <account>` as SSE
  if (method === "GET" && url === "/api/fetch") {
    const acct = params.get("account") || "default";
    res.writeHead(200, {
      "Content-Type":  "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection":    "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });

    const proc = spawn("node", [ANALYTICS_JS, "fetch", acct], {
      cwd:   __dirname,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const onData = (chunk) => {
      const line = chunk.toString();
      try { res.write(`data: ${JSON.stringify({ line })}\n\n`); } catch {}
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("exit", code => {
      try { res.write(`data: ${JSON.stringify({ done: true, exitCode: code })}\n\n`); } catch {}
      res.end();
    });
    req.on("close", () => proc.kill());
    return;
  }

  res.writeHead(404); res.end("Not found");
});

server.listen(PORT, () => {
  const nets = os.networkInterfaces();
  const ipv4s = [];
  for (const ifaces of Object.values(nets)) {
    for (const iface of ifaces) {
      if (!iface.internal && iface.family === "IPv4") ipv4s.push(iface.address);
    }
  }

  console.log(`\n[analytics dashboard] ─────────────────────────────`);
  console.log(`  Local:    http://localhost:${PORT}`);
  ipv4s.forEach(ip => console.log(`  Network:  http://${ip}:${PORT}`));
  console.log(`\n  Hit Ctrl+C to stop.\n`);
});
