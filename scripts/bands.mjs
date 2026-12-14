// 用「樂團名稱」判斷一場演出是不是金屬／重型：
//   1. 先看你網站已上架的活動陣容（你自己審核過的，最可信）
//   2. 再看快取表 mp_band_genre（查過的結果，不重複查）
//   3. 再查 MusicBrainz（公開的音樂資料庫，官方 API、每秒最多 1 次）
//   4.（選用）Gemini 當最後一道判斷
// 查不到的樂團一律「不算金屬」並記在日誌裡，寧可漏掉也不亂收；最後所有結果仍只進待審核。
import { env, DRY_RUN, sbRequest, sbSelectAll, qs, sleep } from './lib.mjs';

const MB_UA = 'MetalScrollBot/1.0 ( https://themetalscrolltw.github.io/metal-scroll-calendar/ )';
export const METAL_TAG = /(metal|grindcore|deathcore|metalcore|doom|sludge|djent|thrash|hardcore|screamo|powerviolence|crust|mathcore|death\b|black\b)/i;
// 這些標籤單獨出現不算（例如 "black" 可能是別的意思），要搭配別的重型標籤
const WEAK_TAG = /^(death|black)$/i;

export function normBand(s) {
    return String(s || '').normalize('NFKC').toLowerCase().replace(/臺/g, '台')
        .replace(/[\s\-_.,'’"“”‘!?！？:：;；/／\\|()（）\[\]【】《》<>&+~·・]/g, '');
}

// ---------- 從頁面文字抓出演出陣容 ----------
const LINEUP_HEAD = /^(演出樂團|演出陣容|演出團體|演出名單|演出者|演出藝人|演出嘉賓|出演|出演者|陣容|LINE\s*-?\s*UP|Line\s*-?\s*up|Artists?|Bands?|Performers?)\s*[:：｜|]?\s*(.*)$/i;
const SECTION_STOP = /^(進場時間|入場時間|演出時間|開演|開場|票價|售票|購票|票務|演出地點|活動地點|地點|場地|活動資訊|活動介紹|活動簡介|活動說明|注意事項|購票須知|主辦|協辦|贊助|日期|時間|Date|Time|Venue|Location|Ticket|Price|DOORS|Doors|START|Start|關於|相關資訊|場次|座位|票區|演出內容|節目)/i;

function cleanBandName(s) {
    return String(s || '').replace(/^[>_\-–—•★☆●・*·\s]+/, '').replace(/\s+/g, ' ').replace(/[。.;；]+$/, '').trim();
}

const JUNK_LINE = /(NTD|TWD|\$|＄|\d\s*[AP]M\b|\d{1,2}:\d{2}|學生|預售|現場票|全票|優待|票價|售票|ADVANCE|DOOR\b)/i;

function splitBands(s) {
    return String(s || '')
        .split(/\s*(?:、|，|,|\/|／|＋|\+|\bw\/|\bwith\b|\s[xX×]\s)\s*/)
        .map(cleanBandName)
        .filter((n) => n.length >= 2 && n.length <= 60 && !JUNK_LINE.test(n) && !/^(and|more|special guest|guest|tba|tbc|嘉賓|更多|待公布|待定)$/i.test(n));
}

export function extractLineup(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(LINEUP_HEAD);
        if (!m) continue;
        if (m[2]) out.push(...splitBands(m[2]));
        let taken = 0;
        for (let j = i + 1; j < lines.length && taken < 25; j++) {
            const ln = lines[j];
            if (!ln) continue;
            if (SECTION_STOP.test(ln) || LINEUP_HEAD.test(ln)) break;
            if (ln.length > 70) break; // 長段落不是樂團名單
            out.push(...splitBands(ln));
            taken++;
        }
        if (out.length) break;
    }
    return [...new Set(out)].slice(0, 30);
}

// 陣容欄抓不到時，退而求其次：從標題猜「主角樂團」（例如 BORIS "PINK" 20TH → BORIS）
// 不像樂團名稱的字串（城市、場次、日期、活動用語）
const CITY = /^(台北|臺北|新北|桃園|新竹|台中|臺中|台南|臺南|高雄|基隆|嘉義|花蓮|宜蘭|屏東|taipei|taichung|taichung|tainan|kaohsiung|hsinchu|taoyuan|keelung|chiayi|hualien|yilan|新北市|台北市|台中市|高雄市)\s*(站|場|場次|專場|演出)?$/i;
export function isJunkBand(t) {
    const s = String(t).trim();
    const noCity = s.replace(/(台北|臺北|新北|桃園|新竹|台中|臺中|台南|臺南|高雄|基隆|嘉義|花蓮|宜蘭|屏東|taipei|taichung|tainan|kaohsiung|hsinchu|taoyuan|chung)/ig, '').replace(/[站場\s]/g, '');
    return !s || !noCity || JUNK_LINE.test(s) || /年終/.test(s) || /^[\d\s.\-/:()（）]+$/.test(s) || CITY.test(s) || /(站|場|場次|年終|粉絲見面會|線上購票|巡迴|專場|演唱會|音樂會|發片|系列)$/.test(s) ||
        /(線上購票|粉絲見面會|演唱會|音樂會)/.test(s);
}

export function bandFromTitle(title) {
    // 「« 活動名 » A、B、C」或「《活動名》A、B」：括號後面通常是參加的樂團
    const afterBracket = String(title || '').replace(/[・･]\s*線上購票.*$/, '').match(/[»》」』]\s*([^»》「『«《]+)$/);
    if (afterBracket) {
        const list = splitBands(afterBracket[1]).filter((n) => !isJunkBand(n));
        if (list.length) return list.slice(0, 8);
    }
    let t = String(title || '').replace(/[【\[][^】\]]*[】\]]/g, ' ').replace(/《[^》]*》/g, ' ').replace(/[「『“"][^」』”"]*[」』”"]/g, ' ');
    t = t.split(/\s+(?:live|tour|in\s+taipei|in\s+taiwan|asia|world|anniversary|\d+(?:st|nd|rd|th))\b|[（(:：｜|\-–—]/i)[0];
    t = cleanBandName(t);
    return t.length >= 2 && t.length <= 40 && !isJunkBand(t) ? [t] : [];
}

// ---------- 已知金屬樂團集合（你自己已上架活動的陣容） ----------
export async function loadKnownMetalBands() {
    const set = new Set();
    try {
        const rows = await sbSelectAll('mp_events', [['select', 'lineup'], ['status', 'eq.published']], 'id.asc');
        for (const r of rows) {
            const lineup = String(r.lineup || '').replace(/\[[A-Z_]+(?::[^\]]*)?\]/g, ' ');
            for (const n of splitBands(lineup)) set.add(normBand(n));
        }
    } catch (err) {
        console.warn('  （讀取已上架陣容失敗，略過）' + String(err.message || err).slice(0, 80));
    }
    return set;
}

// ---------- 快取表 ----------
export async function loadBandCache() {
    const map = new Map();
    let available = true;
    try {
        const rows = await sbSelectAll('mp_band_genre', [['select', 'name_norm,name,is_metal,genres,source,checked_at']], 'name_norm.asc');
        for (const r of rows) map.set(r.name_norm, r);
    } catch (err) {
        available = false;
        console.warn('  （找不到快取表 mp_band_genre，樂團判斷仍可運作，只是每次都要重查。請執行 band_genre.sql）');
    }
    return { map, available };
}

async function saveCache(cache, row) {
    cache.map.set(row.name_norm, row);
    if (DRY_RUN || !cache.available) return;
    try {
        await sbRequest('POST', 'mp_band_genre', { body: row, prefer: 'resolution=merge-duplicates,return=minimal' });
    } catch { /* 快取寫不進去不影響流程 */ }
}

// ---------- MusicBrainz ----------
export async function musicBrainzLookup(name) {
    const base = env('MUSICBRAINZ_BASE', 'https://musicbrainz.org').replace(/\/+$/, '');
    const q = 'artist:"' + name.replace(/["\\]/g, ' ') + '"';
    const res = await fetch(`${base}/ws/2/artist/?query=${encodeURIComponent(q)}&fmt=json&limit=5`, {
        headers: { 'User-Agent': MB_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error('MusicBrainz HTTP ' + res.status);
    const data = await res.json();
    const target = normBand(name);
    // 只接受「名稱完全相同」且分數夠高的結果（別名也算），避免同名不同團被誤判
    const hit = (data.artists || []).find((a) => (a.score ?? 0) >= 90 &&
        [a.name, a['sort-name'], ...((a.aliases || []).map((x) => x.name))].some((n) => normBand(n) === target));
    if (!hit) return { found: false, genres: [] };
    const tags = (hit.tags || []).filter((t) => (t.count ?? 0) >= 1).map((t) => String(t.name).toLowerCase());
    const strong = tags.filter((t) => METAL_TAG.test(t) && !WEAK_TAG.test(t));
    return { found: true, genres: tags.slice(0, 8), isMetal: strong.length > 0, mbName: hit.name };
}

// ---------- Gemini（選用）----------
async function geminiBand(name, budget) {
    const key = env('GEMINI_API_KEY');
    if (!key || !budget || budget.left <= 0) return null;
    budget.left -= 1;
    const prompt = `請判斷樂團／藝人「${name}」的主要曲風是否屬於重金屬或重型音樂（metal、metalcore、deathcore、hardcore、djent、thrash、death/black/doom metal、grindcore 等）。` +
        '如果你不認識這個團、或沒有把握，請回 null，不要猜。只輸出 JSON：{"is_metal":true|false|null,"genre":"一句話曲風"}';
    try {
        const base = env('GEMINI_API_BASE', 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
        const res = await fetch(`${base}/v1beta/models/${env('GEMINI_MODEL', 'gemini-2.5-flash')}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } }),
            signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) return null;
        const j = await res.json();
        const t = j.candidates && j.candidates[0] && j.candidates[0].content.parts[0].text;
        const o = JSON.parse(t);
        if (o.is_metal === true || o.is_metal === false) return { isMetal: o.is_metal, genre: String(o.genre || '').slice(0, 60) };
    } catch { /* 失敗就當作不知道 */ }
    return null;
}

// ---------- 判斷一批樂團 ----------
// ctx: { known:Set, cache:{map,available}, mbBudget:{left}, geminiBudget:{left}, mbDelayMs, lookup? }
export async function classifyBands(names, ctx) {
    const metal = [];
    const unknown = [];
    const notMetal = [];
    const recheckBefore = Date.now() - 90 * 86400000;
    for (const name of names) {
        const n = normBand(name);
        if (!n) continue;
        if (ctx.known.has(n)) { metal.push({ name, why: '已在你的網站陣容中出現過' }); continue; }
        const c = ctx.cache.map.get(n);
        if (c && (c.is_metal === true || new Date(c.checked_at).getTime() > recheckBefore)) {
            if (c.is_metal === true) metal.push({ name, why: `${c.source || '資料庫'}：${(c.genres || []).slice(0, 3).join('/') || 'metal'}` });
            else if (c.is_metal === false) notMetal.push(name);
            else unknown.push(name);
            continue;
        }
        // 需要線上查
        let row = null;
        let queried = false;
        if (ctx.mbBudget.left > 0) {
            ctx.mbBudget.left -= 1;
            queried = true;
            try {
                if (ctx.mbDelayMs) await sleep(ctx.mbDelayMs);
                const r = await (ctx.lookup || musicBrainzLookup)(name);
                if (r.found) { row = { is_metal: !!r.isMetal, genres: r.genres, source: 'MusicBrainz' }; if (ctx.stats) ctx.stats.found++; }
                else if (ctx.stats) ctx.stats.none++;
            } catch (err) {
                if (ctx.stats) ctx.stats.err++;
                console.warn(`  （MusicBrainz 查詢失敗：${name}｜${String(err.message || err).slice(0, 60)}）`);
            }
        }
        if (!row) {
            const g = await geminiBand(name, ctx.geminiBudget);
            if (g) row = { is_metal: g.isMetal, genres: g.genre ? [g.genre] : [], source: 'Gemini 判斷（請人工確認）' };
        }
        if (row) {
            await saveCache(ctx.cache, { name_norm: n, name: name.slice(0, 80), is_metal: row.is_metal, genres: row.genres, source: row.source, checked_at: new Date().toISOString() });
            if (row.is_metal) metal.push({ name, why: `${row.source}：${row.genres.slice(0, 3).join('/') || 'metal'}` });
            else notMetal.push(name);
        } else {
            unknown.push(name);
            // 查不到：也記一筆「不知道」，90 天內不重查，省額度
            if (queried) await saveCache(ctx.cache, { name_norm: n, name: name.slice(0, 80), is_metal: null, genres: [], source: '查無資料', checked_at: new Date().toISOString() });
        }
    }
    return { metal, unknown, notMetal };
}

export function makeBandContext(known, cache) {
    return {
        stats: { found: 0, none: 0, err: 0 },
        known, cache,
        mbBudget: { left: Number(env('MB_MAX_LOOKUPS', '60')) },
        geminiBudget: { left: Number(env('GEMINI_BAND_MAX_CALLS', '20')) },
        mbDelayMs: Number(env('MB_DELAY_MS', '1100')),
    };
}

// 開跑時用一個一定存在的樂團確認 MusicBrainz 查得到（只花 1 次查詢），讓你一眼看出「查不到」是正常還是連線有問題
export async function mbSelfTest() {
    try {
        const r = await musicBrainzLookup('Metallica');
        return r.found ? (r.isMetal ? '正常（Metallica → metal）' : '連得上，但標籤判斷異常（Metallica 沒被判為金屬）') : '連得上，但查不到 Metallica（異常）';
    } catch (err) {
        return '連線失敗：' + String(err.message || err).slice(0, 80);
    }
}
