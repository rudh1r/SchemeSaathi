"""
Builds a manual labelling sheet for the query-style split.

The paper must not report the split on a regex heuristic alone: a reviewer will
ask who classified the queries. This script:

  1. writes manual_label_sheet.csv (all 270 rows, auto label + blank column)
  2. writes ambiguous_review.csv (only the rows where the strict rule matched on
     a single name token, i.e. the cases a human should actually eyeball)
  3. prints counts so the numbers quoted in the paper are reproducible

Definitions used (identical to analysis_split_named_vs_descriptive.py):
  named        : the query names the scheme - full name, its acronym, or a
                 distinctive name token appears verbatim
  descriptive  : the query describes circumstances or benefits without naming
                 the scheme
"""
import csv
import json
import os
import re

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

GENERIC = {
    "scheme", "yojana", "pradhan", "mantri", "mission", "national", "pension",
    "bima", "sahay", "fund", "programme", "program", "grant", "assistance",
    "post", "matric", "scholarship", "loan", "subsidy", "insurance", "support",
    "benefit", "welfare", "development", "authority", "corporation", "board",
    "ministry", "government", "india", "indian", "central", "state",
}
TOKEN = re.compile(r"[a-z0-9]+")


def name_parts(expected):
    low = (expected or "").lower()
    acr = [a.lower() for a in re.findall(r"\(([^)]+)\)", expected or "")]
    toks = {w for w in TOKEN.findall(low) if len(w) >= 5 and w not in GENERIC}
    return low, acr, toks


def classify(query, expected):
    q = (query or "").lower()
    low, acr, toks = name_parts(expected)
    if low and low in q:
        return "named", "full name"
    if any(a in q for a in acr):
        return "named", "acronym"
    hits = [t for t in toks if t in q]
    if hits:
        return "named", "token:" + ",".join(sorted(hits))
    return "descriptive", ""


def main():
    bench = json.load(open(os.path.join(HERE, "retrieval_benchmark.json"), encoding="utf-8"))

    rows, ambiguous = [], []
    for q in bench:
        if q.get("type") == "out_of_scope":
            continue
        label, why = classify(q["query"], q["expected_scheme"])
        rows.append({
            "id": q["id"],
            "auto_label": label,
            "matched_by": why,
            "query": q["query"],
            "expected_scheme": q["expected_scheme"],
            "your_label (named/descriptive)": "",
            "notes": "",
        })
        if label == "named" and why.startswith("token:"):
            ambiguous.append(rows[-1])

    with open(os.path.join(HERE, "manual_label_sheet.csv"), "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    with open(os.path.join(HERE, "ambiguous_review.csv"), "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(ambiguous)

    named = sum(1 for r in rows if r["auto_label"] == "named")
    desc = len(rows) - named
    print(f"in-scope rows      : {len(rows)}")
    print(f"auto named         : {named}")
    print(f"auto descriptive   : {desc}")
    print(f"needs human check  : {len(ambiguous)}  (ambiguous_review.csv)")
    print()
    print("Check only ambiguous_review.csv. If a row there is really descriptive,")
    print("set your_label=descriptive and re-run the split analysis.")
    print()
    for r in ambiguous[:12]:
        print(f"  {r['id']}  {r['matched_by']:<22} {r['query'][:70]}")


if __name__ == "__main__":
    main()
