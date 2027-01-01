'use strict';
/* Guest panel preload: runs in the isolated (sandboxed) preload world
   before page scripts and installs the passkey guard in the page main
   world via webFrame.executeJavaScript (not subject to page CSP).
   Sandboxed preloads cannot require local files, so the guard source is
   inlined here; keep it in sync with src/core/passkey-guard.js, which
   holds the tested decision logic. Exposes nothing to the page and needs
   no Node integration in the guest. */
try {
  const { webFrame } = require('electron');
  webFrame.executeJavaScript(`(() => {
    if (window.__omnibusPasskeyGuard) return;
    window.__omnibusPasskeyGuard = true;
    const blocked = () => Promise.reject(
      new DOMException('Passkey automatic prompt blocked by Omnibus.', 'NotAllowedError'));
    const userActive = () => Boolean(
      navigator.userActivation && navigator.userActivation.isActive);
    const creds = navigator.credentials;
    if (creds) {
      if (typeof creds.get === 'function') {
        const originalGet = creds.get.bind(creds);
        creds.get = function (options) {
          const mediation = options && options.mediation;
          const hasPublicKey = Boolean(options && options.publicKey);
          if (mediation === 'conditional' || (hasPublicKey && !userActive())) {
            return blocked();
          }
          return originalGet(options);
        };
      }
      if (typeof creds.create === 'function') {
        const originalCreate = creds.create.bind(creds);
        creds.create = function (options) {
          const hasPublicKey = Boolean(options && options.publicKey);
          if (hasPublicKey && !userActive()) return blocked();
          return originalCreate(options);
        };
      }
    }
    if (window.PublicKeyCredential &&
        typeof PublicKeyCredential.isConditionalMediationAvailable === 'function') {
      PublicKeyCredential.isConditionalMediationAvailable = async () => false;
    }
  })()`);
} catch { /* guard is best-effort; panels must still load */ }
