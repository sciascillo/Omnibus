'use strict';
/* Unit tests: clean Chrome identity + passkey guard.
   Run: npm test */
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const {
  buildIdentity, applyIdentityHeaders, isGoogleAuthUrl, userAgentForUrl,
  applyIdentityHeadersForUrl, attachIdentitySwitching,
  isGoogleAuthCookie, cookieRemovalUrl
} = require('../src/core/identity');
const {
  shouldBlockCredentialRequest, passkeyGuardSource
} = require('../src/core/passkey-guard');

test('identity: reduced Chrome UA, no app/Electron tokens, real major', () => {
  const id = buildIdentity({ chromeVersion: '134.0.6998.205', platform: 'win32' });
  assert.strictEqual(id.major, '134');
  assert.strictEqual(id.userAgent,
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36');
  assert.ok(!/electron/i.test(id.userAgent));
  assert.ok(!/omnibus/i.test(id.userAgent));
  // Last UA token is Safari, Chrome token is clean: WhatsApp-style parsers
  // that read the tail of the UA see a known browser.
  assert.ok(id.userAgent.endsWith('Safari/537.36'));
  assert.match(id.clientHints['Sec-CH-UA'], /"Google Chrome";v="134"/);
  assert.match(id.clientHints['Sec-CH-UA'], /"Chromium";v="134"/);
  assert.strictEqual(id.clientHints['Sec-CH-UA-Platform'], '"Windows"');
  assert.strictEqual(id.clientHints['Sec-CH-UA-Mobile'], '?0');
});

test('identity: platform variants stay coherent', () => {
  const mac = buildIdentity({ chromeVersion: '135.0.1.2', platform: 'darwin' });
  assert.match(mac.userAgent, /Macintosh; Intel Mac OS X/);
  assert.match(mac.userAgent, /Chrome\/135\.0\.0\.0/);
  assert.strictEqual(mac.clientHints['Sec-CH-UA-Platform'], '"macOS"');
  const linux = buildIdentity({ chromeVersion: 'x', platform: 'linux' });
  assert.match(linux.userAgent, /X11; Linux x86_64/);
  assert.match(linux.userAgent, /Chrome\/\d+\.0\.0\.0/);
});

test('applyIdentityHeaders rewrites UA and every client hint', () => {
  const id = buildIdentity({ chromeVersion: '134.0.6998.205', platform: 'win32' });
  const out = applyIdentityHeaders({
    'User-Agent': 'Mozilla/5.0 omnibus/0.1.0 Chrome/134.0.6998.205 Electron/35.7.5 Safari/537.36',
    'sec-ch-ua': '"Chromium";v="134", "Electron";v="35"',
    'Sec-CH-UA-Full-Version-List': '"Chromium";v="134.0.6998.205", "Electron";v="35.7.5.0"',
    'Sec-CH-UA-Platform-Version': '"10.0.0"',
    'Sec-CH-UA-Arch': '"x86"',
    'Accept-Language': 'it-IT'
  }, id);
  assert.strictEqual(out['User-Agent'], id.userAgent);
  assert.ok(!JSON.stringify(out).toLowerCase().includes('electron'));
  assert.ok(!JSON.stringify(out).toLowerCase().includes('omnibus'));
  assert.match(out['Sec-CH-UA'], /"Google Chrome";v="134"/);
  assert.match(out['Sec-CH-UA-Full-Version-List'], /"Google Chrome";v="134\.0\.0\.0"/);
  assert.strictEqual(out['Accept-Language'], 'it-IT');
  // No duplicate hint headers under different casing.
  const hintKeys = Object.keys(out).filter((k) => k.toLowerCase() === 'sec-ch-ua');
  assert.strictEqual(hintKeys.length, 1);
});

const ELECTRON_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) omnibus/0.2.1 Chrome/134.0.6998.205 ' +
  'Electron/35.7.5 Safari/537.36';

test('google auth hosts: exact and regional match, lookalikes rejected', () => {
  for (const url of [
    'https://accounts.google.com/v3/signin/rejected',
    'https://accounts.youtube.com/accounts/SetSID',
    'https://accounts.google.it/ServiceLogin',
    'https://accounts.google.co.uk/ServiceLogin',
    'https://accounts.google.com.au/ServiceLogin'
  ]) assert.strictEqual(isGoogleAuthUrl(url), true, url);
  for (const url of [
    'https://web.whatsapp.com/',
    'https://chatgpt.com/auth/login',
    'https://gemini.google.com/app',
    'https://www.google.com/',
    'https://accounts.google.com.evil.example/',
    'https://accounts.google.evil.example/',
    'https://accounts.youtube.com.evil.example/',
    'https://evilaccounts.google.com/',
    'not a url'
  ]) assert.strictEqual(isGoogleAuthUrl(url), false, url);
});

