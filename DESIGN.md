# Routed Harness design

## Decisions and context

Pi 1.8.0 calls the virtual model's `route()` before each main-session request. The extension extracts model usage, file edits and progress signals from Pi's messages. The rules engine recommends a tier and effort from those signals. The Jev engine uses the same interface and sends the structured features through Pi's `classify()` API. A 1.5 s timeout or invalid advice falls back to rules. The policy owns the final tier and effort, with sensitive-path floors applied last. Pi receives that choice with the current conversation.

A parent can call `routed_subtask` with a goal, files, findings, constraints and a done condition. A fresh pinned Pi process receives the written spec through stdin. It starts at the configured B effort, or uses A when the parent or a named file triggers a floor. The child has no tools and returns bounded analysis. Its provider usage is attached to the parent session with `appendUsage()`. The trace records the spec, the two cold estimates and the actual usage. Sub-task estimates cover the spec alone. The real request includes Pi's system prompt.

## Cache and effort

The estimator converts the last reported prompt and reply plus new text into each candidate model's token units. It uses a measured Haiku-to-Sol ratio of 2.23 and a character-count estimate for new text. It checks each model's last observed cached prefix, including Pi's recorded background warming, against that model's lifetime and minimum cache size. It prices cached reads, uncached write or input, and expected output separately using the recorded rate tier. The payback estimate compares the next call plus the expected remaining calls. Actual cache reads, writes and output are recorded after the provider replies.

When Sol changes effort, the estimate treats the affected next prefix as cold. When Haiku changes effort, Pi keeps the top-level effort stable and appends a per-message marker. The observer records the effective wire effort without editing the payload. On model switches, Pi drops other models' thinking blocks and normalizes tool call identifiers where required. The decision records the count of foreign thinking blocks exposed to the router. Pi owns compaction, and the extension invalidates the estimated cache state for every model when a compacted session is reported.

## Evidence and operator control

The 7 Dec probe logged the returned model from each call. Calling `pi.setModel` after call 1 sent call 2 to Haiku. In the alternating virtual-model probe, each of four calls used the selected model. Sol reused 1,095 cached tokens on the return to Sol. In the Sol effort probe, changing from medium to high caused the next call to read zero cached tokens and write 1,135. Haiku read 2,361 cached tokens after its effort change. [Probe evidence](runs/smoke/2026-12-07T20-45-00Z_midrun-switch)

Harbor 0.28.0 loads the extension through `RoutedPi`, which extends `SafePi`. The plugin writes a record per decision and a receipt. In interactive Pi, `/route` displays recent decisions and `/route off` pins A. Harbor supplies the verified task outcome after the agent exits. The offline report uses Pi's saved usage and Harbor's trial times and rewards. Requests such as cache warming and compaction can contribute cost without a per-call duration.
