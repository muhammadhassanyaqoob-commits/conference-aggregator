/**
 * crawl.mjs — daily conference collector
 * Sources: sciencenet (zh), WikiCFP (en), AI Deadlines (en)
 * Dependency-free Node 18+. Usage: node crawl.mjs [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(DIR, '..');
const HTML = path.join(PROJECT, 'sciencenet-meetings.html');
const DATA_DIR = path.join(DIR, 'data');
const STORE = path.join(DATA_DIR, 'conferences.json');
const CURATED = path.join(DATA_DIR, 'curated.json');
const CFG = JSON.parse(fs.readFileSync(path.join(DIR, 'sources.json'), 'utf8'));

const DRY = process.argv.includes('--dry');
const UA = 'Mozilla/5.0 (compatible; ConferenceAggregator/1.0; +local demo)';
const DELAY = CFG.limits.requestDelayMs || 700;

/* ---------- utils ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad2 = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const TODAY = isoOf(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return isoOf(d); };
const W_FROM = addDays(TODAY, CFG.window.fromDays);
const W_TO = addDays(TODAY, CFG.window.toDays);

const decode = s => String(s)
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d));
const strip = s => decode(s).replace(/<[^>]*>/g, ' ');
const tidy = s => strip(s).replace(/\s+/g, ' ').trim();

let reqCount = 0;
async function get(url, { referer } = {}) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', ...(referer ? { referer } : {}) },
        signal: AbortSignal.timeout(25000)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      reqCount++;
      return text;
    } catch (e) {
      if (attempt === 2) throw e;
      await sleep(1200);
    }
  }
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function parseEnDate(s) {
  const m = String(s).match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return '';
  const mo = MONTHS[m[1].toLowerCase()];
  return mo ? `${m[3]}-${pad2(mo)}-${pad2(+m[2])}` : '';
}

/* ---------- field mapping ---------- */
const FIELD_RULES = [
  [7, /clinical|oncolog|cancer|cardio|surg|nurs|medical|medicine|disease|patient|hospital|pharma|therap|radiolog|psychiatr|dental|医学|临床|肿瘤|护理|疾病|医院|药学|中医|口腔|心血管|神经|儿科|妇产|影像|麻醉|康复|公共卫生|流行病|预防医学|健康/i],
  [2, /biolog|life science|genom|neuro|cell|ecolog|agricultur|plant|food science|zoolog|botan|biochem|microbio|bioinformatics|生物|生命|基因|细胞|生态|农业|植物|动物|食品|微生物|免疫|蛋白|组学|林业|水产|兽医/i],
  [3, /geolog|earth|ocean|atmos|climate|remote sensing|geograph|geodes|seism|meteorolog|hydrolog|marine|gis\b|地质|地球|海洋|大气|气候|遥感|地理|测绘|地震|气象|水文|环境|灾害/i],
  [4, /chemis|molecular|catalys|polymer|material chemistry|electrochem|化学|催化|高分子|电化学|有机|无机|分析化学/i],
  [6, /physic|mathemat|statistic|optic|quantum|mechanic|acoustic|algebra|geometr|数学|物理|统计|光学|量子|力学|声学|天文/i],
  [8, /engineer|robot|manufactur|material|energy|power|electr|mechan|construction|civil|aerospace|automation|control|semiconductor|工程|机械|材料|能源|电力|电气|建筑|土木|航空|航天|自动化|控制|制造|机器人|半导体|交通|水利/i],
  [9, /management|economic|finance|business|education|social|humanit|law|policy|marketing|accounting|tourism|管理|经济|金融|教育|社会|法学|法律|政策|会计|营销|旅游|人文|历史|哲学|新闻|传播/i],
  [5, /comput|artificial intelligence|machine learning|deep learning|data|network|communicat|software|information|signal|vision|nlp|language processing|cyber|security|internet|iot|blockchain|计算机|人工智能|智能|数据|网络|通信|信息|软件|信号|视觉|语言处理|互联网|物联网|区块链|电子/i]
];
function fieldOf(text) {
  for (const [cid, re] of FIELD_RULES) if (re.test(text)) return cid;
  return 5;
}

/* ---------- place parsing ---------- */
const CN_PROVINCES = ['北京', '天津', '上海', '重庆', '河北', '山西', '辽宁', '吉林', '黑龙江', '江苏', '浙江', '安徽',
  '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '海南', '四川', '贵州', '云南', '陕西', '甘肃', '青海',
  '台湾', '内蒙古', '广西', '西藏', '宁夏', '新疆', '香港', '澳门'];
