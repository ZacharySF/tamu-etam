# ETAM Placement Predictor

Estimates a Texas A&M General Engineering student's odds of placement in each ranked major through
Entry to a Major (ETAM). Inputs: GPA, classes, ranked majors (3–5), and an optional resume/portfolio
that an AI reviewer scores in place of the essays. Unofficial; not affiliated with Texas A&M.

## Screenshots

| | |
|---|---|
| ![Cycle](docs/screenshots/1-cycle.png) | ![Record](docs/screenshots/2-record.png) |
| ![Classes](docs/screenshots/3-classes.png) | ![Majors](docs/screenshots/4-majors.png) |
| ![Application](docs/screenshots/5-application.png) | ![Results](docs/screenshots/6-results.png) |

## Run

```sh
uv sync
uv run etam-predictor          # http://127.0.0.1:8000  (HOST / PORT env vars override)
uv run pytest
```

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

## AI judge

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

Backend selection (`judge.select_backend`):

| Setting | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic Messages API (preferred when set) |
| `omp` on `PATH` | `omp -p --no-tools` (uses omp's stored login), run in an empty temp directory |
| logged-in `claude` CLI on `PATH` | `claude -p`, run in an empty temp directory |
| `ETAM_JUDGE_BACKEND=anthropic\|omp\|claude-cli` | force one backend (auto order is as listed) |
| `ETAM_JUDGE_MODEL` | model id (API default `claude-sonnet-4-5`) |

Without a backend the predictor still works; the application is assumed average and the first-choice
estimate is shown as a range.

## How the estimate works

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

## Updating for a new cycle

1. Add the new outcome table under `outcomes` (columns: eligible 1st choice, auto entry, holistic
   1st, holistic 2nd, holistic 3rd+) and its totals under `published_totals`; the test suite checks
   they match.
2. Point a cycle's `references` at it and set `default_cycle`.
3. Re-check the class requirements pages for rule changes (3.75 threshold, course lists, semester rules).

Sources: [ETAM process](https://engineering.tamu.edu/academics/undergraduate/entry-to-a-major/index.html),
[placement outcomes](https://engineering.tamu.edu/academics/undergraduate/entry-to-a-major/placement.html).
