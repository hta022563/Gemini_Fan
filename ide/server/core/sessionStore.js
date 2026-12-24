import fs from "node:fs";
import path from "node:path";

const MAX_SESSIONS = 30;
const MAX_EVENTS_PER_SESSION = 800;

/**
 * Persistent Chat Session Store theo từng Workspace (<workspace>/.gemini-ide/sessions/)
 * Tự động lưu lịch sử chat + thinking + tool cards xuống đĩa (debounced) và khôi phục khi restart server.
 */
export class SessionStore {
  constructor(getWorkspaceDir) {
    this.getWorkspaceDir = getWorkspaceDir;
    this.activeSessionId = null;
    this._saveTimer = null;
    this._pendingEvents = null;
  }

  _dir() {
    const dir = path.join(this.getWorkspaceDir(), ".gemini-ide", "sessions");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  _indexPath() {
    return path.join(this._dir(), "index.json");
  }

  _sessionPath(id) {
    const safeId = String(id || "").replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) throw new Error("Session ID không hợp lệ.");
    return path.join(this._dir(), `${safeId}.json`);
  }

  _readIndex() {
    try {
      const p = this._indexPath();
      if (!fs.existsSync(p)) return { activeSessionId: null, sessions: [] };
      const data = JSON.parse(fs.readFileSync(p, "utf8"));
      return {
        activeSessionId: data?.activeSessionId || null,
        sessions: Array.isArray(data?.sessions) ? data.sessions : []
      };
    } catch {
      return { activeSessionId: null, sessions: [] };
    }
  }

  _writeIndex(indexObj) {
    try {
      const trimmed = {
        activeSessionId: indexObj.activeSessionId || null,
        sessions: (indexObj.sessions || []).slice(0, MAX_SESSIONS)
      };
      fs.writeFileSync(this._indexPath(), JSON.stringify(trimmed, null, 2), "utf8");
    } catch {
      // Bỏ qua lỗi ghi không nghiêm trọng.
    }
  }

  _deriveTitle(events = [], fallback = "Phiên chat mới") {
    const firstUser = events.find((e) => e?.type === "USER_MESSAGE" && String(e.text || "").trim());
    if (!firstUser) return fallback;
    return String(firstUser.text).replace(/\s+/g, " ").trim().slice(0, 64);
  }

  listSessions() {
    const idx = this._readIndex();
    return {
      activeSessionId: this.activeSessionId || idx.activeSessionId,
      sessions: idx.sessions
    };
  }

  loadInitialHistory() {
    const idx = this._readIndex();
    if (idx.activeSessionId) {
      const loaded = this.loadSession(idx.activeSessionId);
      if (loaded) return loaded.history;
    }
    if (idx.sessions.length > 0) {
      const loaded = this.loadSession(idx.sessions[0].id);
      if (loaded) return loaded.history;
    }
    const created = this.createSession();
    return created.history;
  }

  createSession(title = "Phiên chat mới") {
    this.flushNow();
    const id = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    const session = { id, title, createdAt: now, updatedAt: now, history: [] };
    fs.writeFileSync(this._sessionPath(id), JSON.stringify(session, null, 2), "utf8");

    const idx = this._readIndex();
    idx.sessions = [
      { id, title, updatedAt: now, messageCount: 0 },
      ...idx.sessions.filter((s) => s.id !== id)
    ].slice(0, MAX_SESSIONS);
    idx.activeSessionId = id;
    this.activeSessionId = id;
    this._writeIndex(idx);
    return session;
  }

  loadSession(id) {
    this.flushNow();
    try {
      const file = this._sessionPath(id);
      if (!fs.existsSync(file)) return null;
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      const history = Array.isArray(data?.history) ? data.history.slice(-MAX_EVENTS_PER_SESSION) : [];
      this.activeSessionId = id;
      const idx = this._readIndex();
      idx.activeSessionId = id;
      this._writeIndex(idx);
      return {
        id,
        title: data?.title || this._deriveTitle(history),
        updatedAt: data?.updatedAt || Date.now(),
        history
      };
    } catch {
      return null;
    }
  }

  deleteSession(id) {
    this.flushNow();
    const idx = this._readIndex();
    idx.sessions = idx.sessions.filter((s) => s.id !== id);
    try {
      const file = this._sessionPath(id);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // Bỏ qua.
    }
    if (this.activeSessionId === id || idx.activeSessionId === id) {
      const next = idx.sessions[0]?.id || null;
      idx.activeSessionId = next;
      this.activeSessionId = next;
    }
    this._writeIndex(idx);
    return this.listSessions();
  }

  scheduleSave(historyRef) {
    if (!this.activeSessionId) {
      this.createSession();
    }
    this._pendingEvents = Array.isArray(historyRef) ? historyRef.slice(-MAX_EVENTS_PER_SESSION) : [];
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flushNow();
    }, 500);
  }

  flushNow() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this._pendingEvents || !this.activeSessionId) return;
    const events = this._pendingEvents;
    this._pendingEvents = null;

    const id = this.activeSessionId;
    const now = Date.now();
    const title = this._deriveTitle(events);
    try {
      fs.writeFileSync(
        this._sessionPath(id),
        JSON.stringify({ id, title, updatedAt: now, history: events }, null, 2),
        "utf8"
      );
      const idx = this._readIndex();
      const msgCount = events.filter((e) => e?.type === "USER_MESSAGE" || e?.type === "AGENT_MESSAGE").length;
      idx.sessions = [
        { id, title, updatedAt: now, messageCount: msgCount },
        ...idx.sessions.filter((s) => s.id !== id)
      ].slice(0, MAX_SESSIONS);
      idx.activeSessionId = id;
      this._writeIndex(idx);
    } catch {
      // Bỏ qua.
    }
  }
}
