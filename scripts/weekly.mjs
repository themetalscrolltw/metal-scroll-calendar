// 每週活動圖：讀月曆上「已上架」的本週演出 → 畫成限動圖（1080×1920）→ 只傳給管理員的 LINE
// 資料全部來自資料庫裡 status = published 的活動，不會編造任何內容。
// 管理員名單用 lib.mjs 的 adminLineIds()（GitHub Secret ADMIN_LINE_USER_ID）。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { env, DRY_RUN, sbSelectAll, adminLineIds, notifyAdmins } from './lib.mjs';

const OUT_DIR = env('WEEKLY_OUT_DIR', 'weekly');
const SITE_BASE = env('SITE_BASE', 'https://themetalscrolltw.github.io/metal-scroll-calendar');
const W = 1080, H = 1920;
const GOLD = '#e8d5a3', NAVY = '#0d1a2b', TXT = '#d6dde8';
const WD = ['日', '一', '二', '三', '四', '五', '六'];

// ---------- 台灣日期（UTC+8，沒有夏令時間） ----------
const pad = (n) => String(n).padStart(2, '0');
const twParts = (d) => { const t = new Date(new Date(d).getTime() + 8 * 3600e3); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay(), hh: t.getUTCHours(), mm: t.getUTCMinutes() }; };
const keyOf = (p) => `${p.y}-${pad(p.m)}-${pad(p.d)}`;
const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
const dowOfKey = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const md = (key) => { const [, m, d] = key.split('-').map(Number); return `${m}/${d}`; };

function weekStartKey() {
    const forced = env('WEEK_START');
    if (/^\d{4}-\d{2}-\d{2}$/.test(forced)) return forced;           // 手動指定那週的「週一」
    const today = keyOf(twParts(Date.now()));
    return addDays(today, -((dowOfKey(today) + 6) % 7));               // 這週的週一
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- 讀資料 ----------
async function loadEvents(monKey, sunKey) {
    let rows;
    if (env('MOCK_EVENTS')) rows = JSON.parse(fs.readFileSync(env('MOCK_EVENTS'), 'utf8'));
    else rows = await sbSelectAll('mp_events', [
        ['select', 'id,title,lineup,start_date,end_date,mp_venues(name,county)'],
        ['status', 'eq.published'],
        ['start_date', `lt.${addDays(sunKey, 1)}T00:00:00+00:00`],
        ['start_date', `gte.${addDays(monKey, -14)}T00:00:00+00:00`],
    ], 'start_date.asc');
    const out = [];
    // 資料庫的 start_date 存的是「台灣時間的日期＋時間」（以 +00 儲存），所以直接用文字切，不做時區換算（跟月曆網站、提醒程式一樣）
    const clean = (t) => String(t || '').replace(/\s*\[(?:TBD_START_TIME|END_TIME:[^\]]*)\]/g, '').trim();
    for (const r of rows) {
        const raw = String(r.start_date || '').replace(' ', 'T');
        const startKey = raw.slice(0, 10);
        const endKey = r.end_date && String(r.end_date).slice(0, 10) > startKey ? String(r.end_date).slice(0, 10) : startKey;
        if (endKey < monKey || startKey > sunKey) continue;            // 跟這週沒有重疊
        const tbd = String(r.lineup || '').includes('[TBD_START_TIME]');
        const hhmm = raw.slice(11, 16);
        const time = tbd ? '時間未定' : (hhmm && hhmm !== '00:00' ? hhmm : '');
        out.push({ startKey, endKey, time, title: clean(r.title), lineup: clean(r.lineup), venue: r.mp_venues?.name || '', county: r.mp_venues?.county || '', sort: raw });
    }
    out.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
    return out;
}

