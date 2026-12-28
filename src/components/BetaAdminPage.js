import React, { useEffect, useState, useCallback, useMemo } from "react";
import axios from "axios";
import { useAuth } from "./AuthContext";
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import dayjs from "dayjs";
import StreamQualityPanel from "./StreamQualityPanel";
import SubscribeSurveyResults from "./SubscribeSurveyResults";
import NpsResults from "./NpsResults";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const getApiUrl = () => {
  const h = window.location.hostname;
  if (!window.Capacitor?.isNativePlatform?.() && (h === 'localhost' || h === '127.0.0.1' || h.startsWith('10.'))) {
    return `http://${h}:3000`;
  }
  return process.env.REACT_APP_API_URL || "https://api.loggerhead.app";
};

const API_URL = getApiUrl();

// Video features reported by the app (server FeatureUsage).
const VIDEO_FEATURES = [
  { key: "stream", label: "Streaming", icon: "🔴", bg: "#FEE2E2", border: "#FCA5A5", color: "#991B1B" },
  { key: "film", label: "Filming", icon: "🎥", bg: "#E0E7FF", border: "#A5B4FC", color: "#3730A3" },
  { key: "highlight", label: "Highlights", icon: "⭐", bg: "#FEF3C7", border: "#FCD34D", color: "#92400E" },
  { key: "stitch", label: "Stitching", icon: "🧵", bg: "#DCFCE7", border: "#86EFAC", color: "#166534" },
];
const featureCount = (u, key) => u.featureUsage?.[key]?.count || 0;
const videoUseTotal = (u) => VIDEO_FEATURES.reduce((n, f) => n + featureCount(u, f.key), 0);
const formatHours = (ms) => {
  const min = Math.round((ms || 0) / 60000);
  return min < 60 ? `${min} min` : `${(min / 60).toFixed(1)} hr`;
};

const normalizeTeams = (teams) => {
  if (!teams) return [];
  if (Array.isArray(teams)) return teams.filter(Boolean);
  if (typeof teams === "string") {
    return teams
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
};

const normalizeRole = (role) => {
  const r = String(role || "").trim().toLowerCase();
  if (r === "coach") return "coach";
  if (r === "player") return "player";
  if (r === "parent") return "parent";
  if (!r) return "other";
  return "other";
};

const roleMeta = {
  coach: { label: "Coach", dot: "#2563EB", rowBg: "#EFF6FF" },
  player: { label: "Player", dot: "#16A34A", rowBg: "#ECFDF5" },
  parent: { label: "Parent", dot: "#F59E0B", rowBg: "#FFFBEB" },
  other: { label: "Other", dot: "#6B7280", rowBg: "#F3F4F6" },
};

const getEmailPrefix = (email) => (email || "").split("@")[0] || "";

const getDisplayName = (u) => {
  const dn = String(u?.displayName || "").trim();
  if (dn) return dn;

  const fn = String(u?.firstName || "").trim();
  const ln = String(u?.lastName || "").trim();
  const full = `${fn} ${ln}`.trim();
  if (full) return full;

  const un = String(u?.username || "").trim();
  if (un) return un;

  return getEmailPrefix(u?.email);
};

const getFullName = (u) => {
  const fn = String(u?.firstName || "").trim();
  const ln = String(u?.lastName || "").trim();
  const full = `${fn} ${ln}`.trim();
  return full || getDisplayName(u);
};

const escapeHtml = (s = "") =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Paid and still inside the paid period. "canceling" = turned off auto-renew but keeps Premium
// until current_period_end (same rule as hasPremium in AuthContext / server utils/premium.js).
const isPayingSub = (u) => {
  const sub = u?.subscription || {};
  if (!["active", "canceling", "trialing"].includes(sub.status)) return false;
  return !sub.current_period_end || new Date(sub.current_period_end) > new Date();
};

const BetaAdminPage = ({ isMobile = false, isNative = false }) => {
  // One section at a time: the page was one very long scroll. Remembers the last tab.
  const ADMIN_TABS = [
    { key: "overview", label: "📊 Overview" },
    { key: "users", label: "👥 Users" },
    { key: "streams", label: "🎥 Streams" },
    { key: "feedback", label: "💬 Feedback" },
    { key: "data", label: "📦 Data" },
  ];
  const [tab, setTabState] = useState(() => {
    try {
      const t = localStorage.getItem("lh_admin_tab");
      return ADMIN_TABS.some((x) => x.key === t) ? t : "overview";
    } catch { return "overview"; }
  });
  const setTab = (t) => {
    setTabState(t);
    try { localStorage.setItem("lh_admin_tab", t); } catch {}
    try { window.scrollTo({ top: 0 }); } catch {}
  };
  const { token, user } = useAuth();

  const [users, setUsers] = useState([]);
  const [message, setMessage] = useState("");

  const [sortKey, setSortKey] = useState("lastSeen");
  const [sortDirection, setSortDirection] = useState("desc");

  const [stats, setStats] = useState({
    totalUsers: 0,
    subscribers: 0,
    formerSubscribers: 0,
    freeUsers: 0,
    activeNow: 0,
    activeToday: 0,
    activeThisWeek: 0,
  });

  const [refreshingUsers, setRefreshingUsers] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);

  // Selection
  const [selectedUsers, setSelectedUsers] = useState(new Set());
  const [showEmailSection, setShowEmailSection] = useState(false);
  const [showNotifSection, setShowNotifSection] = useState(false);

  // Email
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailProgress, setEmailProgress] = useState({ sent: 0, total: 0, skipped: 0 });
  const [respectConsent, setRespectConsent] = useState(true);
  // Scheduled emails: the same subject/body/recipients, sent by the server at a set time.
  const [scheduleAt, setScheduleAt] = useState(""); // datetime-local value, admin's local time
  const [scheduling, setScheduling] = useState(false);
  const [scheduledEmails, setScheduledEmails] = useState({ upcoming: [], recent: [] });

  // Editor UX
  const [showPreview, setShowPreview] = useState(true);
  const [accentColor, setAccentColor] = useState("#007AFF");
  const [showImageModal, setShowImageModal] = useState(false);
  const [imageUrlDraft, setImageUrlDraft] = useState("");
  const [imageAltDraft, setImageAltDraft] = useState("");
  const [imageLinkDraft, setImageLinkDraft] = useState("");

  // Notification
  const [notifTitle, setNotifTitle] = useState("");
  const [notifBody, setNotifBody] = useState("");
  const [notifSeverity, setNotifSeverity] = useState("info");
  const [notifExpireDays, setNotifExpireDays] = useState(30);
  const [sendingNotif, setSendingNotif] = useState(false);
  const [notifOnlyNoEmailConsent, setNotifOnlyNoEmailConsent] = useState(true);

  // Push announcement (phones). Only reaches users who turned on "News & tips".
  const [showPushSection, setShowPushSection] = useState(false);
  const [pushTitle, setPushTitle] = useState("");
  const [pushBody, setPushBody] = useState("");
  const [pushUrl, setPushUrl] = useState("/");
  const [pushAudience, setPushAudience] = useState("all");
  const [pushPreview, setPushPreview] = useState(null); // recipient count for the current inputs
  const [pushBusy, setPushBusy] = useState(false);
  // Opt-in numbers: devices with notifications on, by platform, and which kinds are on.
  const [pushStats, setPushStats] = useState(null);
  useEffect(() => {
    if (!showPushSection || !token) return;
    axios
      .get(`${API_URL}/api/push/stats`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => setPushStats(res.data))
      .catch(() => setPushStats({ error: true }));
  }, [showPushSection, token]);

  // Filters
  const [filters, setFilters] = useState({
    subscriptionStatus: "all",
    activityStatus: "all",
    hasTeams: "all",
    hasMatches: "all",
    videoFeature: "all",
    emailConsent: "all",
    searchEmail: "",
    volleyballRole: "all",
  });

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Reset to page 1 whenever filters or sort change
  const prevFiltersRef = React.useRef(filters);
  useEffect(() => {
    if (prevFiltersRef.current !== filters) {
      setCurrentPage(1);
      prevFiltersRef.current = filters;
    }
  }, [filters]);

  // Data loading states
  const [loadingPlayers, setLoadingPlayers] = useState(false);
  const [loadingTeamHoldings, setLoadingTeamHoldings] = useState(false);
  const [dataLoadMessage, setDataLoadMessage] = useState("");
  const [dataLoadStats, setDataLoadStats] = useState(null);
  const [dataLoadLogs, setDataLoadLogs] = useState([]);
  const [playersFile, setPlayersFile] = useState(null);
  const [teamHoldingsFile, setTeamHoldingsFile] = useState(null);

  const calculateStats = (userList) => {
    const now = dayjs();
    const formerStripeStatuses = new Set(["canceled", "cancelled"]);

    let subscribers = 0;
    let formerSubscribers = 0;

    userList.forEach((u) => {
      const status = u.subscription?.status;
      const isFormer = formerStripeStatuses.has(status);

      if (isPayingSub(u)) subscribers++;
      else if (isFormer) formerSubscribers++;
    });

    const totalUsers = userList.length;
    const freeUsers = totalUsers - subscribers - formerSubscribers;

    const todayStart = now.startOf("day");
    const weekStart = now.startOf("week");

    const twelveHoursAgo = now.subtract(12, "hour");
    const activeNow = userList.filter(
      (u) => u.isOnline && u.lastSeen && dayjs(u.lastSeen).isAfter(twelveHoursAgo)
    ).length;
    const activeToday = userList.filter(
      (u) => u.lastSeen && dayjs(u.lastSeen).isAfter(todayStart)
    ).length;
    const activeThisWeek = userList.filter(
      (u) => u.lastSeen && dayjs(u.lastSeen).isAfter(weekStart)
    ).length;

    setStats({
      totalUsers,
      subscribers,
      formerSubscribers,
      freeUsers,
      activeNow,
      activeToday,
      activeThisWeek,
    });
  };

  const loadUsers = useCallback(
    async ({ silent = false } = {}) => {
      try {
        if (!silent) setRefreshingUsers(true);
        setMessage("");

        const res = await axios.get(`${API_URL}/api/users/admin-list`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        const nextUsers = res.data || [];
        setUsers(nextUsers);
        calculateStats(nextUsers);
        setSelectedUsers(new Set());
        setLastRefreshedAt(new Date());
      } catch (err) {
        console.error("❌ Failed to load users:", err);
        setMessage("Failed to load users: " + (err.response?.data?.message || err.message));
      } finally {
        if (!silent) setRefreshingUsers(false);
      }
    },
    [token]
  );

  useEffect(() => {
    if (!token) return;
    loadUsers({ silent: true });
  }, [token, loadUsers]);

  const formatLastRefresh = () => {
    if (!lastRefreshedAt) return "Not refreshed yet";
    return `Last refreshed ${dayjs(lastRefreshedAt).fromNow()}`;
  };

  const handleLoadPlayers = async () => {
    if (!playersFile) {
      alert("Please select a players JSON file first.");
      return;
    }

    if (
      !window.confirm(
        `Load players from ${playersFile.name}? This will create new player records for teams that don't have any.`
      )
    ) {
      return;
    }

    setLoadingPlayers(true);
    setDataLoadMessage("");
    setDataLoadStats(null);
    setDataLoadLogs([]);

    try {
      const formData = new FormData();
      formData.append("file", playersFile);

      const res = await axios.post(`${API_URL}/api/admin/load-players`, formData, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "multipart/form-data",
        },
      });

      setDataLoadMessage(res.data.message || "Players loaded successfully");
      setDataLoadStats(res.data.stats);
      setDataLoadLogs(res.data.logs || []);
      setPlayersFile(null);
      await loadUsers({ silent: true });
    } catch (err) {
      console.error("Failed to load players:", err);
      setDataLoadMessage("Error: " + (err.response?.data?.message || err.message));
    } finally {
      setLoadingPlayers(false);
    }
  };

  const handleLoadTeamHoldings = async () => {
    if (!teamHoldingsFile) {
      alert("Please select a team holdings JSON file first.");
      return;
    }

    if (
      !window.confirm(
        `Load team holdings from ${teamHoldingsFile.name}? This will update or create TeamHolding records.`
      )
    ) {
      return;
    }

    setLoadingTeamHoldings(true);
    setDataLoadMessage("");
    setDataLoadStats(null);
    setDataLoadLogs([]);

    try {
      const formData = new FormData();
      formData.append("file", teamHoldingsFile);

      const res = await axios.post(`${API_URL}/api/admin/load-team-holdings`, formData, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "multipart/form-data",
        },
      });

      setDataLoadMessage(res.data.message || "Team holdings loaded successfully");
      setDataLoadStats(res.data.stats);
      setDataLoadLogs(res.data.logs || []);
      setTeamHoldingsFile(null);
      await loadUsers({ silent: true });
    } catch (err) {
      console.error("Failed to load team holdings:", err);
      setDataLoadMessage("Error: " + (err.response?.data?.message || err.message));
    } finally {
      setLoadingTeamHoldings(false);
    }
  };

  const getFilteredUsers = () => {
    let filtered = [...users];
    const now = dayjs();
    const formerStripeStatuses = new Set(["canceled", "cancelled"]);

    if (filters.subscriptionStatus !== "all") {
      filtered = filtered.filter((u) => {
        const status = u.subscription?.status;
        const isFormer = formerStripeStatuses.has(status);

        if (filters.subscriptionStatus === "active") return isPayingSub(u);
        if (filters.subscriptionStatus === "former") return isFormer;
        if (filters.subscriptionStatus === "free") return !isPayingSub(u) && !isFormer;
        return true;
      });
    }

    if (filters.activityStatus !== "all") {
      filtered = filtered.filter((u) => {
        if (filters.activityStatus === "online") return u.isOnline;
        if (filters.activityStatus === "today") {
          return u.lastSeen && dayjs(u.lastSeen).isAfter(now.startOf("day"));
        }
        if (filters.activityStatus === "week") {
          return u.lastSeen && dayjs(u.lastSeen).isAfter(now.startOf("week"));
        }
        if (filters.activityStatus === "month") {
          return u.lastSeen && dayjs(u.lastSeen).isAfter(now.subtract(30, "days"));
        }
        return true;
      });
    }

    if (filters.hasTeams !== "all") {
      filtered = filtered.filter((u) => {
        const hasTeams = normalizeTeams(u.teams).length > 0;
        return filters.hasTeams === "yes" ? hasTeams : !hasTeams;
      });
    }

    if (filters.hasMatches !== "all") {
      filtered = filtered.filter((u) => {
        const hasMatches = (u.matchesCount || 0) > 0;
        return filters.hasMatches === "yes" ? hasMatches : !hasMatches;
      });
    }

    if (filters.videoFeature && filters.videoFeature !== "all") {
      filtered = filtered.filter((u) =>
        filters.videoFeature === "any" ? videoUseTotal(u) > 0
          : filters.videoFeature === "none" ? videoUseTotal(u) === 0
          : featureCount(u, filters.videoFeature) > 0);
    }

    if (filters.emailConsent !== "all") {
      filtered = filtered.filter((u) => {
        return filters.emailConsent === "yes" ? u.consentToEmails : !u.consentToEmails;
      });
    }

    if (filters.volleyballRole !== "all") {
      filtered = filtered.filter((u) => {
        const role = normalizeRole(u.volleyballRole);
        return role === filters.volleyballRole;
      });
    }

    if (filters.searchEmail.trim()) {
      const search = filters.searchEmail.trim().toLowerCase();
      filtered = filtered.filter((u) => {
        const email = (u.email || "").toLowerCase();
        return email.includes(search);
      });
    }

    return filtered;
  };

  const handleSort = (key) => {
    if (sortKey === key) {
      setSortDirection(sortDirection === "desc" ? "asc" : "desc");
    } else {
      setSortKey(key);
      setSortDirection("desc");
    }
  };

  const sortedUsers = useMemo(() => {
    const filtered = getFilteredUsers();

    return [...filtered].sort((a, b) => {
      let aVal, bVal;

      if (sortKey === "isOnline") {
        aVal = a.isOnline ? 1 : 0;
        bVal = b.isOnline ? 1 : 0;
      } else if (sortKey === "subscriptionStatus") {
        const getStatusOrder = (u) => {
          const st = u.subscription?.status;
          if (isPayingSub(u)) return 2;
          if (["canceled", "cancelled"].includes(st)) return 1;
          return 0;
        };
        aVal = getStatusOrder(a);
        bVal = getStatusOrder(b);
      } else if (sortKey === "email") {
        aVal = (a.email || "").toLowerCase();
        bVal = (b.email || "").toLowerCase();
      } else if (sortKey === "consentToEmails") {
        aVal = a.consentToEmails ? 1 : 0;
        bVal = b.consentToEmails ? 1 : 0;
      } else if (sortKey === "lastSeen") {
        aVal = a.lastSeen ? new Date(a.lastSeen).getTime() : 0;
        bVal = b.lastSeen ? new Date(b.lastSeen).getTime() : 0;
      } else if (sortKey === "subscription.current_period_end") {
        aVal = a.subscription?.current_period_end
          ? new Date(a.subscription.current_period_end).getTime()
          : 0;
        bVal = b.subscription?.current_period_end
          ? new Date(b.subscription.current_period_end).getTime()
          : 0;
      } else if (sortKey === "createdAt") {
        aVal = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        bVal = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      } else if (sortKey === "matchesCount") {
        aVal = a.matchesCount || 0;
        bVal = b.matchesCount || 0;
      } else if (sortKey === "videoUse") {
        aVal = videoUseTotal(a);
        bVal = videoUseTotal(b);
      } else {
        return 0;
      }

      if (typeof aVal === "string" && typeof bVal === "string") {
        return sortDirection === "desc"
          ? bVal.localeCompare(aVal)
          : aVal.localeCompare(bVal);
      }

      return sortDirection === "desc" ? bVal - aVal : aVal - bVal;
    });
  }, [users, sortKey, sortDirection, filters]);

  const handleSelectUser = (userId) => {
    const copy = new Set(selectedUsers);
    if (copy.has(userId)) {
      copy.delete(userId);
    } else {
      copy.add(userId);
    }
    setSelectedUsers(copy);
  };

  const handleSelectAll = () => {
    if (selectedUsers.size === sortedUsers.length && sortedUsers.length > 0) {
      setSelectedUsers(new Set());
    } else {
      const all = new Set(sortedUsers.map((u) => u._id));
      setSelectedUsers(all);
    }
  };

