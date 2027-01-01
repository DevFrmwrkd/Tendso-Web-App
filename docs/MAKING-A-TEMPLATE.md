# Making a Tendso template

Instructions for building a new website template in `astro-site-template/`.
Written to be handed to an agent as-is. Read all of it before writing a file —
most of the rules below exist because breaking them shipped a bug to a paying
customer, and several of them fail **silently**.

---

## 1. What you are building

A **configurable shell**, not a page.

Every piece of content — every heading, paragraph, price, image, link — must
stay editable by an admin in the website editor after the template ships. You
are building the frame. The owner's words and photos fill it.

If you hard-code a sentence, bake in an image, or bind a field the editor cannot
reach, the template is broken even if it looks perfect. Tendso promises business
owners free edits for a year; content nobody can edit turns every one of those
requests into a developer job.

---

## 2. The editor contract — the rule that matters most

The editor does not have a config file listing what is editable. **It reads your
markup.** `scripts/gen-template-fields.mjs` scans your components for three
attributes and builds the editor's field list from what it finds:

```astro
<h1 data-field="hero.headline">{content.hero?.headline}</h1>
<img data-image-field="about.image" src={content.about?.image} />
<a  data-href-field="ctaBand.href" href={content.ctaBand?.href}>…</a>
```

Two hard rules:

**(a) Every visible piece of content carries one of those attributes.** Text with
no `data-field` is text nobody can ever change. The one exception is a header
menu that repeats a section's label, heading or button: print those words without
a hook. They follow the section's own field, and a hook there would also give the
menu the colour an admin picks for labels, headings or buttons.

When a link holds an arrow or icon beside its words, put `data-field` on a span
around the words only: `<a data-href-field="hero.cta2.href"><span
data-field="hero.cta2.text">…</span><span aria-hidden="true">↗</span></a>`.

**(b) The path must start with a declared content root.** The roots are the
`ROOTS` array in `scripts/gen-template-fields.mjs`:

```
hero  about  services  why  how  testimonials  gallery  faq  area
credentials  location  ctaBand  footer  trust  marquee  contact
navbar_links  business_name  tagline  navCtaText  navCtaHref
```

Inventing a root — `data-field="specialOffer.headline"` — is the failure this
contract exists to prevent. The scan **fails open**: it silently skips anything
it does not recognise, so the text renders on the live site and is uneditable
forever. No error, no 404, nothing in a log.

`scripts/check-template-field-roots.mjs` now catches exactly this. Run it.

If you genuinely need a new root, add it to the schema
(`components/editor/genericContentSchema.ts`) **and** to `ROOTS` — do not work
around the guard.

> `nav.*` is the one exception already in the tree: it is layout-backed and the
> editor excludes it deliberately (navigation is edited via `navbar_links`).
> Do not copy that pattern for anything new.

---

## 3. Copy the gold standard

Port from **`hospitality/PageBJ.astro`** and its sections (`CtaBandBJ` in
particular). It is the most rigorous wrapper in the repo and documents its own
rules inline — never-fabricate, no baked hex, button safety.

Do **not** copy the older `trades/AU` or `generic/PageA–E` conventions. They
predate several of the rules below.

---

## 4. Forbidden class names

`buildOverrideCss` pins these with `!important` for reasons most designs do not
share. Using them means the theme engine overrides your design and you will not
understand why:

```
.btn-primary  .btn-ghost  .btn-yellow  .btn-light
.nav-cta  .nav-right  .testi  .cta-band  .trust
```

…and `hero` as a class on a `<section>`.

Use the double-dash primitives instead: **`.btn--fill`**, **`.btn--line`**,
**`.linkc`**.

**A primitive must declare what it is.** Six wrappers set no `background` on
their base `.btn`, so an outline button's fill was decided by whichever leaked
rule landed last. State every visual property you depend on. Do not rely on
nothing else having an opinion.

---

## 5. CSS scoping — the leak that makes other templates look broken

`src/pages/index.astro` imports **every** wrapper, so Astro bundles **every**
`is:global` block into one stylesheet shipped on **every** generated page.

An unscoped rule in your template paints all 70 templates.

This was live on customer sites: 158 unscoped rules across 11 files. The
symptoms look like *a different* template is broken — `em { font-style: italic;
color: var(--peach) }` from one wrapper made emphasis slanted and salmon
everywhere.

**Anchor every global rule to your own page:**

```css
html[data-page="BS"] .card { … }
```

**The specificity trap.** Newer wrappers wrap primitives in `:where()` so
section modifiers can beat base rules — but `:where()` contributes **zero**
specificity. `html[data-page="BS"] :where(.btn--ink:hover)` scores (0,1,1) and
**loses** to a leaked, unscoped `.btn:hover` at (0,2,0). If your control looks
wrong, suspect a leak from another family before you suspect your own CSS.

Never declare a palette on a bare `:root`.

---

## 6. The font sentinel — silent, and it has shipped broken twice

