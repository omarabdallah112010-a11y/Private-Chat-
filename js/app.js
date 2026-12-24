(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const state = {
    api: "https://private-chat-api.omar-abdallah112010.workers.dev",
    token: sessionStorage.getItem("pc_access_token") || "",
    user: null,
    sessionLocked: false,
    identityPrivateKey: null,
    identityPublicJwk: null,
    conversations: [],
    aiHistory: [],
    aiPending: false,
    adminAiHistory: [],
    adminWorkspace: { users: [], conversations: [], messages: [], reports: [], audit: [], usersOffset: 0, conversationsOffset: 0, usersHasMore: false, conversationsHasMore: false, currentConversationComplete: false },
    conversationView: "chats",
    localProfile: { displayName: "", bio: "", avatar: "" },
    active: null,
    conversationKey: null,
    statusTimer: null,
    adminRole: null,
    pollTimer: null,
    pollTick: 0,
    pollBusy: false,
    lastMessagesSignature: null,
    replyTo: null,
    pendingMessage: null,
    mediaUrls: new Map(),
    mediaPayloads: new Map(),
    pushRegistered: false
  };

  // Media caps agreed with the product owner: 2 MB per item, images and files,
  // video refused. Photos are compressed on the device before they are encrypted.
  const MEDIA_MAX_BYTES = 2 * 1024 * 1024;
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
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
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

  async function api(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (state.token) headers.Authorization = "Bearer " + state.token;
    let response;
    try {
      response = await fetch(apiUrl(path), { ...options, headers });
    } catch (error) {
      const reason = error && typeof error.name === "string" ? error.name : "NetworkError";
      throw new Error("تعذر الاتصال بالخادم (" + reason + "). قد يكون السبب حظر الاتصال أو مشكلة CORS أو الشبكة.");
    }
    const data = await response.json().catch(() => ({}));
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
        ADMIN_CANNOT_BE_BLOCKED: "لا يمكن حظر حساب الإدارة.",
        RATE_LIMITED: "طلبات كثيرة في وقت قصير. انتظر قليلًا ثم حاول مجددًا.",
        RATE_LIMIT_STORE_UNAVAILABLE: "خدمة حماية الخادم مشغولة مؤقتًا. حاول بعد قليل.",
        ALL_PROVIDERS_UNAVAILABLE: "مساعد Private Chat AI غير متاح حاليًا.",
        DIRECT_MESSAGE_BLOCKED: "لا يمكن بدء هذه المحادثة بسبب إعدادات الحظر.",
        DAILY_LIMIT_REACHED: "انتهى وقت استخدام Private Chat AI."
      };
      throw new Error(messages[data.error] || data.message || data.error || "حدث خطأ في الخادم (" + response.status + ").");
    }
    return data;
  }

  function openLocalDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("PrivateChatLocalVault", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("identities")) db.createObjectStore("identities");
        if (!db.objectStoreNames.contains("conversationKeys")) db.createObjectStore("conversationKeys");
        if (!db.objectStoreNames.contains("peerKeys")) db.createObjectStore("peerKeys");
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
  }

  async function unlockIdentity(password) {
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
      if (!String(error.message).includes("مفتاح تشفير")) throw error;
    }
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
      let key = await vaultGet("conversationKeys", conversation.id);
      if (!key) {
        const envelopeResponse = await api("/v1/conversations/" + encodeURIComponent(conversation.id) + "/key-envelope");
        const envelope = decodeJson(envelopeResponse.envelope);
        const wrappingKey = await deriveAesKey(
          state.identityPrivateKey,
          envelope.ephemeralPublicKey,
          conversation.id + ":" + state.user.privateId,
          "PrivateChat group envelope v1"
        );
        const rawKey = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: unb64(envelope.iv) },
          wrappingKey,
          unb64(envelope.ciphertext)
        );
        key = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
        await vaultPut("conversationKeys", conversation.id, key);
      }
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

  async function decryptAdminMessage(message) {
    if (!state.identityPrivateKey) throw new Error("مفتاح الإدارة غير متاح على هذا الجهاز.");
    const ephemeralJwk = typeof message.adminEphemeralPublicKey === "string"
      ? JSON.parse(message.adminEphemeralPublicKey) : message.adminEphemeralPublicKey;
    const ephemeralPublicKey = await crypto.subtle.importKey(
      "jwk", ephemeralJwk, { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const shared = await crypto.subtle.deriveBits(
      { name: "ECDH", public: ephemeralPublicKey }, state.identityPrivateKey, 256
    );
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: unb64(message.adminSalt), info: encoder.encode("PrivateChat admin archive v1") },
      material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]
    );
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(message.adminNonce) }, key, unb64(message.adminCiphertext)
    );
    return decoder.decode(plain);
  }

  async function refreshConversations() {
    const data = await api("/v1/conversations");
    state.conversations = data.conversations || [];
    if (state.active) {
      const latest = state.conversations.find((item) => item.id === state.active.id);
      if (latest) state.active = latest;
    }
    renderConversations();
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
        if (state.pollTick % 4 === 0) await refreshConversations();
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

  function setConversationView(view) {
    state.conversationView = view;
    for (const button of document.querySelectorAll(".section-tab, .bottom-nav-tab")) {
      const active = button.dataset.view === view;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    const search = $("#conversation-search");
    const isListView = view === "chats" || view === "groups";
    search.placeholder = view === "groups" ? "ابحث في المجموعات" : "ابحث في المحادثات";
    search.parentElement.hidden = !isListView;
    renderConversations();
  }

  function renderConversations() {
    const host = $("#conversation-list");
    const query = $("#conversation-search").value.trim().toLowerCase();
    host.replaceChildren();
    if (state.conversationView === "status" || state.conversationView === "calls") {
      const panel = document.createElement("div");
      panel.className = "section-placeholder";
      const symbol = document.createElement("span");
      symbol.className = "section-placeholder-icon";
      symbol.textContent = state.conversationView === "status" ? "◉" : "☎";
      const title = document.createElement("strong");
      title.textContent = state.conversationView === "status" ? "الحالات" : "المكالمات";
      const message = document.createElement("p");
      message.textContent = state.conversationView === "status"
        ? "قسم الحالات قيد التطوير. سنضيف مشاركة الحالات ومشاهدتها بعد تجهيزها."
        : "المكالمات الصوتية قيد التطوير، ولم يتم تفعيل الاتصال بعد.";
      const note = document.createElement("small");
      note.textContent = "هذه الواجهة لا تنفّذ إرسال حالات أو إجراء مكالمات حاليًا.";
      panel.append(symbol, title, message, note);
      host.append(panel);
      return;
    }
    const virtualItems = state.conversationView === "chats" ? [
      { id: "__privatechat_support__", type: "virtual-support", title: "الدعم الفني", subtitle: "تواصل مع إدارة Private Chat" },
      { id: "__privatechat_ai__", type: "virtual-ai", title: "Private Chat AI", subtitle: "المساعد الذكي" }
    ].filter((item) => item.title.toLowerCase().includes(query) || item.subtitle.toLowerCase().includes(query)) : [];
    const list = [
      ...virtualItems,
      ...state.conversations.filter((item) => {
        if (state.conversationView === "groups" && item.type !== "group") return false;
        const title = item.type === "direct" ? item.peer?.username || item.peer?.privateId || "" : item.title || "";
        return title.toLowerCase().includes(query);
      })
    ];
    if (!list.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "لا توجد محادثات مطابقة.";
      host.append(empty);
      return;
    }
    for (const item of list) {
      const title = item.type === "direct"
        ? (item.peer?.username || item.peer?.privateId || "محادثة فردية")
        : (item.title || "مجموعة");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "conversation-item" + (state.active?.id === item.id ? " active" : "");
      const avatar = document.createElement("span");
      avatar.className = "conversation-avatar";
      avatar.textContent = title.slice(0, 1).toUpperCase();
      const copy = document.createElement("span");
      copy.className = "conversation-copy";
      const strong = document.createElement("strong");
      strong.textContent = title;
      const small = document.createElement("small");
      const description = item.type === "group"
        ? "مجموعة · " + item.memberCount + " أعضاء"
        : item.type === "virtual-support" || item.type === "virtual-ai"
          ? item.subtitle
          : "محادثة فردية";
      small.textContent = item.lastMessageAt
        ? description + " · " + parseServerDate(item.lastMessageAt).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" })
        : description;
      copy.append(strong, small);
      button.append(avatar, copy);
      button.addEventListener("click", () => {
        if (item.type === "virtual-ai") openAiConversation();
        else if (item.type === "virtual-support") openSupportConversation().catch((error) => status(error.message, true));
        else openConversation(item);
      });
      host.append(button);
    }
  }

  async function renderMessages() {
    if (!state.active) return;
    const host = $("#message-list");
    if (state.active.type === "virtual-ai") {
      host.replaceChildren();
      if (!state.aiHistory.length) {
        const welcome = document.createElement("p");
        welcome.className = "empty-state";
        welcome.textContent = "أهلًا بك في Private Chat AI. اسألني عمّا تريد. تُرسل رسائلك إلى مزوّد الذكاء الاصطناعي لمعالجتها؛ لا ترسل كلمات مرور أو أكواد تحقق أو معلومات شديدة الخصوصية."; 
        host.append(welcome);
      }
      for (const message of state.aiHistory) {
        const bubble = document.createElement("article");
        bubble.className = "chat-message " + (message.role === "user" ? "mine" : "theirs") + (message.error ? " error" : "");
        const content = document.createElement("span");
        content.textContent = message.content;
        bubble.append(content);
        host.append(bubble);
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
      return;
    }
    const data = await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages?limit=80");
    const messages = data.messages || [];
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
      state.lastMessagesSignature = signature;
      return;
    }
    const decodedMessages = await Promise.all(messages.map(async (message) => {
      let text;
      try { text = await decryptMessage(message, key); }
      catch { text = "تعذر فك تشفير هذه الرسالة على هذا الجهاز."; }
      const reactions = [];
      for (const reaction of message.reactions || []) {
        try { reactions.push({ userId: reaction.userId, emoji: await decryptMessage(reaction, key) }); }
        catch { /* a reaction we cannot read is simply not shown */ }
      }
      message.decodedReactions = reactions;
      return { message, text };
    }));
    const textById = new Map(decodedMessages.map(({ message, text }) => [message.id, { text, senderId: message.senderId }]));
    for (const { message, text } of decodedMessages) {
      const bubble = document.createElement("article");
      bubble.className = "chat-message " + (message.senderId === state.user.id ? "mine" : "theirs");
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
          ? (quoted.senderId === state.user.id ? "أنت" : (state.active.peer?.username || state.active.title || "الطرف الآخر"))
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
      const content = document.createElement("span");
      content.textContent = text;
      const metaRow = document.createElement("div");
      metaRow.className = "bubble-meta";
      const meta = document.createElement("small");
      meta.textContent = parseServerDate(message.createdAt).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
      metaRow.append(meta);
      if (message.senderId === state.user.id) {
        const readState = readStateFor(message, data.reads || []);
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
      if (message.senderId !== state.user.id) {
        const reportButton = document.createElement("button");
        reportButton.type = "button";
        reportButton.className = "quiet-button";
        reportButton.textContent = "إبلاغ";
        reportButton.addEventListener("click", async () => {
          try {
            const reasonCode = prompt("سبب البلاغ: spam أو harassment أو impersonation أو other", "other");
            if (!["spam", "harassment", "impersonation", "other"].includes(reasonCode)) return;
            await api("/v1/reports/messages", {
              method: "POST",
              body: JSON.stringify({ messageId: message.id, reasonCode })
            });
            status("تم إرسال البلاغ للمراجعة.");
          } catch (error) {
            status(error.message, true);
          }
        });
        metaRow.append(reportButton);
      }
      for (const attachment of message.attachments || []) renderAttachment(message, attachment, bubble, content);
      const chips = buildReactionChips(message);
      if (chips) bubble.append(chips);
      host.append(bubble);
    }
    state.typingUsers = data.typing || [];
    renderTyping();
    state.lastMessagesSignature = signature;
    if (shouldScroll) host.scrollTop = host.scrollHeight;
    registerPushDevice();
  }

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

  function openMessageActions(message, text) {
    state.pendingMessage = { message, text };
    const excerpt = $("#message-actions-excerpt");
    const who = message.senderId === state.user.id ? "أنت" : (state.active?.peer?.username || "الطرف الآخر");
    excerpt.textContent = who + ": " + (text.length > 140 ? text.slice(0, 140) + "…" : text);
    const mine = (message.decodedReactions || []).find((reaction) => reaction.userId === state.user.id);
    const unreact = $("#message-action-unreact");
    if (unreact) unreact.hidden = !mine;
    const deleteAll = $("#message-action-delete-all");
    if (deleteAll) deleteAll.hidden = message.senderId !== state.user.id;
    for (const choice of document.querySelectorAll(".reaction-choice")) {
      choice.classList.toggle("active", Boolean(mine) && choice.dataset.emoji === mine.emoji);
    }
    openDialog("#message-actions-dialog");
  }

  function startReply() {
    const pending = state.pendingMessage;
    if (!pending) return;
    state.replyTo = {
      id: pending.message.id,
      text: pending.text,
      mine: pending.message.senderId === state.user.id
    };
    const preview = $("#reply-preview");
    const label = $("#reply-preview-label");
    const body = $("#reply-preview-text");
    if (label) label.textContent = state.replyTo.mine ? "رد على رسالتك" : "رد على " + (state.active?.peer?.username || "الطرف الآخر");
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
    lastSeq: 0, poll: null, ticker: null, startedAt: null, muted: false
  };
  const CALL_POLL_MS = 700;
  const ICE_SERVERS = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];

  function callPeerName() {
    return state.active?.peer?.username || state.active?.title || "مكالمة";
  }

  function showCallOverlay(kind) {
    const overlay = $("#call-overlay");
    if (!overlay) return;
    overlay.hidden = false;
    $("#call-avatar").textContent = callPeerName().slice(0, 1).toUpperCase();
    $("#call-name").textContent = callPeerName();
    $("#call-accept").hidden = kind !== "incoming";
    $("#call-decline").hidden = kind !== "incoming";
    $("#call-hangup").hidden = kind === "incoming";
    $("#call-mute").hidden = kind === "incoming";
    $("#call-status").textContent = kind === "incoming" ? "مكالمة واردة…" : "جارٍ الاتصال…";
    $("#call-mute").classList.remove("muted");
  }

  function hideCallOverlay() {
    const overlay = $("#call-overlay");
    if (overlay) overlay.hidden = true;
    const audio = $("#call-audio");
    if (audio) audio.srcObject = null;
  }

  function setCallStatus(text) {
    const node = $("#call-status");
    if (node) node.textContent = text;
  }

  function stopCallTimers() {
    if (call.poll) { clearInterval(call.poll); call.poll = null; }
    if (call.ticker) { clearInterval(call.ticker); call.ticker = null; }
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

  function buildPeerConnection() {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pc.addEventListener("icecandidate", (event) => {
      if (event.candidate) sendSignal("ice", event.candidate.toJSON()).catch(() => {});
    });
    pc.addEventListener("track", (event) => {
      const audio = $("#call-audio");
      if (audio) {
        audio.srcObject = event.streams[0];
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

  async function getMicrophone() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    call.stream = stream;
    return stream;
  }

  async function startVoiceCall() {
    if (!state.active || state.active.type !== "direct" || call.id) return;
    try {
      call.role = "caller";
      showCallOverlay("outgoing");
      const started = await api("/v1/calls", {
        method: "POST", body: JSON.stringify({ conversationId: state.active.id })
      });
      call.id = started.callId;
      call.lastSeq = 0;
      call.pc = buildPeerConnection();
      const stream = await getMicrophone();
      for (const track of stream.getTracks()) call.pc.addTrack(track, stream);
      const offer = await call.pc.createOffer({ offerToReceiveAudio: true });
      await call.pc.setLocalDescription(offer);
      await sendSignal("offer", offer);
      startCallPolling();
    } catch (error) {
      setCallStatus(error.message || "تعذر بدء المكالمة");
      await teardownCall();
      status("تعذر بدء المكالمة: " + (error.message || "خطأ غير معروف"), true);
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
      await api("/v1/calls/" + encodeURIComponent(call.id) + "/answer", { method: "POST", body: "{}" });
      // Replay the whole signal log now that this side can consume the offer.
      call.lastSeq = 0;
      call.pending = [];
      call.pc = buildPeerConnection();
      const stream = await getMicrophone();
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
      showCallOverlay("incoming");
      $("#call-name").textContent = data.call.callerName || callPeerName();
      $("#call-avatar").textContent = (data.call.callerName || "?").slice(0, 1).toUpperCase();
      startCallPolling();
    } catch { /* polling again shortly */ }
  }

  async function registerPushDevice() {
    const push = window.Capacitor?.Plugins?.PushNotifications;
    if (!push || !state.token || state.pushRegistered) return;
    state.pushRegistered = true;
    try {
      let permission = await push.checkPermissions();
      if (permission.receive !== "granted") permission = await push.requestPermissions();
      if (permission.receive !== "granted") return;
      await push.removeAllListeners();
      push.addListener("registration", (token) => {
        api("/v1/push/devices", {
          method: "POST",
          body: JSON.stringify({ token: token.value, platform: "android", deviceLabel: navigator.userAgent.slice(0, 60) })
        }).catch(() => { /* registration is best effort */ });
      });
      push.addListener("registrationError", () => { /* nothing to show the user */ });
      push.addListener("pushNotificationActionPerformed", (action) => {
        const conversationId = action?.notification?.data?.conversationId;
        if (!conversationId) return;
        const target = state.conversations.find((item) => item.id === conversationId);
        if (target) openConversation(target).catch(() => {});
        else refreshConversations().catch(() => {});
      });
      await push.register();
    } catch { /* a phone without push still works */ }
  }

  function renderTyping() {
    const subtitle = $("#chat-subtitle");
    if (!subtitle || !state.active) return;
    const base = state.active.type === "group" ? "مجموعة مشفّرة تجريبيًا" : "محادثة فردية";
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

  function setChatAvatar(label) {
    const avatar = $("#chat-avatar");
    if (!avatar) return;
    const text = String(label || "").trim();
    avatar.textContent = text ? text.slice(0, 1).toUpperCase() : "";
    avatar.hidden = !text;
  }

  function openAiConversation() {
    state.active = { id: "__privatechat_ai__", type: "virtual-ai", title: "Private Chat AI" };
    state.conversationKey = null;
    state.lastMessagesSignature = null;
    $("#message-list").replaceChildren();
    $("#messenger").classList.add("mobile-chat-open");
    $("#chat-empty").hidden = true;
    $("#active-chat").hidden = false;
    $("#chat-title").textContent = "Private Chat AI";
    $("#chat-subtitle").textContent = "المساعد الذكي";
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

  async function openConversation(conversation) {
    state.active = conversation;
    state.conversationKey = null;
    state.lastMessagesSignature = null;
    clearReply();
    state.pendingMessage = null;
    $("#message-list").replaceChildren();
    $("#messenger").classList.add("mobile-chat-open");
    $("#chat-empty").hidden = true;
    $("#active-chat").hidden = false;
    $("#chat-title").textContent = conversation.type === "direct"
      ? (conversation.peer?.username || conversation.peer?.privateId || "محادثة فردية")
      : (conversation.title || "مجموعة");
    $("#chat-subtitle").textContent = conversation.type === "group" ? "مجموعة مشفّرة تجريبيًا" : "محادثة فردية";
    setChatAvatar($("#chat-title").textContent);
    $("#block-peer").hidden = conversation.type !== "direct";
    $("#start-call").hidden = conversation.type !== "direct";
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

  async function sendMediaFile(file) {
    if (!state.active || state.active.type === "virtual-ai") return;
    if (file.type.startsWith("video/")) {
      return status("الفيديو غير مدعوم حاليًا. ابعت صورة أو ملف.", true);
    }
    const isImage = file.type.startsWith("image/");
    status("جارٍ تجهيز المرفق…");
    const blob = isImage ? await compressImage(file) : file;
    if (blob.size > MEDIA_MAX_BYTES) {
      return status("حجم المرفق أكبر من 2 ميجابايت.", true);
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
    await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages/" +
      encodeURIComponent(sent.message.id) + "/attachments", {
      method: "POST",
      body: JSON.stringify({
        kind: isImage ? "image" : "file",
        mime: blob.type || file.type || "application/octet-stream",
        byteSize: bytes.length,
        nonce: b64(nonce),
        cryptoVersion: 1,
        chunks: splitBase64(b64(sealed), MEDIA_CHUNK_CHARS),
        admin: adminCopy ? {
          salt: adminCopy.salt,
          ephemeralPublicKey: adminCopy.ephemeralPublicKey,
          chunks: splitBase64(adminCopy.ciphertext, MEDIA_CHUNK_CHARS)
        } : { chunks: [] }
      })
    });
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
        state.aiPending = true;
        await renderMessages();
        try {
          const result = await api("/v1/ai/chat", {
            method: "POST",
            body: JSON.stringify({ messages: state.aiHistory.slice(-12) })
          });
          if (!result.assistant?.content) throw new Error("لم يصل رد من Private Chat AI.");
          state.aiHistory.push({ role: "assistant", content: result.assistant.content });
          if (result.usage) status("Private Chat AI · الاستخدام اليومي: " + result.usage.usedToday + "/" + result.usage.dailyLimit);
        } catch (error) {
          state.aiHistory.push({ role: "assistant", content: "تعذر الحصول على رد الآن. " + error.message, error: true });
        } finally {
          state.aiPending = false;
          await renderMessages();
        }
        return;
      }
      const key = await getConversationKey(state.active);
      const payload = await encryptMessage(text, key);
      const adminCopy = await encryptForAdmin(text);
      const body = { ...payload, ...(adminCopy || {}) };
      if (state.replyTo?.id) body.replyToMessageId = state.replyTo.id;
      await api("/v1/conversations/" + encodeURIComponent(state.active.id) + "/messages", {
        method: "POST", body: JSON.stringify(body)
      });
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
    $("#messenger").hidden = true;
    $("#blocks-panel").hidden = false;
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
    $("#messenger").hidden = true;
    $("#blocks-panel").hidden = true;
    $("#admin-panel").hidden = false;
    state.adminWorkspace = { users: [], conversations: [], messages: [], reports: [], audit: [], usersOffset: 0, conversationsOffset: 0, usersHasMore: false, conversationsHasMore: false, currentConversationComplete: false };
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

  function renderAdminUsers(users) {
    const host = $("#admin-users");
    host.replaceChildren();
    for (const user of users || []) {
      const row = document.createElement("article");
      row.className = "admin-user-row";
      const info = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = user.username;
      const meta = document.createElement("small");
      meta.textContent = "Private ID: " + user.privateId + " · " + (user.email || "بريد غير متاح") +
        (user.disabledAt ? " · معطل" : " · نشط") + (user.role ? " · الدور: " + user.role : "");
      info.append(name, meta);
      const actions = document.createElement("div");
      actions.className = "admin-actions";
      const conversationsButton = document.createElement("button");
      conversationsButton.className = "quiet-button";
      conversationsButton.textContent = "محادثات المستخدم";
      conversationsButton.addEventListener("click", () => filterAdminConversationsForUser(user));
      actions.append(conversationsButton);
      row.append(info, actions);
      host.append(row);
    }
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
    for (const user of data.users || []) {
      const row = document.createElement("article");
      row.className = "admin-user-row";
      const info = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = user.username;
      const meta = document.createElement("small");
      meta.textContent = "Private ID: " + user.privateId + " · " + (user.email || "بريد غير متاح") + (user.disabledAt ? " · معطل" : " · نشط") +
        (user.role ? " · الدور: " + user.role : "");
      info.append(name, meta);
      const actions = document.createElement("div");
      actions.className = "admin-actions";
      const conversationsButton = document.createElement("button");
      conversationsButton.className = "quiet-button";
      conversationsButton.textContent = "محادثات المستخدم";
      conversationsButton.addEventListener("click", () => filterAdminConversationsForUser(user));
      actions.append(conversationsButton);
      const makeAction = (label, handler) => {
        const button = document.createElement("button");
        button.className = "quiet-button";
        button.textContent = label;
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
          await searchAdminUsers();
        });
      }
      makeAction(user.disabledAt ? "تفعيل" : "تعطيل", async () => {
        if (user.disabledAt) {
          await api("/v1/admin/users/" + user.privateId + "/disable", { method: "DELETE" });
        } else {
          await api("/v1/admin/users/" + user.privateId + "/disable", { method: "POST", body: JSON.stringify({ reason: "إجراء من لوحة الإدارة" }) });
        }
        status("تم تحديث حالة الحساب.");
        await searchAdminUsers();
      });
      if (state.adminRole === "admin") {
        makeAction("تعيين دور", async () => {
          const role = prompt("اكتب moderator أو support:");
          if (!["moderator", "support"].includes(role)) return;
          await api("/v1/admin/users/" + user.privateId + "/role", {
            method: "POST", body: JSON.stringify({ role, reason: "تعيين من لوحة الإدارة" })
          });
          status("تم تحديث دور المستخدم.");
        });
      }
      row.append(info, actions);
      host.append(row);
    }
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
      bubble.append(sender, content, meta);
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
        avatar: typeof saved.avatar === "string" ? saved.avatar : ""
      };
    } catch {
      state.localProfile = { displayName: state.user?.username || "", bio: "", avatar: "" };
    }
  }

  function renderProfileSettings() {
    $("#profile-display-name").value = state.localProfile.displayName || state.user?.username || "";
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
    } else {
      $("#qr-fallback").hidden = false;
    }
  }

  function openSettings() {
    $("#app-menu").hidden = true;
    $("#app-menu-toggle").setAttribute("aria-expanded", "false");
    $("#messenger").hidden = true;
    $("#blocks-panel").hidden = true;
    $("#admin-panel").hidden = true;
    $("#settings-panel").hidden = false;
    loadLocalProfile();
    renderProfileSettings();
  }

  function closeSettings() {
    $("#settings-panel").hidden = true;
    $("#messenger").hidden = false;
    backToConversationList();
  }

  function saveLocalProfile() {
    const displayName = $("#profile-display-name").value.trim();
    const bio = $("#profile-bio").value.trim();
    if (!displayName || displayName.length > 24) {
      status("اكتب اسم عرض من حرف إلى 24 حرفًا.", true);
      return;
    }
    state.localProfile.displayName = displayName;
    state.localProfile.bio = bio;
    try {
      localStorage.setItem(profileStorageKey(), JSON.stringify(state.localProfile));
      status("تم حفظ إعدادات الملف الشخصي على هذا الجهاز.");
    } catch {
      status("مساحة التخزين غير كافية. اختر صورة أصغر ثم حاول مجددًا.", true);
    }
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

  function enterMessenger() {
    state.sessionLocked = false;
    $("#messenger").classList.remove("mobile-chat-open");
    $("#setup-panel").hidden = true;
    $("#messenger").hidden = false;
    $("#blocks-panel").hidden = true;
    $("#logout-button").hidden = false;
    $("#account-label").textContent = state.user.username + " · " + state.user.privateId;
    loadLocalProfile();
    startMessagePolling();
  }

  function backToConversationList() {
    state.active = null;
    state.conversationKey = null;
    state.lastMessagesSignature = null;
    $("#messenger").classList.remove("mobile-chat-open");
    $("#active-chat").hidden = true;
    $("#chat-empty").hidden = false;
    renderConversations();
  }

  async function finishAuthentication(data, password) {
    state.token = data.accessToken;
    state.user = data.user;
    sessionStorage.setItem("pc_access_token", state.token);
    showSessionUnlockView();
    await unlockIdentity(password);
    enterMessenger();
    await refreshConversations();
    await detectAdminRole();
    status("تم تسجيل الدخول بنجاح.");
  }

  function showSessionUnlockView() {
    state.sessionLocked = true;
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
  }

  function showAuthView(view) {
    state.sessionLocked = false;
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
      await unlockIdentity(password);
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
    try { await api("/v1/auth/logout", { method: "POST", body: "{}" }); } catch {}
    stopMessagePolling();
    sessionStorage.removeItem("pc_access_token");
    state.token = "";
    state.user = null;
    state.sessionLocked = false;
    state.identityPrivateKey = null;
    state.identityPublicJwk = null;
    state.active = null;
    state.conversationKey = null;
    $("#messenger").classList.remove("mobile-chat-open");
    $("#messenger").hidden = true;
    $("#blocks-panel").hidden = true;
    $("#admin-panel").hidden = true;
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

  async function initialize() {
    const menuToggle = $("#app-menu-toggle");
    const appMenu = $("#app-menu");
    const closeAppMenu = () => {
      if (!menuToggle || !appMenu) return;
      appMenu.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
    };
    if (menuToggle && appMenu) {
      menuToggle.addEventListener("click", () => {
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
        $("#admin-panel").hidden = true;
        $("#blocks-panel").hidden = true;
        $("#messenger").hidden = false;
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
    showAuthView("register");
    $("#logout-button").addEventListener("click", () => {
      closeAppMenu();
      openDialog("#logout-confirm-dialog");
    });
    $("#cancel-logout").addEventListener("click", () => closeDialog("#logout-confirm-dialog"));
    $("#message-action-reply").addEventListener("click", startReply);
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
    $("#message-action-unreact").addEventListener("click", () => {
      const pending = state.pendingMessage;
      if (!pending) return;
      closeDialog("#message-actions-dialog");
      reactToMessage(pending.message.id, null).catch((error) => status(error.message, true));
    });
    $("#message-actions-close").addEventListener("click", () => closeDialog("#message-actions-dialog"));
    $("#cancel-reply").addEventListener("click", clearReply);
    $("#start-call").addEventListener("click", () => startVoiceCall().catch((error) => status(error.message, true)));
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
    await checkServiceReadiness();
    $("#chat-back").addEventListener("click", backToConversationList);
    $("#new-direct").addEventListener("click", () => {
      $("#new-chat-private-id").value = "";
      openDialog("#new-chat-dialog");
      $("#new-chat-private-id").focus();
    });
    $("#new-group").addEventListener("click", () => {
      $("#new-group-form").reset();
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
    for (const button of document.querySelectorAll(".section-tab, .bottom-nav-tab")) {
      button.addEventListener("click", () => {
        if (state.active) backToConversationList();
        setConversationView(button.dataset.view);
      });
    }
    $("#send-form").addEventListener("submit", (event) => sendMessage(event).catch((error) => status(error.message, true)));
    $("#refresh-messages").addEventListener("click", () => renderMessages().catch((error) => status(error.message, true)));
    $("#block-peer").addEventListener("click", () => blockCurrentPeer().catch((error) => status(error.message, true)));
    $("#show-blocks").addEventListener("click", () => showBlocks().catch((error) => status(error.message, true)));
    $("#open-admin").addEventListener("click", () => openAdminPanel().catch((error) => status(error.message, true)));
    $("#close-admin").addEventListener("click", () => {
      $("#admin-panel").hidden = true;
      $("#messenger").hidden = false;
    });
    $("#admin-ai-form").addEventListener("submit", (event) => sendAdminAiMessage(event).catch((error) => status(error.message, true)));
    $("#admin-users-more").addEventListener("click", () => loadMoreAdminUsers().catch(error => status(error.message, true)));
    $("#admin-conversations-more").addEventListener("click", () => loadMoreAdminConversations().catch(error => status(error.message, true)));
    $("#admin-search-button").addEventListener("click", () => searchAdminUsers().catch((error) => status(error.message, true)));

    $("#admin-query").addEventListener("keydown", (event) => {
      if (event.key === "Enter") searchAdminUsers().catch((error) => status(error.message, true));
    });
    $("#close-blocks").addEventListener("click", () => {
      $("#blocks-panel").hidden = true;
      $("#messenger").hidden = false;
    });

    if (state.token) {
      try {
        const me = await api("/v1/auth/me");
        state.user = me.user;
        showSessionUnlockView();
      } catch (error) {
        if (error.message === "انتهت الجلسة. سجّل الدخول من جديد.") {
          sessionStorage.removeItem("pc_access_token");
          state.token = "";
          state.user = null;
        } else {
          status("تعذر استعادة الجلسة الآن. تحقق من اتصال الخادم ثم حاول مرة أخرى.", true);
        }
      }
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    initialize()
      .then(() => window.dispatchEvent(new Event("privatechat:ready")))
      .catch((error) => console.error("Private Chat initialization failed:", error));
  });
})();