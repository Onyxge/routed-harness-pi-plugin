# **TRP2 Week 1 Final: Codebase Submission and Rubric**

Due Saturday at 20:00 UTC. 70% of the Week 1 grade.

The final submission for The Routed Harness: the Pi plugin, its policy and design, and what it did on the shared held-out tasks next to two pinned baselines. The problem, the requirements and the configurations are in the Week 1 brief.

## **The held-out tasks**

By Friday the program team shares one list of SWE-rebench task ids. Commit it unchanged as HELDOUT.md, run A, B and Best on every id in it, and commit the run files and decision records. RESULTS.md reports those runs and nothing else.

## **What you submit**

One repository. Submit its link and the commit of your final submission.

| \# | Deliverable | Where | What it must contain |
| :---- | :---- | :---- | :---- |
| 1 | The plugin and run commands | Repository root, README.md | One command that installs the plugin into the pinned Pi version; one command that runs a configuration through Harbor on a list of task ids; the Pi version, the Harbor version and the agent adapter; credit for any code you forked, with your own parts marked |
| 2 | The policy | POLICY.md and the policy file it describes | Allowed models, cost ceiling per task, latency target, minimum tiers for sensitive paths, step-up, step-down and no-switch rules; a version number; readable by a non-engineer |
| 3 | The design | DESIGN.md, at most two pages | The engines and their shared interface; the levels of routing and what context each receives; the switch-cost model; what each switch loses; how compaction is handled; whether a model change takes effect at the next LLM call, and how you tested it |
| 4 | Held-out ids | HELDOUT.md | The shared list of task ids, unchanged |
| 5 | Run outputs | runs/ | The Harbor output of A, B and Best on every held-out id: the test result, the token usage the provider reported and, for Best, the receipt |
| 6 | Decision records | traces/ | One JSONL record per decision in the Best runs: the engine's inputs and output, the policy rule that fired, the stay and switch estimates, the reported usage and the task outcome |
| 7 | Results | RESULTS.md | One table: A, B and Best on the held-out ids, with the figures listed under How you prove it in the brief |
| 8 | Failures | FAILURES.md | Every failure of your plugin seen in your runs, each matched to a scenario in PREDICTIONS.md where one fits |
| 9 | Claims | CLAIMS.md and KNOWN\_GAPS.md | Each claim with its confidence and the file behind it; every gap you know of |
| 10 | The memo | MEMO.md, one page | To Copperline's VP of Engineering: your recommendation first, what routing saved and cost on these tasks, what an engineer will see, and how to turn it off |

PREDICTIONS.md is read as committed at the interim.

## **Rubric**

Graded from what you submit and an interview with Parrot. Parrot asks about your code and results and draws five decision records from your Best traces: for each, you say which model ran, why, and what staying on the previous model would have cost. Your answers are checked against your code, traces and results.

**Gates and caps**

* A number with no run file or trace behind it scores zero. A fabricated number disqualifies the submission.  
* A RESULTS.md that misses a held-out id or one of A, B and Best, or reports any other task, scores 1 on Results integrity.  
* A gap that grading finds and KNOWN\_GAPS.md does not disclose caps every row at 3\.  
* Where an interview answer contradicts your code or traces, the row takes the lower score. Code you cannot explain scores 1 on its row.

Each row scores 1, 3 or 5\. A 3 means the work is there and you can explain what it does, but not where it stops holding.

| What is scored | Weight | Evidence read | The interview asks | Scores 1 when | Scores 3 when | Scores 5 when |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| Switch economics | 15% | The stay and switch estimates in traces/ against the usage the provider reported; the estimating code against DESIGN.md | Work one drawn switch decision | No estimate before a switch, or estimates that do not follow from prefix size, cache state and prices | Estimates are logged and match the design, but drift from reported usage without explanation | Estimates hold against reported usage, and you say with numbers when a switch pays |
| Policy and engines | 15% | Two engines behind one interface, swappable with no policy change; floors applied after the engine's answer, in the code | Why each rule exists; what an engine's answer can and cannot do | Policy and engine are entangled, or an engine's answer can go below a floor | Engines swap cleanly and floors hold, but a rule in POLICY.md has no code behind it, or the code has a rule POLICY.md does not state | Every rule in POLICY.md matches the code, floors hold, and you explain each rule from your traces |
| Context integrity | 10% | Sub-task specs and switch points in the traces; any code that rewrites the request outside sub-tasks | What a switch loses; what compaction does to the cache | The plugin rewrites the request outside sub-tasks, or you cannot say what a switch loses | Sub-task specs exist and you name what a switch loses, but compaction is not treated as a cache reset | You name what is lost at each switch point, show it in a trace, and treat compaction as a cache reset |
| Results integrity | 20% | RESULTS.md against HELDOUT.md and runs/, row by row | How one figure was computed | Rows do not match the runs, or an id or configuration is missing | Every row matches its runs, but a required figure is missing or wrongly computed | Every figure for every configuration matches its runs, and RESULTS.md says plainly where Best did worse than A |
| Failure prediction | 10% | The Brier score of PREDICTIONS.md against FAILURES.md (Brier 1950); FAILURES.md against the traces | Which predicted failures happened, and why the others did not | FAILURES.md is missing or does not match the traces | The score is computed honestly, but the misses are not explained | A low Brier score, with the misses explained |
| Calibrated claims | 15% | Each claim in CLAIMS.md against the traces and results | Where your weakest claim is weak | A claim has no evidence, or an undisclosed gap is found | Every claim has evidence, but some are stated more confidently than the held-out runs allow | Every claim holds at its stated confidence, and none reaches beyond the held-out runs |
| Explanation | 10% | MEMO.md; the /route output and receipts against the code that writes them | The five drawn decision records | Fewer than three drawn decisions explained, or a memo that does not lead with a recommendation | Three or four explained, and a clear memo | All five explained, and the memo's recommendation is the one the results support |
| Ownership | 5% | The repository | What you found that nobody asked about | Nothing found | A finding without evidence | A finding with evidence, such as provider behaviour the documentation gets wrong |

