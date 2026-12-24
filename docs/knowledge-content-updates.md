# Current app-flow knowledge

The source-reviewed content in `convex/knowledgeContent/` supplements the shared
KB with current owner, creator, field-agent and admin workflows. Each guide has
source comments pointing to the implemented screens and backend rules.

| Pack | Topics |
| --- | --- |
| Common and team | One app/account roles, sign-in methods, Ask Tendso handoff, interview, preview/change/payment/publication stages, admin visit assignment and Discord draft review |
| Owners | Multiple businesses, shared draft recovery/conflicts, who holds the phone, visit requests and pins, preview/change requests, payment matching/down payments, expired checkout, notifications/settings and creator codes |
| Creators/affiliates | Sales/payment/credit distinctions, agent invitation attribution, commission-window bars, poster/QR exports, cash-out lifecycle and account privacy |
| Field agents | Map/Finds/Spot a shop, same-phone capture drafts, business-type corrections, labeled photos and full-screen replacement, review/resend, certification, upload recovery and earnings history |

The update replaces stale fixed photo-count, turnaround, revision and submission
instructions at their existing slugs. Existing saved links remain useful. The
certification article moves to signed-in field-agent Help so it can be read
before certification. Operational Wiki guides keep the certification gate.

Use the admin-authorized `knowledgeFlowGuides.preview` to review the planned
article and linked-FAQ changes. Pass its complete article revision guards
(`slug`, `updatedAt`) and FAQ guards (`id`, `answer`) to
`knowledgeFlowGuides.publish`. Stale or incomplete guards reject the whole
transaction. A captured Q&A or unpublished draft at a curated slug blocks
publication and requires manual review. Unrelated material is untouched.

The publisher preserves explicit existing access rules and category metadata;
the reviewed certification move is the narrow exception described above. New
role categories inherit the audiences and access of their guides. Linked FAQ
answers are refreshed while their access settings stay intact. Re-running an
unchanged catalogue creates no duplicate articles or extra indexing work.

Changed, published articles schedule the existing embedding job so both keyword
and semantic retrieval can use their current content. Tests leave those jobs
pending and call no AI or messaging service. Publishing these source-reviewed
guides does not approve captured Discord replies or AI training drafts.

Content is served directly from Convex. Updating the development KB appears in
the test website and mobile preview without publishing another app bundle.
Production content remains a separate deployment decision.

## One-time /help price correction (December 2026)

`convex/knowledgeHelpFacts.ts` corrects 14 public rows (8 articles, 5 linked
FAQs, 1 category description) that still carried August prices and timing. It is
an internal mutation, so only someone with deployment access can run it.

- It compares each row with the text production served on 2026-12-23. One edited,
  missing or duplicated row blocks the whole run. A rerun changes nothing.
- It writes article title, summary, keywords and body, FAQ answers and the
  category description. Access, status, counters and every other row are untouched.
- The output lists `before` and `after` for each row. Save it. `revert: true`
  puts the old text back, under the same guard.

The development rows already differ, so a dry run there reports them as blocked.

### Shipping only this function to production

`npx convex deploy` replaces the whole function set. Deploying `main` could also
release backend changes that are being held back. Get owner approval, then:

1. Find the commit production is running. Do not assume it is `main`: compare the
   source shown under Functions in the production Convex dashboard, and
   `npx convex function-spec --prod`, with the candidate commit.
2. Make a clean worktree at that commit and run `npm ci`. Copy in only
   `convex/knowledgeHelpFacts.ts` and add its two lines to
   `convex/_generated/api.d.ts`. Check that `packages/shared/pricing.ts` there
   still has the current amounts.
3. Run `npx convex deploy --dry-run --verbose` against production. The only
   change may be the added `knowledgeHelpFacts` module: no removed function, and
   no schema, index, cron or environment change. The dry run does not show
   edits inside existing modules, so step 1 has to be certain.
4. Deploy from that worktree. Then dry-run, read all 14 rows, and apply:

   ```sh
   npx convex run --prod knowledgeHelpFacts:correct
   npx convex run --prod knowledgeHelpFacts:correct '{"apply": true}'
   ```

   Expect `toUpdate: 14, blocked: 0`, then `applied: true`. If any row is blocked,
   stop and review it.
5. Read `/help` and the eight articles, and check that the scheduled embedding
   jobs succeeded. `knowledgeAI:backfillEmbeddings` retries any that failed.

If the live commit cannot be established, do not deploy. An admin can make the
same edits by hand in the Knowledge library, using the dry-run text as the copy.
