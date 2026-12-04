// Run with: node scripts/wake-deploy-service.test.mjs
import assert from 'node:assert/strict';

import { readProfile, wake } from './wake-deploy-service.mjs';

const PROFILE = `<publishData>
  <publishProfile profileName="app - Web Deploy" publishMethod="MSDeploy"
    publishUrl="app.scm.azurewebsites.net:443" userName="$app" userPWD="a&amp;b&quot;c" />
  <publishProfile profileName="app - FTP" publishMethod="FTP"
    publishUrl="ftps://elsewhere/site/wwwroot" userName="app\$app" userPWD="other" />
</publishData>`;

const url = 'https://app.scm.azurewebsites.net/api/deployments/latest';
const authorization = `Basic ${Buffer.from('$app:a&b"c').toString('base64')}`;
assert.deepEqual(readProfile(PROFILE), { url, authorization });
for (const bad of ['', undefined, '<publishData/>', PROFILE.replaceAll('MSDeploy', 'ZipDeploy')]) {
  assert.throws(() => readProfile(bad), /publish profile/);
}

/** Answers with each of `answers` in turn: [status, seconds it took], or an Error. */
async function run(answers) {
  let now = 0;
  const calls = [];
  const lines = [];
  const awake = await wake(readProfile(PROFILE), {
    now: () => now,
    sleep: async (ms) => void (now += ms),
    log: (line) => lines.push(line),
    fetch: async (target, init) => {
      calls.push([target, init.headers.authorization]);
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) {
        now += 60_000;
        throw answer;
      }
      now += answer[1] * 1000;
      return { status: answer[0], body: { cancel: async () => {} } };
    },
  });
  return { awake, calls, now, log: lines.join('\n') };
}

// Awake already: two quick answers, and no waiting beyond the pause between them.
let r = await run([[200, 1]]);
assert.equal(r.awake, true);
assert.deepEqual(r.calls, [
  [url, authorization],
  [url, authorization],
]);
assert.ok(r.now < 20_000);

// The slow first answer is the waking up: it does not count as awake.
r = await run([
  [200, 49],
  [200, 2],
  [200, 2],
]);
assert.equal(r.awake, true);
assert.equal(r.calls.length, 3);

// As on 4 December 2026: 503 while it starts, or no answer at all.
r = await run([[503, 60], new Error('timeout'), [202, 3], [200, 2]]);
assert.equal(r.awake, true);
assert.equal(r.calls.length, 4);

// No deployment yet is an answer too.
assert.equal((await run([[404, 1]])).awake, true);

// Gives up after five minutes.
r = await run([[503, 60]]);
assert.equal(r.awake, false);
assert.ok(r.now >= 300_000 && r.now < 400_000);

// Credentials that are refused will not get better.
r = await run([[401, 1]]);
assert.equal(r.awake, false);
assert.equal(r.calls.length, 1);

// The log of a public repository: no password, in either form.
r = await run([new Error(`failed with ${authorization} a&b"c`), [200, 1]]);
assert.ok(!r.log.includes('a&b"c') && !r.log.includes(authorization), r.log);

console.log('wake-deploy-service: ok');
