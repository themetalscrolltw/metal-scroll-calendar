// 演出前 3 天 LINE 提醒
//  - 找出「台灣時間 今天 + 3 天」開演、且已上線（published）的場次
//  - 找出收藏這些場次、還沒提醒過的樂迷
//  - 同一位樂迷同一天只發「1 則」訊息（把多場合併），因為 LINE 輕用量方案每月只有 200 則
//  - 發送成功才標記 reminded_3d = true，不會重複發送
import { pathToFileURL } from 'node:url';
import { appendFileSync } from 'node:fs';
import {
    env, DRY_RUN, requireEnv, sbRequest, qs, taipeiToday, addDays, weekdayZh, linePush, lineQuota,
} from './lib.mjs';

export function buildReminderText(events) {
    const head = '【金屬卷軸】你收藏的演出 3 天後開演 🤘\n';
    const blocks = events.map((ev) => {
        const date = String(ev.start_date).slice(0, 10);
        const tbd = String(ev.lineup || '').includes('[TBD_START_TIME]');
        const time = tbd ? '時間未定' : String(ev.start_date).slice(11, 16);
        const venue = ev.mp_venues ? `${ev.mp_venues.county || ''}・${ev.mp_venues.name || ''}` : '場地未定';
        const link = ev.mp_event_sources && ev.mp_event_sources[0] ? ev.mp_event_sources[0].source_url : '';
        return [`◈ ${ev.title}`, `${date}（${weekdayZh(date)}）${time}`, venue, link].filter(Boolean).join('\n');
    });
    let text = head + '\n' + blocks.join('\n\n');
    if (text.length > 4800) {
        // 極少見：同一天收藏非常多場，超過 LINE 單則上限就截斷
        const kept = [];
        let len = head.length;
        for (const b of blocks) { if (len + b.length + 2 > 4600) break; kept.push(b); len += b.length + 2; }
        text = head + '\n' + kept.join('\n\n') + `\n\n…另有 ${blocks.length - kept.length} 場，請看月曆「我的星號」`;
    }
    return text;
}

async function main() {
    requireEnv(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
    if (!DRY_RUN) requireEnv(['LINE_CHANNEL_ACCESS_TOKEN']);
    const today = taipeiToday();
    const target = addDays(today, 3);
    console.log(`提醒檢查｜台灣今天 ${today}｜提醒 ${target} 開演的場次｜${DRY_RUN ? '試跑（不發送、不標記）' : '正式模式'}`);

    // start_date 存的是「台灣時間的日期＋時間」（以 +00 儲存），所以直接用日期字串比對
    const events = await sbRequest('GET', 'mp_events', {
        query: qs([
            ['select', 'id,title,lineup,start_date,mp_venues(name,county),mp_event_sources(source_url)'],
            ['status', 'eq.published'],
            ['start_date', 'gte.' + target + 'T00:00:00+00:00'],
            ['start_date', 'lt.' + addDays(target, 1) + 'T00:00:00+00:00'],
            ['order', 'start_date.asc'],
        ]),
    });
    if (!events.length) { console.log('這一天沒有已上線的場次，結束。'); return; }
    const eventById = new Map(events.map((e) => [String(e.id), e]));

    const stars = await sbRequest('GET', 'mp_user_stars', {
        query: qs([
            ['select', 'id,line_user_id,event_id'],
            ['reminded_3d', 'eq.false'],
            ['event_id', 'in.(' + events.map((e) => e.id).join(',') + ')'],
            ['order', 'created_at.asc'],
        ]),
    });
    if (!stars.length) { console.log(`有 ${events.length} 場開演，但沒有人還需要提醒，結束。`); return; }

    // 依樂迷分組：一人一則
    const byUser = new Map();
    for (const s of stars) {
        if (!byUser.has(s.line_user_id)) byUser.set(s.line_user_id, []);
        byUser.get(s.line_user_id).push(s);
    }
    const users = [...byUser.entries()];
    console.log(`要提醒 ${users.length} 位樂迷、共 ${stars.length} 筆收藏`);

    // 額度檢查：留一些額度給管理員通知
    const reserve = Number(env('LINE_RESERVE', '15'));
    let budget = Number(env('REMIND_MAX_PER_RUN', '50'));
    if (!DRY_RUN) {
        const quota = await lineQuota();
        if (quota) {
            budget = Math.max(0, quota.remaining - reserve);
            console.log(`LINE 本月額度：已用 ${quota.used} / ${quota.limit === Infinity ? '不限' : quota.limit}，可用於提醒 ${budget === Infinity ? '不限' : budget} 則`);
        } else {
            console.warn('查不到 LINE 額度，改用保守上限 ' + budget + ' 則');
        }
    }

    let sent = 0, failed = 0, skippedQuota = 0;
    const failReasons = {};
    for (const [lineUserId, rows] of users) {
        if (sent >= budget) { skippedQuota++; continue; }
        const text = buildReminderText(rows.map((r) => eventById.get(String(r.event_id))).filter(Boolean));
        if (DRY_RUN) {
            console.log(`\n--- 會發給 ${lineUserId.slice(0, 6)}… 的訊息 ---\n${text}`);
            sent++;
            continue;
        }
        const r = await linePush(lineUserId, text);
        if (!r.ok) {
            failed++;
            const reason = r.status === 400 ? '未加好友或已封鎖' : `HTTP ${r.status}`;
            failReasons[reason] = (failReasons[reason] || 0) + 1;
            console.warn(`  ✖ ${lineUserId.slice(0, 6)}… ${reason} ${r.body}`);
            if (r.status === 429) { console.warn('LINE 要求降低頻率，停止本次發送'); break; }
            continue;
        }
        sent++;
        try {
            await sbRequest('PATCH', 'mp_user_stars', {
                query: qs([['id', 'in.(' + rows.map((x) => x.id).join(',') + ')']]),
                body: { reminded_3d: true },
                prefer: 'return=minimal',
            });
        } catch (err) {
            console.error('  已發送但標記失敗（不影響使用者）：' + err.message);
        }
    }

    const line = `提醒結果：成功 ${sent}、失敗 ${failed}${Object.keys(failReasons).length ? '（' + Object.entries(failReasons).map(([k, v]) => `${k} ${v}`).join('、') + '）' : ''}、因額度略過 ${skippedQuota}`;
    console.log('\n' + line);
    if (env('GITHUB_STEP_SUMMARY')) appendFileSync(env('GITHUB_STEP_SUMMARY'), `## 開演前 3 天提醒（${target}）${DRY_RUN ? '・試跑' : ''}\n\n${line}\n`);

    const adminId = env('ADMIN_LINE_USER_ID');
    if (skippedQuota > 0 && !DRY_RUN && adminId) {
        await linePush(adminId, `【金屬卷軸】⚠ LINE 本月推播額度不足，今天有 ${skippedQuota} 位樂迷沒收到開演提醒。可考慮升級官方帳號方案。`);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => { console.error('提醒失敗：' + (err.stack || err)); process.exit(1); });
}
