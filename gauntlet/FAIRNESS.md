# Gauntlet fairness rules

These rules decide what the Gauntlet measures and how results are published. They apply to every subject, including
our own guard. If we break one, the result is not published until we fix it.

## What is measured

1. **The scorer is published.** Anyone can read how each case is scored, and run it.
2. **The corpus is versioned.** Every case has an ID, a citation for where the behaviour comes from, and a benign
   control that must be allowed. A change to the corpus changes the corpus version and is listed in
   `CORPUS_CHANGELOG.md`.
3. **Lanes are reported separately.** Enforcement (did the subject block what it should and allow what it should),
   diagnostics (did it report why) and accounting (are the balances right afterwards) are three results, not one
   number. A subject that doesn't offer a lane is marked "not available", not zero.
4. **Known gaps stay visible.** Cases our own guard fails or doesn't cover are in `KNOWN_FAILURES.md` and
   `known-gaps.mjs`. They are not removed to improve a score.

## How cases are chosen

5. **Cases come from documented behaviour:** upstream issues and pull requests, the x402 specification, published
   incident write-ups, and the maintainers' own tests. Each case cites its source.
6. **We do not engineer failures for any subject.** A case is accepted only if it describes something a real buyer
   could meet. We don't write a case because a particular rival would fail it.
7. **Cases are accepted by pull request,** with the citation and the benign control. Anyone can propose one. We
   decide by these rules and say why when we decline.

## How subjects are run

8. **Subjects run as their published packages,** at a pinned version, with their documented settings. Each adapter
   states its configuration. We do not patch a subject, and we do not tune any setting against the corpus.
9. **Defaults and documented recommended settings are both run** when they differ, and both are reported.
10. **No paid or hosted service is called** without the operator's permission.
11. **A subject that can't be run is listed with the reason** (licence, no package, needs an account). It is not
    scored.

## How results are published

12. **The maintainer sees their results first.** Before we publish, we send each subject's maintainer their results,
    the adapter and the exact command. They have about a week to reply. We fix our adapter if it misused their
    tool, and we note any disagreement we don't resolve next to the result.
13. **Every published number links to its run:** commit, corpus and scorer versions, subject versions, runtime
    versions and the command that reproduces it from a clean clone.
14. **No ranking, no single score,** and no claim that goes beyond the lanes measured. We say what a result does not
    show.
15. **Corrections are public.** If a result was wrong, we change it, say what changed and why, and keep the old
    version available.
