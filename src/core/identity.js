'use strict';
/* Clean Chrome identity for guest panels.
   WhatsApp Web (and other services) reject panels whose user agent still
   carries app/Electron tokens: they read the UA and the Sec-CH-UA client
   hints and show an "update Chrome" wall. Panels therefore present a
   reduced, coherent Chrome identity built from the real Chromium version
   shipped in Electron: no app token, no Electron token, client hints
   claiming Google Chrome with the same major version. */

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

module.exports = { buildIdentity, applyIdentityHeaders, chromeMajor };
