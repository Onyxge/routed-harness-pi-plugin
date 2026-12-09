# Observed failures

| Observation | Evidence and follow-up |
| --- | --- |
| In two scripted checks, a floor held a B edit and Sol stopped when the retry guidance appeared only in the tool result. | A short system guideline led Sol to retry the write in the third check. [Floor-hold finding](docs/findings-log.md#L45) |
| The initial rules engine advised A on one trouble signal through G1. N2 happened to prevent the premature switch in the observed run. | Rules now hold the current tier on one trouble signal and advise A on two. [One-signal finding](docs/findings-log.md#L46) |
| A cold opening call made the initial cost projection too high in the sqlglot replay. | The projection waits for three calls under C1. Spend starts counting at the first call. [Projection finding](docs/findings-log.md#L47) |
| A Pi build on the exploratory free Requesty route received HTTP 429 before its final answer. The receipt counted the zero-usage error as a successful response. | The receipt now counts successful assistant calls separately from usage that may still incur a charge. [Recorded provider check](runs/smoke/2026-12-08T12-37-10Z_free-provider-checks/pi-requesty-result.json) |
| The rules router failed the target test on reframe-3449 after switching to B at call 11. Both pinned baseline trials also failed reframe. | The evidence establishes the outcome and the switch point. It gives no causal estimate for the effect of this switch on the patch. [Decision and verifier outcome](traces/2026-12-08-tuning-reframe/Best/reframe-hpc__reframe-3449.jsonl#L13) |

Scenario matches and the Brier score depend on the probabilities recorded at the interim and the completed evaluation.
