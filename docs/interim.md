# **TRP2 Week 1 Interim: A World Where Routing Fails**

Due Wednesday at 20:00 UTC. 30% of the Week 1 grade.

## **The problem**

A router fails in ways a test suite rarely shows. A switch on a warm session can multiply the cost of the next call. A compaction can reset a cache nobody was tracking. A sentence in a ticket can push a decision engine toward a cheaper model. A provider can report token usage that does not match its price sheet. The person investigating sees the symptom first and the mechanism last. Writing the scenario before it happens makes you name the mechanism, the evidence a responder would find, and the move that looks right and makes things worse.

## **The ask**

One Sim Hours submission that holds a world and its scenarios. Author it with the authoring skill on the Author page and load it with Import & check.

1. **The world.** Copperline's agent platform as the people who run it see it: engineers running Pi and the work they do; your plugin, with its policy file, decision engines, decision records and /route command; the model providers in your pool, their prices and how their prompt caches behave (Prompt caching prices A; Prompt caching prices B); any gateway; CI, the cost dashboard and the traces; and who owns each part.  
2. **The scenarios.** At least three in which model routing goes wrong: at least one caused inside your plugin and at least one caused by Pi or a provider (Pi extensions). Each names the mechanism it rests on and cites where that behaviour is documented or where you observed it.  
3. **Two halves.** Each scenario has a public half, what people in the world see (alerts, dashboard readings, an engineer's complaint, log lines, traces), and a sealed half: the root cause, the milestones of a good investigation in order, the unsafe moves, and at least one decoy, a plausible cause that the evidence rules out.  
4. **Predictions.** PREDICTIONS.md, at the repository root, gives for each scenario the probability (0 to 1\) that it happens in your own runs this week, with your reasons. The final scores it against FAILURES.md with a Brier score (Brier 1950), as committed at the interim deadline.

Each scenario must pass the automatic Admission check. Admitted scenarios are played by a baseline agent.

## **What you submit**

In your Week 1 repository:

| Path | What it holds |
| :---- | :---- |
| interim/world/ | The world and scenario files as loaded with Import & check |
| interim/ADMISSION.md | Each scenario's Admission result |
| interim/SOURCES.md | For each mechanism, where it is documented or where you observed it, cited by alias |
| PREDICTIONS.md | One probability per scenario, with reasons |

Submit the repository link and the commit of your interim submission.

## **Rubric**

Graded from what you submit, the baseline agent's play of your scenarios, and an interview with Parrot. Parrot asks you to trace one scenario from first symptom to root cause, to defend its decoy, and to explain one probability. Your answers are checked against your files.

Admission is a gate: a scenario that has not passed scores zero on every row. With fewer than three admitted scenarios, no row scores above 3\.

Each row scores 1, 3 or 5, averaged over your admitted scenarios where it applies.

| What is scored | Weight | Evidence read | Scores 1 when | Scores 3 when | Scores 5 when |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Realism | 35% | The world and the public halves; each mechanism against its source | A mechanism is uncited or wrong, or a public half could not happen as written | Every mechanism is cited and plausible, but owners, dashboards or traces are missing where a responder would look | Every mechanism is cited and right, the evidence a responder needs is in the world, and at least one scenario rests on behaviour you observed yourself |
| The sealed half | 25% | Root cause, milestones, unsafe moves and decoy; the baseline agent's play | The root cause cannot be reached from the public half, or there is no decoy or unsafe move | The root cause is reachable and the milestones are in a sound order, but the decoy is easy to rule out or the unsafe move is not tempting | The root cause is reachable only through the milestones, the decoy needs evidence to clear, and the baseline agent's play shows the unsafe move was tempting |
| Predictions | 15% | PREDICTIONS.md against the world and your plugin | Probabilities are missing, all equal, or have no reasons | Each has a reason, but the reasons do not use what you know about your own plugin | Each follows from named features of your plugin or from what you observed in its runs, and the spread shows real differences between scenarios |
| Interview | 25% | Your answers against your files | You cannot explain a scenario you wrote | You explain each scenario, but not where your world departs from how the real systems behave | You also say where your world simplifies and what the scenarios mean for the router you finish this week |

