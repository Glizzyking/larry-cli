#!/usr/bin/env node
/**
 * analytics — TikTok analytics via Upload Post API
 *
 * Each account's data is saved separately:
 *   ~/.larry-cli/accounts/<username>/analytics.json
 *
 * Commands:
 *   node analytics.js fetch [username | --all]   Pull data from Upload Post
 *   node analytics.js accounts                   List all connected accounts
 *   node analytics.js stats [username]            Followers, totals, growth
 *   node analytics.js videos [username]           All posts with metrics
 *   node analytics.js top [username] [--n 10]     Top N by views
 *   node analytics.js compare                     All accounts side by side
 *   node analytics.js export [username]           Export CSV
 */

"use strict";

const fs   = require("fs");
const path = require("path");
const os   = require("os");

const CONFIG_DIR   = path.join(os.homedir(), ".larry-cli");
const CONFIG_FILE  = path.join(CONFIG_DIR,  "config.json");
const ACCOUNTS_DIR = path.join(CONFIG_DIR,  "accounts");

// ─── ANSI ─────────────────────────────────────────────────────────────────────
const c = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m",
  cyan: "\x1b[36m", green: "\x1b[32m", yellow: "\x1b[33m",
  red: "\x1b[31m", blue: "\x1b[34m", magenta: "\x1b[35m",
};
const log = {
  info:  (m) => process.stderr.write(`${c.cyan}[analytics]${c.reset} ${m}\n`),
  ok:    (m) => process.stderr.write(`${c.green}[✓]${c.reset} ${m}\n`),
  warn:  (m) => process.stderr.write(`${c.yellow}[!]${c.reset} ${m}\n`),
  step:  (m) => process.stderr.write(`${c.blue}[→]${c.reset} ${m}\n`),
};
function die(msg) { process.stderr.write(`${c.red}[✗]${c.reset} ${msg}\n`); process.exit(1); }

// ─── Config ───────────────────────────────────────────────────────────────────
function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) die("Run: node larry.js init first");
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); } catch { return {}; }
}
function getKey() {
  const cfg = loadConfig();
  const key = cfg.uploadPostKey || process.env.UPLOAD_POST_KEY;
  if (!key) die("uploadPostKey not set. Run: node larry.js init");
  return key;
}