// ---------- 畫圖（版型 C：卡片式） ----------
const css = `*{box-sizing:border-box;margin:0}body{margin:0;background:${NAVY}}
.pg{width:${W}px;height:${H}px;background:${NAVY};color:#fff;font-family:'Noto Sans CJK TC','Noto Sans TC','Noto Sans CJK JP',sans-serif;padding:110px 70px 90px;display:flex;flex-direction:column;overflow:hidden}
.brand{font-size:30px;letter-spacing:6px;color:${GOLD};font-weight:700}
.h1{font-size:112px;font-weight:900;line-height:1.15;margin-top:22px}
.sub{font-size:36px;color:${TXT};margin-top:14px}
.cards{margin-top:50px;flex:none}
.card{background:#ffffff0d;border-left:10px solid ${GOLD};border-radius:10px;padding:28px 34px;margin-bottom:24px;flex:none}
.top{display:flex;justify-content:space-between;align-items:baseline;gap:16px}
.date{font-size:34px;color:${GOLD};font-weight:800}
.pill{font-size:26px;color:${NAVY};background:${GOLD};padding:4px 16px;border-radius:30px;font-weight:700;flex:none}
.name{font-size:48px;font-weight:800;line-height:1.25;margin-top:10px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.lineup{font-size:32px;line-height:1.4;color:${TXT};margin-top:10px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.venue{font-size:28px;color:${TXT};margin-top:10px}
.foot{margin-top:auto;border-top:2px solid ${GOLD}55;padding-top:30px;display:flex;justify-content:space-between;font-size:30px;color:${TXT}}
.foot b{color:${GOLD}}`;

function cardHtml(e) {
    // 日期寫法：有開演時間 → 「12/31（週四） 20:00」（就算跨夜、資料庫有結束日也一樣）；
    // 沒有時間、而且真的橫跨多天 → 寫兩個日期「12/31（週四）– 1/1（週五）」
    const wk = (k) => `${md(k)}（週${WD[dowOfKey(k)]}）`;
    const known = e.time && e.time !== '時間未定';
    let date;
    if (known) date = `${wk(e.startKey)}  ${e.time}`;
    else if (e.endKey !== e.startKey) date = `${wk(e.startKey)}– ${wk(e.endKey)}${e.time ? '  ' + e.time : ''}`;
    else date = `${wk(e.startKey)}${e.time ? '  ' + e.time : ''}`;
    // 第一行：活動名稱；第二行：陣容（若跟活動名稱只是同樣的名字拆開寫，就不重複）
    const nz = (x) => String(x).toLowerCase().replace(/[\s（）()]/g, '');
    const title = e.title || e.lineup;
    const redundant = !e.lineup || !e.title || nz(e.lineup) === nz(e.title) || e.lineup.split(/[,，、]/).every((b) => nz(e.title).includes(nz(b)));
    const lineupLine = redundant ? '' : `<div class="lineup">${esc(e.lineup)}</div>`;
    return `<div class="card"><div class="top"><div class="date">${esc(date)}</div>${e.county ? `<div class="pill">${esc(e.county)}</div>` : ''}</div><div class="name">${esc(title)}</div>${lineupLine}${e.venue ? `<div class="venue">${esc(e.venue)}</div>` : ''}</div>`;
}
const pageHtml = (cards, sub) => `<style>${css}</style><div class="pg"><div class="brand">THE METAL SCROLL ｜ 金屬卷軸</div><div class="h1">本週金屬演出</div><div class="sub">${esc(sub)}</div><div class="cards">${cards}</div><div class="foot"><span>完整場次、售票連結看月曆</span><b>LINE @328zhpyy</b></div></div>`;

async function render(events, monKey, sunKey) {
    const range = `${md(monKey)}（一）– ${md(sunKey)}（日）｜本週 ${events.length} 場`;
    const browser = await chromium.launch();
    const pg = await browser.newPage({ viewport: { width: W, height: H } });
    // 第一輪：量每張卡片多高，再決定一張圖放幾場
    await pg.setContent(pageHtml(events.map(cardHtml).join(''), range));
    await pg.waitForTimeout(500);
    const m = await pg.evaluate(() => {
        const h = (s) => document.querySelector(s).getBoundingClientRect();
        const cards = [...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect().height + 24);
        return { cards, top: h('.cards').top, foot: h('.foot').height };
    });
    const avail = H - 90 - m.foot - 30 - m.top;                          // 卡片區可用高度
    const pages = []; let cur = [], used = 0;
    m.cards.forEach((ch, i) => { if (cur.length && used + ch > avail) { pages.push(cur); cur = []; used = 0; } cur.push(i); used += ch; });
    if (cur.length) pages.push(cur);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const files = [];
    for (let p = 0; p < pages.length; p++) {
        const sub = pages.length > 1 ? `${range}（第 ${p + 1}/${pages.length} 張）` : range;
        await pg.setContent(pageHtml(pages[p].map((i) => cardHtml(events[i])).join(''), sub));
        await pg.waitForTimeout(400);
        const over = await pg.evaluate(() => document.querySelector('.cards').getBoundingClientRect().bottom > document.querySelector('.foot').getBoundingClientRect().top);
        if (over) console.warn(`警告：第 ${p + 1} 張內容可能碰到底部`);
        let file = path.join(OUT_DIR, `${monKey}-${p + 1}.png`);
        await pg.screenshot({ path: file });
        if (fs.statSync(file).size > 900 * 1024) {                       // LINE 預覽圖限制 1MB
            fs.unlinkSync(file); file = path.join(OUT_DIR, `${monKey}-${p + 1}.jpg`);
            await pg.screenshot({ path: file, type: 'jpeg', quality: 90 });
        }
        files.push(file);
    }
    await browser.close();
    return files;
}

