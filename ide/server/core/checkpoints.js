import fs from "node:fs";
import path from "node:path";

const CHECKPOINTS_REL = path.join(".gemini-ide", "checkpoints");

function normalizeRel(relPath) {
  return String(relPath ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
}

function resolveInside(workspaceDir, relPath) {
  const full = path.resolve(workspaceDir, relPath);
  const root = workspaceDir.endsWith(path.sep) ? workspaceDir : workspaceDir + path.sep;
  const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  if (norm(full) !== norm(workspaceDir) && !norm(full).startsWith(norm(root))) {
    throw new Error(`Checkpoint từ chối đường dẫn ngoài workspace: ${relPath}`);
  }
  return full;
}

export class CheckpointManager {
  constructor(getWorkspaceDir) {
    this.getWorkspaceDir = getWorkspaceDir;
    this.counter = 0;
  }

  checkpointsRoot() {
    const dir = path.join(this.getWorkspaceDir(), CHECKPOINTS_REL);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Tạo một phiên checkpoint mới (trước khi ghi/sửa/xóa file trong bước thực thi).
   */
  createCheckpoint({ label = "", prompt = "", role = "agent" } = {}) {
    const id = `cp-${Date.now().toString(36)}-${++this.counter}`;
    const cpDir = path.join(this.checkpointsRoot(), id);
    const filesDir = path.join(cpDir, "files");
    fs.mkdirSync(filesDir, { recursive: true });

    const meta = {
      id,
      ts: Date.now(),
      role,
      label: label || "Thay đổi tự động",
      prompt: String(prompt || "").slice(0, 240),
      files: [] // [{ path, existed, backupRel }]
    };

    this._writeMeta(cpDir, meta);
    return meta;
  }

  /**
   * Sao lưu nguyên trạng một tệp vào checkpoint trước khi bị thay đổi hoặc xóa.
   * Nếu tệp đã được sao lưu trong cùng checkpoint thì giữ nguyên bản gốc ban đầu.
   */
  snapshotFile(checkpointId, relPath) {
    if (!checkpointId) return;
    const cleanRel = normalizeRel(relPath);
    if (!cleanRel || cleanRel.startsWith(".gemini-ide/")) return;

    const cpDir = path.join(this.checkpointsRoot(), checkpointId);
    const meta = this._readMeta(cpDir);
    if (!meta) return;

    if (meta.files.some((f) => f.path === cleanRel)) return;

    const workspaceDir = this.getWorkspaceDir();
    const absTarget = resolveInside(workspaceDir, cleanRel);
    const existed = fs.existsSync(absTarget) && fs.statSync(absTarget).isFile();

    let backupRel = null;
    if (existed) {
      backupRel = path.join("files", cleanRel.split("/").join(path.sep));
      const backupAbs = path.join(cpDir, backupRel);
      fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
      fs.copyFileSync(absTarget, backupAbs);
    }

    meta.files.push({
      path: cleanRel,
      existed,
      backupRel
    });
    this._writeMeta(cpDir, meta);
  }

  /**
   * Xóa checkpoint rỗng nếu bước đó không thực sự chạm vào tệp nào.
   */
  pruneIfEmpty(checkpointId) {
    if (!checkpointId) return;
    const cpDir = path.join(this.checkpointsRoot(), checkpointId);
    const meta = this._readMeta(cpDir);
    if (!meta || meta.files.length === 0) {
      fs.rmSync(cpDir, { recursive: true, force: true });
    }
  }

  /**
   * Liệt kê danh sách checkpoint mới nhất trước.
   */
  listCheckpoints() {
    const root = this.checkpointsRoot();
    let entries;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return [];
    }

    const list = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const meta = this._readMeta(path.join(root, entry.name));
      if (meta && meta.files.length > 0) {
        list.push({
          id: meta.id,
          ts: meta.ts,
          role: meta.role,
          label: meta.label,
          prompt: meta.prompt,
          fileCount: meta.files.length,
          files: meta.files.map((f) => ({ path: f.path, existed: f.existed }))
        });
      }
    }

    return list.sort((a, b) => b.ts - a.ts).slice(0, 50);
  }

  /**
   * Khôi phục toàn bộ các tệp đã bị thay đổi từ mốc checkpointId trở về trạng thái gốc.
   * Để đảm bảo tính nhất quán lịch sử, hoàn tác theo thứ tự ngược lại từ mới nhất tới mốc chọn.
   */
  rollbackTo(checkpointId) {
    const all = this.listCheckpoints(); // Mới nhất trước
    const targetIdx = all.findIndex((c) => c.id === checkpointId);
    if (targetIdx === -1) {
      throw new Error(`Không tìm thấy checkpoint "${checkpointId}".`);
    }

    const workspaceDir = this.getWorkspaceDir();
    const restoredPaths = new Set();
    const deletedPaths = new Set();

    // Hoàn tác từ checkpoint mới nhất ngược về đúng checkpointId
    const chain = all.slice(0, targetIdx + 1);
    for (const summary of chain) {
      const cpDir = path.join(this.checkpointsRoot(), summary.id);
      const meta = this._readMeta(cpDir);
      if (!meta) continue;

      for (const fileRec of meta.files) {
        const absTarget = resolveInside(workspaceDir, fileRec.path);
        if (fileRec.existed && fileRec.backupRel) {
          const backupAbs = path.join(cpDir, fileRec.backupRel);
          if (fs.existsSync(backupAbs)) {
            fs.mkdirSync(path.dirname(absTarget), { recursive: true });
            fs.copyFileSync(backupAbs, absTarget);
            restoredPaths.add(fileRec.path);
            deletedPaths.delete(fileRec.path);
          }
        } else {
          if (fs.existsSync(absTarget)) {
            fs.rmSync(absTarget, { force: true });
          }
          deletedPaths.add(fileRec.path);
          restoredPaths.delete(fileRec.path);
        }
      }
    }

    return {
      checkpointId,
      appliedCount: chain.length,
      restored: [...restoredPaths],
      deleted: [...deletedPaths]
    };
  }

  _readMeta(cpDir) {
    try {
      const raw = fs.readFileSync(path.join(cpDir, "meta.json"), "utf8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  _writeMeta(cpDir, meta) {
    fs.writeFileSync(path.join(cpDir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
  }
}