function splitCnPlace(raw) {
  let s = tidy(raw).replace(/\s+/g, '');
  if (!s) return { loc: '', city: '' };
  s = s.replace(/^中国[·,，]?/, '').split(/[·,，、\/|]/)[0] || s;
  for (const p of CN_PROVINCES) {
    if (s.startsWith(p)) {
      let city = s.slice(p.length) || p;
      city = city.replace(/市$/, '');
      if (city.length === 4 && city.slice(0, 2) !== city.slice(2)) city = city.slice(0, 2) + '·' + city.slice(2);
      return { loc: p, city };
    }
  }
  const m = s.match(/^([\u4e00-\u9fa5]{2,4}?)([\u4e00-\u9fa5]{2,10})$/);
  if (m) return { loc: m[1], city: m[2] };
  return { loc: s, city: s };
}
function cleanTitle(t) {
  return tidy(t)
    .replace(/[（(]\s*(第一轮|第二轮|第三轮)?\s*(征文)?(通知|公告)\s*[）)]/g, '')
    .replace(/(征文通知|会议通知|第一轮通知|第二轮通知|第三轮通知|通知)$/g, '')
    .replace(/\s+$/,'');
}
function splitEnPlace(raw) {
  const parts = tidy(raw).split(',').map(x => x.trim()).filter(Boolean);
  if (!parts.length) return { loc: '', city: '' };
  if (parts.length === 1) return { loc: parts[0], city: parts[0] };
  return { loc: parts[parts.length - 1], city: parts[0] };
}

/* ---------- source: sciencenet ---------- */
async function sciencenet() {
  const items = [];
  const pages = [{ url: 'https://meeting.sciencenet.cn/index.php?s=/Category/allmt&allid=1', cid: 0 }];
  for (let cid = 2; cid <= 9; cid++) {
    pages.push({ url: `https://meeting.sciencenet.cn/index.php?s=/Category/index&cid=${cid}`, cid });
  }
  const seenRid = new Set();
  const pending = [];

  for (const pg of pages) {
    let html;
    try { html = await get(pg.url); } catch (e) { console.log('  ! sciencenet page failed:', pg.url, e.message); continue; }
    const rows = html.split('<tr').slice(1);
    for (const chunk of rows) {
      const a = chunk.match(/reading_display&(?:amp;)?rid=(\d+)[^>]*>\s*([\s\S]*?)<\/a>/);
      if (!a) continue;
      const rid = a[1];
      const title = tidy(a[2]);
      if (!title || title.length < 4 || seenRid.has(rid)) continue;
      seenRid.add(rid);
      const prov = (chunk.match(/<span class="STYLE2">\s*([^<]{1,24}?)\s*<\/span>/) || [])[1] || '';
      const date = (chunk.match(/\b(20\d{2}-\d{2}-\d{2})\b/) || [])[1] || '';
      pending.push({ rid, title, prov: tidy(prov), listDate: date, cid: pg.cid });
    }
    await sleep(DELAY);
  }

  // detail pages: only for entries inside the window and not obviously old
  const queue = pending.filter(p => !p.listDate || (p.listDate >= W_FROM && p.listDate <= W_TO)).slice(0, CFG.limits.sciencenetDetail);
  console.log(`  sciencenet: ${pending.length} rows parsed, ${queue.length} detail pages queued`);

  for (const p of queue) {
    const url = `https://meeting.sciencenet.cn/index.php?s=/Category/reading_display&rid=${p.rid}`;
    let html = '';
    try { html = await get(url, { referer: 'https://meeting.sciencenet.cn/' }); } catch (e) { continue; }
    const timeRaw = (html.match(/<strong>\s*会议时间\s*<\/strong>\s*<\/td>\s*<td>\s*([^<]+)/) || [])[1] || '';
    const placeRaw = (html.match(/<strong>\s*会议地点\s*<\/strong>\s*<\/td>\s*<td>\s*([^<]+)/) || [])[1] || '';
    const orgRaw = (html.match(/主办单位\s*[：:]\s*(?:<[^>]+>\s*)*([^<，,。\n]{2,60})/) ||
      html.match(/<strong>\s*主办单位\s*<\/strong>\s*<\/td>\s*<td>\s*([^<]{2,60})/) ||
      html.match(/主办单位[：:]?\s*<\/td>\s*<td[^>]*>\s*([^<]{2,60})/) || [])[1] || '';

    const tr = tidy(timeRaw).replace(/[至到~]/g, '-');
    const dm = tr.match(/(20\d{2}-\d{2}-\d{2})\s*-\s*(20\d{2}-\d{2}-\d{2})/);
    const single = tr.match(/(20\d{2}-\d{2}-\d{2})/);
    let start = dm ? dm[1] : (single ? single[1] : p.listDate);
    let end = dm ? dm[2] : start;
    if (!start) { await sleep(DELAY); continue; }
    if (end < start) end = start;
    if (start < W_FROM || start > W_TO) { await sleep(DELAY); continue; }

    const place = splitCnPlace(placeRaw || p.prov);
    const ctitle = cleanTitle(p.title);
    if (/^\d{1,2}月[\u4e00-\u9fa5]{0,8}(国际|国内|学术)?(会议|论坛|研讨会|大会)$/.test(ctitle)) { await sleep(DELAY); continue; }
    if (ctitle.length < 6) { await sleep(DELAY); continue; }
    items.push({
      title: ctitle, en: '', start, end,
      loc: place.loc, city: place.city,
      org: tidy(orgRaw).replace(/[，,。;；]+$/, ''),
      deadline: '',
      idx: ['EI'],
      url, source: 'sciencenet', lang: 'zh', extId: p.rid
    });
    await sleep(DELAY);
  }
  return items;
}

