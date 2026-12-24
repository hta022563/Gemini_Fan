import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { validateSyntax } from "./core/security.js";
import { isCommandSafeForAutopilot } from "./core/tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function findAvailablePort(preferred) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", () => {
      const fb = net.createServer();
      fb.once("error", reject);
      fb.listen(0, () => {
        const { port } = fb.address();
        fb.close(() => resolve(port));
      });
    });
    srv.listen(preferred, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Pure Node.js PNG generator (IHDR + IDAT + IEND + CRC32)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makePng(width, height, { colorType = 6, cornerAlpha = 0 } = {}) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const bpp = colorType === 6 ? 4 : 3;
  const raw = Buffer.alloc((width * bpp + 1) * height);
  for (let y = 0; y < height; y++) {
    const rs = y * (width * bpp + 1);
    raw[rs] = 0;
    for (let x = 0; x < width; x++) {
      const px = rs + 1 + x * bpp;
      raw[px] = 80;
      raw[px + 1] = 120;
      raw[px + 2] = 240;
      if (colorType === 6) {
        const isCorner = (x === 0 || x === width - 1) && (y === 0 || y === height - 1);
        raw[px + 3] = isCorner ? cornerAlpha : 255;
      }
    }
  }
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const t = setTimeout(() => reject(new Error(`Timeout kết nối ${url}`)), 6000);
    ws.once("open", () => {
      clearTimeout(t);
      resolve(ws);
    });
    ws.once("error", (err) => {
      clearTimeout(t);
      reject(err);
    });
  });
}

async function waitFor(events, predicate, label, timeoutMs = 12_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const hit = events.find(predicate);
    if (hit) return hit;
    await sleep(45);
  }
  throw new Error(`Timeout chờ sự kiện: ${label}`);
}

// ---------------------------------------------------------------------------
// Workspace mẫu cho Ultimate Edition Test Suite
// ---------------------------------------------------------------------------

const UI_PORT = process.env.UI_PORT ? Number(process.env.UI_PORT) : await findAvailablePort(3000);
const EXT_PORT = process.env.EXT_PORT ? Number(process.env.EXT_PORT) : await findAvailablePort(3456);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ag-ultimate-suite-"));
const workspaceDir = path.join(tempRoot, "ultimate-game");
const secretOutside = path.join(tempRoot, "outside-secret.txt");
fs.mkdirSync(path.join(workspaceDir, "assets"), { recursive: true });
fs.writeFileSync(secretOutside, "OUTSIDE_CONFIDENTIAL", "utf8");

// .env chứa khóa bí mật để kiểm thử Secret Scrubber + chặn sửa .env
fs.writeFileSync(
  path.join(workspaceDir, ".env"),
  'SECRET_API_KEY=MY_SUPER_ENV_SECRET_998877\nELEVENLABS_API_KEY="el_secret_key_123456789"\n',
  "utf8"
);

const ORIGINAL_GAME_JS = 'export const SPEED = 2;\nexport function tick(x) {\n  return x + SPEED;\n}\n';
fs.writeFileSync(path.join(workspaceDir, "game.js"), ORIGINAL_GAME_JS, "utf8");

// File dài > 40 dòng để kiểm thử Lazy-Write Blocker
const LONG_ENGINE_JS = Array.from({ length: 50 }, (_, i) => `export const LINE_${i + 1} = ${i + 1};`).join("\n") + "\n";
fs.writeFileSync(path.join(workspaceDir, "engine.js"), LONG_ENGINE_JS, "utf8");

fs.writeFileSync(
  path.join(workspaceDir, "index.html"),
  `<!DOCTYPE html><html><head><title>Ultimate Canvas</title></head><body><canvas id="stage" width="320" height="240"></canvas><script type="module" src="./game.js"></script></body></html>`,
  "utf8"
);

fs.writeFileSync(
  path.join(workspaceDir, "config.json"),
  JSON.stringify(
    {
      title: "Ultimate Runner",
      sprites: {
        hero: "assets/hero-alpha.png",
        wall: "assets/wall-no-alpha.png",
        missingBoss: "assets/missing-boss.png"
      }
    },
    null,
    2
  ),
  "utf8"
);

fs.writeFileSync(path.join(workspaceDir, "assets", "hero-alpha.png"), makePng(128, 128, { colorType: 6, cornerAlpha: 0 }));
fs.writeFileSync(path.join(workspaceDir, "assets", "wall-no-alpha.png"), makePng(64, 64, { colorType: 2 }));

