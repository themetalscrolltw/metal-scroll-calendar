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
        async get(url, { scrolls = 0 } = {}) {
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
                const html = (await page.content()).slice(0, 3_000_000);
                return { ok: true, status, text: html, finalUrl: page.url() };
            } catch (err) {
                return { ok: false, status: String(err.message || err).slice(0, 80), text: '' };
            } finally {
                await page.close().catch(() => {});
            }
        },
        async close() { await browser.close().catch(() => {}); },
    };
}
