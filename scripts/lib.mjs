// 共用小工具（不需要安裝任何套件，Node 20 內建 fetch 就夠用）
import { randomUUID } from 'node:crypto';

export const env = (key, fallback = '') => String(process.env[key] ?? fallback).trim();
export const DRY_RUN = env('DRY_RUN', 'false').toLowerCase() === 'true';

const SUPABASE_URL = env('SUPABASE_URL').replace(/\/+$/, '');
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const LINE_API = env('LINE_API_BASE', 'https://api.line.me').replace(/\/+$/, '');

export function requireEnv(names) {
    const missing = names.filter((n) => !env(n));
    if (missing.length) {
        console.error('缺少設定（GitHub Secrets）：' + missing.join(', '));
        process.exit(1);
    }
}

// ---------- Supabase（直接呼叫 REST，不用額外套件） ----------
function sbHeaders(extra) {
    const h = { apikey: SERVICE_KEY, 'Content-Type': 'application/json', ...(extra || {}) };
    // 舊版 service_role 金鑰是 JWT（eyJ 開頭），需要放在 Authorization；新版 sb_secret_ 金鑰只放 apikey
    if (SERVICE_KEY.startsWith('eyJ')) h.Authorization = 'Bearer ' + SERVICE_KEY;
    return h;
}

export function qs(pairs) {
    const p = new URLSearchParams();
    for (const [k, v] of pairs) p.append(k, v);
    return p.toString();
}

export async function sbRequest(method, table, { query, body, prefer } = {}) {
    const url = SUPABASE_URL + '/rest/v1/' + table + (query ? '?' + query : '');
    const res = await fetch(url, {
        method,
        headers: sbHeaders(prefer ? { Prefer: prefer } : {}),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Supabase ${method} ${table} -> ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
}

// 一頁一頁讀完整張表（預設每頁 1000 筆）
export async function sbSelectAll(table, pairs, orderBy) {
    const out = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
        const rows = await sbRequest('GET', table, {
            query: qs([...pairs, ['order', orderBy], ['limit', String(pageSize)], ['offset', String(offset)]]),
        });
        out.push(...rows);
        if (rows.length < pageSize) break;
    }
    return out;
}

// ---------- 台灣日期 ----------
const TZ = 'Asia/Taipei';

export function taipeiToday() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function addDays(dateStr, n) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return t.toISOString().slice(0, 10);
}