/* ---------- source: wikicfp ---------- */
async function wikicfp() {
  const items = [];
  const urls = [
    'http://wikicfp.com/cfp/home',
    'http://wikicfp.com/cfp/call?conference=computer%20science&page=1',
    'http://wikicfp.com/cfp/call?conference=education&page=1'
  ];
  for (const url of urls.slice(0, Math.max(2, CFG.limits.wikicfpPages))) {
    const eduPage = /conference=education/.test(url);
    let html = '';
    try { html = await get(url); } catch (e) { console.log('  ! wikicfp failed:', url, e.message); continue; }
    const rows = html.split('<tr').slice(1);
    let current = null;
    for (const chunk of rows) {
      const head = chunk.match(/event\.showcfp\?eventid=(\d+)[^"]*"[^>]*>\s*([^<]{2,40})<\/a>\s*<\/td>\s*<td[^>]*colspan=["']?3["']?[^>]*>\s*([\s\S]*?)<\/td>/);
      if (head) {
        current = { eventid: head[1], abbr: tidy(head[2]), full: tidy(head[3]) };
        continue;
      }
      if (!current) continue;
      const cells = [...chunk.matchAll(/<td[^>]*align="left"[^>]*>\s*([\s\S]*?)<\/td>/g)].map(m => tidy(m[1]));
      if (cells.length >= 3) {
        const [when, where, deadline] = cells;
        const dates = when.split(/\s*-\s*(?=[A-Za-z]{3})/);
        const start = parseEnDate(when);
        let end = start;
        if (dates.length > 1) {
          const second = parseEnDate(dates[1]);
          if (second) end = second;
          else if (start) {
            const d = dates[1].match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})/);
            if (d && MONTHS[d[1].toLowerCase()]) end = start.slice(0, 5) + pad2(MONTHS[d[1].toLowerCase()]) + '-' + pad2(+d[2]);
          }
        }
        const place = splitEnPlace(where);
        if (/virtual|online|worldwide/i.test(place.city) || /virtual|online/i.test(place.loc)) { place.city = 'Online'; place.loc = 'Online'; }
        const title = current.full && current.full.length > current.abbr.length ? current.full : current.abbr;
        if (start && start >= W_FROM && start <= W_TO) {
          items.push({
            title: current.abbr, en: title, start, end,
            loc: place.loc, city: place.city,
            org: '', deadline: parseEnDate(deadline),
            idx: eduPage ? [] : ['EI'],
            cid: eduPage ? 10 : undefined,
            url: `http://wikicfp.com/cfp/servlet/event.showcfp?eventid=${current.eventid}`,
            source: 'wikicfp', lang: 'en', extId: current.eventid
          });
        }
        current = null;
      }
    }
    await sleep(DELAY);
  }
  return items;
}

