// Sign in with Apple / Google / Facebook on the website (ui.loggerhead.app), using each
// provider's own script. Each one hands back a token that the server checks (POST /auth/social),
// the same as in the apps.
//
// Pop-ups must open straight from the tap or browsers block them, so the scripts are loaded and
// set up when the buttons first show (prepareWebProviders), and the tap handlers call the
// provider without waiting on anything else first.
import config from '../socialLoginConfig.json';

const loaded = {};
function loadScript(src) {
  if (!loaded[src]) {
    loaded[src] = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = true;
      el.onload = resolve;
      el.onerror = () => { delete loaded[src]; reject(new Error(`Couldn't load ${src}`)); };
      document.head.appendChild(el);
    });
  }
  return loaded[src];
}

export function webProviders() {
  const out = [];
  if (config.appleServicesId) out.push('apple');
  if (config.googleWebClientId) out.push('google');
  if (config.facebookAppId) out.push('facebook');
  return out;
}

const ready = {};
// Load and set up every configured provider. Resolves to the providers that are ready.
export function prepareWebProviders() {
  const jobs = webProviders().map((p) => {
    if (!ready[p]) {
      ready[p] = setup[p]().catch((err) => { delete ready[p]; throw err; });
    }
    return ready[p].then(() => p, () => null);
  });
  return Promise.all(jobs).then((list) => list.filter(Boolean));
}

const setup = {
  apple: async () => {
    await loadScript('https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js');
    window.AppleID.auth.init({
      clientId: config.appleServicesId,
      scope: 'name email',
      // Must be listed under the Services ID's Return URLs in the Apple Developer portal.
      redirectURI: `${window.location.origin}/login`,
      usePopup: true,
    });
  },
  google: async () => {
    await loadScript('https://accounts.google.com/gsi/client');
  },
  facebook: async () => {
    await new Promise((resolve, reject) => {
      if (window.FB) return resolve();
      window.fbAsyncInit = () => {
        window.FB.init({ appId: config.facebookAppId, version: 'v21.0', cookie: false, xfbml: false });
        resolve();
      };
      loadScript('https://connect.facebook.net/en_US/sdk.js').catch(reject);
    });
  },
};

// Google draws its own button (its sign-in rules ask for that); onToken gets the ID token.
export function renderGoogleButton(el, onToken, width) {
  const g = window.google?.accounts?.id;
  if (!g || !el) return;
  g.initialize({
    client_id: config.googleWebClientId,
    callback: (resp) => { if (resp?.credential) onToken(resp.credential); },
    ux_mode: 'popup',
    auto_select: false,
    cancel_on_tap_outside: true,
  });
  el.innerHTML = '';
  g.renderButton(el, {
    type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular',
    logo_alignment: 'center', width: Math.min(400, Math.max(200, Math.round(width || 300))),
  });
}

// Apple pop-up. Resolves the POST /auth/social body, or null if the person closed it.
export async function appleWebSignIn() {
  try {
    const res = await window.AppleID.auth.signIn();
    const name = [res?.user?.name?.firstName, res?.user?.name?.lastName].filter(Boolean).join(' ');
    return {
      provider: 'apple',
      idToken: res?.authorization?.id_token,
      authorizationCode: res?.authorization?.code,
      ...(name ? { name } : {}),
    };
  } catch (err) {
    if (/popup_closed|user_cancelled|user_trigger/i.test(String(err?.error || err?.message || err))) return null;
    throw err;
  }
}

// Facebook pop-up. Resolves the POST /auth/social body, or null if the person backed out.
export function facebookWebSignIn() {
  return new Promise((resolve) => {
    window.FB.login((resp) => {
      const token = resp?.authResponse?.accessToken;
      resolve(token ? { provider: 'facebook', accessToken: token } : null);
    }, { scope: 'email,public_profile' });
  });
}