test('userAgentForUrl: Electron UA only on google auth, clean elsewhere', () => {
  const id = buildIdentity({ chromeVersion: '134.0.6998.205', platform: 'win32' });
  const identities = { cleanUserAgent: id.userAgent, electronUserAgent: ELECTRON_UA };
  assert.strictEqual(
    userAgentForUrl('https://accounts.google.com/v3/signin', identities), ELECTRON_UA);
  for (const url of [
    'https://web.whatsapp.com/', 'https://chatgpt.com/',
    'https://gemini.google.com/app', 'https://web.telegram.org/',
    'https://www.facebook.com/messages'
  ]) assert.strictEqual(userAgentForUrl(url, identities), id.userAgent, url);
});

test('headers: google auth keeps client hints untouched, others rewritten', () => {
  const id = buildIdentity({ chromeVersion: '134.0.6998.205', platform: 'win32' });
  const incoming = {
    'User-Agent': id.userAgent,
    'Sec-CH-UA': '"Chromium";v="134", "Electron";v="35"',
    'Sec-CH-UA-Full-Version-List':
      '"Chromium";v="134.0.6998.205", "Electron";v="35.7.5.0"',
    'Accept-Language': 'it-IT'
  };
  const google = applyIdentityHeadersForUrl(
    incoming, 'https://accounts.google.com/v3/signin', id, ELECTRON_UA);
  assert.strictEqual(google['User-Agent'], ELECTRON_UA);
  // Client hints byte-identical: no clean-identity rewrite on auth hosts.
  assert.strictEqual(google['Sec-CH-UA'], incoming['Sec-CH-UA']);
  assert.strictEqual(
    google['Sec-CH-UA-Full-Version-List'], incoming['Sec-CH-UA-Full-Version-List']);
  assert.strictEqual(google['Accept-Language'], 'it-IT');

  for (const url of ['https://web.whatsapp.com/', 'https://chatgpt.com/']) {
    const clean = applyIdentityHeadersForUrl(
      { ...incoming, 'User-Agent': ELECTRON_UA }, url, id, ELECTRON_UA);
    assert.strictEqual(clean['User-Agent'], id.userAgent, url);
    assert.ok(!JSON.stringify(clean).toLowerCase().includes('electron'), url);
    assert.match(clean['Sec-CH-UA'], /"Google Chrome";v="134"/, url);
  }
});

test('attachIdentitySwitching intercepts identity crossings both ways', async () => {
  const id = buildIdentity({ chromeVersion: '134.0.6998.205', platform: 'win32' });
  const handlers = {};
  const setCalls = [];
  const loadCalls = [];
  let prevented = 0;
  let stopped = 0;
  const event = () => ({ preventDefault: () => { prevented += 1; } });
  const contents = {
    on: (name, fn) => { handlers[name] = fn; },
    getUserAgent: () => id.userAgent,
    setUserAgent: (ua) => setCalls.push(ua),
    stop: () => { stopped += 1; },
    loadURL: async (url) => { loadCalls.push(url); }
  };
  assert.strictEqual(attachIdentitySwitching(contents,
    { cleanUserAgent: id.userAgent, electronUserAgent: ELECTRON_UA }), true);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 220));
  // Same identity: navigation untouched.
  handlers['will-navigate'](event(), 'https://chatgpt.com/auth/login');
  await settle();
  assert.deepStrictEqual(setCalls, []);
  assert.strictEqual(prevented, 0);
  // ChatGPT -> Google OAuth redirect: intercepted, UA switched, re-issued.
  handlers['will-redirect'](event(), 'https://accounts.google.com/v3/signin', false, true);
  await settle();
  assert.deepStrictEqual(setCalls, [ELECTRON_UA]);
  assert.deepStrictEqual(loadCalls, ['https://accounts.google.com/v3/signin']);
  // Inside Google sign-in: untouched. Subframes never switch identity.
  handlers['will-navigate'](event(), 'https://accounts.google.com/v3/challenge');
  handlers['did-start-navigation'](event(), 'https://chatgpt.com/embed', false, false);
  await settle();
  assert.strictEqual(prevented, 1);
  // Back to the service: clean identity restored the same way.
  handlers['will-redirect'](event(), 'https://chatgpt.com/', false, true);
  await settle();
  assert.deepStrictEqual(setCalls, [ELECTRON_UA, id.userAgent]);
  assert.deepStrictEqual(loadCalls,
    ['https://accounts.google.com/v3/signin', 'https://chatgpt.com/']);
  assert.strictEqual(prevented, 2);
  assert.strictEqual(stopped, 2);
});

