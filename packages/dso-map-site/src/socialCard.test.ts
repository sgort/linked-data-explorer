// @vitest-environment node
import { build } from 'vite';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());

/** The head of the page the real build makes, with this DSO_SITE_ENV. */
async function builtHead(env?: string): Promise<string> {
  vi.stubEnv('DSO_SITE_ENV', env);
  const result = await build({ logLevel: 'silent', build: { write: false } });
  if (!('output' in result)) throw new Error('Expected one build');
  const page = result.output.find((file) => file.fileName === 'index.html');
  if (page?.type !== 'asset') throw new Error('No index.html was built');
  return String(page.source).split('</head>')[0];
}

const PROD = 'https://dso.open-regels.nl/';
const ACC = 'https://acc.dso.open-regels.nl/';
const TITLE = 'DSO Kwaliteitskaart — Open Regels';
const ACC_TITLE = 'DSO Kwaliteitskaart (acceptatie) — Open Regels';

it.each([
  ['prod', PROD, 'og-dso-open-regels-nl.png', TITLE],
  [undefined, PROD, 'og-dso-open-regels-nl.png', TITLE],
  ['acc', ACC, 'og-acc-dso-open-regels-nl.png', ACC_TITLE],
])(
  'gives the %s build the card of its own host',
  async (env, host, image, title) => {
    const head = await builtHead(env);
    const content = (name: string) =>
      [...head.matchAll(/<meta\s+(?:property|name)="([^"]+)"\s+content="([^"]*)"/g)]
        .filter((tag) => tag[1] === name)
        .map((tag) => tag[2]);
    expect(content('og:url')).toEqual([host]);
    expect(content('og:image')).toEqual([host + image]);
    expect(content('twitter:image')).toEqual([host + image]);
    expect(content('og:title')).toEqual([title]);
    expect(head.match(/<title>.*?<\/title>/g)).toEqual([`<title>${title}</title>`]);
    expect(content('robots')).toEqual(env === 'acc' ? ['noindex, nofollow'] : []);
    expect(head.includes(host === ACC ? PROD : ACC)).toBe(false);
  },
  60_000
);

it('refuses to build for an environment it does not know', async () => {
  await expect(builtHead('test')).rejects.toThrow('DSO_SITE_ENV');
}, 60_000);
