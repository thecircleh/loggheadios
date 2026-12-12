// Sign in with Apple / Google / Facebook in the iPhone and Android apps (website: socialLoginWeb.js).
// The provider's own sign-in sheet runs natively (@capgo/capacitor-social-login); the server
// checks the token it hands back (POST /auth/social) and returns our usual Loggerhead token.
//
// Client IDs live in src/socialLoginConfig.json. Codemagic reads the same file to add the URL
// schemes and Facebook keys to the iOS build, so fill them in there only. A provider whose IDs
// are blank doesn't show a button.
import axios from 'axios';
import config from '../socialLoginConfig.json';

const cap = () => window.Capacitor;
export const isNativeApp = () => !!cap()?.isNativePlatform?.();
export const nativePlatform = () => (isNativeApp() ? cap().getPlatform?.() : 'web');

// Which buttons to show. Apple: iPhone only (on Android it would need a web redirect flow).
// On iPhone, Google and Facebook only show alongside Apple (App Store guideline 4.8).
export function availableProviders() {
  if (!isNativeApp()) return [];
  const ios = nativePlatform() === 'ios';
  if (ios && !config.appleEnabled) return [];
  const out = [];
  if (ios) out.push('apple');
  // Android also needs its own OAuth client (package + Play signing SHA-1), hence its own switch.
  if (ios ? config.googleIosClientId : (config.googleAndroidEnabled && config.googleWebClientId)) out.push('google');
  if (config.facebookAppId && config.facebookClientToken) out.push('facebook');
  return out;
}

let initPromise = null;
async function plugin() {
  const { SocialLogin } = await import('@capgo/capacitor-social-login');
  if (!initPromise) {
    const ios = nativePlatform() === 'ios';
    const opts = {};
    if (ios && config.appleEnabled) opts.apple = { clientId: 'com.loggerheadstat.app', useProperTokenExchange: true };
    if (ios && config.googleIosClientId) {
      opts.google = { iOSClientId: config.googleIosClientId, mode: 'online' };
    } else if (!ios && config.googleAndroidEnabled && config.googleWebClientId) {
      opts.google = { webClientId: config.googleWebClientId, mode: 'online' };
    }
    if (config.facebookAppId && config.facebookClientToken) {
      opts.facebook = { appId: config.facebookAppId, clientToken: config.facebookClientToken };
    }
    initPromise = SocialLogin.initialize(opts).catch((err) => { initPromise = null; throw err; });
  }
  await initPromise;
  return SocialLogin;
}

const isCancel = (err) => /cancel|canceled|cancelled|1001|12501|USER_CANCELLED/i.test(String(err?.message || err?.code || err));

// Runs the provider's sign-in and swaps it for a Loggerhead token.
// Resolves { token, isNew }, or null if the person backed out.
export async function socialSignIn(provider, apiUrl, { referralCode } = {}) {
  const SocialLogin = await plugin();
  const ios = nativePlatform() === 'ios';
  let res;
  try {
    if (provider === 'apple') {
      res = await SocialLogin.login({ provider: 'apple', options: { scopes: ['email', 'name'] } });
    } else if (provider === 'google') {
      res = await SocialLogin.login({ provider: 'google', options: ios ? { scopes: ['email', 'profile'] } : {} });
    } else if (provider === 'facebook') {
      // iPhone: Limited Login (no tracking; returns a signed ID token). Android: normal access token.
      res = await SocialLogin.login({
        provider: 'facebook',
        options: { permissions: ['email', 'public_profile'], limitedLogin: ios },
      });
    } else {
      throw new Error('Unknown provider');
    }
  } catch (err) {
    if (isCancel(err)) return null;
    throw err;
  }

  const r = res?.result || {};
  const body = { provider, referralCode: referralCode || undefined };
  if (provider === 'apple') {
    body.idToken = r.idToken;
    body.authorizationCode = r.authorizationCode || undefined;
    const name = [r.profile?.givenName, r.profile?.familyName].filter(Boolean).join(' ');
    if (name) body.name = name;
  } else if (provider === 'google') {
    body.idToken = r.idToken;
  } else {
    if (r.idToken) body.idToken = r.idToken;
    else body.accessToken = r.accessToken?.token;
  }
  return exchangeForToken(apiUrl, body);
}

// Swap a provider's token for a Loggerhead token (apps and website). Resolves { token, isNew }.
export async function exchangeForToken(apiUrl, body) {
  if (!body?.idToken && !body?.accessToken) throw new Error('No sign-in token');
  const { data } = await axios.post(`${apiUrl}/auth/social`, body, { timeout: 20000 });
  if (!data?.token) throw new Error('No token received from server.');
  return { token: data.token, isNew: !!data.isNew };
}

// Sign out of the provider too, so the next sign-in shows the account picker again.
export async function socialSignOut() {
  if (!isNativeApp()) {
    try { window.google?.accounts?.id?.disableAutoSelect(); } catch {}
    return;
  }
  if (!initPromise) return;
  try {
    const SocialLogin = await plugin();
    for (const provider of availableProviders()) {
      if (provider === 'apple') continue; // Apple has no app-side session to end
      await SocialLogin.logout({ provider }).catch(() => {});
    }
  } catch {}
}
