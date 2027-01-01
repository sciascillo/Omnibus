'use strict';
/* Passkey guard for guest panels.
   Meta/WhatsApp pages start WebAuthn "conditional mediation" (passkey
   autofill) on load, with no user gesture. Chrome renders that as a quiet
   dropdown; Electron on Windows degrades it into the modal Windows Hello
   PIN dialog, which pops up as soon as a panel opens.
   The guard runs in the page's main world before page scripts (installed
   by src/guest-preload.js via webFrame.executeJavaScript) and:
   - always rejects mediation:'conditional' requests (NotAllowedError);
   - rejects public-key get/create with no user activation (automatic
     prompts on page load);
   - lets explicit requests through untouched when the user actually
     clicked a passkey button (navigator.userActivation.isActive);
   - reports isConditionalMediationAvailable() === false so sites don't
     even try the autofill flow.
   QR / code / password logins are unaffected. This is a UX guard against
   the official service pages' automatic prompts, not a security boundary
   against a hostile page. */

function shouldBlockCredentialRequest({ mediation, hasPublicKey, userActivationActive } = {}) {
  if (mediation === 'conditional') return true;
  if (hasPublicKey && !userActivationActive) return true;
  return false;
}

/* Self-contained source injected into the guest page main world. Keep the
   decision logic in sync with shouldBlockCredentialRequest above. */
function passkeyGuardSource() {
  return `(() => {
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
  })()`;
}

/* Called from the guest preload (isolated world): evaluates the guard in
   the page main world before page scripts run. Exposes nothing to the
   page and needs no Node integration in the guest. */
function installPasskeyGuard(webFrame) {
  if (!webFrame || typeof webFrame.executeJavaScript !== 'function') return false;
  webFrame.executeJavaScript(passkeyGuardSource());
  return true;
}

/* Second layer for sub-frame documents: the preload guard runs in the
   guest main frame, so a conditional-mediation call from an iframe
   (e.g. an embedded Meta accounts frame) would slip through. The core
   adds a Permissions-Policy header to sub-frame responses only, which
   disables WebAuthn inside iframes while top-level explicit passkey
   clicks keep working through the guard above. */
function mergeSubframePermissionsPolicy(existing) {
  const kept = String(existing || '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part &&
      !/^publickey-credentials-(get|create)\s*=/.test(part));
  kept.push('publickey-credentials-get=()', 'publickey-credentials-create=()');
  return kept.join(', ');
}

module.exports = {
  shouldBlockCredentialRequest,
  passkeyGuardSource,
  installPasskeyGuard,
  mergeSubframePermissionsPolicy
};