`astro-builder` defaults `layout.fontPairing` to the literal string `'modern'`
for any owner who never opened the font picker — which is most of them.
`lockVariant` does **not** blank it. Without this guard the engine force-swaps
your design's fonts on nearly every real site:

```js
pairing === 'modern' ? '' : pairing
```

Glacier (`barbershop:BP`) shipped without it. Its preview looked right because
the preview seed said `'auto'`, while every real site rendered in Space Grotesk.

**When you seed the fixture to check your render, use `fontPairing: 'modern'`,
not `'auto'`.** `'auto'` hides the bug.

Gate any wrapper-side palette fix on `__themeScheme`, never on `__overrideCss` —
a font pick alone makes the override block non-empty.

---

## 7. Mobile and tablet — not an afterthought

Most Tendso customers reach these sites on a phone, on mobile data. A template
that only works at 1440px is not finished.

The house breakpoints are already settled. Measured across every template:

| breakpoint | uses | what it is for |
|---|---|---|
| `max-width: 760px` | 610 | **Phone.** Stack to one column, hamburger nav, full-width CTAs |
| `max-width: 520px` | 338 | Small-phone refinement — tighten type and padding |
| `max-width: 900px` | 159 | **Tablet / narrow laptop** |

**Use 760, 520 and 900. Do not invent your own.** The scattered 820 / 860 / 880
breakpoints in older wrappers are the mess, not the model — a nav that hides at
760 while its replacement appears at 980 leaves a **dead zone** where there is
no navigation at all. That exact bug shipped in the salonspa family.

Requirements:

- **A hamburger nav in the header.** 44 of 50 header components already have
  one (`.nav-burger` plus an inline toggle). Copy the pattern from your family's
  header, or from `hospitality/HeaderBJ`.
- **No horizontal overflow at 360px.** That is the test width — it is narrower
  than most phones on purpose. Check it, do not assume it.
- **Hide and show at the SAME breakpoint.** If the desktop nav hides at 760, the
  burger appears at 760. Not 761, not 980.
- **Type must never grow as the viewport narrows.** A base
  `font-size: clamp(min, Nvw, max)` restated at a narrower breakpoint can yield
  *more* at that breakpoint than one pixel above it, so the heading jumps up as
  the window shrinks. `scripts/check-type-ladders.mjs` enforces this — it is one
  of the five guards, and it has a baseline of 32 known offenders it will not
  let you add to.
- **Do not force one column where two already fit.** Stat bands and small
  galleries that sit two-up at 360px without overflowing are deliberate; forcing
  them single-column looks worse. Judge it at 360px rather than applying a rule.

Verify at three widths, not one: **360**, **768** and **1440**. The tablet width
is where the dead zones live, and it is the one people skip.

## 8. Files you must touch

Pick your letter from the end of the alphabet series (`BS`, `BT`, …) and check
it is unused. A design's "reserved" letters are a **collision, not a courtesy** —
one handover reserved L–P, all five of which were live templates.

| # | File | What |
|---|---|---|
| 1 | `astro-site-template/src/components/<family>/*XX.astro` | Your section components |
| 2 | `astro-site-template/src/components/<family>/PageXX.astro` | The wrapper |
| 3 | `astro-site-template/src/pages/index.astro` | **Three edits**: the import, the family letter regex, the dispatch line |
| 4 | `components/editor/templateCatalog.ts` | `{ letter, code, label, tagline, preview }`. Add `manualOnly: true` unless new shops should get the design automatically: one more automatic design in a family changes which one its existing shops get |
| 5 | `components/editor/templateSectionLabels.ts` | What your template calls each section |
| 6 | `public/template-previews/xx.html` | Generated — see below |

Then regenerate:

```bash
npm run templates:sync
```

> `build-template-previews.mjs` rewrites **all** previews. Afterwards run
> `git checkout -- public/template-previews/` and re-add only your new file, or
> the diff carries ~47 no-op files.

---

## 9. Verify — do not skip this

```bash
npm run check:templates     # all five guards
npx tsc --noEmit
npx jest
node astro-site-template/build-worker.mjs "<ABSOLUTE path to astro-site-template>"
node scripts/check-template-editor.mjs --only "<family>:XX"     # your design only, fast
node scripts/check-template-editor.mjs                          # every design, before you push
```

The astro build **does** run locally (the Next build does not). Pass the path
absolute — a relative one creates a nested cache directory.

### The template editor check

The guards read your source. This check builds the real page with a marker in
every editor field and reads the result, in a browser where it has to. It needs
`npm ci --omit=dev` run once in `astro-site-template`, and Chrome or Edge.

| It reports | Meaning | Fix |
|---|---|---|
| `fixed` | Words your design prints that no field holds | Bind them to a field, or remove them |
| `fallback` | Stand-in words that appear when a field is empty | Leave the spot out instead |
| `no-input` | A hook on a path the editor has no input for | Use a path the editor offers |
| `dead-input` | The editor offers an input that changes nothing | Show the field, or stop naming its path |
| `still-shows` | A section left on the page when empty or switched off | Leave the section out |
| `overflow` | Content wider than the screen at 360, 768 or 1440 px | Let it wrap or shrink |

