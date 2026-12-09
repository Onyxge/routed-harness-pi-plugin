.PHONY: install run heldout results

CONFIG ?= Best
TASKS ?=
LABEL ?=
MAX_TURNS ?= 100
DRY_RUN ?= 0
RESUME ?= 0
PI_IMAGE ?= routed-harness:pi-1.8.0
export CONFIG TASKS LABEL MAX_TURNS DRY_RUN RESUME

install:
	docker build --tag "$(PI_IMAGE)" .

run:
	@set --; \
	if [ -n "$$LABEL" ]; then set -- "$$@" --label "$$LABEL"; fi; \
	if [ "$$DRY_RUN" = 1 ]; then set -- "$$@" --dry-run; fi; \
	if [ "$$RESUME" = 1 ]; then set -- "$$@" --resume; fi; \
	uv run --locked --project eval python -m routed_eval.run_config \
		--config "$$CONFIG" --tasks "$$TASKS" --max-turns "$$MAX_TURNS" "$$@"

heldout:
	$(MAKE) run CONFIG=A TASKS=HELDOUT.md LABEL="$${LABEL:-heldout}"
	$(MAKE) run CONFIG=B TASKS=HELDOUT.md LABEL="$${LABEL:-heldout}"
	$(MAKE) run CONFIG=Best ROUTED_ENGINE=jev TASKS=HELDOUT.md LABEL="$${LABEL:-heldout}"
	@if [ "$$DRY_RUN" != 1 ]; then $(MAKE) results LABEL="$${LABEL:-heldout}"; fi

results:
	uv run --locked --offline --project eval python -m routed_eval.results \
		--label "$$LABEL" --output RESULTS.md
