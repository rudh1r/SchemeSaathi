"""
Re-slices the existing English retrieval raw results by query style.

Motivation: the paper states that all retrieval queries "name expected schemes",
so the benchmark measures known-item ranking only. Inspection of
retrieval_benchmark.json shows a large share of queries are descriptive
("I have a small farm and want yearly cash support..."). This script quantifies
that split and recomputes Top-1 / Hit@3 per subset, with no new retrieval runs.

Classification rules (both reported; strict is the defensible headline):
  STRICT name-bearing  : the full scheme name, its parenthesised acronym, or a
                         single distinctive name token (>=5 chars, not generic)
                         appears verbatim in the query.
  LOOSE  name-bearing  : any name token of length >=4 appears in the query.
  DESCRIPTIVE          : neither of the above.
"""
import json
import re
import os
import math

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

GENERIC = {
    "scheme", "yojana", "pradhan", "mantri", "mission", "national", "pension",
    "bima", "sahay", "fund", "programme", "program", "grant", "assistance",
    "post", "matric", "scholarship", "loan", "subsidy", "insurance", "support",
    "benefit", "welfare", "development", "authority", "corporation", "board",
    "ministry", "government", "india", "indian", "central", "state",
    # category words that appear in scheme labels but do not identify a scheme
    "girls", "women", "woman", "urban", "rural", "health", "merit", "credit",
    "finance", "financial", "infrastructure", "immunisation", "immunization",
    "disabled", "disability", "persons", "person", "children", "child",
    "senior", "citizens", "farmer", "farmers", "farming", "employment",
    "education", "educational", "housing", "food", "security", "water",
    "sanitation", "energy", "power", "solar", "students", "student",
    "families", "family", "workers", "worker", "labour", "labor", "skill",
    "training", "livelihood", "livelihoods", "business", "enterprise",
    "entrepreneur", "startup", "agriculture", "agricultural", "crop",
    "pensioners", "widow", "widows", "mother", "mothers", "maternal",
}

TOKEN = re.compile(r"[a-z0-9]+")


def tokens(text):
    return set(TOKEN.findall((text or "").lower()))


def name_tokens(expected):
    out = set()
    for w in tokens(expected):
        if len(w) >= 4 and w not in GENERIC:
            out.add(w)
    return out


def acronyms(expected):
    return [a.lower() for a in re.findall(r"\(([^)]+)\)", expected or "")]


def classify(query, expected, loose=False):
    q = (query or "").lower()
    if (expected or "").lower() in q:
        return True
    if any(a in q for a in acronyms(expected)):
        return True
    toks = name_tokens(expected)
    minlen = 4 if loose else 5
    hits = [t for t in toks if len(t) >= minlen and t in q]
    if loose:
        return len(hits) >= 1
    # strict: one distinctive token is enough (scheme names are distinctive)
    return len(hits) >= 1


def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, (c - h) * 100), min(100.0, (c + h) * 100))


def metrics(rows):
    n = len(rows)
    if n == 0:
        return None
    top1 = sum(1 for r in rows if r["ranked"] and r["ranked"][0] in r["relevant"])
    hit3 = sum(1 for r in rows if set(r["ranked"][:3]) & set(r["relevant"]))
    rr = 0.0
    for r in rows:
        for i, s in enumerate(r["ranked"][:10], 1):
            if s in r["relevant"]:
                rr += 1.0 / i
                break
    return {
        "n": n,
        "top1": 100.0 * top1 / n,
        "hit3": 100.0 * hit3 / n,
        "mrr": rr / n,
        "top1_k": top1,
        "hit3_k": hit3,
        "top1_ci": wilson(top1, n),
        "hit3_ci": wilson(hit3, n),
    }


def mcnemar_exact(b, c):
    """Two-sided exact McNemar on discordant counts."""
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    tail = sum(math.comb(n, i) for i in range(0, k + 1)) / (2 ** n)
    return min(1.0, 2 * tail)


