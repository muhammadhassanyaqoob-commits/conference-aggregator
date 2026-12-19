/**
 * notify.mjs — send keyword-matched conference digests
 *
 * Reads the crawl store, finds conferences collected in the last N days,
 * matches them against each subscriber's keywords, and mails the matches
 * with Brevo transactional email.
 *
 * Env:
 *   SUPABASE_URL           https://<project>.supabase.co
 *   SUPABASE_SERVICE_KEY   service_role key (server-side only, never in the page)
 *   BREVO_API_KEY          Brevo v3 API key
 *   MAIL_FROM              verified sender address in Brevo
 *   MAIL_FROM_NAME         optional display name
 *   SITE_URL               optional, defaults to the GitHub Pages URL
 *
 * Usage: node notify.mjs [--dry] [--days 2]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SITE = (process.env.SITE_URL || 'https://muhammadhassanyaqoob-commits.github.io/conference-aggregator/').replace(/\/?$/, '/');
const DRY = process.argv.includes('--dry');
const daysArg = process.argv.indexOf('--days');
const DAYS = daysArg > -1 ? Math.max(1, parseInt(process.argv[daysArg + 1], 10) || 2) : 2;
const MAX_PER_SUB = 10;
const MAX_SENDS = 250;

const ENV = {
  url: process.env.SUPABASE_URL,
  service: process.env.SUPABASE_SERVICE_KEY,
  brevo: process.env.BREVO_API_KEY,
  from: process.env.MAIL_FROM,
  name: process.env.MAIL_FROM_NAME || 'Conference Alerts'
};
const missing = Object.entries(ENV).filter(([k, v]) => !v && k !== 'name').map(([k]) => k);
if (!DRY && missing.length) {
  console.log(`notify: skipped — missing env ${missing.join(', ')}`);
  process.exit(0);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- new conferences ---------- */
const store = JSON.parse(fs.readFileSync(path.join(DIR, 'data', 'conferences.json'), 'utf8'));
const cutoff = new Date(Date.now() - DAYS * 864e5).toISOString().slice(0, 10);
const fresh = (store.conferences || []).filter(c => (c.firstSeen || '') >= cutoff && c.end >= new Date().toISOString().slice(0, 10));
console.log(`notify: ${fresh.length} conference(s) collected since ${cutoff} (store total ${(store.conferences || []).length})`);
if (!fresh.length) {
  console.log('notify: nothing new — no mail sent');
  process.exit(0);
}

/* ---------- keyword matching ---------- */
const STOP = new Set(['技术', '方法', '系统', '研究', '应用', '分析', '理论', '设计', '科学', '工程', '管理', '发展', '问题', 'and', 'the', 'for', 'with', 'system', 'systems', 'study', 'research', 'analysis', 'methods', 'applications']);
function tokens(kw) {
  return String(kw).toLowerCase()
    .split(/[与和及、,，;；/|\s()（）]+/)
    .map(s => s.trim())
    .filter(s => {
      if (!s || STOP.has(s)) return false;
      const cjk = /[\u4e00-\u9fa5]/.test(s);
      return cjk ? s.length >= 2 : s.length >= 4;
    });
}
function textOf(c) {
  return [c.title, c.en, c.org, c.city, c.loc, (c.idx || []).join(' ')].filter(Boolean).join(' ').toLowerCase();
}
function scoreConf(conf, sub) {
  const hay = textOf(conf);
  const hits = [];
  for (const kw of sub.keywords || []) {
    const k = String(kw).trim();
    if (!k) continue;
    if (hay.includes(k.toLowerCase())) { hits.push(k); continue; }
    const parts = tokens(k);
    if (parts.some(p => hay.includes(p))) hits.push(k);
  }
  const bonus = sub.discipline && conf.cid === sub.discipline ? 0.5 : 0;
  return { score: hits.length + bonus, hits };
}

/* ---------- subscribers ---------- */
async function getSubs() {
  const url = `${ENV.url.replace(/\/+$/, '')}/rest/v1/subscribers?status=eq.active&select=id,email,name,discipline,keywords,lang,token,last_notified_at&limit=2000`;
  const r = await fetch(url, { headers: { apikey: ENV.service, Authorization: `Bearer ${ENV.service}` } });
  if (!r.ok) throw new Error(`supabase ${r.status}: ${await r.text()}`);
  return r.json();
}

/* ---------- email ---------- */
function fmtDate(s) { return s || ''; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m])); }

