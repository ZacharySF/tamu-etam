<!-- The banner is drawn by art/ in github.com/ZacharySF/ZacharySF. -->
<p align="center">
  <picture><source media="(max-width: 600px)" srcset="docs/assets/banner-phone.svg"><img src="docs/assets/banner.svg" width="100%" alt="etam%: rank your majors, see your odds. Three cards walk down an example ranking: Mechanical first at 38%, Aerospace second at under 1%, Industrial third at 62%. Below, 18 dithered bars from pink to lilac show how many first choices get in without automatic entry, forecast for spring 2027, from 95% for Industrial Distribution down to 37% for Mechanical."></picture>
</p>

<p align="center">
  Texas A&amp;M sorts first-year engineers into majors, and it doesn't tell you your chances.<br>
  Put in your GPA, your classes and the majors you want, in order.<br>
  This works out the odds of each one, and what would move them.
</p>

<p align="center">
  <a href="#run-it"><b>Run it</b></a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#the-ai-part">The AI part</a> ·
  <a href="#a-closer-look">A closer look</a> ·
  <a href="#sources">Sources</a>
</p>

## What it is

At Texas A&M, first-year engineers rank three to five majors, then wait to hear which one they got. It's called Entry to a Major, or ETAM. The university publishes how every major went in past years, but only as tables, and a table can't tell you whether a 3.4 with Mechanical first is a good bet or a bad one.

This turns the tables into **your odds, and how far your application could move them**:

<img src="docs/screenshots/results.webp" width="100%" alt="The results slide on a dark violet page: 38% for a first choice of Mechanical Engineering, 26% to 50% depending on the application, with three rings beside it and a card for each choice: MEEN 38%, AERO under 1%, INEN 62%.">

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/record.webp" width="100%" alt="Your record: cumulative and term GPA at 3.40, applying in semester 2, first math course, campus, and boxes for anything that cancels automatic entry."><br><b>Start with your GPA.</b> Not sure what it'll be? It can predict that from the grades you have so far.</td>
    <td width="50%" valign="top"><img src="docs/screenshots/classes.webp" width="100%" alt="Classes: one sheet per semester with a letter grade for each course, a search box for any TAMU course, and counters for math, science and engineering requirements."><br><b>Fill in your classes.</b> Every undergraduate course in the catalog is there, and it counts what ETAM needs.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/majors.webp" width="100%" alt="Rank your majors: Mechanical, Aerospace and Industrial Engineering in the first three places, with two optional ones below."><br><b>Rank your majors.</b> Order matters, because each one is only tried after the ones above it.</td>
    <td width="50%" valign="top"><img src="docs/screenshots/application.webp" width="100%" alt="Your application: a box for achievements, and a place to paste, drop or choose a resume."><br><b>Add what you've done.</b> Optional. It's scored against a rubric you can read in the app, and it never writes your essays.</td>
  </tr>
</table>

**This is unofficial and not affiliated with Texas A&M.** The university doesn't publish how it weighs applications, so the odds are an estimate, and the app says how sure it is.

## Run it

