import { describe, expect, it } from 'vitest';
import { publicClientId } from '../../../services/rewaa/platform';

/** A fake fetch serving the platform's public page and its bundle (made-up ids). */
function site(page: string | null, bundle: string | null): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.endsWith('/') ? page : /main\.[a-f0-9]+\.js$/.test(url) ? bundle : null;
    return body === null ? new Response('', { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;
}

describe('publicClientId', () => {
  const page = '<html><script src="runtime.1a.js"></script><script src="main.c290a77b.js" type="module"></script></html>';

  it('reads the client id next to the user pool in the app bundle', async () => {
    const id = await publicClientId(site(page, 'a={zid:"349",userPoolId:"ap-south-1_Fake1",clientId:"abcdefghij0123456789klmn",x:2}'));
    expect(id).toBe('abcdefghij0123456789klmn');
  });

  it('empty when the page, the bundle or the pattern is missing', async () => {
    expect(await publicClientId(site(null, null))).toBe('');
    expect(await publicClientId(site('<html></html>', null))).toBe('');
    expect(await publicClientId(site(page, null))).toBe('');
    expect(await publicClientId(site(page, 'a={clientId:"abcdefghij0123456789klmn"}'))).toBe('');
  });

  it('two different pools: not sure, so empty', async () => {
    const two = 'userPoolId:"ap-south-1_A",clientId:"aaaaaaaaaaaaaaaaaaaaaaaaaa";userPoolId:"ap-south-1_B",clientId:"bbbbbbbbbbbbbbbbbbbbbbbbbb"';
    expect(await publicClientId(site(page, two))).toBe('');
  });

  it('a network error is empty, not a throw', async () => {
    expect(await publicClientId((async () => { throw new Error('offline'); }) as typeof fetch)).toBe('');
  });
});
