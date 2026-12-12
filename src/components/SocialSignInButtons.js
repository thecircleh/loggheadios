import React, { useState } from 'react';
import { availableProviders, socialSignIn } from '../utils/socialLogin';

// "Continue with Apple / Google / Facebook" for the Login and Register pages (apps only).
// Apple's button comes first and is the same size as the others (App Store guideline 4.8).
const LABELS = {
  apple: { text: 'Continue with Apple', icon: '', style: { background: '#000', color: '#fff', border: '1px solid #000' } },
  google: { text: 'Continue with Google', icon: 'G', style: { background: '#fff', color: '#1f1f1f', border: '1px solid #747775' } },
  facebook: { text: 'Continue with Facebook', icon: 'f', style: { background: '#1877F2', color: '#fff', border: '1px solid #1877F2' } },
};

export default function SocialSignInButtons({ apiUrl, onSignedIn, referralCode }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const providers = availableProviders();
  if (!providers.length) return null;

  const go = async (provider) => {
    setError('');
    setBusy(provider);
    try {
      const result = await socialSignIn(provider, apiUrl, { referralCode });
      if (result) await onSignedIn(result);
    } catch (err) {
      setError(err?.response?.data?.message || 'Sign-in didn\'t work. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', margin: '4px 0 6px' }}>
      {providers.map((p) => (
        <button
          key={p}
          type="button"
          disabled={!!busy}
          onClick={() => go(p)}
          style={{ ...s.btn, ...LABELS[p].style, opacity: busy && busy !== p ? 0.6 : 1 }}
        >
          <span style={{ ...s.icon, ...(p === 'google' ? s.googleIcon : {}) }} aria-hidden="true">{LABELS[p].icon}</span>
          <span>{busy === p ? 'Signing in…' : LABELS[p].text}</span>
        </button>
      ))}
      {error && <p className="login-error" style={{ margin: 0 }}>{error}</p>}
      <div style={s.or}><span style={s.line} /><span>or use email</span><span style={s.line} /></div>
    </div>
  );
}

const s = {
  btn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, width: '100%',
    minHeight: 46, borderRadius: 10, fontSize: 16, fontWeight: 600, cursor: 'pointer', padding: '0 16px',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  icon: { fontSize: 19, fontWeight: 800, width: 20, textAlign: 'center', lineHeight: 1 },
  googleIcon: { color: '#4285F4', fontFamily: 'Arial, sans-serif' },
  or: { display: 'flex', alignItems: 'center', gap: 10, color: '#888', fontSize: 13, marginTop: 6 },
  line: { flex: 1, height: 1, background: '#ddd' },
};
