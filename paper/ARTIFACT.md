# Artefact release checklist

The manuscript says "the evaluation scripts, fixtures, per-query rankings and
rule harness are released with the paper". This file records what is in the
release, how to reproduce every headline number, and the two account-bound
steps (GitHub push and Zenodo DOI).

## 1. What is in the release

```
backend/run_eval_v2.js
backend/run_eligibility_eval.js
backend/scripts/offline_eligibility_eval.js
backend/scripts/rule_harness.js
backend/scripts/query_style_eval.py
backend/scripts/analysis_split_named_vs_descriptive.py
backend/scripts/build_manual_label_sheet.py
backend/src/eligibility/            (engine, rules, evaluator)
data/schemes.json
backend/retrieval_benchmark.json
backend/retrieval_query_style.json
backend/retrieval_benchmark_style_labels.json
backend/multilingual_benchmark.json
backend/eligibility_test_cases_v2.json
backend/eligibility_test_cases_v3.json
backend/rag_test_queries_v2.json
backend/*_results_raw.json          (per-query rankings)
backend/*_metrics.json
RESULTS.md
paper/                              (this manuscript, class file, notes)
```

Do **not** include `.env`, API keys, or the empty `rag_manual_scoring_sheet.csv`
without a note that it is unscored.

## 2. Push the snapshot

The repository is already initialised and `origin` is
`https://github.com/rudh1r/SchemeSaathi.git`.

```powershell
cd C:\Users\Rudhir\Desktop\SchemeSaathi
git add backend data RESULTS.md paper
git commit -m "SchemeSaathi: evaluation artefacts for MPCON submission"
git tag -a v1.0-submission -m "Artefact snapshot for submission"
git push origin main --tags
```

Then create a GitHub Release from the `v1.0-submission` tag. A release (rather
than only a branch) is what Zenodo can mint a DOI from.

## 3. Mint a DOI

1. Log in to https://zenodo.org with the GitHub account.
2. Settings -> GitHub -> enable `rudh1r/SchemeSaathi`.
3. Create the GitHub release for `v1.0-submission`; Zenodo mints the DOI.
4. Add it to the paper's Reproducibility sentence:

```latex
\textbf{Reproducibility.} Scripts, fixtures, per-query rankings and the rule
harness are released at \url{https://doi.org/10.5281/zenodo.XXXXXXX}.
```

## 4. Verify the release reproduces the paper

From a clean clone, with no database, no vector store and no API key:

```bash
cd backend
npm install
npm test
#   expect 56/56

node scripts/offline_eligibility_eval.js eligibility_test_cases_v2.json
#   expect 120/133, 90.23 %, Wilson 84.0-94.2 %

node scripts/rule_harness.js
#   expect 247 top-level / 256 atomic conditions, 868 probes,
#   254 deletions, 0 unexpected states

node run_eval_v2.js lexical
#   expect BM25 87.76 % Top-1 on 245 single-relevant queries

python scripts/query_style_eval.py
#   expect name-free 198 / name-containing 62 and the Table I figures:
#   descriptive hybrid 88.38 Top-1, 98.48 Hit@3, 0.934 MRR
#   hybrid vs dense 38 wins / 10 losses, p = 0.000062
#   hybrid vs BM25 Hit@3 7 wins / 1 loss, p = 0.070312
```

Paste that block into the release notes. A reviewer who can run five commands
and get the headline numbers stops asking whether the work is real.

## 5. Keep out of the repository

- `backend/.env`
- any file containing `GROQ_API_KEY`, `MONGODB_URI`, `JWT_SECRET`
- `node_modules/`
- the `chroma_db/` binary store (regenerate with the embedding script)

## 6. Two claims to check before publishing

1. The acknowledgment names specific model versions. Confirm the exact strings
   against what was actually used; a wrong version is the first thing a reader
   will notice.
2. The paper reports "seven pairs" of ablation generations. Confirm that count
   against the archived run logs before signing off.