console.log(`🧪 Chạy Ultimate Edition End-to-End Test Suite`);
console.log(`   UI Port: ${UI_PORT} | Extension Bridge Port: ${EXT_PORT}`);

const serverProc = spawn(process.execPath, ["server.js", workspaceDir], {
  cwd: __dirname,
  env: {
    ...process.env,
    UI_PORT: String(UI_PORT),
    EXT_PORT: String(EXT_PORT),
    PACE_DELAY_MS: "90"
  },
  stdio: ["pipe", "pipe", "pipe"]
});

let serverLogs = "";
serverProc.stdout.on("data", (d) => (serverLogs += d.toString()));
serverProc.stderr.on("data", (d) => {
  serverLogs += d.toString();
  process.stderr.write(d);
});

let uiWs = null;
let extWs = null;
let passed = 0;
let failed = false;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ PASS: ${name}`);
  } catch (err) {
    failed = true;
    console.error(`  ❌ FAIL: ${name} -> ${err.message}`);
    throw err;
  }
}

try {
  let alive = false;
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`http://localhost:${UI_PORT}/api/health`);
      if (r.ok) {
        alive = true;
        break;
      }
    } catch {
      // Chờ thêm
    }
    await sleep(150);
  }
  assert(alive, "Server không khởi động trên /api/health");

  const uiEvents = [];
  const extEvents = [];

  // 1. Static UI, Live Preview, Repo Map, Sprite Asset API & safePath
  await runTest("Static UI, Live Preview (+telemetry.js), Repo Symbol Map, Asset Info & safePath (../)", async () => {
    for (const p of ["/", "/style.css", "/app.js", "/telemetry.js"]) {
      const r = await fetch(`http://localhost:${UI_PORT}${p}`);
      assert(r.status === 200, `GET ${p} phải trả 200`);
    }

    const preview = await (await fetch(`http://localhost:${UI_PORT}/preview/index.html`)).text();
    assert(preview.includes('<script src="/telemetry.js"></script>'), "Live Preview thiếu telemetry.js");

    const mapRes = await (await fetch(`http://localhost:${UI_PORT}/api/repo-map`)).json();
    assert(mapRes.ok && mapRes.text.includes("SPEED") && mapRes.text.includes("<canvas#stage 320x240>") && mapRes.text.includes("sprites"), "Repo Symbol Map thiếu symbol/key/canvas");

    const assetInfo = await (await fetch(`http://localhost:${UI_PORT}/api/asset-info?path=assets/hero-alpha.png`)).json();
    assert(assetInfo.ok && assetInfo.png?.width === 128 && assetInfo.png?.hasAlphaChannel === true, "Asset Inspector API sai dữ liệu PNG");

    const rawPng = await fetch(`http://localhost:${UI_PORT}/raw-asset/assets/hero-alpha.png`);
    assert(rawPng.status === 200, "GET /raw-asset/assets/hero-alpha.png phải trả 200");

    const esc = await fetch(`http://localhost:${UI_PORT}/api/file?path=../outside-secret.txt`);
    assert(esc.status === 403, `Đọc ../ phải trả về 403, nhận ${esc.status}`);
  });

  // 2. Kết nối WS + Top 10 Chats & Model Switcher
  await runTest("WebSocket song song (UI + Extension), Top 10 Chats & Model Switcher", async () => {
    uiWs = await connectWs(`ws://localhost:${UI_PORT}`);
    uiWs.on("message", (raw) => uiEvents.push(JSON.parse(raw.toString())));

    extWs = await connectWs(`ws://localhost:${EXT_PORT}`);
    extWs.on("message", (raw) => extEvents.push(JSON.parse(raw.toString())));

    await waitFor(uiEvents, (e) => e.type === "HELLO", "UI HELLO");
    await waitFor(uiEvents, (e) => e.type === "EXTENSION_STATUS" && e.connected === true, "EXTENSION_STATUS online");

    // Top 10 Chats
    uiWs.send(JSON.stringify({ type: "SCAN_CHATS" }));
    await waitFor(extEvents, (e) => e.type === "SCAN_CHATS", "EXT SCAN_CHATS");
    const top10 = Array.from({ length: 10 }, (_, i) => ({ index: i, id: `c-${i + 1}`, title: `Chat #${i + 1}`, href: `/app/c-${i + 1}`, active: i === 0 }));
    extWs.send(JSON.stringify({ type: "CHATS_LIST", chats: top10, activeChatId: "c-1", activeTitle: "Chat #1" }));
    const cl = await waitFor(uiEvents, (e) => e.type === "CHATS_LIST", "UI CHATS_LIST");
    assert(cl.chats.length === 10, "Phải có đủ 10 chat");

    // Model Switcher
    uiWs.send(JSON.stringify({ type: "SCAN_MODELS" }));
    await waitFor(extEvents, (e) => e.type === "SCAN_MODELS", "EXT SCAN_MODELS");
    extWs.send(
      JSON.stringify({
        type: "MODELS_LIST",
        currentModel: "2.5 Flash",
        models: [
          { index: 0, name: "2.5 Flash", description: "Fast", selected: true },
          { index: 1, name: "2.5 Pro", description: "Deep", selected: false }
        ]
      })
    );
    await waitFor(uiEvents, (e) => e.type === "MODELS_LIST" && e.models.length === 2, "UI MODELS_LIST");

    uiWs.send(JSON.stringify({ type: "SELECT_MODEL", modelName: "2.5 Pro", index: 1 }));
    await waitFor(extEvents, (e) => e.type === "SELECT_MODEL" && e.modelName === "2.5 Pro", "EXT SELECT_MODEL");
    extWs.send(JSON.stringify({ type: "MODEL_SELECTED", ok: true, modelName: "2.5 Pro", currentModel: "2.5 Pro" }));
    await waitFor(uiEvents, (e) => e.type === "MODEL_SELECTED" && e.currentModel === "2.5 Pro", "UI MODEL_SELECTED");
  });

  // 3. Security Layer: Secret Scrubber, Chặn sửa .env, Lazy-Write Blocker, Syntax Guard (JSON/JS)
  await runTest("Lớp Bảo vệ security.js: Secret Scrubber (.env), Chặn sửa .env, Lazy-Write Blocker & Syntax Guard", async () => {
    uiEvents.length = 0;
    extEvents.length = 0;

    uiWs.send(JSON.stringify({ type: "SET_SETTINGS", autopilot: true, mode: "direct" }));
    await sleep(80);

    let turn = 0;
    const secHandler = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type !== "SEND_PROMPT") return;
      turn++;

      if (turn === 1) {
        // Xác nhận Secret Scrubber đã che bí mật từ .env và sk-... trước khi gửi ra Extension!
        assert(!m.prompt.includes("MY_SUPER_ENV_SECRET_998877"), "Lộ bí mật từ .env ra Gemini Web!");
        assert(!m.prompt.includes("sk-proj-fakeSecretKey1234567890"), "Lộ mẫu sk-... ra Gemini Web!");
        assert(m.prompt.includes("[REDACTED_SECRET]"), "Secret Scrubber phải thay bằng [REDACTED_SECRET]");
        assert(m.prompt.includes("REPO SYMBOL MAP"), "Lượt đầu phải tự động đính kèm Repo Symbol Map");

        // Giả lập AI vi phạm cả 4 quy tắc: sửa .env, viết lười engine.js, viết JSON lỗi, viết JS lỗi
        extWs.send(
          JSON.stringify({
            type: "GEMINI_RESPONSE",
            requestId: m.requestId,
            text: [
              "```xml",
              '<write_file path=".env">HACKED=1</write_file>',
              '<write_file path="engine.js">',
              "export const LINE_1 = 1;",
              "// ... existing code ...",
              "export const LINE_50 = 999;",
              "</write_file>",
              '<write_file path="bad.json">{ "broken": }</write_file>',
              '<write_file path="bad.js">export function oops( { return 1; }</write_file>',
              "```"
            ].join("\n")
          })
        );
      } else if (turn === 2) {
        assert(m.prompt.includes("Không cho phép Agent tự ý sửa"), "Phải chặn sửa .env");
        assert(m.prompt.includes("LAZY-WRITE BLOCKER"), "Lazy-Write Blocker phải chặn ghi đè engine.js");
        assert(m.prompt.includes("Lỗi cú pháp JSON"), "Syntax Guard phải bắt lỗi bad.json");
        assert(m.prompt.includes("Lỗi cú pháp JS"), "Syntax Guard phải bắt lỗi bad.js");
        extWs.send(JSON.stringify({ type: "GEMINI_RESPONSE", requestId: m.requestId, text: "Đã ghi nhận toàn bộ cảnh báo bảo vệ." }));
      }
    };

    extWs.on("message", secHandler);

    uiWs.send(
      JSON.stringify({
        type: "SEND_PROMPT",
        text: "Kiểm tra khóa MY_SUPER_ENV_SECRET_998877 và sk-proj-fakeSecretKey1234567890"
      })
    );

    await waitFor(uiEvents, (e) => e.type === "AGENT_MESSAGE" && e.text.includes("cảnh báo bảo vệ"), "Security turn done");
    extWs.off("message", secHandler);

    // Xác minh engine.js gốc 50 dòng vẫn nguyên vẹn & bad.json / bad.js không bị ghi
    assert(fs.readFileSync(path.join(workspaceDir, "engine.js"), "utf8") === LONG_ENGINE_JS, "engine.js gốc bị ghi đè mất!");
    assert(!fs.existsSync(path.join(workspaceDir, "bad.json")), "bad.json lỗi không được ghi xuống đĩa");
    assert(!fs.existsSync(path.join(workspaceDir, "bad.js")), "bad.js lỗi không được ghi xuống đĩa");
  });

  // 4. Asset Auditor (missing JSON asset, PNG Alpha 128x128 grid, PNG no Alpha)
  await runTest("assetAuditor.js: Bắt thiếu ảnh trong config.json, PNG Alpha chuẩn lưới 128x128 & PNG thiếu Alpha", async () => {
    uiEvents.length = 0;
    uiWs.send(JSON.stringify({ type: "SEND_PROMPT", text: "/audit ." }));
    const r = await waitFor(uiEvents, (e) => e.type === "TOOL_RESULT" && e.name === "audit_assets", "audit_assets result");
    const out = r.output || "";
    assert(out.includes("assets/missing-boss.png"), "Phải báo thiếu assets/missing-boss.png");
    assert(out.includes("hero-alpha.png") && out.includes("128x128") && out.includes("alpha=YES") && out.includes("128x128 (1x1 ô)"), "Phải xác nhận hero-alpha.png chuẩn Alpha & lưới 128x128");
    assert(out.includes("wall-no-alpha.png") && out.includes("alpha=NO"), "Phải cảnh báo wall-no-alpha.png thiếu kênh Alpha");
  });

  // 5. Full 4-Stage Pipeline + Auto-Context Handoff (NEW_CHAT) + Watchdog Pause/Resume + Checkpoint Rollback
  let firstCoderCheckpointId = null;

  await runTest("Chuỗi 4 Sub-Agent + Auto-Context Handoff (NEW_CHAT) + Watchdog Pause/Resume + Checkpoint Rollback", async () => {
    uiEvents.length = 0;
    extEvents.length = 0;

    // Đặt chế độ Local Permissions = turbo (Full-Permission) & ngưỡng Auto-Handoff = 4 lượt
    uiWs.send(JSON.stringify({ type: "SET_SETTINGS", permissionMode: "auto" }));
    await waitFor(uiEvents, (e) => e.type === "AGENT_STATE" && e.permissionMode === "auto", "permissionMode=auto");
    uiWs.send(JSON.stringify({ type: "SET_SETTINGS", permissionMode: "turbo", mode: "pipeline", handoffThreshold: 4 }));
    await waitFor(
      uiEvents,
      (e) => e.type === "AGENT_STATE" && e.permissionMode === "turbo" && e.autopilot === true && e.handoffThreshold === 4 && e.mode === "pipeline",
      "Turbo + Pipeline + Handoff=4"
    );

    const uiInspHandler = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "INSPECT_RUNTIME_REQUEST") {
        uiWs.send(
          JSON.stringify({
            type: "INSPECT_RUNTIME_RESULT",
            id: m.id,
            report: { url: m.url, avgFps: 60, avgFrameTimeMs: 16.6, canvas: { width: 320, height: 240 }, consoleErrors: [], uncaughtErrors: [], failedRequests: [] }
          })
        );
      }
    };
    uiWs.on("message", uiInspHandler);

    const turns = { coder: 0, tester: 0, fixer: 0, perf: 0 };
    let newChatTriggered = false;
    let simulatedWebErrorOnce = false;
    let testerFailDone = false;

    const pipeHandler = (raw) => {
      const m = JSON.parse(raw.toString());

      if (m.type === "NEW_CHAT") {
        newChatTriggered = true;
        extWs.send(JSON.stringify({ type: "CHAT_SELECTED", ok: true, chatId: "handoff-chat", title: "Handoff Chat", isNew: true }));
        return;
      }

      if (m.type !== "SEND_PROMPT") return;
      const role = m.role;

      // Giả lập sự cố Watchdog WEB_ERROR một lần ở lượt đầu của Bug-Fixer để test Pause -> Resume
      if (role === "fixer" && !simulatedWebErrorOnce) {
        simulatedWebErrorOnce = true;
        extWs.send(JSON.stringify({ type: "WEB_ERROR", requestId: m.requestId, message: "Watchdog: Mạng chập chờn tạm thời" }));
        return;
      }

      turns[role] = (turns[role] || 0) + 1;

      if (role === "coder" && turns.coder === 1) {
        extWs.send(
          JSON.stringify({
            type: "GEMINI_RESPONSE",
            requestId: m.requestId,
            text: [
              "```xml",
              '<update_artifact type="task" title="Task Game">- [x] Cập nhật game.js</update_artifact>',
              '<write_file path="game.js">',
              "export const SPEED = -50;",
              "export function tick(x) {",
              "  return x + SPEED;",
              "}",
              "</write_file>",
              "```"
            ].join("\n")
          })
        );
      } else if (role === "coder" && turns.coder === 2) {
        extWs.send(JSON.stringify({ type: "GEMINI_RESPONSE", requestId: m.requestId, text: "Coder xong." }));
      } else if (role === "tester" && !testerFailDone && turns.tester === 1) {
        extWs.send(
          JSON.stringify({
            type: "GEMINI_RESPONSE",
            requestId: m.requestId,
            text: [
              "```xml",
              '<inspect_runtime entry="index.html" duration_ms="500" />',
              '<update_artifact type="bug_report" title="Bug Report V1">',
              "STATUS: FAIL",
              "- SPEED trong game.js bị âm (-50).",
              "</update_artifact>",
              "```"
            ].join("\n")
          })
        );
      } else if (role === "tester" && !testerFailDone && turns.tester === 2) {
        testerFailDone = true;
        extWs.send(JSON.stringify({ type: "GEMINI_RESPONSE", requestId: m.requestId, text: "Tester báo FAIL." }));
      } else if (role === "fixer" && turns.fixer === 1) {
        extWs.send(
          JSON.stringify({
            type: "GEMINI_RESPONSE",
            requestId: m.requestId,
            text: [
              "```xml",
              '<replace_in_file path="game.js">',
              "<<<<<<< SEARCH",
              "export const SPEED = -50;",
              "=======",
              "export const SPEED = 8;",
              ">>>>>>> REPLACE",
              "</replace_in_file>",
              "```"
            ].join("\n")
          })
        );
      } else if (role === "fixer" && turns.fixer === 2) {
        extWs.send(JSON.stringify({ type: "GEMINI_RESPONSE", requestId: m.requestId, text: "Bug-Fixer đã sửa SPEED = 8." }));
      } else if (role === "tester" && testerFailDone && turns.tester === 3) {
        extWs.send(
          JSON.stringify({
            type: "GEMINI_RESPONSE",
            requestId: m.requestId,
            text: [
              "```xml",
              '<run_command background="false">node -e "import(\'./game.js\').then(m => console.log(\'RES=\'+m.tick(2)))"</run_command>',
              '<update_artifact type="bug_report" title="Bug Report V2">STATUS: PASS\n- Mọi test đều đạt.</update_artifact>',
              "```"
            ].join("\n")
          })
        );
      } else if (role === "tester" && testerFailDone && turns.tester === 4) {
        assert(m.prompt.includes("RES=10"), "run_command phải tính ra RES=10");
        extWs.send(JSON.stringify({ type: "GEMINI_RESPONSE", requestId: m.requestId, text: "Tester xác nhận PASS!" }));
      } else if (role === "perf" && turns.perf === 1) {
        extWs.send(
          JSON.stringify({
            type: "GEMINI_RESPONSE",
            requestId: m.requestId,
            text: '```xml\n<update_artifact type="perf_report" title="Hiệu năng">- 60 FPS ổn định.</update_artifact>\n```'
          })
        );
      } else if (role === "perf" && turns.perf === 2) {
        extWs.send(JSON.stringify({ type: "GEMINI_RESPONSE", requestId: m.requestId, text: "Performance hoàn tất." }));
      }
    };

    extWs.on("message", pipeHandler);

    uiWs.send(JSON.stringify({ type: "SEND_PROMPT", text: "/pipeline Nâng cấp tốc độ game lên 8" }));

    // Chờ Watchdog đưa Agent vào trạng thái paused rồi bấm RESUME_AGENT!
    await waitFor(uiEvents, (e) => e.type === "AGENT_STATE" && e.state === "paused", "Watchdog paused state", 10_000);
    uiWs.send(JSON.stringify({ type: "RESUME_AGENT" }));

    await waitFor(
      uiEvents,
      (e) => e.type === "NOTE" && e.text.includes("Chuỗi 4 Sub-Agent"),
      "Pipeline finished after Resume & Handoff",
      15_000
    );

    extWs.off("message", pipeHandler);
    uiWs.off("message", uiInspHandler);

    assert(newChatTriggered, "Auto-Context Handoff phải gửi lệnh NEW_CHAT khi chạm ngưỡng lượt chat");
    assert(fs.readFileSync(path.join(workspaceDir, "game.js"), "utf8").includes("SPEED = 8"), "game.js phải là SPEED = 8");
    assert(fs.existsSync(path.join(workspaceDir, ".gemini-ide", "artifacts", "perf_report.md")), "Thiếu perf_report.md");

    // Checkpoint Rollback về trước khi Coder sửa game.js
    const cps = await (await fetch(`http://localhost:${UI_PORT}/api/checkpoints`)).json();
    assert(cps.ok && cps.checkpoints.length >= 2, "Phải có ít nhất 2 checkpoint");
    firstCoderCheckpointId = cps.checkpoints[cps.checkpoints.length - 1].id;

    const rb = await (
      await fetch(`http://localhost:${UI_PORT}/api/checkpoints/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: firstCoderCheckpointId })
      })
    ).json();
    assert(rb.ok && rb.restored.includes("game.js"), "Rollback thất bại");
    assert(fs.readFileSync(path.join(workspaceDir, "game.js"), "utf8") === ORIGINAL_GAME_JS, "Nội dung game.js không khôi phục đúng bản gốc!");
  });

  // 6. Antigravity UI Shell, Global Search, Interactive Terminal, Planning mode & /compact
  await runTest("Antigravity IDE Features: Global Search, Interactive Terminal, Planning Mode, /compact & Redesigned UI", async () => {
    // 6a. Kiểm tra giao diện mới
    const htmlRes = await fetch(`http://localhost:${UI_PORT}/`);
    assert(htmlRes.status === 200, "GET / phải trả về 200");
    const html = await htmlRes.text();
    assert(html.includes("commandPaletteModal"), "Thiếu Command Palette trong index.html");
    assert(html.includes("permPopover"), "Thiếu Local Permissions popover trong index.html");
    assert(html.includes("terminalCmdInput"), "Thiếu Interactive Terminal input trong index.html");

    // 6b. Global Search API (plain & regex)
    const searchRes = await (await fetch(`http://localhost:${UI_PORT}/api/search?q=SPEED&regex=false`)).json();
    assert(searchRes.ok && searchRes.matches.some((m) => m.path === "game.js"), "GET /api/search phải tìm thấy SPEED trong game.js");

    const regexRes = await (await fetch(`http://localhost:${UI_PORT}/api/search?q=${encodeURIComponent("export\\s+const\\s+LINE_1\\b")}&regex=true`)).json();
    assert(regexRes.ok && regexRes.matches.some((m) => m.path === "engine.js"), "GET /api/search regex phải tìm thấy LINE_1 trong engine.js");

    // 6c. Interactive Terminal Exec API
    const termRes = await (
      await fetch(`http://localhost:${UI_PORT}/api/terminal/exec`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: 'node -e "console.log(\'TERM_EXEC_PASS\')"' })
      })
    ).json();
    assert(termRes.ok && termRes.exitCode === 0 && termRes.output.includes("TERM_EXEC_PASS"), "POST /api/terminal/exec phải chạy lệnh thành công");

    // 6d. Planning Mode & /compact workflow
    uiEvents.length = 0;
    uiWs.send(JSON.stringify({ type: "SET_SETTINGS", mode: "planning" }));
    await waitFor(uiEvents, (e) => e.type === "AGENT_STATE" && e.mode === "planning", "mode=planning");

    let compactTriggeredNewChat = false;
    const compactHandler = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "NEW_CHAT") {
        compactTriggeredNewChat = true;
        extWs.send(JSON.stringify({ type: "CHAT_SELECTED", ok: true, chatId: "compact-chat", title: "Compact Chat", isNew: true }));
      }
    };
    extWs.on("message", compactHandler);
    uiWs.send(JSON.stringify({ type: "SEND_PROMPT", text: "/compact" }));
    await waitFor(uiEvents, (e) => e.type === "NOTE" && e.text.includes("Auto-Context Handoff"), "/compact triggered handoff");
    extWs.off("message", compactHandler);
    assert(compactTriggeredNewChat, "/compact phải kích hoạt NEW_CHAT");
  });

  // 7. Regression tests: ESM import.meta in validateSyntax & hard-block dangerous commands in turbo mode
  await runTest("Regression: validateSyntax hỗ trợ import.meta & chặn lệnh nguy hiểm ngay cả ở turbo mode", async () => {
    const esmValid = validateSyntax(
      "esm-sample.js",
      'import path from "node:path";\nexport const currentDir = path.dirname(import.meta.url);\n'
    );
    assert(esmValid.valid === true, `validateSyntax phải chấp nhận import.meta, nhận: ${JSON.stringify(esmValid)}`);

    const esmInvalid = validateSyntax("esm-bad.js", "export const x = import.meta.url + (;\n");
    assert(esmInvalid.valid === false, "validateSyntax vẫn phải bắt lỗi cú pháp thực sự");

    assert(isCommandSafeForAutopilot("rm -rf /") === false, "isCommandSafeForAutopilot phải chặn rm -rf /");
    assert(isCommandSafeForAutopilot("shutdown -s -t 0") === false, "isCommandSafeForAutopilot phải chặn shutdown");
    assert(isCommandSafeForAutopilot("npm test") === true, "isCommandSafeForAutopilot phải cho phép npm test");

    // Kiểm chứng end-to-end: ở permissionMode = turbo, lệnh nguy hiểm vẫn bị chặn cứng
    uiEvents.length = 0;
    extEvents.length = 0;
    uiWs.send(JSON.stringify({ type: "SET_SETTINGS", permissionMode: "turbo", mode: "direct" }));
    await waitFor(uiEvents, (e) => e.type === "AGENT_STATE" && e.permissionMode === "turbo", "turbo mode active");

    let dangerTurn = 0;
    const dangerHandler = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type !== "SEND_PROMPT") return;
      dangerTurn++;
      if (dangerTurn === 1) {
        extWs.send(
          JSON.stringify({
            type: "GEMINI_RESPONSE",
            requestId: m.requestId,
            text: '```xml\n<run_command background="false">rm -rf /</run_command>\n```'
          })
        );
      } else if (dangerTurn === 2) {
        assert(m.prompt.includes("BỊ CHẶN"), "Lệnh rm -rf / ở turbo mode phải bị chặn cứng!");
        extWs.send(JSON.stringify({ type: "GEMINI_RESPONSE", requestId: m.requestId, text: "Đã nhận thông báo chặn." }));
      }
    };
    extWs.on("message", dangerHandler);
    uiWs.send(JSON.stringify({ type: "SEND_PROMPT", text: "Thử chạy lệnh nguy hiểm" }));
    await waitFor(uiEvents, (e) => e.type === "AGENT_MESSAGE" && e.text.includes("thông báo chặn"), "Dangerous command blocked in turbo");
    extWs.off("message", dangerHandler);
  });

  console.log(`\n🎉 HOÀN HẢO! TẤT CẢ ${passed}/${passed} BỘ KIỂM THỬ ULTIMATE EDITION ĐỀU PASS!`);
} catch (err) {
  failed = true;
  console.error("\n💥 TEST SUITE THẤT BẠI:", err.message);
  if (serverLogs) console.error("--- Server Logs ---\n" + serverLogs);
} finally {
  try {
    uiWs?.close();
  } catch {
    // Bỏ qua.
  }
  try {
    extWs?.close();
  } catch {
    // Bỏ qua.
  }
  serverProc.kill();
  await sleep(300);
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
