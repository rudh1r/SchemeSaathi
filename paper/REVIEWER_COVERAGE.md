# Reviewer coverage — what the revision answers

Every item below was raised in the three reports or the decision sheet. Section
references point to the final 5-page manuscript
(`paper/SchemeSaathi_MPCON_final.tex`). Nothing is marked addressed unless a
committed artefact or a proof supports it.

## Decision-sheet questions

| # | Question | Status | Where / evidence |
|---|---|---|---|
| Q1 | What implements E(U,s): rules, an LLM, or both? | **Addressed** | §III-C, Eq. (2): deterministic rules. Code: `backend/src/eligibility/evaluate.js`. Fig. 1 caption: the model does not assign the class. |
| Q1b | Source of the 8 s eligibility latency | **Addressed** | §V-G: rule evaluation 0.038 ms, dense 30.7 ms, hybrid 374 ms, whole response 9.59 s (14.60 s P95). Stage traces were not recorded, so the remainder is not apportioned. |
| Q2 | Knowledge-base size; are the 21 benchmark schemes the whole corpus? | **Addressed** | §III-A: 112 records = 49 curated + 53 auto-derived + 10 empty. §IV-A: the 133 cases cover exactly the 49 curated sets. |
| Q3 | Who wrote the queries and judged RAG outputs; agreement; rubric | **Partially** | §IV-A: project-authored, AI-assisted, no independent adjudication. §V-F: coauthor review and an earlier round's negative agreement disclosed; no rubric score reported. No independent raters — stated in §VII. |
| Q4 | Reconcile macro recall 83.33 %, macro F1 86.41 %, Ineligible precision 93.33 % with Fig. 4 | **Addressed** | Table II is recomputed from the fixtures. Every cell, marginal, macro average, coverage figure and Wilson bound was re-derived with `backend/scripts/offline_eligibility_eval.js` and matches. The old, unreconcilable figures are gone. |
| Q5 | Compare with BM25, hybrid, a no-eligibility RAG variant, myScheme search | **3 of 4** | §V-A adds BM25 and alias-augmented BM25 with exact McNemar tests. §V-F adds a seven-pair generation ablation. No matched myScheme comparison was obtainable; §II and §VII say so. |
| Q6 | End-to-end performance when retrieval errors propagate | **Addressed** | §V-E: offline replay without the scheme name, 43/52 before status reranking, 47/52 after; all 47 were already in the candidate pool. The 9-profile gap measures the cost of dropping the name. |
| Q7 | Behaviour with Hindi or code-mixed queries | **Addressed (diagnostic)** | §V-A reports the 24-query set inline (dense 41.67 %, BM25 50.00 %, bridged BM25 75.00 %). §V-E records that all six Hindi/Hinglish prompts in the archived run retrieved nothing. §VII says the set is too small for a general claim. |

## Review 3 (rejection)

| Demand | Status | Where |
|---|---|---|
| Contribution beyond a standard RAG pipeline | **Addressed differently** | Theorem 1 (one-sided error) plus the query-style analysis. The paper claims a finding about where fusion helps and a property of the rule layer, not a new algorithm. |
| Components specified | **Addressed** | §III-A/B: MiniLM-L6-v2, ChromaDB, BM25 k1=1.5/b=0.75, c=60, wD=0.6, wB=1.4, 25 candidates, gpt-oss-20b, temperature 0.2, 900 tokens. All verified against `src/config.js`. |
| Larger, independently constructed benchmark | **Not addressed** | §VIII lists it as the top future-work item. Cannot be produced before the deadline. |
| Strong baselines and ablations | **Partially** | Strong lexical baselines and paired tests: yes. Ablation: seven pairs, explicitly stated as insufficient to estimate an effect. |
| End-to-end and multi-turn evaluation | **Partially** | End-to-end replay added. Multi-turn is a simulation over 103 cases, not a live dialogue. |
| User study | **Not addressed** | §VII. |
| Multilingual | **Partially** | 24-query diagnostic plus the documented failure of the archived Hindi prompts. The bridge is a curated lookup, not a translation model, and §V-A says so. |
| Safety | **Partially** | Prompt-injection disclosure reported in Table III; ethics section retained. No red-teaming. |
| Structurally uninformative metrics (P@3, F1@3) | **Addressed** | Removed. Only Top-1, Hit@3, MRR and per-class P/R/F1 remain. |
| Perfect RAG scores from an unspecified rubric | **Addressed by removal** | The kappa and 4.7/5 averages are no longer reported: the scoring sheet is empty, so they were unverifiable. Automated checks and the failure review remain. |

## Review 1 and Review 2

Review 1's positive points (three-valued abstention, provenance, staged
evaluation) are retained and now proved rather than asserted. Review 2 was a
changelog, not an evaluation; its items (abstract, introduction, methodology,
experiments, limitations, references) are reflected in the current draft.

## Defects found and fixed during this revision

1. **Ten schemes answered `Eligible` to every profile.** `evaluate.js` returned
   `Eligible` for any unreviewed empty rule set, including Antyodaya Anna
   Yojana. The paper had claimed this was fixed; it was not. The evaluator now
   abstains, a regression test encodes it, `npm test` passes 56/56, and the
   133-case benchmark is unchanged at 120/133.
2. **The paper said all queries name the scheme.** 198 of 260 do not. The
   manuscript now reports the split, which is also the strongest positive
   result in it.
3. **Harness counts were partly unreproducible.** The leaf count of 256 was
   right, but 897 probes and 244 deletions could not be regenerated.
   `rule_harness.js` now expands the 15 `any_of` groups: 247 top-level and 256
   atomic conditions, 868 probes, 254 deletions, zero unexpected states.
4. **Test count drifted with the checkout.** The suite is 56/56 after the
   reliability-guard merge; the earlier 28/28 count came from a tree without
   those tests.
5. **An unexplained 255/260** in the replay narrative removed.

## Verdict

Ten of the eighteen items are fully addressed; six are partial and two are not
addressed. Remaining open: an independent benchmark and a user study (not
addressed); a clean multi-turn evaluation, a matched myScheme comparison, an
ablation large enough to estimate an effect, and independent answer raters
(partial). All are disclosed in the paper rather than argued around. That is the
honest boundary of what this artefact supports.

## Still outstanding before submission

- [x] Earlier venue rejected (confirmed by the author); no dual submission.
- [x] MPCON page limit of 5 pages met (5 pages, IEEEtran conference class,
      official template author block).
- [ ] Mint the artefact DOI and add it to §VII.
- [ ] Read the PDF once, end to end, as the author of record.
