# Commands for toesighouer. On runner, anything that compiles goes through test-queue (AGENTS.md).
# OUT is the working folder: a queued job runs in a copy and writes generated files back there.
-include .env
export

OUT ?= .
BUNDLE := $(HOME)/bundles/toesighouer/toesighouer

.PHONY: test lint deny check-stack openapi sqlx-prepare bundle dev

test:
	cargo test --all-features --locked

lint:
	cargo fmt --check
	cargo clippy --all-targets --all-features --locked -- -D warnings

deny:
	cargo deny check

check-stack:
	python3 -I $(HOME)/.claude/skills/api-stack/scripts/check_project.py .

# After changing a route or a schema. The test in tests/api.rs fails until openapi.json matches.
openapi:
	cargo run --quiet --locked -- openapi > $(OUT)/openapi.json

# After changing a query or a migration: rebuild a scratch database and refresh .sqlx/.
sqlx-prepare:
	rm -rf .sqlx-db && mkdir -p .sqlx-db
	SQLX_OFFLINE=false DATABASE_URL=sqlite:.sqlx-db/prepare.db?mode=rwc sqlx migrate run --source migrations/sqlite
	SQLX_OFFLINE=false DATABASE_URL=sqlite:.sqlx-db/prepare.db cargo sqlx prepare -- --all-targets --all-features
	rm -rf .sqlx-db
	if [ "$(OUT)" != "." ]; then rm -rf $(OUT)/.sqlx && cp -r .sqlx $(OUT)/.sqlx; fi

# A release build staged in ~/bundles/toesighouer/ on runner. Installs nothing.
bundle:
	cargo build --release --locked
	mkdir -p $(dir $(BUNDLE))
	cp target/release/toesighouer $(BUNDLE).new
	mv $(BUNDLE).new $(BUNDLE)
	@echo "Bundled $(BUNDLE)"

# Serve the bundled binary over tailnet HTTPS. Run `make bundle` through the queue first.
dev:
	mkdir -p data
	$(BUNDLE) migrate
	dev-https $(DEV_PORT) -- $(BUNDLE) serve
