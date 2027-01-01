'use strict';
/* Host-targeted identity for guest panels.
   WhatsApp Web (and other services) reject panels whose user agent still
   carries app/Electron tokens: they read the UA and the Sec-CH-UA client
   hints and show an "update Chrome" wall. Panels therefore normally
   present a reduced, coherent Chrome identity built from the real
   Chromium version shipped in Electron: no app token, no Electron token,
   client hints claiming Google Chrome with the same major version.

   Google sign-in is the opposite: accounts.google.com rejects a browser
   that claims to be Chrome while its other signals are Chromium/Electron
   ("this browser or app may not be secure"), whereas the original
   Electron user agent is accepted there. Only Google's sign-in hosts get
   the untouched Electron identity; every other host keeps the clean one. */

function chromeMajor(chromeVersion) {
  const match = /^(\d+)\./.exec(String(chromeVersion || ''));
  return match ? match[1] : '134';
}

const OS_TOKENS = {
  win32: { ua: 'Windows NT 10.0; Win64; x64', platform: 'Windows' },
  darwin: { ua: 'Macintosh; Intel Mac OS X 10_15_7', platform: 'macOS' },
  linux: { ua: 'X11; Linux x86_64', platform: 'Linux' }
};

function buildIdentity({ chromeVersion, platform } = {}) {
  const major = chromeMajor(chromeVersion);
  const os = OS_TOKENS[platform] || OS_TOKENS.win32;
  const userAgent =
    `Mozilla/5.0 (${os.ua}) AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/${major}.0.0.0 Safari/537.36`;
  const clientHints = {
    'Sec-CH-UA': `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not-A.Brand";v="99"`,
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': `"${os.platform}"`
  };
  const fullVersionList =
    `"Chromium";v="${major}.0.0.0", "Google Chrome";v="${major}.0.0.0", "Not-A.Brand";v="99.0.0.0"`;
  return { major, userAgent, clientHints, fullVersionList };
}

/* Rewrites outgoing request headers so the UA and every Sec-CH-UA* hint
   agree with the clean identity. High-entropy hints a site explicitly
   asked for (full version list, platform version, arch, bitness, model)
   are answered coherently instead of leaking Electron values. */
function applyIdentityHeaders(headers, identity) {
  const out = {};
  let sawFullVersionList = false;
  let sawFullVersion = false;
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    if (lower === 'user-agent' || lower === 'sec-ch-ua' ||
        lower === 'sec-ch-ua-mobile' || lower === 'sec-ch-ua-platform') {
      continue; // replaced below with canonical values
    }
    if (lower === 'sec-ch-ua-full-version-list') { sawFullVersionList = true; continue; }
    if (lower === 'sec-ch-ua-full-version') { sawFullVersion = true; continue; }
    if (lower === 'sec-ch-ua-platform-version') { out['Sec-CH-UA-Platform-Version'] = '"15.0.0"'; continue; }
    if (lower === 'sec-ch-ua-arch') { out['Sec-CH-UA-Arch'] = '"x86"'; continue; }
    if (lower === 'sec-ch-ua-bitness') { out['Sec-CH-UA-Bitness'] = '"64"'; continue; }
    if (lower === 'sec-ch-ua-model') { out['Sec-CH-UA-Model'] = '""'; continue; }
    if (lower.startsWith('sec-ch-ua')) continue; // unknown hint: drop, don't leak
    out[name] = value;
  }
  out['User-Agent'] = identity.userAgent;
  Object.assign(out, identity.clientHints);
  if (sawFullVersionList) out['Sec-CH-UA-Full-Version-List'] = identity.fullVersionList;
  if (sawFullVersion) out['Sec-CH-UA-Full-Version'] = `"${identity.major}.0.0.0"`;
  return out;
}

/* Google sign-in hosts: accounts.google.com, accounts.youtube.com and
   regional accounts.google.* domains (accounts.google.it,
   accounts.google.co.uk, accounts.google.com.au, ...). The match is
   anchored and label-exact, so lookalikes such as
   accounts.google.com.evil.example or accounts.google.evil.example do
   not qualify. */
const GOOGLE_AUTH_HOST_RE =
  /^accounts\.(?:youtube\.com|google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2}))$/;

function hostnameOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase(); }
  catch { return ''; }
}

