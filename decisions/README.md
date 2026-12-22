# Public ledger

This directory starts clean at the CanonProof v0.4 / executable-rule charter
reset (2026-12-22). No live outside participants had voted or relied on the
earlier development ledger.

The pre-reset records (legacy free-text prompt decisions, development run
summaries, errors and rule snapshots) were removed from the active tree so they
cannot be mistaken for CanonProof outcomes or displayed under the new rules.
They remain available in Git history through commit `541a2cee`. This project
does not rewrite that public history.

CanonProof runs recreate:

- `content-reviews/<urlHash>-<timestamp>.json`: one outcome per processed item.
  `include:true` (`gateStatus:"matched"`) has a full `gateRecord` archive.
  Final non-includes and retryable outcomes are compact summaries only.
- `errors/<urlHash>.json`: retryable failures; no `seen` hash is written.
- `index.jsonl` and `seen/`: hashes of processed items (included or final reject).
- `content-runs/*.json` and run research journals: aggregate run audit and
  research settlement.
- `rule-reviews/pre-review-*.json`, `settlement-*.json`: proposal review, votes,
  snapshots and settlement. Final governance pass/reject decisions include a
  `gateRecord`; retryable pre-review errors are compact.
- `rule-snapshots/<issue>.json`: frozen proposal content reviewed before voting.

Run `node scripts/verify-decisions.mjs --json` offline after a run. It reports
`archived` records separately from compact summaries and legacy records. An
empty ledger scans zero records and is healthy but is not evidence that a live
run occurred. The verifier checks record integrity and binding to the checked
out repository rules; that is not a cryptographic signature, timestamp, or
proof that a remote model actually produced a recorded output.

Raw archived prompts, evidence excerpts and model outputs are public. Treat
feed submissions as public data. Never place private information, credentials
or unpublished material in proposals or feeds.
