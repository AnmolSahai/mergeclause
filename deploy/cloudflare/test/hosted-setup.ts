import { applyD1Migrations, env } from "cloudflare:test";

interface Migration {
  name: string;
  queries: string[];
}

const bindings = env as Env & { HOSTED_DB?: D1Database; TEST_MIGRATIONS?: string };
if (!bindings.TEST_MIGRATIONS) throw new Error("TEST_MIGRATIONS binding is missing");
if (!bindings.HOSTED_DB) throw new Error("HOSTED_DB binding is missing");
const migrations = JSON.parse(bindings.TEST_MIGRATIONS) as Migration[];
await applyD1Migrations(bindings.HOSTED_DB, migrations);
