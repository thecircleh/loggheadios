import React, { useEffect, useRef, useState } from 'react';
import { availableProviders, socialSignIn, isNativeApp, exchangeForToken } from '../utils/socialLogin';
import {
  webProviders, prepareWebProviders, renderGoogleButton, appleWebSignIn, facebookWebSignIn,
} from '../utils/socialLoginWeb';

// "Continue with Apple / Google / Facebook" for the Login and Register pages, in the apps and on
// the website. Apple's button comes first and is the same size as the others (guideline 4.8).
// On the website Google draws its own button, as Google's sign-in rules ask.
const LABELS = {
  apple: { text: 'Continue with Apple', icon: '', style: { background: '#000', color: '#fff', border: '1px solid #000' } },
  google: { text: 'Continue with Google', icon: 'G', style: { background: '#fff', color: '#1f1f1f', border: '1px solid #747775' } },
  facebook: { text: 'Continue with Facebook', icon: 'f', style: { background: '#1877F2', color: '#fff', border: '1px solid #1877F2' } },
};
// The website can't rely on the Apple logo character, so it uses Apple's wording without it.
const WEB_ICONS = { apple: '' };

export default function SocialSignInButtons({ apiUrl, onSignedIn, referralCode }) {
  const native = isNativeApp();
  const [providers, setProviders] = useState(() => (native ? availableProviders() : []));
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const googleRef = useRef(null);
  const boxRef = useRef(null);

  const finish = async (provider, body) => {
    if (!body) return; // backed out
    setBusy(provider);
    try {
      const result = await exchangeForToken(apiUrl, { ...body, referralCode: referralCode || undefined });
      await onSignedIn(result);
    } catch (err) {
      setError(err?.response?.data?.message || 'Sign-in didn\'t work. Please try again.');
    } finally {
      setBusy(null);
    }
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  // Website: load the providers' scripts up front, so a tap can open their pop-up right away.
  useEffect(() => {
    if (native || !webProviders().length) return undefined;
    let alive = true;
    prepareWebProviders().then((list) => { if (alive) setProviders(list); });
    return () => { alive = false; };
  }, [native]);

  useEffect(() => {
    if (native || !providers.includes('google') || !googleRef.current) return;
    renderGoogleButton(
      googleRef.current,
      (idToken) => finishRef.current('google', { provider: 'google', idToken }),
      boxRef.current?.offsetWidth
    );
  }, [native, providers]);

  if (!providers.length) return null;

  const tap = async (provider) => {
    setError('');
    if (native) {
      setBusy(provider);
      try {
        const result = await socialSignIn(provider, apiUrl, { referralCode });
        if (result) await onSignedIn(result);
      } catch (err) {
        setError(err?.response?.data?.message || 'Sign-in didn\'t work. Please try again.');
      } finally {
        setBusy(null);
      }
      return;
    }
    // Website: open the provider's pop-up straight from the tap.
    try {
      const body = provider === 'apple' ? await appleWebSignIn() : await facebookWebSignIn();
      await finish(provider, body);
    } catch {
      setError('Sign-in didn\'t work. Please try again.');
    }
  };

  return (
    <div ref={boxRef} style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', margin: '4px 0 6px' }}>
      {providers.map((p) => (!native && p === 'google' ? (
        <div key={p} ref={googleRef} style={{ display: 'flex', justifyContent: 'center', minHeight: 44, opacity: busy ? 0.6 : 1 }} />
      ) : (
        <button
          key={p}
          type="button"
          disabled={!!busy}
          onClick={() => tap(p)}
          style={{ ...s.btn, ...LABELS[p].style, opacity: busy && busy !== p ? 0.6 : 1 }}
        >
          {(native ? LABELS[p].icon : WEB_ICONS[p] ?? LABELS[p].icon) && (
            <span style={{ ...s.icon, ...(p === 'google' ? s.googleIcon : {}) }} aria-hidden="true">
              {native ? LABELS[p].icon : WEB_ICONS[p] ?? LABELS[p].icon}
            </span>
          )}
          <span>{busy === p ? 'Signing in…' : LABELS[p].text}</span>
        </button>
      )))}
      {busy === 'google' && !native && <div style={{ textAlign: 'center', fontSize: 14, color: '#555' }}>Signing in…</div>}
      {error && <p className="login-error" style={{ margin: 0 }}>{error}</p>}
      <div style={s.or}><span style={s.line} /><span>or use email</span><span style={s.line} /></div>
    </div>
  );
}

const s = {
  btn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, width: '100%',
    minHeight: 44, borderRadius: 6, fontSize: 16, fontWeight: 600, cursor: 'pointer', padding: '0 16px',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  icon: { fontSize: 19, fontWeight: 800, width: 20, textAlign: 'center', lineHeight: 1 },
  googleIcon: { color: '#4285F4', fontFamily: 'Arial, sans-serif' },
  or: { display: 'flex', alignItems: 'center', gap: 10, color: '#888', fontSize: 13, marginTop: 6 },
  line: { flex: 1, height: 1, background: '#ddd' },
};
