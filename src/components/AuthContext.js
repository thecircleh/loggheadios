// src/components/AuthContext.js
import React, {
  createContext,
  useState,
  useEffect,
  useContext,
  useCallback,
  useRef,
} from "react";
import Cookies from "js-cookie";
import axios from "axios";
import { io } from "socket.io-client";
import { detachPushFromAccount, TOKEN_KEY as PUSH_TOKEN_KEY } from "../utils/pushNotifications";
import { socialSignOut } from "../utils/socialLogin";

const getApiUrl = () => {
  const h = window.location.hostname;
  if (!window.Capacitor?.isNativePlatform?.() && (h === 'localhost' || h === '127.0.0.1' || h.startsWith('10.'))) {
    return `http://${h}:3000`;
  }
  return process.env.REACT_APP_API_URL || "https://api.loggerhead.app";
};

const API_URL = getApiUrl();
const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const isNative = !!(window.Capacitor?.isNativePlatform?.());

  // On native iOS, cookies are unreliable — use localStorage as primary storage
  const getStoredToken = () => {
    if (isNative) {
      return localStorage.getItem("token") || Cookies.get("token") || null;
    }
    return Cookies.get("token") || localStorage.getItem("token") || null;
  };

  const [token, setToken] = useState(getStoredToken);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pendingNotifications, setPendingNotifications] = useState([]);

  const presenceSocketRef = useRef(null);

 const normalizeUser = useCallback((data) => {
  if (!data) return null;

  return {
    id: data.id || data._id,
    email: data.email,
    displayName: data.displayName,
    googleId: data.googleId || null,
    teams: data.teams || [],

    subscription: data.subscription || null,
	giftSubscription: data.giftSubscription || null,
    matchKeys: Array.isArray(data.matchKeys) ? data.matchKeys : [],
    dailyUsage: data.dailyUsage || {
      statbook: { count: 0, lastReset: null },
      match: { count: 0, lastReset: null },
    },

    betaStatus: data.betaStatus || data.beta_status || null,
    role: data.role || "user",
    tester: data.tester === true,
    volleyballRole: data.volleyballRole || null,
    country: data.country || "",
    state: data.state || "",
    coachCornerFreeDrillsUsed: data.coachCornerFreeDrillsUsed || 0,
    consentToEmails: !!data.consentToEmails,
  };
}, []);

  useEffect(() => {
    if (!token) {
      if (presenceSocketRef.current) {
        try {
          presenceSocketRef.current.disconnect();
        } catch {}
      }
      presenceSocketRef.current = null;
      return;
    }

    if (presenceSocketRef.current?.connected) return;

    const socket = io(API_URL, {
      transports: ["websocket"],
      auth: { token },
    });

    presenceSocketRef.current = socket;

    const heartbeatInterval = setInterval(() => {
      try {
        socket.emit("heartbeat");
      } catch {}
    }, 25000);

    return () => {
      clearInterval(heartbeatInterval);
      try {
        socket.disconnect();
      } catch {}
      presenceSocketRef.current = null;
    };
  }, [token]);

  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const tokenFromUrl = urlParams.get("token");

    if (tokenFromUrl) {
      Cookies.set("token", tokenFromUrl, { expires: 7 });
      localStorage.setItem("token", tokenFromUrl);
      setToken(tokenFromUrl);
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  useEffect(() => {
    const requestInterceptor = axios.interceptors.request.use(
      (config) => {
        // Don't override an explicit Authorization header (e.g. setAuthToken passes newToken directly)
        if (!config.headers["Authorization"]) {
          const currentToken = token || localStorage.getItem("token") || Cookies.get("token");
          if (currentToken) {
            config.headers["Authorization"] = `Bearer ${currentToken}`;
          }
        }
        config.withCredentials = true;
        return config;
      },
      (error) => Promise.reject(error)
    );

    return () => axios.interceptors.request.eject(requestInterceptor);
  }, [token]);

  const clearAllUserData = useCallback(async () => {
    // Stop this account's notifications on this phone; the phone stays opted in, so they come
    // back for whoever signs in next (see utils/pushNotifications.js).
    const pushToken = localStorage.getItem(PUSH_TOKEN_KEY);
    await detachPushFromAccount(token);
    if (token) {
      try {
        await axios.post(
          `${API_URL}/api/users/set-offline`,
          {},
          {
            headers: { Authorization: `Bearer ${token}` },
            withCredentials: true,
            timeout: 2000,
          }
        );
      } catch (err) {
        console.error("Failed to set offline status:", err);
      }
    }

    Cookies.remove("token");
    localStorage.removeItem("token");

    // Wipe ALL localStorage so no user-A data leaks to a subsequent user B
    // who logs in on the same device (Capacitor WKWebView persists storage
    // across sessions). Dispatch the logout event BEFORE the clear so any
    // listener that needs to read remaining state can do so, then clear.
    window.dispatchEvent(
      new CustomEvent("userLogout", {
        detail: {
          timestamp: new Date().toISOString(),
          reason: "user_logout",
        },
      })
    );

    // Belt-and-suspenders: explicitly remove known cross-user keys that
    // component effects could re-write after a general clear (race window).
    const CROSS_USER_KEYS = [
      "selectedTeam",
      "loggerhead_failed_stats",
      "loggerhead_scoreboard_collapsed",
      "coachCorner_llmProvider",
    ];
    CROSS_USER_KEYS.forEach((k) => localStorage.removeItem(k));

    localStorage.clear();
    sessionStorage.clear();
    if (pushToken) localStorage.setItem(PUSH_TOKEN_KEY, pushToken);

    setToken(null);
    setUser(null);
    setPendingNotifications([]);

    console.log("All user data cleared and logout event dispatched");

    // Use reload() in Capacitor so the WKWebView actually re-initialises
    // the React runtime (href = "/" stays within the same loaded document
    // on some Capacitor configs and leaves useState initialisers stale).
    if (window.Capacitor?.isNativePlatform?.()) {
      window.location.reload();
    } else {
      window.location.href = "/";
    }
  }, [token]);

  const setAuthToken = useCallback(
    async (newToken) => {
      if (!newToken) {
        await clearAllUserData();
        return;
      }

      Cookies.set("token", newToken, { expires: 7 });
      localStorage.setItem("token", newToken);
      setToken(newToken);

      try {
        const cap = window.Capacitor;
        let platform = 'web';
        if (cap?.isNativePlatform?.()) {
          platform = cap.getPlatform?.() === 'ios' ? 'ios' : 'android';
        }
        await axios.post(
          `${API_URL}/api/users/set-online`,
          { platform },
          {
            headers: { Authorization: `Bearer ${newToken}` },
            withCredentials: true,
          }
        );
      } catch (err) {
        console.error("Failed to set online status:", err);
      }
    },
    [clearAllUserData]
  );

  const removeToken = useCallback(() => {
    console.log("User logout initiated");
    socialSignOut(); // Google / Facebook: show the account picker next time
    try {
      presenceSocketRef.current?.disconnect?.();
    } catch {}
    presenceSocketRef.current = null;
    clearAllUserData();
  }, [clearAllUserData]);

  // Kick any unauthenticated session to login immediately, on any API call.
  // Skip auth/login itself — a wrong-password 401 should NOT clear user data
  // or redirect; the Login component handles that error directly.
  useEffect(() => {
    const interceptor = axios.interceptors.response.use(
      (res) => res,
      (error) => {
        const isLoginAttempt = error.config?.url?.includes('/auth/login');
        if (error.response?.status === 401 && !isLoginAttempt) {
          clearAllUserData();
        }
        return Promise.reject(error);
      }
    );
    return () => axios.interceptors.response.eject(interceptor);
  }, [clearAllUserData]);

  useEffect(() => {
    const loadUser = async () => {
      setLoading(true);

      if (!token) {
        setLoading(false);
        return;
      }

      try {
        const res = await axios.get(`${API_URL}/auth/profile`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        const normalized = normalizeUser(res.data);
        setUser(normalized);

        console.log("👤 [AuthContext] User loaded from API:", {
          id: normalized?.id,
          email: normalized?.email,
          role: normalized?.role,
          volleyballRole: normalized?.volleyballRole,
        });
      } catch (error) {
        console.error("Error loading user:", error);
        if (error.response?.status === 401) {
          await clearAllUserData();
        }
        // Network errors or 5xx — keep the token, don't log the user out
      } finally {
        setLoading(false);
      }
    };

    loadUser();
  }, [token, normalizeUser, clearAllUserData]);

  useEffect(() => {
    if (!token || !user?.id) return;

    axios
      .get(`${API_URL}/api/notifications`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      .then((res) => {
        if (Array.isArray(res.data) && res.data.length > 0) {
          setPendingNotifications(res.data);
        } else {
          setPendingNotifications([]);
        }
      })
      .catch((err) => {
        console.warn("Failed to load notifications:", err);
      });
  }, [token, user?.id]);

  const refreshUser = useCallback(async () => {
    if (!token) return;

    try {
      const res = await axios.get(`${API_URL}/auth/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      setUser(normalizeUser(res.data));
    } catch (error) {
      console.error("Error refreshing user:", error);
    }
  }, [token, normalizeUser]);

  const role = (user?.role || "").toLowerCase();
  const volleyballRole = user?.volleyballRole || null;
  const subStatus = user?.subscription?.status || null;
  const subPeriodEnd = user?.subscription?.current_period_end;
  const subNotExpired = subPeriodEnd ? new Date(subPeriodEnd) > new Date() : false;
  const isActiveSub = ["active", "canceling"].includes(subStatus) && subNotExpired;
  const hasGiftSubscription =
  user?.giftSubscription?.active === true &&
  user?.giftSubscription?.endsAt &&
  new Date(user.giftSubscription.endsAt) > new Date();
  const isAdminOrWinner = role === "admin" || role === "winner";
  const normalizeMode = (mode) => {
  if (!mode) return null;

  const m = mode.toLowerCase();

  if (m.includes("stat")) return "statbook";
  if (m.includes("match")) return "match";

  return m;
};
  const getEtNow = () => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date());

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return new Date(
    `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}:${map.second}`
  );
};

const getCurrentAccessWindowStartEt = () => {
  const nowEt = getEtNow();
  const start = new Date(nowEt);
  start.setHours(2, 0, 0, 0);

  if (nowEt < start) {
    start.setDate(start.getDate() - 1);
  }

  return start;
};

const canUseFreeMode = (mode) => {
  const normalized = normalizeMode(mode);

  const usage = user?.dailyUsage?.[normalized];
  if (!usage) return true;

 const count = Number(usage?.count ?? 0);
const lastReset = usage?.lastReset
  ? new Date(usage.lastReset)
  : null;
  
  const windowStartEt = getCurrentAccessWindowStartEt();

  if (!lastReset || Number.isNaN(lastReset.getTime())) {
    return true;
  }

  return lastReset < windowStartEt || count < 1;
};

const hasUnusedMatchKey = (mode) => {
  const normalized = normalizeMode(mode);

  return (user?.matchKeys || []).some(
    (k) => normalizeMode(k.mode) === normalized && !k.used
  );
};


const getMatchAccess = (mode) => {
  if (isSubscriber) return "subscriber";
  if (hasUnusedMatchKey(mode)) return "key";
  if (canUseFreeMode(mode)) return "free";
  return "locked";
};

 const hasPremium =
  isActiveSub ||
  hasGiftSubscription ||
  isAdminOrWinner;
  const hasCoachesCorner = true;
  const isCoach = volleyballRole === "coach";
  const isSubscriber = hasPremium;

  console.log("🏐 [AuthContext] volleyballRole:", volleyballRole);
  console.log("🔐 [AuthContext] Final access state:", {
    volleyballRole,
    isCoach,
    hasPremium,
    hasCoachesCorner,
	hasGiftSubscription,
    isSubscriber,
  });

const contextValue = {
  token,
  user,
  setUser,
  setToken: setAuthToken,
  removeToken,
  clearAllUserData,
  loading,
  pendingNotifications,

  isSubscriber,
  hasPremium,
  hasCoachesCorner,
  hasGiftSubscription,
  isCoach,
  volleyballRole,
  refreshUser,

  matchKeys: user?.matchKeys || [],
  dailyUsage: user?.dailyUsage || {
    statbook: { count: 0, lastReset: null },
    match: { count: 0, lastReset: null },
  },
  hasUnusedMatchKey,
  canUseFreeMode,
  getMatchAccess,
};

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);