// ─── Per-account storage ──────────────────────────────────────────────────────
function analyticsFile(name) {
  return path.join(ACCOUNTS_DIR, name, "analytics.json");
}
function loadAnalytics(name) {
  const f = analyticsFile(name);
  if (!fs.existsSync(f)) return { account: name, profile: null, videos: [], history: [], lastFetched: null };
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch {
    return { account: name, profile: null, videos: [], history: [], lastFetched: null };
  }
}
function saveAnalytics(name, data) {
  const dir = path.join(ACCOUNTS_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(analyticsFile(name), JSON.stringify(data, null, 2));
}
function listSavedAccounts() {
  if (!fs.existsSync(ACCOUNTS_DIR)) return [];
  return fs.readdirSync(ACCOUNTS_DIR)
    .filter(d => fs.statSync(path.join(ACCOUNTS_DIR, d)).isDirectory());
}

// ─── Upload Post API ──────────────────────────────────────────────────────────
const UP_BASE = "https://api.upload-post.com/api";

async function upGet(apiKey, path) {
  const res = await fetch(`${UP_BASE}${path}`, {
    headers: { Authorization: `Apikey ${apiKey}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Upload Post ${res.status} GET ${path}: ${txt.slice(0, 200)}`);
  }
  return res.json();
}

// List all connected social accounts
async function fetchUsers(apiKey) {
  const data = await upGet(apiKey, "/uploadposts/users");
  if (Array.isArray(data))         return data;
  if (data?.users)                 return data.users;
  if (data?.data)                  return Array.isArray(data.data) ? data.data : [];
  return [];
}

// Profile analytics (followers, views, etc.)
async function fetchAnalytics(apiKey, username) {
  return await upGet(apiKey, `/analytics/${encodeURIComponent(username)}`);
}

// Total impressions for a profile
async function fetchImpressions(apiKey, username) {
  return await upGet(apiKey, `/uploadposts/total-impressions/${encodeURIComponent(username)}`);
}

// Upload history (paginated)
async function fetchHistory(apiKey, page = 1, perPage = 50) {
  return await upGet(apiKey, `/uploadposts/history?page=${page}&per_page=${perPage}`);
}

// Per-post analytics
async function fetchPostAnalytics(apiKey, requestId) {
  return await upGet(apiKey, `/uploadposts/post-analytics/${requestId}`);
}

// Parse history response to array
function parseHistoryItems(raw) {
  if (!raw) return [];
  if (Array.isArray(raw))        return raw;
  if (Array.isArray(raw.items))  return raw.items;
  if (Array.isArray(raw.data))   return raw.data;
  if (Array.isArray(raw.history)) return raw.history;
  return [];
}

// ─── cmdFetch ─────────────────────────────────────────────────────────────────
async function cmdFetch(args) {
  const apiKey  = getKey();
  const fetchAll = args.includes("--all");
  const target   = args.find(a => !a.startsWith("-"));

  log.step("Fetching connected accounts from Upload Post...");
  let users = [];
  try { users = await fetchUsers(apiKey); }
  catch (e) { die(`Failed to fetch users: ${e.message}`); }

  if (!users.length) {
    log.warn("No connected accounts found on Upload Post.");
    log.info("Connect your TikTok at https://upload-post.com/dashboard");
    return;
  }

  log.ok(`Found ${users.length} connected account(s)`);

  // Filter which accounts to fetch
  const targets = fetchAll
    ? users
    : target
      ? users.filter(u => (u.username || u.user || u.name || "").toLowerCase() === target.toLowerCase())
      : [users[0]];

  if (!targets.length) die(`Account "${target}" not found. Run: node analytics.js accounts`);

  for (const user of targets) {
    const username = user.username || user.user || user.name || user.id || String(user);
    const platform = user.platform || user.type || "tiktok";
    console.log(`\n${c.bold}Fetching: ${c.cyan}${username}${c.reset} (${platform})`);

    const existing = loadAnalytics(username);

    // ── Profile stats ──
    log.step("Profile analytics...");
    let profile = existing.profile;
    try {
      const raw = await fetchAnalytics(apiKey, username);
      if (raw) {
        profile = {
          displayName:  raw.display_name   || raw.displayName  || raw.name        || username,
          username:     raw.username        || username,
          platform:     raw.platform        || platform,
          avatarUrl:    raw.avatar_url      || raw.avatar       || "",
          bio:          raw.bio             || raw.biography    || "",
          verified:     raw.verified        || raw.is_verified  || false,
          followers:    raw.followers       || raw.follower_count || 0,
          following:    raw.following       || raw.following_count || 0,
          totalLikes:   raw.likes           || raw.like_count   || raw.hearts      || 0,
          videoCount:   raw.video_count     || raw.posts_count  || raw.media_count || 0,
          profileLink:  raw.profile_url     || raw.url          || "",
        };

        // Try impressions
        try {
          const imp = await fetchImpressions(apiKey, username);
          if (imp?.total_impressions != null) profile.totalImpressions = imp.total_impressions;
          if (imp?.impressions != null)       profile.totalImpressions = imp.impressions;
        } catch {}

        log.ok(`${profile.displayName} · ${fmt(profile.followers)} followers`);
      }
    } catch (e) {
      log.warn(`Profile fetch failed: ${e.message}`);
    }

    // ── Upload history → per-post analytics ──
    log.step("Fetching upload history + post analytics...");
    let videos = existing.videos || [];

    try {
      const rawHistory = await fetchHistory(apiKey, 1, 50);
      const allItems   = parseHistoryItems(rawHistory);

      // Filter to posts belonging to this account
      const myItems = allItems.filter(item => {
        const u = item.user || item.username || item.account || "";
        return u === "" || u === username; // include if no user field or matches
      });

      log.info(`  ${myItems.length} posts in history`);

      const newVideos = [];
      for (const item of myItems.slice(0, 30)) { // cap at 30 for speed
        const requestId = item.request_id || item.id || item.requestId;
        const existing  = videos.find(v => v.id === requestId);

        // Reuse if recently fetched (< 1 hour ago)
        if (existing?.lastFetched && (Date.now() - new Date(existing.lastFetched).getTime()) < 3_600_000) {
          newVideos.push(existing);
          continue;
        }

        let postStats = {};
        if (requestId) {
          try {
            const pa = await fetchPostAnalytics(apiKey, requestId);
            if (pa) {
              postStats = {
                views:    pa.views     || pa.view_count    || pa.impressions || 0,
                likes:    pa.likes     || pa.like_count    || pa.hearts      || 0,
                comments: pa.comments  || pa.comment_count || 0,
                shares:   pa.shares    || pa.share_count   || pa.reposts     || 0,
              };
            }
          } catch {}
        }

        newVideos.push({
          id:          requestId || item.id || "",
          title:       item.title       || item.caption || item.description || "",
          createTime:  item.created_at  || item.createdAt || item.scheduled_date || "",
          platforms:   item.platforms   || item.platform  || [platform],
          status:      item.status      || "unknown",
          views:       postStats.views    || 0,
          likes:       postStats.likes    || 0,
          comments:    postStats.comments || 0,
          shares:      postStats.shares   || 0,
          fromLarry:   !!(item.larry || item.from_larry),
          lastFetched: new Date().toISOString(),
        });
      }

      if (newVideos.length) videos = newVideos;
      log.ok(`${videos.length} posts fetched`);
    } catch (e) {
      log.warn(`History fetch failed: ${e.message}`);
    }

    // ── History snapshot ──
    const history = existing.history || [];
    if (profile) {
      history.push({
        fetchedAt:   new Date().toISOString(),
        followers:   profile.followers,
        totalLikes:  profile.totalLikes,
        videoCount:  profile.videoCount,
        totalViews:  videos.reduce((s, v) => s + (v.views || 0), 0),
      });
      if (history.length > 90) history.shift();
    }

    const data = { account: username, profile, videos, history, lastFetched: new Date().toISOString() };
    saveAnalytics(username, data);
    log.ok(`Saved → ${analyticsFile(username)}`);
  }
}

// ─── cmdAccounts ──────────────────────────────────────────────────────────────
async function cmdAccounts() {
  const apiKey = getKey();
  let users = [];
  try {
    log.step("Fetching accounts from Upload Post...");
    users = await fetchUsers(apiKey);
  } catch (e) {
    log.warn(`Could not reach Upload Post: ${e.message}`);
  }

  const saved = listSavedAccounts();

  if (!users.length && !saved.length) {
    console.log(`No connected accounts found.\nConnect yours at https://upload-post.com/dashboard`);
    return;
  }

  console.log(`\n${c.bold}Connected accounts (Upload Post):${c.reset}\n`);
  if (users.length) {
    users.forEach(u => {
      const name     = u.username || u.user || u.name || "unknown";
      const platform = u.platform || u.type || "";
      const d        = loadAnalytics(name);
      const fetched  = d.lastFetched ? `fetched ${new Date(d.lastFetched).toLocaleDateString()}` : "not fetched";
      const followers = d.profile?.followers != null ? `${fmt(d.profile.followers)} followers` : "";
      console.log(`  ${c.cyan}${name.padEnd(20)}${c.reset}${platform.padEnd(12)}${c.dim}${followers.padEnd(18)}${fetched}${c.reset}`);
    });
  } else {
    saved.forEach(name => {
      const d = loadAnalytics(name);
      const fetched = d.lastFetched ? new Date(d.lastFetched).toLocaleDateString() : "no data";
      console.log(`  ${c.cyan}${name.padEnd(20)}${c.reset}${c.dim}fetched ${fetched}${c.reset}`);
    });
  }
  console.log(`\n${c.dim}Tip: node analytics.js fetch --all${c.reset}`);
}

// ─── cmdStats ─────────────────────────────────────────────────────────────────
async function cmdStats(args) {
  const name   = args[0] || listSavedAccounts()[0];
  if (!name) die("No data yet. Run: node analytics.js fetch");
  const data   = loadAnalytics(name);
  if (!data.lastFetched) die(`No data for "${name}". Run: node analytics.js fetch ${name}`);

  const p      = data.profile || {};
  const videos = data.videos  || [];
  const hist   = data.history || [];

  const totalViews    = videos.reduce((s, v) => s + (v.views    || 0), 0);
  const totalLikes    = videos.reduce((s, v) => s + (v.likes    || 0), 0);
  const totalComments = videos.reduce((s, v) => s + (v.comments || 0), 0);
  const totalShares   = videos.reduce((s, v) => s + (v.shares   || 0), 0);
  const avgViews      = videos.length ? Math.round(totalViews / videos.length) : 0;
  const top           = [...videos].sort((a, b) => b.views - a.views)[0];

  console.log(`\n${c.bold}${c.cyan}━━ ${p.displayName || name} ━━${c.reset}`);
  if (p.bio)      console.log(`  ${c.dim}${p.bio}${c.reset}`);
  if (p.platform) console.log(`  ${c.dim}Platform: ${p.platform}${c.reset}`);
  console.log();

  const row = (l, v, s) => console.log(`  ${c.dim}${l.padEnd(20)}${c.reset}${c.bold}${v}${c.reset}${s ? c.dim + "  " + s + c.reset : ""}`);

  row("Followers",      fmt(p.followers   || 0));
  row("Following",      fmt(p.following   || 0));
  row("Total likes",    fmt(p.totalLikes  || 0));
  row("Videos",         fmt(p.videoCount  || videos.length));
  if (p.totalImpressions) row("Total impressions", fmt(p.totalImpressions));
  console.log(`  ${c.dim}${"─".repeat(36)}${c.reset}`);
  row("Posts tracked",  videos.length, "in Upload Post history");
  row("Total views",    fmt(totalViews));
  row("Total likes",    fmt(totalLikes));
  row("Total comments", fmt(totalComments));
  row("Total shares",   fmt(totalShares));
  row("Avg views/post", fmt(avgViews));
  if (top) {
    console.log();
    row("Top post", fmt(top.views) + " views", (top.title || "").slice(0, 50));
  }

  if (hist.length >= 2) {
    const growth = hist[hist.length - 1].followers - hist[hist.length - 2].followers;
    const col    = growth >= 0 ? c.green : c.red;
    console.log(`\n  ${c.dim}Follower delta since last fetch: ${col}${growth >= 0 ? "+" : ""}${fmt(growth)}${c.reset}`);
  }
  console.log(`\n  ${c.dim}Last fetched: ${new Date(data.lastFetched).toLocaleString()}${c.reset}`);
}

// ─── cmdVideos ────────────────────────────────────────────────────────────────
async function cmdVideos(args) {
  let sort = "views", name = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sort" || args[i] === "-s") sort = args[++i];
    else if (!name) name = args[i];
  }
  name = name || listSavedAccounts()[0];
  if (!name) die("No data yet. Run: node analytics.js fetch");

  const data   = loadAnalytics(name);
  const videos = data.videos || [];
  if (!videos.length) die(`No posts for "${name}". Run: node analytics.js fetch`);

  const sortKey = { views: "views", likes: "likes", comments: "comments", shares: "shares", recent: "createTime" }[sort] || "views";
  const sorted  = [...videos].sort((a, b) => {
    if (sortKey === "createTime") return new Date(b.createTime) - new Date(a.createTime);
    return (b[sortKey] || 0) - (a[sortKey] || 0);
  });

  console.log(`\n${c.bold}${c.cyan}${name}${c.reset} — ${sorted.length} posts (sorted by ${sort})\n`);
  console.log(c.dim + "  #   Views".padEnd(14) + "Likes".padEnd(9) + "Cmts".padEnd(7) + "Shrs".padEnd(7) + "Date".padEnd(12) + "Title" + c.reset);
  console.log(c.dim + "  " + "─".repeat(72) + c.reset);

  sorted.forEach((v, i) => {
    const date  = v.createTime ? new Date(v.createTime).toLocaleDateString() : "—";
    const title = (v.title || v.id || "").slice(0, 36);
    const num   = String(i + 1).padStart(3);
    const hi    = v.views > 10000 ? c.green : v.views > 1000 ? c.yellow : c.reset;
    const tag   = v.fromLarry ? `${c.magenta}★${c.reset} ` : "  ";
    console.log(`  ${c.dim}${num}${c.reset} ${tag}${hi}${fmt(v.views).padStart(7)}${c.reset}  ${fmt(v.likes).padStart(6)}  ${fmt(v.comments).padStart(5)}  ${fmt(v.shares).padStart(5)}  ${date.padEnd(10)}  ${title}`);
  });
  console.log();
}

// ─── cmdTop ───────────────────────────────────────────────────────────────────
async function cmdTop(args) {
  let n = 10, name = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--n" || args[i] === "-n") n = parseInt(args[++i]) || 10;
    else if (!name) name = args[i];
  }
  name = name || listSavedAccounts()[0];
  if (!name) die("No data. Run: node analytics.js fetch");

  const videos = loadAnalytics(name).videos || [];
  if (!videos.length) die(`No posts for "${name}". Run: node analytics.js fetch`);

  const top = [...videos].sort((a, b) => b.views - a.views).slice(0, n);
  console.log(`\n${c.bold}${c.cyan}Top ${n} posts — ${name}${c.reset}\n`);
  top.forEach((v, i) => {
    const er   = v.views > 0 ? ((v.likes / v.views) * 100).toFixed(1) : "0.0";
    const date = v.createTime ? new Date(v.createTime).toLocaleDateString() : "—";
    const tag  = v.fromLarry ? ` ${c.magenta}★${c.reset}` : "";
    console.log(`  ${c.bold}${i + 1}.${c.reset}${tag} ${c.cyan}${fmt(v.views)}${c.reset} views  ${fmt(v.likes)} likes  ${er}% ER  ${c.dim}${date}${c.reset}`);
    if (v.title) console.log(`     ${c.dim}${v.title.slice(0, 80)}${c.reset}`);
    console.log();
  });
}