// ---------- 送 LINE（只送給管理員） ----------
async function pushMessages(to, messages) {
    const res = await fetch('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env('LINE_CHANNEL_ACCESS_TOKEN'), 'X-Line-Retry-Key': crypto.randomUUID() },
        body: JSON.stringify({ to, messages }), signal: AbortSignal.timeout(20000),
    });
    return { ok: res.ok, status: res.status, body: res.ok ? '' : (await res.text()).slice(0, 300) };
}
async function waitUntilLive(urls, maxMs = 8 * 60e3) {                 // 等 GitHub Pages 把圖片發布出來
    const t0 = Date.now();
    for (const u of urls) {
        for (;;) {
            try { const r = await fetch(u + '?t=' + Date.now(), { method: 'HEAD', signal: AbortSignal.timeout(15000) }); if (r.ok) break; } catch { /* 再試 */ }
            if (Date.now() - t0 > maxMs) return false;
            await new Promise((r) => setTimeout(r, 15000));
        }
    }
    return true;
}

async function main() {
    const monKey = weekStartKey(), sunKey = addDays(monKey, 6);
    const events = await loadEvents(monKey, sunKey);
    console.log(`週期 ${monKey} ~ ${sunKey}，已上架的演出 ${events.length} 場`);
    if (!events.length) {
        const msg = `📅 ${md(monKey)}–${md(sunKey)} 這週月曆上沒有已上架的演出，所以沒有產生圖片。\n（如果有場次還在待審核，審核上架後可以到 GitHub 手動執行「weekly-poster」）`;
        if (!DRY_RUN && adminLineIds().length) await notifyAdmins(msg); else console.log(msg);
        return;
    }
    const files = await render(events, monKey, sunKey);
    fs.writeFileSync(path.join(OUT_DIR, 'list.json'), JSON.stringify(files.map((f) => path.basename(f))));
    console.log('已產生：' + files.join(', '));
    if (DRY_RUN) { console.log('試跑：不送 LINE，不發布。圖片在 Artifacts 下載。'); return; }
    if (env('SKIP_SEND') === 'true') return;                             // 第一階段（發布圖片）結束，送 LINE 在發布之後
}

async function send() {
    const monKey = weekStartKey(), sunKey = addDays(monKey, 6);
    const names = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'list.json'), 'utf8'));
    const urls = names.map((n) => `${SITE_BASE}/weekly/${n}`);
    const ok = await waitUntilLive(urls);
    const head = `📅 本週（${md(monKey)}–${md(sunKey)}）金屬演出圖已準備好，共 ${names.length} 張。\n長按圖片 →「儲存」就能發限動。`;
    const ids = adminLineIds();
    if (!ok) { await notifyAdmins(`${head}\n但圖片還沒發布完成，請稍後到 GitHub → Actions → 這次的 weekly-poster 執行 → Artifacts 下載。`); return; }
    const msgs = [{ type: 'text', text: head }, ...urls.map((u) => ({ type: 'image', originalContentUrl: u, previewImageUrl: u }))];
    let sent = 0, failed = 0;
    for (let i = 0; i < ids.length; i++) {
        let good = true;
        for (let k = 0; k < msgs.length; k += 5) { const r = await pushMessages(ids[i], msgs.slice(k, k + 5)); if (!r.ok) { good = false; console.log(`LINE 失敗（第 ${i + 1} 位管理員）${r.status} ${r.body}`); break; } }
        good ? sent++ : failed++;
    }
    console.log(`LINE：已送出 ${sent} 位、失敗 ${failed} 位（共 ${ids.length} 位管理員）`);
}

if (process.argv[2] === 'send') await send(); else await main();
