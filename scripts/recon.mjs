// 勘查工具（只讀、手動執行）：用瀏覽器打開指定網頁，印出「渲染後的內容」與「頁面背後呼叫的資料接口」，
// 讓我們知道該怎麼寫爬蟲。遵守 robots.txt、誠實的 User-Agent、只開 RECON_HOSTS 允許的網站、最多 4 頁。
import { appendFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { robotsAllowed } from './scrape.mjs';

const UA = 'MetalScrollBot/1.0 (+https://themetalscrolltw.github.io/metal-scroll-calendar/; recon) Chrome/120';
const urls = String(process.env.RECON_URLS || '').split(/\s+/).filter(Boolean).slice(0, 4);
const hosts = String(process.env.RECON_HOSTS || 'go.fansi.me').split(/[\s,]+/).filter(Boolean);
// 活動連結的網址特徵（FANSI GO 是 /events/，Ticket Plus 遠大可填 /activity/；可用空格分多個）
const linkHints = String(process.env.RECON_LINK_HINTS || '/events/').split(/[\s,]+/).filter(Boolean).slice(0, 5);
const HINT_SEL = linkHints.map((h) => 'a[href*="' + h.replace(/["\\]/g, '') + '"]').join(',');
const out = [];
const log = (s = '') => { out.push(s); console.log(s); };
const cut = (s, n) => String(s || '').slice(0, n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function showRobots(origin) {
    try {
        const res = await fetch(origin + '/robots.txt', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
        const t = res.ok ? await res.text() : '';
        log(`## robots.txt（${origin}）HTTP ${res.status}`);
        log('```\n' + (cut(t, 3000) || '（沒有內容或讀取失敗）') + '\n```');
    } catch (err) {
        log(`## robots.txt 讀取失敗：${cut(err.message, 80)}`);
    }
}

async function main() {
    if (!urls.length) { log('沒有給網址（RECON_URLS）'); return; }
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ userAgent: UA, locale: 'zh-TW', viewport: { width: 1280, height: 900 } });
    const shownRobots = new Set();
    for (const url of urls) {
        const u = new URL(url);
        if (!hosts.includes(u.hostname)) { log(`## 略過 ${u.hostname}：不在允許名單 RECON_HOSTS`); continue; }
        if (!shownRobots.has(u.origin)) { shownRobots.add(u.origin); await showRobots(u.origin); }
        // 去掉追蹤參數再開
        for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
        if (!(await robotsAllowed(u.href))) { log(`## ⛔ robots.txt 不允許讀取：${u.href}（不會讀取）`); continue; }

        log(`\n# 頁面：${u.href}`);
        const page = await ctx.newPage();
        const calls = [];
        page.on('response', async (res) => {
            try {
                const req = res.request();
                const t = req.resourceType();
                if (t !== 'xhr' && t !== 'fetch') return;
                const ct = res.headers()['content-type'] || '';
                let sample = '';
                if (/json|text/i.test(ct)) sample = cut(await res.text(), 1500);
                calls.push({ method: req.method(), status: res.status(), url: cut(res.url(), 220), ct: cut(ct, 40), sample });
            } catch { /* 忽略 */ }
        });
        try {
            await page.goto(u.href, { waitUntil: 'networkidle', timeout: 45000 });
        } catch (err) { log(`載入逾時或失敗：${cut(err.message, 100)}（仍會印出目前看到的內容）`); }
        await sleep(2500);
        // 列表頁：往下捲幾次，看看會不會載入更多
        const counts = [];
        for (let i = 0; i < 3; i++) {
            counts.push(await page.evaluate((sel) => new Set([...document.querySelectorAll(sel)].map((a) => a.href)).size, HINT_SEL));
            await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
            await sleep(2000);
        }
        const info = await page.evaluate((sel) => ({
            title: document.title,
            text: document.body ? document.body.innerText : '',
            metas: [...document.querySelectorAll('meta')].map((m) => (m.getAttribute('property') || m.getAttribute('name') || '') + '=' + (m.getAttribute('content') || '')).filter((x) => x.length > 2 && !x.startsWith('=')),
            ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent),
            links: [...new Set([...document.querySelectorAll(sel)].map((a) => a.href))],
            scripts: [...document.querySelectorAll('script:not([src])')].map((s) => s.textContent).filter((t) => /__NEXT_DATA__|__NUXT__|window\.__|INITIAL_STATE/.test(t)).map((t) => t.slice(0, 300)),
        }), HINT_SEL);
        log(`標題：${cut(info.title, 120)}`);
        log(`活動連結數（每次往下捲後）：${counts.join(' → ')}，最終 ${info.links.length}`);
        if (info.links.length) log('前 12 個活動連結：\n' + info.links.slice(0, 12).map((l) => '  ' + cut(l, 140)).join('\n'));
        log('\n## 頁面渲染後的文字（前 3500 字）\n```\n' + cut(info.text, 3500) + '\n```');
        log('## meta 標籤\n```\n' + cut(info.metas.join('\n'), 1800) + '\n```');
        log(`## JSON-LD：${info.ld.length ? '\n```\n' + cut(info.ld.join('\n'), 2000) + '\n```' : '無'}`);
        log(`## 內嵌狀態資料：${info.scripts.length ? '\n```\n' + info.scripts.join('\n---\n') + '\n```' : '無'}`);
        log(`## 頁面呼叫的資料接口（XHR／fetch）共 ${calls.length} 個`);
        for (const c of calls.slice(0, 25)) {
            log(`- ${c.method} ${c.status} ${c.ct}｜${c.url}`);
            if (c.sample && /json/i.test(c.ct)) log('  ```\n  ' + c.sample.replace(/\n/g, ' ').slice(0, 900) + '\n  ```');
        }
        await page.close();
        await sleep(3000);
    }
    await browser.close();
}

main().catch((err) => { log('勘查失敗：' + (err.stack || err)); process.exitCode = 1; }).finally(() => {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## 勘查結果\n\n<details open><summary>展開／收合</summary>\n\n' + out.join('\n') + '\n\n</details>\n');
});