// ─── cmdCompare ───────────────────────────────────────────────────────────────
async function cmdCompare() {
  const saved = listSavedAccounts();
  if (!saved.length) die("No data. Run: node analytics.js fetch --all");

  const rows = saved.map(name => {
    const d  = loadAnalytics(name);
    const p  = d.profile || {};
    const vs = d.videos  || [];
    return {
      name, followers: p.followers || 0, count: vs.length,
      totalViews: vs.reduce((s, v) => s + (v.views || 0), 0),
      avgViews:   vs.length ? Math.round(vs.reduce((s, v) => s + (v.views || 0), 0) / vs.length) : 0,
      topViews:   vs.length ? Math.max(...vs.map(v => v.views || 0)) : 0,
      fetched:    d.lastFetched ? new Date(d.lastFetched).toLocaleDateString() : "never",
    };
  });

  const best = rows.reduce((b, r) => r.totalViews > b.totalViews ? r : b, rows[0]);
  console.log(`\n${c.bold}Account Comparison${c.reset}\n`);
  console.log(c.dim + "  Account".padEnd(22) + "Followers".padStart(12) + "Posts".padStart(7) + "Tot.Views".padStart(12) + "Avg".padStart(8) + "Top Post".padStart(10) + "  Fetched" + c.reset);
  console.log(c.dim + "  " + "─".repeat(75) + c.reset);
  rows.forEach(r => {
    const hi = r.name === best.name ? c.green : c.reset;
    console.log(`  ${hi}${r.name.padEnd(20)}${c.reset}` + fmt(r.followers).padStart(12) + String(r.count).padStart(7) + fmt(r.totalViews).padStart(12) + fmt(r.avgViews).padStart(8) + fmt(r.topViews).padStart(10) + `  ${c.dim}${r.fetched}${c.reset}`);
  });
  console.log();
}

