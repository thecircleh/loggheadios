import React from 'react';
import { SERVICE_LABEL } from '../utils/youtube';

const WARN_DAYS = 14;

// Tells people when their YouTube / Facebook sign-in has to be renewed: a countdown while it still
// works, then "Reconnect" once it has stopped. status comes from youtubeStatus() (the server asks
// Google or Facebook each time). showDays: also show the days left when there's plenty of time.
export default function ConnectionNotice({ service, status, busy, onReconnect, showDays = false }) {
  if (!status) return null;
  const name = SERVICE_LABEL[service] || 'YouTube';
  const stopped = !!status.needsReconnect;
  const days = status.connected && Number.isFinite(status.daysLeft) ? status.daysLeft : null;
  const soon = days !== null && days <= WARN_DAYS;
  if (!stopped && !soon) {
    if (!showDays || days === null) return null;
    return (
      <p style={{ margin: '4px 0 0', fontSize: 13, color: '#166534' }}>
        Sign-in is good for {days} more days.
      </p>
    );
  }
  const red = stopped || days <= 3;
  const left = days === 0 ? 'today' : days === 1 ? 'in 1 day' : `in ${days} days`;
  return (
    <div role="alert" style={{
      border: `1px solid ${red ? '#dc2626' : '#f59e0b'}`, background: red ? 'rgba(220,38,38,0.08)' : 'rgba(245,158,11,0.08)',
      borderRadius: 10, padding: '10px 12px', margin: '8px 0 10px',
    }}>
      <p style={{ margin: 0, fontWeight: 700, fontSize: 14 }}>
        {stopped ? `Reconnect ${name} before you stream` : `${name} disconnects ${left}`}
      </p>
      <p style={{ margin: '4px 0 8px', fontSize: 13 }}>
        {stopped
          ? `Your ${name} sign-in stopped working, so Loggerhead can't start a stream there. Sign in again to fix it (about 30 seconds).`
          : `Reconnect now and your next stream won't be held up. It takes about 30 seconds.`}
      </p>
      <button type="button" className="primary-button" style={{ width: 'auto' }} disabled={busy} onClick={onReconnect}>
        {busy ? 'Opening…' : `Reconnect ${name}`}
      </button>
    </div>
  );
}