- **A comment can create a dead input.** The field list is generated from any
  `root.path` text in your components, comments included. Do not write paths you
  do not use.
- A few words may be printed as they are, such as "Skip to content" and "Get
  directions". The full list, with reasons, is `APPROVED_TEXT` in
  `scripts/template-editor-check/analyze.mjs`.
- `--only` is a quick look: it leaves out the CSS of the other designs, so a
  width can differ. The full check decides.
- Older designs have known problems in `scripts/template-editor-baseline.json`.
  **A new design gets no entries.** When you fix an old problem, run the check
  with `--prune` to take it off the list. Never add to the list.
- It opens the pages with fallback fonts and no network. Still look at the page
  with its real fonts.

**Then look at the render, twice**, by seeding
`astro-site-template/src/data/site-data.json` with your `customizations.heroStyle`:

1. **Full payload** — everything renders, nothing overflows, no leaked styling.
2. **Empty first-build payload** — every section must **hide itself** rather
   than ship an empty shell. A template that renders a heading over nothing is
   how fabricated-looking pages reach customers.

`git checkout --` the fixture when you are done. Note it ships with
`visibility.trustBlock: false` and empty `testimonials.items`, so those two
sections legitimately do not render — augment the fixture before concluding a
section is broken. And overwrite **every** `content.*` key: the tracked fixture
is a real submission, and a partial seed leaks that business's data into your
committed preview.

---

## 10. Definition of done

- [ ] Every visible string and image has a `data-field` / `data-image-field` / `data-href-field`, except menu words that repeat a section's own
- [ ] Every path starts with a declared root — `check-template-field-roots` passes
- [ ] No forbidden class names; primitives declare their own background
- [ ] Every `is:global` rule anchored to `html[data-page="XX"]`
- [ ] Font sentinel present; fixture seeded with `'modern'`
- [ ] All five guards pass, `tsc` clean, `jest` green, astro build succeeds
- [ ] `node scripts/check-template-editor.mjs` passes with **no** baseline entry for your design
- [ ] Rendered twice — full payload, and empty payload with every section hiding
- [ ] Checked at 360px, 768px and 1440px — no overflow, nav reachable at every width
- [ ] Previews diff contains **only** your new file

---

## 11. What not to do

- **Do not trade the design away.** If a design file was handed over, reproduce
  it — its palette and layout are the spec, not a starting point.
- **Do not invent content.** No placeholder testimonials, no made-up
  certifications, no invented opening hours. A blank section is correct; a
  fabricated one has reached real customers before.
- **Do not hard-code anything an owner might want changed.**
- **Do not edit the `.generated.ts` files by hand.** Change the components and
  regenerate. A hand-edit is wiped by the next `templates:sync`.

---

## 12. Starting from a mockup

A generated mockup is a picture of a **look**. Use its layout, spacing, colours,
shapes and font style. Never use its words, prices, names, reviews or claims.

1. **Known sections only.** If the mockup shows something that is not one of the
   sections in this guide, such as a booking form, a chat box or an awards strip,
   leave it out. A new section is a separate decision for the owner.
2. **Write the map before any code.** List every spot in the mockup that holds
   text, a photo or a link, and the field it will use, for example
   `Small line above the services heading -> services.tag`. A spot with no field
   is removed from the design. Put the map in the pull request.
3. **Start from `hospitality:BJ`** (section 3) and restyle it.
4. **Decide what each spot does when its field is empty.** The mockup only shows
   the full page.
5. Finish with sections 9 and 10, like any other design.

### Prompt for the mockup images

Paste this as it is. It is a design exploration, not a customer submission.

```text
This is NOT a customer submission. Do not run the tendso-studio procedure, do not
run push_to_convex.py, do not post to Slack, and do not save any memories.

Task: design exploration only. Create 3 different full-page website mockups for a
made-up laundry and general service shop in the Philippines called "Sample Shop".
For each option make 2 images: a desktop view and a phone view of the same design.
That is 6 images in total, at 2K, in the tallest aspect ratio available.

Show these sections in this order: header with menu, main banner with photo and
button, short facts strip, services with prices, why choose us, photo gallery,
about the shop, how it works in steps, customer reviews, areas served, location
with map and opening hours, questions and answers, final call-to-action, footer.
Do not add other sections, pop-ups, booking forms or chat boxes.

Make the 3 options clearly different in layout, colors and fonts. They must also
suit a repair, printing or cleaning shop, so avoid laundry-only shapes or icons
in the layout. Keep text large and readable on a phone. Use placeholder words
only: no real brands, awards, ratings or claims.

Label them Option 1, 2 and 3. Finish with one line per option naming its main
colors and font style.
```