// ─── cmdExport ────────────────────────────────────────────────────────────────
async function cmdExport(args) {
  const name   = args[0] || listSavedAccounts()[0];
  if (!name) die("No data. Run: node analytics.js fetch");
  const videos = loadAnalytics(name).videos || [];
  if (!videos.length) die(`No posts for "${name}".`);

  const outFile = path.join(process.cwd(), `tiktok-${name}-${Date.now()}.csv`);
  const header  = "id,title,date,platforms,views,likes,comments,shares,engagement_rate,larry_post";
  const rows    = videos.map(v => {
    const er   = v.views > 0 ? ((v.likes / v.views) * 100).toFixed(2) : "0.00";
    const date = v.createTime ? new Date(v.createTime).toISOString().split("T")[0] : "";
    const esc  = s => `"${String(s || "").replace(/"/g, '""')}"`;
    const plat = Array.isArray(v.platforms) ? v.platforms.join("|") : (v.platforms || "");
    return [v.id, esc(v.title), date, plat, v.views, v.likes, v.comments, v.shares, er, v.fromLarry ? 1 : 0].join(",");
  });

  fs.writeFileSync(outFile, [header, ...rows].join("\n"));
  log.ok(`Exported ${videos.length} posts → ${outFile}`);
}

// ─── Help ─────────────────────────────────────────────────────────────────────
function showHelp() {
  console.log(`
${c.bold}${c.cyan}analytics${c.reset} — TikTok analytics via Upload Post API

${c.bold}Setup:${c.reset}
  1. Add key to larry config: node larry.js init  (enter your Upload Post API key)
  2. node analytics.js fetch --all

${c.bold}Commands:${c.reset}
  ${c.cyan}fetch${c.reset} [username | --all]     Pull latest data from Upload Post
  ${c.cyan}accounts${c.reset}                     List all connected accounts
  ${c.cyan}stats${c.reset} [username]             Profile overview
  ${c.cyan}videos${c.reset} [username]            All posts table  (--sort views|likes|recent)
  ${c.cyan}top${c.reset} [username] [--n 10]      Top N posts by views
  ${c.cyan}compare${c.reset}                      All accounts side by side
  ${c.cyan}export${c.reset} [username]            Export to CSV
`);
}

// ─── Formatter ────────────────────────────────────────────────────────────────
function fmt(n) {
  n = Number(n) || 0;
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000)     return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const [,, cmd, ...args] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h") { showHelp(); return; }
  const cmds = {
    fetch:    () => cmdFetch(args),
    accounts: () => cmdAccounts(),
    stats:    () => cmdStats(args),
    videos:   () => cmdVideos(args),
    top:      () => cmdTop(args),
    compare:  () => cmdCompare(),
    export:   () => cmdExport(args),
  };
  const fn = cmds[cmd];
  if (!fn) { process.stderr.write(`Unknown command: ${cmd}\n`); showHelp(); process.exit(1); }
  try { await fn(); } catch (e) { die(e.message); }
}

main();
