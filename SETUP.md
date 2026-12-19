# Setup — subscribers, keywords and the daily mail

The signup page is already built and live at `#/signup` (nav: 会议订阅 / Alerts). It posts straight from the
browser to Supabase. Until the two constants in `index.html` are filled in, the form shows an amber
"backend not connected" note and refuses to submit, and the workflow skips mailing.

Everything below is free tier: Supabase free project + Brevo 300 mails/day.

---

## 1. Supabase — the signup database (5 min)

1. Create a project at <https://supabase.com> (free). Pick the region closest to your readers.
2. Open **SQL Editor → New query**, paste all of `supabase/schema.sql`, run it.
   That creates `subscribers`, a case-insensitive unique index on email, the insert-only policy for
   anonymous visitors, and the `unsubscribe(token)` function.
3. Go to **Project Settings → API** and copy:
   * **Project URL** — `https://xxxx.supabase.co`
   * **anon / public** key — safe to ship in the page (row-level security blocks reads and deletes)
   * **service_role** key — **never** put this in the page; it goes into GitHub Secrets only

## 2. Wire the page

In `index.html`, near the top of the script:

```js
const SIGNUP = {
  url: 'https://xxxx.supabase.co',
  anonKey: 'eyJhbGciOi...',          // anon public key
  page: 'https://muhammadhassanyaqoob-commits.github.io/conference-aggregator/'
};
```

Commit and push. The form is live immediately after Pages rebuilds.

## 3. Brevo — sending the digest (5 min)

1. Create a free account at <https://www.brevo.com>.
2. **Senders & IP → Senders → Add a sender**: add the address you want mails to come from and click the
   verification link Brevo sends. No domain needed.
3. **SMTP & API → API Keys → Generate**: copy the key (`xkeysib-…`).

Free plan allows 300 mails/day — enough for ~300 subscribers per day; beyond that split the list or upgrade.

## 4. GitHub secrets

Repository → **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | `https://xxxx.supabase.co` |
| `SUPABASE_SERVICE_KEY` | service_role key |
| `BREVO_API_KEY` | `xkeysib-…` |
| `MAIL_FROM` | the verified sender address |
| `MAIL_FROM_NAME` | e.g. `Conference Alerts` |

Optional repository **variable** `SITE_URL` if the site ever moves off GitHub Pages
(`notify.mjs` defaults to the Pages URL).

## 5. Test it

```bash
cd crawler
node notify.mjs --dry          # shows matches for a demo subscriber, sends nothing
```

Once secrets are set, run **Actions → daily conference sync → Run workflow**. The log ends with
`notify done: N sent, M without match, 0 failed`. A subscriber with no match gets no mail at all.

## How matching works

Each subscriber has a discipline plus a keyword list (taxonomy tags and free text).
For every new conference the crawler collected in the last 2 days:

* the keyword is matched verbatim against title (zh + en), organiser, city, country and indexing tags;
* if the full phrase misses, the keyword is split into core terms (`机器学习与深度学习` → `机器学习`, `深度学习`)
  and each of those is tried, with generic words (`研究`, `技术`, `系统`, `and`, `the`…) ignored;
* one matching keyword is required — a discipline match alone only improves the ordering;
* at most 10 conferences per mail, ranked by number of matched keywords, then by start date.

Re-submitting the same email is rejected by the unique index (HTTP 409), so the page tells the user the
address is already subscribed. "Change keywords" therefore needs either the unsubscribe link or a manual
edit in Supabase — a proper self-service edit flow would need a signed link per subscriber.

## Where the data lives

* `subscribers` — one row per address, `status` flips to `unsubscribed` when the footer link is used.
* `subscribers_admin` — read-only view in the SQL editor for a quick look.
* `select discipline, count(*) from subscribers where status='active' group by 1 order by 2 desc;`
* `select k, count(*) from subscribers, unnest(keywords) k where status='active' group by 1 order by 2 desc;`

## Not done (deliberately)

* **Double opt-in.** Signup is single-step: consent checkbox only. Add a confirmation email before the
  first digest if you need provable opt-in for deliverability.
* **Self-service keyword editing.** Needs a signed per-subscriber link; the unsubscribe token is one-way
  today.
* **Bounce/complaint cleanup.** Brevo reports them; nothing syncs back to `status` yet.