function isGoogleAuthHost(hostname) {
  return GOOGLE_AUTH_HOST_RE.test(String(hostname || '').toLowerCase());
}

function isGoogleAuthUrl(url) {
  return isGoogleAuthHost(hostnameOf(url));
}

/* Picks the user agent a guest panel/popup must present for a URL: the
   original Electron UA on Google sign-in hosts, the clean Chrome UA
   everywhere else (WhatsApp, Telegram, Facebook, ChatGPT, Gemini, ...). */
function userAgentForUrl(url, { cleanUserAgent, electronUserAgent }) {
  return isGoogleAuthUrl(url) ? electronUserAgent : cleanUserAgent;
}

/* Header policy per request URL. Google sign-in hosts: present the
   original Electron UA and leave every Sec-CH-UA* client hint exactly as
   Chromium generated it. All other hosts: full clean-identity rewrite. */
function applyIdentityHeadersForUrl(headers, url, identity, electronUserAgent) {
  if (!isGoogleAuthUrl(url)) return applyIdentityHeaders(headers, identity);
  const out = {};
  let sawUserAgent = false;
  for (const [name, value] of Object.entries(headers || {})) {
    if (name.toLowerCase() === 'user-agent') {
      if (!sawUserAgent) out[name] = electronUserAgent;
      sawUserAgent = true;
      continue;
    }
    out[name] = value;
  }
  if (!sawUserAgent) out['User-Agent'] = electronUserAgent;
  return out;
}

/* Switches a guest webContents' user agent when a main-frame navigation
   crosses between Google sign-in hosts and everywhere else, so
   navigator.userAgent in the page matches the identity its host expects.
   Calling setUserAgent mid-navigation aborts (or crashes) the navigation
   in Electron 35, verified locally: the crossing navigation is instead
   intercepted, stopped, and re-issued once the new UA is in place. The
   session header policy above already covers the first request of any
   redirect chain; this covers the page itself and the trip back to the
   service. Duck-typed contents so it can be unit-tested without Electron. */
function attachIdentitySwitching(contents, identities) {
  if (!contents || typeof contents.on !== 'function' ||
      typeof contents.setUserAgent !== 'function' ||
      typeof contents.loadURL !== 'function') return false;
  let current = null;
  try { current = contents.getUserAgent(); } catch { /* not ready yet */ }
  let switching = false;
  const maybeSwitch = (event, url, isMainFrame) => {
    if (isMainFrame === false || switching) return;
    const next = userAgentForUrl(url, identities);
    if (!next || next === current) return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    switching = true;
    if (typeof contents.stop === 'function') contents.stop();
    setTimeout(() => {
      switching = false;
      if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
      current = next;
      contents.setUserAgent(next);
      Promise.resolve(contents.loadURL(url)).catch(() => { /* page reports it */ });
    }, 150);
  };
  contents.on('will-navigate', (event, url) => maybeSwitch(event, url, true));
  contents.on('will-redirect', (event, url, _isInPage, isMainFrame) =>
    maybeSwitch(event, url, isMainFrame));
  contents.on('did-start-navigation', (event, url, _isInPage, isMainFrame) =>
    maybeSwitch(event, url, isMainFrame));
  return true;
}

/* One-time cleanup of cookies set by a rejected Google sign-in attempt
   (the /v3/signin/rejected loop). Only cookies whose domain is exactly a
   Google sign-in host are removed; broader .google.com cookies and every
   service session (ChatGPT, Gemini, WhatsApp, ...) stay untouched. */
function isGoogleAuthCookie(cookie) {
  if (!cookie || typeof cookie.domain !== 'string') return false;
  return isGoogleAuthHost(cookie.domain.replace(/^\./, ''));
}

function cookieRemovalUrl(cookie) {
  const host = String(cookie.domain || '').replace(/^\./, '');
  const cookiePath = typeof cookie.path === 'string' && cookie.path.startsWith('/')
    ? cookie.path : '/';
  return `https://${host}${cookiePath}`;
}

module.exports = {
  buildIdentity,
  applyIdentityHeaders,
  chromeMajor,
  isGoogleAuthHost,
  isGoogleAuthUrl,
  userAgentForUrl,
  applyIdentityHeadersForUrl,
  attachIdentitySwitching,
  isGoogleAuthCookie,
  cookieRemovalUrl
};