You need [uv](https://docs.astral.sh/uv/).

```sh
git clone https://github.com/ZacharySF/tamu-etam.git
cd tamu-etam
uv sync
uv run etam-predictor
```

Then open <http://127.0.0.1:8000>. Set `HOST` or `PORT` to change it.

<br>

## How it works

**First, the rules.** Two engineering, two science and two math courses at A&M with a C or better, and a 2.0. At 3.75 or above you get your first choice automatically, if you're applying in the right semester, full time, with nothing on your record. It checks all of that before it guesses at anything.

**Then, the majors.** For each one it looks at how many people got their first choice without automatic entry in the last four springs, or three falls if that's when you're applying, and forecasts the next. Majors that swing a lot from year to year (Computer Science went from 8% to 100%) are pulled toward the average and get wider error bars.

**Then, you.** It runs your ranking 20,000 times, moving the cutoffs the way they've really moved, and counts where you land.

**Then, what would help.** Another tenth on your GPA, reaching 3.75, a stronger application, or one more choice with seats to spare: it tries each one and shows what it adds. You can save the plan as a PDF or Markdown, biggest gains first.

<br>

## The AI part

If you paste a resume or your achievements, an AI reads them the way a reviewer would. Emails, phone numbers, links and the name on the first line are taken out of the text before it's sent. They can't be taken out of a picture, so if you paste a screenshot, black them out yourself. Every score has to quote something you wrote, and a high score with no matching quote is capped. It suggests stronger wording for your own lines, and it won't write an essay: A&M treats AI-written ones as an Honor Code matter.

Without an AI connected, everything else still works. Your application counts as average and you get a range.

<br>

## A closer look

<details>
<summary><b>The forecast, in full.</b> Every step, with the numbers it was checked against.</summary>

1. **Eligibility and automatic entry** (`rules.py`) implement the published Class of 2029/2030
   rules: two engineering, two science, two math courses at TAMU with C or better; 2.0 cumulative and
   term GPA; automatic entry to the 1st choice at 3.75+ cumulative (or National Merit), full-time
   every long semester, no honor violation, no incomplete, and only in semester 2 (MATH 151+ starters)
   or semester 3 (MATH 150 starters).
2. **Holistic review** (`model.py`) is calibrated to official ETAM outcome tables (spring 2023–2026,
   fall 2023–2025). For each major, the 1st-choice rate is holistic 1st-choice placements ÷ non-auto
   1st-choice applicants. The next cycle's rate is forecast on the probit scale as last cycle's rate
   pulled toward the all-majors rate, more strongly for majors whose rates have swung
   (`forecast_first`, `stability_weights`). Replaying past cycles (`replay_log_loss`) chose the
   settings: log loss 0.595 spring / 0.554 fall against 0.631 / 0.574 for the previous two-cycle blend.
   The lower-choice rate comes from 2nd/3rd+ choice placements against estimated demand. A latent score
   (GPA weighted most, then application strength, plus noise and year-to-year cutoff movement) is run
   through the ranked choices by Monte Carlo. The full math is in `static/methodology.pdf`
   (source: `static/methodology.html`, printed with headless Chromium).
   Each class carries credit hours (catalog values prefilled in `rules.CREDIT_HOURS`; unknown
   courses count as 3 unless entered). The major-weighted GPA is 75% entered cumulative GPA + 25% the
   hours-weighted grade in that major's key courses, and the app warns when the GPA computed from
   12+ listed hours differs from the entered GPA by more than 0.15.
   "I don't know my classes yet" skips the class list: eligibility assumes the six ETAM courses get
   done and only the guessed GPA is used.
   Calibration: applicant GPAs are Normal(mean, 0.57) above 2.0 (sd fitted to the Registrar's
   Engineering freshman + sophomore GPA report) with the mean solved so the share at 3.75+ equals the
   published automatic-entry share (29.6% in Spring 2026). Cutoffs are scaled so the
   pool-average 1st-choice probability equals each major's forecast rate (tested). The AI overall
   score is the weighted mean of six percentile-anchored dimension scores (5/10 = median applicant),
   not the model's own headline number.
   Cutoff volatility per major is the size of the forecast's own past misses for that major when the
   history is replayed, blended with the pooled miss size, so majors that swung (Computer Science
   8%→100% over 2023–2026, ELEN 92%→42%) carry wider uncertainty than steady ones (AERO, CVEN, MEEN).
   "Predict it" (step 1) projects the end-of-semester GPA from GPA and graded hours so far plus either
   expected grades for IP classes or a guessed semester GPA (`rules.project_gpa`, `/api/project-gpa`).
3. Cycles: `spring-2027` forecasts from Spring 2023–2026; `fall-2026` from Fall 2023–2025.
4. **Cohort size:** each cycle has a default `cohort_growth` (Spring 2027: +1.3%, 12,645 freshmen in
   fall 2026 vs 12,484 in fall 2025; Fall 2026: 0%, 12,484 vs 12,498; Common Data Set; no
   engineering-specific count is public). Growth scales applicants and automatic entries while each
   major's seats stay fixed, so auto-entry students absorb seats first; heavily auto-filled majors
   (MEEN) tighten fastest. The UI lets users override it (−30% to +50%). Official trend: the spring
   ETAM pool is flat (3,037 → 3,130, 2023–2026) while the automatic-entry share fell from 39% to 30%.

Every modelling constant (GPA pool, weights, cutoff movement, rate ceiling, key courses per major)
lives in `src/etam_predictor/data/etam_outcomes.json` under `model_assumptions`. TAMU does not publish
holistic-review weights, so these are assumptions, not policy.

</details>

<details>
<summary><b>How an application is scored.</b> The rubric, the redaction and the quote check.</summary>

The judge reads typed achievements (`text` form field, up to 20,000 characters), pasted or uploaded
images (PNG/JPG/WebP/GIF, detected by content; screenshots of a resume work), and PDF, DOCX, TXT or MD
files (text only; scanned PDFs have no text, so paste a screenshot instead), and scores six
evidence dimensions plus fit per ranked major. It never writes essays: TAMU treats AI-written ETAM
essays as an Honor Code matter.

Grading is published and checked in code (`judge.RUBRIC`, `RUBRIC_SOURCES`, `FAIRNESS`, all served by
`/api/meta`). Each dimension has a weight, behavioral anchors for levels 3/5/7/9 and cited sources (ETAM
essay guidance, NACE competencies, ABET student outcomes, Texas A&M Career Center resume guidance).
Before the AI sees any text, emails, phone numbers, links and a leading name line are removed
(`/api/judge` reports `redactions`). Every score must quote the submission; quotes are checked
verbatim after normalizing case, whitespace and punctuation, and a score above 4 with no matching quote
is capped at 4 (quotes that could only come from an image are marked unverifiable). Bands
(Top 25%, Typical...) come from the score, and suggested rewrites must start from a line the student wrote.

On the Application step, Ctrl+V of an image (or dropping files on the box) adds it as an attachment.
Images go to omp as `@file` attachments (tools still disabled) or to the Anthropic API as image blocks;
the claude CLI backend cannot read images with tools disabled and says so.

</details>

<details>
<summary><b>Connecting an AI.</b> An API key, omp, or the claude command.</summary>

It takes the first of these it finds:

| Setting | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic Messages API (preferred when set) |
| `omp` on `PATH` | `omp -p --no-tools` (uses omp's stored login), run in an empty temp directory |
| logged-in `claude` CLI on `PATH` | `claude -p`, run in an empty temp directory |
| `ETAM_JUDGE_BACKEND=anthropic\|omp\|claude-cli` | force one backend (auto order is as listed) |
| `ETAM_JUDGE_MODEL` | model id (API default `claude-sonnet-4-5`) |

Without a backend the predictor still works; the application is assumed average and the first-choice
estimate is shown as a range.

</details>

<details>
<summary><b>Getting around the app.</b> Six slides, and what each one does.</summary>

The UI is a 3D coverflow carousel of six slides (Cycle → Record → Classes → Majors → Application →
Results): scroll or swipe sideways (one wheel flick = one slide), click a peeking slide, use the
dots/arrows, or ← →. The Results slide calculates once scrolling settles and names anything missing.
Classes is one grade sheet per semester up to the one you apply in: completed semesters take A–F (with
each semester's hours and GPA), the current one also takes "In progress" plus an expected grade, and
"Use these grades for my GPA" fills the record via `/api/project-gpa`. A search box covers every
undergraduate course in the TAMU catalog (`data/courses.json`, served by `/api/courses`; refresh it by
re-collecting from catalog.tamu.edu), quick-add buttons offer the ETAM courses, and live counters come
from `/api/eligibility`. Results add "What would raise your odds" (`/api/levers`: GPA +0.1/+0.25, reaching
3.75, a top-quarter application, an extra choice with spare seats) and **Export plan**, a print-ready
report (Save as PDF) or Markdown with your odds, ranked actions, classes and resume feedback
(`static/report.js`). Styling: rika!/kitty's Blossom palette in hot
pink and violet over a parallax sky of ASCII stars and cats (`static/ascii.js`), cram's dot bands
(`static/dither.js`) and Geist Pixel figures, custom dropdowns (`static/pretty-select.js`). Copy is kept
short, with links to the official ETAM pages and the methodology PDF. Fonts (Geist Mono, Geist Pixel,
Hanken Grotesk) are bundled under the SIL OFL (`static/fonts/LICENSE-*.txt`).

</details>

<details>
<summary><b>Updating it for a new cycle.</b> Add the new table and point a cycle at it.</summary>

1. Add the new outcome table under `outcomes` (columns: eligible 1st choice, auto entry, holistic
   1st, holistic 2nd, holistic 3rd+) and its totals under `published_totals`; the test suite checks
   they match.
2. Point a cycle's `references` at it and set `default_cycle`.
3. Re-check the class requirements pages for rule changes (3.75 threshold, course lists, semester rules).

```sh
uv run pytest
```

</details>

<br>

## Sources

The rules and the outcome tables come from Texas A&M: [the ETAM process](https://engineering.tamu.edu/academics/undergraduate/entry-to-a-major/index.html) and [placement outcomes](https://engineering.tamu.edu/academics/undergraduate/entry-to-a-major/placement.html). The full math is in [`methodology.pdf`](src/etam_predictor/static/methodology.pdf). Fonts are under the SIL Open Font License.