/* ---------- source: conferencealerts.com ---------- */
const CA_MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
async function conferenceAlerts() {
  const items = [];
  const topics = CFG.limits.conferencealertsTopics || ['Higher Education'];
  const seen = new Set();
  for (const topic of topics) {
    const url = 'https://www.conferencealerts.com/topic-listing?topic=' + encodeURIComponent(topic);
    let html = '';
    try { html = await get(url); } catch (e) { console.log('  ! conferencealerts failed:', topic, e.message); continue; }
    const chunks = html.split('show-event?id=').slice(1);
    let taken = 0;
    for (const chunk of chunks) {
      const idm = chunk.match(/^(\d+)/);
      if (!idm) continue;
      const id = idm[1];
      if (seen.has(id)) continue;
      const body = chunk.slice(0, 1600);
      const tm = body.match(/^[^>]*>\s*([^<]{8,240})<\/a>/);
      if (!tm) continue;
      const title = tidy(tm[1]).replace(/\s+/g, ' ');
      const dm = body.match(/<strong>\s*(\d{1,2})(?:st|nd|rd|th)?(?:\s*[-–]\s*(\d{1,2})(?:st|nd|rd|th)?)?\s+([A-Za-z]{3,9})\.?\s+(\d{4})\s*<\/strong>/);
      if (!dm) continue;
      const mo = CA_MONTHS[dm[3].toLowerCase()] || MONTHS[dm[3].slice(0, 3).toLowerCase()];
      if (!mo) continue;
      const start = `${dm[4]}-${pad2(mo)}-${pad2(+dm[1])}`;
      const end = dm[2] ? `${dm[4]}-${pad2(mo)}-${pad2(+dm[2])}` : start;
      if (start < W_FROM || start > W_TO) continue;
      const tail = body.slice(body.indexOf(dm[0]) + dm[0].length);
      const pm = tail.match(/<strong>\s*([^<]{3,90}?)\s*<\/strong>/);
      const place = splitEnPlace(pm ? pm[1] : '');
      seen.add(id);
      taken++;
      items.push({
        title, en: '', start, end,
        loc: place.loc, city: place.city, org: '', deadline: '',
        idx: [], cid: 10,
        url: `https://www.conferencealerts.com/show-event?id=${id}`,
        source: 'conferencealerts', lang: 'en', extId: id
      });
    }
    console.log(`  conferencealerts: ${topic} → ${taken} in-window item(s)`);
    await sleep(DELAY);
  }
  return items;
}

/* ---------- source: ai-deadlines (YAML) ---------- */
const SUB_FIELD = { ML: 5, CV: 5, NLP: 5, RO: 5, AI: 5, AP: 6, SP: 5, HCI: 5, DM: 5 };
function yamlBlocks(text) {
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const isItem = /^-\s+title:/.test(line);
    if (isItem) { if (cur) out.push(cur); cur = { title: line.replace(/^-\s+title:\s*/, '').trim() }; continue; }
    if (!cur) continue;
    const m = line.match(/^\s+([a-z_]+):\s*(.*)$/);
    if (m) cur[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
  }
  if (cur) out.push(cur);
  return out;
}
async function aiDeadlines() {
  const url = 'https://raw.githubusercontent.com/paperswithcode/ai-deadlines/gh-pages/_data/conferences.yml';
  let text = '';
  try { text = await get(url); } catch (e) { console.log('  ! ai-deadlines failed:', e.message); return []; }
  const items = [];
  for (const b of yamlBlocks(text)) {
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(b.start || '')) continue;
    if (b.start < W_FROM || b.start > W_TO) continue;
    const place = splitEnPlace(b.place || '');
    const end = /^20\d{2}-\d{2}-\d{2}$/.test(b.end || '') ? b.end : b.start;
    const deadline = (b.deadline || '').slice(0, 10);
    items.push({
      title: `${b.title} ${b.year || b.start.slice(0, 4)}`,
      en: `${b.title} ${b.year || b.start.slice(0, 4)}`,
      start: b.start, end,
      loc: place.loc, city: place.city,
      org: '', deadline: /^20\d{2}-\d{2}-\d{2}$/.test(deadline) ? deadline : '',
      idx: [],
      url: b.link || '',
      source: 'ai-deadlines', lang: 'en', extId: b.id || `${b.title}${b.year}`
    });
  }
  return items;
}

/* ---------- dedupe keys ---------- */
function acronymOf(s) {
  const a = String(s).match(/[（(]\s*([A-Z][A-Za-z0-9\-\/\s]{1,18}?)\s*20\d{2}\s*[）)]/);
  if (a) return a[1].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const b = String(s).match(/\b([A-Z]{2,}[A-Z0-9]{0,8})\b/);
  return b ? b[1] : '';
}
function keysOf(item) {
  const year = (item.start || '').slice(0, 4);
  const keys = [];
  for (const s of [item.title, item.en]) {
    if (!s) continue;
    const acr = acronymOf(s);
    if (acr) keys.push('a:' + acr + '|' + year);
    const slug = String(s).toLowerCase()
      .replace(/20\d{2}/g, ' ').replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
      .trim().split(/\s+/).slice(0, 7).join('');
    if (slug.length > 8) keys.push('t:' + slug + '|' + year);
  }
  return keys;
}

