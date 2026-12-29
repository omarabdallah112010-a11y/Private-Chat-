(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);

  // The session has to survive the app being closed, so both tokens live in
  // localStorage. The access token is short lived; the refresh token is what
  // keeps the person signed in without typing a password again.
  const ACCESS_TOKEN_KEY = "pc_access_token";
  // The AI conversation used to live only in memory, so every reload started it
  // from zero and the assistant forgot what was just discussed.
  const AI_HISTORY_KEY = "pc_ai_history";
  const AI_HISTORY_LIMIT = 24;
  // The device token is kept on the device so signing out can unregister the
  // exact token the server holds, instead of leaving it pointing at this phone.
  const PUSH_TOKEN_KEY = "pc_push_token";
  const PENDING_CONVERSATION_KEY = "pc_pending_conversation";
  const REFRESH_TOKEN_KEY = "pc_refresh_token";
  const ACCESS_EXPIRY_KEY = "pc_access_expires";
  const REFRESH_MARGIN_MS = 2 * 60 * 1000;

  function readStored(key) {
    try { return localStorage.getItem(key) || ""; } catch { return ""; }
  }

  function writeStored(key, value) {
    try {
      if (value) localStorage.setItem(key, String(value));
      else localStorage.removeItem(key);
    } catch { /* storage can be full or blocked; the session then lasts this run */ }
  }

  // A session opened by an older build kept its token in sessionStorage. Move it
  // once so nobody is logged out by the update itself.
  function adoptLegacyToken() {
    try {
      const legacy = sessionStorage.getItem(ACCESS_TOKEN_KEY);
      if (!legacy) return;
      if (!localStorage.getItem(ACCESS_TOKEN_KEY)) localStorage.setItem(ACCESS_TOKEN_KEY, legacy);
      sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    } catch { /* nothing to migrate */ }
  }

  adoptLegacyToken();

  const state = {
    api: "https://private-chat-api.omar-abdallah112010.workers.dev",
    token: readStored(ACCESS_TOKEN_KEY),
    refreshToken: readStored(REFRESH_TOKEN_KEY),
    tokenExpiresAt: Number(readStored(ACCESS_EXPIRY_KEY)) || 0,
    refreshPromise: null,
    user: null,
    sessionLocked: false,
    // Kept in memory only while an account is being opened on a new device:
    // the restored key has to be wrapped with the account password, and the
    // person typed it a moment ago. It is never stored and is cleared as soon
    // as the key is in place.
    pendingPassword: "",
    // True when the account already has a backup on the server, which is what
    // makes a replace destructive and worth a password.
    hasKeyBackup: false,
    identityPrivateKey: null,
    identityPublicJwk: null,
    conversations: [],
    aiHistory: [],
    aiPending: false,
    // A failed AI reply is shown next to the conversation, never inside it.
    aiError: "",
    aiErrorCode: "",
    adminAiHistory: [],
    adminWorkspace: { users: [], conversations: [], messages: [], reports: [], audit: [], usersOffset: 0, conversationsOffset: 0, usersHasMore: false, conversationsHasMore: false, currentConversationComplete: false },
    conversationView: "chats",
    localProfile: { displayName: "", bio: "", avatar: "", title: "" },
    active: null,
    statuses: { mine: [], contacts: [] },
    statusKeys: new Map(),
    statusMediaUrls: new Map(),
    statusView: null,
    statusDraft: null,
    replyToStatus: null,
    editing: null,
    readReceipts: true,
    calls: [],
    voiceAudio: null,
    messageIndex: new Map(),
    searchMatches: [],
    searchIndex: 0,
    conversationKey: null,
    // Last message of each chat, as the device last saw it. The server cannot
    // read messages, so the row's second line can only come from here.
    previews: new Map(),
    groupMembers: new Map(),
    statusTimer: null,
    adminRole: null,
    pollTimer: null,
    // Older pages: the cursor is the oldest message on screen, and a page shorter
    // than the limit means there is nothing above it.
    oldestLoaded: null,
    noOlderMessages: false,
    loadingOlder: false,
    pollTick: 0,
    pollBusy: false,
    lastMessagesSignature: null,
    replyTo: null,
    pendingMessage: null,
    mediaUrls: new Map(),
    mediaPayloads: new Map(),
    pushRegistered: false,
    pushToken: readStored(PUSH_TOKEN_KEY),
    listFilter: "all"
  };

  // "Unread" is worked out on the device: a conversation counts as unread when
  // its newest message is later than the last time it was opened here. Reading
  // it from the server would mean fetching messages, and that call marks them
  // read for the other side, which would break the read ticks it shows.
  const SEEN_STORAGE_KEY = "pc_seen_at";

  function readSeenMap() {
    try { return JSON.parse(localStorage.getItem(SEEN_STORAGE_KEY) || "{}") || {}; } catch { return {}; }
  }

  function seenAtFor(conversationId) {
    return readSeenMap()[conversationId] || "";
  }

  function markSeen(conversation) {
    if (!conversation?.lastMessageAt) return;
    try {
      const map = readSeenMap();
      map[conversation.id] = conversation.lastMessageAt;
      localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(map));
    } catch { /* a device with no storage simply shows no unread marks */ }
  }

  // The server sends a count; a device talking to an older server still gets a
  // dot from the local seen map, so nothing goes blank.
  function unreadCountFor(conversation) {
    const server = Number(conversation?.unreadCount);
    const hasServerCount = Number.isFinite(server);
    // Opened here and nothing newer since: the badge goes on the spot, without
    // waiting for the next refresh to agree.
    const seenAt = seenAtFor(conversation?.id || "");
    if (seenAt && conversation?.lastMessageAt && !(conversation.lastMessageAt > seenAt)) return 0;
    // A chat never opened on this device has no local stamp, and "no stamp" is
    // not the same as read: the server's count is the truth there.
    if (hasServerCount) return server > 0 ? server : 0;
    return hasUnread(conversation) ? 1 : 0;
  }

  function totalUnread() {
    return state.conversations.reduce((sum, item) => sum + unreadCountFor(item), 0);
  }

  // The launcher badge. Only the Android build has the plugin; a browser or a
  // phone without it simply has no badge, and nothing else changes.
  function updateAppBadge(total) {
    const badge = window.Capacitor?.Plugins?.Badge;
    if (!badge) return;
    const count = Math.max(0, Math.min(999, Number(total) || 0));
    const action = count > 0 && typeof badge.set === "function"
      ? badge.set({ count })
      : typeof badge.clear === "function" ? badge.clear() : null;
    if (action && typeof action.catch === "function") action.catch(() => {});
  }

  function renderUnreadTotal() {
    const total = totalUnread();
    const chip = $("#unread-total");
    if (chip) {
      chip.hidden = total < 1;
      chip.textContent = total > 99 ? "99+" : String(total);
      chip.setAttribute("aria-label", total + " رسالة غير مقروءة");
    }
    updateAppBadge(total);
  }

  function hasUnread(conversation) {
    if (!conversation?.lastMessageAt) return false;
    const seenAt = seenAtFor(conversation.id);
    return Boolean(seenAt) && conversation.lastMessageAt > seenAt;
  }

  function conversationFallbackText(item) {
    if (item.type === "group") return "مجموعة · " + item.memberCount + " أعضاء";
    if (item.type === "virtual-support" || item.type === "virtual-ai") return item.subtitle || "";
    return "محادثة فردية";
  }

  // --- the last line of a chat row -------------------------------------------
  // The device decrypts a page when it draws it, so it is the only place that can
  // know what a conversation's last message said. That one line is kept in the
  // same sealed cache the pages live in: cacheWrite() encrypts it, so what sits
  // in the database is ciphertext, and clearSessionCache() takes it away with
  // everything else on sign-out or when another account takes the device.
  function previewTextFor(message, text) {
    const attachments = message.attachments || [];
    if (attachments.length) {
      const kind = attachments[0].kind;
      if (kind === "image") return "📷 صورة";
      if (kind === "voice") return "🎤 رسالة صوتية";
      if (kind === "video") return "🎬 فيديو";
      return "📎 مرفق";
    }
    if (!text) return "";
    return text.length > 90 ? text.slice(0, 90) + "…" : text;
  }

  async function writeConversationPreview(conversationId, preview) {
    if (!conversationId || !preview?.text) return;
    const previous = state.previews.get(conversationId);
    state.previews.set(conversationId, preview);
    await cacheWrite("preview:" + conversationId, preview);
    if (previous?.text !== preview.text || previous?.at !== preview.at) renderConversations();
  }

  function conversationPreviewText(item) {
    const preview = state.previews.get(item.id);
    if (!preview?.text) return conversationFallbackText(item);
    return preview.senderId === state.user?.id ? "أنت: " + preview.text : preview.text;
  }

  async function hydrateConversationPreviews() {
    let changed = false;
    for (const conversation of state.conversations) {
      if (state.previews.has(conversation.id)) continue;
      const preview = await cacheRead("preview:" + conversation.id).catch(() => null);
      if (preview?.text) {
        state.previews.set(conversation.id, preview);
        changed = true;
      }
    }
    if (changed) renderConversations();
  }

  // The day a message belongs to, in the phone's own timezone: a message sent at
  // 23:30 belongs to that evening, whatever date it carries in UTC.
  function dayKeyOf(value) {
    const date = parseServerDate(value);
    if (!date || Number.isNaN(date.getTime())) return "";
    return date.getFullYear() + "-" + (date.getMonth() + 1) + "-" + date.getDate();
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }

  function daysAgo(value) {
    const date = parseServerDate(value);
    if (!date || Number.isNaN(date.getTime())) return null;
    return Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
  }

  // WhatsApp's shape: the time today, "أمس" yesterday, the weekday this week,
  // the date after that.
  function formatListTime(value) {
    if (!value) return "";
    const date = parseServerDate(value);
    if (!date || Number.isNaN(date.getTime())) return "";
    const days = daysAgo(value);
    if (days === 0) return date.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
    if (days === 1) return "أمس";
    if (days > 1 && days < 7) return date.toLocaleDateString("ar-EG", { weekday: "long" });
    return date.toLocaleDateString("ar-EG", { day: "2-digit", month: "2-digit", year: "numeric" });
  }

  function daySeparatorLabel(value) {
    const date = parseServerDate(value);
    if (!date || Number.isNaN(date.getTime())) return "";
    const days = daysAgo(value);
    if (days === 0) return "اليوم";
    if (days === 1) return "أمس";
    return date.toLocaleDateString("ar-EG", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  }

  function buildDaySeparator(value) {
    const separator = document.createElement("div");
    separator.className = "day-separator";
    separator.setAttribute("role", "separator");
    const label = document.createElement("span");
    label.textContent = daySeparatorLabel(value);
    separator.append(label);
    return separator;
  }

  // Media caps agreed with the product owner: 2 MB per item, images and files,
  // video refused. Photos are compressed on the device before they are encrypted.
  const MEDIA_MAX_BYTES = 2 * 1024 * 1024;
  // WhatsApp's behaviour, done on the device: a picked video is re-encoded down
  // to a size a phone can actually upload, instead of being refused outright.
  // The browser can only re-encode in real time through canvas + MediaRecorder,
  // so a one minute clip takes about a minute to prepare; the progress bar says
  // so rather than looking frozen.
  const VIDEO_MAX_BYTES = 10 * 1024 * 1024;
  const VIDEO_MAX_EDGE = 854;
  const VIDEO_FPS = 30;
  const VIDEO_MIN_BITRATE = 400000;
  const VIDEO_MAX_BITRATE = 2500000;
  const MEDIA_CHUNK_CHARS = 190000;
  const MEDIA_MAX_EDGE = 1600;
  let pendingRegistration = null;
  let adminArchiveContext = null;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const b64 = (bytes) => {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  };
  const unb64 = (value) => {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  };
  const encodeJson = (value) => b64(encoder.encode(JSON.stringify(value)));
  const decodeJson = (value) => JSON.parse(decoder.decode(unb64(value)));

  function parseServerDate(value) {
    // Stored timestamps are UTC without a zone: "YYYY-MM-DD HH:MM:SS" on older rows and
    // "YYYY-MM-DD HH:MM:SS.SSS" on newer ones. Both need the Z added before parsing.
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)) {
      return new Date(value.replace(" ", "T") + "Z");
    }
    return new Date(value);
  }

  function status(message, error = false) {
    const node = $("#app-status");
    node.textContent = message;
    node.style.background = error ? "#9d3030" : "#15363c";
    node.classList.add("visible");
    clearTimeout(state.statusTimer);
    state.statusTimer = setTimeout(() => node.classList.remove("visible"), 4200);
  }

  // Android blocks getUserMedia until RECORD_AUDIO is both declared and granted.
  // The native plugin in plugins/mic-permission opens this app's settings page;
  // in a browser there is nothing to open, so the message stays as it was.
  function canOpenAppSettings() {
    return !!(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.MicPermission
      && window.Capacitor.Plugins.MicPermission.openSettings);
  }

  async function openAppSettings() {
    if (!canOpenAppSettings()) return;
    try {
      await window.Capacitor.Plugins.MicPermission.openSettings();
    } catch {
      // Nothing else to offer; the written instructions above still stand.
    }
  }

  // Appends the shortcut to the toast that status() just filled, and keeps that
  // toast on screen long enough to tap.
  function offerMicrophoneSettings() {
    if (!canOpenAppSettings()) return;
    const node = $("#app-status");
    if (!node || node.querySelector(".status-action")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "status-action";
    button.textContent = "افتح إعدادات التطبيق";
    button.addEventListener("click", openAppSettings);
    node.append(button);
    clearTimeout(state.statusTimer);
    state.statusTimer = setTimeout(() => node.classList.remove("visible"), 9000);
  }

  function apiUrl(path) {
    if (!state.api) throw new Error("عنوان خادم Private Chat غير مضبوط في هذه النسخة.");
    return state.api.replace(/\/+$/, "") + path;
  }

  async function checkServiceReadiness() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
      const healthResponse = await fetch(apiUrl("/health"), {
        headers: { Accept: "application/json" },
        signal: controller.signal
      });
      const health = await healthResponse.json().catch(() => null);
      if (!healthResponse.ok || health?.service !== "Private Chat API" || health?.ok !== true) {
        status("خادم Private Chat API لم يُنشر بعد على العنوان المتصل به التطبيق. التسجيل والمحادثات لن يعملا حتى نشر الخادم الحقيقي.", true);
        return false;
      }

      const readyResponse = await fetch(apiUrl("/ready"), {
        headers: { Accept: "application/json" },
        signal: controller.signal
      });
      const readiness = await readyResponse.json().catch(() => null);
      if (!readyResponse.ok || readiness?.ok !== true) {
        const checks = readiness?.checks || {};
        const missing = [];
        if (!checks.databaseConfigured || !checks.databaseReachable) missing.push("قاعدة البيانات");
        if (!checks.authenticationConfigured) missing.push("إعداد المصادقة");
        status("الخادم منشور، لكن الإعدادات التالية غير جاهزة: " + (missing.join(" و") || "إعدادات الخادم") + ".", true);
        return false;
      }
      if (readiness.checks?.emailVerificationAvailable !== true) {
        status("الخادم جاهز، لكن إنشاء الحساب الجديد ينتظر تفعيل خدمة تأكيد البريد الإلكتروني.", true);
      }
      return true;
    } catch {
      status("تعذر الوصول إلى خادم Private Chat. تحقق من اتصال الإنترنت أو انتظر نشر الخادم.", true);
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  function storeSessionTokens(data) {
    if (data && data.accessToken) {
      state.token = data.accessToken;
      writeStored(ACCESS_TOKEN_KEY, data.accessToken);
      const seconds = Number(data.expiresIn) > 0 ? Number(data.expiresIn) : 43200;
      state.tokenExpiresAt = Date.now() + seconds * 1000;
      writeStored(ACCESS_EXPIRY_KEY, state.tokenExpiresAt);
    }
    if (data && data.refreshToken) {
      state.refreshToken = data.refreshToken;
      writeStored(REFRESH_TOKEN_KEY, data.refreshToken);
    }
  }

  function clearSessionTokens() {
    state.token = "";
    state.refreshToken = "";
    state.tokenExpiresAt = 0;
    writeStored(ACCESS_TOKEN_KEY, "");
    writeStored(REFRESH_TOKEN_KEY, "");
    writeStored(ACCESS_EXPIRY_KEY, "");
  }

  // One refresh at a time: several calls can notice the expiry together, and
  // they must not each rotate the refresh token out from under the others.
  function refreshSession() {
    if (!state.refreshToken) {
      return Promise.reject(new Error("انتهت الجلسة. سجّل الدخول من جديد."));
    }
    if (state.refreshPromise) return state.refreshPromise;
    const attempt = (refreshToken) => fetch(apiUrl("/v1/auth/refresh"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken })
    });
    const pending = (async () => {
      let presented = state.refreshToken;
      let response;
      try {
        response = await attempt(presented);
      } catch {
        throw new Error("تعذر الاتصال بالخادم. تأكد من الإنترنت وحاول مرة أخرى.");
      }
      if (response.status === 401) {
        // Another tab or an earlier reload may have rotated the token already.
        // If the stored one changed, that is the live one, not a dead session.
        const stored = readStored(REFRESH_TOKEN_KEY);
        if (stored && stored !== presented) {
          presented = stored;
          state.refreshToken = stored;
          try { response = await attempt(presented); }
          catch { throw new Error("تعذر الاتصال بالخادم. تأكد من الإنترنت وحاول مرة أخرى."); }
        }
      }
      if (!response.ok) {
        clearSessionTokens();
        throw new Error("انتهت الجلسة. سجّل الدخول من جديد.");
      }
      const data = await response.json().catch(() => ({}));
      if (!data.accessToken) {
        clearSessionTokens();
        throw new Error("انتهت الجلسة. سجّل الدخول من جديد.");
      }
      storeSessionTokens(data);
      return data.accessToken;
    })();
    state.refreshPromise = pending.finally(() => { state.refreshPromise = null; });
    return state.refreshPromise;
  }

  async function api(path, options = {}) {
    // Refresh shortly before the access token runs out instead of waiting for a
    // rejection the person would see as a broken app.
    if (!options.skipRefresh && state.refreshToken && state.tokenExpiresAt &&
        Date.now() > state.tokenExpiresAt - REFRESH_MARGIN_MS) {
      try { await refreshSession(); } catch { /* the retry below handles it */ }
    }
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (state.token) headers.Authorization = "Bearer " + state.token;
    let response;
    try {
      response = await fetch(apiUrl(path), { ...options, headers });
    } catch (error) {
      // The person gets a sentence they can act on; the technical name stays in
      // the console for whoever is debugging.
      console.debug("request failed", error);
      throw new Error("تعذر الاتصال بالخادم. تأكد من الإنترنت وحاول مرة أخرى.");
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && !options.retriedAfterRefresh && state.refreshToken) {
      try {
        await refreshSession();
        return api(path, { ...options, retriedAfterRefresh: true });
      } catch { /* the error below is the real answer */ }
    }
    if (!response.ok) {
      const messages = {
        AUTH_NOT_CONFIGURED: "الخادم لم يُجهّز سرّ تسجيل الدخول بعد.",
        DATABASE_NOT_CONFIGURED: "قاعدة البيانات غير مربوطة بالخادم.",
        UNAUTHORIZED: "انتهت الجلسة. سجّل الدخول من جديد.",
        INVALID_CREDENTIALS: "بيانات الدخول غير صحيحة.",
        USERNAME_UNAVAILABLE: "اسم المستخدم مستخدم بالفعل.",
        PASSWORD_REQUIREMENTS: "كلمة المرور يجب أن تكون 12 حرفًا على الأقل.",
        EMAIL_NOT_CONFIGURED: "إرسال البريد غير مُعدّ على الخادم بعد.",
        EMAIL_REQUIRED: "هذا الإصدار يتطلب إدخال البريد الإلكتروني لإنشاء حساب.",
        INVALID_EMAIL: "اكتب بريدًا إلكترونيًا صحيحًا.",
        INVALID_USERNAME: "اسم المستخدم يجب أن يكون من 3 إلى 24 حرفًا أو رقمًا.",
        REQUEST_FAILED: "فشل طلب التسجيل داخل الخادم. " + (data.diagnosticName || "") + ": " + (data.diagnosticMessage || "لا توجد تفاصيل إضافية") + " (رمز: " + (data.diagnosticId || "غير متاح") + ")",
        REGISTRATION_FAILED: "تعذر إنشاء الحساب. حاول مرة أخرى.",
        REGISTRATION_CHECK_FAILED: "فشل فحص بيانات التسجيل على الخادم. رمز التشخيص: " + (data.diagnosticId || "غير متاح"),
        EMAIL_DELIVERY_FAILED: "تعذر إرسال كود التحقق. حاول لاحقًا.",
        EMAIL_UNAVAILABLE: "هذا البريد مرتبط بحساب آخر.",
        USERNAME_UNAVAILABLE: "اسم المستخدم مستخدم بالفعل.",
        VERIFICATION_CODE_INVALID: "كود التحقق غير صحيح.",
        VERIFICATION_CODE_EXPIRED: "انتهت صلاحية الكود. اطلب كودًا جديدًا.",
        VERIFICATION_ATTEMPTS_EXCEEDED: "تم تجاوز عدد المحاولات. اطلب كودًا جديدًا.",
        USER_NOT_FOUND: "لم يتم العثور على الحساب.",
        ADMIN_NOT_CONFIGURED: "لم يتم إعداد حساب الإدارة على الخادم بعد؛ لا يمكن إرسال الرسائل قبل تفعيله.",
        ADMIN_KEY_NOT_READY: "حساب الإدارة لم يفتح التطبيق بعد لإعداد مفتاحه. يجب على المدير تسجيل الدخول مرة واحدة أولًا.",
        IDENTITY_KEY_NOT_SET: "الحساب لم ينشئ مفتاح تشفير بعد.",
        IDENTITY_KEY_CONFLICT: "مفتاح هذا الحساب على الخادم مختلف عن مفتاح هذا الجهاز. أوقفنا المزامنة لحماية المحادثات.",
        GROUP_KEY_NOT_AVAILABLE: "مفتاح تشفير المجموعة غير متاح لهذا الحساب.",
        GROUP_KEY_PERMISSION_DENIED: "ليس لديك صلاحية توزيع مفتاح هذه المجموعة.",
        GROUP_MEMBER_NOT_FOUND: "أحد أعضاء المجموعة غير موجود أو ليس عضوًا فيها.",
        GROUP_MEMBER_KEY_NOT_SET: "أحد الأعضاء لم يفتح التطبيق بعد لإعداد مفتاح التشفير الخاص به.",
        INVALID_GROUP_DATA: "بيانات المجموعة غير صحيحة.",
        INVALID_PRIVATE_ID: "معرّف Private ID غير صحيح.",
        PRIVATE_ID_POOL_EXHAUSTED: "تعذر تجهيز معرّف جديد للحساب. تواصل مع الإدارة.",
        PRIVATE_ID_REGISTRY_MISSING: "خدمة المعرّفات تحتاج تحديثًا على الخادم قبل إنشاء حسابات جديدة.",
        MESSAGE_NOT_FOUND: "الرسالة غير موجودة أو تم حذفها.",
        NOT_MESSAGE_SENDER: "الحذف للجميع متاح لصاحب الرسالة فقط.",
        INVALID_DELETE_SCOPE: "نوع الحذف غير صحيح.",
        CANNOT_MESSAGE_SELF: "لا يمكنك بدء محادثة مع حسابك.",
        CANNOT_BLOCK_SELF: "لا يمكنك حظر حسابك.",
        PROTECTED_USER: "الحساب محمي: الحظر والإيقاف بيتنفذوا من صاحب الإدارة بس.",
        ADMIN_CANNOT_BE_BLOCKED: "لا يمكن حظر حساب الإدارة.",
        RATE_LIMITED: "طلبات كثيرة في وقت قصير. انتظر قليلًا ثم حاول مجددًا.",
        RATE_LIMIT_STORE_UNAVAILABLE: "خدمة حماية الخادم مشغولة مؤقتًا. حاول بعد قليل.",
        ALL_PROVIDERS_UNAVAILABLE: "مساعد Private Chat AI غير متاح حاليًا.",
        DIRECT_MESSAGE_BLOCKED: "لا يمكن بدء هذه المحادثة بسبب إعدادات الحظر.",
        BACKUP_NOT_FOUND: "مفيش نسخة احتياطية محفوظة لهذا الحساب.",
        INVALID_BACKUP_BLOB: "النسخة الاحتياطية غير صالحة. جرّب تعملها تاني.",
        IDENTITY_KEY_MISMATCH: "النسخة الاحتياطية دي لمفتاح غير المفتاح المسجّل على الحساب.",
        IDENTITY_KEY_RESET_BLOCKED_HISTORY_EXISTS: "الحساب فيه رسائل مشفّرة، والسيرفر مش بيسمح بتغيير المفتاح بعد كده.",
        PASSWORD_REQUIRED: "كلمة المرور غلط. اكتب كلمة مرور حسابك صح وجرب تاني.",
        DAILY_LIMIT_REACHED: "انتهى وقت استخدام Private Chat AI."
      };
      // A server code that has no Arabic wording yet must never reach the screen
      // as a bare English token like NOT_FOUND.
      const known = messages[data.error];
      const code = typeof data.error === "string" ? data.error : "";
      // The code travels on the error so a caller can react to the reason, not
      // only print it: the AI chat hides "retry" when the daily quota is gone.
      const failure = (text) => {
        const error = new Error(text);
        error.code = code;
        return error;
      };
      if (known) throw failure(known);
      if (/^[A-Z][A-Z0-9_]{2,}$/.test(code)) {
        throw failure("حصل خطأ غير متوقع (" + code + "). جرّب تاني، ولو اتكرر ابعت الرمز ده للدعم.");
      }
      throw failure(data.message || code || "حدث خطأ في الخادم (" + response.status + ").");
    }
    return data;
  }

  function openLocalDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("PrivateChatLocalVault", 6);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("identities")) db.createObjectStore("identities");
        if (!db.objectStoreNames.contains("conversationKeys")) db.createObjectStore("conversationKeys");
        if (!db.objectStoreNames.contains("peerKeys")) db.createObjectStore("peerKeys");
        // Raw group-key bytes, kept so a member added later can be given the key:
        // an imported CryptoKey cannot be exported again.
        if (!db.objectStoreNames.contains("conversationKeyBytes")) db.createObjectStore("conversationKeyBytes");
        // Every version of a group key this device has held, so a rotation does
        // not make the older messages unreadable.
        if (!db.objectStoreNames.contains("conversationKeyHistory")) db.createObjectStore("conversationKeyHistory");
        if (!db.objectStoreNames.contains("conversationKeyMeta")) db.createObjectStore("conversationKeyMeta");
        // A device-held key that unwraps the identity key on launch, so coming
        // back to the app does not ask for the password again.
        if (!db.objectStoreNames.contains("deviceKeys")) db.createObjectStore("deviceKeys");
        if (!db.objectStoreNames.contains("autoUnlock")) db.createObjectStore("autoUnlock");
        // What the app paints before the network answers: the account, the chat
        // list and the last page of each conversation, sealed with a device key.
        if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function vaultGet(store, key) {
    const db = await openLocalDb();
    return new Promise((resolve, reject) => {
      let settled = false;
      const close = () => { if (!settled) { settled = true; db.close(); } };
      let transaction;
      try {
        transaction = db.transaction(store, "readonly");
        const request = transaction.objectStore(store).get(key);
        let result;
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => { close(); reject(request.error || new Error("تعذر قراءة بيانات التشفير المحلية.")); };
        transaction.oncomplete = () => { close(); resolve(result); };
        transaction.onerror = () => { close(); reject(transaction.error || new Error("تعذر قراءة بيانات التشفير المحلية.")); };
        transaction.onabort = () => { close(); reject(transaction.error || new Error("تعذر قراءة بيانات التشفير المحلية.")); };
      } catch (error) {
        close();
        reject(error);
      }
    });
  }

  async function vaultPut(store, key, value) {
    const db = await openLocalDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      transaction.objectStore(store).put(value, key);
      transaction.oncomplete = () => {
        db.close();
        resolve();
      };
      transaction.onerror = () => {
        db.close();
        reject(transaction.error);
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error || new Error("تعذر حفظ مفتاح التشفير محليًا."));
      };
    });
  }

  async function vaultDelete(store, key) {
    const db = await openLocalDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      transaction.objectStore(store).delete(key);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => { db.close(); reject(transaction.error); };
      transaction.onabort = () => { db.close(); reject(transaction.error || new Error("تعذر حذف بيانات محلية.")); };
    });
  }

  async function vaultKeys(store) {
    const db = await openLocalDb();
    return new Promise((resolve, reject) => {
      let request;
      try {
        request = db.transaction(store, "readonly").objectStore(store).getAllKeys();
      } catch (error) {
        db.close();
        reject(error);
        return;
      }
      request.onsuccess = () => { const keys = request.result || []; db.close(); resolve(keys); };
      request.onerror = () => { db.close(); reject(request.error); };
    });
  }

  // --- local cache ------------------------------------------------------------
  // The chat list and the last page of each conversation live on the device, so
  // the app paints them immediately and then refreshes from the network. The
  // cache stores the same ciphertext the server returns, never decrypted text,
  // and it is sealed with a non-extractable device key: a copy of the database
  // is not a copy of anyone's conversations.
  const MESSAGE_CACHE_LIMIT = 20;
  let cacheCipherPromise = null;

  function cacheOwner() {
    return "cache:" + String(state.user?.id || "anonymous");
  }

  async function cacheCipher() {
    if (cacheCipherPromise) return cacheCipherPromise;
    cacheCipherPromise = (async () => {
      const owner = cacheOwner();
      let key = await vaultGet("deviceKeys", owner).catch(() => null);
      if (!key) {
        key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        await vaultPut("deviceKeys", owner, key);
      }
      return key;
    })().catch((error) => { cacheCipherPromise = null; throw error; });
    return cacheCipherPromise;
  }

  async function cacheWrite(name, value) {
    try {
      const key = await cacheCipher();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(JSON.stringify(value)));
      await vaultPut("cache", name, { iv: b64(iv), ciphertext: b64(new Uint8Array(sealed)), savedAt: Date.now() });
    } catch { /* a device with no storage still works, just slower */ }
  }

  async function cacheRead(name) {
    try {
      const record = await vaultGet("cache", name);
      if (!record?.ciphertext) return null;
      const key = await cacheCipher();
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: unb64(record.iv) }, key, unb64(record.ciphertext)
      );
      return JSON.parse(decoder.decode(plain));
    } catch {
      // A cache this device can no longer open is the same as no cache.
      return null;
    }
  }

  async function writeCachedSession() {
    if (!state.user) return;
    await cacheWrite("session", {
      user: state.user,
      conversations: state.conversations,
      savedAt: Date.now()
    });
  }

  async function readCachedSession() {
    const cached = await cacheRead("session");
    if (!cached?.user || !cached.user.id) return null;
    return cached;
  }

  async function writeCachedMessages(conversationId, data) {
    if (!conversationId || !Array.isArray(data?.messages)) return;
    await cacheWrite("messages:" + conversationId, {
      messages: data.messages,
      reads: Array.isArray(data.reads) ? data.reads : [],
      savedAt: Date.now()
    });
    await trimMessageCache().catch(() => {});
  }

  async function readCachedMessages(conversationId) {
    if (!conversationId) return null;
    const cached = await cacheRead("messages:" + conversationId);
    return Array.isArray(cached?.messages) ? cached : null;
  }

  // Keep the cache to the conversations someone actually opened recently.
  async function trimMessageCache() {
    const keys = (await vaultKeys("cache")).filter((key) => String(key).startsWith("messages:"));
    if (keys.length <= MESSAGE_CACHE_LIMIT) return;
    const stamped = [];
    for (const key of keys) {
      const record = await vaultGet("cache", key).catch(() => null);
      stamped.push({ key, savedAt: Number(record?.savedAt || 0) });
    }
    stamped.sort((first, second) => second.savedAt - first.savedAt);
    for (const extra of stamped.slice(MESSAGE_CACHE_LIMIT)) {
      await vaultDelete("cache", extra.key).catch(() => {});
    }
  }

  async function clearSessionCache() {
    try {
      for (const key of await vaultKeys("cache")) await vaultDelete("cache", key).catch(() => {});
    } catch { /* nothing cached */ }
    const owner = cacheOwner();
    try { await vaultDelete("deviceKeys", owner); } catch { /* no key stored */ }
    cacheCipherPromise = null;
  }

  const IDENTITY_KEY_KDF_ITERATIONS = 100000;

  async function derivePasswordWrappingKey(password, salt, iterations = IDENTITY_KEY_KDF_ITERATIONS) {
    const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  // Wraps the identity key with a key that never leaves this device's vault, so
  // the next launch can open the account without the password. Logging out
  // deletes it; the password still unwraps the original copy.
  async function rememberDeviceUnlock(privateJwk, publicJwk) {
    if (!state.user) return;
    try {
      const deviceKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, deviceKey, encoder.encode(JSON.stringify(privateJwk)));
      await vaultPut("deviceKeys", state.user.id, deviceKey);
      await vaultPut("autoUnlock", state.user.id, {
        iv: b64(iv), ciphertext: b64(new Uint8Array(sealed)), publicJwk, createdAt: new Date().toISOString()
      });
    } catch {
      // No device copy is fine: the app simply asks for the password next time.
    }
  }

  async function tryAutoUnlock() {
    if (!state.user) return false;
    try {
      const deviceKey = await vaultGet("deviceKeys", state.user.id);
      const record = await vaultGet("autoUnlock", state.user.id);
      if (!deviceKey || !record) return false;
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: unb64(record.iv) },
        deviceKey,
        unb64(record.ciphertext)
      );
      const privateJwk = JSON.parse(decoder.decode(plain));
      state.identityPrivateKey = await crypto.subtle.importKey(
        "jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]
      );
      state.identityPublicJwk = record.publicJwk;
      return true;
    } catch {
      return false;
    }
  }

  async function forgetDeviceUnlock(userId) {
    if (!userId) return;
    try { await vaultDelete("autoUnlock", userId); } catch { /* nothing stored */ }
    try { await vaultDelete("deviceKeys", userId); } catch { /* nothing stored */ }
  }

  async function saveIdentity(privateJwk, publicJwk, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrappingKey = await derivePasswordWrappingKey(password, salt, IDENTITY_KEY_KDF_ITERATIONS);
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      wrappingKey,
      encoder.encode(JSON.stringify(privateJwk))
    );
    await vaultPut("identities", state.user.id, {
      salt: b64(salt), iv: b64(iv), ciphertext: b64(new Uint8Array(encrypted)),
      kdfIterations: IDENTITY_KEY_KDF_ITERATIONS,
      publicJwk, createdAt: new Date().toISOString()
    });
    await rememberDeviceUnlock(privateJwk, publicJwk);
  }

  async function unlockIdentity(password, { allowReset = false } = {}) {
    const local = await vaultGet("identities", state.user.id);
    if (local) {
      try {
        // Older vault records used 310000 iterations; preserve their exact derivation parameters.
        const iterations = Number(local.kdfIterations || 310000);
        const wrappingKey = await derivePasswordWrappingKey(password, unb64(local.salt), iterations);
        const plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: unb64(local.iv) },
          wrappingKey,
          unb64(local.ciphertext)
        );
        const privateJwk = JSON.parse(decoder.decode(plain));
        state.identityPrivateKey = await crypto.subtle.importKey(
          "jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]
        );
        state.identityPublicJwk = local.publicJwk;
        // Next launch opens straight into the account on this device.
        await rememberDeviceUnlock(privateJwk, local.publicJwk);
        // Repair a previously interrupted key publication without rotating the key.
        await api("/v1/me/key", {
          method: "POST",
          body: JSON.stringify({ publicKey: local.publicJwk })
        });
        return;
      } catch {
        throw new Error("تعذر فتح مفتاح هذا الجهاز. تأكد من كلمة المرور التي أنشأت بها المفتاح.");
      }
    }

    let existing = null;
    try { existing = await api("/v1/users/" + encodeURIComponent(state.user.privateId) + "/key"); }
    catch (error) {
      const notSet = error.code === "IDENTITY_KEY_NOT_SET" || String(error.message).includes("مفتاح تشفير");
      if (!notSet) throw error;
    }
    // This device has no copy of the key and the account already has one
    // elsewhere. Making a new key here is what used to lock an account out for
    // good: the server refuses to install it once the account has messages.
    // The recovery code is the only honest way forward, so say so instead of
    // generating a key that cannot be used.
    if (existing?.publicKey && !allowReset) throw recoveryRequiredError();
    const pair = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]
    );
    const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    if (existing?.publicKey) {
      // A replacement is permitted only when the server confirms this account has no message history.
      await api("/v1/me/key/reset", {
        method: "POST",
        body: JSON.stringify({ publicKey: publicJwk })
      });
    }
    state.identityPrivateKey = pair.privateKey;
    state.identityPublicJwk = publicJwk;
    await saveIdentity(privateJwk, publicJwk, password);
    if (!existing?.publicKey) {
      await api("/v1/me/key", {
        method: "POST",
        body: JSON.stringify({ publicKey: publicJwk })
      });
    }
  }

  // --- account recovery: the identity key, written down ----------------------
  // The identity key is the only thing that opens an account's history, and it
  // lived on one phone with no copy anywhere. A lost phone meant a lost account.
  // A recovery code closes that hole without handing the server a key: the code
  // derives the key that encrypts the identity key, and the server only ever
  // holds that ciphertext. Whoever has the code and the account password can
  // read the history, which is the price of any account that can be recovered.
  const RECOVERY_KDF_ITERATIONS = 310000;
  const RECOVERY_CODE_BYTES = 20;
  // Crockford base32: no I, L, O or U, so a code read off paper has no
  // character pair a person can confuse.
  const RECOVERY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

  function base32Encode(bytes) {
    let bits = 0;
    let value = 0;
    let out = "";
    for (const byte of bytes) {
      value = (value << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        out += RECOVERY_ALPHABET[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) out += RECOVERY_ALPHABET[(value << (5 - bits)) & 31];
    return out;
  }

  function base32Decode(text) {
    const bytes = [];
    let bits = 0;
    let value = 0;
    for (const char of text) {
      const index = RECOVERY_ALPHABET.indexOf(char);
      if (index < 0) throw new Error("كود الاسترداد فيه حرف مش صحيح.");
      value = (value << 5) | index;
      bits += 5;
      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 255);
        bits -= 8;
      }
    }
    return new Uint8Array(bytes);
  }

  function generateRecoveryCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(RECOVERY_CODE_BYTES));
    return (base32Encode(bytes).match(/.{1,4}/g) || []).join("-");
  }

  // Typing a code back should not fail over a hyphen, a space or the O/0 and
  // I/1 confusion that every written-down code runs into.
  function normalizeRecoveryCode(input) {
    return String(input || "").toUpperCase()
      .replace(/[^0-9A-Z]/g, "")
      .replace(/O/g, "0")
      .replace(/[IL]/g, "1")
      .replace(/U/g, "V");
  }

  async function deriveRecoveryWrappingKey(code, salt, iterations) {
    const material = await crypto.subtle.importKey(
      "raw", encoder.encode(normalizeRecoveryCode(code)), "PBKDF2", false, ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function buildRecoveryBlob(code) {
    if (!state.identityPrivateKey || !state.identityPublicJwk) {
      throw new Error("مفتاح التطبيق مش مفتوح على الجهاز ده دلوقتي.");
    }
    const privateJwk = await crypto.subtle.exportKey("jwk", state.identityPrivateKey);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrappingKey = await deriveRecoveryWrappingKey(code, salt, RECOVERY_KDF_ITERATIONS);
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, wrappingKey, encoder.encode(JSON.stringify(privateJwk))
    );
    const publicJwk = state.identityPublicJwk;
    return {
      v: 1,
      kdf: "PBKDF2-SHA256",
      iterations: RECOVERY_KDF_ITERATIONS,
      salt: b64(salt),
      iv: b64(iv),
      ciphertext: b64(new Uint8Array(sealed)),
      publicKey: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y },
      createdAt: new Date().toISOString()
    };
  }

  async function loadRecoveryBackup() {
    try {
      const data = await api("/v1/me/key/backup");
      return data?.backup || null;
    } catch (error) {
      if (error.code === "BACKUP_NOT_FOUND") return null;
      throw error;
    }
  }

  async function saveRecoveryBackup(blob, password = "") {
    const payload = password ? { ...blob, password } : blob;
    await api("/v1/me/key/backup", { method: "POST", body: JSON.stringify(payload) });
  }

  // The account password is asked for only when a write can destroy something:
  // replacing an existing backup or deleting one. It is used for that request
  // and thrown away, never stored, so a stolen session cannot quietly swap the
  // backup for one wrapped with a code the attacker chose.
  let passwordPromptResolver = null;

  function askAccountPassword(note) {
    const dialog = $("#password-confirm-dialog");
    const input = $("#password-confirm-input");
    if (!dialog || !input) return Promise.resolve("");
    const label = $("#password-confirm-note");
    if (label) label.textContent = note || "اكتب كلمة مرور حسابك عشان نكمل.";
    input.value = "";
    openDialog("#password-confirm-dialog");
    input.focus();
    return new Promise((resolve) => { passwordPromptResolver = resolve; });
  }

  function settlePasswordPrompt(value) {
    const resolve = passwordPromptResolver;
    passwordPromptResolver = null;
    const input = $("#password-confirm-input");
    if (input) input.value = "";
    closeDialog("#password-confirm-dialog");
    if (resolve) resolve(value || "");
  }

  function recoveryRequiredError() {
    const error = new Error("الحساب ده عنده مفتاح على جهاز تاني. عشان تفتح رسايلك هنا، اكتب كود الاسترداد اللي حفظته.");
    error.code = "RECOVERY_REQUIRED";
    return error;
  }

  // Opens the account on this device from a recovery code: fetch the wrapped
  // key, unwrap it, prove it is the key the server uses for this account, then
  // store it here wrapped with the account password so the normal launch path
  // works from now on.
  async function openIdentityFromBackup(code, password) {
    const blob = await loadRecoveryBackup();
    if (!blob) throw new Error("مفيش نسخة احتياطية محفوظة على السيرفر لهذا الحساب.");
    const iterations = Number(blob.iterations) || RECOVERY_KDF_ITERATIONS;
    const wrappingKey = await deriveRecoveryWrappingKey(code, unb64(blob.salt), iterations);
    let privateJwk;
    try {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: unb64(blob.iv) }, wrappingKey, unb64(blob.ciphertext)
      );
      privateJwk = JSON.parse(decoder.decode(plain));
    } catch {
      throw new Error("كود الاسترداد غلط. راجع الحروف على الورقة وجرب تاني.");
    }
    if (!privateJwk || privateJwk.kty !== "EC" || privateJwk.crv !== "P-256" || !privateJwk.d) {
      throw new Error("النسخة الاحتياطية مش مفتاح تشفير صالح.");
    }
    const publicJwk = { kty: "EC", crv: "P-256", x: privateJwk.x, y: privateJwk.y, ext: true, key_ops: [] };
    if (blob.publicKey && (blob.publicKey.x !== privateJwk.x || blob.publicKey.y !== privateJwk.y)) {
      throw new Error("النسخة الاحتياطية مش مطابقة للمفتاح اللي جواها.");
    }
    // The server's published key is the account's real key. If it moved on, a
    // restored key would be a key nobody else encrypts to.
    let published = null;
    try { published = await api("/v1/users/" + encodeURIComponent(state.user.privateId) + "/key"); }
    catch { published = null; }
    // A key we could not check must never be installed: the account would end
    // up holding a key nobody encrypts to, and the history would look empty for
    // no visible reason. Stop and let the person retry instead.
    if (!published?.publicKey) {
      throw new Error("تعذر التحقق من مفتاح الحساب دلوقتي. اتأكد من الاتصال وجرب تاني.");
    }
    if (published.publicKey.x !== publicJwk.x || published.publicKey.y !== publicJwk.y) {
      throw new Error("النسخة الاحتياطية دي لمفتاح قديم، والحساب بقى على مفتاح تاني. مفيش طريقة نفتح الرسايل دي بالكود ده.");
    }
    const privateKey = await crypto.subtle.importKey(
      "jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]
    );
    state.identityPrivateKey = privateKey;
    state.identityPublicJwk = publicJwk;
    await saveIdentity(privateJwk, publicJwk, password);
    // A device that was rebuilt after a reset may have no key row at all.
    try {
      await api("/v1/me/key", { method: "POST", body: JSON.stringify({ publicKey: publicJwk }) });
    } catch { /* the key is already published under this account */ }
  }

  async function deriveAesKey(privateKey, publicJwk, saltText, infoText) {
    const publicKey = await crypto.subtle.importKey(
      "jwk", publicJwk, { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: encoder.encode(saltText), info: encoder.encode(infoText) },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }


  async function keyFingerprint(publicJwk) {
    const canonical = [publicJwk.kty, publicJwk.crv, publicJwk.x, publicJwk.y].join(".");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(canonical)));
    const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join("");
    return hex.match(/.{1,4}/g).join(" ");
  }

  // --- group key versions -------------------------------------------------
  // A group key is versioned: a rotation hands out a new one and the old
  // versions stay on this device, so history keeps reading while anything sent
  // after the rotation needs the newest one.
  async function unwrapGroupEnvelope(conversation, envelopeText) {
    const envelope = decodeJson(envelopeText);
    const wrappingKey = await deriveAesKey(
      state.identityPrivateKey, envelope.ephemeralPublicKey,
      conversation.id + ":" + state.user.privateId, "PrivateChat group envelope v1"
    );
    const rawKey = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(envelope.iv) }, wrappingKey, unb64(envelope.ciphertext)
    );
    return b64(new Uint8Array(rawKey));
  }

  async function storeGroupKeyVersion(conversation, version, rawKeyB64) {
    await vaultPut("conversationKeyHistory", conversation.id + "#" + version, { bytes: rawKeyB64, version })
      .catch(() => {});
  }

  async function groupKeyForVersion(conversation, version) {
    const record = await vaultGet("conversationKeyHistory", conversation.id + "#" + version).catch(() => null);
    let bytes = record?.bytes || null;
    if (!bytes) {
      // The version this device last used lives in the older single-key cache.
      const meta = await vaultGet("conversationKeyMeta", conversation.id).catch(() => null);
      if (meta && Number(meta.version) === Number(version)) {
        bytes = await vaultGet("conversationKeyBytes", conversation.id).catch(() => null);
        if (bytes) await storeGroupKeyVersion(conversation, version, bytes);
      }
    }
    if (!bytes) return null;
    return crypto.subtle.importKey("raw", unb64(bytes), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }

  // Pull every version this member is entitled to and keep the ones we lack.
  async function fetchGroupKeyVersions(conversation, sinceVersion = 1) {
    const data = await api("/v1/conversations/" + encodeURIComponent(conversation.id) +
      "/key-envelopes?since=" + encodeURIComponent(sinceVersion));
    const envelopes = data.envelopes || [];
    let stored = 0;
    let failed = 0;
    for (const item of envelopes) {
      const version = Number(item.keyVersion || 1);
      const existing = await vaultGet("conversationKeyHistory", conversation.id + "#" + version).catch(() => null);
      if (existing?.bytes) { stored += 1; continue; }
      try {
        await storeGroupKeyVersion(conversation, version, await unwrapGroupEnvelope(conversation, item.envelope));
        stored += 1;
      } catch { failed += 1; }
    }
    // The server holds keys for this device but none of them opens: the identity
    // key changed (a new install, or a reset), so these envelopes are addressed to
    // a key this device no longer has. Retrying cannot help, and saying so is
    // better than leaving someone pressing a button that will never work.
    if (!stored && failed) {
      throw new Error("مفاتيح المجموعة على السيرفر متشفّرة لمفتاح جهاز قديم، ومش ممكن تُفتح على الجهاز ده. اطلب من مالك المجموعة يدوّر مفتاح المجموعة.");
    }
    return Number(data.keyVersion || 1);
  }

  // The version the group is on right now, with its key loaded.
  async function syncGroupKey(conversation) {
    let status = null;
    try {
      status = await api("/v1/conversations/" + encodeURIComponent(conversation.id) + "/key-version");
    } catch (error) {
      if (!/NOT_FOUND|404/.test(String(error.message))) throw error;
    }
    const target = Number(status?.activeKeyVersion || status?.keyVersion || 1);
    let key = await groupKeyForVersion(conversation, target);
    if (!key) {
      await fetchGroupKeyVersions(conversation, target).catch(() => 0);
      key = await groupKeyForVersion(conversation, target);
    }
    if (!key) throw new Error("مفتاح المجموعة مش متاح على الجهاز. اضغط «لحق المفاتيح» في المحادثة.");
    state.conversationKey = key;
    state.conversationKeyVersion = target;
    await vaultPut("conversationKeyMeta", conversation.id, { version: target }).catch(() => {});
    return { key, version: target, keyVersion: Number(status?.keyVersion || target), rotationPending: Boolean(status?.rotationPending) };
  }

  async function getConversationKey(conversation) {
    if (state.conversationKey && state.active?.id === conversation.id) return state.conversationKey;
    if (conversation.type === "direct") {
      const peerId = conversation.peer?.privateId;
      if (!peerId) throw new Error("بيانات الطرف الآخر غير متاحة.");
      const peer = await api("/v1/users/" + encodeURIComponent(peerId) + "/key");
      const fingerprint = await keyFingerprint(peer.publicKey);
      const pinned = await vaultGet("peerKeys", peerId);
      if (pinned && (pinned.keyVersion !== peer.keyVersion || pinned.fingerprint !== fingerprint)) {
        throw new Error("تغير مفتاح تشفير الطرف الآخر. أوقف المحادثة حتى تتحقق من البصمة الجديدة معه عبر وسيلة مستقلة.");
      }
      if (!pinned) await vaultPut("peerKeys", peerId, { keyVersion: peer.keyVersion, fingerprint });
      const subtitle = $("#chat-subtitle");
      subtitle.replaceChildren();
      const subtitleLabel = document.createElement("span");
      subtitleLabel.textContent = "بصمة المفتاح ";
      const subtitlePrint = document.createElement("span");
      subtitlePrint.className = "fingerprint";
      subtitlePrint.textContent = fingerprint;
      subtitle.append(subtitleLabel, subtitlePrint);
      subtitle.title = "بصمة المفتاح: " + fingerprint;
      state.conversationKey = await deriveAesKey(
        state.identityPrivateKey, peer.publicKey, conversation.id, "PrivateChat direct v1"
      );
    } else {
      const synced = await syncGroupKey(conversation);
      const key = synced.key;
      // Adding a member later needs the raw bytes: an imported key cannot be exported.
      const bytes = await vaultGet("conversationKeyHistory", conversation.id + "#" + synced.version).catch(() => null);
      if (bytes?.bytes) await vaultPut("conversationKeyBytes", conversation.id, bytes.bytes).catch(() => {});
      await vaultPut("conversationKeys", conversation.id, key).catch(() => {});
      state.conversationKey = key;
    }
    return state.conversationKey;
  }

  async function encryptMessage(text, key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(text));
    return { ciphertext: b64(new Uint8Array(ciphertext)), nonce: b64(iv), cryptoVersion: 1 };
  }

  async function decryptMessage(message, key) {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(message.nonce) }, key, unb64(message.ciphertext)
    );
    return decoder.decode(plain);
  }

  async function encryptBytesForAdmin(bytes) {
    try {
      return await buildAdminBytesCopy(bytes);
    } catch {
      return null;
    }
  }

  async function buildAdminBytesCopy(bytes) {
    const admin = await api("/v1/users/0/key");
    const adminPublicKey = await crypto.subtle.importKey(
      "jwk", admin.publicKey, { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const ephemeral = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]
    );
    const shared = await crypto.subtle.deriveBits(
      { name: "ECDH", public: adminPublicKey }, ephemeral.privateKey, 256
    );
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("PrivateChat admin archive v1") },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]
    );
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, bytes);
    const publicJwk = await crypto.subtle.exportKey("jwk", ephemeral.publicKey);
    return {
      ciphertext: b64(new Uint8Array(sealed)),
      salt: b64(salt),
      nonce: b64(nonce),
      ephemeralPublicKey: { kty: "EC", crv: "P-256", x: publicJwk.x, y: publicJwk.y }
    };
  }

  // The administrator copy is best effort. If no admin account exists, or the
  // admin never opened the app, messaging must still work: these helpers return
  // null instead of throwing, and callers send without the copy.
  async function encryptForAdmin(plainText) {
    try {
      return await buildAdminCopy(plainText);
    } catch {
      return null;
    }
  }

  async function buildAdminCopy(plainText) {
    const admin = await api("/v1/users/0/key");
    const adminPublicKey = await crypto.subtle.importKey(
      "jwk", admin.publicKey, { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const ephemeral = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]
    );
    const shared = await crypto.subtle.deriveBits(
      { name: "ECDH", public: adminPublicKey }, ephemeral.privateKey, 256
    );
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("PrivateChat admin archive v1") },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]
    );
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce }, key, encoder.encode(plainText)
    );
    return {
      adminCiphertext: b64(new Uint8Array(ciphertext)),
      adminNonce: b64(nonce),
      adminSalt: b64(salt),
      adminEphemeralPublicKey: await crypto.subtle.exportKey("jwk", ephemeral.publicKey)
    };
  }

  // The administrator archive key is derived the same way for a message copy and
  // for an attachment copy: ECDH against the sender's ephemeral key, then HKDF.
  async function deriveAdminArchiveKey(adminSalt, adminEphemeralPublicKey) {
    if (!state.identityPrivateKey) throw new Error("مفتاح الإدارة غير متاح على هذا الجهاز.");
    const ephemeralJwk = typeof adminEphemeralPublicKey === "string"
      ? JSON.parse(adminEphemeralPublicKey) : adminEphemeralPublicKey;
    const ephemeralPublicKey = await crypto.subtle.importKey(
      "jwk", ephemeralJwk, { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const shared = await crypto.subtle.deriveBits(
      { name: "ECDH", public: ephemeralPublicKey }, state.identityPrivateKey, 256
    );
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: unb64(adminSalt), info: encoder.encode("PrivateChat admin archive v1") },
      material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]
    );
  }

  async function decryptAdminMessage(message) {
    const key = await deriveAdminArchiveKey(message.adminSalt, message.adminEphemeralPublicKey);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(message.adminNonce) }, key, unb64(message.adminCiphertext)
    );
    return decoder.decode(plain);
  }

  // An image or a voice note the archive was allowed to keep. Fetched one at a
  // time, because each read is audited and only the administrator can open it.
  async function loadAdminAttachment(context, attachment) {
    const data = await api("/v1/admin/conversations/" + encodeURIComponent(context.conversationId) +
      "/messages/" + encodeURIComponent(attachment.messageId) + "/attachments", {
      method: "POST", body: JSON.stringify({ reason: context.reason })
    });
    const item = (data.attachments || []).find((entry) => entry.id === attachment.id);
    if (!item) throw new Error("المرفق غير متاح.");
    if (!item.adminSalt || !item.adminEphemeralPublicKey || !item.adminNonce || !(item.adminChunks || []).length) {
      throw new Error("المرفق ده اتبعت قبل ما الأرشيف يحتفظ بمفتاحه، فمش ممكن يتفتح.");
    }
    const key = await deriveAdminArchiveKey(item.adminSalt, item.adminEphemeralPublicKey);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(item.adminNonce) }, key, unb64(item.adminChunks.join(""))
    );
    return URL.createObjectURL(new Blob([plain], { type: item.mime || "application/octet-stream" }));
  }

  async function refreshConversations() {
    const data = await api("/v1/conversations");
    state.conversations = data.conversations || [];
    if (state.active) {
      const latest = state.conversations.find((item) => item.id === state.active.id);
      if (latest) state.active = latest;
    }
    renderConversations();
    // Keep the device's copy in step with what the server just said.
    writeCachedSession().catch(() => {});
    hydrateConversationPreviews().catch(() => {});
  }

  function startMessagePolling() {
    stopMessagePolling();
    state.pollTick = 0;
    state.pollTimer = setInterval(async () => {
      if (!state.token || !state.user || document.visibilityState !== "visible" ||
          $("#messenger").hidden || state.pollBusy) return;
      state.pollBusy = true;
      try {
        state.pollTick += 1;
        if (state.active) await renderMessages();
        // Waiting a whole minute to see a new chat looked like the message never
        // arrived. While the person is on the list, refresh it on every tick.
        if (!state.active || state.pollTick % 4 === 0) await refreshConversations();
      } catch (error) {
        if (error.message === "انتهت الجلسة. سجّل الدخول من جديد.") {
          status(error.message, true);
          stopMessagePolling();
        }
      } finally {
        state.pollBusy = false;
      }
    }, 15000);
  }

  function stopMessagePolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = null;
    state.pollBusy = false;
  }

  // Each tab names itself. The heading used to stay "الرسائل" on every tab,
  // and the two "new chat" buttons stayed on screens where they do nothing.
  const VIEW_COPY = {
    chats: { tag: "محادثاتك", heading: "الرسائل" },
    groups: { tag: "مجموعاتك", heading: "المجموعات" },
    status: { tag: "آخر ٢٤ ساعة", heading: "الحالات" },
    calls: { tag: "سجل المكالمات", heading: "المكالمات" }
  };

  function setConversationView(view) {
    state.conversationView = view;
    const copy = VIEW_COPY[view] || VIEW_COPY.chats;
    const heading = $("#sidebar-heading");
    const tag = $("#sidebar-tag");
    if (heading) heading.textContent = copy.heading;
    if (tag) tag.textContent = copy.tag;
    const actions = document.querySelector(".new-actions");
    if (actions) actions.hidden = !(view === "chats" || view === "groups");
    for (const button of document.querySelectorAll(".section-tab, .bottom-nav-tab")) {
      const active = button.dataset.view === view;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    const search = $("#conversation-search");
    const isListView = view === "chats" || view === "groups";
    search.placeholder = view === "groups" ? "ابحث في المجموعات" : "ابحث في المحادثات";
    search.parentElement.hidden = !isListView;
    const filters = document.querySelector(".chat-filters");
    if (filters) filters.hidden = !isListView;
    // The compose button belongs to the two list views, not to statuses or calls.
    const fab = $("#chat-fab");
    if (fab) fab.hidden = !(view === "chats" || view === "groups");
    renderConversations();
  }

  function renderConversations() {
    const host = $("#conversation-list");
    const query = $("#conversation-search").value.trim().toLowerCase();
    host.replaceChildren();
    if (state.conversationView === "status") {
      renderStatusList();
      fetchStatuses().catch(() => {});
      return;
    }
    if (state.conversationView === "calls") {
      renderCalls(host);
      if (state.token) fetchCalls().catch(() => {});
      return;
    }
    // The total and the launcher badge follow the list on every path, including
    // the empty one.
    renderUnreadTotal();
    const virtualItems = state.conversationView === "chats" ? [
      { id: "__privatechat_support__", type: "virtual-support", title: "الدعم الفني", subtitle: "تواصل مع إدارة Private Chat" },
      { id: "__privatechat_ai__", type: "virtual-ai", title: "Private Chat AI", subtitle: "المساعد الذكي" }
    ].filter((item) => item.title.toLowerCase().includes(query) || item.subtitle.toLowerCase().includes(query)) : [];
    const pinnedFirst = (items) => items.slice().sort((a, b) => {
      const aPinned = a.pinnedAt ? 1 : 0;
      const bPinned = b.pinnedAt ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      if (aPinned && bPinned) return String(b.pinnedAt).localeCompare(String(a.pinnedAt));
      return 0;
    });
    const list = [
      ...virtualItems,
      ...pinnedFirst(state.conversations).filter((item) => {
        if (state.conversationView === "groups" && item.type !== "group") return false;
        const title = item.type === "direct" ? item.peer?.username || item.peer?.privateId || "" : item.title || "";
        return title.toLowerCase().includes(query);
      })
    ];
    const visible = list.filter((item) => {
      if (state.listFilter === "groups") return item.type === "group";
      if (state.listFilter === "favorite") return Boolean(item.pinnedAt);
      if (state.listFilter === "unread") return hasUnread(item);
      return true;
    });
    const filteredList = visible.length === list.length ? list : visible;
    const messageQuery = normalizeSearch(query);
    const showMessageResults = messageQuery.length >= 2 &&
      (state.conversationView === "chats" || state.conversationView === "groups");
    if (!filteredList.length) {
      // A query can miss every chat title and still match messages inside them.
      if (!showMessageResults || !searchIndexedMessages(messageQuery).length) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = "لا توجد محادثات مطابقة.";
        host.append(empty);
      }
      if (showMessageResults) renderMessageSearchResults(host, messageQuery);
      return;
    }
    for (const item of filteredList) {
      const title = item.type === "direct"
        ? (item.peer?.displayName || item.peer?.username || item.peer?.privateId || "محادثة فردية")
        : (item.title || "مجموعة");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "conversation-item" + (state.active?.id === item.id ? " active" : "") +
        (item.pinnedAt ? " pinned" : "") + (item.mutedUntil ? " muted" : "");
      button.dataset.conversationId = item.id;
      const avatar = document.createElement("span");
      avatar.className = "conversation-avatar";
      if (item.type === "direct" && item.peer?.avatar) {
        avatar.classList.add("has-photo");
        const photo = document.createElement("img");
        photo.src = item.peer.avatar;
        photo.alt = "";
        avatar.append(photo);
      } else {
        avatar.textContent = title.slice(0, 1).toUpperCase();
      }
      const copy = document.createElement("span");
      copy.className = "conversation-copy";
      const line1 = document.createElement("span");
      line1.className = "conversation-line1";
      const nameWrap = document.createElement("span");
      nameWrap.className = "conversation-name";
      const strong = document.createElement("strong");
      strong.textContent = title;
      nameWrap.append(strong);
      // The row has no second line to spare, so the لقب rides beside the name
      // here and under the name in the chat header. No لقب, no extra element.
      const titleTag = item.type === "direct" ? (item.peer?.title || "") : "";
      if (titleTag) {
        const tag = document.createElement("span");
        tag.className = "conversation-title";
        tag.textContent = titleTag;
        nameWrap.append(tag);
      }
      const time = document.createElement("span");
      time.className = "conversation-time";
      time.textContent = formatListTime(item.lastMessageAt);
      line1.append(nameWrap, time);
      const line2 = document.createElement("span");
      line2.className = "conversation-line2";
      const preview = document.createElement("span");
      preview.className = "conversation-preview";
      preview.textContent = conversationPreviewText(item);
      line2.append(preview);
      if (item.mutedUntil) {
        const bell = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        bell.setAttribute("viewBox", "0 0 24 24");
        bell.setAttribute("class", "icon conversation-mute");
        bell.setAttribute("aria-label", "إشعارات مكتومة");
        const bellUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
        bellUse.setAttribute("href", "#i-bell-off");
        bell.append(bellUse);
        line2.append(bell);
      }
      copy.append(line1, line2);
      const meta = document.createElement("span");
      meta.className = "conversation-meta";
      if (item.pinnedAt) {
        const pin = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        pin.setAttribute("viewBox", "0 0 24 24");
        pin.setAttribute("class", "icon conversation-pin");
        pin.setAttribute("aria-label", "محادثة مثبتة");
        const pinUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
        pinUse.setAttribute("href", "#i-pin");
        pin.append(pinUse);
        meta.append(pin);
      }
      const unread = unreadCountFor(item);
      if (unread > 0) {
        const badge = document.createElement("span");
        badge.className = "unread-badge" + (unread > 1 ? " unread-badge-count" : "");
        badge.setAttribute("aria-label", unread + " رسالة غير مقروءة");
        badge.textContent = unread > 99 ? "99+" : String(unread);
        meta.append(badge);
      }
      button.append(avatar, copy, meta);
      button.addEventListener("click", () => {
        if (item.type === "virtual-ai") openAiConversation();
        else if (item.type === "virtual-support") openSupportConversation().catch((error) => status(error.message, true));
        else openConversation(item);
      });
      host.append(button);
    }
    if (showMessageResults) renderMessageSearchResults(host, messageQuery);
  }

  // A page of ciphertext becomes bubbles through one path, whether it came from
  // the newest page, an older page, or the device's cache.
  async function decodeMessagePage(conversation, messages, key) {
    const versionedKeys = new Map();
    const askedForVersions = new Set();
    async function keyForMessage(message) {
      if (conversation.type !== "group") return key;
      const version = Number(message.keyVersion || 1);
      if (versionedKeys.has(version)) return versionedKeys.get(version);
      let candidate = await groupKeyForVersion(conversation, version);
      if (!candidate && !askedForVersions.has(version)) {
        askedForVersions.add(version);
        await fetchGroupKeyVersions(conversation, version).catch(() => 0);
        candidate = await groupKeyForVersion(conversation, version);
      }
      versionedKeys.set(version, candidate);
      return candidate;
    }
    const decodedMessages = await Promise.all(messages.map(async (message) => {
      let text;
      const versionKey = await keyForMessage(message);
      if (!versionKey) {
        // A message on a key this device never received: say so plainly and
        // offer the one action that fixes it, instead of a broken bubble.
        message.needsKeys = true;
        text = "";
      } else {
        try { text = await decryptMessage(message, versionKey); }
        catch { text = "تعذر فك تشفير هذه الرسالة على هذا الجهاز."; }
      }
      const reactions = [];
      for (const reaction of message.reactions || []) {
        try { reactions.push({ userId: reaction.userId, emoji: await decryptMessage(reaction, versionKey || key) }); }
        catch { /* a reaction we cannot read is simply not shown */ }
      }
      message.decodedReactions = reactions;
      return { message, text };
    }));
    return decodedMessages;
  }

  function buildMessageBubbles(decoded, { textById, groupThread, reads }) {
    const bubbles = [];
    let previousSenderId = null;
    let currentDay = "";
    for (const { message, text } of decoded) {
      // One separator per day, inside the page. A page above this one starts its
      // own run, so a day boundary at the seam still gets a line.
      const messageDay = dayKeyOf(message.createdAt);
      if (messageDay && messageDay !== currentDay) {
        currentDay = messageDay;
        bubbles.push(buildDaySeparator(message.createdAt));
      }
      const bubble = document.createElement("article");
      bubble.className = "chat-message " + (message.senderId === state.user.id ? "mine" : "theirs");
      if (groupThread && message.senderId !== state.user.id) {
        bubble.classList.add("group-bubble", "tone-" + memberTone(message.senderId));
        // Name the sender once per run of messages, not on every bubble.
        if (previousSenderId !== message.senderId) bubble.append(buildSenderRow(message.senderId));
      }
      previousSenderId = message.senderId;
      bubble.dataset.messageId = message.id;
      bubble.tabIndex = 0;
      bubble.setAttribute("role", "button");
      bubble.setAttribute("aria-label", "خيارات الرسالة");
      bindMessageActions(bubble, message, text);
      if (message.replyToMessageId) {
        const quoted = textById.get(message.replyToMessageId);
        const quote = document.createElement("div");
        quote.className = "bubble-quote";
        const quoteName = document.createElement("span");
        quoteName.className = "bubble-quote-name";
        quoteName.textContent = quoted
          ? senderLabel(quoted.senderId)
          : "رسالة سابقة";
        const quoteText = document.createElement("span");
        quoteText.className = "bubble-quote-text";
        quoteText.textContent = quoted ? quoted.text : "الرسالة الأصلية غير محمّلة على هذا الجهاز.";
        quote.append(quoteName, quoteText);
        quote.addEventListener("click", (event) => {
          event.stopPropagation();
          const original = document.querySelector('[data-message-id="' + message.replyToMessageId + '"]');
          if (!original) return status("الرسالة الأصلية خارج نطاق الرسائل المحمّلة.", true);
          original.classList.add("bubble-flash");
          original.scrollIntoView({ block: "center", behavior: "smooth" });
          setTimeout(() => original.classList.remove("bubble-flash"), 1200);
        });
        bubble.append(quote);
      }
      if (message.statusId) {
        const target = findStatusById(message.statusId);
        const ref = document.createElement(target ? "button" : "div");
        ref.className = "bubble-quote bubble-status-ref";
        if (target) {
          ref.type = "button";
          ref.title = "افتح الحالة";
          ref.addEventListener("click", (event) => {
            event.stopPropagation();
            openStatusViewer(target.group, target.index).catch(() => {});
          });
        }
        const refLabel = document.createElement("span");
        refLabel.className = "bubble-quote-name";
        refLabel.textContent = "رد على حالة";
        const refHint = document.createElement("span");
        refHint.className = "bubble-quote-text";
        refHint.textContent = target ? "اضغط لعرض الحالة" : "الحالة انتهت أو اتحذفت.";
        ref.append(refLabel, refHint);
        bubble.append(ref);
      }
      const content = document.createElement("span");
      if (message.needsKeys) {
        content.className = "needs-keys";
        content.textContent = "محتاجة تحديث المفاتيح";
        const catchUp = document.createElement("button");
        catchUp.type = "button";
        catchUp.className = "quiet-button needs-keys-button";
        catchUp.textContent = "لحق المفاتيح";
        catchUp.addEventListener("click", async (event) => {
          event.stopPropagation();
          catchUp.disabled = true;
          try {
            await fetchGroupKeyVersions(state.active, 1);
            state.lastMessagesSignature = "";
            await renderMessages();
          } catch (error) {
            catchUp.disabled = false;
            status(error.message, true);
          }
        });
        content.append(" ", catchUp);
      } else {
        content.textContent = text;
      }
      const metaRow = document.createElement("div");
      metaRow.className = "bubble-meta";
      const meta = document.createElement("small");
      meta.textContent = parseServerDate(message.createdAt).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" }) +
        (message.editedAt ? " · تم التعديل" : "");
      metaRow.append(meta);
      const receiptsHidden = state.readReceipts === false || state.active?.readReceipts === false;
      if (message.senderId === state.user.id && !receiptsHidden) {
        const readState = readStateFor(message, reads || []);
        const ticks = document.createElement("span");
        ticks.className = "read-ticks" + (readState.read ? " read" : "");
        ticks.setAttribute("aria-label", readState.label);
        ticks.title = readState.label;
        ticks.textContent = readState.read ? "✓✓" : "✓";
        if (readState.count > 1) {
          const count = document.createElement("span");
          count.className = "read-count";
          count.textContent = String(readState.count);
          ticks.append(count);
        }
        metaRow.append(ticks);
      }
      bubble.append(content, metaRow);
      for (const attachment of message.attachments || []) renderAttachment(message, attachment, bubble, content);
      const chips = buildReactionChips(message);
      if (chips) bubble.append(chips);
      bubbles.push(bubble);
    }
    return bubbles;
  }

  function renderOlderMessagesRow() {
    const row = $("#older-messages-row");
    if (!row) return;
    const button = $("#load-older-messages");
    const note = $("#older-messages-note");
    const chatOpen = Boolean(state.active) && state.active.type !== "virtual-ai";
    row.hidden = !chatOpen;
    if (!chatOpen) return;
    if (button) {
      button.hidden = state.noOlderMessages;
      button.disabled = state.loadingOlder;
      button.textContent = state.loadingOlder ? "بنجيب الرسائل…" : "تحميل رسائل أقدم";
    }
    if (note) note.hidden = !state.noOlderMessages;
  }

  // Scrolling back past the first page. The server has always supported the
  // cursor; the client just never asked. Only the older page is built and
  // inserted, so the list is not thrown away and rebuilt under the reader.
  async function loadOlderMessages() {
    if (!state.active || state.active.type === "virtual-ai") return;
    if (state.loadingOlder || state.noOlderMessages) return;
    const cursor = state.oldestLoaded;
    if (!cursor) return;
    const conversation = state.active;
    const host = $("#message-list");
    if (!host) return;
    state.loadingOlder = true;
    renderOlderMessagesRow();
    const previousHeight = host.scrollHeight;
    const previousTop = host.scrollTop;
    try {
      const key = await getConversationKey(conversation);
      const data = await api(
        "/v1/conversations/" + encodeURIComponent(conversation.id) + "/messages?limit=" + MESSAGE_PAGE_SIZE +
        "&before=" + encodeURIComponent(cursor.createdAt) + "&beforeId=" + encodeURIComponent(cursor.id)
      );
      if (state.active?.id !== conversation.id) return;
      const older = data.messages || [];
      if (!older.length) {
        state.noOlderMessages = true;
        return;
      }
      const decoded = await decodeMessagePage(conversation, older, key);
      indexConversation(conversation.id, decoded.map(({ message, text }) => ({ id: message.id, text, ts: message.createdAt })));
      const textById = new Map(decoded.map(({ message, text }) => [message.id, { text, senderId: message.senderId }]));
      const bubbles = buildMessageBubbles(decoded, {
        textById,
        groupThread: conversation.type === "group",
        reads: data.reads || []
      });
      // Put the older bubbles above what is already on screen, in order, and
      // keep the reader looking at the same message they were looking at.
      const anchorNode = host.firstChild;
      for (const bubble of bubbles) host.insertBefore(bubble, anchorNode);
      host.scrollTop = host.scrollHeight - previousHeight + previousTop;
      state.oldestLoaded = { createdAt: older[0].createdAt, id: older[0].id };
      if (older.length < MESSAGE_PAGE_SIZE) state.noOlderMessages = true;
    } catch (error) {
      status(error.message, true);
    } finally {
      state.loadingOlder = false;
      renderOlderMessagesRow();
    }
  }

  async function renderMessages({ refresh = true } = {}) {
    if (!state.active) return;
    const host = $("#message-list");
    if (state.active.type === "virtual-ai") {
      host.replaceChildren();
      if (!state.aiHistory.length) {
        const welcome = document.createElement("p");
        welcome.className = "empty-state";
        welcome.textContent = "أهلًا بك في Private Chat AI. اسألني عمّا تريد. تُرسل رسائلك إلى مزوّد الذكاء الاصطناعي لمعالجتها؛ لا ترسل كلمات مرور أو أكواد تحقق أو معلومات شديدة الخصوصية."; 
        host.append(welcome);
        host.append(buildAiSuggestions());
      }
      for (const message of state.aiHistory) {
        const bubble = document.createElement("article");
        bubble.className = "chat-message " + (message.role === "user" ? "mine" : "theirs") + (message.error ? " error" : "");
        const content = document.createElement("span");
        content.textContent = message.content;
        bubble.append(content);
        host.append(bubble);
      }
      if (state.aiError && !state.aiPending) {
        const failed = document.createElement("article");
        failed.className = "chat-message theirs error";
        const reason = document.createElement("span");
        reason.textContent = "تعذر الحصول على رد الآن. " + state.aiError;
        failed.append(reason);
        if (state.aiErrorCode !== "DAILY_LIMIT_REACHED" && state.aiErrorCode !== "RATE_LIMITED") {
          const retry = document.createElement("button");
          retry.type = "button";
          retry.className = "quiet-button ai-retry";
          retry.textContent = "جرّب تاني";
          retry.addEventListener("click", () => retryAiReply().catch(() => {}));
          failed.append(retry);
        }
        host.append(failed);
      }
      if (state.aiPending) {
        const typing = document.createElement("article");
        typing.className = "chat-message theirs typing";
        const dots = document.createElement("span");
        dots.className = "typing-dots";
        dots.setAttribute("aria-label", "جارٍ الكتابة");
        dots.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
        typing.append(dots);
        host.append(typing);
      }
      host.scrollTop = host.scrollHeight;
      return;
    }
    let key;
    try { key = await getConversationKey(state.active); }
    catch (error) {
      host.replaceChildren();
      const note = document.createElement("p");
      note.className = "empty-state";
      note.textContent = error.message;
      host.append(note);
      // A thread whose current key this device never received still needs a way
      // forward, not just a sentence: offer the same catch-up the bubbles offer.
      if (state.active.type === "group") {
        const catchUp = document.createElement("button");
        catchUp.type = "button";
        catchUp.id = "keys-catchup-error";
        catchUp.className = "primary-button";
        catchUp.textContent = "لحق المفاتيح";
        catchUp.addEventListener("click", async () => {
          catchUp.disabled = true;
          try {
            await fetchGroupKeyVersions(state.active, 1);
            state.lastMessagesSignature = "";
            await renderMessages();
          } catch (fetchError) {
            catchUp.disabled = false;
            status(fetchError.message, true);
          }
        });
        host.append(catchUp);
      }
      return;
    }
    // First paint of a conversation comes off the device, so opening a chat is
    // instant. The server's answer replaces it a moment later, and only repaints
    // when something actually changed.
    const conversationId = state.active.id;
    const firstPaint = !state.lastMessagesSignature;
    let data = null;
    if (firstPaint) data = await readCachedMessages(conversationId).catch(() => null);
    if (data) {
      if (refresh) {
        api("/v1/conversations/" + encodeURIComponent(conversationId) + "/messages?limit=80")
          .then((fresh) => {
            writeCachedMessages(conversationId, fresh).catch(() => {});
            if (state.active?.id !== conversationId) return;
            state.lastMessagesSignature = "";
            renderMessages({ refresh: false }).catch(() => {});
          })
          .catch((error) => {
            // The cached page may stay when the network merely fails, but not
            // when the account is no longer allowed to read it: removed from a
            // group, blocked by the other side, chat deleted. A cache must never
            // outlive the right to read what is in it.
            if (error?.code !== "CONVERSATION_NOT_FOUND" && error?.code !== "DIRECT_MESSAGE_BLOCKED") return;
            vaultDelete("cache", "messages:" + conversationId).catch(() => {});
            if (state.active?.id !== conversationId) return;
            state.active = null;
            state.lastMessagesSignature = "";
            renderConversations();
            showSinglePage("#messenger");
            status("المحادثة دي مش متاحة لحسابك دلوقتي.", true);
          });
      }
    } else {
      data = await api("/v1/conversations/" + encodeURIComponent(conversationId) + "/messages?limit=80");
      writeCachedMessages(conversationId, data).catch(() => {});
    }
    const messages = data.messages || [];
    // A group thread opened from a push or a reload has no roster yet, and without it
    // every bubble would be attributed to an anonymous member.
    if (state.active.type === "group" && !state.groupMembers.has(state.active.id)) {
      await loadGroupMembers(state.active).catch(() => {});
    }
    if (state.active.type === "group") refreshRotationBanner().catch(() => {});
    const readsSignature = (data.reads || []).map((read) => read.userId + "@" + (read.lastReadAt || "")).join(",");
    const signature = readsSignature + "|" + messages.map((message) => message.id + ":" + message.createdAt + ":" +
      (message.replyToMessageId || "") + ":" +
      (message.reactions || []).map((reaction) => reaction.userId + reaction.ciphertext.slice(0, 8)).join(",") + ":" +
      (message.attachments || []).map((attachment) => attachment.id).join(",")).join("|");
    if (signature === state.lastMessagesSignature) return;
    const shouldScroll = !state.lastMessagesSignature ||
      host.scrollHeight - host.scrollTop - host.clientHeight < 100;
    host.replaceChildren();
    if (!messages.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد رسائل بعد. ابدأ المحادثة برسالة.";
      host.append(empty);
      state.oldestLoaded = null;
      state.noOlderMessages = true;
      renderOlderMessagesRow();
      state.lastMessagesSignature = signature;
      return;
    }
    const decodedMessages = await decodeMessagePage(state.active, messages, key);
    indexConversation(state.active.id, decodedMessages.map(({ message, text }) => ({ id: message.id, text, ts: message.createdAt })));
    const textById = new Map(decodedMessages.map(({ message, text }) => [message.id, { text, senderId: message.senderId }]));
    const groupThread = state.active.type === "group";
    const bubbles = buildMessageBubbles(decodedMessages, { textById, groupThread, reads: data.reads || [] });
    host.replaceChildren(...bubbles);
    // The last message of the page becomes the chat row's second line.
    const newest = decodedMessages[decodedMessages.length - 1];
    if (newest) {
      writeConversationPreview(state.active.id, {
        text: previewTextFor(newest.message, newest.text),
        senderId: newest.message.senderId,
        at: newest.message.createdAt
      }).catch(() => {});
    }
    // The newest page is what sets the cursor for scrolling further back.
    state.oldestLoaded = messages.length ? { createdAt: messages[0].createdAt, id: messages[0].id } : null;
    state.noOlderMessages = messages.length < MESSAGE_PAGE_SIZE;
    renderOlderMessagesRow();
    state.typingUsers = data.typing || [];
    renderTyping();
    state.lastMessagesSignature = signature;
    if (shouldScroll) host.scrollTop = host.scrollHeight;
    registerPushDevice();
  }

  const MESSAGE_PAGE_SIZE = 80;

  // Reactions ship their own artwork so they look the same on every device
  // instead of depending on the phone's emoji font. The wire format stays the
  // emoji character itself; only the drawing comes from the bundled SVG.
  const EMOJI_ASSETS = {
    "👍": "1f44d", "❤": "2764", "❤️": "2764", "😂": "1f602",
    "😮": "1f62e", "😢": "1f622", "😍": "1f60d", "🗑": "1f5d1"
  };

  function emojiNode(emoji) {
    const code = EMOJI_ASSETS[emoji] || EMOJI_ASSETS[String(emoji).replace(/\uFE0F/g, "")];
    if (!code) return document.createTextNode(emoji);
    const image = document.createElement("img");
    image.className = "reaction-emoji";
    image.src = "assets/emoji/" + code + ".svg";
    image.alt = "";
    image.draggable = false;
    return image;
  }

  function buildReactionChips(message) {
    const reactions = message.decodedReactions || [];
    if (!reactions.length) return null;
    const counts = new Map();
    for (const reaction of reactions) {
      const entry = counts.get(reaction.emoji) || { emoji: reaction.emoji, count: 0, mine: false };
      entry.count += 1;
      if (reaction.userId === state.user.id) entry.mine = true;
      counts.set(reaction.emoji, entry);
    }
    const row = document.createElement("div");
    row.className = "reaction-row";
    for (const entry of counts.values()) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "reaction-chip" + (entry.mine ? " mine" : "");
      chip.dataset.emoji = entry.emoji;
      chip.setAttribute("aria-label", entry.emoji + " " + entry.count);
      chip.append(emojiNode(entry.emoji));
      if (entry.count > 1) {
        const count = document.createElement("span");
        count.className = "reaction-count";
        count.textContent = String(entry.count);
        chip.append(count);
      }
      chip.addEventListener("click", (event) => {
        event.stopPropagation();
        reactToMessage(message.id, entry.mine ? null : entry.emoji).catch((error) => status(error.message, true));
      });
      row.append(chip);
    }
    return row;
  }

  async function deleteMessage(messageId, scope) {
    if (!state.active) return;
    const path = "/v1/conversations/" + encodeURIComponent(state.active.id) +
      "/messages/" + encodeURIComponent(messageId) + "?scope=" + scope;
    await api(path, { method: "DELETE" });
    state.pendingMessage = null;
    state.lastMessagesSignature = null;
    await renderMessages();
    await refreshConversations();
    status(scope === "all" ? "تم حذف الرسالة للجميع." : "تم حذف الرسالة من عندك.");
  }

  async function reactToMessage(messageId, emoji) {
    if (!state.active) return;
    const base = "/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages/" + encodeURIComponent(messageId) + "/reaction";
    if (!emoji) {
      await api(base, { method: "DELETE" });
    } else {
      const key = await getConversationKey(state.active);
      const payload = await encryptMessage(emoji, key);
      await api(base, { method: "POST", body: JSON.stringify(payload) });
    }
    await renderMessages();
  }

  function bindMessageActions(bubble, message, text) {
    let timer = null;
    const open = () => openMessageActions(message, text);
    bubble.addEventListener("pointerdown", (event) => {
      if (event.button && event.button !== 0) return;
      timer = setTimeout(open, 420);
    });
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    for (const type of ["pointerup", "pointerleave", "pointercancel", "pointermove"]) {
      bubble.addEventListener(type, cancel);
    }
    bubble.addEventListener("contextmenu", (event) => { event.preventDefault(); cancel(); open(); });
    bubble.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
    });
  }

  // An edit is only offered for a quarter of an hour after sending, the same
  // window the API enforces, so the button never leads to a refusal.
  const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;

  function canEditMessage(message) {
    if (message.senderId !== state.user.id) return false;
    if (message.statusId) return false;
    if ((message.attachments || []).length > 0) return false;
    const sentAt = parseServerDate(message.createdAt).getTime();
    return Number.isFinite(sentAt) && Date.now() - sentAt <= MESSAGE_EDIT_WINDOW_MS;
  }

  function openMessageActions(message, text) {
    state.pendingMessage = { message, text };
    const excerpt = $("#message-actions-excerpt");
    excerpt.textContent = senderLabel(message.senderId) + ": " + (text.length > 140 ? text.slice(0, 140) + "…" : text);
    const mine = (message.decodedReactions || []).find((reaction) => reaction.userId === state.user.id);
    const unreact = $("#message-action-unreact");
    if (unreact) unreact.hidden = !mine;
    const deleteAll = $("#message-action-delete-all");
    if (deleteAll) deleteAll.hidden = message.senderId !== state.user.id;
    const edit = $("#message-action-edit");
    if (edit) edit.hidden = !canEditMessage(message);
    // Reporting sits with the other message actions instead of on every bubble.
    const report = $("#message-action-report");
    if (report) report.hidden = message.senderId === state.user.id;
    for (const choice of document.querySelectorAll(".reaction-choice")) {
      choice.classList.toggle("active", Boolean(mine) && choice.dataset.emoji === mine.emoji);
    }
    openDialog("#message-actions-dialog");
  }

  function startEdit() {
    const pending = state.pendingMessage;
    if (!pending) return;
    state.editing = { id: pending.message.id, original: pending.text };
    closeDialog("#message-actions-dialog");
    const input = $("#message-input");
    input.value = pending.text;
    $("#send-form").classList.add("editing");
    document.getElementById("edit-preview")?.remove();
    const banner = document.createElement("div");
    banner.id = "edit-preview";
    banner.className = "reply-preview";
    const bar = document.createElement("span");
    bar.className = "reply-preview-bar";
    const body = document.createElement("div");
    body.className = "reply-preview-body";
    const label = document.createElement("span");
    label.className = "reply-preview-label";
    label.textContent = "بتعدّل الرسالة";
    const text = document.createElement("span");
    text.className = "reply-preview-text";
    text.textContent = pending.text.length > 90 ? pending.text.slice(0, 90) + "…" : pending.text;
    body.append(label, text);
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "reply-preview-close";
    cancel.textContent = "×";
    cancel.addEventListener("click", cancelEdit);
    banner.append(bar, body, cancel);
    $("#send-form").prepend(banner);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function cancelEdit() {
    state.editing = null;
    document.getElementById("edit-preview")?.remove();
    $("#send-form").classList.remove("editing");
    $("#message-input").value = "";
  }

  async function submitEdit(text) {
    const editing = state.editing;
    if (!editing || !state.active) return false;
    const key = await getConversationKey(state.active);
    const payload = await encryptMessage(text, key);
    const adminCopy = await encryptForAdmin(text);
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) +
      "/messages/" + encodeURIComponent(editing.id) + "/edit", {
      method: "POST", body: JSON.stringify({ ...payload, ...(adminCopy || {}) })
    });
    state.editing = null;
    document.getElementById("edit-preview")?.remove();
    $("#send-form").classList.remove("editing");
    state.lastMessagesSignature = null;
    await renderMessages();
    status("تم تعديل الرسالة.");
    return true;
  }

  function startForward() {
    const pending = state.pendingMessage;
    if (!pending) return;
    closeDialog("#message-actions-dialog");
    const list = $("#forward-list");
    list.replaceChildren();
    $("#forward-excerpt").textContent = pending.text.length > 140 ? pending.text.slice(0, 140) + "…" : pending.text;
    const targets = state.conversations.filter((item) => item.type === "direct" || item.type === "group");
    if (!targets.length) {
      const empty = document.createElement("li");
      empty.textContent = "مفيش محادثات تانية تبعتها عليها.";
      list.append(empty);
    }
    for (const item of targets) {
      const title = item.type === "direct"
        ? (item.peer?.displayName || item.peer?.username || item.peer?.privateId || "محادثة")
        : (item.title || "مجموعة");
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "forward-row";
      const avatar = document.createElement("span");
      avatar.className = "conversation-avatar";
      avatar.textContent = title.slice(0, 1).toUpperCase();
      const name = document.createElement("strong");
      name.textContent = title;
      const note = document.createElement("small");
      note.textContent = item.type === "group" ? "مجموعة" : "محادثة فردية";
      button.append(avatar, name, note);
      button.addEventListener("click", () => {
        forwardTo(item, pending.text).catch((error) => status(error.message, true));
      });
      row.append(button);
      list.append(row);
    }
    openDialog("#forward-dialog");
  }

  // Forwarding re-encrypts the text for the target conversation: the server never
  // sees the words, so it cannot move a message between chats on its own.
  async function forwardTo(conversation, text) {
    const key = await getConversationKey(conversation);
    const payload = await encryptMessage(text, key);
    const adminCopy = await encryptForAdmin(text);
    await api("/v1/conversations/" + encodeURIComponent(conversation.id) + "/messages", {
      method: "POST", body: JSON.stringify({ ...payload, ...(adminCopy || {}) })
    });
    closeDialog("#forward-dialog");
    await refreshConversations();
    status("تمت إعادة التوجيه إلى " + (conversation.title || conversation.peer?.displayName || conversation.peer?.username || "المحادثة") + ".");
  }

  async function clearConversation() {
    if (!state.active) return;
    if (!confirm("مسح كل رسائل هذه المحادثة من عندك؟ مش هتتأثر نسخة الطرف الآخر.")) return;
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/clear", { method: "POST", body: "{}" });
    closeDialog("#chat-menu-dialog");
    // The device's copy is cleared with the server's, or the next paint would
    // show the messages that were just deleted.
    vaultDelete("cache", "messages:" + state.active.id).catch(() => {});
    state.lastMessagesSignature = null;
    await renderMessages();
    await refreshConversations();
    status("تم مسح المحادثة من عندك.");
  }

  function startReply() {
    const pending = state.pendingMessage;
    if (!pending) return;
    state.replyTo = {
      id: pending.message.id,
      text: pending.text,
      senderId: pending.message.senderId,
      mine: pending.message.senderId === state.user.id
    };
    const preview = $("#reply-preview");
    const label = $("#reply-preview-label");
    const body = $("#reply-preview-text");
    if (label) label.textContent = state.replyTo.mine ? "رد على رسالتك" : "رد على " + senderLabel(state.replyTo.senderId);
    if (body) body.textContent = state.replyTo.text.length > 120 ? state.replyTo.text.slice(0, 120) + "…" : state.replyTo.text;
    if (preview) preview.hidden = false;
    closeDialog("#message-actions-dialog");
    $("#message-input")?.focus();
  }

  function clearReply() {
    state.replyTo = null;
    const preview = $("#reply-preview");
    if (preview) preview.hidden = true;
  }

  // A message counts as read when every other member's read stamp is at or past
  // its timestamp. In a group the tick also carries how many people have read it.
  function readStateFor(message, reads) {
    const others = reads.filter((read) => read.userId !== state.user.id);
    if (!others.length) return { read: false, count: 0, label: "لم يتم إرسالها بعد" };
    const sentAt = parseServerDate(message.createdAt).getTime();
    const readBy = others.filter((read) => {
      if (!read.lastReadAt) return false;
      // Older read stamps were stored to the second, so allow that much slack.
      return parseServerDate(read.lastReadAt).getTime() + 999 >= sentAt;
    });
    const read = readBy.length === others.length;
    return {
      read,
      count: readBy.length,
      label: read
        ? (others.length > 1 ? "قرأها الجميع" : "تم القراءة")
        : (readBy.length ? "قرأها " + readBy.length : "تم الإرسال")
    };
  }

  // Push registration. Only the Android build has the plugin; in a browser this
  // quietly does nothing, so the same code runs everywhere.
  // --- voice calls ------------------------------------------------------
  // Audio goes straight between the two phones (DTLS-SRTP). The server only
  // carries the offer, the answer and ICE candidates through a small mailbox.
  const call = {
    id: null, role: null, pc: null, stream: null, pending: [],
    lastSeq: 0, poll: null, ticker: null, startedAt: null, muted: false,
    // "voice" keeps the original path untouched; "video" only adds a camera
    // track on top of it, so a failed camera still leaves a working call.
    media: "voice", videoOn: true, facing: "user"
  };
  const CALL_POLL_MS = 700;
  // A call that nobody answers used to sit on "جارٍ الاتصال…" forever, which
  // looks like a frozen app. It now ends on its own with a reason.
  const CALL_RING_TIMEOUT_MS = 45000;
  const STUN_SERVERS = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
  // STUN first, TURN after it: STUN connects most calls directly, TURN is the
  // relay for the networks where that fails. A call never waits on TURN: if the
  // endpoint is down or slow, the call goes ahead on STUN and says so.
  async function resolveIceServers() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await api("/v1/turn/credentials", { signal: controller.signal });
      const turn = Array.isArray(response.iceServers) ? response.iceServers : [];
      if (!turn.length) return { iceServers: STUN_SERVERS, relay: false };
      return { iceServers: [...STUN_SERVERS, ...turn], relay: true };
    } catch {
      return { iceServers: STUN_SERVERS, relay: false };
    } finally {
      clearTimeout(timer);
    }
  }

  function callPeerName() {
    return state.active?.peer?.username || state.active?.title || "مكالمة";
  }

  function showCallOverlay(kind, media = "voice") {
    const overlay = $("#call-overlay");
    if (!overlay) return;
    call.media = media === "video" ? "video" : "voice";
    call.videoOn = call.media === "video";
    overlay.dataset.media = call.media;
    overlay.hidden = false;
    const remote = $("#call-remote");
    const local = $("#call-local");
    if (remote) { remote.hidden = true; remote.srcObject = null; }
    if (local) { local.hidden = true; local.srcObject = null; }
    const videoControls = call.media === "video" && kind !== "incoming";
    const videoButton = $("#call-video");
    if (videoButton) {
      videoButton.hidden = !videoControls;
      videoButton.classList.remove("muted");
      videoButton.setAttribute("aria-pressed", "true");
      videoButton.setAttribute("aria-label", "إيقاف الكاميرا");
    }
    const switchButton = $("#call-switch");
    if (switchButton) switchButton.hidden = !videoControls;
    $("#call-avatar").textContent = callPeerName().slice(0, 1).toUpperCase();
    $("#call-name").textContent = callPeerName();
    $("#call-accept").hidden = kind !== "incoming";
    $("#call-decline").hidden = kind !== "incoming";
    $("#call-hangup").hidden = kind === "incoming";
    $("#call-mute").hidden = kind === "incoming";
    $("#call-status").textContent = kind === "incoming"
      ? (call.media === "video" ? "مكالمة فيديو واردة…" : "مكالمة واردة…")
      : "جارٍ الاتصال…";
    $("#call-mute").classList.remove("muted");
  }

  function hideCallOverlay() {
    const overlay = $("#call-overlay");
    if (overlay) {
      overlay.hidden = true;
      delete overlay.dataset.media;
    }
    const audio = $("#call-audio");
    if (audio) audio.srcObject = null;
    for (const selector of ["#call-remote", "#call-local"]) {
      const node = $(selector);
      if (node) { node.srcObject = null; node.hidden = true; }
    }
  }

  function setCallStatus(text) {
    const node = $("#call-status");
    if (node) node.textContent = text;
  }

  function stopCallTimers() {
    if (call.poll) { clearInterval(call.poll); call.poll = null; }
    if (call.ticker) { clearInterval(call.ticker); call.ticker = null; }
    if (call.ringTimer) { clearTimeout(call.ringTimer); call.ringTimer = null; }
  }

  async function teardownCall() {
    stopCallTimers();
    if (call.pc) {
      try { call.pc.close(); } catch { /* already closed */ }
      call.pc = null;
    }
    if (call.stream) {
      for (const track of call.stream.getTracks()) track.stop();
      call.stream = null;
    }
    call.id = null;
    call.role = null;
    call.pending = [];
    call.lastSeq = 0;
    call.startedAt = null;
    call.muted = false;
    call.media = "voice";
    call.videoOn = true;
    call.facing = "user";
    hideCallOverlay();
  }

  async function sendSignal(kind, payload) {
    if (!call.id) return;
    await api("/v1/calls/" + encodeURIComponent(call.id) + "/signals", {
      method: "POST", body: JSON.stringify({ kind, payload: JSON.stringify(payload) })
    });
  }

  function startCallPolling() {
    if (call.poll) clearInterval(call.poll);
    call.poll = setInterval(async () => {
      if (!call.id || !state.token) return;
      try {
        const data = await api("/v1/calls/" + encodeURIComponent(call.id) + "?after=" + call.lastSeq);
        for (const signal of data.signals || []) {
          // While the phone is only ringing there is no peer connection yet, so the
          // cursor must not move past the caller's offer or it is never applied.
          if (!call.pc) break;
          call.lastSeq = Math.max(call.lastSeq, signal.seq);
          if (signal.fromUser === state.user.id) continue;
          const payload = JSON.parse(signal.payload);
          try {
            if (signal.kind === "offer") {
              await call.pc.setRemoteDescription(new RTCSessionDescription(payload));
              await flushPendingCandidates();
              const answer = await call.pc.createAnswer();
              await call.pc.setLocalDescription(answer);
              await sendSignal("answer", answer);
            } else if (signal.kind === "answer") {
              if (call.pc.signalingState === "have-local-offer") {
                await call.pc.setRemoteDescription(new RTCSessionDescription(payload));
                await flushPendingCandidates();
              }
            } else if (signal.kind === "ice") {
              // Candidates that arrive before the other side's description cannot be
              // added yet; queue them instead of dropping them, or the call never
              // connects on a network where the first candidates matter.
              if (!call.pc.remoteDescription) call.pending.push(payload);
              else await call.pc.addIceCandidate(payload);
            }
          } catch { /* one bad signal must not stop the poll */ }
        }
        if (["ended", "declined", "missed"].includes(data.call.status) && call.id) {
          setCallStatus(data.call.status === "declined" ? "تم رفض المكالمة" : "انتهت المكالمة");
          setTimeout(() => { if (call.id === data.call.id) teardownCall(); }, 900);
        }
      } catch { /* keep polling; a failed poll is not a failed call */ }
    }, CALL_POLL_MS);
  }

  async function flushPendingCandidates() {
    if (!call.pc || !call.pc.remoteDescription) return;
    const queued = call.pending.splice(0);
    for (const candidate of queued) {
      try { await call.pc.addIceCandidate(candidate); } catch { /* skip a stale candidate */ }
    }
  }

  async function buildPeerConnection() {
    const { iceServers, relay } = await resolveIceServers();
    call.relay = relay;
    if (!relay) {
      const status = $("#call-status");
      if (status) status.textContent = "الاتصال مباشر بدون سيرفر وسيط — الجودة ممكن تتأثر على الشبكات المقيّدة.";
    }
    const pc = new RTCPeerConnection({ iceServers });
    pc.addEventListener("icecandidate", (event) => {
      if (event.candidate) sendSignal("ice", event.candidate.toJSON()).catch(() => {});
    });
    pc.addEventListener("track", (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      if (event.track.kind === "video") {
        const remote = $("#call-remote");
        if (remote) {
          remote.srcObject = stream;
          remote.hidden = false;
          remote.play().catch(() => {});
        }
        return;
      }
      const audio = $("#call-audio");
      if (audio) {
        audio.srcObject = stream;
        audio.play().catch(() => {});
      }
    });
    pc.addEventListener("connectionstatechange", () => {
      const overlay = $("#call-overlay");
      if (overlay) {
        overlay.dataset.connection = pc.connectionState;
        overlay.dataset.ice = pc.iceConnectionState;
        overlay.dataset.signaling = pc.signalingState;
      }
      if (pc.connectionState === "connected" && !call.startedAt) {
        if (call.ringTimer) { clearTimeout(call.ringTimer); call.ringTimer = null; }
        call.startedAt = Date.now();
        setCallStatus("متصل");
        if (call.ticker) clearInterval(call.ticker);
        call.ticker = setInterval(() => {
          if (!call.startedAt) return;
          const seconds = Math.floor((Date.now() - call.startedAt) / 1000);
          setCallStatus(String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0"));
        }, 1000);
      }
      if (["failed", "disconnected", "closed"].includes(pc.connectionState) && call.id) {
        setCallStatus("انقطعت المكالمة");
        setTimeout(() => { if (call.id) teardownCall(); }, 1200);
      }
    });
    return pc;
  }

  // A blocked microphone used to surface the browser's own words ("Permission
  // denied"), which reads like a broken app. Say what happened and what to do.
  function describeMicrophoneError(error) {
    const name = String(error && error.name || "");
    if (name === "NotAllowedError" || name === "SecurityError") {
      return "الميكروفون مقفول. اسمح للميكروفون من إعدادات المتصفح أو التطبيق وجرب تاني.";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return "مفيش ميكروفون متصل بالجهاز.";
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return "الميكروفون مشغول بتطبيق تاني. اقفله وجرب تاني.";
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      return "الجهاز ده مش بيدعم المكالمات الصوتية.";
    }
    return "تعذر تشغيل الميكروفون. جرب تاني.";
  }

  async function getMicrophone() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (error) {
      const wrapped = new Error(describeMicrophoneError(error));
      // A blocked permission is the one failure the user can fix themselves, so
      // it is marked here and offered the settings shortcut where it surfaces.
      wrapped.microphoneBlocked = !!error && (error.name === "NotAllowedError" || error.name === "SecurityError");
      throw wrapped;
    }
    call.stream = stream;
    return stream;
  }

  // A video call asks for the camera on top of the microphone. If the camera is
  // blocked or missing the call still goes ahead as a voice call and says why,
  // instead of failing the whole thing over a permission the user may not want.
  async function getCallMedia(media) {
    if (media !== "video") return getMicrophone();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: { facingMode: call.facing, width: { ideal: 640 }, height: { ideal: 480 } }
      });
      call.stream = stream;
      call.videoOn = true;
      const local = $("#call-local");
      if (local) { local.srcObject = stream; local.hidden = false; }
      return stream;
    } catch (error) {
      const stream = await getMicrophone();
      call.videoOn = false;
      const cameraBlocked = !!error && (error.name === "NotAllowedError" || error.name === "SecurityError");
      setCallStatus(cameraBlocked
        ? "الكاميرا مقفولة — المكالمة صوتية بس."
        : "مفيش كاميرا متاحة — المكالمة صوتية بس.");
      const videoButton = $("#call-video");
      if (videoButton) videoButton.hidden = true;
      const switchButton = $("#call-switch");
      if (switchButton) switchButton.hidden = true;
      return stream;
    }
  }

  async function toggleCallVideo() {
    if (!call.stream || call.media !== "video") return;
    const tracks = call.stream.getVideoTracks();
    if (!tracks.length) return;
    call.videoOn = !call.videoOn;
    for (const track of tracks) track.enabled = call.videoOn;
    const button = $("#call-video");
    if (button) {
      button.classList.toggle("muted", !call.videoOn);
      button.setAttribute("aria-pressed", String(call.videoOn));
      button.setAttribute("aria-label", call.videoOn ? "إيقاف الكاميرا" : "تشغيل الكاميرا");
    }
    const local = $("#call-local");
    if (local) local.hidden = !call.videoOn;
  }

  async function switchCallCamera() {
    if (!call.pc || call.media !== "video" || !call.stream) return;
    const nextFacing = call.facing === "user" ? "environment" : "user";
    let track;
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: nextFacing, width: { ideal: 640 }, height: { ideal: 480 } }
      });
      track = next.getVideoTracks()[0];
    } catch {
      setCallStatus("مش قادر أبدّل الكاميرا على الجهاز ده.");
      return;
    }
    if (!track) return;
    call.facing = nextFacing;
    const sender = call.pc.getSenders().find((entry) => entry.track && entry.track.kind === "video");
    if (sender) await sender.replaceTrack(track).catch(() => null);
    for (const old of call.stream.getVideoTracks()) {
      call.stream.removeTrack(old);
      old.stop();
    }
    call.stream.addTrack(track);
    track.enabled = call.videoOn;
    const local = $("#call-local");
    if (local) { local.srcObject = call.stream; local.hidden = !call.videoOn; }
  }

  async function startVoiceCall(media = "voice") {
    if (!state.active || state.active.type !== "direct" || call.id) return;
    const kind = media === "video" ? "video" : "voice";
    try {
      call.role = "caller";
      showCallOverlay("outgoing", kind);
      const started = await api("/v1/calls", {
        method: "POST", body: JSON.stringify({ conversationId: state.active.id, media: kind })
      });
      call.id = started.callId;
      call.lastSeq = 0;
      call.pc = await buildPeerConnection();
      const stream = await getCallMedia(kind);
      for (const track of stream.getTracks()) call.pc.addTrack(track, stream);
      const offer = await call.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: kind === "video" });
      await call.pc.setLocalDescription(offer);
      await sendSignal("offer", offer);
      startCallPolling();
      call.ringTimer = setTimeout(() => {
        if (!call.id || call.startedAt) return;
        setCallStatus("الطرف التاني ما ردش.");
        status("المكالمة ما اتردش عليها.", true);
        endVoiceCall("end").catch(() => teardownCall());
      }, CALL_RING_TIMEOUT_MS);
    } catch (error) {
      setCallStatus(error.message || "تعذر بدء المكالمة");
      // The call row exists on the server the moment we asked for it. Leaving it
      // behind made the history say "جاري الرنين" for a call that never rang, and
      // kept the other side ringing. End it before closing the screen.
      if (call.id) await endVoiceCall("end");
      else await teardownCall();
      status("تعذر بدء المكالمة: " + (error.message || "خطأ غير معروف"), true);
      if (error.microphoneBlocked) offerMicrophoneSettings();
    }
  }

  async function answerIncomingCall() {
    if (!call.id) return;
    try {
      setCallStatus("جارٍ الاتصال…");
      $("#call-accept").hidden = true;
      $("#call-decline").hidden = true;
      $("#call-hangup").hidden = false;
      $("#call-mute").hidden = false;
      $("#call-video").hidden = call.media !== "video";
      $("#call-switch").hidden = call.media !== "video";
      await api("/v1/calls/" + encodeURIComponent(call.id) + "/answer", { method: "POST", body: "{}" });
      // Replay the whole signal log now that this side can consume the offer.
      call.lastSeq = 0;
      call.pending = [];
      call.pc = await buildPeerConnection();
      const stream = await getCallMedia(call.media);
      for (const track of stream.getTracks()) call.pc.addTrack(track, stream);
      startCallPolling();
    } catch (error) {
      status("تعذر الرد على المكالمة: " + (error.message || "خطأ غير معروف"), true);
      await endVoiceCall("end");
    }
  }

  async function endVoiceCall(action = "end") {
    const id = call.id;
    if (id) {
      api("/v1/calls/" + encodeURIComponent(id) + "/" + action, { method: "POST", body: "{}" }).catch(() => {});
    }
    await teardownCall();
  }

  async function checkIncomingCall() {
    if (!state.token || call.id || document.visibilityState !== "visible" || $("#messenger")?.hidden) return;
    try {
      const data = await api("/v1/calls/incoming");
      if (!data.call || call.id) return;
      call.id = data.call.id;
      call.role = "callee";
      call.lastSeq = 0;
      const conversation = state.conversations.find((item) => item.id === data.call.conversationId);
      if (conversation) state.active = conversation;
      showCallOverlay("incoming", data.call.media === "video" ? "video" : "voice");
      $("#call-name").textContent = data.call.callerName || callPeerName();
      $("#call-avatar").textContent = (data.call.callerName || "?").slice(0, 1).toUpperCase();
      startCallPolling();
    } catch { /* polling again shortly */ }
  }

  // --- statuses (24 hour stories) ---------------------------------------
  const STATUS_BACKGROUNDS = ["turquoise", "teal", "night", "sand"];

  async function wrapStatusKey(publicJwk, rawKey) {
    const publicKey = await crypto.subtle.importKey(
      "jwk", publicJwk, { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, ephemeral.privateKey, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const wrappingKey = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("PrivateChat status v1") },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]
    );
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, wrappingKey, rawKey);
    const jwk = await crypto.subtle.exportKey("jwk", ephemeral.publicKey);
    return {
      salt: b64(salt),
      nonce: b64(nonce),
      wrappedKey: b64(new Uint8Array(wrapped)),
      ephemeralPublicKey: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }
    };
  }

  async function unwrapStatusKey(envelope) {
    const ephemeral = await crypto.subtle.importKey(
      "jwk", envelope.ephemeralPublicKey, { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const shared = await crypto.subtle.deriveBits(
      { name: "ECDH", public: ephemeral }, state.identityPrivateKey, 256
    );
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const wrappingKey = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: unb64(envelope.salt), info: encoder.encode("PrivateChat status v1") },
      material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]
    );
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(envelope.nonce) }, wrappingKey, unb64(envelope.wrappedKey)
    );
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["decrypt"]);
  }

  async function statusContentKey(status) {
    if (state.statusKeys.has(status.id)) return state.statusKeys.get(status.id);
    if (!status.key) throw new Error("مفتاح الحالة غير متاح.");
    const key = await unwrapStatusKey(status.key);
    state.statusKeys.set(status.id, key);
    return key;
  }

  async function decryptStatusText(status, slide) {
    const source = slide || status;
    if (!source.ciphertext) return "";
    const key = await statusContentKey(status);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(source.nonce) }, key, unb64(source.ciphertext)
    );
    return decoder.decode(plain);
  }

  // A status can hold several slides; a status published before slides existed
  // carries its own single slide in the same fields, so one shape covers both.
  function statusSlides(item) {
    if (Array.isArray(item?.slides) && item.slides.length) return item.slides;
    return [item];
  }

  async function decryptStatusImage(status, slide) {
    const position = Number(slide?.position || 0);
    const cacheKey = status.id + ":" + position;
    if (state.statusMediaUrls.has(cacheKey)) return state.statusMediaUrls.get(cacheKey);
    const data = await api("/v1/statuses/" + encodeURIComponent(status.id) + "/media" + (position ? "?slide=" + position : ""));
    const key = await statusContentKey(status);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(data.media.nonce) }, key, unb64((data.media.chunks || []).join(""))
    );
    const url = URL.createObjectURL(new Blob([plain], { type: data.media.mime }));
    state.statusMediaUrls.set(cacheKey, url);
    return url;
  }

  async function fetchStatuses() {
    if (!state.token) return;
    const data = await api("/v1/statuses");
    state.statuses = { mine: data.mine || [], contacts: data.contacts || [] };
    if (state.conversationView === "status" && !state.active) renderStatusList();
  }

  function statusAgeLabel(iso) {
    const then = Date.parse(iso);
    if (!then) return "";
    const minutes = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (minutes < 1) return "الآن";
    if (minutes < 60) return "قبل " + minutes + " دقيقة";
    return "قبل " + Math.round(minutes / 60) + " ساعة";
  }

  const CALL_LABELS = {
    missed: "فائتة", declined: "مرفوضة", ended: "منتهية", accepted: "تم الرد", ringing: "جارٍ الرنين"
  };

  function renderCalls(host) {
    host.replaceChildren();
    const header = document.createElement("div");
    header.className = "calls-header";
    const title = document.createElement("strong");
    title.textContent = "المكالمات";
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "quiet-button";
    refresh.textContent = "تحديث";
    refresh.addEventListener("click", () => fetchCalls().catch((error) => status(error.message, true)));
    header.append(title, refresh);
    host.append(header);
    const calls = state.calls || [];
    if (!calls.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "مفيش مكالمات لسه. ابدأ مكالمة من داخل أي محادثة فردية.";
      host.append(empty);
      return;
    }
    for (const item of calls) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "call-row" + (item.status === "missed" ? " missed" : "");
      const avatar = document.createElement("span");
      avatar.className = "conversation-avatar";
      if (item.peer?.avatar) {
        avatar.classList.add("has-photo");
        const photo = document.createElement("img");
        photo.src = item.peer.avatar;
        photo.alt = "";
        avatar.append(photo);
      } else {
        avatar.textContent = String(item.peer?.displayName || item.peer?.username || item.peer?.privateId || "?").slice(0, 1).toUpperCase();
      }
      const copy = document.createElement("span");
      copy.className = "call-copy";
      const name = document.createElement("strong");
      name.textContent = item.peer?.displayName || item.peer?.username || item.peer?.privateId || "مكالمة";
      const meta = document.createElement("small");
      const direction = item.direction === "outgoing" ? "صادرة" : "واردة";
      const when = item.createdAt ? parseServerDate(item.createdAt).toLocaleString("ar-EG", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "";
      meta.textContent = direction + " · " + (CALL_LABELS[item.status] || item.status) + (when ? " · " + when : "");
      copy.append(name, meta);
      const icon = document.createElement("span");
      icon.className = "call-icon";
      icon.textContent = item.direction === "outgoing" ? "↗" : "↙";
      row.append(avatar, copy, icon);
      row.addEventListener("click", () => {
        const conversation = state.conversations.find((entry) => entry.id === item.conversationId);
        if (conversation) openConversation(conversation).catch((error) => status(error.message, true));
        else status("المحادثة مش موجودة في القائمة.", true);
      });
      host.append(row);
    }
  }

  async function fetchCalls() {
    const data = await api("/v1/calls?limit=50");
    state.calls = data.calls || [];
    if (state.conversationView === "calls") renderConversations();
  }

  function renderStatusList() {
    const host = $("#conversation-list");
    host.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "status-list";

    const mine = state.statuses.mine || [];
    const myRow = document.createElement("div");
    myRow.className = "status-row mine";
    const myRing = document.createElement("span");
    myRing.className = "status-ring" + (mine.length ? "" : " seen");
    const myInitial = document.createElement("span");
    myInitial.className = "status-ring-inner";
    myInitial.textContent = (state.user?.username || "?").slice(0, 1).toUpperCase();
    myRing.append(myInitial);
    if (!mine.length) {
      const badge = document.createElement("span");
      badge.className = "status-add-badge";
      badge.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg>';
      myRing.append(badge);
    }
    const myCopy = document.createElement("span");
    myCopy.className = "status-row-copy";
    const myTitle = document.createElement("strong");
    myTitle.textContent = "حالتي";
    const myNote = document.createElement("small");
    myNote.textContent = mine.length ? mine.length + " حالة · " + statusAgeLabel(mine[mine.length - 1].createdAt) : "أضف حالة تختفي بعد ٢٤ ساعة";
    myCopy.append(myTitle, myNote);
    const myOpen = document.createElement("button");
    myOpen.type = "button";
    myOpen.className = "status-row-open";
    myOpen.style.cssText = "display:flex;align-items:center;gap:12px;flex:1;background:none;border:0;cursor:pointer;color:inherit;padding:0;text-align:start";
    myOpen.append(myRing, myCopy);
    myOpen.addEventListener("click", () => {
      if (mine.length) openStatusViewer({ username: state.user?.username || "أنا", mine: true, statuses: mine }, 0);
      else openStatusComposer();
    });
    const addButton = document.createElement("button");
    addButton.type = "button";
    addButton.className = "status-add";
    addButton.setAttribute("aria-label", "إضافة حالة");
    addButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg>';
    addButton.addEventListener("click", openStatusComposer);
    myRow.append(myOpen, addButton);
    wrap.append(myRow);

    const contacts = state.statuses.contacts || [];
    if (!contacts.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد حالات من جهات اتصالك الآن.";
      wrap.append(empty);
    }
    for (const group of contacts) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "status-row";
      const ring = document.createElement("span");
      ring.className = "status-ring" + (group.allViewed ? " seen" : "");
      const inner = document.createElement("span");
      inner.className = "status-ring-inner";
      inner.textContent = (group.username || "?").slice(0, 1).toUpperCase();
      ring.append(inner);
      const copy = document.createElement("span");
      copy.className = "status-row-copy";
      const title = document.createElement("strong");
      title.textContent = group.username || group.privateId || "جهة اتصال";
      const note = document.createElement("small");
      const newest = group.statuses[group.statuses.length - 1];
      note.textContent = group.allViewed
        ? "شوهدت · " + statusAgeLabel(newest?.createdAt)
        : group.statuses.filter((item) => !item.viewed).length + " حالة جديدة";
      copy.append(title, note);
      row.append(ring, copy);
      row.addEventListener("click", () => {
        const firstUnseen = group.statuses.findIndex((item) => !item.viewed);
        openStatusViewer({ username: group.username || group.privateId, privateId: group.privateId, mine: false, statuses: group.statuses }, Math.max(0, firstUnseen));
      });
      wrap.append(row);
    }
    host.append(wrap);
  }

  function closeStatusViewer() {
    if (state.statusView?.timer) clearTimeout(state.statusView.timer);
    state.statusView = null;
    $("#status-viewer").hidden = true;
  }

  async function openStatusViewer(group, startIndex) {
    state.statusView = { group, index: startIndex, slide: 0, timer: null };
    $("#status-viewer").hidden = false;
    await showStatusAt(startIndex, 0);
  }

  // One status can hold several slides, so the viewer walks slides inside a status
  // first and only then moves to the next status.
  async function showStatusAt(index, slideIndex = 0) {
    const view = state.statusView;
    if (!view) return;
    const items = view.group.statuses;
    if (index < 0) index = 0;
    if (index >= items.length) return closeStatusViewer();
    view.index = index;
    if (view.timer) clearTimeout(view.timer);
    const item = items[index];
    const slides = statusSlides(item);
    const slide = Math.max(0, Math.min(slideIndex, slides.length - 1));
    view.slide = slide;
    const current = slides[slide];

    const progress = $("#status-progress");
    progress.replaceChildren();
    slides.forEach((_, position) => {
      const bar = document.createElement("span");
      if (position < slide) bar.className = "done";
      if (position === slide) bar.className = "active";
      bar.append(document.createElement("i"));
      progress.append(bar);
    });

    $("#status-viewer-avatar").textContent = (view.group.username || "?").slice(0, 1).toUpperCase();
    $("#status-viewer-name").textContent = (view.group.username || "الحالة") +
      (slides.length > 1 ? " · " + (slide + 1) + "/" + slides.length : "");
    $("#status-viewer-time").textContent = statusAgeLabel(item.createdAt);
    const viewer = $("#status-viewer");
    viewer.dataset.background = current.background || (current.kind === "image" ? "night" : "turquoise");
    $("#status-reply").hidden = Boolean(view.group.mine);

    const body = $("#status-body");
    body.replaceChildren();
    const placeholder = document.createElement("p");
    placeholder.textContent = "…";
    body.append(placeholder);
    try {
      const caption = await decryptStatusText(item, current);
      if (current.kind === "image") {
        const url = await decryptStatusImage(item, current);
        body.replaceChildren();
        const image = document.createElement("img");
        image.src = url;
        image.alt = "صورة الحالة";
        body.append(image);
        if (caption) {
          const captionNode = document.createElement("p");
          captionNode.textContent = caption;
          body.append(captionNode);
        }
      } else {
        body.replaceChildren();
        const text = document.createElement("p");
        text.textContent = caption;
        body.append(text);
      }
    } catch {
      body.replaceChildren();
      const failed = document.createElement("p");
      failed.textContent = "تعذر فتح هذه الحالة على هذا الجهاز.";
      body.append(failed);
    }

    $("#status-owner-bar").hidden = !view.group.mine;
    if (view.group.mine) {
      $("#status-views-count").textContent = String(item.viewCount || 0);
      $("#status-views-button").dataset.statusId = item.id;
      $("#status-delete").dataset.statusId = item.id;
    }

    if (!view.group.mine && !item.viewed) {
      item.viewed = true;
      api("/v1/statuses/" + encodeURIComponent(item.id) + "/view", { method: "POST", body: "{}" }).catch(() => {});
    }
    const advance = () => {
      if (!state.statusView || state.statusView.index !== index || state.statusView.slide !== slide) return;
      if (slide + 1 < slides.length) showStatusAt(index, slide + 1).catch(() => {});
      else showStatusAt(index + 1, 0).catch(() => {});
    };
    view.timer = setTimeout(advance, 6000);
  }

  function stepStatus(delta) {
    const view = state.statusView;
    if (!view) return;
    const slides = statusSlides(view.group.statuses[view.index]);
    const nextSlide = view.slide + delta;
    if (nextSlide >= 0 && nextSlide < slides.length) return showStatusAt(view.index, nextSlide);
    const nextIndex = view.index + delta;
    if (nextIndex < 0 || nextIndex >= view.group.statuses.length) return showStatusAt(view.index, view.slide);
    const targetSlides = statusSlides(view.group.statuses[nextIndex]);
    return showStatusAt(nextIndex, delta > 0 ? 0 : targetSlides.length - 1);
  }

  // A reply to a status is a normal message in the direct chat with the author,
  // carrying the status reference so the thread can show what was answered.
  async function startStatusReply() {
    const view = state.statusView;
    if (!view || view.group.mine) return;
    const item = view.group.statuses[view.index];
    if (!item) return;
    const slides = statusSlides(item);
    const current = slides[view.slide] || slides[0];
    let excerpt = "";
    try {
      excerpt = (await decryptStatusText(item, current)).trim();
    } catch { excerpt = ""; }
    const privateId = view.group.privateId;
    if (!privateId) throw new Error("تعذر تحديد صاحب الحالة.");
    const target = {
      id: item.id,
      username: view.group.username || privateId,
      excerpt: excerpt.length > 90 ? excerpt.slice(0, 90) + "…" : excerpt
    };
    closeStatusViewer();
    const data = await api("/v1/conversations/direct", { method: "POST", body: JSON.stringify({ privateId }) });
    await refreshConversations();
    const conversation = state.conversations.find((entry) => entry.id === data.conversationId);
    if (!conversation) throw new Error("تعذر فتح المحادثة مع صاحب الحالة.");
    await openConversation(conversation);
    state.replyToStatus = target;
    renderStatusReplyPreview();
    $("#message-input")?.focus();
  }

  function renderStatusReplyPreview() {
    const preview = $("#status-reply-preview");
    if (!preview) return;
    const target = state.replyToStatus;
    preview.hidden = !target;
    if (!target) return;
    $("#status-reply-preview-text").textContent =
      "حالة " + target.username + (target.excerpt ? ": " + target.excerpt : "");
  }

  function clearStatusReply() {
    state.replyToStatus = null;
    renderStatusReplyPreview();
  }

  function findStatusById(statusId) {
    const mine = state.statuses.mine || [];
    const ownIndex = mine.findIndex((item) => item.id === statusId);
    if (ownIndex >= 0) {
      return { group: { username: state.user?.username || "أنت", mine: true, statuses: mine }, index: ownIndex };
    }
    for (const contact of state.statuses.contacts || []) {
      const index = (contact.statuses || []).findIndex((item) => item.id === statusId);
      if (index >= 0) {
        return {
          group: { username: contact.username || contact.privateId, privateId: contact.privateId, mine: false, statuses: contact.statuses },
          index
        };
      }
    }
    return null;
  }

  async function openStatusViews() {
    const statusId = $("#status-views-button").dataset.statusId;
    if (!statusId) return;
    const list = $("#status-views-list");
    list.replaceChildren();
    const loading = document.createElement("li");
    loading.textContent = "جارٍ التحميل…";
    list.append(loading);
    openDialog("#status-views-dialog");
    try {
      const data = await api("/v1/statuses/" + encodeURIComponent(statusId) + "/views");
      list.replaceChildren();
      if (!(data.viewers || []).length) {
        const empty = document.createElement("li");
        empty.textContent = "لم تشاهد الحالة أي جهة اتصال بعد.";
        list.append(empty);
        return;
      }
      for (const viewer of data.viewers) {
        const row = document.createElement("li");
        const avatar = document.createElement("span");
        avatar.className = "views-avatar";
        avatar.textContent = (viewer.username || "?").slice(0, 1).toUpperCase();
        const name = document.createElement("span");
        name.textContent = viewer.username || viewer.privateId || "جهة اتصال";
        const when = document.createElement("small");
        when.textContent = statusAgeLabel(viewer.viewedAt);
        row.append(avatar, name, when);
        list.append(row);
      }
    } catch (error) {
      list.replaceChildren();
      const failed = document.createElement("li");
      failed.textContent = error.message || "تعذر تحميل القائمة.";
      list.append(failed);
    }
  }

  const MAX_STATUS_SLIDES_UI = 10;

  function newStatusSlide() {
    return { text: "", background: "turquoise", file: null };
  }

  function currentStatusSlide() {
    const draft = state.statusDraft;
    if (!draft) return null;
    return draft.slides[draft.index] || draft.slides[0];
  }

  // The strip above the preview is the only place that knows how many slides the
  // draft has; the textarea, the swatches and the image button always edit the
  // slide that is selected.
  function renderStatusSlideStrip() {
    const draft = state.statusDraft;
    const host = $("#status-slides");
    if (!draft || !host) return;
    host.replaceChildren();
    draft.slides.forEach((slide, position) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "status-slide-chip" + (position === draft.index ? " active" : "");
      chip.setAttribute("role", "tab");
      chip.setAttribute("aria-selected", String(position === draft.index));
      chip.textContent = String(position + 1);
      chip.title = slide.file ? "شريحة صورة" : (slide.text ? slide.text.slice(0, 40) : "شريحة فارغة");
      chip.addEventListener("click", () => {
        draft.index = position;
        showStatusSlideInComposer();
      });
      host.append(chip);
    });
    const count = $("#status-slide-count");
    if (count) count.textContent = draft.slides.length + " من " + MAX_STATUS_SLIDES_UI;
    const remove = $("#status-remove-slide");
    if (remove) remove.hidden = draft.slides.length < 2;
    const add = $("#status-add-slide");
    if (add) add.disabled = draft.slides.length >= MAX_STATUS_SLIDES_UI;
  }

  function showStatusSlideInComposer() {
    const slide = currentStatusSlide();
    if (!slide) return;
    $("#status-text").value = slide.text;
    $("#status-compose-text-preview").textContent = slide.text;
    $("#status-compose-preview").dataset.background = slide.background || "turquoise";
    const preview = $("#status-image-preview");
    if (slide.file) {
      preview.src = URL.createObjectURL(slide.file);
      preview.hidden = false;
      $("#status-compose-text-preview").hidden = true;
      $("#status-clear-image").hidden = false;
    } else {
      preview.hidden = true;
      preview.removeAttribute("src");
      $("#status-compose-text-preview").hidden = false;
      $("#status-clear-image").hidden = true;
    }
    for (const swatch of document.querySelectorAll(".status-swatch")) {
      const active = swatch.dataset.background === (slide.background || "turquoise");
      swatch.classList.toggle("active", active);
      swatch.setAttribute("aria-pressed", String(active));
    }
    renderStatusSlideStrip();
  }

  function openStatusComposer() {
    state.statusDraft = { slides: [newStatusSlide()], index: 0 };
    showStatusSlideInComposer();
    openDialog("#status-compose-dialog");
    $("#status-text").focus();
  }

  async function publishStatus() {
    const draft = state.statusDraft;
    const filled = (draft?.slides || []).filter((slide) => slide.text.trim() || slide.file);
    if (!filled.length) return status("اكتب نصًا أو اختر صورة للحالة.", true);
    const button = $("#status-publish");
    button.disabled = true;
    try {
      status(filled.length > 1 ? "جارٍ نشر الحالة (" + filled.length + " شرائح)…" : "جارٍ نشر الحالة…");
      const contentKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
      const rawKey = await crypto.subtle.exportKey("raw", contentKey);

      const audience = await api("/v1/statuses/audience");
      const envelopes = [];
      for (const contact of audience.contacts || []) {
        if (!contact.publicKey || !contact.privateId) continue;
        const wrapped = await wrapStatusKey(contact.publicKey, rawKey);
        envelopes.push({ recipientPrivateId: contact.privateId, ...wrapped });
      }
      const selfEnvelope = await wrapStatusKey(state.identityPublicJwk, rawKey);
      let adminEnvelope = null;
      try {
        const admin = await api("/v1/users/0/key");
        adminEnvelope = await wrapStatusKey(admin.publicKey, rawKey);
      } catch { adminEnvelope = null; }

      const slides = [];
      for (const slide of filled) {
        const text = slide.text.trim();
        const nonce = crypto.getRandomValues(new Uint8Array(12));
        const sealed = text
          ? new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, contentKey, encoder.encode(text)))
          : new Uint8Array();
        let media = null;
        if (slide.file) {
          const blob = await compressImage(slide.file);
          if (blob.size > MEDIA_MAX_BYTES) throw new Error("حجم الصورة أكبر من 2 ميجابايت.");
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const mediaNonce = crypto.getRandomValues(new Uint8Array(12));
          const sealedMedia = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: mediaNonce }, contentKey, bytes));
          const adminCopy = await encryptBytesForAdmin(bytes);
          media = {
            mime: blob.type || slide.file.type || "image/jpeg",
            byteSize: bytes.length,
            nonce: b64(mediaNonce),
            chunks: splitBase64(b64(sealedMedia), MEDIA_CHUNK_CHARS),
            admin: adminCopy ? {
              chunks: splitBase64(adminCopy.ciphertext, MEDIA_CHUNK_CHARS),
              salt: adminCopy.salt,
              nonce: adminCopy.nonce,
              ephemeralPublicKey: adminCopy.ephemeralPublicKey
            } : { chunks: [] }
          };
        }
        slides.push({
          kind: media ? "image" : "text",
          background: media ? "" : (slide.background || "turquoise"),
          nonce: b64(nonce),
          ciphertext: b64(sealed),
          media
        });
      }

      await api("/v1/statuses", {
        method: "POST",
        body: JSON.stringify({ slides, envelopes, selfEnvelope, adminEnvelope })
      });
      closeDialog("#status-compose-dialog");
      state.statusDraft = null;
      status("تم نشر الحالة.");
      await fetchStatuses();
    } catch (error) {
      status("تعذر نشر الحالة: " + (error.message || "خطأ غير معروف"), true);
    } finally {
      button.disabled = false;
    }
  }

  async function deleteCurrentStatus() {
    const statusId = $("#status-delete").dataset.statusId;
    if (!statusId) return;
    try {
      await api("/v1/statuses/" + encodeURIComponent(statusId), { method: "DELETE" });
      closeStatusViewer();
      status("تم حذف الحالة.");
      await fetchStatuses();
    } catch (error) {
      status("تعذر حذف الحالة: " + (error.message || "خطأ غير معروف"), true);
    }
  }

  async function registerPushDevice() {
    const push = window.Capacitor?.Plugins?.PushNotifications;
    if (!push || !state.token || state.pushRegistered) return;
    state.pushRegistered = true;
    try {
      let permission = await push.checkPermissions();
      if (permission.receive !== "granted") permission = await push.requestPermissions();
      if (permission.receive !== "granted") {
        status("الإشعارات مقفولة لهذا التطبيق. افتح إعدادات النظام واسمح بها لو عايز توصلك الرسائل.", true);
        return;
      }
      await push.removeAllListeners();
      // The server sends every message notification to the "messages" channel.
      // Android only applies the app's importance, sound and vibration when the
      // channel exists; without it FCM files the notification under its own
      // generic channel, which is silent and easy to miss.
      if (typeof push.createChannel === "function") {
        await push.createChannel({
          id: "messages",
          name: "الرسائل",
          description: "إشعارات الرسائل الجديدة في برايفت شات",
          importance: 5,
          vibration: true,
          lights: true
        }).catch(() => { /* Android below 8 has no channels and notifies anyway */ });
      }
      push.addListener("registration", (token) => {
        const value = String(token?.value || "");
        if (value.length < 20) return;
        state.pushToken = value;
        writeStored(PUSH_TOKEN_KEY, value);
        api("/v1/push/devices", {
          method: "POST",
          body: JSON.stringify({ token: value, platform: "android", deviceLabel: navigator.userAgent.slice(0, 60) })
        }).catch(() => { /* registration is best effort */ });
      });
      push.addListener("registrationError", () => { /* nothing to show the user */ });
      // Android does not draw a notification while the app is in the foreground,
      // so a message that arrives while he is reading would otherwise be silent.
      // The server cannot send message text, so the title is all there is: it
      // already reads "رسالة جديدة من <name>".
      push.addListener("pushNotificationReceived", (notification) => {
        const data = (notification && notification.data) || {};
        const conversationId = typeof data.conversationId === "string" ? data.conversationId : "";
        const title = typeof notification?.title === "string" && notification.title
          ? notification.title
          : "رسالة جديدة";
        status(title);
        refreshConversations().catch(() => {});
        if (conversationId && state.active && state.active.id === conversationId) {
          renderMessages().catch(() => {});
        }
      });
      push.addListener("pushNotificationActionPerformed", (action) => {
        applyNotificationAction(action).catch(() => {});
      });
      await push.register();
    } catch { /* a phone without push still works */ }
  }

  // A tapped notification must land on its conversation, even when the app was
  // closed and the conversation list has not loaded yet.
  async function openConversationById(conversationId, { focusComposer = false } = {}) {
    if (!conversationId) return;
    if (!state.token) {
      // Not signed in yet: keep the whole intent, not only the destination.
      writeStored(PENDING_CONVERSATION_KEY, JSON.stringify({ conversationId, focusComposer }));
      return;
    }
    let target = state.conversations.find((item) => item.id === conversationId);
    if (!target) {
      await refreshConversations().catch(() => {});
      target = state.conversations.find((item) => item.id === conversationId);
    }
    if (!target) {
      writeStored(PENDING_CONVERSATION_KEY, JSON.stringify({ conversationId, focusComposer }));
      return status("المحادثة مش موجودة في حسابك على الجهاز ده.", true);
    }
    showSinglePage("#messenger");
    await openConversation(target);
    if (focusComposer) $("#message-input")?.focus();
  }

  // Notification actions. Android builds the notification, but what each action
  // means lives here: "reply" opens the conversation with the composer ready,
  // "mark-read" clears the chat without opening it, and a plain tap just opens it.
  async function applyNotificationAction(action) {
    const data = (action && action.notification && action.notification.data) || {};
    const conversationId = typeof data.conversationId === "string" ? data.conversationId : "";
    if (!conversationId) return;
    const actionId = String(action?.actionId || "").toLowerCase();
    const notificationId = action?.notification?.id;
    if (actionId === "mark-read") {
      await markConversationReadFromNotification(conversationId, notificationId);
      return;
    }
    await openConversationById(conversationId, { focusComposer: actionId === "reply" });
    if (notificationId) await clearDeliveredNotification(notificationId).catch(() => {});
  }

  async function markConversationReadFromNotification(conversationId, notificationId) {
    const target = state.conversations.find((item) => item.id === conversationId);
    if (target) markSeen(target);
    // The server stamp is what the other side's ticks read; the local mark is what
    // this list shows. Either can fail without taking the other down.
    try {
      await api("/v1/conversations/" + encodeURIComponent(conversationId) + "/read", { method: "POST", body: "{}" });
    } catch { /* the list still shows it read on this device */ }
    renderConversations();
    if (notificationId) await clearDeliveredNotification(notificationId).catch(() => {});
    status("تم تعليم المحادثة كمقروءة.");
  }

  async function clearDeliveredNotification(notificationId) {
    const push = window.Capacitor?.Plugins?.PushNotifications;
    if (!push || typeof push.removeDeliveredNotifications !== "function") return;
    await push.removeDeliveredNotifications({ notifications: [{ id: String(notificationId) }] });
  }

  // A tap that arrived while the app was still starting is replayed here.
  function consumePendingConversation() {
    const pending = readStored(PENDING_CONVERSATION_KEY);
    if (!pending) return;
    writeStored(PENDING_CONVERSATION_KEY, "");
    // Older builds stored the conversation id on its own; newer ones store the
    // whole intent so a reply action still lands with the composer ready.
    let conversationId = pending;
    let focusComposer = false;
    if (pending.startsWith("{")) {
      try {
        const parsed = JSON.parse(pending);
        conversationId = typeof parsed.conversationId === "string" ? parsed.conversationId : "";
        focusComposer = Boolean(parsed.focusComposer);
      } catch { conversationId = ""; }
    }
    if (conversationId) openConversationById(conversationId, { focusComposer }).catch(() => {});
  }

  async function unregisterPushDevice() {
    const push = window.Capacitor?.Plugins?.PushNotifications;
    const token = state.pushToken || readStored(PUSH_TOKEN_KEY);
    if (!token) return;
    try {
      await api("/v1/push/devices/" + encodeURIComponent(token), { method: "DELETE" });
    } catch { /* the server drops dead tokens on the first failed send anyway */ }
    state.pushToken = "";
    writeStored(PUSH_TOKEN_KEY, "");
    if (push?.unregister) {
      try { await push.unregister(); } catch { /* the token is already gone on the server */ }
    }
  }

  function renderTyping() {
    const subtitle = $("#chat-subtitle");
    if (!subtitle || !state.active) return;
    const base = conversationSubtitle(state.active);
    const count = (state.typingUsers || []).length;
    if (!count) {
      subtitle.textContent = base;
      subtitle.classList.remove("typing-live");
      return;
    }
    subtitle.textContent = state.active.type === "group"
      ? (count === 1 ? "أحد الأعضاء يكتب…" : count + " أعضاء يكتبون…")
      : "يكتب…";
    subtitle.classList.add("typing-live");
  }

  function setChatAvatar(label, photoUrl) {
    const avatar = $("#chat-avatar");
    if (!avatar) return;
    const text = String(label || "").trim();
    avatar.replaceChildren();
    if (photoUrl) {
      const photo = document.createElement("img");
      photo.src = photoUrl;
      photo.alt = "";
      avatar.append(photo);
      avatar.classList.add("has-photo");
      avatar.hidden = false;
      return;
    }
    avatar.classList.remove("has-photo");
    avatar.textContent = text ? text.slice(0, 1).toUpperCase() : "";
    avatar.hidden = !text;
  }

  // --- who is in the group ----------------------------------------------
  // A group bubble has to say who wrote it, and the header should say how many
  // people are in it. The roster is fetched once per conversation and cached.
  const MEMBER_TONES = 6;
  function memberTone(seed) {
    const text = String(seed || "");
    let hash = 0;
    for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) % 9973;
    return hash % MEMBER_TONES;
  }

  // The warning sits in the group header, not in settings: if someone was
  // removed and the key was never rotated, they still read everything.
  function isGroupKeyAdmin(conversationId) {
    const members = state.groupMembers.get(conversationId) || [];
    const me = members.find((member) => member.id === state.user?.id);
    return Boolean(me && (me.role === "owner" || me.role === "admin" || me.isCreator));
  }

  function hideRotationBanner() {
    const banner = $("#key-rotation-banner");
    if (banner) banner.hidden = true;
  }

  async function refreshRotationBanner() {
    const banner = $("#key-rotation-banner");
    if (!banner) return;
    if (!state.active || state.active.type !== "group") { banner.hidden = true; return; }
    let keyState;
    try { keyState = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/key-version"); }
    catch { banner.hidden = true; return; }
    await loadGroupMembers(state.active).catch(() => []);
    const show = Boolean(keyState.rotationPending) && isGroupKeyAdmin(state.active.id);
    const left = Number(keyState.leftMemberCount || 0);
    const note = $("#key-rotation-note");
    if (note) {
      note.textContent = left > 1
        ? left + " أعضاء خرجوا ولسه معاهم المفتاح. دوّر المفتاح عشان محدش يقدر يقرا أي رسالة جديدة."
        : "عضو خرج ولسه معاه المفتاح. دوّر المفتاح عشان ميقدرش يقرا أي رسالة جديدة.";
    }
    banner.hidden = !show;
  }

  async function rotateGroupKeyNow() {
    if (!state.active || state.active.type !== "group") return;
    const button = $("#rotate-group-key");
    if (button) button.disabled = true;
    try {
      const keyState = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/key-version");
      if (!keyState.rotationPending) { hideRotationBanner(); return; }
      const created = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/key-version", {
        method: "POST",
        body: JSON.stringify({ expectedCurrentVersion: keyState.keyVersion, reason: "member_removed" })
      });
      const newVersion = Number(created.keyVersion);
      const members = await loadGroupMembers(state.active, { force: true });
      const rawKey = crypto.getRandomValues(new Uint8Array(32));
      const envelopes = [];
      for (const member of members) {
        if (!member.privateId) continue;
        const keyResponse = await api("/v1/users/" + encodeURIComponent(member.privateId) + "/key");
        const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
        const wrappingKey = await deriveAesKey(
          ephemeral.privateKey, keyResponse.publicKey,
          state.active.id + ":" + member.privateId, "PrivateChat group envelope v1"
        );
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrappingKey, rawKey);
        envelopes.push({
          recipientPrivateId: member.privateId,
          keyVersion: newVersion,
          envelope: encodeJson({
            ephemeralPublicKey: await crypto.subtle.exportKey("jwk", ephemeral.publicKey),
            iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext))
          })
        });
      }
      await storeGroupKeyVersion(state.active, newVersion, b64(rawKey));
      await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/key-envelopes", {
        method: "POST", body: JSON.stringify({ envelopes })
      });
      await syncGroupKey(state.active);
      hideRotationBanner();
      state.lastMessagesSignature = "";
      await renderMessages().catch(() => {});
      status("تم تدوير مفتاح المجموعة. الرسائل الجديدة بالمفتاح الجديد.");
    } catch (error) {
      status(error.message, true);
      await refreshRotationBanner().catch(() => {});
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function loadGroupMembers(conversation, { force = false } = {}) {
    if (!conversation || conversation.type !== "group") return [];
    if (!force && state.groupMembers.has(conversation.id)) return state.groupMembers.get(conversation.id);
    const data = await api("/v1/conversations/" + encodeURIComponent(conversation.id) + "/members");
    const members = Array.isArray(data.members) ? data.members : [];
    state.groupMembers.set(conversation.id, members);
    return members;
  }

  function groupMember(senderId) {
    if (!state.active || state.active.type !== "group") return null;
    const members = state.groupMembers.get(state.active.id) || [];
    return members.find((member) => member.id === senderId) || null;
  }

  // The one place that decides how a message is attributed on screen.
  function senderLabel(senderId) {
    if (state.user && senderId === state.user.id) return "أنت";
    if (state.active?.type === "group") {
      const member = groupMember(senderId);
      if (member) return member.displayName || member.username || member.privateId || "عضو";
      return "عضو في المجموعة";
    }
    return state.active?.peer?.displayName || state.active?.peer?.username || state.active?.peer?.privateId || "الطرف الآخر";
  }

  function memberCountLabel(count) {
    if (!count) return "";
    if (count === 1) return "عضو واحد";
    if (count === 2) return "عضوين";
    return count + " أعضاء";
  }

  function conversationSubtitle(conversation) {
    if (!conversation) return "";
    if (conversation.type !== "group") {
      // The لقب is the line under the name in the header, which is where a title
      // belongs. An account without one keeps the plain label.
      return conversation.peer?.title || "محادثة فردية";
    }
    const cached = state.groupMembers.get(conversation.id);
    const count = cached ? cached.length : conversation.memberCount;
    return count ? "مجموعة · " + memberCountLabel(count) : "مجموعة";
  }

  function buildSenderRow(senderId) {
    const label = senderLabel(senderId);
    const row = document.createElement("div");
    row.className = "bubble-sender tone-" + memberTone(senderId);
    const avatar = document.createElement("span");
    avatar.className = "sender-avatar";
    avatar.textContent = label.slice(0, 1).toUpperCase();
    const name = document.createElement("span");
    name.className = "sender-name";
    name.textContent = label;
    row.append(avatar, name);
    return row;
  }

  function openAiConversation() {
    state.active = { id: "__privatechat_ai__", type: "virtual-ai", title: "Private Chat AI" };
    state.conversationKey = null;
    state.lastMessagesSignature = null;
    $("#message-list").replaceChildren();
    closeChatSearch();
    closeChatMoreMenu();
    $("#messenger").classList.add("mobile-chat-open");
    $("#chat-empty").hidden = true;
    $("#active-chat").hidden = false;
    $("#chat-title").textContent = "Private Chat AI";
    $("#chat-subtitle").textContent = "المساعد الذكي";
    state.aiError = "";
    state.aiErrorCode = "";
    setChatAvatar("AI");
    $("#block-peer").hidden = true;
    renderConversations();
    renderMessages();
  }

  async function openSupportConversation() {
    if (state.user?.privateId === "0") {
      status("أنت داخل حساب الإدارة؛ لا يمكنك فتح محادثة مع حسابك.", true);
      return;
    }
    const existing = state.conversations.find((item) => item.type === "direct" &&
      String(item.peer?.privateId) === "0");
    if (existing) return openConversation(existing);
    const created = await api("/v1/conversations/direct", {
      method: "POST", body: JSON.stringify({ privateId: "0" })
    });
    await refreshConversations();
    const conversation = state.conversations.find((item) => item.id === created.conversationId);
    if (!conversation) throw new Error("تعذر تجهيز محادثة الدعم الفني. تأكد من إعداد حساب الإدارة.");
    await openConversation(conversation);
  }

  // --- search -----------------------------------------------------------
  // Messages are end-to-end encrypted, so the server cannot search them. Search
  // runs on this device: inside the open conversation over the rendered bubbles,
  // and across conversations through an in-memory index of what has been opened
  // in this session (nothing is written to disk).
  const ARABIC_DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;

  function normalizeSearch(value) {
    return String(value || "")
      .toLowerCase()
      .replace(ARABIC_DIACRITICS, "")
      .replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
      .replace(/\u0649/g, "\u064A")
      .replace(/\u0629/g, "\u0647")
      .replace(/\s+/g, " ")
      .trim();
  }

  function indexConversation(conversationId, items) {
    state.messageIndex.set(conversationId, items.slice(-200));
  }

  function clearSearchHighlights(host) {
    for (const mark of host.querySelectorAll("mark.search-hit")) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  }

  function highlightNode(root, query) {
    if (!query) return 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement?.closest("mark.search-hit, .bubble-meta, .voice-time")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const targets = [];
    while (walker.nextNode()) targets.push(walker.currentNode);
    let count = 0;
    for (const node of targets) {
      const text = node.nodeValue;
      const haystack = normalizeSearch(text);
      let from = 0;
      const pieces = [];
      let found = haystack.indexOf(query, from);
      while (found !== -1 && count < 200) {
        // The normalized index can differ in length from the raw text, so match on
        // the raw string when possible and fall back to a plain scan otherwise.
        const rawIndex = text.toLowerCase().indexOf(query, from);
        const start = rawIndex === -1 ? found : rawIndex;
        const end = start + query.length;
        if (start < 0 || end > text.length) break;
        pieces.push({ start, end });
        from = end;
        found = haystack.indexOf(query, from);
        count += 1;
      }
      if (!pieces.length) continue;
      const fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const piece of pieces) {
        if (piece.start > cursor) fragment.append(document.createTextNode(text.slice(cursor, piece.start)));
        const mark = document.createElement("mark");
        mark.className = "search-hit";
        mark.textContent = text.slice(piece.start, piece.end);
        fragment.append(mark);
        cursor = piece.end;
      }
      if (cursor < text.length) fragment.append(document.createTextNode(text.slice(cursor)));
      node.parentNode.replaceChild(fragment, node);
    }
    return count;
  }

  function runChatSearch() {
    const host = $("#message-list");
    const query = normalizeSearch($("#chat-search-input").value);
    clearSearchHighlights(host);
    state.searchMatches = [];
    state.searchIndex = 0;
    if (!query) {
      $("#chat-search-count").textContent = "";
      return;
    }
    let total = 0;
    for (const bubble of host.querySelectorAll(".chat-message")) {
      const hits = highlightNode(bubble, query);
      if (hits > 0) {
        total += hits;
        state.searchMatches.push(bubble);
      }
    }
    $("#chat-search-count").textContent = total ? "1 من " + state.searchMatches.length : "لا نتائج";
    if (state.searchMatches.length) focusSearchMatch(0);
    else $("#chat-search-count").textContent = "لا نتائج";
  }

  function focusSearchMatch(index) {
    const matches = state.searchMatches || [];
    if (!matches.length) return;
    const total = matches.length;
    const next = ((index % total) + total) % total;
    state.searchIndex = next;
    matches.forEach((bubble, position) => bubble.classList.toggle("search-current", position === next));
    matches[next].scrollIntoView({ block: "center", behavior: "smooth" });
    $("#chat-search-count").textContent = (next + 1) + " من " + total;
  }

  function openChatSearch() {
    $("#chat-search").hidden = false;
    $("#chat-search-input").value = "";
    $("#chat-search-count").textContent = "";
    state.searchMatches = [];
    state.searchIndex = 0;
    $("#chat-search-input").focus();
  }

  function closeChatSearch() {
    $("#chat-search").hidden = true;
    $("#chat-search-input").value = "";
    $("#chat-search-count").textContent = "";
    state.searchMatches = [];
    state.searchIndex = 0;
    clearSearchHighlights($("#message-list"));
  }

  async function jumpToMessage(conversationId, messageId) {
    const conversation = state.conversations.find((item) => item.id === conversationId);
    if (!conversation) return;
    if (state.active?.id !== conversationId) await openConversation(conversation);
    $("#conversation-search").value = "";
    renderConversations();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const target = document.querySelector('[data-message-id="' + messageId + '"]');
      if (target) {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
        target.classList.add("search-flash");
        setTimeout(() => target.classList.remove("search-flash"), 1600);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    status("لم تُحمّل هذه الرسالة على هذا الجهاز بعد.", true);
  }

  function searchIndexedMessages(query) {
    const results = [];
    if (!query) return results;
    for (const [conversationId, items] of state.messageIndex.entries()) {
      for (const item of items) {
        if (normalizeSearch(item.text).includes(query)) {
          results.push({ conversationId, messageId: item.id, text: item.text, ts: item.ts });
        }
      }
    }
    results.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    return results.slice(0, 20);
  }

  function renderMessageSearchResults(host, query) {
    const results = searchIndexedMessages(query);
    const section = document.createElement("div");
    section.className = "message-search-results";
    const heading = document.createElement("p");
    heading.className = "message-search-heading";
    heading.textContent = results.length ? "نتائج في الرسائل" : "لا نتائج في الرسائل المحمّلة";
    section.append(heading);
    for (const result of results) {
      const conversation = state.conversations.find((item) => item.id === result.conversationId);
      const title = conversation
        ? (conversation.type === "direct" ? (conversation.peer?.username || conversation.peer?.privateId || "محادثة") : (conversation.title || "مجموعة"))
        : "محادثة";
      const row = document.createElement("button");
      row.type = "button";
      row.className = "message-search-row";
      const name = document.createElement("strong");
      name.textContent = title;
      const snippet = document.createElement("span");
      snippet.className = "message-search-snippet";
      const normalized = normalizeSearch(result.text);
      const position = normalized.indexOf(query);
      const start = Math.max(0, position - 24);
      const excerpt = document.createElement("span");
      excerpt.textContent = (start > 0 ? "…" : "") + result.text.slice(start, start + 90);
      snippet.append(excerpt);
      const mark = document.createElement("mark");
      mark.className = "search-hit";
      mark.textContent = result.text.slice(position, position + query.length);
      if (mark.textContent) {
        excerpt.textContent = (start > 0 ? "…" : "") + result.text.slice(start, position);
        const tail = document.createElement("span");
        tail.textContent = result.text.slice(position + query.length, start + 90);
        snippet.append(mark, tail);
      }
      row.append(name, snippet);
      row.addEventListener("click", () => { jumpToMessage(result.conversationId, result.messageId).catch(() => {}); });
      section.append(row);
    }
    host.append(section);
  }

  async function setConversationPreference(kind, enabled) {
    if (!state.active) return;
    const result = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/" + kind, {
      method: "POST", body: JSON.stringify({ enabled })
    });
    if (kind === "pin") state.active.pinnedAt = result.pinnedAt || null;
    else state.active.mutedUntil = result.mutedUntil || null;
    const current = state.conversations.find((item) => item.id === state.active.id);
    if (current) {
      if (kind === "pin") current.pinnedAt = state.active.pinnedAt;
      else current.mutedUntil = state.active.mutedUntil;
    }
    updateChatMenuState();
    renderConversations();
    status(kind === "pin"
      ? (enabled ? "تم تثبيت المحادثة." : "تم إلغاء تثبيت المحادثة.")
      : (enabled ? "تم كتم إشعارات المحادثة." : "تم إلغاء كتم المحادثة."));
  }

  function updateChatMenuState() {
    const pinned = Boolean(state.active?.pinnedAt);
    const muted = Boolean(state.active?.mutedUntil);
    $("#pin-state").textContent = pinned ? "مثبتة" : "غير مثبتة";
    $("#mute-state").textContent = muted ? "مكتومة" : "غير مكتومة";
    const receipts = state.active?.readReceipts;
    $("#read-receipts-state").textContent = receipts === false ? "مخفية" : (receipts === true ? "ظاهرة" : "حسب الإعداد");
    $("#toggle-pin").classList.toggle("on", pinned);
    $("#toggle-mute").classList.toggle("on", muted);
    $("#toggle-pin").setAttribute("aria-pressed", String(pinned));
    $("#toggle-mute").setAttribute("aria-pressed", String(muted));
    const isGroup = state.active?.type === "group";
    const leaveRow = $("#leave-group");
    if (leaveRow) leaveRow.hidden = !isGroup;
    const membersRow = $("#open-group-members");
    if (membersRow) {
      membersRow.hidden = !isGroup;
      const members = isGroup ? state.groupMembers.get(state.active.id) : null;
      $("#group-member-count").textContent = members ? memberCountLabel(members.length) : "";
    }
  }

  function myGroupRole(members) {
    const me = (members || []).find((member) => member.id === state.user?.id);
    return me?.role || null;
  }

  function canManageGroup(members) {
    const role = myGroupRole(members);
    return role === "owner" || role === "admin";
  }

  // The roster behind the group header: who is in it, who created it, and — for an
  // owner or admin — adding and removing people.
  async function openGroupMembers() {
    if (!state.active || state.active.type !== "group") return;
    const members = await loadGroupMembers(state.active, { force: true })
      .catch(() => state.groupMembers.get(state.active.id) || []);
    const host = $("#group-members-list");
    host.replaceChildren();
    $("#group-members-title").textContent = state.active.title || "أعضاء المجموعة";
    $("#group-members-subtitle").textContent = members.length ? memberCountLabel(members.length) : "لا يوجد أعضاء بعد";
    const canManage = canManageGroup(members);
    $("#group-add-member").hidden = !canManage;
    for (const member of members) {
      const row = document.createElement("li");
      row.className = "group-member tone-" + memberTone(member.id);
      const avatar = document.createElement("span");
      avatar.className = "sender-avatar";
      avatar.textContent = String(member.username || member.privateId || "?").slice(0, 1).toUpperCase();
      const copy = document.createElement("div");
      copy.className = "group-member-copy";
      const name = document.createElement("strong");
      name.textContent = member.displayName || member.username || member.privateId || "عضو";
      const meta = document.createElement("small");
      meta.textContent = "Private ID: " + (member.privateId || "—");
      copy.append(name, meta);
      const role = document.createElement("span");
      role.className = "group-member-role";
      const isOwner = Boolean(member.isCreator) || member.role === "owner";
      const roleLabel = isOwner ? "المالك" : "عضو";
      role.textContent = member.id === state.user?.id ? roleLabel + " · أنت" : roleLabel;
      row.append(avatar, copy, role);
      const isMe = member.id === state.user?.id;
      if (canManage && !isMe && !isOwner) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "group-member-remove";
        remove.textContent = "إزالة";
        remove.setAttribute("aria-label", "إزالة " + (member.username || member.privateId || "عضو"));
        remove.addEventListener("click", () => {
          removeGroupMember(member).catch((error) => status(error.message, true));
        });
        row.append(remove);
      }
      host.append(row);
    }
    openDialog("#group-members-dialog");
  }

  // Adding someone means handing them the current group key, wrapped for their
  // public key, so the server stores an envelope they can open.
  // The raw group key, from the vault or by unwrapping this member's envelope once.
  async function groupKeyBytes(conversation) {
    const cached = await vaultGet("conversationKeyBytes", conversation.id).catch(() => null);
    if (cached) return cached;
    const envelopeResponse = await api("/v1/conversations/" + encodeURIComponent(conversation.id) + "/key-envelope");
    const envelope = decodeJson(envelopeResponse.envelope);
    const wrappingKey = await deriveAesKey(
      state.identityPrivateKey, envelope.ephemeralPublicKey,
      conversation.id + ":" + state.user.privateId, "PrivateChat group envelope v1"
    );
    const rawKey = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(envelope.iv) }, wrappingKey, unb64(envelope.ciphertext)
    );
    const encoded = b64(new Uint8Array(rawKey));
    await vaultPut("conversationKeyBytes", conversation.id, encoded).catch(() => {});
    return encoded;
  }

  async function addGroupMember(privateId) {
    if (!state.active || state.active.type !== "group") return;
    if (!/^(?:\d{2,10}|0)$/.test(privateId)) throw new Error("اكتب Private ID صحيحًا: من رقمين إلى 10 أرقام.");
    const raw = await groupKeyBytes(state.active);
    if (!raw) throw new Error("مفتاح المجموعة مش متاح على الجهاز. افتح المجموعة تاني وجرب.");
    const keyResponse = await api("/v1/users/" + encodeURIComponent(privateId) + "/key");
    const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const wrappingKey = await deriveAesKey(
      ephemeral.privateKey, keyResponse.publicKey, state.active.id + ":" + privateId, "PrivateChat group envelope v1"
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrappingKey, unb64(raw));
    const envelope = encodeJson({
      ephemeralPublicKey: await crypto.subtle.exportKey("jwk", ephemeral.publicKey),
      iv: b64(iv),
      ciphertext: b64(new Uint8Array(ciphertext))
    });
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/members", {
      method: "POST",
      body: JSON.stringify({ members: [{ privateId, envelope }] })
    });
    await loadGroupMembers(state.active, { force: true }).catch(() => {});
    await refreshConversations();
    await renderMessages();
    await openGroupMembers();
    status("تمت إضافة العضو للمجموعة.");
  }

  async function removeGroupMember(member) {
    if (!state.active || state.active.type !== "group") return;
    const label = member.username || member.privateId || "العضو";
    if (!confirm("إزالة " + label + " من المجموعة؟ مش هيرجع يشوف رسايلها.")) return;
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/members/" +
      encodeURIComponent(member.privateId), { method: "DELETE" });
    await loadGroupMembers(state.active, { force: true }).catch(() => {});
    await refreshConversations();
    await renderMessages();
    await openGroupMembers();
    status("تمت إزالة " + label + " من المجموعة.");
  }

  async function leaveGroup() {
    if (!state.active || state.active.type !== "group") return;
    if (!confirm("خروج من المجموعة؟ مش هتشوف رسايلها تاني.")) return;
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/leave", { method: "POST", body: "{}" });
    const conversationId = state.active.id;
    state.groupMembers.delete(conversationId);
    state.active = null;
    $("#active-chat").hidden = true;
    $("#chat-empty").hidden = false;
    $("#messenger").classList.remove("mobile-chat-open");
    closeDialog("#chat-menu-dialog");
    await refreshConversations();
    renderConversations();
    status("خرجت من المجموعة.");
  }

  function openChatMenu() {
    updateChatMenuState();
    openDialog("#chat-menu-dialog");
  }

  function openChatMoreMenu() {
    $("#chat-more-menu").hidden = false;
    $("#chat-more").setAttribute("aria-expanded", "true");
  }

  function closeChatMoreMenu() {
    $("#chat-more-menu").hidden = true;
    $("#chat-more").setAttribute("aria-expanded", "false");
  }

  async function openConversation(conversation) {
    if (conversation?.type !== "group") hideRotationBanner();
    markSeen(conversation);
    state.active = conversation;
    state.conversationKey = null;
    state.lastMessagesSignature = null;
    // A conversation opens on its newest page, with no older page loaded yet.
    state.oldestLoaded = null;
    state.noOlderMessages = false;
    state.loadingOlder = false;
    renderOlderMessagesRow();
    clearReply();
    state.pendingMessage = null;
    $("#message-list").replaceChildren();
    $("#messenger").classList.add("mobile-chat-open");
    $("#chat-empty").hidden = true;
    $("#active-chat").hidden = false;
    $("#chat-title").textContent = conversation.type === "direct"
      ? (conversation.peer?.displayName || conversation.peer?.username || conversation.peer?.privateId || "محادثة فردية")
      : (conversation.title || "مجموعة");
    // The roster is fetched before the first paint so every bubble can carry a name.
    if (conversation.type === "group") {
      await loadGroupMembers(conversation, { force: true }).catch(() => {});
    }
    $("#chat-subtitle").textContent = conversationSubtitle(conversation);
    setChatAvatar($("#chat-title").textContent, conversation.type === "direct" ? conversation.peer?.avatar : null);
    $("#block-peer").hidden = conversation.type !== "direct";
    $("#open-group-members").hidden = conversation.type !== "group";
    $("#start-call").hidden = conversation.type !== "direct";
    const videoCallButton = $("#start-video-call");
    if (videoCallButton) videoCallButton.hidden = conversation.type !== "direct";
    renderConversations();
    try { await renderMessages(); }
    catch (error) { status(error.message, true); }
  }

  function openDialog(id) {
    const dialog = $(id);
    if (dialog?.showModal) dialog.showModal();
  }

  function closeDialog(id) {
    const dialog = $(id);
    if (dialog?.open) dialog.close();
  }

  async function createDirect(event) {
    event.preventDefault();
    const privateId = $("#new-chat-private-id").value.trim();
    if (!/^(?:\d{2,10}|0)$/.test(privateId)) throw new Error("اكتب Private ID صحيحًا: من رقمين إلى 10 أرقام، أو 0 للأدمن.");
    const submit = $("#new-chat-form button[type=submit]");
    submit.disabled = true;
    try {
      const data = await api("/v1/conversations/direct", {
        method: "POST", body: JSON.stringify({ privateId })
      });
      closeDialog("#new-chat-dialog");
      $("#new-chat-form").reset();
      await refreshConversations();
      const item = state.conversations.find((conversation) => conversation.id === data.conversationId);
      if (item) await openConversation(item);
      status(data.existing ? "المحادثة موجودة بالفعل." : "تم إنشاء المحادثة.");
    } finally {
      submit.disabled = false;
    }
  }

  async function createGroup(event) {
    event.preventDefault();
    const title = $("#new-group-title").value.trim();
    const rawIds = $("#new-group-members").value;
    const memberPrivateIds = [...new Set(rawIds.split(/[،,\n]/).map((id) => id.trim()).filter(Boolean))]
      .filter((id) => id !== state.user.privateId);
    if (!title || title.length > 60 || !memberPrivateIds.length ||
        memberPrivateIds.length > 49 || memberPrivateIds.some((id) => !/^\d{2,10}$/.test(id))) {
      throw new Error("راجع اسم المجموعة ومعرّفات الأعضاء؛ أضف من 1 إلى 49 معرّفًا صحيحًا.");
    }
    const submit = $("#new-group-form button[type=submit]");
    submit.disabled = true;
    try {
      // Validate every recipient key before creating the group, avoiding groups
      // that cannot be opened because a member has not initialized encryption.
      const keyResponse = await api("/v1/users/keys?ids=" + encodeURIComponent(memberPrivateIds.join(",")));
      const recipients = keyResponse.keys || [];
      if (recipients.length !== memberPrivateIds.length) {
        throw new Error("تعذر تجهيز مفاتيح جميع أعضاء المجموعة.");
      }
      const conversationId = crypto.randomUUID();
      const rawGroupKey = crypto.getRandomValues(new Uint8Array(32));
      const groupKey = await crypto.subtle.importKey("raw", rawGroupKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
      const envelopes = [];
      const envelopeRecipients = [
        ...recipients,
        { privateId: state.user.privateId, publicKey: state.identityPublicJwk }
      ];
      for (const recipient of envelopeRecipients) {
        const privateId = recipient.privateId;
        const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
        const wrappingKey = await deriveAesKey(
          ephemeral.privateKey,
          recipient.publicKey,
          conversationId + ":" + privateId,
          "PrivateChat group envelope v1"
        );
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrappingKey, rawGroupKey);
        const ephemeralPublicKey = await crypto.subtle.exportKey("jwk", ephemeral.publicKey);
        envelopes.push({
          recipientPrivateId: privateId,
          envelope: encodeJson({
            ephemeralPublicKey,
            iv: b64(iv),
            ciphertext: b64(new Uint8Array(ciphertext))
          }),
          keyVersion: 1
        });
      }
      // The server creates the group, memberships, and encrypted envelopes atomically.
      const created = await api("/v1/conversations/group", {
        method: "POST",
        body: JSON.stringify({ title, memberPrivateIds, conversationId, envelopes })
      });
      try {
        await vaultPut("conversationKeys", created.conversationId, groupKey);
        await vaultPut("conversationKeyBytes", created.conversationId, b64(rawGroupKey));
      } catch {
        // The creator envelope was committed with the group, so it can be fetched
        // and unwrapped if local group-key caching is unavailable.
        status("تم إنشاء المجموعة؛ سيتم فتح مفتاحها المشفّر من الخادم.", true);
      }
      closeDialog("#new-group-dialog");
      $("#new-group-form").reset();
      await refreshConversations();
      const item = state.conversations.find((conversation) => conversation.id === created.conversationId);
      if (item) await openConversation(item);
      status("تم إنشاء المجموعة وتوزيع مفاتيحها المشفّرة.");
    } finally {
      submit.disabled = false;
    }
  }

  // Picking people you already talk to beats typing their IDs by heart.
  function renderMemberPicker(hostId, wrapId, onPick) {
    const host = $("#" + hostId);
    const wrap = $("#" + wrapId);
    if (!host || !wrap) return;
    host.replaceChildren();
    const peers = state.conversations.filter((item) => item.type === "direct" && item.peer?.privateId);
    if (!peers.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    for (const conversation of peers) {
      const privateId = conversation.peer.privateId;
      const label = conversation.peer.displayName || conversation.peer.username || privateId;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "member-chip";
      chip.dataset.privateId = privateId;
      chip.setAttribute("aria-pressed", "false");
      chip.textContent = label + " · " + privateId;
      chip.addEventListener("click", () => {
        const picked = onPick(privateId);
        chip.classList.toggle("active", picked);
        chip.setAttribute("aria-pressed", String(picked));
      });
      host.append(chip);
    }
  }

  function toggleGroupMember(privateId) {
    const field = $("#new-group-members");
    const current = field.value.split(/[،,\n]/).map((value) => value.trim()).filter(Boolean);
    const index = current.indexOf(privateId);
    if (index >= 0) current.splice(index, 1);
    else current.push(privateId);
    field.value = current.join(", ");
    return index < 0;
  }

  function pickDirectPeer(privateId) {
    $("#new-chat-private-id").value = privateId;
    return true;
  }

  function splitBase64(value, size) {
    const chunks = [];
    for (let index = 0; index < value.length; index += size) chunks.push(value.slice(index, index + size));
    return chunks;
  }

  async function compressImage(file) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MEDIA_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= 600 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    return blob && blob.size < file.size ? blob : file;
  }

  // --- voice messages ---------------------------------------------------
  // A voice note is recorded with MediaRecorder, encrypted with the conversation
  // key exactly like any other attachment, and stored as an attachment whose mime
  // starts with audio/. The bubble plays it in place; nothing new is needed on the
  // server beyond the attachment path that already exists.
  const voice = { recorder: null, chunks: [], startedAt: 0, timer: null, stream: null };
  const VOICE_MAX_SECONDS = 120;

  function formatVoiceTime(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
  }

  function updateVoiceTimer() {
    if (!voice.recorder) return;
    const seconds = (Date.now() - voice.startedAt) / 1000;
    $("#voice-timer").textContent = formatVoiceTime(seconds);
    if (seconds >= VOICE_MAX_SECONDS) stopVoiceRecording(true).catch(() => {});
  }

  async function startVoiceRecording() {
    if (voice.recorder) return;
    if (!state.active || state.active.type === "virtual-ai") return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      return status("هذا الجهاز لا يدعم تسجيل الصوت.", true);
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferred = "audio/webm;codecs=opus";
      const mimeType = typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(preferred) ? preferred : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      voice.stream = stream;
      voice.recorder = recorder;
      voice.chunks = [];
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data && event.data.size > 0) voice.chunks.push(event.data);
      });
      recorder.start();
      voice.startedAt = Date.now();
      $("#voice-recorder").hidden = false;
      $("#message-input").disabled = true;
      $("#voice-timer").textContent = "0:00";
      $("#record-voice").classList.add("recording");
      voice.timer = setInterval(updateVoiceTimer, 250);
    } catch (error) {
      status("تعذر بدء التسجيل: " + (error.message || "تحقق من صلاحية الميكروفون"), true);
      if (error && (error.name === "NotAllowedError" || error.name === "SecurityError")) offerMicrophoneSettings();
      await stopVoiceRecording(false);
    }
  }

  async function stopVoiceRecording(send) {
    const recorder = voice.recorder;
    if (!recorder) return;
    const seconds = (Date.now() - voice.startedAt) / 1000;
    const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
    try { recorder.stop(); } catch { /* already stopped */ }
    await stopped;
    if (voice.timer) clearInterval(voice.timer);
    voice.timer = null;
    for (const track of voice.stream?.getTracks() || []) track.stop();
    voice.recorder = null;
    voice.stream = null;
    $("#voice-recorder").hidden = true;
    $("#message-input").disabled = false;
    $("#record-voice").classList.remove("recording");
    const blob = new Blob(voice.chunks, { type: voice.chunks[0]?.type || "audio/webm" });
    voice.chunks = [];
    if (!send) {
      status("تم إلغاء التسجيل.");
      return;
    }
    if (seconds < 0.7 || blob.size < 1000) {
      status("التسجيل قصير جدًا، جرّب تاني.", true);
      return;
    }
    await sendVoiceNote(blob, seconds);
  }

  async function sendVoiceNote(blob, seconds) {
    if (!state.active) return;
    if (blob.size > MEDIA_MAX_BYTES) {
      return status("التسجيل أطول من الحد المسموح. جرّب تسجيل أقصر.", true);
    }
    status("جارٍ إرسال الرسالة الصوتية…");
    const key = await getConversationKey(state.active);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, bytes));
    const adminCopy = await encryptBytesForAdmin(bytes);
    // The bubble shows the duration itself; an empty caption keeps the archive and
    // the search index clean instead of repeating the number as message text.
    const caption = "";
    const payload = await encryptMessage(caption, key);
    const adminText = await encryptForAdmin(caption);
    const sent = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages", {
      method: "POST", body: JSON.stringify({ ...payload, ...adminText })
    });
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages/" +
      encodeURIComponent(sent.message.id) + "/attachments", {
      method: "POST",
      body: JSON.stringify({
        kind: "file",
        // The codec parameters are kept for playback but the stored type stays simple.
        mime: (blob.type || "audio/webm").split(";")[0].trim(),
        byteSize: bytes.length,
        nonce: b64(nonce),
        cryptoVersion: 1,
        chunks: splitBase64(b64(sealed), MEDIA_CHUNK_CHARS),
        admin: adminCopy ? {
          salt: adminCopy.salt,
          nonce: adminCopy.nonce,
          ephemeralPublicKey: adminCopy.ephemeralPublicKey,
          chunks: splitBase64(adminCopy.ciphertext, MEDIA_CHUNK_CHARS)
        } : { chunks: [] }
      })
    });
    clearReply();
    status("تم إرسال الرسالة الصوتية.");
    await renderMessages();
    await refreshConversations();
  }

  function renderVoiceBubble(holder, url, attachment) {
    holder.classList.add("is-voice");
    const audio = new Audio(url);
    audio.preload = "metadata";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "voice-play";
    button.setAttribute("aria-label", "تشغيل الرسالة الصوتية");
    const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.4v13.2L19 12z"/></svg>';
    const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5h3.2v14H7.5zM13.3 5h3.2v14h-3.2z"/></svg>';
    button.innerHTML = PLAY;
    const bars = document.createElement("span");
    bars.className = "voice-bars";
    const barCount = 26;
    for (let index = 0; index < barCount; index += 1) {
      const bar = document.createElement("i");
      bar.style.height = (28 + ((index * 41) % 64)) + "%";
      bars.append(bar);
    }
    const time = document.createElement("span");
    time.className = "voice-time";
    time.textContent = "0:00";
    const paint = (ratio) => {
      const filled = Math.round(ratio * barCount);
      [...bars.children].forEach((bar, index) => bar.classList.toggle("played", index < filled));
    };
    audio.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) time.textContent = formatVoiceTime(audio.duration);
    });
    audio.addEventListener("timeupdate", () => {
      time.textContent = formatVoiceTime(audio.currentTime);
      paint(audio.duration ? audio.currentTime / audio.duration : 0);
    });
    audio.addEventListener("ended", () => {
      button.classList.remove("playing");
      button.innerHTML = PLAY;
      paint(0);
      time.textContent = Number.isFinite(audio.duration) ? formatVoiceTime(audio.duration) : time.textContent;
    });
    audio.addEventListener("pause", () => {
      button.classList.remove("playing");
      button.innerHTML = PLAY;
    });
    audio.addEventListener("play", () => {
      button.classList.add("playing");
      button.innerHTML = PAUSE;
    });
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (audio.paused) {
        if (state.voiceAudio && state.voiceAudio !== audio) state.voiceAudio.pause();
        state.voiceAudio = audio;
        audio.play().catch(() => status("تعذر تشغيل التسجيل على هذا الجهاز.", true));
      } else {
        audio.pause();
      }
    });
    holder.append(button, bars, time);
  }

  // --- upload progress ---------------------------------------------------
  const upload = { xhr: null, cancelRequested: false };

  function showUploadProgress(label) {
    const box = $("#upload-progress");
    if (!box) return;
    box.hidden = false;
    $("#upload-progress-label").textContent = label;
    $("#upload-progress-fill").style.width = "0%";
    $("#upload-progress").dataset.state = "running";
  }

  function updateUploadProgress(percent, label) {
    const fill = $("#upload-progress-fill");
    if (fill) fill.style.width = Math.max(0, Math.min(100, percent)) + "%";
    if (label) $("#upload-progress-label").textContent = label;
  }

  function hideUploadProgress() {
    const box = $("#upload-progress");
    if (box) {
      box.hidden = true;
      box.dataset.state = "";
    }
    upload.xhr = null;
    upload.cancelRequested = false;
  }

  function apiUpload(path, body, { onProgress, signal } = {}) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      upload.xhr = xhr;
      xhr.open("POST", apiUrl(path), true);
      xhr.setRequestHeader("content-type", "application/json");
      if (state.token) xhr.setRequestHeader("authorization", "Bearer " + state.token);
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && onProgress) onProgress(Math.round((event.loaded / event.total) * 100));
      });
      xhr.addEventListener("load", () => {
        let payload = {};
        try { payload = JSON.parse(xhr.responseText || "{}"); } catch { payload = {}; }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(payload);
        reject(new Error(payload.message || payload.error || "تعذر رفع المرفق (" + xhr.status + ")."));
      });
      xhr.addEventListener("error", () => reject(new Error("انقطع الاتصال أثناء رفع المرفق.")));
      xhr.addEventListener("abort", () => reject(Object.assign(new Error("تم إلغاء الرفع."), { cancelled: true })));
      if (signal) signal.addEventListener("abort", () => xhr.abort());
      xhr.send(body);
    });
  }

  function cancelUpload() {
    upload.cancelRequested = true;
    if (upload.xhr) upload.xhr.abort();
  }

  // --- hardware encoding (Android, inside the app) ----------------------
  // The canvas route below has to play the clip to record it, so a minute of
  // video costs a minute of waiting. Inside the APK the phone's own encoder does
  // the same job many times faster through MediaCodec (LiTr). It is used when the
  // native plugins are present and it never becomes the only path: anything that
  // goes wrong falls back to the canvas route.
  const NATIVE_VIDEO_LADDER = [[854, 480], [640, 360], [480, 270]];
  const LITR_BITRATE_FACTOR = 0.07 * 2; // LiTr: bitrate = 0.07 * 2 * w * h * fps

  function nativeVideoTools() {
    const plugins = window.Capacitor?.Plugins || {};
    const editor = plugins.VideoEditor;
    const filesystem = plugins.Filesystem;
    if (!editor || !filesystem || typeof editor.edit !== "function") return null;
    if (typeof filesystem.writeFile !== "function" || typeof filesystem.readFile !== "function") return null;
    return { editor, filesystem };
  }

  // LiTr picks the bitrate itself from the frame size, so the only lever is the
  // resolution. Take the largest rung that still lands under the limit.
  function pickNativeSize(durationSeconds) {
    for (const [width, height] of NATIVE_VIDEO_LADDER) {
      const bytes = (LITR_BITRATE_FACTOR * width * height * VIDEO_FPS / 8) * durationSeconds;
      if (bytes <= VIDEO_MAX_BYTES * 0.9) return { width, height };
    }
    const [width, height] = NATIVE_VIDEO_LADDER[NATIVE_VIDEO_LADDER.length - 1];
    return { width, height };
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("تعذر قراءة الفيديو."));
      reader.readAsDataURL(blob);
    });
  }

  async function probeVideoDuration(file) {
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = URL.createObjectURL(file);
    try {
      await new Promise((resolve, reject) => {
        probe.addEventListener("loadedmetadata", resolve, { once: true });
        probe.addEventListener("error", () => reject(new Error("تعذر قراءة الفيديو.")), { once: true });
      });
      return Number.isFinite(probe.duration) ? probe.duration : 0;
    } finally {
      URL.revokeObjectURL(probe.src);
    }
  }

  async function compressVideoNative(file, { onProgress } = {}) {
    const tools = nativeVideoTools();
    if (!tools) return null;
    const { editor, filesystem } = tools;
    const stamp = Date.now();
    const sourceName = "pc-video-source-" + stamp;
    const target = pickNativeSize(await probeVideoDuration(file));
    let progressHandle = null;
    try {
      const source = await filesystem.writeFile({
        path: sourceName, data: await blobToBase64(file), directory: "CACHE", recursive: true
      });
      const listener = await editor.addListener("transcodeProgress", (info) => {
        if (onProgress && typeof info?.progress === "number") onProgress(Math.round(info.progress * 100));
      });
      progressHandle = listener;
      const result = await editor.edit({
        path: source.uri || source.path,
        transcode: { width: target.width, height: target.height, keepAspectRatio: true, fps: VIDEO_FPS }
      });
      const outputPath = result?.file?.path;
      if (!outputPath) throw new Error("لم يرجع المحول أي ملف.");
      const data = await filesystem.readFile({ path: outputPath });
      const base64 = typeof data.data === "string" ? data.data : "";
      if (!base64) throw new Error("تعذر قراءة الفيديو بعد الضغط.");
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      await filesystem.deleteFile({ path: outputPath }).catch(() => null);
      return new Blob([bytes], { type: result.file.type || "video/mp4" });
    } finally {
      if (progressHandle && typeof progressHandle.remove === "function") await progressHandle.remove().catch(() => null);
      await filesystem.deleteFile({ path: sourceName, directory: "CACHE" }).catch(() => null);
    }
  }

  // Re-encode a picked video in the page: draw each frame into a canvas, capture
  // that canvas as a stream, keep the original audio track, and record the pair
  // with MediaRecorder at a bitrate chosen from the clip length so the result
  // lands near VIDEO_MAX_BYTES.
  async function compressVideo(file, { onProgress, shouldCancel } = {}) {
    const supported = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      .find((type) => window.MediaRecorder && MediaRecorder.isTypeSupported(type));
    if (!supported || typeof HTMLMediaElement.prototype.captureStream !== "function") {
      throw new Error("المتصفح ده مش قادر يضغط الفيديو. جرّب من متصفح تاني أو ابعت المقطع كملف.");
    }
    const video = document.createElement("video");
    video.playsInline = true;
    video.muted = false;
    video.volume = 0; // record the audio track without playing it out loud
    video.src = URL.createObjectURL(file);
    await new Promise((resolve, reject) => {
      video.addEventListener("loadedmetadata", resolve, { once: true });
      video.addEventListener("error", () => reject(new Error("تعذر قراءة الفيديو.")), { once: true });
    });
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (!duration) throw new Error("تعذر تحديد مدة الفيديو.");

    const scale = Math.min(1, VIDEO_MAX_EDGE / Math.max(video.videoWidth || 0, video.videoHeight || 0));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round((video.videoWidth || 640) * scale / 2) * 2);
    canvas.height = Math.max(2, Math.round((video.videoHeight || 360) * scale / 2) * 2);
    const context = canvas.getContext("2d");
    const targetBits = (VIDEO_MAX_BYTES * 8) / duration;
    const videoBitsPerSecond = Math.max(VIDEO_MIN_BITRATE, Math.min(VIDEO_MAX_BITRATE, Math.round(targetBits)));

    const canvasStream = canvas.captureStream(VIDEO_FPS);
    const source = video.captureStream ? video.captureStream() : null;
    const audioTracks = source ? source.getAudioTracks() : [];
    const stream = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]);
    const chunks = [];
    const recorder = new MediaRecorder(stream, { mimeType: supported, videoBitsPerSecond, audioBitsPerSecond: 96000 });
    recorder.addEventListener("dataavailable", (event) => { if (event.data && event.data.size) chunks.push(event.data); });

    const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
    let frameHandle = null;
    const drawFrame = () => {
      if (video.paused || video.ended) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (onProgress) onProgress(Math.min(99, Math.round((video.currentTime / duration) * 100)));
      frameHandle = requestAnimationFrame(drawFrame);
    };

    try {
      recorder.start(1000);
      await video.play();
      drawFrame();
      await new Promise((resolve, reject) => {
        const check = setInterval(() => {
          if (shouldCancel && shouldCancel()) {
            clearInterval(check);
            reject(Object.assign(new Error("تم إلغاء تجهيز الفيديو."), { cancelled: true }));
          }
        }, 250);
        video.addEventListener("ended", () => { clearInterval(check); resolve(); }, { once: true });
      });
    } finally {
      if (frameHandle) cancelAnimationFrame(frameHandle);
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
      for (const track of stream.getTracks()) track.stop();
      if (source) for (const track of source.getTracks()) track.stop();
      video.pause();
      URL.revokeObjectURL(video.src);
    }

    const blob = new Blob(chunks, { type: supported.split(";")[0] });
    if (!blob.size) throw new Error("تعذر تجهيز الفيديو.");
    return blob;
  }

  async function sendMediaFile(file) {
    if (!state.active || state.active.type === "virtual-ai") return;
    const isVideo = file.type.startsWith("video/");
    const isImage = file.type.startsWith("image/");
    let blob = file;
    if (isVideo && file.size <= VIDEO_MAX_BYTES) {
      // Already inside the limit: send the original file untouched. No re-encode,
      // no waiting, and the quality stays exactly as it was shot.
      blob = file;
      showUploadProgress("جارٍ رفع الفيديو…");
      updateUploadProgress(0, "جارٍ رفع الفيديو… · " + (file.size / (1024 * 1024)).toFixed(1) + " ميجابايت");
    } else if (isVideo) {
      showUploadProgress("جارٍ تجهيز الفيديو…");
      try {
        const native = await compressVideoNative(file, {
          onProgress: (percent) => updateUploadProgress(percent, "جارٍ ضغط الفيديو… " + percent + "%")
        }).catch(() => null);
        if (native && native.size) {
          blob = native;
        } else {
          blob = await compressVideo(file, {
            onProgress: (percent) => updateUploadProgress(percent, "جارٍ ضغط الفيديو… " + percent + "%"),
            shouldCancel: () => upload.cancelRequested
          });
        }
      } catch (error) {
        hideUploadProgress();
        if (error.cancelled) return status("تم إلغاء إرسال الفيديو.");
        return status(error.message, true);
      }
      updateUploadProgress(100, "الفيديو جاهز · " + (blob.size / (1024 * 1024)).toFixed(1) + " ميجابايت");
      if (blob.size > VIDEO_MAX_BYTES) {
        hideUploadProgress();
        return status("الفيديو لسه كبير بعد الضغط (" + (blob.size / (1024 * 1024)).toFixed(1) +
          " ميجابايت). أقصى حجم " + Math.round(VIDEO_MAX_BYTES / (1024 * 1024)) + " ميجابايت — جرّب مقطع أقصر.", true);
      }
    } else {
      status("جارٍ تجهيز المرفق…");
      blob = isImage ? await compressImage(file) : file;
      if (blob.size > MEDIA_MAX_BYTES) {
        return status("حجم المرفق أكبر من 2 ميجابايت.", true);
      }
    }
    const key = await getConversationKey(state.active);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, bytes));
    const adminCopy = await encryptBytesForAdmin(bytes);
    const caption = $("#message-input").value.trim() || (isImage ? "" : file.name);
    const payload = await encryptMessage(caption, key);
    const adminText = await encryptForAdmin(caption);
    const sent = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages", {
      method: "POST", body: JSON.stringify({ ...payload, ...adminText })
    });
    const attachmentBody = JSON.stringify({
      kind: isImage ? "image" : "file",
      mime: blob.type || file.type || "application/octet-stream",
      byteSize: bytes.length,
      nonce: b64(nonce),
      cryptoVersion: 1,
      chunks: splitBase64(b64(sealed), MEDIA_CHUNK_CHARS),
      admin: adminCopy ? {
        salt: adminCopy.salt,
        nonce: adminCopy.nonce,
        ephemeralPublicKey: adminCopy.ephemeralPublicKey,
        chunks: splitBase64(adminCopy.ciphertext, MEDIA_CHUNK_CHARS)
      } : { chunks: [] }
    });
    if (isVideo) {
      showUploadProgress("جارٍ رفع الفيديو…");
      updateUploadProgress(0, "جارٍ رفع الفيديو…");
    }
    try {
      await apiUpload("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages/" +
        encodeURIComponent(sent.message.id) + "/attachments", attachmentBody, {
        onProgress: (percent) => {
          if (isVideo) updateUploadProgress(percent, "جارٍ رفع الفيديو… " + percent + "%");
        }
      });
    } catch (error) {
      if (isVideo) hideUploadProgress();
      throw error;
    }
    if (isVideo) hideUploadProgress();
    $("#message-input").value = "";
    clearReply();
    status("تم إرسال المرفق.");
    await renderMessages();
    await refreshConversations();
  }

  async function loadMedia(message, attachment) {
    if (state.mediaUrls.has(attachment.id)) return state.mediaUrls.get(attachment.id);
    const data = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages/" +
      encodeURIComponent(message.id) + "/attachments");
    const item = (data.attachments || []).find((entry) => entry.id === attachment.id);
    if (!item) throw new Error("المرفق غير متاح.");
    const key = await getConversationKey(state.active);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(item.nonce) }, key, unb64(item.chunks.join(""))
    );
    const url = URL.createObjectURL(new Blob([plain], { type: item.mime }));
    state.mediaUrls.set(attachment.id, url);
    return url;
  }

  function renderAttachment(message, attachment, bubble, before) {
    const holder = document.createElement("div");
    holder.className = "bubble-media";
    holder.textContent = "جارٍ تحميل المرفق…";
    bubble.insertBefore(holder, before);
    loadMedia(message, attachment).then((url) => {
      holder.replaceChildren();
      if (attachment.kind !== "image" && (attachment.mime || "").startsWith("audio/")) {
        renderVoiceBubble(holder, url, attachment);
        return;
      }
      if ((attachment.mime || "").startsWith("video/")) {
        holder.classList.add("is-video");
        const player = document.createElement("video");
        player.src = url;
        player.controls = true;
        player.playsInline = true;
        player.preload = "metadata";
        player.setAttribute("aria-label", "فيديو مرفق");
        holder.append(player);
        return;
      }
      if (attachment.kind === "image") {
        holder.classList.add("is-image");
        const image = document.createElement("img");
        image.src = url;
        image.alt = "صورة مرفقة";
        image.loading = "lazy";
        image.addEventListener("click", (event) => {
          event.stopPropagation();
          $("#media-viewer-image").src = url;
          openDialog("#media-viewer-dialog");
        });
        holder.append(image);
      } else {
        const link = document.createElement("a");
        link.className = "file-card";
        link.href = url;
        link.download = "ملف";
        link.textContent = "تنزيل الملف · " + Math.round(attachment.byteSize / 1024) + " كيلوبايت";
        holder.append(link);
      }
    }).catch(() => {
      holder.textContent = "تعذر فتح المرفق على هذا الجهاز.";
      holder.classList.add("failed");
    });
  }

  // A group whose key was rotated while this device was idle answers
  // KEY_VERSION_MISMATCH. Catch up on the new version and send once more rather
  // than showing the person an error they cannot act on.
  async function sendWithKeyRetry(body) {
    try {
      return await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages", {
        method: "POST", body: JSON.stringify(body)
      });
    } catch (error) {
      if (!/KEY_VERSION_MISMATCH|409/.test(String(error.message)) || state.active.type !== "group") throw error;
      await syncGroupKey(state.active);
      const refreshed = await encryptMessage(body.__plainText || "", state.conversationKey);
      const retryBody = { ...refreshed, ...(body.adminCiphertext ? {
        adminCiphertext: body.adminCiphertext, adminNonce: body.adminNonce,
        adminSalt: body.adminSalt, adminEphemeralPublicKey: body.adminEphemeralPublicKey
      } : {}) };
      if (body.replyToMessageId) retryBody.replyToMessageId = body.replyToMessageId;
      retryBody.keyVersion = state.conversationKeyVersion;
      return api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages", {
        method: "POST", body: JSON.stringify(retryBody)
      });
    }
  }

  // A reply that failed used to be saved as an assistant turn, so the next
  // question carried "تعذر الحصول على رد الآن" as if the assistant had said it,
  // and the model answered that sentence instead of the new question. The error
  // stays beside the history now, with a retry that resends the same question.
  async function requestAiReply() {
    if (!state.aiHistory.length || state.aiPending) return;
    state.aiPending = true;
    state.aiError = "";
    state.aiErrorCode = "";
    await renderMessages();
    try {
      const result = await api("/v1/ai/chat", {
        method: "POST",
        body: JSON.stringify({ messages: state.aiHistory.slice(-12) })
      });
      if (!result.assistant?.content) throw new Error("لم يصل رد من Private Chat AI.");
      state.aiHistory.push({ role: "assistant", content: result.assistant.content });
      saveAiHistory();
      showAiUsage(result.usage);
    } catch (error) {
      state.aiError = error.message;
      state.aiErrorCode = error.code || "";
    } finally {
      state.aiPending = false;
      await renderMessages();
    }
  }

  async function retryAiReply() {
    if (state.aiPending) return;
    const last = state.aiHistory[state.aiHistory.length - 1];
    if (!last || last.role !== "user") return;
    await requestAiReply();
  }

  // How much of the daily allowance is left used to flash by as a toast and then
  // vanish. It sits under the title now, where it can be read before writing.
  function showAiUsage(usage) {
    if (!usage || !usage.dailyLimit) return;
    if (!state.active || state.active.type !== "virtual-ai") return;
    const subtitle = $("#chat-subtitle");
    if (!subtitle) return;
    const left = Math.max(0, Number(usage.dailyLimit) - Number(usage.usedToday || 0));
    subtitle.textContent = "المساعد الذكي · باقي " + left + " من " + usage.dailyLimit + " النهاردة";
  }

  const AI_SUGGESTIONS = [
    "اكتبلي رد مؤدب على رسالة متأخرة",
    "لخصلي النص ده في نقطتين",
    "ترجم الرسالة دي للإنجليزي",
    "اقترحلي ٣ ردود على دعوة"
  ];

  // An empty AI chat was one grey sentence. Four starters show what it is good
  // at; tapping one writes the words into the box so they can be edited first.
  function buildAiSuggestions() {
    const wrap = document.createElement("div");
    wrap.className = "ai-suggestions";
    for (const text of AI_SUGGESTIONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ai-suggestion";
      button.textContent = text;
      button.addEventListener("click", () => {
        const input = $("#message-input");
        if (!input) return;
        input.value = text;
        input.focus();
      });
      wrap.append(button);
    }
    return wrap;
  }

  async function sendMessage(event) {
    event.preventDefault();
    const input = $("#message-input");
    const text = input.value.trim();
    if (!text || !state.active) return;
    const button = $("#send-form button");
    button.disabled = true;
    try {
      if (state.active.type === "virtual-ai") {
        input.value = "";
        state.aiHistory.push({ role: "user", content: text });
        saveAiHistory();
        await requestAiReply();
        return;
      }
      if (state.editing) {
        if (await submitEdit(text)) {
          input.value = "";
          return;
        }
      }
      const key = await getConversationKey(state.active);
      const payload = await encryptMessage(text, key);
      const adminCopy = await encryptForAdmin(text);
      const body = { ...payload, ...(adminCopy || {}) };
      if (state.active.type === "group" && state.conversationKeyVersion) {
        body.keyVersion = state.conversationKeyVersion;
        body.__plainText = text;
      }
      if (state.replyTo?.id) body.replyToMessageId = state.replyTo.id;
      if (state.replyToStatus?.id) {
        const statusId = state.replyToStatus.id;
        try {
          await api("/v1/statuses/" + encodeURIComponent(statusId) + "/reply", {
            method: "POST", body: JSON.stringify(body)
          });
          input.value = "";
          clearReply();
          clearStatusReply();
          await renderMessages();
          await refreshConversations();
          status("تم إرسال الرد على الحالة.");
          return;
        } catch {
          // The status may have ended or been deleted between opening it and
          // sending. The words still go through, just as a plain message.
          clearStatusReply();
          status("الحالة انتهت أو اتحذفت، فهتتبعت كرسالة عادية.", true);
        }
      }
      await sendWithKeyRetry(body);
      input.value = "";
      clearReply();
      await renderMessages();
      await refreshConversations();
    } finally {
      button.disabled = false;
    }
  }

  async function showBlocks() {
    const data = await api("/v1/blocks");
    $("#messenger").classList.remove("mobile-chat-open");
    renderBlockList($("#blocked-by-me"), data.blockedByMe || [], true);
    renderBlockList($("#blocked-me"), data.blockedMe || [], false);
    showSinglePage("#blocks-panel");
  }

  function renderBlockList(host, users, canUnblock) {
    host.replaceChildren();
    if (!users.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد حسابات.";
      host.append(empty);
      return;
    }
    for (const user of users) {
      const row = document.createElement("div");
      row.className = "block-row";
      const label = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = user.username;
      const id = document.createElement("small");
      id.textContent = "Private ID: " + user.privateId;
      label.append(name, id);
      row.append(label);
      if (canUnblock) {
        const button = document.createElement("button");
        button.className = "quiet-button";
        button.textContent = "إلغاء الحظر";
        button.addEventListener("click", () => {
          api("/v1/users/" + encodeURIComponent(user.privateId) + "/block", { method: "DELETE" })
            .then(showBlocks)
            .then(() => status("تم إلغاء الحظر."))
            .catch((error) => status(error.message, true));
        });
        row.append(button);
      }
      host.append(row);
    }
  }

  async function reportMessage(message) {
    if (!message || message.senderId === state.user.id) return;
    const reasonCode = prompt("سبب البلاغ: spam أو harassment أو impersonation أو other", "other");
    if (!["spam", "harassment", "impersonation", "other"].includes(reasonCode)) return;
    await api("/v1/reports/messages", {
      method: "POST",
      body: JSON.stringify({ messageId: message.id, reasonCode })
    });
    status("تم إرسال البلاغ للمراجعة.");
  }

  async function blockCurrentPeer() {
    if (!state.active || state.active.type !== "direct" || !state.active.peer?.privateId) return;
    if (!confirm("هل تريد حظر هذا الحساب؟")) return;
    await api("/v1/users/" + encodeURIComponent(state.active.peer.privateId) + "/block", { method: "POST", body: "{}" });
    status("تم حظر الحساب.");
    await refreshConversations();
  }



  function renderAdminAiMessages() {
    const host = $("#admin-ai-messages");
    if (!host) return;
    host.replaceChildren();
    if (!state.adminAiHistory.length) {
      const welcome = document.createElement("p");
      welcome.className = "empty-state";
      welcome.textContent = "مساعد الإدارة جاهز. يمكنك طلب ملخص الحسابات أو البحث عن مستخدم أو مراجعة البلاغات.";
      host.append(welcome);
      return;
    }
    for (const message of state.adminAiHistory) {
      const bubble = document.createElement("article");
      bubble.className = "chat-message " + (message.role === "user" ? "mine" : "theirs");
      const content = document.createElement("span");
      content.textContent = message.content;
      bubble.append(content);
      host.append(bubble);
    }
    host.scrollTop = host.scrollHeight;
  }

  function buildAdminAiWorkspace(query) {
    const workspace = state.adminWorkspace;
    const normalized = String(query || "").toLocaleLowerCase("ar");
    // Private IDs run from two to ten digits, so a bare number only counts as an
    // ID when it matches an account in the workspace.
    const knownPrivateIds = new Set(workspace.users.map(user => String(user.privateId)));
    const privateId = (normalized.match(/\b\d{2,10}\b/g) || []).find(token => knownPrivateIds.has(token)) || "";
    const words = normalized.split(/[^\p{L}\p{N}_]+/u).filter(word => word.length >= 3).slice(0, 8);
    const score = (value) => {
      const text = String(value || "").toLocaleLowerCase("ar");
      let total = 0;
      for (const word of words) if (text.includes(word)) total += 1;
      return total;
    };
    const users = [...workspace.users].sort((x, y) => {
      const xs = (privateId && x.privateId === privateId ? 100 : 0) + score(x.username + " " + x.email);
      const ys = (privateId && y.privateId === privateId ? 100 : 0) + score(y.username + " " + y.email);
      return ys - xs;
    }).slice(0, 15);
    const relevantIds = new Set(users.map(user => user.privateId));
    const conversations = [...workspace.conversations].sort((x, y) => {
      const xs = (privateId && (x.participantPrivateIds || "").split(",").includes(privateId) ? 100 : 0) + score(x.title + " " + x.participants);
      const ys = (privateId && (y.participantPrivateIds || "").split(",").includes(privateId) ? 100 : 0) + score(y.title + " " + y.participants);
      return ys - xs;
    }).slice(0, 15);
    const conversationIds = new Set(conversations.map(item => item.id));
    const messages = [...workspace.messages].map(message => ({
      ...message,
      _score: (privateId && message.senderPrivateId === privateId ? 100 : 0) +
        (relevantIds.has(message.senderPrivateId) ? 10 : 0) + (conversationIds.has(message.conversationId) ? 80 : 0) + score(message.content)
    })).sort((x, y) => y._score - x._score || String(y.createdAt).localeCompare(String(x.createdAt)))
      .slice(0, 20).map(({ _score, id, ...message }) => ({ ...message, content: String(message.content || "").slice(0, 600) }));
    const reports = [...workspace.reports].slice(0, 12);
    const audit = [...workspace.audit].slice(-12);
    return {
      users, conversations, messages, reports, audit,
      coverage: "هذه لقطة محدودة من البيانات التي حمّلها المدير في صفحة الإدارة الحالية فقط. عدد الحسابات المحمّلة: " +
        workspace.users.length + "، المحادثات المحمّلة: " + workspace.conversations.length +
        "، الرسائل التي فتحها وفك تشفيرها المدير: " + workspace.messages.length +
        ". قد تكون هناك صفحات حسابات أو محادثات أخرى لم تُحمّل، وقد تكون رسائل أقدم لم تُفتح. الرسائل القديمة التي لا تحتوي نسخة مخصصة لمفتاح الإدارة غير متاحة."
    };
  }

  async function sendAdminAiMessage(event) {
    event.preventDefault();
    if (state.adminRole !== "admin") return;
    const input = $("#admin-ai-input");
    const textValue = input.value.trim();
    if (!textValue) return;
    input.value = "";
    state.adminAiHistory.push({ role: "user", content: textValue });
    renderAdminAiMessages();
    const button = $("#admin-ai-form button");
    button.disabled = true;
    try {
      const result = await api("/v1/admin/ai/chat", {
        method: "POST",
        body: JSON.stringify({
          messages: state.adminAiHistory.slice(-6).map(message => ({ ...message, content: String(message.content || "").slice(0, 1200) })),
          workspace: buildAdminAiWorkspace(textValue)
        })
      });
      if (!result.assistant?.content) throw new Error("لم يصل رد من مساعد الإدارة.");
      state.adminAiHistory.push({ role: "assistant", content: result.assistant.content });
      status("مساعد الإدارة بحث في البيانات المحمّلة من صفحتك الخاصة فقط.");
    } catch (error) {
      state.adminAiHistory.push({ role: "assistant", content: "تعذر إكمال البحث: " + error.message });
    } finally {
      button.disabled = false;
      renderAdminAiMessages();
    }
  }

  async function detectAdminRole() {
    state.adminRole = null;
    $("#open-admin").hidden = true;
    try {
      const result = await api("/v1/admin/me");
      state.adminRole = result.role;
      $("#open-admin").hidden = false;
      if (result.role === "admin") $("#account-label").textContent = state.user.username + " · Admin ID 0";
    } catch {
      // Ordinary accounts do not receive access to the admin interface.
    }
  }

  async function openAdminPanel() {
    if (!state.adminRole) return;
    $("#messenger").classList.remove("mobile-chat-open");
    showSinglePage("#admin-panel");
    state.adminWorkspace = { users: [], conversations: [], messages: [], reports: [], audit: [], usersOffset: 0, conversationsOffset: 0, usersHasMore: false, conversationsHasMore: false, currentConversationComplete: false };
    try {
      await Promise.all([loadAdminReports(), loadAdminUsers(true)]);
      if (state.adminRole === "admin") {
        $("#admin-ai-section").hidden = false;
        renderAdminAiMessages();
        $("#admin-audit-section").hidden = false;
        await Promise.all([loadAdminAudit(), loadAdminConversations(true)]);
      } else {
        $("#admin-ai-section").hidden = true;
        $("#admin-audit-section").hidden = true;
      }
    } catch (error) {
      showAdminLoadFailure(error);
    }
  }

  // An admin panel that opens and stays blank is the worst kind of empty screen:
  // the person cannot tell whether there is no data or whether they lost access.
  function showAdminLoadFailure(error) {
    const raw = error && error.message ? error.message : "";
    const message = raw === "ADMIN_FORBIDDEN"
      ? "الحساب ده مش مفعّل كأدمن، فمفيش بيانات تتعرض. اطلب من مسؤول النظام يفعّل صلاحية الإدارة لحسابك."
      : "تعذر تحميل بيانات الإدارة" + (raw ? ": " + raw : ".") + " اقفل اللوحة وافتحها تاني، ولو المشكلة مستمرة قول للمسؤول.";
    for (const selector of ["#admin-users", "#admin-reports", "#admin-audit", "#admin-conversations"]) {
      const host = $(selector);
      if (!host || host.hidden || host.closest("[hidden]")) continue;
      host.replaceChildren();
      const note = document.createElement("p");
      note.className = "empty-state";
      note.textContent = message;
      host.append(note);
    }
    status(message, true);
  }

  async function loadAdminUsers(reset = false) {
    const workspace = state.adminWorkspace;
    const offset = reset ? 0 : workspace.usersOffset;
    const data = await api("/v1/admin/users?offset=" + offset);
    if (reset) workspace.users = [];
    const seen = new Set(workspace.users.map(user => user.privateId));
    for (const user of data.users || []) if (!seen.has(user.privateId)) workspace.users.push(user);
    workspace.usersOffset = data.nextOffset || (offset + (data.users || []).length);
    workspace.usersHasMore = !!data.hasMore;
    renderAdminUsers(workspace.users);
    const more = $("#admin-users-more");
    if (more) more.hidden = !workspace.usersHasMore;
  }

  // One user row, wherever it is drawn. Before this, the same account showed
  // only "its conversations" from the default list and the full moderation
  // buttons only after a search, which read like the controls were missing.
  function buildAdminUserRow(user) {
    const row = document.createElement("article");
    row.className = "admin-user-row";
    const info = document.createElement("div");
    info.className = "admin-user-info";
    const name = document.createElement("strong");
    name.textContent = user.username;
    const meta = document.createElement("small");
    const suspendedUntil = user.suspendedUntil ? new Date(user.suspendedUntil) : null;
    const suspended = suspendedUntil && suspendedUntil.getTime() > Date.now();
    meta.textContent = "Private ID: " + user.privateId + " · " + (user.email || "بريد غير متاح") +
      (user.disabledAt ? " · محظور دائمًا" : suspended ? " · موقوف مؤقتًا حتى " + suspendedUntil.toLocaleString("ar-EG") : " · نشط") +
      (user.role ? " · الدور: " + user.role : "") +
      (user.blockedByAdmin ? " · محظور إداريًا" : "");
    info.append(name, meta);
    if (user.protected) {
      // One short line under the account: who can still act on it.
      const protection = document.createElement("small");
      protection.className = "admin-user-protected";
      protection.textContent = "محمي — الحظر والإيقاف منك إنت بس.";
      info.append(protection);
    }
    const actions = document.createElement("div");
    actions.className = "admin-actions";
    if (state.adminRole === "admin") {
      // A switch, not a dialog: he flips protection on and off himself, and the
      // state is visible on the row without opening anything. Same endpoint the
      // old button used, and flipping back is the undo.
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "protect-switch";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", user.protected ? "true" : "false");
      toggle.setAttribute("aria-label", "حماية حساب " + user.username);
      const track = document.createElement("span");
      track.className = "protect-switch-track";
      track.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "protect-switch-label";
      label.textContent = user.protected ? "محمي" : "حماية";
      toggle.append(track, label);
      toggle.addEventListener("click", async () => {
        const next = !user.protected;
        toggle.disabled = true;
        try {
          await api("/v1/admin/users/" + user.privateId + (next ? "/protect" : "/unprotect"), {
            method: "POST", body: JSON.stringify({ reason: "إجراء من لوحة الإدارة" })
          });
          status(next
            ? "تم تفعيل الحماية — الحساب مش هيتحظر ولا يتوقف من أي حد غيرك."
            : "تم إلغاء الحماية — الحساب رجع زي أي حساب تاني.");
          await refreshAdminUsers();
          await refreshAdminAudit();
        } catch (error) {
          status(error.message, true);
        } finally {
          toggle.disabled = false;
        }
      });
      actions.append(toggle);
    }
    const conversationsButton = document.createElement("button");
    conversationsButton.className = "quiet-button";
    conversationsButton.textContent = "محادثات المستخدم";
    conversationsButton.addEventListener("click", () => filterAdminConversationsForUser(user));
    actions.append(conversationsButton);
    const makeAction = (label, handler, hint) => {
      const button = document.createElement("button");
      button.className = "quiet-button";
      button.textContent = label;
      if (hint) button.title = hint;
      button.addEventListener("click", () => handler().catch((error) => status(error.message, true)));
      actions.append(button);
    };
    if (state.adminRole !== "support") {
      makeAction(user.blockedByAdmin ? "إلغاء الحظر الإداري" : "حظر", async () => {
        if (user.blockedByAdmin) {
          await api("/v1/admin/users/" + user.privateId + "/block", { method: "DELETE" });
        } else {
          await api("/v1/admin/users/" + user.privateId + "/block", { method: "POST", body: JSON.stringify({ reason: "إجراء من لوحة الإدارة" }) });
        }
        status("تم تحديث الحظر الإداري.");
        await refreshAdminUsers();
      });
    }
    // A permanent ban keeps the data and stays until the admin lifts it; a
    // temporary suspension ends by itself and the account simply works again.
    makeAction(user.disabledAt ? "رفع الحظر الدائم" : "حظر دائم", async () => {
      const question = user.disabledAt
        ? "أرفع الحظر الدائم عن حساب " + user.username + "؟"
        : "أحظر حساب " + user.username + " حظرًا دائمًا؟ البيانات بتفضل، وتقدر ترفعه في أي وقت.";
      if (!window.confirm(question)) return;
      if (user.disabledAt) {
        await api("/v1/admin/users/" + user.privateId + "/disable", { method: "DELETE" });
      } else {
        await api("/v1/admin/users/" + user.privateId + "/disable", { method: "POST", body: JSON.stringify({ reason: "حظر دائم من لوحة الإدارة" }) });
      }
      status(user.disabledAt ? "تم رفع الحظر الدائم." : "تم الحظر الدائم.");
      await refreshAdminUsers();
      await refreshAdminAudit();
    });
    if (suspended) {
      makeAction("إلغاء الإيقاف المؤقت", async () => {
        if (!window.confirm("أرجع حساب " + user.username + " قبل نهاية المدة؟")) return;
        await api("/v1/admin/users/" + user.privateId + "/suspend", { method: "DELETE" });
        status("تم إلغاء الإيقاف المؤقت.");
        await refreshAdminUsers();
        await refreshAdminAudit();
      });
    } else {
      makeAction("إيقاف مؤقت", async () => {
        const answer = prompt("مدة الإيقاف بالأيام: 1 أو 7 أو 30، أو اكتب عدد الأيام اللي تريده.", "7");
        if (answer === null) return;
        const days = Number(String(answer).replace(/[^0-9.]/g, ""));
        if (!Number.isFinite(days) || days < 1) {
          status("اكتب مدة صحيحة بالأيام.", true);
          return;
        }
        if (!window.confirm("أوقف حساب " + user.username + " لمدة " + days + " يوم؟ هيرجع لوحده بعدها.")) return;
        await api("/v1/admin/users/" + user.privateId + "/suspend", {
          method: "POST", body: JSON.stringify({ hours: Math.round(days * 24), reason: "إيقاف مؤقت من لوحة الإدارة" })
        });
        status("تم الإيقاف المؤقت لمدة " + days + " يوم.");
        await refreshAdminUsers();
        await refreshAdminAudit();
      });
    }
    // Protection stops everyone else from blocking, banning or suspending an
    // account. The primary admin keeps full control over it either way.
    row.append(info, actions);
    return row;
  }

  // Re-draw whichever list is on screen: the search results if a search is
  // active, otherwise the loaded page.
  async function refreshAdminAudit() {
    try { await loadAdminAudit(); } catch { /* the audit list is a side panel */ }
  }

  async function refreshAdminUsers() {
    const query = $("#admin-query").value.trim();
    if (query.length >= 2) {
      await searchAdminUsers();
      return;
    }
    await loadAdminUsers(true);
  }

  function renderAdminUsers(users) {
    const host = $("#admin-users");
    host.replaceChildren();
    for (const user of users || []) host.append(buildAdminUserRow(user));
    if (!(users || []).length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد حسابات ضمن النتائج المحمّلة.";
      host.append(empty);
    }
  }

  async function loadMoreAdminUsers() {
    await loadAdminUsers(false);
  }

  async function searchAdminUsers() {
    const query = $("#admin-query").value.trim();
    if (query.length < 2) {
      status("اكتب حرفين على الأقل للبحث.");
      return;
    }
    const data = await api("/v1/admin/users?q=" + encodeURIComponent(query));
    const existingUsers = new Map(state.adminWorkspace.users.map(user => [user.privateId, user]));
    for (const user of data.users || []) existingUsers.set(user.privateId, user);
    state.adminWorkspace.users = Array.from(existingUsers.values());
    const host = $("#admin-users");
    host.replaceChildren();
    for (const user of data.users || []) host.append(buildAdminUserRow(user));
    if (!(data.users || []).length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد نتائج.";
      host.append(empty);
    }
  }

  async function loadAdminConversations(reset = false) {
    const workspace = state.adminWorkspace;
    const offset = reset ? 0 : workspace.conversationsOffset;
    const data = await api("/v1/admin/conversations?offset=" + offset);
    if (reset) workspace.conversations = [];
    const seen = new Set(workspace.conversations.map(item => item.id));
    for (const item of data.conversations || []) if (!seen.has(item.id)) workspace.conversations.push(item);
    workspace.conversationsOffset = data.nextOffset || (offset + (data.conversations || []).length);
    workspace.conversationsHasMore = !!data.hasMore;
    renderAdminConversations(workspace.conversations);
    const more = $("#admin-conversations-more");
    if (more) more.hidden = !workspace.conversationsHasMore;
  }

  function renderAdminConversations(conversations) {
    const host = $("#admin-conversations");
    host.replaceChildren();
    for (const conversation of conversations || []) {
      const row = document.createElement("article");
      row.className = "admin-user-row";
      const info = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = conversation.title || (conversation.type === "group" ? "مجموعة" : "محادثة فردية");
      const meta = document.createElement("small");
      meta.textContent = (conversation.participants || "مستخدمون") + " · " + conversation.messageCount + " رسالة متاحة";
      info.append(title, meta);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet-button";
      button.textContent = "عرض الرسائل";
      button.addEventListener("click", () => openAdminConversation(conversation.id).catch(error => status(error.message, true)));
      row.append(info, button);
      host.append(row);
    }
    if (!(conversations || []).length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد رسائل متاحة في الأرشيف ضمن هذه النتائج.";
      host.append(empty);
    }
  }

  function filterAdminConversationsForUser(user) {
    const id = String(user.privateId || "");
    const filtered = state.adminWorkspace.conversations.filter(item =>
      (item.participantPrivateIds || "").split(",").includes(id)
    );
    renderAdminConversations(filtered);
    const heading = $("#admin-conversations-heading");
    if (heading) heading.textContent = "محادثات " + user.username + " · Private ID " + id;
    $("#admin-conversation-messages").hidden = true;
    status(filtered.length ? "تم عرض المحادثات المرتبطة بالحساب." : "لا توجد محادثات مؤرشفة لهذا الحساب ضمن البيانات المحمّلة.");
  }

  async function loadMoreAdminConversations() {
    await loadAdminConversations(false);
  }

  async function openAdminConversation(conversationId) {
    const reason = prompt("اكتب سبب الاطلاع الإداري على هذه المحادثة (سيُسجّل في سجل الإدارة):", "مراجعة أمنية");
    if (!reason || reason.trim().length < 5) return;
    const host = $("#admin-conversation-messages");
    host.replaceChildren();
    host.hidden = false;
    const heading = document.createElement("h3");
    heading.textContent = "محتوى المحادثة";
    const list = document.createElement("div");
    list.id = "admin-archive-message-list";
    host.append(heading, list);
    adminArchiveContext = { conversationId, reason: reason.trim(), before: null, hasMore: false };
    await loadAdminConversationPage(false);
  }

  // An edited message can never quietly rewrite the record: the admin can open
  // the versions that were replaced and read them with the same archive key.
  function buildAdminEditHistory(context, message) {
    const wrapper = document.createElement("div");
    wrapper.className = "admin-edit-history-wrap";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quiet-button admin-edit-history-toggle";
    const count = Number(message.editCount || 0);
    button.textContent = count > 1 ? `سجل التعديل (${count})` : "سجل التعديل";
    const host = document.createElement("div");
    host.className = "admin-edit-history";
    host.hidden = true;
    button.addEventListener("click", async () => {
      if (!host.hidden) { host.hidden = true; return; }
      host.hidden = false;
      if (host.dataset.loaded) return;
      button.disabled = true;
      try {
        const data = await api("/v1/admin/conversations/" + encodeURIComponent(context.conversationId) +
          "/messages/" + encodeURIComponent(message.id) + "/edits", {
          method: "POST", body: JSON.stringify({ reason: context.reason })
        });
        const rows = data.edits || [];
        if (!rows.length) {
          const empty = document.createElement("p");
          empty.className = "empty-state";
          empty.textContent = "لا توجد نسخ سابقة محفوظة لهذه الرسالة.";
          host.append(empty);
        }
        for (const row of rows) {
          const version = document.createElement("div");
          version.className = "admin-edit-version";
          const when = document.createElement("small");
          when.textContent = "قبل التعديل · " + parseServerDate(row.editedAt).toLocaleString("ar-EG");
          const text = document.createElement("p");
          try { text.textContent = await decryptAdminMessage(row); }
          catch { text.textContent = "تعذر فك تشفير هذه النسخة بالمفتاح الإداري."; }
          version.append(when, text);
          host.append(version);
        }
        host.dataset.loaded = "1";
      } catch (error) {
        host.hidden = true;
        status(error.message, true);
      } finally {
        button.disabled = false;
      }
    });
    wrapper.append(button, host);
    return wrapper;
  }

  async function loadAdminConversationPage(older) {
    if (!adminArchiveContext) return;
    const context = adminArchiveContext;
    const body = { reason: context.reason };
    if (older && context.before) {
      body.beforeCreatedAt = context.before.createdAt;
      body.beforeId = context.before.id;
    }
    const data = await api("/v1/admin/conversations/" + encodeURIComponent(context.conversationId) + "/messages", {
      method: "POST", body: JSON.stringify(body)
    });
    const list = document.querySelector("#admin-archive-message-list");
    const fragment = document.createDocumentFragment();
    for (const message of data.messages || []) {
      const bubble = document.createElement("article");
      bubble.className = "admin-archive-message";
      bubble.dataset.messageId = message.id;
      const sender = document.createElement("strong");
      sender.textContent = message.senderUsername + " · " + message.senderPrivateId;
      const content = document.createElement("p");
      let plainContent = "";
      try { plainContent = await decryptAdminMessage(message); content.textContent = plainContent; }
      catch { content.textContent = "تعذر فك تشفير الرسالة بهذا المفتاح الإداري."; }
      if (plainContent) {
        const workspaceMessages = state.adminWorkspace.messages;
        if (!workspaceMessages.some(item => item.id === message.id)) workspaceMessages.push({
          id: message.id, conversationId: context.conversationId, senderUsername: message.senderUsername,
          senderPrivateId: message.senderPrivateId, createdAt: message.createdAt, content: plainContent
        });
        if (workspaceMessages.length > 1000) workspaceMessages.splice(0, workspaceMessages.length - 1000);
      }
      const meta = document.createElement("small");
      meta.textContent = parseServerDate(message.createdAt).toLocaleString("ar-EG");
      if (message.editedAt) meta.textContent += " · تم التعديل";
      bubble.append(sender, content, meta);
      const media = (message.attachments || []).filter(item => item.kind === "image" || item.kind === "file");
      if (media.length) {
        const holder = document.createElement("div");
        holder.className = "admin-archive-media";
        for (const attachment of media) {
          if (!attachment.adminReadable) {
            const note = document.createElement("small");
            note.textContent = "مرفق من قبل تفعيل أرشيف الوسائط، مش ممكن يتفتح بالمفتاح الإداري.";
            holder.append(note);
            continue;
          }
          const open = document.createElement("button");
          open.type = "button";
          open.className = "quiet-button";
          open.textContent = attachment.kind === "image" ? "اعرض الصورة" : "اعرض الملف";
          const target = document.createElement("div");
          open.addEventListener("click", async () => {
            open.disabled = true;
            try {
              const url = await loadAdminAttachment(context, { ...attachment, messageId: message.id });
              target.replaceChildren();
              if (attachment.kind === "image") {
                const img = document.createElement("img");
                img.src = url;
                img.alt = "صورة من المحادثة";
                target.append(img);
              } else {
                const link = document.createElement("a");
                link.href = url;
                link.textContent = "تنزيل الملف";
                target.append(link);
              }
            } catch (error) {
              const note = document.createElement("small");
              note.className = "admin-archive-media-failure";
              note.textContent = error.message || "تعذر فتح المرفق.";
              target.replaceChildren(note);
            } finally {
              open.disabled = false;
            }
          });
          holder.append(open, target);
        }
        bubble.append(holder);
      }
      if (message.editedAt) bubble.append(buildAdminEditHistory(context, message));
      fragment.append(bubble);
    }
    if (older && list.firstChild) list.insertBefore(fragment, list.firstChild);
    else list.append(fragment);
    if (!older && !(data.messages || []).length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد رسائل قابلة للعرض في هذه المحادثة.";
      list.append(empty);
    }
    context.before = data.nextCursor;
    context.hasMore = !!data.hasMore;
    state.adminWorkspace.currentConversationComplete = !data.hasMore;
    document.querySelector("#admin-archive-load-older")?.remove();
    if (data.hasMore) {
      const button = document.createElement("button");
      button.id = "admin-archive-load-older";
      button.type = "button";
      button.className = "quiet-button";
      button.textContent = "تحميل رسائل أقدم";
      button.addEventListener("click", () => {
        button.disabled = true;
        loadAdminConversationPage(true).catch(error => status(error.message, true));
      });
      $("#admin-conversation-messages").append(button);
    }
    status("تم تسجيل عملية الاطلاع في سجل الإدارة.");
  }

  async function loadAdminReports() {
    const data = await api("/v1/admin/reports");
    state.adminWorkspace.reports = data.reports || [];
    const host = $("#admin-reports");
    host.replaceChildren();
    for (const report of data.reports || []) {
      const row = document.createElement("article");
      row.className = "admin-report-row";
      const info = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = "بلاغ: " + report.reasonCode + " · " + report.status;
      const meta = document.createElement("small");
      meta.textContent = "المبلّغ: " + report.reporterUsername + " · الحساب المُبلّغ عنه: " + report.senderUsername + " · " + parseServerDate(report.createdAt).toLocaleString("ar-EG");
      info.append(title, meta);
      const actions = document.createElement("div");
      actions.className = "admin-actions";
      if (report.conversationId) {
        const openButton = document.createElement("button");
        openButton.className = "quiet-button";
        openButton.textContent = "افتح الرسالة المبلّغ عنها";
        openButton.addEventListener("click", async () => {
          try {
            await openAdminConversation(report.conversationId);
            const target = document.querySelector('[data-message-id="' + report.messageId + '"]');
            if (target) {
              target.scrollIntoView({ block: "center" });
              target.style.outline = "3px solid #c0392b";
            } else {
              status("الرسالة مش في أول صفحة من الأرشيف. حمّل رسائل أقدم لحد ما توصلها.", true);
            }
          } catch (error) {
            status(error.message, true);
          }
        });
        actions.append(openButton);
      }
      for (const nextStatus of (state.adminRole === "support" ? [] : ["reviewed", "closed"])) {
        const button = document.createElement("button");
        button.className = "quiet-button";
        button.textContent = nextStatus === "reviewed" ? "تمت المراجعة" : "إغلاق البلاغ";
        button.addEventListener("click", async () => {
          try {
            await api("/v1/admin/reports/" + report.id + "/status", {
              method: "POST", body: JSON.stringify({ status: nextStatus, reason: "مراجعة البلاغ" })
            });
            await loadAdminReports();
            status("تم تحديث البلاغ.");
          } catch (error) {
            status(error.message, true);
          }
        });
        actions.append(button);
      }
      row.append(info, actions);
      host.append(row);
    }
    if (!(data.reports || []).length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد بلاغات.";
      host.append(empty);
    }
  }

  async function loadAdminAudit() {
    const data = await api("/v1/admin/audit");
    state.adminWorkspace.audit = data.events || [];
    const host = $("#admin-audit");
    host.replaceChildren();
    for (const event of data.events || []) {
      const row = document.createElement("article");
      row.className = "admin-audit-row";
      const title = document.createElement("strong");
      title.textContent = event.action;
      const meta = document.createElement("small");
      meta.textContent = "المنفذ: " + event.actorPrivateId + " · المستهدف: " + (event.targetPrivateId || "غير محدد") + " · " + parseServerDate(event.createdAt).toLocaleString("ar-EG");
      row.append(title, meta);
      host.append(row);
    }
    if (!(data.events || []).length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "مفيش عمليات إدارة مسجلة لسه.";
      host.append(empty);
    }
  }


  function profileStorageKey() {
    return "pc_local_profile_" + String(state.user?.privateId || "unknown");
  }

  function loadLocalProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(profileStorageKey()) || "{}");
      state.localProfile = {
        displayName: typeof saved.displayName === "string" ? saved.displayName : (state.user?.username || ""),
        bio: typeof saved.bio === "string" ? saved.bio : "",
        avatar: typeof saved.avatar === "string" ? saved.avatar : "",
        title: typeof saved.title === "string" ? saved.title : ""
      };
    } catch {
      state.localProfile = { displayName: state.user?.username || "", bio: "", avatar: "", title: "" };
    }
  }

  function renderProfileSettings() {
    $("#profile-display-name").value = state.localProfile.displayName || state.user?.username || "";
    $("#profile-title").value = state.localProfile.title || "";
    $("#profile-bio").value = state.localProfile.bio || "";
    $("#settings-private-id").value = String(state.user?.privateId || "");
    const avatar = $("#profile-avatar-preview");
    const placeholder = $("#profile-avatar-placeholder");
    if (state.localProfile.avatar) {
      avatar.src = state.localProfile.avatar;
      avatar.hidden = false;
      placeholder.hidden = true;
    } else {
      avatar.removeAttribute("src");
      avatar.hidden = true;
      placeholder.hidden = false;
    }
    const qr = $("#profile-qr-code");
    qr.replaceChildren();
    $("#qr-fallback").hidden = true;
    if (state.user?.privateId && window.QRCode) {
      new window.QRCode(qr, {
        text: String(state.user.privateId),
        width: 184,
        height: 184,
        correctLevel: window.QRCode.CorrectLevel.M
      });
    } else if (state.user?.privateId) {
      // The QR generator is a third-party script nobody needs until settings
      // open, so it is fetched then instead of on every launch.
      $("#qr-fallback").hidden = false;
      loadQrLibrary().then(() => { if (window.QRCode) renderProfileSettings(); }).catch(() => {});
    } else {
      $("#qr-fallback").hidden = false;
    }
  }

  let qrLibraryPromise = null;

  function loadQrLibrary() {
    if (window.QRCode) return Promise.resolve();
    if (qrLibraryPromise) return qrLibraryPromise;
    qrLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js";
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("QR library unavailable"));
      document.head.append(script);
    });
    return qrLibraryPromise;
  }

  function openSettings() {
    $("#app-menu").hidden = true;
    $("#app-menu-toggle").setAttribute("aria-expanded", "false");
    showSinglePage("#settings-panel");
    loadLocalProfile();
    renderProfileSettings();
    refreshKeyBackupStatus().catch(() => {});
  }

  function closeSettings() {
    showSinglePage("#messenger");
    backToConversationList();
  }

  function saveLocalProfile() {
    const displayName = $("#profile-display-name").value.trim();
    const title = $("#profile-title").value.trim();
    const bio = $("#profile-bio").value.trim();
    if (!displayName || displayName.length > 24) {
      status("اكتب اسم عرض من حرف إلى 24 حرفًا.", true);
      return;
    }
    if (title.length > 30) {
      status("اللقب لازم يكون لحد 30 حرف.", true);
      return;
    }
    state.localProfile.displayName = displayName;
    state.localProfile.title = title;
    state.localProfile.bio = bio;
    try {
      localStorage.setItem(profileStorageKey(), JSON.stringify(state.localProfile));
    } catch {
      status("مساحة التخزين غير كافية. اختر صورة أصغر ثم حاول مجددًا.", true);
      return;
    }
    // The profile other people see lives on the server; the local copy stays as a
    // fallback for a device that is offline.
    api("/v1/me/profile", {
      method: "POST",
      body: JSON.stringify({
        displayName,
        title,
        about: bio,
        avatar: state.localProfile.avatar || ""
      })
    }).then(() => {
      status("تم حفظ الملف الشخصي، وأي حد بيكلمك هيشوفه.");
      return refreshConversations();
    }).catch((error) => status("اتحفظ على الجهاز بس: " + error.message, true));
  }

  async function loadServerProfile() {
    try {
      const data = await api("/v1/me/profile");
      const profile = data.profile || {};
      if (profile.displayName) state.localProfile.displayName = profile.displayName;
      if (profile.title !== null && profile.title !== undefined) state.localProfile.title = profile.title;
      if (profile.about !== null && profile.about !== undefined) state.localProfile.bio = profile.about;
      if (profile.avatar) state.localProfile.avatar = profile.avatar;
      const toggle = $("#read-receipts-toggle");
      if (toggle && data.account) toggle.checked = data.account.readReceipts !== false;
      $("#profile-display-name").value = state.localProfile.displayName || state.user?.username || "";
      $("#profile-title").value = state.localProfile.title || "";
      $("#profile-bio").value = state.localProfile.bio || "";
      const preview = $("#profile-avatar-preview");
      if (preview && state.localProfile.avatar) {
        preview.src = state.localProfile.avatar;
        preview.hidden = false;
        $("#profile-avatar-placeholder").hidden = true;
      }
      localStorage.setItem(profileStorageKey(), JSON.stringify(state.localProfile));
    } catch { /* a device that cannot reach the server keeps the local copy */ }
  }

  async function setReadReceipts(enabled) {
    await api("/v1/me/privacy", { method: "POST", body: JSON.stringify({ readReceipts: enabled }) });
    state.readReceipts = enabled;
    state.lastMessagesSignature = null;
    await renderMessages();
    status(enabled ? "علامات القراءة ظاهرة." : "علامات القراءة مخفية — ومش هتشوف علامات حد تاني.");
  }

  async function setChatReadReceipts(enabled) {
    if (!state.active) return;
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/read-receipts", {
      method: "POST", body: JSON.stringify({ enabled })
    });
    state.active.readReceipts = enabled;
    state.lastMessagesSignature = null;
    updateChatMenuState();
    await renderMessages();
    status(enabled === null ? "المحادثة بقت على إعداد الحساب." : (enabled ? "علامات القراءة ظاهرة في المحادثة دي." : "علامات القراءة مخفية في المحادثة دي."));
  }

  async function setProfileAvatar(file) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      status("اختر صورة بصيغة JPG أو PNG أو WebP.", true);
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      status("حجم الصورة أكبر من 2 ميجابايت.", true);
      return;
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("تعذرت قراءة الصورة."));
      reader.readAsDataURL(file);
    });
    const image = new Image();
    image.src = dataUrl;
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("ملف الصورة غير صالح."));
    });
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 512 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    state.localProfile.avatar = canvas.toDataURL("image/jpeg", 0.82);
    renderProfileSettings();
    status("تم تجهيز صورة البروفايل. اضغط حفظ التغييرات لحفظها.");
  }

  async function copyPrivateId() {
    const privateId = String(state.user?.privateId || "");
    if (!privateId) return status("معرّف الحساب غير متاح.", true);
    try {
      await navigator.clipboard.writeText(privateId);
      status("تم نسخ Private ID.");
    } catch {
      $("#settings-private-id").select();
      status("حدد المعرّف واضغط نسخ من لوحة المفاتيح.");
    }
  }

  // Only one page is on screen at a time. Opening settings, the block list or
  // the admin panel used to leave the previous one visible underneath, so the
  // screens stacked on top of each other.
  function showSinglePage(pageId) {
    for (const id of ["#messenger", "#settings-panel", "#blocks-panel", "#admin-panel"]) {
      const node = $(id);
      if (node) node.hidden = id !== pageId;
    }
  }

  function readAiHistoryStore() {
    try {
      const parsed = JSON.parse(readStored(AI_HISTORY_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function loadAiHistory() {
    if (!state.user) return;
    const mine = readAiHistoryStore()[state.user.id];
    state.aiHistory = Array.isArray(mine)
      ? mine
        .filter((item) => item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string")
        .slice(-AI_HISTORY_LIMIT)
      : [];
  }

  function saveAiHistory() {
    if (!state.user) return;
    const all = readAiHistoryStore();
    all[state.user.id] = state.aiHistory.slice(-AI_HISTORY_LIMIT);
    writeStored(AI_HISTORY_KEY, JSON.stringify(all));
  }

  // --- recovery screens -------------------------------------------------------
  function showRecoveryView(password) {
    state.sessionLocked = true;
    endBootSplash();
    if (password) state.pendingPassword = password;
    const panel = $("#setup-panel");
    if (panel) panel.hidden = false;
    const messenger = $("#messenger");
    if (messenger) messenger.hidden = true;
    for (const id of ["#auth-tabs", "#auth-login-tab", "#auth-register-tab", "#login-form", "#register-form", "#email-verify-form"]) {
      const node = $(id);
      if (node) node.hidden = true;
    }
    $("#auth-title").textContent = "افتح حسابك";
    $("#auth-subtitle").textContent = "الجهاز ده جديد على الحساب. الكود اللي حفظته وقت النسخة الاحتياطية هو اللي يفتحه.";
    const form = $("#recovery-form");
    if (!form) return;
    form.hidden = false;
    const input = $("#recovery-code");
    if (input) {
      input.value = "";
      input.focus();
    }
  }

  async function submitRecovery(event) {
    event.preventDefault();
    const typed = normalizeRecoveryCode($("#recovery-code").value);
    if (base32Decode(typed).length !== RECOVERY_CODE_BYTES) {
      throw new Error("كود الاسترداد ناقص. الكود 32 حرف، والشرطات مش مهمة.");
    }
    const password = state.pendingPassword;
    if (!password) throw new Error("سجّل الدخول تاني عشان نربط المفتاح بكلمة المرور.");
    const button = $("#recovery-form button[type=submit]");
    if (button) button.disabled = true;
    try {
      await openIdentityFromBackup(typed, password);
    } finally {
      if (button) button.disabled = false;
    }
    state.pendingPassword = "";
    enterMessenger();
    await refreshConversations();
    await detectAdminRole();
    status("تم استرداد حسابك. رسايلك القديمة بقت مفتوحة على الجهاز ده.");
  }

  // The other half of the lockout: an account with no message history can still
  // take a fresh key, so a person who never made a backup is not stuck forever.
  // Once there is history the server refuses, and the app says so plainly.
  async function startOverWithNewKey() {
    const password = state.pendingPassword;
    if (!password) throw new Error("سجّل الدخول تاني عشان نكمل.");
    try {
      await unlockIdentity(password, { allowReset: true });
    } catch (error) {
      if (error.code === "IDENTITY_KEY_RESET_BLOCKED_HISTORY_EXISTS") {
        throw new Error("الحساب فيه رسايل متشفرة، والسيرفر مش بيسمح بتغيير المفتاح بعد كده. من غير كود الاسترداد مفيش طريقة تقرا الرسايل دي.");
      }
      throw error;
    }
    state.pendingPassword = "";
    enterMessenger();
    await refreshConversations();
    await detectAdminRole();
    status("بدأنا مفتاح جديد على الجهاز ده.");
  }

  let pendingRecoveryCode = "";

  async function refreshKeyBackupStatus() {
    const label = $("#key-backup-status");
    if (!label) return;
    const create = $("#create-recovery-code");
    const download = $("#download-key-backup");
    label.textContent = "بنتحقق من النسخة المحفوظة…";
    try {
      const blob = await loadRecoveryBackup();
      state.hasKeyBackup = !!blob;
      if (blob) {
        const when = blob.savedAt ? new Date(blob.savedAt).toLocaleDateString("ar-EG") : "";
        label.textContent = "فيه نسخة محفوظة على السيرفر" + (when ? " من " + when : "") + ". الكود اللي كتبته هو اللي بيفتحها.";
        if (download) download.hidden = false;
        if (create) create.textContent = "تغيير كود الاسترداد";
      } else {
        label.textContent = "مفيش نسخة احتياطية لسه. اعملها دلوقتي — دقيقة واحدة، وهي اللي تنقذ الحساب لو الموبايل ضاع.";
        if (download) download.hidden = true;
        if (create) create.textContent = "إنشاء كود استرداد";
      }
    } catch {
      // A backup status that cannot be read must never hide the rest of settings.
      label.textContent = "تعذر التحقق من النسخة الاحتياطية دلوقتي. جرّب تفتح الإعدادات تاني.";
      if (download) download.hidden = true;
    }
  }

  function startRecoveryCodeCreation() {
    if (!state.identityPrivateKey || !state.identityPublicJwk) {
      throw new Error("مفتاح التطبيق مش مفتوح على الجهاز ده دلوقتي. اقفل التطبيق وافتحه تاني.");
    }
    pendingRecoveryCode = generateRecoveryCode();
    $("#recovery-code-value").textContent = pendingRecoveryCode;
    $("#recovery-code-stage").hidden = false;
    $("#recovery-code-confirm-stage").hidden = true;
    $("#recovery-code-confirm").value = "";
    openDialog("#recovery-code-dialog");
  }

  // Writing the code down is the whole backup, so the app asks for it back once
  // before uploading. A code nobody wrote down is not a backup.
  async function confirmRecoveryCode() {
    const expected = normalizeRecoveryCode(pendingRecoveryCode);
    if (!expected) throw new Error("ابدأ إنشاء الكود من الأول.");
    const typed = normalizeRecoveryCode($("#recovery-code-confirm").value);
    if (typed !== expected) throw new Error("الكود مش مطابق. راجع الورقة وجرب تاني.");
    const button = $("#confirm-recovery-code");
    if (button) button.disabled = true;
    try {
      // A first save creates nothing anyone can steal. A second one replaces the
      // only copy of the key, so it needs the password.
      let password = "";
      if (state.hasKeyBackup) {
        password = await askAccountPassword("عشان تغيّر النسخة المحفوظة، اكتب كلمة مرور حسابك.");
        if (!password) return;
      }
      const blob = await buildRecoveryBlob(pendingRecoveryCode);
      await saveRecoveryBackup(blob, password);
    } finally {
      if (button) button.disabled = false;
    }
    pendingRecoveryCode = "";
    closeDialog("#recovery-code-dialog");
    status("تم حفظ النسخة الاحتياطية. الكود اللي كتبته هو اللي يفتحها — من غيره مفيش استرداد.");
    await refreshKeyBackupStatus();
  }

  async function downloadRecoveryBackup() {
    const blob = await loadRecoveryBackup();
    if (!blob) throw new Error("مفيش نسخة محفوظة على السيرفر.");
    const payload = { app: "Private Chat", kind: "identity-key-backup", ...blob };
    const file = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "private-chat-key-backup-" + String(state.user?.privateId || "") + ".json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status("اتنزلت النسخة المشفرة. محتاج كود الاسترداد عشان تفتحها.");
  }

  function enterMessenger() {
    state.sessionLocked = false;
    endBootSplash();
    $("#messenger").classList.remove("mobile-chat-open");
    $("#setup-panel").hidden = true;
    const recoveryForm = $("#recovery-form");
    if (recoveryForm) recoveryForm.hidden = true;
    showSinglePage("#messenger");
    $("#logout-button").hidden = false;
    $("#account-label").textContent = state.user.username + " · " + state.user.privateId;
    loadLocalProfile();
    loadServerProfile().catch(() => {});
    startMessagePolling();
    // Ask for the notification permission and register the device as soon as
    // the account is open; a person who never opens a chat still needs pushes.
    registerPushDevice().catch(() => {});
    loadAiHistory();
    consumePendingConversation();
  }

  function backToConversationList() {
    state.active = null;
    state.conversationKey = null;
    state.lastMessagesSignature = null;
    state.oldestLoaded = null;
    state.noOlderMessages = false;
    state.loadingOlder = false;
    $("#messenger").classList.remove("mobile-chat-open");
    $("#active-chat").hidden = true;
    $("#chat-empty").hidden = false;
    renderConversations();
  }

  async function finishAuthentication(data, password) {
    // Signing in as somebody else on a device that still holds the previous
    // account's cache: drop it before anything can paint it.
    if (state.user?.id && data.user?.id && state.user.id !== data.user.id) {
      await clearSessionCache().catch(() => {});
      state.previews.clear();
      state.conversations = [];
      state.lastMessagesSignature = null;
    }
    state.user = data.user;
    storeSessionTokens(data);
    showSessionUnlockView();
    try {
      await unlockIdentity(password);
    } catch (error) {
      // A new device on an existing account: the key is not here and the
      // server will not take a new one, so the recovery code is the way in.
      if (error.code === "RECOVERY_REQUIRED") {
        showRecoveryView(password);
        return;
      }
      throw error;
    }
    enterMessenger();
    await refreshConversations();
    await detectAdminRole();
    status("تم تسجيل الدخول بنجاح.");
  }

  function showSessionUnlockView() {
    state.sessionLocked = true;
    endBootSplash();
    $("#setup-panel").hidden = false;
    $("#messenger").hidden = true;
    $("#auth-login-tab").hidden = true;
    $("#auth-register-tab").hidden = true;
    $("#auth-tabs").hidden = true;
    $("#auth-title").textContent = "مرحبًا بعودتك";
    $("#auth-subtitle").textContent = "أدخل كلمة مرورك لفتح محادثاتك على هذا الجهاز.";
    $("#login-form h2").textContent = "فتح التطبيق";
    $("#login-identifier").value = state.user?.username || "";
    $("#login-identifier").readOnly = true;
    $("#login-identifier").autocomplete = "username";
    $("#login-password").value = "";
    $("#login-password").placeholder = "كلمة مرور حسابك";
    $("#login-form button[type=submit]").textContent = "فتح Private Chat";
    $(".auth-switch-note").hidden = true;
    $("#register-form").hidden = true;
    $("#email-verify-form").hidden = true;
    $("#login-form").hidden = false;
    const recoveryForm = $("#recovery-form");
    if (recoveryForm) recoveryForm.hidden = true;
    const recoveryShortcut = $("#unlock-with-recovery");
    if (recoveryShortcut) recoveryShortcut.hidden = false;
  }

  function showAuthView(view) {
    state.sessionLocked = false;
    endBootSplash();
    $("#auth-login-tab").hidden = false;
    $("#auth-register-tab").hidden = false;
    $("#auth-tabs").hidden = false;
    $("#login-form h2").textContent = "تسجيل الدخول";
    $("#login-identifier").readOnly = false;
    $("#login-identifier").value = "";
    $("#login-password").placeholder = "كلمة مرور حسابك";
    $("#login-form button[type=submit]").textContent = "دخول إلى حسابي";
    $(".auth-switch-note").hidden = false;
    const loginView = view !== "register";
    $("#login-form").hidden = !loginView;
    $("#register-form").hidden = loginView;
    $("#email-verify-form").hidden = true;
    $("#auth-login-tab").classList.toggle("active", loginView);
    $("#auth-register-tab").classList.toggle("active", !loginView);
    $("#auth-login-tab").setAttribute("aria-selected", String(loginView));
    $("#auth-register-tab").setAttribute("aria-selected", String(!loginView));
    $("#auth-title").textContent = loginView ? "مرحبًا بعودتك" : "انضم إلى Private Chat";
    $("#auth-subtitle").textContent = loginView
      ? "سجّل الدخول بالبريد الإلكتروني أو اسم المستخدم أو Private ID وكلمة المرور."
      : "أنشئ حسابك ثم أكّد بريدك الإلكتروني بكود تحقق.";
    const recoveryForm = $("#recovery-form");
    if (recoveryForm) recoveryForm.hidden = true;
    const recoveryShortcut = $("#unlock-with-recovery");
    if (recoveryShortcut) recoveryShortcut.hidden = true;
  }

  async function requestEmailVerification(username, email, password) {
    const data = await api("/v1/auth/register", {
      method: "POST", body: JSON.stringify({ username, email, password })
    });
    pendingRegistration = { username, email, password };
    $("#register-form").hidden = true;
    $("#email-verify-form").hidden = false;
    $("#verify-email-caption").textContent = "أرسلنا كودًا من 6 أرقام إلى " + email + ". صالح لمدة 10 دقائق.";
    $("#email-verification-code").value = "";
    $("#email-verification-code").focus();
    status(data.message || "تم إرسال كود التحقق إلى بريدك الإلكتروني.");
  }

  async function register(event) {
    event.preventDefault();
    const username = $("#register-username").value.trim();
    const email = $("#register-email").value.trim().toLowerCase();
    const password = $("#register-password").value;
    await requestEmailVerification(username, email, password);
  }

  async function verifyEmail(event) {
    event.preventDefault();
    if (!pendingRegistration) throw new Error("ابدأ إنشاء الحساب من جديد لإرسال كود التحقق.");
    const code = $("#email-verification-code").value.trim();
    const data = await api("/v1/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ email: pendingRegistration.email, code })
    });
    const password = pendingRegistration.password;
    pendingRegistration = null;
    await finishAuthentication(data, password);
  }

  async function login(event) {
    event.preventDefault();
    const password = $("#login-password").value;
    if (state.sessionLocked && state.token && state.user) {
      try {
        await unlockIdentity(password);
      } catch (error) {
        if (error.code === "RECOVERY_REQUIRED") {
          showRecoveryView(password);
          return;
        }
        throw error;
      }
      enterMessenger();
      await refreshConversations();
      await detectAdminRole();
      status("تم فتح Private Chat.");
      return;
    }
    const identifier = $("#login-identifier").value.trim();
    const data = await api("/v1/auth/login", {
      method: "POST", body: JSON.stringify({ identifier, password })
    });
    await finishAuthentication(data, password);
  }

  async function logout() {
    // Unregister while the session is still valid: after clearSessionTokens the
    // server would refuse the delete and the phone would keep receiving pushes.
    await unregisterPushDevice().catch(() => {});
    const refreshToken = state.refreshToken;
    const userId = state.user?.id;
    try {
      await api("/v1/auth/logout", {
        method: "POST",
        body: JSON.stringify(refreshToken ? { refreshToken } : {}),
        skipRefresh: true
      });
    } catch { /* signing out locally must work even with no server */ }
    stopMessagePolling();
    clearSessionTokens();
    await forgetDeviceUnlock(userId);
    // The chat list and the cached pages leave with the account: a signed-out
    // device keeps nothing to paint.
    await clearSessionCache();
    state.previews.clear();
    state.conversations = [];
    state.user = null;
    state.sessionLocked = false;
    state.pendingPassword = "";
    state.identityPrivateKey = null;
    state.identityPublicJwk = null;
    state.active = null;
    state.conversationKey = null;
    $("#messenger").classList.remove("mobile-chat-open");
    showSinglePage("");
    adminArchiveContext = null;
    $("#admin-conversations").replaceChildren();
    $("#admin-conversation-messages").replaceChildren();
    $("#admin-conversation-messages").hidden = true;
    $("#open-admin").hidden = true;
    state.adminRole = null;
    state.adminAiHistory = [];
    state.adminWorkspace = { users: [], conversations: [], messages: [], reports: [], audit: [], usersOffset: 0, conversationsOffset: 0, usersHasMore: false, conversationsHasMore: false, currentConversationComplete: false };
    $("#admin-ai-messages")?.replaceChildren();
    $("#active-chat").hidden = true;
    $("#chat-empty").hidden = false;
    $("#setup-panel").hidden = false;
    showAuthView("register");
    $("#logout-button").hidden = true;
    $("#account-label").textContent = "";
    status("تم تسجيل الخروج.");
  }

  function paintRunningVersion(event) {
    const label = $("#app-version");
    const version = window.__pcRunningVersion || event?.detail?.version;
    if (!label || !version) return;
    label.textContent = "الإصدار " + version;
    label.hidden = false;
  }
  window.addEventListener("privatechat:version", paintRunningVersion);

  async function initialize() {
    // If anything below stalls, the person still gets the sign-in form instead
    // of a splash that never ends.
    setTimeout(() => {
      const splash = $("#boot-splash");
      if (splash && !splash.hidden) showAuthView("login");
    }, 4000);
    // The identity key and the device key live in IndexedDB; ask the platform
    // not to evict them, so coming back does not need the password again.
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    const menuToggle = $("#app-menu-toggle");
    const appMenu = $("#app-menu");
    const closeAppMenu = () => {
      if (!menuToggle || !appMenu) return;
      appMenu.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
    };
    if (menuToggle && appMenu) {
      menuToggle.addEventListener("click", () => {
        paintRunningVersion();
        appMenu.hidden = !appMenu.hidden;
        menuToggle.setAttribute("aria-expanded", String(!appMenu.hidden));
      });
      document.addEventListener("click", (event) => {
        if (!appMenu.hidden && !appMenu.contains(event.target) && !menuToggle.contains(event.target)) closeAppMenu();
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeAppMenu();
      });
      $("#menu-open-conversations").addEventListener("click", () => {
        closeAppMenu();
        showSinglePage("#messenger");
        backToConversationList();
      });
      $("#menu-new-direct").addEventListener("click", () => {
        closeAppMenu();
        $("#new-direct").click();
      });
      $("#menu-new-group").addEventListener("click", () => {
        closeAppMenu();
        $("#new-group").click();
      });
      $("#menu-show-settings").addEventListener("click", openSettings);
      $("#menu-show-blocks").addEventListener("click", () => {
        closeAppMenu();
        $("#show-blocks").click();
      });
      $("#open-admin").addEventListener("click", () => closeAppMenu());
      $("#logout-button").addEventListener("click", () => closeAppMenu());
    }
    // Account recovery: the recovery form on a new device, and the backup card in
    // settings. Each element is looked up and guarded, so a cached older page can
    // never take the whole app down.
    const recoveryForm = $("#recovery-form");
    if (recoveryForm) {
      recoveryForm.addEventListener("submit", (event) => submitRecovery(event).catch((error) => status(error.message, true)));
    }
    const recoveryStartOver = $("#recovery-start-over");
    if (recoveryStartOver) {
      recoveryStartOver.addEventListener("click", () => startOverWithNewKey().catch((error) => status(error.message, true)));
    }
    const recoveryCancel = $("#recovery-cancel");
    if (recoveryCancel) {
      recoveryCancel.addEventListener("click", () => {
        state.pendingPassword = "";
        showAuthView("login");
      });
    }
    const recoveryShortcut = $("#unlock-with-recovery");
    if (recoveryShortcut) {
      recoveryShortcut.addEventListener("click", () => {
        const password = $("#login-password").value;
        if (!password) return status("اكتب كلمة مرورك الأول.", true);
        showRecoveryView(password);
      });
    }
    $("#create-recovery-code")?.addEventListener("click", () => {
      try { startRecoveryCodeCreation(); } catch (error) { status(error.message, true); }
    });
    $("#recovery-code-next")?.addEventListener("click", () => {
      $("#recovery-code-stage").hidden = true;
      $("#recovery-code-confirm-stage").hidden = false;
      $("#recovery-code-confirm").focus();
    });
    $("#confirm-recovery-code")?.addEventListener("click", () => {
      confirmRecoveryCode().catch((error) => status(error.message, true));
    });
    $("#copy-recovery-code")?.addEventListener("click", () => {
      const value = $("#recovery-code-value").textContent || "";
      if (!value) return;
      const copy = navigator.clipboard && navigator.clipboard.writeText
        ? navigator.clipboard.writeText(value)
        : Promise.reject(new Error("clipboard unavailable"));
      copy.then(() => status("اتنسخ الكود. حطه في مكان آمن."))
        .catch(() => status("تعذر النسخ التلقائي. اكتب الكود بإيدك.", true));
    });
    $("#close-recovery-code")?.addEventListener("click", () => closeDialog("#recovery-code-dialog"));
    $("#password-confirm-submit")?.addEventListener("click", () => {
      settlePasswordPrompt($("#password-confirm-input")?.value || "");
    });
    $("#password-confirm-cancel")?.addEventListener("click", () => settlePasswordPrompt(""));
    $("#password-confirm-input")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      settlePasswordPrompt($("#password-confirm-input")?.value || "");
    });
    $("#download-key-backup")?.addEventListener("click", () => {
      downloadRecoveryBackup().catch((error) => status(error.message, true));
    });
    $("#login-form").addEventListener("submit", (event) => login(event).catch((error) => status(error.message, true)));
    $("#register-form").addEventListener("submit", (event) => register(event).catch((error) => status(error.message, true)));
    $("#email-verify-form").addEventListener("submit", (event) => verifyEmail(event).catch((error) => status(error.message, true)));
    $("#resend-verification").addEventListener("click", () => {
      if (!pendingRegistration) return status("ابدأ إنشاء الحساب من جديد.", true);
      requestEmailVerification(pendingRegistration.username, pendingRegistration.email, pendingRegistration.password)
        .catch((error) => status(error.message, true));
    });
    $("#edit-registration").addEventListener("click", () => {
      pendingRegistration = null;
      $("#email-verify-form").hidden = true;
      $("#register-form").hidden = false;
    });
    $("#auth-login-tab").addEventListener("click", () => showAuthView("login"));
    $("#auth-register-tab").addEventListener("click", () => showAuthView("register"));
    $("#switch-to-register").addEventListener("click", () => showAuthView("register"));
    $("#switch-to-login").addEventListener("click", () => showAuthView("login"));
    // Which screen to show is decided once, at the end of setup, by openAccount().
    // Showing the sign-in form here is what used to flash it in front of a person
    // who was already signed in.
    $("#logout-button").addEventListener("click", () => {
      closeAppMenu();
      openDialog("#logout-confirm-dialog");
    });
    $("#cancel-logout").addEventListener("click", () => closeDialog("#logout-confirm-dialog"));
    $("#message-action-reply").addEventListener("click", startReply);
    $("#rotate-group-key")?.addEventListener("click", () => { rotateGroupKeyNow().catch((error) => status(error.message, true)); });
    $("#message-action-edit").addEventListener("click", startEdit);
    $("#message-action-forward").addEventListener("click", startForward);
    $("#close-forward").addEventListener("click", () => closeDialog("#forward-dialog"));
    $("#clear-conversation").addEventListener("click", () => clearConversation().catch((error) => status(error.message, true)));
    $("#message-action-delete-me").addEventListener("click", () => {
      const pending = state.pendingMessage;
      if (!pending) return;
      closeDialog("#message-actions-dialog");
      deleteMessage(pending.message.id, "me").catch((error) => status(error.message, true));
    });
    const deleteIcon = document.querySelector("#message-action-delete-all .message-action-icon");
    if (deleteIcon) deleteIcon.replaceChildren(emojiNode("🗑"));
    $("#message-action-delete-all").addEventListener("click", () => {
      if (!state.pendingMessage) return;
      closeDialog("#message-actions-dialog");
      openDialog("#delete-confirm-dialog");
    });
    $("#cancel-delete").addEventListener("click", () => closeDialog("#delete-confirm-dialog"));
    $("#confirm-delete").addEventListener("click", () => {
      const pending = state.pendingMessage;
      closeDialog("#delete-confirm-dialog");
      if (!pending) return;
      deleteMessage(pending.message.id, "all").catch((error) => status(error.message, true));
    });
    for (const choice of document.querySelectorAll(".reaction-choice")) {
      choice.replaceChildren(emojiNode(choice.dataset.emoji));
      choice.addEventListener("click", () => {
        const pending = state.pendingMessage;
        if (!pending) return;
        closeDialog("#message-actions-dialog");
        reactToMessage(pending.message.id, choice.dataset.emoji).catch((error) => status(error.message, true));
      });
    }
    $("#message-action-report").addEventListener("click", () => {
      const pending = state.pendingMessage;
      if (!pending) return;
      closeDialog("#message-actions-dialog");
      reportMessage(pending.message).catch((error) => status(error.message, true));
    });
    $("#message-action-unreact").addEventListener("click", () => {
      const pending = state.pendingMessage;
      if (!pending) return;
      closeDialog("#message-actions-dialog");
      reactToMessage(pending.message.id, null).catch((error) => status(error.message, true));
    });
    $("#message-actions-close").addEventListener("click", () => closeDialog("#message-actions-dialog"));
    $("#cancel-reply").addEventListener("click", clearReply);
    $("#start-call").addEventListener("click", () => startVoiceCall("voice").catch((error) => status(error.message, true)));
    const videoCallStarter = $("#start-video-call");
    if (videoCallStarter) videoCallStarter.addEventListener("click", () => startVoiceCall("video").catch((error) => status(error.message, true)));
    const videoToggle = $("#call-video");
    if (videoToggle) videoToggle.addEventListener("click", () => toggleCallVideo().catch(() => {}));
    const cameraSwitch = $("#call-switch");
    if (cameraSwitch) cameraSwitch.addEventListener("click", () => switchCallCamera().catch(() => {}));
    $("#call-accept").addEventListener("click", () => answerIncomingCall().catch(() => {}));
    $("#call-decline").addEventListener("click", () => endVoiceCall("decline"));
    $("#call-hangup").addEventListener("click", () => endVoiceCall("end"));
    $("#call-mute").addEventListener("click", () => {
      if (!call.stream) return;
      call.muted = !call.muted;
      for (const track of call.stream.getAudioTracks()) track.enabled = !call.muted;
      $("#call-mute").classList.toggle("muted", call.muted);
      $("#call-mute").setAttribute("aria-pressed", String(call.muted));
    });
    setInterval(() => { checkIncomingCall().catch(() => {}); }, 3000);
    $("#attach-media").addEventListener("click", () => $("#media-input").click());
    const cancelButton = $("#upload-cancel");
    if (cancelButton) cancelButton.addEventListener("click", () => {
      cancelUpload();
      hideUploadProgress();
      status("تم إلغاء الإرسال.");
    });
    $("#media-input").addEventListener("change", (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = "";
      if (!file) return;
      sendMediaFile(file).catch((error) => status(error.message, true));
    });
    $("#close-media-viewer").addEventListener("click", () => closeDialog("#media-viewer-dialog"));
    $("#message-input").addEventListener("input", () => {
      if (!state.active || state.active.type === "virtual-ai") return;
      const now = Date.now();
      if (now - (state.lastTypingPing || 0) < 3000) return;
      state.lastTypingPing = now;
      api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/typing", { method: "POST", body: "{}" })
        .catch(() => { /* a missed typing ping is not worth telling anyone about */ });
    });
    $("#confirm-logout").addEventListener("click", async () => {
      closeDialog("#logout-confirm-dialog");
      await logout();
    });
    $("#close-settings").addEventListener("click", closeSettings);
    $("#save-local-profile").addEventListener("click", saveLocalProfile);
    $("#copy-private-id").addEventListener("click", () => copyPrivateId().catch((error) => status(error.message, true)));
    $("#profile-avatar-input").addEventListener("change", (event) => setProfileAvatar(event.target.files?.[0]).catch((error) => status(error.message, true)));
    $("#remove-profile-avatar").addEventListener("click", () => {
      state.localProfile.avatar = "";
      renderProfileSettings();
      status("تمت إزالة الصورة. اضغط حفظ التغييرات لتأكيد ذلك.");
    });
    // Readiness is a notice on the sign-in screen now, not a gate in front of it:
    // a slow /health or /ready used to hold the whole app for up to seven seconds.
    $("#chat-back").addEventListener("click", backToConversationList);
    $("#new-direct").addEventListener("click", () => {
      $("#new-chat-private-id").value = "";
      renderMemberPicker("new-chat-chips", "new-chat-suggestions", pickDirectPeer);
      openDialog("#new-chat-dialog");
      $("#new-chat-private-id").focus();
    });
    $("#new-group").addEventListener("click", () => {
      $("#new-group-form").reset();
      renderMemberPicker("new-group-chips", "new-group-suggestions", toggleGroupMember);
      openDialog("#new-group-dialog");
      $("#new-group-title").focus();
    });
    $("#new-chat-form").addEventListener("submit", (event) => createDirect(event).catch((error) => status(error.message, true)));
    $("#new-group-form").addEventListener("submit", (event) => createGroup(event).catch((error) => status(error.message, true)));
    for (const id of ["#close-new-chat", "#cancel-new-chat"]) {
      $(id).addEventListener("click", () => closeDialog("#new-chat-dialog"));
    }
    for (const id of ["#close-new-group", "#cancel-new-group"]) {
      $(id).addEventListener("click", () => closeDialog("#new-group-dialog"));
    }
    $("#conversation-search").addEventListener("input", renderConversations);
    for (const chip of document.querySelectorAll(".filter-chip[data-filter]")) {
      chip.addEventListener("click", () => {
        state.listFilter = chip.dataset.filter || "all";
        for (const other of document.querySelectorAll(".filter-chip[data-filter]")) {
          const active = other === chip;
          other.classList.toggle("active", active);
          other.setAttribute("aria-pressed", String(active));
        }
        renderConversations();
      });
    }
    $("#filter-add").addEventListener("click", () => $("#new-direct").click());
    $("#chat-fab").addEventListener("click", () => $("#new-direct").click());
    for (const button of document.querySelectorAll(".section-tab, .bottom-nav-tab")) {
      button.addEventListener("click", () => {
        if (state.active) backToConversationList();
        setConversationView(button.dataset.view);
      });
    }
    $("#send-form").addEventListener("submit", (event) => sendMessage(event).catch((error) => status(error.message, true)));
    $("#record-voice").addEventListener("click", () => {
      if (voice.recorder) stopVoiceRecording(true).catch(() => {});
      else startVoiceRecording().catch(() => {});
    });
    $("#voice-send").addEventListener("click", () => stopVoiceRecording(true).catch(() => {}));
    $("#voice-cancel").addEventListener("click", () => stopVoiceRecording(false).catch(() => {}));
    $("#chat-search-input").addEventListener("input", runChatSearch);
    $("#chat-search-input").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        focusSearchMatch(state.searchIndex + (event.shiftKey ? -1 : 1));
      }
      if (event.key === "Escape") closeChatSearch();
    });
    $("#chat-search-next").addEventListener("click", () => focusSearchMatch(state.searchIndex + 1));
    $("#chat-search-prev").addEventListener("click", () => focusSearchMatch(state.searchIndex - 1));
    $("#chat-search-close").addEventListener("click", closeChatSearch);
    $("#chat-more").addEventListener("click", (event) => {
      event.stopPropagation();
      if ($("#chat-more-menu").hidden) openChatMoreMenu();
      else closeChatMoreMenu();
    });
    $("#menu-chat-search").addEventListener("click", () => {
      closeChatMoreMenu();
      openChatSearch();
    });
    $("#menu-chat-options").addEventListener("click", () => {
      closeChatMoreMenu();
      openChatMenu();
    });
    $("#menu-chat-refresh").addEventListener("click", () => {
      closeChatMoreMenu();
      renderMessages().catch((error) => status(error.message, true));
    });
    document.addEventListener("click", (event) => {
      if ($("#chat-more-menu").hidden) return;
      if (event.target.closest("#chat-more, #chat-more-menu")) return;
      closeChatMoreMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !$("#chat-more-menu").hidden) closeChatMoreMenu();
    });
    $("#close-chat-menu").addEventListener("click", () => closeDialog("#chat-menu-dialog"));
    $("#open-group-members").addEventListener("click", () => {
      closeDialog("#chat-menu-dialog");
      openGroupMembers().catch((error) => status(error.message, true));
    });
    $("#close-group-members").addEventListener("click", () => closeDialog("#group-members-dialog"));
    $("#group-add-submit").addEventListener("click", () => {
      const input = $("#group-add-private-id");
      const privateId = input.value.trim();
      addGroupMember(privateId).then(() => { input.value = ""; }).catch((error) => status(error.message, true));
    });
    $("#group-add-private-id").addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      $("#group-add-submit").click();
    });
    $("#leave-group").addEventListener("click", () => {
      closeDialog("#chat-menu-dialog");
      leaveGroup().catch((error) => status(error.message, true));
    });
    $("#toggle-pin").addEventListener("click", () => {
      setConversationPreference("pin", !state.active?.pinnedAt).catch((error) => status(error.message, true));
    });
    $("#toggle-read-receipts").addEventListener("click", () => {
      const current = state.active?.readReceipts;
      // off -> on -> follow the account setting -> off
      const next = current === false ? true : (current === true ? null : false);
      setChatReadReceipts(next).catch((error) => status(error.message, true));
    });
    $("#read-receipts-toggle").addEventListener("change", (event) => {
      setReadReceipts(event.target.checked).catch((error) => {
        event.target.checked = !event.target.checked;
        status(error.message, true);
      });
    });
    $("#toggle-mute").addEventListener("click", () => {
      setConversationPreference("mute", !state.active?.mutedUntil).catch((error) => status(error.message, true));
    });
    $("#status-close").addEventListener("click", closeStatusViewer);
    $("#status-next").addEventListener("click", () => stepStatus(1));
    $("#status-prev").addEventListener("click", () => stepStatus(-1));
    $("#status-reply").addEventListener("click", () => startStatusReply().catch((error) => status(error.message, true)));
    $("#cancel-status-reply").addEventListener("click", () => clearStatusReply());
    $("#status-views-button").addEventListener("click", () => openStatusViews().catch((error) => status(error.message, true)));
    $("#status-delete").addEventListener("click", () => deleteCurrentStatus().catch((error) => status(error.message, true)));
    $("#close-status-views").addEventListener("click", () => closeDialog("#status-views-dialog"));
    $("#close-status-compose").addEventListener("click", () => closeDialog("#status-compose-dialog"));
    $("#status-publish").addEventListener("click", () => publishStatus().catch((error) => status(error.message, true)));
    $("#status-pick-image").addEventListener("click", () => $("#status-image-input").click());
    $("#status-text").addEventListener("input", () => {
      const slide = currentStatusSlide();
      if (slide) slide.text = $("#status-text").value;
      $("#status-compose-text-preview").textContent = $("#status-text").value;
      renderStatusSlideStrip();
    });
    $("#status-add-slide").addEventListener("click", () => {
      const draft = state.statusDraft;
      if (!draft) return;
      if (draft.slides.length >= MAX_STATUS_SLIDES_UI) return status("أقصى عدد شرائح للحالة " + MAX_STATUS_SLIDES_UI + ".", true);
      draft.slides.push(newStatusSlide());
      draft.index = draft.slides.length - 1;
      showStatusSlideInComposer();
      $("#status-text").focus();
    });
    $("#status-remove-slide").addEventListener("click", () => {
      const draft = state.statusDraft;
      if (!draft || draft.slides.length < 2) return;
      draft.slides.splice(draft.index, 1);
      draft.index = Math.max(0, draft.index - 1);
      showStatusSlideInComposer();
    });
    for (const swatch of document.querySelectorAll(".status-swatch")) {
      swatch.addEventListener("click", () => {
        const slide = currentStatusSlide();
        if (!slide) return;
        slide.background = swatch.dataset.background;
        $("#status-compose-preview").dataset.background = slide.background;
        for (const other of document.querySelectorAll(".status-swatch")) {
          const active = other === swatch;
          other.classList.toggle("active", active);
          other.setAttribute("aria-pressed", String(active));
        }
      });
    }
    $("#status-image-input").addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      if (!file.type.startsWith("image/")) return status("اختر صورة فقط.", true);
      const slide = currentStatusSlide();
      if (!slide) return;
      slide.file = file;
      const preview = $("#status-image-preview");
      preview.src = URL.createObjectURL(file);
      preview.hidden = false;
      $("#status-compose-text-preview").hidden = true;
      $("#status-clear-image").hidden = false;
      renderStatusSlideStrip();
    });
    $("#status-clear-image").addEventListener("click", () => {
      const slide = currentStatusSlide();
      if (slide) slide.file = null;
      const preview = $("#status-image-preview");
      preview.hidden = true;
      preview.removeAttribute("src");
      $("#status-compose-text-preview").hidden = false;
      $("#status-clear-image").hidden = true;
      renderStatusSlideStrip();
    });
    $("#block-peer").addEventListener("click", () => {
      // Close the options sheet first so the confirmation and the toast are visible.
      closeDialog("#chat-menu-dialog");
      blockCurrentPeer().catch((error) => status(error.message, true));
    });
    $("#show-blocks").addEventListener("click", () => showBlocks().catch((error) => status(error.message, true)));
    // Scrolling to the top of a chat asks for the page above it. The guard lives
    // in loadOlderMessages(), so a fast scroll cannot fire it twice.
    $("#message-list")?.addEventListener("scroll", () => {
      const host = $("#message-list");
      if (!host || host.scrollTop > 120) return;
      loadOlderMessages().catch(() => {});
    });
    $("#load-older-messages")?.addEventListener("click", () => {
      loadOlderMessages().catch((error) => status(error.message, true));
    });
    $("#open-admin").addEventListener("click", () => openAdminPanel().catch((error) => status(error.message, true)));
    $("#close-admin").addEventListener("click", () => {
      showSinglePage("#messenger");
    });
    $("#admin-ai-form").addEventListener("submit", (event) => sendAdminAiMessage(event).catch((error) => status(error.message, true)));
    $("#admin-users-more").addEventListener("click", () => loadMoreAdminUsers().catch(error => status(error.message, true)));
    $("#admin-conversations-more").addEventListener("click", () => loadMoreAdminConversations().catch(error => status(error.message, true)));
    $("#admin-search-button").addEventListener("click", () => searchAdminUsers().catch((error) => status(error.message, true)));

    $("#admin-query").addEventListener("keydown", (event) => {
      if (event.key === "Enter") searchAdminUsers().catch((error) => status(error.message, true));
    });
    $("#close-blocks").addEventListener("click", () => {
      showSinglePage("#messenger");
    });

    await openAccount();
  }

  function endBootSplash() {
    const splash = $("#boot-splash");
    if (splash) splash.hidden = true;
    const grid = $(".auth-grid");
    if (grid) grid.hidden = false;
  }

  // Opening the account happens in two passes: what the device already has, then
  // what the network says. A signed-in person gets their chat list instead of the
  // sign-in form, and a slow or missing network never blanks the app.
  // Who the access token says is signed in. The payload is read, not trusted: it
  // only decides whether the device's cached account may be painted at all.
  function tokenSubject() {
    try {
      const parts = String(state.token || "").split(".");
      if (parts.length < 2) return "";
      const json = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
      const payload = JSON.parse(json);
      return typeof payload.sub === "string" ? payload.sub : "";
    } catch { return ""; }
  }

  async function openAccount() {
    if (!state.token && !state.refreshToken) {
      showAuthView("login");
      // Only the sign-in screen asks the server how it is doing, and the answer
      // is a notice; it no longer decides whether the app opens.
      checkServiceReadiness().catch(() => {});
      return;
    }
    // The stored access token can be older than this launch, so the refresh comes
    // first: painting the device's copy before knowing who is signed in is how one
    // account's chats could appear for another.
    if (!state.token && state.refreshToken) {
      try { await refreshSession(); } catch { /* decided below */ }
    }
    const cached = await readCachedSession().catch(() => null);
    const subject = tokenSubject();
    const cacheBelongsToSession = Boolean(cached?.user) && Boolean(state.token) &&
      (!subject || cached.user.id === subject);
    if (cached && !cacheBelongsToSession) {
      // A cached account that is not the signed-in one is neither painted nor kept.
      await clearSessionCache();
    }
    let opened = false;
    let unlockShown = false;
    if (cacheBelongsToSession) {
      state.user = cached.user;
      state.conversations = Array.isArray(cached.conversations) ? cached.conversations : [];
      if (await tryAutoUnlock().catch(() => false)) {
        enterMessenger();
        opened = true;
      } else {
        // The list is painted but the key is not here: ask for the password.
        showSessionUnlockView();
        unlockShown = true;
      }
    }
    if (!state.token) {
      clearSessionTokens();
      await clearSessionCache();
      state.user = null;
      state.conversations = [];
      showAuthView("login");
      return;
    }
    try {
      const me = await api("/v1/auth/me");
      state.user = me.user;
      await writeCachedSession();
      if (!opened) {
        if (await tryAutoUnlock().catch(() => false)) enterMessenger();
        else if (!unlockShown) {
          // Only when the cache path did not already ask: redrawing the screen
          // would wipe a password being typed into it.
          console.warn("Private Chat: no device key on this install, asking for the password.");
          showSessionUnlockView();
        }
      }
      // The account is open already; a slow or missing network must not turn
      // that into an error screen. Polling fills the list in.
      try {
        await refreshConversations();
        await detectAdminRole();
      } catch { /* the list retries on its own */ }
      if (opened) status("مرحبًا بعودتك.");
    } catch (error) {
      if (error.message === "انتهت الجلسة. سجّل الدخول من جديد.") {
        clearSessionTokens();
        await clearSessionCache();
        state.user = null;
        state.conversations = [];
        showAuthView("login");
      } else if (opened) {
        status("مش قادرين نحدّث دلوقتي. اللي على الجهاز ظاهر، وهنحاول تاني.", true);
      } else if (state.user && !unlockShown) {
        showSessionUnlockView();
      } else {
        showAuthView("login");
        status("تعذر استعادة الجلسة الآن. تحقق من اتصال الخادم ثم حاول مرة أخرى.", true);
      }
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    initialize()
      .then(() => window.dispatchEvent(new Event("privatechat:ready")))
      .catch((error) => {
        console.error("Private Chat initialization failed:", error);
        // A partial failure falls back to the sign-in screen, which is the one
        // thing that always works.
        try { showAuthView("login"); } catch { /* nothing left to show */ }
      });
  });
})();