const loadScheduledEmails = useCallback(async () => {
  if (!token) return;
  try {
    const res = await axios.get(`${API_URL}/api/scheduled-emails`, { headers: { Authorization: `Bearer ${token}` } });
    setScheduledEmails({ upcoming: res.data.upcoming || [], recent: res.data.recent || [] });
  } catch (err) {
    console.warn("Scheduled emails load failed:", err?.response?.data?.message || err.message);
  }
}, [token]);

useEffect(() => {
  if (showEmailSection) loadScheduledEmails();
}, [showEmailSection, loadScheduledEmails]);

const handleScheduleEmail = async () => {
  if (!emailSubject.trim() || !emailBody.trim()) {
    alert("Please fill in both subject and body.");
    return;
  }
  if (!scheduleAt) {
    alert("Pick a date and time to send.");
    return;
  }
  const when = new Date(scheduleAt); // datetime-local is read as this device's local time
  if (Number.isNaN(when.getTime()) || when.getTime() < Date.now()) {
    alert("Pick a time in the future.");
    return;
  }
  if (selectedUsers.size === 0) {
    alert("No users selected.");
    return;
  }
  const recipients = sortedUsers.filter((u) => selectedUsers.has(u._id) && u.email);
  const eligible = respectConsent ? recipients.filter((u) => u.consentToEmails) : recipients;
  if (eligible.length === 0) {
    alert("No eligible users (consent check might be filtering them out).");
    return;
  }
  const whenLabel = when.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  if (!window.confirm(`Schedule "${emailSubject.trim()}" to ${eligible.length} user(s) on ${whenLabel}?`)) return;

  setScheduling(true);
  try {
    await axios.post(
      `${API_URL}/api/scheduled-emails`,
      {
        subject: emailSubject,
        html: emailBody,
        sendAt: when.toISOString(),
        respectConsent,
        recipients: eligible.map((u) => ({ email: u.email, userId: u._id })),
      },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    alert(`Scheduled for ${whenLabel}.`);
    setScheduleAt("");
    loadScheduledEmails();
  } catch (err) {
    alert("Couldn't schedule the email: " + (err.response?.data?.message || err.message));
  } finally {
    setScheduling(false);
  }
};

const cancelScheduledEmail = async (id, subject) => {
  if (!window.confirm(`Cancel "${subject}"? It won't be sent.`)) return;
  try {
    await axios.delete(`${API_URL}/api/scheduled-emails/${id}`, { headers: { Authorization: `Bearer ${token}` } });
  } catch (err) {
    alert(err.response?.data?.message || err.message);
  }
  loadScheduledEmails();
};

const handleSendEmails = async () => {
  if (!emailSubject.trim() || !emailBody.trim()) {
    alert("Please fill in both subject and body.");
    return;
  }

  if (selectedUsers.size === 0) {
    alert("No users selected.");
    return;
  }

  const recipients = sortedUsers.filter((u) => selectedUsers.has(u._id));

  const eligible = respectConsent
    ? recipients.filter((u) => u.consentToEmails)
    : recipients;

  if (eligible.length === 0) {
    alert("No eligible users (consent check might be filtering them out).");
    return;
  }

  if (!window.confirm(`Send email to ${eligible.length} user(s)?`)) {
    return;
  }

  setSendingEmail(true);
  setEmailProgress({ sent: 0, total: eligible.length, skipped: 0 });

  let sent = 0;
  let skipped = 0;

  try {
    for (const recipient of eligible) {
      if (!recipient.email) {
        skipped++;
        continue;
      }

      await axios.post(
        `${API_URL}/api/users/send-email`,
        {
          to: recipient.email,
          subject: emailSubject,
          html: emailBody,
          respectConsent,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      sent++;
      setEmailProgress({ sent, total: eligible.length, skipped });
    }

    alert(`Email sent successfully!\nSent: ${sent}\nSkipped: ${skipped}`);
  } catch (err) {
    console.error("Failed to send emails:", err);
    alert("Failed to send emails: " + (err.response?.data?.message || err.message));
  } finally {
    setSendingEmail(false);
  }
};

  const handleSendNotification = async () => {
    if (!notifTitle.trim() || !notifBody.trim()) {
      alert("Please fill in both title and body.");
      return;
    }

    if (selectedUsers.size === 0) {
      alert("No users selected.");
      return;
    }

    const recipients = sortedUsers.filter((u) => selectedUsers.has(u._id));

    const eligible = notifOnlyNoEmailConsent
      ? recipients.filter((u) => !u.consentToEmails)
      : recipients;

    if (eligible.length === 0) {
      alert("No eligible users (filters might be excluding them).");
      return;
    }

    if (!window.confirm(`Send notification to ${eligible.length} user(s)?`)) {
      return;
    }

    setSendingNotif(true);

    try {
      const res = await axios.post(
        `${API_URL}/api/notifications/admin-create`,
        {
          userIds: eligible.map((u) => u._id),
          title: notifTitle,
          body: notifBody,
          severity: notifSeverity,
          expireDays: notifExpireDays,
          onlyNoEmailConsent: notifOnlyNoEmailConsent,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      alert(`Notification sent to ${res.data.count || 0} user(s)!`);
    } catch (err) {
      console.error("Failed to send notification:", err);
      alert("Failed to send notification: " + (err.response?.data?.message || err.message));
    } finally {
      setSendingNotif(false);
    }
  };

  const pushPayload = (dryRun) => ({
    title: pushTitle.trim(),
    body: pushBody.trim(),
    url: pushUrl.trim() || "/",
    audience: pushAudience,
    userIds: pushAudience === "selected" ? [...selectedUsers] : undefined,
    dryRun,
  });

  // Any change to the message or audience means the count must be checked again.
  const editPush = (setter) => (e) => {
    setter(e.target.value);
    setPushPreview(null);
  };

  const pushAudienceLabel = {
    selected: "the selected users",
    all: "everyone who opted in",
    premium: "Premium users",
    free: "free users",
  };

  const handlePushPreview = async () => {
    if (!pushTitle.trim() || !pushBody.trim()) {
      alert("Please fill in both title and message.");
      return;
    }
    if (pushAudience === "selected" && selectedUsers.size === 0) {
      alert("No users selected.");
      return;
    }
    setPushBusy(true);
    try {
      const res = await axios.post(`${API_URL}/api/push/announce`, pushPayload(true), {
        headers: { Authorization: `Bearer ${token}` },
      });
      setPushPreview(res.data.recipients);
    } catch (err) {
      alert("Couldn't check recipients: " + (err.response?.data?.message || err.message));
    } finally {
      setPushBusy(false);
    }
  };

  const handleSendPush = async () => {
    if (!pushPreview) return;
    if (!window.confirm(`Send "${pushTitle.trim()}" to ${pushPreview} user(s)' phones (${pushAudienceLabel[pushAudience]})? This can't be undone.`)) {
      return;
    }
    setPushBusy(true);
    try {
      const res = await axios.post(`${API_URL}/api/push/announce`, pushPayload(false), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = res.data;
      alert(`Sent to ${d.recipients || 0} user(s): ${d.sent || 0} device(s) delivered, ${d.failed || 0} failed${d.removed ? `, ${d.removed} dead token(s) removed` : ""}.`);
      setPushPreview(null);
    } catch (err) {
      alert("Failed to send push: " + (err.response?.data?.message || err.message));
    } finally {
      setPushBusy(false);
    }
  };

  const getRegistrationsByDay = (users) => {
    const map = {};
    users.forEach((u) => {
      if (!u.createdAt) return;
      const dateStr = dayjs(u.createdAt).format("YYYY-MM-DD");
      map[dateStr] = (map[dateStr] || 0) + 1;
    });

    const sorted = Object.keys(map).sort();
    return sorted.map((date) => ({ date, count: map[date] }));
  };

  const getRegistrationsByWeekday = (users) => {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    users.forEach((u) => {
      if (!u.createdAt) return;
      const d = dayjs(u.createdAt);
      const day = d.day();
      const idx = day === 0 ? 6 : day - 1;
      counts[idx]++;
    });
    return weekdays.map((day, i) => ({ day, count: counts[i] }));
  };

  const formatLastSeen = (lastSeen) => {
    if (!lastSeen) return "-";
    return dayjs(lastSeen).fromNow();
  };

  const INACTIVITY_MS = 12 * 60 * 60 * 1000;
  const getOnlineStatus = (u) => {
    const stale = u.lastSeen && Date.now() - new Date(u.lastSeen).getTime() > INACTIVITY_MS;
    if (u.isOnline && !stale) return <span style={{ color: "green" }}>● Online</span>;
    if (u.isOnline && stale) return <span style={{ color: "#FF9500" }}>⏱ Timed out</span>;
    return formatLastSeen(u.lastSeen);
  };

  const getSubscriptionIcon = (u) => {
    const status = u.subscription?.status;
    if (isPayingSub(u)) {
      return status === "canceling"
        ? `💎 Pro (cancels ${dayjs(u.subscription.current_period_end).format("MMM D")})`
        : "💎 Pro";
    }
    if (status === "canceled" || status === "cancelled") return "⏸️ Former";
    return "🆓 Free";
  };

  const getSubscriptionEndDate = (u) => {
    const end = u.subscription?.current_period_end;
    if (!end) return "-";
    return dayjs(end).format("YYYY-MM-DD");
  };

  const primaryBtn = (bg) => ({
    padding: "10px 20px",
    border: "none",
    borderRadius: 5,
    cursor: "pointer",
    fontWeight: "bold",
    fontSize: 14,
    color: "#fff",
    backgroundColor: bg,
  });

  const disabledBtn = {
    padding: "10px 20px",
    border: "none",
    borderRadius: 5,
    cursor: "not-allowed",
    fontWeight: "bold",
    fontSize: 14,
    color: "#999",
    backgroundColor: "#ddd",
  };

  const inputStyle = {
    padding: 8,
    fontSize: 14,
    borderRadius: 5,
    border: "1px solid #ccc",
    flex: 1,
  };

  const selectStyle = {
    padding: 8,
    fontSize: 14,
    borderRadius: 5,
    border: "1px solid #ccc",
  };

  const insertText = (text) => {
    setEmailBody((prev) => prev + text);
  };

  const insertHeading = () => {
    insertText('<h2 style="font-size:22px;font-weight:700;color:#111;">Heading</h2>');
  };

  const insertParagraph = () => {
    insertText("<p>Your text here</p>");
  };

  const insertButton = () => {
    insertText(
      `<a href="https://loggerhead.app" style="display:inline-block;background:${accentColor};color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:700;font-size:16px;margin:16px 0;">Click Here</a>`
    );
  };

  const insertDivider = () => {
    insertText('<hr style="border:0;border-top:2px solid #e0e0e0;margin:24px 0;" />');
  };

  const openImageModal = () => {
    setShowImageModal(true);
  };

  const insertImageFromModal = () => {
    const url = imageUrlDraft.trim();
    if (!url) {
      alert("Please enter an image URL.");
      return;
    }

    const alt = imageAltDraft.trim() || "Image";
    const link = imageLinkDraft.trim();

    let html = `<img src="${url}" alt="${alt}" style="max-width:100%;height:auto;display:block;margin:16px 0;border-radius:8px;" />`;

    if (link) {
      html = `<a href="${link}" style="display:block;margin:16px 0;">${html}</a>`;
    }

    insertText(html);
    setShowImageModal(false);
    setImageUrlDraft("");
    setImageAltDraft("");
    setImageLinkDraft("");
  };

  const renderEmailPreview = () => {
    return (
      <div
        style={{
          border: "1px solid #ccc",
          borderRadius: 8,
          padding: 20,
          backgroundColor: "#fff",
          fontFamily: "system-ui, -apple-system, sans-serif",
          fontSize: 16,
          lineHeight: 1.6,
          color: "#111",
        }}
        dangerouslySetInnerHTML={{ __html: emailBody }}
      />
    );
  };


  // ── Users as cards (phones) ────────────────────────────────────────────────
  const MOBILE_SORTS = [
    ["lastSeen", "Last seen"],
    ["createdAt", "Registered"],
    ["subscriptionStatus", "Plan"],
    ["subscription.current_period_end", "Sub end"],
    ["matchesCount", "Matches"],
    ["videoUse", "Video use"],
    ["email", "Email"],
  ];

  const renderUserCards = (list) => (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={selectedUsers.size === sortedUsers.length && sortedUsers.length > 0} onChange={handleSelectAll} />
          Select all
        </label>
        <select
          value={sortKey}
          onChange={(e) => { setSortKey(e.target.value); setSortDirection("desc"); }}
          style={{ marginLeft: "auto", padding: "6px 8px", borderRadius: 6, border: "1px solid #ccc", fontSize: 13 }}
          aria-label="Sort by"
        >
          {MOBILE_SORTS.map(([key, label]) => <option key={key} value={key}>Sort: {label}</option>)}
        </select>
        <button
          type="button"
          onClick={() => setSortDirection(sortDirection === "desc" ? "asc" : "desc")}
          style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #ccc", background: "#fff", fontSize: 13 }}
          aria-label="Reverse sort"
        >
          {sortDirection === "desc" ? "↓" : "↑"}
        </button>
      </div>

      {list.map((u) => {
        const rm = roleMeta[normalizeRole(u.volleyballRole)] || roleMeta.other;
        const teamsList = normalizeTeams(u.teams);
        const selected = selectedUsers.has(u._id);
        return (
          <div
            key={u._id}
            style={{
              border: `1px solid ${selected ? "#2563EB" : "#ddd"}`,
              borderRadius: 10,
              padding: 12,
              marginBottom: 10,
              background: selected ? "#e3f2fd" : u.isOnline ? "#f0fff4" : rm.rowBg || "#fff",
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <input type="checkbox" checked={selected} onChange={() => handleSelectUser(u._id)} style={{ marginTop: 3, width: 18, height: 18 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 800, fontSize: 14, overflowWrap: "anywhere" }}>{u.email}</div>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12 }}>
                  <span style={{ fontWeight: 700 }}>{getSubscriptionIcon(u)}</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", borderRadius: 999, background: "#fff", border: "1px solid rgba(0,0,0,0.08)", fontWeight: 800 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 99, background: rm.dot }} />
                    {rm.label}
                  </span>
                  {(u.recentPlatforms || []).map((pl, i) => (
                    <span key={i} title={pl}>{pl === "ios" ? "🍎" : pl === "android" ? "🤖" : "🌐"}</span>
                  ))}
                  {u.appVersion && <AppVersionTag u={u} />}
                  <SignInTag u={u} />
                  <span title={u.consentToEmails ? "Emails: opted in" : "Emails: not opted in"}>📧{u.consentToEmails ? "✅" : "❌"}</span>
                </div>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 12px", marginTop: 10, fontSize: 12, color: "#444" }}>
              <div><span style={{ color: "#888" }}>Status </span>{getOnlineStatus(u)}</div>
              <div><span style={{ color: "#888" }}>Matches </span><strong>{u.matchesCount || 0}</strong></div>
              <div><span style={{ color: "#888" }}>Registered </span>{u.createdAt ? dayjs(u.createdAt).format("YYYY-MM-DD") : "-"}</div>
              <div><span style={{ color: "#888" }}>Sub end </span>{getSubscriptionEndDate(u)}</div>
            </div>

            {teamsList.length > 0 && (
              <div style={{ marginTop: 8, fontSize: 12, color: "#333", overflowWrap: "anywhere" }}>
                <span style={{ color: "#888" }}>Teams </span>
                {teamsList.slice(0, 3).join(" · ")}
                {teamsList.length > 3 && <span style={{ color: "#666" }}> + {teamsList.length - 3} more</span>}
              </div>
            )}

            {videoUseTotal(u) > 0 && (
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 8 }}>
                {VIDEO_FEATURES.filter((f) => featureCount(u, f.key) > 0).map((f) => (
                  <span key={f.key} style={{
                    fontSize: 11, padding: "2px 7px", borderRadius: 99, fontWeight: 700, whiteSpace: "nowrap",
                    background: f.bg, border: `1px solid ${f.border}`, color: f.color,
                  }}>
                    {f.icon} {u.featureUsage[f.key].count}
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div style={{
      padding: isMobile ? 12 : 20,
      paddingTop: isNative ? "max(env(safe-area-inset-top), 12px)" : (isMobile ? 12 : 20),
      paddingBottom: isNative ? "max(env(safe-area-inset-bottom), 20px)" : 20,
      maxWidth: 1400,
      margin: "0 auto",
    }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          marginBottom: 16,
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: isMobile ? 20 : 28 }}>User Admin</h1>
          <div style={{ fontSize: 12, color: "#666", marginTop: 4 }}>
            {formatLastRefresh()}
          </div>
        </div>

        <button
          onClick={() => loadUsers()}
          disabled={refreshingUsers}
          style={refreshingUsers ? disabledBtn : primaryBtn("#2563EB")}
        >
          {refreshingUsers ? "Refreshing..." : "Refresh Users"}
        </button>
      </div>

      {/* Section tabs */}
      <div
        role="tablist"
        style={{
          position: "sticky",
          top: isNative ? "env(safe-area-inset-top)" : 0,
          zIndex: 20,
          display: "flex",
          gap: 6,
          overflowX: "auto",
          WebkitOverflowScrolling: "touch",
          padding: "8px 0",
          margin: "0 0 16px",
          background: "#fff",
          borderBottom: "1px solid #e5e7eb",
        }}
      >
        {ADMIN_TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            style={{
              flex: "0 0 auto",
              padding: "8px 14px",
              borderRadius: 999,
              border: tab === t.key ? "1px solid #2563EB" : "1px solid #d1d5db",
              background: tab === t.key ? "#2563EB" : "#fff",
              color: tab === t.key ? "#fff" : "#111827",
              fontWeight: 700,
              fontSize: 14,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {t.label}
            {t.key === "users" ? ` (${users.length})` : ""}
          </button>
        ))}
      </div>

      {message && (
        <div
          style={{
            padding: 10,
            marginBottom: 20,
            backgroundColor: "#ffebee",
            borderRadius: 5,
          }}
        >
          {message}
        </div>
      )}

      {tab === "overview" && (<>
      {/* Stats */}
      <div style={{ display: "flex", gap: isMobile ? 10 : 20, marginBottom: isMobile ? 16 : 30, flexWrap: "wrap" }}>
        <div
          style={{
            flex: 1,
            minWidth: isMobile ? "calc(50% - 5px)" : 140,
            padding: isMobile ? 10 : 15,
            backgroundColor: "#f5f5f5",
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 12, color: "#666", marginBottom: 4 }}>Total Users</div>
          <div style={{ fontSize: 24, fontWeight: "bold" }}>{stats.totalUsers}</div>
        </div>
        <div
          style={{
            flex: 1,
            minWidth: isMobile ? "calc(50% - 5px)" : 140,
            padding: isMobile ? 10 : 15,
            backgroundColor: "#e3f2fd",
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 12, color: "#666", marginBottom: 4 }}>Subscribers</div>
          <div style={{ fontSize: 24, fontWeight: "bold" }}>{stats.subscribers}</div>
        </div>
        <div
          style={{
            flex: 1,
            minWidth: isMobile ? "calc(50% - 5px)" : 140,
            padding: isMobile ? 10 : 15,
            backgroundColor: "#fff3e0",
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 12, color: "#666", marginBottom: 4 }}>Former</div>
          <div style={{ fontSize: 24, fontWeight: "bold" }}>{stats.formerSubscribers}</div>
        </div>
        <div
          style={{
            flex: 1,
            minWidth: isMobile ? "calc(50% - 5px)" : 140,
            padding: isMobile ? 10 : 15,
            backgroundColor: "#e8f5e9",
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 12, color: "#666", marginBottom: 4 }}>Free</div>
          <div style={{ fontSize: 24, fontWeight: "bold" }}>{stats.freeUsers}</div>
        </div>
        <div
          style={{
            flex: 1,
            minWidth: isMobile ? "calc(50% - 5px)" : 140,
            padding: isMobile ? 10 : 15,
            backgroundColor: "#c8e6c9",
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 12, color: "#666", marginBottom: 4 }}>Online Now</div>
          <div style={{ fontSize: 24, fontWeight: "bold" }}>{stats.activeNow}</div>
        </div>
        <div
          style={{
            flex: 1,
            minWidth: isMobile ? "calc(50% - 5px)" : 140,
            padding: isMobile ? 10 : 15,
            backgroundColor: "#fff9c4",
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 12, color: "#666", marginBottom: 4 }}>Active Today</div>
          <div style={{ fontSize: 24, fontWeight: "bold" }}>{stats.activeToday}</div>
        </div>
        <div
          style={{
            flex: 1,
            minWidth: isMobile ? "calc(50% - 5px)" : 140,
            padding: isMobile ? 10 : 15,
            backgroundColor: "#ffe0b2",
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 12, color: "#666", marginBottom: 4 }}>
            Active This Week
          </div>
          <div style={{ fontSize: 24, fontWeight: "bold" }}>{stats.activeThisWeek}</div>
        </div>
      </div>

      {/* Video feature use (click a card to filter the table) */}
      <div style={{ marginBottom: 30 }}>
        <h3 style={{ margin: "0 0 10px" }}>🎬 Video features</h3>
        <div style={{ display: "flex", gap: 15, flexWrap: "wrap" }}>
          {VIDEO_FEATURES.map((f) => {
            const usersUsing = users.filter((u) => featureCount(u, f.key) > 0);
            const uses = users.reduce((n, u) => n + featureCount(u, f.key), 0);
            const weekAgo = dayjs().subtract(7, "day");
            const thisWeek = usersUsing.filter((u) => dayjs(u.featureUsage[f.key].lastUsed).isAfter(weekAgo)).length;
            const premium = usersUsing.filter((u) => isPayingSub(u)).length;
            const totalMs = users.reduce((n, u) => n + (u.featureUsage?.[f.key]?.totalMs || 0), 0);
            const active = filters.videoFeature === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => {
                  setFilters({ ...filters, videoFeature: active ? "all" : f.key });
                  if (!active) setTab("users");
                }}
                title="Show these users in the table"
                style={{
                  flex: 1, minWidth: 160, padding: 15, borderRadius: 8, textAlign: "left", cursor: "pointer",
                  backgroundColor: f.bg, border: `2px solid ${active ? f.color : f.border}`,
                }}
              >
                <div style={{ fontSize: 12, color: "#555", marginBottom: 4 }}>{f.icon} {f.label}</div>
                <div style={{ fontSize: 24, fontWeight: "bold", color: f.color }}>
                  {usersUsing.length} <span style={{ fontSize: 13, fontWeight: 600 }}>user{usersUsing.length === 1 ? "" : "s"}</span>
                </div>
                <div style={{ fontSize: 12, color: "#444", marginTop: 4 }}>
                  {uses} use{uses === 1 ? "" : "s"} · {thisWeek} active this week
                </div>
                <div style={{ fontSize: 12, color: "#444" }}>
                  {premium} of {stats.subscribers} Premium
                  {f.key === "stream" && totalMs > 0 ? ` · ${formatHours(totalMs)} streamed` : ""}
                </div>
              </button>
            );
          })}
        </div>
      </div>
      </>)}

      {tab === "streams" && (<>
      <StreamQualityPanel apiUrl={API_URL} token={token} />
      </>)}

      {tab === "feedback" && (<>
      <NpsResults apiUrl={API_URL} token={token} />

      <SubscribeSurveyResults apiUrl={API_URL} token={token} />
      </>)}

      {tab === "data" && (<>
      {/* Data Loading Section */}
      <div
        style={{
          marginBottom: 30,
          padding: 20,
          backgroundColor: "#f8f9fa",
          borderRadius: 8,
          border: "2px solid #dee2e6",
        }}
      >
        <h2 style={{ marginTop: 0, marginBottom: 15 }}>📦 Data Loading Operations</h2>

        {/* Players Upload */}
        <div
          style={{ marginBottom: 20, padding: 15, backgroundColor: "#fff", borderRadius: 5 }}
        >
          <h4 style={{ marginTop: 0, marginBottom: 10 }}>Load Players</h4>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <input
              type="file"
              accept=".json"
              onChange={(e) => setPlayersFile(e.target.files[0])}
              style={{ flex: 1, minWidth: 200 }}
            />
            <button
              onClick={handleLoadPlayers}
              disabled={loadingPlayers || !playersFile}
              style={loadingPlayers || !playersFile ? disabledBtn : primaryBtn("#2563EB")}
            >
              {loadingPlayers ? "Loading Players..." : "Load Players from JSON"}
            </button>
          </div>
          {playersFile && (
            <div style={{ marginTop: 8, fontSize: 12, color: "#666" }}>
              Selected: {playersFile.name} ({(playersFile.size / 1024).toFixed(1)} KB)
            </div>
          )}
        </div>

        {/* Team Holdings Upload */}
        <div
          style={{ marginBottom: 20, padding: 15, backgroundColor: "#fff", borderRadius: 5 }}
        >
          <h4 style={{ marginTop: 0, marginBottom: 10 }}>Load Team Holdings</h4>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <input
              type="file"
              accept=".json"
              onChange={(e) => setTeamHoldingsFile(e.target.files[0])}
              style={{ flex: 1, minWidth: 200 }}
            />
            <button
              onClick={handleLoadTeamHoldings}
              disabled={loadingTeamHoldings || !teamHoldingsFile}
              style={
                loadingTeamHoldings || !teamHoldingsFile ? disabledBtn : primaryBtn("#16A34A")
              }
            >
              {loadingTeamHoldings
                ? "Loading Team Holdings..."
                : "Load Team Holdings from JSON"}
            </button>
          </div>
          {teamHoldingsFile && (
            <div style={{ marginTop: 8, fontSize: 12, color: "#666" }}>
              Selected: {teamHoldingsFile.name} ({(teamHoldingsFile.size / 1024).toFixed(1)} KB)
            </div>
          )}
        </div>

        {dataLoadMessage && (
          <div
            style={{
              padding: 12,
              marginTop: 15,
              backgroundColor: dataLoadMessage.startsWith("Error") ? "#fee2e2" : "#d1fae5",
              borderRadius: 5,
              border: `1px solid ${
                dataLoadMessage.startsWith("Error") ? "#fca5a5" : "#86efac"
              }`,
            }}
          >
            <strong>{dataLoadMessage}</strong>
          </div>
        )}

        {dataLoadStats && (
          <div
            style={{
              marginTop: 15,
              padding: 15,
              backgroundColor: "#fff",
              borderRadius: 5,
              border: "1px solid #e5e7eb",
            }}
          >
            <h4 style={{ marginTop: 0, marginBottom: 10 }}>Load Statistics:</h4>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: 10,
              }}
            >
              {Object.entries(dataLoadStats).map(([key, value]) => (
                <div key={key} style={{ padding: 10, backgroundColor: "#f9fafb", borderRadius: 4 }}>
                  <div
                    style={{ fontSize: 11, color: "#6b7280", textTransform: "capitalize" }}
                  >
                    {key.replace(/([A-Z])/g, " $1").trim()}
                  </div>
                  <div style={{ fontSize: 18, fontWeight: "bold", color: "#111" }}>{value}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {dataLoadLogs.length > 0 && (
          <div
            style={{
              marginTop: 15,
              padding: 15,
              backgroundColor: "#fff",
              borderRadius: 5,
              border: "1px solid #e5e7eb",
            }}
          >
            <h4 style={{ marginTop: 0, marginBottom: 10 }}>Recent Logs:</h4>
            <div
              style={{
                maxHeight: 200,
                overflowY: "auto",
                fontFamily: "monospace",
                fontSize: 12,
                backgroundColor: "#f9fafb",
                padding: 10,
                borderRadius: 4,
              }}
            >
              {dataLoadLogs.map((log, idx) => (
                <div key={idx} style={{ marginBottom: 4 }}>
                  {log}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      </>)}

      {tab === "users" && (<>
      {/* Filters */}
      <div
        style={{
          marginBottom: 20,
          padding: 15,
          backgroundColor: "#f5f5f5",
          borderRadius: 8,
        }}
      >
        <h3 style={{ marginTop: 0 }}>Filters</h3>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
            gap: 10,
          }}
        >
          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Subscription Status:
            </label>
            <select
              value={filters.subscriptionStatus}
              onChange={(e) =>
                setFilters({ ...filters, subscriptionStatus: e.target.value })
              }
              style={selectStyle}
            >
              <option value="all">All</option>
              <option value="active">Active Subscribers</option>
              <option value="former">Former Subscribers</option>
              <option value="free">Free Users</option>
            </select>
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Activity Status:
            </label>
            <select
              value={filters.activityStatus}
              onChange={(e) => setFilters({ ...filters, activityStatus: e.target.value })}
              style={selectStyle}
            >
              <option value="all">All</option>
              <option value="online">Online Now</option>
              <option value="today">Active Today</option>
              <option value="week">Active This Week</option>
              <option value="month">Active This Month</option>
            </select>
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Has Teams:
            </label>
            <select
              value={filters.hasTeams}
              onChange={(e) => setFilters({ ...filters, hasTeams: e.target.value })}
              style={selectStyle}
            >
              <option value="all">All</option>
              <option value="yes">Has Teams</option>
              <option value="no">No Teams</option>
            </select>
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Has Matches:
            </label>
            <select
              value={filters.hasMatches}
              onChange={(e) => setFilters({ ...filters, hasMatches: e.target.value })}
              style={selectStyle}
            >
              <option value="all">All</option>
              <option value="yes">Has Matches</option>
              <option value="no">No Matches</option>
            </select>
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Video Features:
            </label>
            <select
              value={filters.videoFeature}
              onChange={(e) => setFilters({ ...filters, videoFeature: e.target.value })}
              style={selectStyle}
            >
              <option value="all">All</option>
              <option value="any">Used any</option>
              {VIDEO_FEATURES.map((f) => <option key={f.key} value={f.key}>Used {f.label}</option>)}
              <option value="none">Used none</option>
            </select>
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Email Consent:
            </label>
            <select
              value={filters.emailConsent}
              onChange={(e) => setFilters({ ...filters, emailConsent: e.target.value })}
              style={selectStyle}
            >
              <option value="all">All</option>
              <option value="yes">Opted In</option>
              <option value="no">Not Opted In</option>
            </select>
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Volleyball Role:
            </label>
            <select
              value={filters.volleyballRole}
              onChange={(e) => setFilters({ ...filters, volleyballRole: e.target.value })}
              style={selectStyle}
            >
              <option value="all">All</option>
              <option value="coach">Coach</option>
              <option value="player">Player</option>
              <option value="parent">Parent</option>
              <option value="other">Other</option>
            </select>
          </div>

          <div>
            <label style={{ display: "block", fontSize: 12, marginBottom: 4 }}>
              Search Email:
            </label>
            <input
              type="text"
              placeholder="Enter email..."
              value={filters.searchEmail}
              onChange={(e) => setFilters({ ...filters, searchEmail: e.target.value })}
              style={inputStyle}
            />
          </div>
        </div>

        <div style={{ marginTop: 10 }}>
          <strong>
            Filtered: {sortedUsers.length} / {users.length}
          </strong>
        </div>
      </div>

      {/* Action Buttons */}
      <div style={{ marginBottom: 20, display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button
          onClick={() => setShowEmailSection(!showEmailSection)}
          style={{ ...primaryBtn("#111"), ...(isMobile ? { flex: "1 1 100%" } : {}) }}
        >
          {showEmailSection ? "Hide Email Section" : "Send Email to Selected"}
        </button>
        <button
          onClick={() => setShowNotifSection(!showNotifSection)}
          style={{ ...primaryBtn("#6B7280"), ...(isMobile ? { flex: "1 1 100%" } : {}) }}
        >
          {showNotifSection ? "Hide Notification Section" : "Send Notification to Selected"}
        </button>
        <button
          onClick={() => setShowPushSection(!showPushSection)}
          style={{ ...primaryBtn("#7C3AED"), ...(isMobile ? { flex: "1 1 100%" } : {}) }}
        >
          {showPushSection ? "Hide Push Section" : "📣 Send Push Notification"}
        </button>
      </div>

      {/* Email Section */}
      {showEmailSection && (
        <div
          style={{
            marginBottom: 30,
            padding: 20,
            backgroundColor: "#f9f9f9",
            borderRadius: 8,
          }}
        >
          <h3>Send Bulk Email</h3>
          <p>
            Selected: {selectedUsers.size} users
            {respectConsent && (
              <span style={{ color: "#d97706" }}> (only those who consented)</span>
            )}
          </p>

          <label style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
            <input
              type="checkbox"
              checked={respectConsent}
              onChange={(e) => setRespectConsent(e.target.checked)}
              style={{ marginRight: 8 }}
            />
            Only send to users who gave consent
          </label>

          <div style={{ marginBottom: 10 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Subject:
            </label>
            <input
              type="text"
              value={emailSubject}
              onChange={(e) => setEmailSubject(e.target.value)}
              style={{ ...inputStyle, width: "100%" }}
              placeholder="Email subject"
            />
          </div>

          <div style={{ marginBottom: 10 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Body (HTML):
            </label>

            <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
              <button
                onClick={() => setShowPreview(false)}
                style={{
                  ...primaryBtn(showPreview ? "#9CA3AF" : "#111"),
                  fontSize: 12,
                  padding: "6px 12px",
                }}
              >
                Edit HTML
              </button>
              <button
                onClick={() => setShowPreview(true)}
                style={{
                  ...primaryBtn(!showPreview ? "#9CA3AF" : "#111"),
                  fontSize: 12,
                  padding: "6px 12px",
                }}
              >
                Preview
              </button>
            </div>

            {!showPreview && (
              <textarea
                value={emailBody}
                onChange={(e) => setEmailBody(e.target.value)}
                rows={12}
                style={{
                  width: "100%",
                  padding: 10,
                  fontSize: 14,
                  border: "1px solid #ccc",
                  borderRadius: 5,
                  fontFamily: "monospace",
                }}
                placeholder="Enter HTML content here..."
              />
            )}

            {showPreview && renderEmailPreview()}
          </div>

          {!showPreview && (
            <>
              <div style={{ marginBottom: 10 }}>
                <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                  Accent Color:
                </label>
                <input
                  type="color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                  style={{ width: 60, height: 40, border: "none", cursor: "pointer" }}
                />
                <span style={{ marginLeft: 10, fontSize: 14, color: "#666" }}>
                  {accentColor}
                </span>
              </div>

              <div style={{ display: "flex", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
                <button onClick={insertHeading} style={primaryBtn("#111")}>
                  + Heading
                </button>
                <button onClick={insertParagraph} style={primaryBtn("#111")}>
                  + Paragraph
                </button>
                <button onClick={insertButton} style={primaryBtn("#111")}>
                  + Button
                </button>
                <button onClick={insertDivider} style={primaryBtn("#6B7280")}>
                  + Divider
                </button>
                <button onClick={openImageModal} style={primaryBtn("#059669")}>
                  + Image
                </button>
              </div>
            </>
          )}

          <div style={{ marginTop: 14 }}>
            <button
              onClick={handleSendEmails}
              disabled={sendingEmail}
              style={sendingEmail ? disabledBtn : primaryBtn("#DC2626")}
            >
              {sendingEmail
                ? `Sending... ${emailProgress.sent}/${emailProgress.total}`
                : "Send Email"}
            </button>
          </div>

          {/* Schedule for later: the server sends it at that time, even with this page closed */}
          <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid #e5e7eb" }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 6 }}>
              Or schedule it for later:
            </label>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <input
                type="datetime-local"
                value={scheduleAt}
                onChange={(e) => setScheduleAt(e.target.value)}
                style={{ ...inputStyle, width: isMobile ? "100%" : 240 }}
              />
              <button
                onClick={handleScheduleEmail}
                disabled={scheduling || !scheduleAt}
                style={{ ...(scheduling || !scheduleAt ? disabledBtn : primaryBtn("#2563EB")), ...(isMobile ? { flex: "1 1 100%" } : {}) }}
              >
                {scheduling ? "Scheduling…" : "Schedule Email"}
              </button>
            </div>
            <div style={{ fontSize: 12, color: "#666", marginTop: 6 }}>
              Time is in your time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}). Sends to the users selected now;
              anyone who turns off emails before then is skipped.
            </div>
          </div>

          {/* Scheduled and recently sent */}
          {(scheduledEmails.upcoming.length > 0 || scheduledEmails.recent.length > 0) && (
            <div style={{ marginTop: 18 }}>
              <h4 style={{ margin: "0 0 8px" }}>Scheduled emails</h4>
              {scheduledEmails.upcoming.length === 0 && (
                <div style={{ fontSize: 13, color: "#666", marginBottom: 8 }}>Nothing scheduled.</div>
              )}
              {scheduledEmails.upcoming.map((e) => (
                <div key={e._id} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "8px 10px", marginBottom: 6, background: "#fff", border: "1px solid #ddd", borderRadius: 8 }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontWeight: 700, overflowWrap: "anywhere" }}>{e.subject}</div>
                    <div style={{ fontSize: 12, color: "#555" }}>
                      {e.status === "sending" ? `Sending now… ${e.sentCount || 0} sent` : `🕒 ${dayjs(e.sendAt).format("ddd MMM D, h:mm A")}`}
                      {" · "}{e.recipientCount} recipient{e.recipientCount === 1 ? "" : "s"}
                      {e.respectConsent ? " · consent checked" : ""}
                    </div>
                  </div>
                  {e.status === "scheduled" && (
                    <button onClick={() => cancelScheduledEmail(e._id, e.subject)} style={{ ...primaryBtn("#6B7280"), fontSize: 12, padding: "6px 12px" }}>
                      Cancel
                    </button>
                  )}
                </div>
              ))}
              {scheduledEmails.recent.length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary style={{ cursor: "pointer", fontSize: 13, color: "#555" }}>Recently sent or canceled ({scheduledEmails.recent.length})</summary>
                  {scheduledEmails.recent.map((e) => (
                    <div key={e._id} style={{ fontSize: 12, color: "#444", padding: "6px 0", borderBottom: "1px solid #eee" }}>
                      <strong>{e.status === "sent" ? "✅ Sent" : e.status === "canceled" ? "⏹ Canceled" : "⚠️ Failed"}</strong>
                      {" · "}<span style={{ overflowWrap: "anywhere" }}>{e.subject}</span>
                      {" · "}{dayjs(e.sentAt || e.sendAt).format("MMM D, h:mm A")}
                      {e.status !== "canceled" && ` · ${e.sentCount || 0} sent, ${e.skippedCount || 0} skipped, ${e.failedCount || 0} failed`}
                      {e.error && <div style={{ color: "#b91c1c" }}>{e.error}</div>}
                    </div>
                  ))}
                </details>
              )}
              <button onClick={loadScheduledEmails} style={{ marginTop: 8, background: "none", border: "none", padding: 0, color: "#2563EB", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>
                Refresh list
              </button>
            </div>
          )}
        </div>
      )}

      {/* Notification Section */}
      {showNotifSection && (
        <div
          style={{
            marginBottom: 30,
            padding: 20,
            backgroundColor: "#f0f9ff",
            borderRadius: 8,
          }}
        >
          <h3>Send Bulk Notification</h3>
          <p>
            Selected: {selectedUsers.size} users
            {notifOnlyNoEmailConsent && (
              <span style={{ color: "#d97706" }}>
                {" "}
                (only those who did NOT consent to emails)
              </span>
            )}
          </p>

          <label style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
            <input
              type="checkbox"
              checked={notifOnlyNoEmailConsent}
              onChange={(e) => setNotifOnlyNoEmailConsent(e.target.checked)}
              style={{ marginRight: 8 }}
            />
            Only send to users who did NOT consent to emails
          </label>

          <div style={{ marginBottom: 10 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Title:
            </label>
            <input
              type="text"
              value={notifTitle}
              onChange={(e) => setNotifTitle(e.target.value)}
              style={{ ...inputStyle, width: "100%" }}
              placeholder="Notification title"
            />
          </div>

          <div style={{ marginBottom: 10 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Body:
            </label>
            <textarea
              value={notifBody}
              onChange={(e) => setNotifBody(e.target.value)}
              rows={4}
              style={{ ...inputStyle, width: "100%" }}
              placeholder="Notification body"
            />
          </div>

          <div style={{ marginBottom: 10, display: "flex", gap: 20, flexWrap: "wrap" }}>
            <div>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                Severity:
              </label>
              <select
                value={notifSeverity}
                onChange={(e) => setNotifSeverity(e.target.value)}
                style={selectStyle}
              >
                <option value="info">Info</option>
                <option value="success">Success</option>
                <option value="warning">Warning</option>
                <option value="error">Error</option>
              </select>
            </div>

            <div>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                Expire in (days):
              </label>
              <input
                type="number"
                value={notifExpireDays}
                onChange={(e) => setNotifExpireDays(Number(e.target.value))}
                style={{ ...inputStyle, width: 100 }}
                min="1"
                max="365"
              />
            </div>
          </div>

          <button
            onClick={handleSendNotification}
            disabled={sendingNotif}
            style={sendingNotif ? disabledBtn : primaryBtn("#0284C7")}
          >
            {sendingNotif ? "Sending..." : "Send Notification"}
          </button>
        </div>
      )}

      {/* Push Announcement Section */}
      {showPushSection && (
        <div
          style={{
            marginBottom: 30,
            padding: 20,
            backgroundColor: "#f5f3ff",
            borderRadius: 8,
          }}
        >
          <h3>📣 Push Notification</h3>
          {pushStats && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, margin: "0 0 12px" }}>
              {pushStats.error ? (
                <span style={{ fontSize: 13, color: "#b91c1c" }}>Couldn't load opt-in numbers (server needs the 4.8 /api/push/stats route).</span>
              ) : (
                [
                  ["People with notifications on", pushStats.users],
                  ["iPhone devices", pushStats.devices?.ios],
                  ["Android devices", pushStats.devices?.android],
                  ["New devices, last 7 days", pushStats.newDevices7d],
                  ["Match summaries on", pushStats.prefs?.matchSummaries],
                  ["Daily game reminder on", pushStats.prefs?.dailyGame],
                  ["News & tips on", pushStats.prefs?.news],
                ].map(([label, n]) => (
                  <div key={label} style={{ background: "#fff", border: "1px solid #ddd", borderRadius: 8, padding: "8px 12px", minWidth: 120 }}>
                    <div style={{ fontSize: 20, fontWeight: 800 }}>{n ?? 0}</div>
                    <div style={{ fontSize: 12, color: "#555" }}>{label}</div>
                  </div>
                ))
              )}
            </div>
          )}
          <p style={{ fontSize: 13, color: "#555", marginTop: 0 }}>
            Goes to phones. Only users who turned on <b>News &amp; tips</b> in the app (and have
            notifications on) receive it.
          </p>

          <div style={{ marginBottom: 10 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Audience:
            </label>
            <select value={pushAudience} onChange={editPush(setPushAudience)} style={selectStyle}>
              <option value="all">Everyone who opted in</option>
              <option value="premium">Premium only</option>
              <option value="free">Free only</option>
              <option value="selected">Selected users ({selectedUsers.size})</option>
            </select>
          </div>

          <div style={{ marginBottom: 10 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Title ({pushTitle.length}/80):
            </label>
            <input
              type="text"
              value={pushTitle}
              onChange={editPush(setPushTitle)}
              maxLength={80}
              style={{ ...inputStyle, width: "100%" }}
              placeholder="e.g. New: Rally Insights 🏐"
            />
          </div>

          <div style={{ marginBottom: 10 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Message ({pushBody.length}/300):
            </label>
            <textarea
              value={pushBody}
              onChange={editPush(setPushBody)}
              maxLength={300}
              rows={3}
              style={{ ...inputStyle, width: "100%" }}
              placeholder="Keep it short; phones show about two lines."
            />
          </div>

          <div style={{ marginBottom: 14 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Opens (in-app path):
            </label>
            <input
              type="text"
              value={pushUrl}
              onChange={editPush(setPushUrl)}
              style={{ ...inputStyle, width: 260 }}
              placeholder="/"
            />
          </div>

          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button
              onClick={handlePushPreview}
              disabled={pushBusy}
              style={pushBusy ? disabledBtn : primaryBtn("#6B7280")}
            >
              {pushBusy && pushPreview === null ? "Checking..." : "1. Check recipients"}
            </button>
            <button
              onClick={handleSendPush}
              disabled={pushBusy || !pushPreview}
              style={pushBusy || !pushPreview ? disabledBtn : primaryBtn("#7C3AED")}
            >
              {pushBusy && pushPreview !== null ? "Sending..." : "2. Send push"}
            </button>
            {pushPreview !== null && (
              <span style={{ fontWeight: "bold", color: pushPreview ? "#5B21B6" : "#B45309" }}>
                {pushPreview
                  ? `Will reach ${pushPreview} user(s) (${pushAudienceLabel[pushAudience]})`
                  : "Nobody in this audience has opted in yet"}
              </span>
            )}
          </div>
        </div>
      )}
      </>)}

      {/* Image Modal */}
      {showImageModal && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
          }}
          onClick={() => setShowImageModal(false)}
        >
          <div
            style={{
              backgroundColor: "#fff",
              padding: 30,
              borderRadius: 10,
              width: "90%",
              maxWidth: 500,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ marginTop: 0 }}>Insert Image</h3>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                Image URL:
              </label>
              <input
                type="text"
                value={imageUrlDraft}
                onChange={(e) => setImageUrlDraft(e.target.value)}
                style={{ ...inputStyle, width: "100%" }}
                placeholder="https://example.com/image.jpg"
              />
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                Alt Text (optional):
              </label>
              <input
                type="text"
                value={imageAltDraft}
                onChange={(e) => setImageAltDraft(e.target.value)}
                style={{ ...inputStyle, width: "100%" }}
                placeholder="Describe the image"
              />
            </div>

            {imageUrlDraft.trim() && (
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: "block", fontWeight: "bold", marginBottom: 8 }}>
                  Preview:
                </label>
                <img
                  src={imageUrlDraft}
                  alt="Preview"
                  style={{
                    maxWidth: "100%",
                    height: "auto",
                    borderRadius: 8,
                    border: "1px solid #ccc",
                  }}
                  onError={(e) => {
                    e.target.style.display = "none";
                  }}
                />
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                Link URL (optional):
              </label>
              <input
                type="text"
                value={imageLinkDraft}
                onChange={(e) => setImageLinkDraft(e.target.value)}
                style={{ ...inputStyle, width: "100%" }}
                placeholder="https://example.com/destination"
              />
            </div>

            <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
              <button
                onClick={insertImageFromModal}
                disabled={!String(imageUrlDraft || "").trim()}
                style={
                  !String(imageUrlDraft || "").trim()
                    ? disabledBtn
                    : primaryBtn("#111")
                }
              >
                Insert Image
              </button>

              <button
                onClick={() => {
                  setImageUrlDraft("");
                  setImageAltDraft("");
                  setImageLinkDraft("");
                }}
                style={primaryBtn("#6B7280")}
              >
                Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === "users" && (<>
      {/* Pagination controls — top */}
      {(() => {
        const total = sortedUsers.length;
        const totalPages = pageSize === "all" ? 1 : Math.ceil(total / pageSize);
        const pagedUsers = pageSize === "all" ? sortedUsers : sortedUsers.slice((currentPage - 1) * pageSize, currentPage * pageSize);
        const pageSizes = [25, 50, 100, "all"];
        return (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
              <span style={{ fontSize: 13, color: "#555" }}>
                {pageSize === "all"
                  ? `Showing all ${total} users`
                  : `Page ${currentPage} of ${totalPages} (${total} total)`}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
                <label style={{ fontSize: 12, color: "#555" }}>Per page:</label>
                <select
                  value={pageSize}
                  onChange={e => { setPageSize(e.target.value === "all" ? "all" : Number(e.target.value)); setCurrentPage(1); }}
                  style={{ padding: "4px 8px", borderRadius: 4, border: "1px solid #ccc", fontSize: 13 }}
                >
                  {pageSizes.map(s => <option key={s} value={s}>{s === "all" ? "View All" : s}</option>)}
                </select>
                {pageSize !== "all" && (
                  <>
                    <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #ccc", cursor: currentPage === 1 ? "not-allowed" : "pointer", background: "#fff" }}>‹</button>
                    <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #ccc", cursor: currentPage === totalPages ? "not-allowed" : "pointer", background: "#fff" }}>›</button>
                  </>
                )}
              </div>
            </div>

            {/* Users on a phone: one card per user, with a sort menu in place of the column headers */}
            {isMobile && renderUserCards(pagedUsers)}

            {/* User Table */}
            {!isMobile && (<div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch", marginBottom: 10 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 800 }}>
              <thead>
                <tr style={{ backgroundColor: "#f5f5f5" }}>
                  <th style={{ border: "1px solid #ccc", padding: 8, width: 44 }}>
                    <input type="checkbox" checked={selectedUsers.size === sortedUsers.length && sortedUsers.length > 0} onChange={handleSelectAll} />
                  </th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("isOnline")}>Status</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("subscriptionStatus")}>Plan</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("email")}>Email</th>
                  <th style={{ border: "1px solid #ccc", padding: 8 }}>Role</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("consentToEmails")} title="Email consent">📧</th>
                  <th style={{ border: "1px solid #ccc", padding: 8 }}>Platform</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("lastSeen")}>Last Seen {sortKey === "lastSeen" && (sortDirection === "desc" ? "↓" : "↑")}</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("subscription.current_period_end")}>Sub End</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("createdAt")}>Registered</th>
                  <th style={{ border: "1px solid #ccc", padding: 8 }}>Teams</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("matchesCount")}>Matches</th>
                  <th style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }} onClick={() => handleSort("videoUse")}>Video {sortKey === "videoUse" && (sortDirection === "desc" ? "↓" : "↑")}</th>
                </tr>
              </thead>
              <tbody>
                {pagedUsers.map((u) => {
                  const roleKey = normalizeRole(u.volleyballRole);
                  const rm = roleMeta[roleKey] || roleMeta.other;
                  return (
                    <tr key={u._id} style={{ backgroundColor: selectedUsers.has(u._id) ? "#e3f2fd" : u.isOnline ? "#f0fff4" : rm.rowBg }}>
                      <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}><input type="checkbox" checked={selectedUsers.has(u._id)} onChange={() => handleSelectUser(u._id)} /></td>
                      <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>{getOnlineStatus(u)}</td>
                      <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>{getSubscriptionIcon(u)}</td>
                      <td style={{ border: "1px solid #ccc", padding: 8 }}>{u.email}</td>
                      <td style={{ border: "1px solid #ccc", padding: 8 }}>
                        <span title={`volleyballRole: ${u.volleyballRole || "other"}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "4px 10px", borderRadius: 999, background: "#fff", border: "1px solid rgba(0,0,0,0.08)", fontSize: 12, fontWeight: 800, color: "#111" }}>
                          <span style={{ width: 8, height: 8, borderRadius: 99, background: rm.dot }} />
                          {rm.label}
                        </span>
                      </td>
                      <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center", backgroundColor: u.consentToEmails ? "#e8f5e9" : "#ffebee" }}>
                        <span title={u.consentToEmails ? "Opted in" : "Not opted in"}>{u.consentToEmails ? "✅" : "❌"}</span>
                      </td>
                      <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>
                        {(u.recentPlatforms || []).length === 0 ? (
                          <span style={{ color: "#ccc", fontSize: 12 }}>—</span>
                        ) : (
                          <div style={{ display: "flex", gap: 3, justifyContent: "center", flexWrap: "wrap" }}>
                            {(u.recentPlatforms || []).map((p, i) => (
                              <span key={i} title={p} style={{
                                fontSize: 11, padding: "2px 6px", borderRadius: 99,
                                background: p === "ios" ? "#E3F2FD" : p === "android" ? "#E8F5E9" : "#F3F4F6",
                                border: `1px solid ${p === "ios" ? "#90CAF9" : p === "android" ? "#A5D6A7" : "#D1D5DB"}`,
                                color: p === "ios" ? "#1565C0" : p === "android" ? "#2E7D32" : "#374151",
                                fontWeight: 600,
                              }}>
                                {p === "ios" ? "🍎" : p === "android" ? "🤖" : "🌐"}
                              </span>
                            ))}
                          </div>
                        )}
                        {u.appVersion && <div style={{ marginTop: 4 }}><AppVersionTag u={u} /></div>}
                        <div style={{ marginTop: 4 }}><SignInTag u={u} /></div>
                      </td>
                      <td style={{ border: "1px solid #ccc", padding: 8 }}>{formatLastSeen(u.lastSeen)}</td>
                      <td style={{ border: "1px solid #ccc", padding: 8 }}>{getSubscriptionEndDate(u)}</td>
                      <td style={{ border: "1px solid #ccc", padding: 8 }}>{u.createdAt ? dayjs(u.createdAt).format("YYYY-MM-DD") : "-"}</td>
                      <td style={{ border: "1px solid #ccc", padding: 8 }}>
                        {(() => {
                          const arr = normalizeTeams(u.teams);
                          if (arr.length === 0) return "-";
                          return (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <div style={{ fontWeight: 800, fontSize: 12, color: "#111" }}>{arr.length} team{arr.length > 1 ? "s" : ""}</div>
                              {arr.slice(0, 6).map((t, idx) => <div key={idx} style={{ fontSize: 12, color: "#333" }}>{t}</div>)}
                              {arr.length > 6 && <div style={{ fontSize: 12, color: "#666" }}>+ {arr.length - 6} more…</div>}
                            </div>
                          );
                        })()}
                      </td>
                      <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>{u.matchesCount || 0}</td>
                      <td style={{ border: "1px solid #ccc", padding: 8 }}>
                        {videoUseTotal(u) === 0 ? (
                          <span style={{ color: "#ccc", fontSize: 12 }}>—</span>
                        ) : (
                          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                            {VIDEO_FEATURES.filter((f) => featureCount(u, f.key) > 0).map((f) => {
                              const fu = u.featureUsage[f.key];
                              const tip = `${f.label}: ${fu.count} time${fu.count === 1 ? "" : "s"}, last ${dayjs(fu.lastUsed).format("YYYY-MM-DD")}`
                                + (f.key === "stream" && fu.totalMs ? `, ${formatHours(fu.totalMs)} total` : "");
                              return (
                                <span key={f.key} title={tip} style={{
                                  fontSize: 11, padding: "2px 7px", borderRadius: 99, fontWeight: 700, whiteSpace: "nowrap",
                                  background: f.bg, border: `1px solid ${f.border}`, color: f.color,
                                }}>
                                  {f.icon} {fu.count}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>)}

            {/* Pagination controls — bottom */}
            {pageSize !== "all" && totalPages > 1 && (
              <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 8, marginBottom: 30, flexWrap: "wrap" }}>
                <button onClick={() => setCurrentPage(1)} disabled={currentPage === 1} style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #ccc", cursor: currentPage === 1 ? "not-allowed" : "pointer", background: "#fff" }}>«</button>
                <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #ccc", cursor: currentPage === 1 ? "not-allowed" : "pointer", background: "#fff" }}>‹</button>
                <span style={{ fontSize: 13, color: "#555", padding: "4px 8px" }}>{currentPage} / {totalPages}</span>
                <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #ccc", cursor: currentPage === totalPages ? "not-allowed" : "pointer", background: "#fff" }}>›</button>
                <button onClick={() => setCurrentPage(totalPages)} disabled={currentPage === totalPages} style={{ padding: "4px 10px", borderRadius: 4, border: "1px solid #ccc", cursor: currentPage === totalPages ? "not-allowed" : "pointer", background: "#fff" }}>»</button>
              </div>
            )}
          </>
        );
      })()}

      {false && <table style={{ display: "none" }}>
        <thead>
          <tr style={{ backgroundColor: "#f5f5f5" }}>
            <th style={{ border: "1px solid #ccc", padding: 8, width: 44 }}>
              <input
                type="checkbox"
                checked={selectedUsers.size === sortedUsers.length && sortedUsers.length > 0}
                onChange={handleSelectAll}
              />
            </th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("isOnline")}
            >
              Status
            </th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("subscriptionStatus")}
            >
              Plan
            </th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("email")}
            >
              Email
            </th>
            <th style={{ border: "1px solid #ccc", padding: 8 }}>Role</th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("consentToEmails")}
              title="Email consent"
            >
              📧
            </th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("lastSeen")}
            >
              Last Seen {sortKey === "lastSeen" && (sortDirection === "desc" ? "↓" : "↑")}
            </th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("subscription.current_period_end")}
            >
              Subscription End
            </th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("createdAt")}
            >
              Registered
            </th>
            <th style={{ border: "1px solid #ccc", padding: 8 }}>Teams</th>
            <th
              style={{ border: "1px solid #ccc", padding: 8, cursor: "pointer" }}
              onClick={() => handleSort("matchesCount")}
            >
              Matches
            </th>
          </tr>
        </thead>

        <tbody>
          {sortedUsers.map((u) => {
            const roleKey = normalizeRole(u.volleyballRole);
            const rm = roleMeta[roleKey] || roleMeta.other;

            return (
              <tr
                key={u._id}
                style={{
                  backgroundColor: selectedUsers.has(u._id)
                    ? "#e3f2fd"
                    : u.isOnline
                    ? "#f0fff4"
                    : rm.rowBg,
                }}
              >
                <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>
                  <input
                    type="checkbox"
                    checked={selectedUsers.has(u._id)}
                    onChange={() => handleSelectUser(u._id)}
                  />
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>
                  {getOnlineStatus(u)}
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>
                  {getSubscriptionIcon(u)}
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8 }}>{u.email}</td>

                <td style={{ border: "1px solid #ccc", padding: 8 }}>
                  <span
                    title={`volleyballRole: ${u.volleyballRole || "other"}`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "4px 10px",
                      borderRadius: 999,
                      background: "#fff",
                      border: "1px solid rgba(0,0,0,0.08)",
                      fontSize: 12,
                      fontWeight: 800,
                      color: "#111",
                    }}
                  >
                    <span
                      style={{ width: 8, height: 8, borderRadius: 99, background: rm.dot }}
                    />
                    {rm.label}
                  </span>
                </td>

                <td
                  style={{
                    border: "1px solid #ccc",
                    padding: 8,
                    textAlign: "center",
                    backgroundColor: u.consentToEmails ? "#e8f5e9" : "#ffebee",
                  }}
                >
                  <span title={u.consentToEmails ? "Opted in" : "Not opted in"}>
                    {u.consentToEmails ? "✅" : "❌"}
                  </span>
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8 }}>
                  {formatLastSeen(u.lastSeen)}
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8 }}>
                  {getSubscriptionEndDate(u)}
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8 }}>
                  {u.createdAt ? dayjs(u.createdAt).format("YYYY-MM-DD") : "-"}
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8 }}>
                  {(() => {
                    const arr = normalizeTeams(u.teams);
                    if (arr.length === 0) return "-";
                    return (
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <div style={{ fontWeight: 800, fontSize: 12, color: "#111" }}>
                          {arr.length} team{arr.length > 1 ? "s" : ""}
                        </div>
                        {arr.slice(0, 6).map((t, idx) => (
                          <div key={idx} style={{ fontSize: 12, color: "#333" }}>
                            {t}
                          </div>
                        ))}
                        {arr.length > 6 && (
                          <div style={{ fontSize: 12, color: "#666" }}>
                            + {arr.length - 6} more…
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </td>

                <td style={{ border: "1px solid #ccc", padding: 8, textAlign: "center" }}>
                  {u.matchesCount || 0}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>}
      </>)}

      {tab === "overview" && (<>
      {/* Charts */}
      <h3>Registrations by Date</h3>
      <ResponsiveContainer width="100%" height={280}>
        <LineChart data={getRegistrationsByDay(users)}>
          <XAxis dataKey="date" />
          <YAxis />
          <Tooltip />
          <Line type="monotone" dataKey="count" strokeWidth={2} dot={{ r: 3 }} />
        </LineChart>
      </ResponsiveContainer>

      <h3 style={{ marginTop: 20 }}>Registrations by Weekday</h3>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={getRegistrationsByWeekday(users)}>
          <XAxis dataKey="day" />
          <YAxis />
          <Tooltip />
          <Bar dataKey="count" />
        </BarChart>
      </ResponsiveContainer>

      <h3 style={{ marginTop: 20 }}>Subscription Status Breakdown</h3>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart
          data={[
            { status: "Subscribers", count: stats.subscribers },
            { status: "Former", count: stats.formerSubscribers },
            { status: "Free", count: stats.freeUsers },
          ]}
        >
          <XAxis dataKey="status" />
          <YAxis />
          <Tooltip />
          <Bar dataKey="count" />
        </BarChart>
      </ResponsiveContainer>
      </>)}
    </div>
  );
};

// How the user signs in: 🔑 password, 🍎 Apple, G Google, f Facebook. A ⚠️ on Apple means
// no revoke token was saved (the Apple key wasn't working when they signed in), so deleting the
// account can't revoke Apple access.
function SignInTag({ u }) {
  const si = u.signIn;
  if (!si) return null;
  const parts = [];
  if (si.password) parts.push(['🔑', 'Password']);
  if (si.apple) parts.push([si.appleRevocable ? '🍎' : '🍎⚠️', si.appleRevocable ? 'Sign in with Apple' : 'Sign in with Apple (no revoke token saved)']);
  if (si.google) parts.push(['G', 'Sign in with Google']);
  if (si.facebook) parts.push(['f', 'Sign in with Facebook']);
  if (!parts.length) return null;
  return (
    <span title={parts.map((p) => p[1]).join(', ')} style={{ fontSize: 11, padding: '2px 6px', borderRadius: 99, background: '#F3F4F6', border: '1px solid #D1D5DB', color: '#111', fontWeight: 700, whiteSpace: 'nowrap' }}>
      {parts.map((p) => p[0]).join(' ')}
    </span>
  );
}

// App version the user last opened, e.g. "🍎 4.8.7"; hover for when.
function AppVersionTag({ u }) {
  const icon = u.appPlatform === "ios" ? "🍎" : u.appPlatform === "android" ? "🤖" : u.appPlatform === "web" ? "🌐" : "";
  const seen = u.appVersionSeenAt ? ` · opened ${dayjs(u.appVersionSeenAt).format("YYYY-MM-DD HH:mm")}` : "";
  return (
    <span title={`App version ${u.appVersion}${seen}`} style={{ fontSize: 11, padding: "2px 6px", borderRadius: 99, background: "#EEF2FF", border: "1px solid #C7D2FE", color: "#3730A3", fontWeight: 700, whiteSpace: "nowrap" }}>
      {icon} v{u.appVersion}
    </span>
  );
}

export default BetaAdminPage;