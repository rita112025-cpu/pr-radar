// Writes data.json with the open PRs of a user's PUBLIC repositories.
// Usage: GITHUB_TOKEN=... node scripts/build-data.cjs <login> [outFile]
'use strict';

const fs = require('fs');
const path = require('path');
const { fetchOpenPrs } = require('../lib.js');

async function main() {
  const login = process.argv[2];
  const outFile = process.argv[3] || path.join(__dirname, '..', 'data.json');
  const token = process.env.GITHUB_TOKEN;
  if (!login || !token) {
    throw new Error('Usage: GITHUB_TOKEN=... node scripts/build-data.cjs <login> [outFile]');
  }
  const data = await fetchOpenPrs({ token, mode: 'public', login, fetchFn: fetch });
  // Guard: never publish anything from a private repo, whatever the token can see.
  data.prs = data.prs.filter((p) => !p.private);
  fs.writeFileSync(outFile, JSON.stringify(data, null, 1));
  process.stdout.write(`Wrote ${data.prs.length} PRs to ${outFile}\n`);
  data.warnings.forEach((w) => process.stdout.write(`warning: ${w}\n`));
}

main().catch((err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});
