import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync("hosted-env.d.ts", "utf8");
const match = source.match(/interface __BaseEnv_HostedEnv \{([\s\S]*?)\n\}/);
if (!match) {
  console.error("hosted-env.d.ts is missing __BaseEnv_HostedEnv");
  process.exit(1);
}

writeFileSync(
  "hosted-env.d.ts",
  `/* Generated from wrangler.hosted.jsonc. Runtime types stay in worker-configuration.d.ts. */\ninterface HostedEnv {${match[1]}\n}\n`,
);
