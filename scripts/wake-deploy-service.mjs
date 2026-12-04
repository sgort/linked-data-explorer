// Wakes the deployment service (Kudu) of an App Service before a deploy.
//
// Azure puts it to sleep when it is not used, and it can take about 50 seconds to
// start. The upload that azure/webapps-deploy then begins is cut off after a
// minute: on 4 December 2026 two deploys to acceptance in a row failed with "503
// Service Unavailable" that way. This asks it something harmless until it answers
// quickly.
//
// PUBLISH_PROFILE holds the publish profile the deploy itself uses. Always exits
// 0: when the service does not wake up, the deploy step is the one to fail.
import { pathToFileURL } from 'node:url';

const GIVE_UP_AFTER = 5 * 60_000;
/** Longer than the start takes, so that the answer to the first call is seen. */
const CALL_TIMEOUT = 100_000;
const QUICK = 10_000;
const PAUSE = 5_000;

const decode = (text) =>
  text
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

/** The address to call and the Authorization header for it. */
export function readProfile(xml) {
  const profile = (xml ?? '')
    .match(/<publishProfile\b[^>]*>/g)
    ?.find((tag) => /\bpublishMethod="MSDeploy"/.test(tag));
  const attribute = (name) => profile?.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
  const [host, user, password] = ['publishUrl', 'userName', 'userPWD'].map(attribute);
  if (!host || !user || !password) throw new Error('No usable publish profile');
  return {
    url: `https://${host.replace(/:443$/, '')}/api/deployments/latest`,
    authorization: `Basic ${Buffer.from(`${decode(user)}:${decode(password)}`).toString('base64')}`,
  };
}

/** Whether the service answered twice in a row, quickly, within five minutes. */
export async function wake({ url, authorization }, { fetch, sleep, now, log }) {
  const start = now();
  let quick = 0;
  while (now() - start < GIVE_UP_AFTER) {
    const asked = now();
    let status = 0;
    try {
      const response = await fetch(url, {
        headers: { authorization },
        redirect: 'manual',
        signal: AbortSignal.timeout(CALL_TIMEOUT),
      });
      status = response.status;
      await response.body?.cancel();
    } catch {
      // No answer. The error is not logged: it may quote the request.
    }
    const took = now() - asked;
    log(`${status === 0 ? 'no answer' : `HTTP ${status}`} after ${(took / 1000).toFixed(1)} s`);
    if (status === 401 || status === 403) return false;
    // 404: it is awake, and has no deployment to tell about.
    const answered = (status >= 200 && status < 300) || status === 404;
    quick = answered && took < QUICK ? quick + 1 : 0;
    if (quick === 2) return true;
    await sleep(PAUSE);
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let awake = false;
  try {
    awake = await wake(readProfile(process.env.PUBLISH_PROFILE), {
      fetch,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
      log: console.log,
    });
  } catch (error) {
    console.log(error.message);
  }
  console.log(
    awake
      ? 'The deployment service is awake'
      : '::warning::The deployment service did not wake up; trying to deploy anyway'
  );
}