function buildMail(sub, items) {
  const en = sub.lang === 'en';
  const unsub = `${SITE}#/unsubscribe?token=${sub.token}`;
  const rows = items.map(({ c, hits }) => `
    <tr>
      <td style="padding:12px 10px;border-bottom:1px solid #e7edf4;vertical-align:top">
        <a href="${SITE}#/detail/${c.id}" style="color:#12558f;font-weight:600;text-decoration:none;font-size:14px">${esc(en ? (c.en || c.title) : c.title)}</a>
        ${c.en && !en ? `<div style="color:#8a9aab;font-size:12px;margin-top:3px">${esc(c.en)}</div>` : ''}
        <div style="color:#5b6c7e;font-size:12.5px;margin-top:6px">
          ${esc(fmtDate(c.start))}${c.end && c.end !== c.start ? ' – ' + esc(fmtDate(c.end)) : ''}
          ${c.city || c.loc ? ' · ' + esc(en ? (c.city || c.loc) : ((c.city || '') + (c.loc ? ' ' + (c.loc === c.city ? '' : c.loc) : '')).trim()) : ''}
          ${c.deadline ? ' · ' + (en ? 'deadline ' : '截稿 ') + esc(c.deadline) : ''}
        </div>
        <div style="font-size:11.5px;color:#8a9aab;margin-top:5px">${en ? 'matched' : '匹配'}: ${esc(hits.slice(0, 3).join(', '))}</div>
      </td>
    </tr>`).join('');

  const subject = en
    ? `${items.length} new conference${items.length > 1 ? 's' : ''} in your field`
    : `你关注的领域新增 ${items.length} 场会议`;

  const intro = sub.last_notified_at
    ? (en ? 'New since the last digest:' : '自上次汇总以来新增：')
    : (en ? 'Thanks for subscribing. Here is your first digest:' : '感谢订阅，这是你的第一封汇总：');

  const html = `<!doctype html><html><body style="margin:0;background:#f5f8fb;font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;color:#26394b">
  <div style="max-width:620px;margin:0 auto;padding:20px 14px">
    <div style="background:#0d3c66;color:#fff;border-radius:8px 8px 0 0;padding:16px 20px">
      <div style="font-size:15px;font-weight:600">${en ? 'Conference alerts' : '会议订阅提醒'}</div>
      <div style="font-size:12px;opacity:.75;margin-top:3px">${en ? 'ScienceNet meetings channel · free daily digest' : '科学网会议频道 · 免费每日汇总'}</div>
    </div>
    <div style="background:#fff;padding:18px 20px;border:1px solid #e7edf4;border-top:0">
      <p style="font-size:13.5px;color:#41556a;margin:0 0 6px">${esc(en ? `Hi ${sub.name || 'there'},` : `${sub.name || '你好'}：`)}</p>
      <p style="font-size:13.5px;color:#41556a;margin:0 0 14px">${intro}</p>
      <table style="width:100%;border-collapse:collapse">${rows}</table>
      <p style="font-size:13px;margin:16px 0 0"><a href="${SITE}#/list" style="color:#12558f">${en ? 'Browse all conferences →' : '查看全部会议 →'}</a></p>
    </div>
    <div style="padding:14px 4px;font-size:11.5px;color:#8a9aab;line-height:1.7">
      ${en
        ? `You receive this because you subscribed to conference alerts with keywords. <a href="${unsub}" style="color:#8a9aab">Unsubscribe</a>.`
        : `你收到这封邮件是因为订阅了按关键词匹配的会议提醒。<a href="${unsub}" style="color:#8a9aab">退订</a>。`}
    </div>
  </div></body></html>`;

  const text = items.map(({ c, hits }) => `- ${c.title} (${c.start}${c.end !== c.start ? ' – ' + c.end : ''}${c.city ? ', ' + c.city : ''})  [${hits.join(', ')}]\n  ${SITE}#/detail/${c.id}`).join('\n');

  return { subject, html, text, unsub };
}

async function sendBrevo(sub, mail) {
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': ENV.brevo, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: ENV.from, name: ENV.name },
      to: [{ email: sub.email, name: sub.name || undefined }],
      subject: mail.subject,
      htmlContent: mail.html,
      textContent: mail.text,
      headers: { 'List-Unsubscribe': `<${mail.unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    })
  });
  if (!r.ok) {
    const body = await r.text();
    const err = new Error(`brevo ${r.status}: ${body.slice(0, 300)}`);
    err.status = r.status;
    throw err;
  }
  return r.json().catch(() => ({}));
}

async function markSent(id) {
  const url = `${ENV.url.replace(/\/+$/, '')}/rest/v1/subscribers?id=eq.${id}`;
  await fetch(url, {
    method: 'PATCH',
    headers: {
      apikey: ENV.service,
      Authorization: `Bearer ${ENV.service}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal'
    },
    body: JSON.stringify({ last_notified_at: new Date().toISOString() })
  });
}

/* ---------- main ---------- */
const subs = DRY ? [{ id: 'dry', email: 'demo@example.com', name: 'Demo', discipline: 5, keywords: ['machine learning', '人工智能', '钙钛矿'], lang: 'zh', token: '00000000-0000-0000-0000-000000000000', last_notified_at: null }] : await getSubs();
console.log(`notify: ${subs.length} active subscriber(s)`);

let sent = 0, skipped = 0, failed = 0;
for (const sub of subs) {
  if (sent >= MAX_SENDS) { console.log('notify: send cap reached'); break; }
  const scored = fresh
    .map(c => ({ c, ...scoreConf(c, sub) }))
    .filter(x => x.score >= 1 && x.hits.length > 0)
    .sort((a, b) => b.score - a.score || (a.c.start < b.c.start ? -1 : 1))
    .slice(0, MAX_PER_SUB);

  if (!scored.length) { skipped++; continue; }

  if (DRY) {
    console.log(`\n[dry] ${sub.email} — ${scored.length} match(es)`);
    scored.forEach(x => console.log(`   ${x.c.start}  ${x.c.title}  [${x.hits.join(', ')}]`));
    sent++;
    continue;
  }

  try {
    const mail = buildMail(sub, scored);
    await sendBrevo(sub, mail);
    await markSent(sub.id);
    sent++;
    console.log(`  sent → ${sub.email} (${scored.length})`);
  } catch (e) {
    failed++;
    console.error(`  FAILED ${sub.email}: ${e.message}`);
    if (e.status === 429) await sleep(3000);
  }
  await sleep(220);
}
console.log(`notify done: ${sent} sent, ${skipped} without match, ${failed} failed`);