test('google auth cookie cleanup targets only sign-in host cookies', () => {
  assert.strictEqual(isGoogleAuthCookie(
    { domain: 'accounts.google.com', name: '__Host-GAPS', path: '/' }), true);
  assert.strictEqual(isGoogleAuthCookie(
    { domain: '.accounts.youtube.com', name: 'SID', path: '/' }), true);
  // Broader Google/service cookies (live sessions) are never removed.
  for (const domain of ['.google.com', 'gemini.google.com', 'chatgpt.com',
                        'web.whatsapp.com', '.facebook.com']) {
    assert.strictEqual(isGoogleAuthCookie({ domain, name: 'x', path: '/' }), false, domain);
  }
  assert.strictEqual(cookieRemovalUrl(
    { domain: '.accounts.google.com', name: 'x', path: '/v3' }),
    'https://accounts.google.com/v3');
  assert.strictEqual(cookieRemovalUrl(
    { domain: 'accounts.google.it', name: 'x' }),
    'https://accounts.google.it/');
});

test('shouldBlockCredentialRequest decision table', () => {
  // Conditional mediation: always blocked (automatic autofill prompt).
  assert.strictEqual(shouldBlockCredentialRequest(
    { mediation: 'conditional', hasPublicKey: true, userActivationActive: false }), true);
  assert.strictEqual(shouldBlockCredentialRequest(
    { mediation: 'conditional', hasPublicKey: true, userActivationActive: true }), true);
  // Public-key without a user gesture: automatic prompt, blocked.
  assert.strictEqual(shouldBlockCredentialRequest(
    { mediation: 'optional', hasPublicKey: true, userActivationActive: false }), true);
  assert.strictEqual(shouldBlockCredentialRequest(
    { mediation: undefined, hasPublicKey: true, userActivationActive: false }), true);
  // Explicit passkey click: allowed through.
  assert.strictEqual(shouldBlockCredentialRequest(
    { mediation: 'optional', hasPublicKey: true, userActivationActive: true }), false);
  // Non-passkey credentials (password etc.): untouched.
  assert.strictEqual(shouldBlockCredentialRequest(
    { mediation: 'optional', hasPublicKey: false, userActivationActive: false }), false);
});

/* Evaluates the injected guard source against a fake page environment. */
function pageWithGuard({ userActivationActive }) {
  const calls = [];
  const sandbox = {
    window: {},
    navigator: {
      userActivation: { isActive: userActivationActive },
      credentials: {
        get: async (options) => { calls.push(['get', options]); return 'original-get'; },
        create: async (options) => { calls.push(['create', options]); return 'original-create'; }
      }
    },
    PublicKeyCredential: {
      isConditionalMediationAvailable: async () => true
    },
    DOMException: class DOMException extends Error {
      constructor(message, name) { super(message); this.name = name; }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(passkeyGuardSource(), sandbox);
  return { sandbox, calls };
}

test('guard: conditional get rejected without calling the original', async () => {
  const { sandbox, calls } = pageWithGuard({ userActivationActive: false });
  await assert.rejects(
    sandbox.navigator.credentials.get({ mediation: 'conditional', publicKey: {} }),
    (err) => err.name === 'NotAllowedError');
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(
    await sandbox.PublicKeyCredential.isConditionalMediationAvailable(), false);
});

test('guard: automatic public-key get/create rejected, explicit allowed', async () => {
  const auto = pageWithGuard({ userActivationActive: false });
  await assert.rejects(
    auto.sandbox.navigator.credentials.get({ publicKey: {} }),
    (err) => err.name === 'NotAllowedError');
  await assert.rejects(
    auto.sandbox.navigator.credentials.create({ publicKey: {} }),
    (err) => err.name === 'NotAllowedError');
  assert.strictEqual(auto.calls.length, 0);

  const explicit = pageWithGuard({ userActivationActive: true });
  assert.strictEqual(
    await explicit.sandbox.navigator.credentials.get({ publicKey: {} }),
    'original-get');
  assert.strictEqual(
    await explicit.sandbox.navigator.credentials.create({ publicKey: {} }),
    'original-create');
  assert.strictEqual(explicit.calls.length, 2);
  // Conditional stays blocked even with activation (autofill flow).
  await assert.rejects(
    explicit.sandbox.navigator.credentials.get(
      { mediation: 'conditional', publicKey: {} }),
    (err) => err.name === 'NotAllowedError');
});

test('mergeSubframePermissionsPolicy disables WebAuthn in iframes only', () => {
  const { mergeSubframePermissionsPolicy } = require('../src/core/passkey-guard');
  assert.strictEqual(mergeSubframePermissionsPolicy(''),
    'publickey-credentials-get=(), publickey-credentials-create=()');
  assert.strictEqual(
    mergeSubframePermissionsPolicy('camera=(self), publickey-credentials-get=*'),
    'camera=(self), publickey-credentials-get=(), publickey-credentials-create=()');
});

test('guest preload is self-contained (sandboxed preload cannot require local files)', () => {
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'guest-preload.js'), 'utf8');
  assert.ok(!/require\(['"]\./.test(source), 'no local requires in guest preload');
  assert.match(source, /mediation === 'conditional'/);
  assert.match(source, /isConditionalMediationAvailable/);
  assert.match(source, /userActivation/);
});