/* ---------- curated snapshot (from the html) ---------- */
function loadCurated() {
  if (fs.existsSync(CURATED)) return JSON.parse(fs.readFileSync(CURATED, 'utf8'));
  const html = fs.readFileSync(HTML, 'utf8');
  const start = html.indexOf('const RAWS = [');
  const end = html.indexOf('\n];', start);
  const literal = html.slice(start + 'const RAWS = '.length, end + 2);
  const raws = new Function('return ' + literal)();
  const rows = raws.map(r => ({ title: r[1], en: r[2], start: r[4], end: r[5], cid: r[3] }));
  fs.writeFileSync(CURATED, JSON.stringify(rows, null, 1));
  return rows;
}

/* ---------- main ---------- */
const store = fs.existsSync(STORE)
  ? JSON.parse(fs.readFileSync(STORE, 'utf8'))
  : { updated: '', conferences: [], nextId: 80001, stats: {} };

const curated = loadCurated();
const occupied = new Set();
for (const c of curated) keysOf(c).forEach(k => occupied.add(k));
for (const c of store.conferences) keysOf(c).forEach(k => occupied.add(k));

const enabled = new Set(CFG.sources.filter(s => s.enabled).map(s => s.id));
const collected = [];
const errors = [];

async function run(name, fn) {
  if (!enabled.has(name)) return;
  console.log(`→ ${name}`);
  try {
    const items = await fn();
    console.log(`  ${name}: ${items.length} in-window items`);
    collected.push(...items);
  } catch (e) {
    console.log(`  ! ${name} failed: ${e.message}`);
    errors.push(name + ': ' + e.message);
  }
}

await run('sciencenet', sciencenet);
await run('wikicfp', wikicfp);
await run('conferencealerts', conferenceAlerts);
await run('ai-deadlines', aiDeadlines);

/* merge */
let added = 0, updated = 0, skipped = 0;
for (const item of collected) {
  if (!item.start) { continue; }
  const keys = keysOf(item);
  if (keys.some(k => occupied.has(k))) {
    const hit = store.conferences.find(c => keysOf(c).some(k => keys.includes(k)));
    if (hit) {
      if (item.deadline && item.deadline !== hit.deadline) hit.deadline = item.deadline;
      if (item.cid && hit.cid !== item.cid && hit.cid === 9) hit.cid = item.cid;
      if (item.city === 'Online' && hit.city !== 'Online') { hit.city = 'Online'; hit.loc = 'Online'; }
      if (item.url && item.url !== hit.url) hit.url = item.url;
      hit.lastSeen = TODAY;
      if (!hit.sources.includes(item.source)) hit.sources.push(item.source);
      updated++;
    } else { skipped++; }
    continue;
  }
  keys.forEach(k => occupied.add(k));
  const rec = {
    id: store.nextId++,
    title: item.title,
    en: item.en || '',
    cid: item.cid || fieldOf(`${item.en} ${item.title}`),
    start: item.start, end: item.end || item.start,
    loc: item.loc, city: item.city || item.loc,
    org: item.org || '',
    deadline: item.deadline || '',
    idx: item.idx || [],
    url: item.url || '',
    source: item.source,
    lang: item.lang,
    sources: [item.source],
    extId: String(item.extId || ''),
    firstSeen: TODAY,
    lastSeen: TODAY
  };
  store.conferences.push(rec);
  added++;
}

/* drop long-past entries to keep the file small */
const before = store.conferences.length;
store.conferences = store.conferences.filter(c => c.end >= addDays(TODAY, -45));
const pruned = before - store.conferences.length;

/* normalise online-only venues */
for (const c of store.conferences) {
  if (/virtual|worldwide/i.test(`${c.city} ${c.loc}`)) { c.city = 'Online'; c.loc = 'Online'; }
}

store.updated = new Date().toISOString();
store.stats = { addedToday: added, updated, skipped, pruned, total: store.conferences.length, requests: reqCount, errors };

console.log('\n—— summary ——');
console.log(`collected ${collected.length}, added ${added}, updated ${updated}, skipped(curated) ${skipped}, pruned ${pruned}, total ${store.conferences.length}, requests ${reqCount}`);
if (errors.length) console.log('errors: ' + errors.join(' | '));

if (DRY) {
  console.log('\n[dry run] first 5 new items:');
  store.conferences.slice(-Math.min(5, added || 0)).forEach(c => console.log(`  ${c.start}  ${c.title.slice(0, 60)}  [${c.source}]`));
} else {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STORE, JSON.stringify(store, null, 1));
  console.log('saved → ' + STORE);
}
