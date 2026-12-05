"""
Canonical query-style split for the English retrieval benchmark.

A query is NAME-BEARING if it contains the target scheme's full label, a
parenthesised acronym, or any single distinctive token of at least five
characters; it is DESCRIPTIVE otherwise. Distinctive tokens are alphabetic
words taken from the scheme label and its parenthesised expansion, excluding a
fixed list of generic programme and category words (scheme, yojana, women,
rural, health, ...). Because one distinctive token is enough, the DESCRIPTIVE
set is conservative: a query that mentions any distinctive word of the label is
excluded from it.

The classifier lives in analysis_split_named_vs_descriptive.py; this script
imports it so that the paper's split can never diverge from the one used to
produce the tables.

Writes retrieval_query_style.json and prints per-subset metrics with exact
McNemar tests and Wilson intervals.

    python scripts/query_style_eval.py
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from analysis_split_named_vs_descriptive import (  # noqa: E402
    classify,
    mcnemar_exact,
    wilson,
)


def load(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as fh:
        return json.load(fh)


def score(res, ids, k):
    return sum(1 for i in ids if set(res[i]["ranked"][:k]) & set(res[i]["relevant"]))


def mrr(res, ids):
    total = 0.0
    for i in ids:
        for rank, s in enumerate(res[i]["ranked"][:10], 1):
            if s in res[i]["relevant"]:
                total += 1.0 / rank
                break
    return total / len(ids)


def discordant(a, b, ids, k):
    wins = losses = 0
    for i in ids:
        a_ok = bool(set(a[i]["ranked"][:k]) & set(a[i]["relevant"]))
        b_ok = bool(set(b[i]["ranked"][:k]) & set(b[i]["relevant"]))
        if b_ok and not a_ok:
            wins += 1
        elif a_ok and not b_ok:
            losses += 1
    return wins, losses


def main():
    bench = {q["id"]: q for q in load("retrieval_benchmark.json")}
    systems = {
        "Dense": {r["id"]: r for r in load("retrieval_results_raw.json")},
        "BM25": {r["id"]: r for r in load("lexical_baseline_results_raw.json")},
        "Hybrid": {r["id"]: r for r in load("hybrid_retrieval_results_raw.json")},
    }

    rows = []
    for qid, q in bench.items():
        if q.get("type") == "out_of_scope":
            style = "out_of_scope"
        elif classify(q["query"], q["expected_scheme"], False):
            style = "name_bearing"
        else:
            style = "descriptive"
        rows.append({
            "id": qid,
            "type": q.get("type"),
            "query": q["query"],
            "expected_scheme": q["expected_scheme"],
            "style": style,
        })

    with open(os.path.join(HERE, "retrieval_query_style.json"), "w", encoding="utf-8") as fh:
        json.dump(rows, fh, indent=1, ensure_ascii=False)

    groups = {
        "descriptive": [r["id"] for r in rows if r["style"] == "descriptive"],
        "name-bearing": [r["id"] for r in rows if r["style"] == "name_bearing"],
    }
    groups["all in-scope"] = groups["descriptive"] + groups["name-bearing"]

    for group, ids in groups.items():
        print(f"\n{group} (n={len(ids)})")
        for name, res in systems.items():
            t1, h3 = score(res, ids, 1), score(res, ids, 3)
            l1, u1 = wilson(t1, len(ids))
            l3, u3 = wilson(h3, len(ids))
            print(f"  {name:<7} Top-1 {100*t1/len(ids):6.2f} [{l1:5.1f},{u1:5.1f}]"
                  f"   Hit@3 {100*h3/len(ids):6.2f} [{l3:5.1f},{u3:5.1f}]"
                  f"   MRR {mrr(res, ids):.3f}")

        for label, base, k in (("hybrid vs dense Top-1", "Dense", 1),
                               ("hybrid vs BM25 Top-1", "BM25", 1),
                               ("hybrid vs BM25 Hit@3", "BM25", 3)):
            w, l = discordant(systems[base], systems["Hybrid"], ids, k)
            print(f"  {label:<22}: {w} wins, {l} losses, p={mcnemar_exact(w, l):.6f}")


if __name__ == "__main__":
    main()