export function weekdayZh(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return '日一二三四五六'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function taipeiParts(dateObj) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(dateObj);
    const get = (t) => parts.find((p) => p.type === t).value;
    return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

// ---------- 文字正規化（規則與後台 admin.html 的重複偵測一致） ----------
export function normalizeTitle(str) {
    return String(str || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\s　\-_~～—–｜|／/、，,。．.·•!！?？:：;；'"＂'‘’“”()（）【】\[\]《》〈〉「」『』#＃@＠&＆+＋*＊]+/g, '')
        .trim();
}

export function normalizeCounty(str) {
    return normalizeTitle(str).replace(/台/g, '臺');
}

export const COUNTIES = [
    '台北市', '新北市', '桃園市', '台中市', '台南市', '高雄市', '基隆市', '新竹市', '新竹縣', '苗栗縣', '彰化縣',
    '南投縣', '雲林縣', '嘉義市', '嘉義縣', '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣',
];

const COUNTY_EN = [
    ['new taipei', '新北市'], ['taipei', '台北市'], ['taoyuan', '桃園市'], ['taichung', '台中市'], ['tainan', '台南市'],
    ['kaohsiung', '高雄市'], ['keelung', '基隆市'], ['hsinchu', '新竹市'], ['miaoli', '苗栗縣'], ['changhua', '彰化縣'],
    ['yilan', '宜蘭縣'], ['hualien', '花蓮縣'], ['taitung', '台東縣'], ['pingtung', '屏東縣'], ['chiayi', '嘉義市'],
];

const COUNTY_SHORT = [
    ['新北', '新北市'], ['台北', '台北市'], ['桃園', '桃園市'], ['台中', '台中市'], ['台南', '台南市'], ['高雄', '高雄市'],
    ['基隆', '基隆市'], ['苗栗', '苗栗縣'], ['彰化', '彰化縣'], ['南投', '南投縣'], ['雲林', '雲林縣'], ['屏東', '屏東縣'],
    ['宜蘭', '宜蘭縣'], ['花蓮', '花蓮縣'], ['台東', '台東縣'], ['澎湖', '澎湖縣'],
];

// 從一段文字裡找出縣市，找不到回傳 null。回傳一律用「台」字寫法（和投稿表單一致）
export function findCounty(text) {
    const t = String(text || '').normalize('NFKC').replace(/臺/g, '台');
    for (const c of COUNTIES) if (t.includes(c)) return c;
    const lower = t.toLowerCase();
    for (const [en, zh] of COUNTY_EN) if (lower.includes(en)) return zh;
    // 簡稱（「台北 PIPE Live Music」這種寫法）。新竹、嘉義有市有縣，簡稱分不出來，所以不收
    for (const [short, zh] of COUNTY_SHORT) if (t.includes(short)) return zh;
    return null;
}

// ---------- LINE ----------
export async function linePush(to, text) {
    const token = env('LINE_CHANNEL_ACCESS_TOKEN');
    try {
        const res = await fetch(LINE_API + '/v2/bot/message/push', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
                'X-Line-Retry-Key': randomUUID(),
            },
            body: JSON.stringify({ to, messages: [{ type: 'text', text: String(text).slice(0, 4900) }] }),
            signal: AbortSignal.timeout(20000),
        });
        const body = res.ok ? '' : (await res.text()).slice(0, 300);
        return { ok: res.ok, status: res.status, body };
    } catch (err) {
        return { ok: false, status: 0, body: String(err.message || err) };
    }
}

// ---------- 管理員 LINE 名單 ----------
// 所有「給管理員的 LINE 通知」（爬蟲摘要、每週活動、之後新增的功能）都從這裡走。
// 名單存在 GitHub Secret ADMIN_LINE_USER_ID：一個或多個 LINE userId，用逗號隔開（例如 Uaaa,Ubbb）。
// 以後要新增或移除管理員，只要改那個 Secret，不用改任何程式。
export function adminLineIds() {
    const seen = new Set();
    return String(env('ADMIN_LINE_USER_ID') || '').split(/[,\s]+/).map((x) => x.trim()).filter((x) => x && !seen.has(x) && seen.add(x));
}

// 把同一則訊息分別送給每一位管理員。回傳 { sent, failed, total }；不會因為其中一位失敗就整個中斷。
export async function notifyAdmins(text) {
    const ids = adminLineIds();
    let sent = 0, failed = 0;
    for (let i = 0; i < ids.length; i++) {
        const r = await linePush(ids[i], text);
        if (r.ok) sent++; else { failed++; console.log(`LINE 通知失敗（第 ${i + 1} 位管理員）${r.status} ${r.body}`); }
    }
    return { sent, failed, total: ids.length };
}

// 這個月還剩幾則可以主動推播；查不到就回傳 null
export async function lineQuota() {
    const headers = { Authorization: 'Bearer ' + env('LINE_CHANNEL_ACCESS_TOKEN') };
    try {
        const [q, c] = await Promise.all([
            fetch(LINE_API + '/v2/bot/message/quota', { headers, signal: AbortSignal.timeout(15000) }),
            fetch(LINE_API + '/v2/bot/message/quota/consumption', { headers, signal: AbortSignal.timeout(15000) }),
        ]);
        if (!q.ok || !c.ok) return null;
        const quota = await q.json();
        const used = (await c.json()).totalUsage;
        if (quota.type === 'none') return { limit: Infinity, used, remaining: Infinity };
        return { limit: quota.value, used, remaining: quota.value - used };
    } catch {
        return null;
    }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
