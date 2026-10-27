# AGENTS.md

toesighouer is a Standalone API: a JSON API in Rust, made with the `api-stack` skill on 2026-10-26. The stack's decisions are in the "Standalone API stack" section of `~/Code/configs/prompts/default-stack.md`, and the setup and traps in `~/.claude/skills/api-stack/reference/stack-setup.md`. Read both before a change that is more than a few lines.

## Versions

- Rust 1.99.1, pinned in `rust-toolchain.toml`.
- One release line per crate in `Cargo.toml`, with the exact versions in `Cargo.lock`. The lines are the ones the skill's templates are tested on.
- For a crate's API, read its source and doc comments at the locked version in `~/.cargo/registry/src/*/<crate>-<version>/`, not memory. The "Offline docs" table in the stack section says which guides exist.

## Rules

- **Storage stays behind `Store`.** Handlers call `Store` methods, and `admin` calls `AppRegistry` methods, the narrower trait that `Store` extends. Only `src/store/<backend>.rs` uses sqlx, and only `src/main.rs` picks an adapter. `RootStore` in `src/main.rs` is the root-only `AppRegistry` adapter. It runs `toesighouer store ...` through `runuser`, so it has no contract line. It needs `runuser`, and the #19 run covers it.
- **Every `Store` method has a contract test.** Add it to the macro in `tests/store_contract.rs`, so every adapter runs it.
- **SQLite writes go through the write pool.** Use `self.write` for a single statement, and `self.begin_write()` (BEGIN IMMEDIATE) when one change needs several statements. Reads use `self.read`.
- **Migrations are new files.** Add `migrations/sqlite/NNNN_name.sql` with `STRICT` tables, and never edit a migration that has been deployed.
- **Every error is problem details.** Return `ApiError`, and take input through `ApiJson` and `ApiPath`, so a rejection is `application/problem+json` too.
- **Routes live under `/v1/`.** `/v1/` is for the audit log. `/hooks/deploy` and `/healthz` sit outside it by decision. Each route has a `#[utoipa::path]` attribute and a test in `tests/api.rs`.
- **Input becomes domain types.** Request structs use `#[serde(deny_unknown_fields)]`, and values are validated when they become domain types such as `AppName`.
- **Code style.** No `unwrap` or `expect` outside tests, and no `unsafe`. Use `thiserror` in the library and `anyhow` only in `main.rs`.
- **Never edit `.sqlx/` or `openapi.json` by hand.** `make sqlx-prepare` and `make openapi` write them. Commit them with the change that caused them.

## Commands

Everything that compiles runs through the heavy test queue, never directly.

```bash
test-queue submit heavy 'cd toesighouer && make lint && make test'
test-queue submit heavy 'cd toesighouer && make deny'
test-queue submit heavy 'cd toesighouer && make sqlx-prepare OUT=$PWD'   # after a query or migration change
test-queue submit heavy 'cd toesighouer && make openapi OUT=$PWD'        # after a route or schema change
test-queue submit heavy 'cd toesighouer && make bundle'                  # a release build in ~/bundles/toesighouer/
make dev                                               # serve the bundle at https://runner.tail9f6fa3.ts.net:8104
make check-stack                                       # reads files only
```

The development database is `data/dev.db`, gitignored. The dev server's port is 8104, from `dev-port`.
