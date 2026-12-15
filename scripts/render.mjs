// 用瀏覽器（Playwright）打開「靠 JavaScript 才會顯示內容」的公開網頁。
// 只有設定 render:true 的來源才會用到；Playwright 是用到才載入的（沒裝也不影響其他來源）。
// 遵守 robots.txt 由呼叫端先檢查；這裡只負責開頁、等內容出現、回傳渲染後的 HTML。
import { sleep } from './lib.mjs';

export async function openBrowser(userAgent) {
    let chromium;
    try {
        ({ chromium } = await import('playwright'));
    } catch {
        return null; // 沒有安裝 Playwright
    }
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ userAgent, locale: 'zh-TW', viewport: { width: 1280, height: 900 } });
    return {
        async get(url, { scrolls = 0, loadMore = 0 } = {}) {
            const page = await ctx.newPage();
            try {
                const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 }).catch(async (err) => {
                    if (/Timeout/i.test(String(err.message))) return null; // 逾時：仍嘗試讀目前看到的內容
                    throw err;
                });
                const status = resp ? resp.status() : 200;
                if (resp && !resp.ok()) return { ok: false, status, text: '' };
                await sleep(2000);
                for (let i = 0; i < scrolls; i++) {
                    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
                    await sleep(1500);
                }
                // 有些網站底部會跳出 Cookie 視窗擋住按鈕：像一般訪客一樣按「全部拒絕」關掉（不同意追蹤）
                if (loadMore > 0) {
                    const rej = page.locator('button, a, [role=button]').filter({ hasText: /^\s*(全部拒絕|拒絕全部|Reject all)\s*$/i }).first();
                    if (await rej.count().catch(() => 0)) { await rej.click({ timeout: 3000 }).catch(() => {}); await sleep(800); }
                }
                // 「載入更多」：像一般訪客一樣一直按，直到按鈕消失或連結不再增加（最多 loadMore 次）
                let clicks = 0;
                if (loadMore > 0) {
                    const btnRe = /載入更多|加載更多|顯示更多|更多活動|load\s*more|show\s*more/i;
                    const countLinks = () => page.evaluate(() => document.querySelectorAll('a[href]').length).catch(() => 0);
                    let last = await countLinks();
                    let idle = 0;
                    for (let i = 0; i < loadMore; i++) {
                        const btn = page.locator('button, a, [role=button], div, span').filter({ hasText: btnRe }).last();
                        const target = (await page.locator('button, a, [role=button]').filter({ hasText: btnRe }).count())
                            ? page.locator('button, a, [role=button]').filter({ hasText: btnRe }).last() : btn;
                        if (!(await target.count()) || !(await target.isVisible().catch(() => false))) break;
                        try {
                            await target.scrollIntoViewIfNeeded({ timeout: 3000 });
                            await target.click({ timeout: 5000 });
                        } catch {
                            // 被其他東西擋住時，直接對按鈕送出點擊（等同用鍵盤按下去）
                            const ok = await target.evaluate((el) => { el.click(); return true; }).catch(() => false);
                            if (!ok) break;
                        }
                        clicks++;
                        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
                        await sleep(1500);
                        const now = await countLinks();
                        if (now <= last) { if (++idle >= 2) break; } else idle = 0; // 連續兩次按了都沒有新內容才停
                        last = now;
                    }
                }
                const html = (await page.content()).slice(0, 3_000_000);
                return { ok: true, status, text: html, finalUrl: page.url(), clicks };
            } catch (err) {
                return { ok: false, status: String(err.message || err).slice(0, 80), text: '' };
            } finally {
                await page.close().catch(() => {});
            }
        },
        async close() { await browser.close().catch(() => {}); },
    };
}