def main():
    bench = {
        q["id"]: q
        for q in json.load(open(os.path.join(HERE, "retrieval_benchmark.json"), encoding="utf-8"))
    }
    # If the authors have filled manual_label_sheet.csv, those labels win.
    manual = {}
    sheet_path = os.path.join(HERE, "manual_label_sheet.csv")
    if os.path.exists(sheet_path):
        import csv as _csv
        with open(sheet_path, encoding="utf-8") as fh:
            for row in _csv.DictReader(fh):
                v = (row.get("your_label (named/descriptive)") or "").strip().lower()
                if v in ("named", "descriptive"):
                    manual[row["id"]] = v
    if manual:
        print(f"using {len(manual)} manual labels from manual_label_sheet.csv")
    dense = {
        r["id"]: r
        for r in json.load(open(os.path.join(HERE, "retrieval_results_raw.json"), encoding="utf-8"))
    }
    hybrid = {
        r["id"]: r
        for r in json.load(open(os.path.join(HERE, "hybrid_retrieval_results_raw.json"), encoding="utf-8"))
    }
    lexical = {
        r["id"]: r
        for r in json.load(open(os.path.join(HERE, "lexical_baseline_results_raw.json"), encoding="utf-8"))
    }

    for label, loose in (("STRICT", False), ("LOOSE", True)):
        named_ids, desc_ids = [], []
        for qid, q in bench.items():
            if q.get("type") == "out_of_scope":
                continue
            if qid in manual:
                is_named = manual[qid] == "named"
            else:
                is_named = classify(q["query"], q["expected_scheme"], loose)
            (named_ids if is_named else desc_ids).append(qid)

        print("=" * 78)
        print(f"{label} split  |  name-bearing {len(named_ids)}  |  descriptive {len(desc_ids)}  "
              f"|  total {len(named_ids) + len(desc_ids)}")
        print("=" * 78)

        for group, ids in (("name-bearing", named_ids), ("descriptive", desc_ids), ("all in-scope", named_ids + desc_ids)):
            dr = [dense[i] for i in ids if i in dense]
            hr = [hybrid[i] for i in ids if i in hybrid]
            lr = [lexical[i] for i in ids if i in lexical]
            dm, hm, lm = metrics(dr), metrics(hr), metrics(lr)
            if not dm or not hm:
                continue
            print(f"\n{group} (n={dm['n']})")
            for name, mm in (("dense ", dm), ("BM25  ", lm), ("hybrid", hm)):
                if not mm:
                    continue
                print(f"  {name}  Top-1 {mm['top1']:6.2f} [{mm['top1_ci'][0]:.1f},{mm['top1_ci'][1]:.1f}]"
                      f"   Hit@3 {mm['hit3']:6.2f} [{mm['hit3_ci'][0]:.1f},{mm['hit3_ci'][1]:.1f}]   MRR {mm['mrr']:.3f}")

            def paired(a, bset, idset):
                b = c3 = 0
                for i in idset:
                    a_ok = bool(set(a[i]["ranked"][:1]) & set(a[i]["relevant"]))
                    b_ok = bool(set(bset[i]["ranked"][:1]) & set(bset[i]["relevant"]))
                    if b_ok and not a_ok:
                        b += 1
                    if a_ok and not b_ok:
                        c3 += 1
                return b, c3

            b, c3 = paired(dense, hybrid, ids)
            print(f"  Top-1  hybrid over dense : wins {b} / losses {c3}   McNemar p={mcnemar_exact(b, c3):.6f}"
                  f"   delta {hm['top1'] - dm['top1']:+.2f}")
            if lm:
                b, c3 = paired(lexical, hybrid, ids)
                print(f"  Top-1  hybrid over BM25  : wins {b} / losses {c3}   McNemar p={mcnemar_exact(b, c3):.6f}"
                      f"   delta {hm['top1'] - lm['top1']:+.2f}")
                b3, c33 = 0, 0
                for i in ids:
                    a_ok = bool(set(lexical[i]["ranked"][:3]) & set(lexical[i]["relevant"]))
                    b_ok = bool(set(hybrid[i]["ranked"][:3]) & set(hybrid[i]["relevant"]))
                    if b_ok and not a_ok:
                        b3 += 1
                    if a_ok and not b_ok:
                        c33 += 1
                print(f"  Hit@3  hybrid over BM25  : wins {b3} / losses {c33}   McNemar p={mcnemar_exact(b3, c33):.6f}"
                      f"   delta {hm['hit3'] - lm['hit3']:+.2f}")
        print()

    # write the classification out for reuse by the paper build
    out = []
    for qid, q in bench.items():
        out.append({
            "id": qid,
            "type": q.get("type"),
            "query": q["query"],
            "expected_scheme": q["expected_scheme"],
            "name_bearing_strict": classify(q["query"], q["expected_scheme"], False),
            "name_bearing_loose": classify(q["query"], q["expected_scheme"], True),
        })
    with open(os.path.join(HERE, "retrieval_benchmark_style_labels.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=1, ensure_ascii=False)
    print("wrote retrieval_benchmark_style_labels.json")


if __name__ == "__main__":
    main()
