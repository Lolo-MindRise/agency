# sandbox

A small Next.js + PostgreSQL notes app. Later phases seed known faults into it, and the
agency's detectors must find them (see `seeded/`).

## Local setup

Run every command from the repository root, after `nvm use` (Node 26.15.1, pnpm 12.30.1).

```sh
pnpm install
cp sandbox/.env.example sandbox/.env   # fake local credentials; .env is git-ignored
docker compose -f sandbox/docker-compose.yml -p agency-sandbox up -d --wait
pnpm --filter sandbox db:migrate
pnpm --filter sandbox dev
```

`db:migrate` and `pnpm test` load `sandbox/.env` when it exists
(`node --env-file-if-exists`). A `DATABASE_URL` already set in the environment wins over
the file. Next (`dev`, `build`) reads `sandbox/.env` on its own.

PostgreSQL listens on `127.0.0.1:55432` only. Stop it with
`docker compose -f sandbox/docker-compose.yml -p agency-sandbox down`.

## Tests

```sh
pnpm test
```

- `pnpm test` loads `sandbox/.env` as described above.
- The integration tests need PostgreSQL. Without `DATABASE_URL` they **fail**. To skip
  them on purpose, set `SKIP_DB_TESTS=1`; the run then prints a warning.
- `.env` is never committed. Only `.env.example`, with fake values, is.
