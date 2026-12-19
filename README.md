# Conference aggregator — bilingual, self-updating

A clone of the ScienceNet Meetings channel (meeting.sciencenet.cn) rebuilt as a single-file page with a
full Chinese / English switch, plus a crawler that pulls new conferences from public sources every day and
commits them into the page.

The published site is static: GitHub Pages serves `index.html` from `main`. A scheduled workflow runs the
crawler, rewrites the data block inside `index.html`, and pushes the result — Pages redeploys automatically.

```
.github/workflows/daily.yml   cron 23:30 UTC (07:30 Asia/Shanghai) + manual run
index.html                    the whole site: layout, i18n, hash routing, inlined data, signup form
crawler/crawl.mjs             fetch + parse + dedupe → crawler/data/conferences.json
crawler/build.mjs             inject CRAWLED[] into index.html between the marker comments
crawler/notify.mjs            keyword-matched daily digest via Brevo
crawler/sources.json          adapters on/off, date window, limits, delay
crawler/data/conferences.json crawl store (committed so dedupe survives fresh runners)
crawler/data/curated.json     snapshot of the hand-curated rows, used to skip duplicates
supabase/schema.sql           subscribers table, RLS policy, unsubscribe RPC
SETUP.md                      one-time setup: Supabase project, Brevo sender, GitHub secrets
```

## Free email alerts

Visitors subscribe at `#/signup` with an email, a discipline and keywords (taxonomy chips + free text).
Signups go straight into Supabase (insert-only for the public key); each morning the workflow matches the
day's new conferences against every subscriber's keywords and mails only the hits with Brevo.
One keyword hit is required, discipline only affects ranking, and no match means no mail.
Setup lives in [SETUP.md](SETUP.md).

## Run it locally

```bash
npm run crawl      # fetch and update the store (add -- --dry to preview only)
npm run build      # inject the store into index.html
open index.html    # or: python -m http.server 8000
```

## Sources

| Source | What it gives | State |
| --- | --- | --- |
| ScienceNet 会议 | newest list + 8 subject pages + detail pages (date, venue, organiser) | live |
| WikiCFP | CFP listings: home, computer science, education | live |
| Conference Alerts | education/teaching topics (Higher Education, Teaching & Learning, E-learning, Distance Education, Lifelong Learning) | live |
| ai-deadlines | YAML deadlines | disabled, upstream stops at 2025 |

Education rows from WikiCFP's education listing and from Conference Alerts are filed under the ninth
discipline, `教育科学 / Education` (`cid: 10`).

Adding one: write an adapter in `crawl.mjs` returning
`{title, en, start, end, loc, city, org, deadline, url, idx[], cid}`, enable it in `sources.json`, and add a
label in `SOURCE_LABEL` inside `index.html`.

## Data rules

* Dedupe keys `a:<ACRONYM>|<year>` and `t:<first 7 words>|<year>`, generated from both the Chinese and the
  English title, so crawled rows collapse into curated ones.
* `end < start` is clamped, generic titles and out-of-window items are dropped, multi-city strings are split.
* Crawled rows carry `url` + `source`, so the detail page shows an "Information source" line and cards get an
  "Auto-collected" badge.

## Notes

* Scheduled GitHub Actions can start a few minutes late, and GitHub disables schedules after ~60 days without
  repository activity — any push (including the bot's own daily commit) resets that clock.
* Runners are in the US/EU; ScienceNet is reachable from there but slower than from China. The crawler has
  per-request timeouts and retries, and a failed crawl leaves the previous data intact.
* The page is a prototype: registration, publishing and favourites are stored in `localStorage`, not on a server.
