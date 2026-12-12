const fs = require("node:fs");
const path = require("node:path");
const { TelegramClient, Api } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { CustomFile } = require("telegram/client/uploads");

/**
 * Shared Telegram MTProto account storage service used by both
 * Electron desktop (electron/main.cjs) and local web relay (scripts/serve-web.mjs).
 */
function createTelegramService(getSessionFilePath) {
  let tgClient = null;
  let pendingAuth = null;

  function loadSessionData() {
    try {
      return JSON.parse(fs.readFileSync(getSessionFilePath(), "utf8"));
    } catch {
      return null;
    }
  }

  function saveSessionData(data) {
    const fp = getSessionFilePath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, JSON.stringify(data, null, 2), "utf8");
  }

  function clearSessionData() {
    const fp = getSessionFilePath();
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  }

  function serializeUser(me) {
    if (!me) return null;
    const first = me.firstName || "";
    const last = me.lastName || "";
    const fullName = `${first} ${last}`.trim();
    return {
      id: me.id ? String(me.id) : "",
      firstName: first,
      lastName: last,
      fullName: fullName || (me.username ? `@${me.username}` : me.phone || "Telegram User"),
      username: me.username || "",
      phone: me.phone || "",
    };
  }

  async function ensureConnected() {
    if (tgClient && tgClient.connected) return tgClient;
    const saved = loadSessionData();
    if (!saved || !saved.sessionString || !saved.apiId || !saved.apiHash) {
      return null;
    }
    const client = new TelegramClient(
      new StringSession(saved.sessionString),
      Number(saved.apiId),
      saved.apiHash,
      { connectionRetries: 3 }
    );
    client.setLogLevel("none");
    await client.connect();
    const authorized = await client.checkAuthorization();
    if (!authorized) {
      await client.disconnect().catch(() => {});
      return null;
    }
    tgClient = client;
    return tgClient;
  }

  async function getStatus() {
    const saved = loadSessionData();
    if (!saved || !saved.sessionString) {
      return { connected: false, user: null, apiId: saved?.apiId || "" };
    }
    try {
      const client = await ensureConnected();
      if (!client) return { connected: false, user: null, apiId: saved.apiId || "" };
      const me = await client.getMe();
      const user = serializeUser(me);
      saveSessionData({ ...saved, user });
      return { connected: true, user, apiId: saved.apiId };
    } catch (err) {
      return {
        connected: false,
        user: saved.user || null,
        apiId: saved.apiId || "",
        error: err?.message || "Offline",
      };
    }
  }

  async function sendCode({ apiId, apiHash, phoneNumber }) {
    try {
      const numId = Number(apiId);
      const cleanHash = String(apiHash || "").trim();
      const cleanPhone = String(phoneNumber || "").trim();
      if (!numId || !cleanHash || !cleanPhone) {
        return { ok: false, error: "API ID, API Hash, and Phone Number are required." };
      }

      if (pendingAuth?.client) {
        await pendingAuth.client.disconnect().catch(() => {});
        pendingAuth = null;
      }

      const client = new TelegramClient(new StringSession(""), numId, cleanHash, {
        connectionRetries: 3,
      });
      client.setLogLevel("none");
      await client.connect();
      const res = await client.sendCode({ apiId: numId, apiHash: cleanHash }, cleanPhone);
      pendingAuth = {
        client,
        apiId: numId,
        apiHash: cleanHash,
        phoneNumber: cleanPhone,
        phoneCodeHash: res.phoneCodeHash,
        needsPassword: false,
      };
      return { ok: true, isCodeViaApp: Boolean(res.isCodeViaApp) };
    } catch (err) {
      return {
        ok: false,
        error: err?.errorMessage || err?.message || "Failed to send OTP code.",
      };
    }
  }

  async function signIn({ phoneCode, password }) {
    if (!pendingAuth || !pendingAuth.client) {
      return { ok: false, error: "No active login request. Send a verification code first." };
    }
    const { client, apiId, apiHash, phoneNumber, phoneCodeHash } = pendingAuth;
    try {
      if (!pendingAuth.needsPassword) {
        try {
          await client.invoke(
            new Api.auth.SignIn({
              phoneNumber,
              phoneCodeHash,
              phoneCode: String(phoneCode || "").trim(),
            })
          );
        } catch (err) {
          if (String(err?.errorMessage || err?.message || "").includes("SESSION_PASSWORD_NEEDED")) {
            pendingAuth.needsPassword = true;
            if (!password) {
              return {
                ok: false,
                needsPassword: true,
                error: "Two-step verification password required.",
              };
            }
            await client.signInWithPassword(
              { apiId, apiHash },
              {
                password: async () => String(password),
                onError: (pwErr) => {
                  throw pwErr;
                },
              }
            );
          } else {
            throw err;
          }
        }
      } else {
        await client.signInWithPassword(
          { apiId, apiHash },
          {
            password: async () => String(password || ""),
            onError: (pwErr) => {
              throw pwErr;
            },
          }
        );
      }

      const me = await client.getMe();
      const user = serializeUser(me);
      const sessionString = client.session.save();
      saveSessionData({ apiId, apiHash, sessionString, user });
      if (tgClient && tgClient !== client) await tgClient.disconnect().catch(() => {});
      tgClient = client;
      pendingAuth = null;
      return { ok: true, user };
    } catch (err) {
      return {
        ok: false,
        error: err?.errorMessage || err?.message || "Verification failed.",
      };
    }
  }

  async function logout() {
    if (tgClient) {
      await tgClient.disconnect().catch(() => {});
      tgClient = null;
    }
    if (pendingAuth?.client) {
      await pendingAuth.client.disconnect().catch(() => {});
      pendingAuth = null;
    }
    clearSessionData();
    return { ok: true };
  }

  async function uploadToSaved({ name, base64, caption }) {
    try {
      const client = await ensureConnected();
      if (!client) return { ok: false, error: "Telegram account not connected." };
      const buf = Buffer.from(base64, "base64");
      const file = new CustomFile(name, buf.length, "", buf);
      const msg = await client.sendFile("me", {
        file,
        caption: caption || `ZynCloud · ${name}`,
        forceDocument: true,
      });
      return { ok: true, messageId: msg?.id || null };
    } catch (err) {
      return { ok: false, error: err?.message || "Upload to Telegram Saved Messages failed." };
    }
  }

  async function listSaved() {
    try {
      const client = await ensureConnected();
      if (!client) return { ok: false, items: [], error: "Telegram account not connected." };
      const msgs = await client.getMessages("me", { limit: 60 });
      const items = [];
      for (const m of msgs) {
        if (!m || !m.document) continue;
        const attrs = m.document.attributes || [];
        const fnAttr = attrs.find((a) => a.fileName);
        const fileName = fnAttr?.fileName || `telegram-file-${m.id}`;
        if (fileName === "zyncloud-drive-index.json") continue;
        items.push({
          messageId: m.id,
          name: fileName,
          size: Number(m.document.size || 0),
          mimeType: m.document.mimeType || "application/octet-stream",
          date: (m.date || 0) * 1000,
          caption: m.message || "",
        });
      }
      return { ok: true, items };
    } catch (err) {
      return { ok: false, items: [], error: err?.message || "Failed to list Saved Messages." };
    }
  }

  async function downloadSaved(messageId) {
    try {
      const client = await ensureConnected();
      if (!client) return { ok: false, error: "Telegram account not connected." };
      const msgs = await client.getMessages("me", { ids: [Number(messageId)] });
      if (!msgs || !msgs[0]) return { ok: false, error: "File not found in Telegram Saved Messages." };
      const buf = await client.downloadMedia(msgs[0], {});
      if (!buf) return { ok: false, error: "Empty download buffer from Telegram." };
      return { ok: true, base64: Buffer.from(buf).toString("base64") };
    } catch (err) {
      return { ok: false, error: err?.message || "Download from Telegram failed." };
    }
  }

  async function disconnect() {
    if (tgClient) await tgClient.disconnect().catch(() => {});
    if (pendingAuth?.client) await pendingAuth.client.disconnect().catch(() => {});
  }

  return {
    getStatus,
    sendCode,
    signIn,
    logout,
    uploadToSaved,
    listSaved,
    downloadSaved,
    disconnect,
  };
}

module.exports = { createTelegramService };
