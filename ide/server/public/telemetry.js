(() => {
  if (window.__ANTIGRAVITY_TELEMETRY_INSTALLED__) return;
  window.__ANTIGRAVITY_TELEMETRY_INSTALLED__ = true;

  const MAX_ITEMS = 100;
  const consoleErrors = [];
  const uncaughtErrors = [];
  const failedRequests = [];

  let frameSamples = [];
  let lastFrameAt = performance.now();
  let latestAvgFps = 0;
  let latestFrameMs = 0;

  function pushLimited(arr, item) {
    arr.push(item);
    if (arr.length > MAX_ITEMS) arr.shift();
  }

  function postToParent(type, payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          { source: "ANTIGRAVITY_TELEMETRY", type, payload, ts: Date.now() },
          "*"
        );
      }
    } catch {
      // Bỏ qua nếu không nằm trong iframe.
    }
  }

  // 1. Bắt console.error
  const origConsoleError = console.error.bind(console);
  console.error = (...args) => {
    const text = args
      .map((a) => {
        if (a instanceof Error) return `${a.name}: ${a.message}`;
        if (typeof a === "object") {
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        }
        return String(a);
      })
      .join(" ");
    pushLimited(consoleErrors, { message: text.slice(0, 600), ts: Date.now() });
    postToParent("CONSOLE_ERROR", { message: text.slice(0, 600) });
    origConsoleError(...args);
  };

  // 2. Bắt lỗi JS chưa bắt & lỗi tải tài nguyên (img/script/link 404)
  window.addEventListener(
    "error",
    (event) => {
      if (event.target && event.target !== window) {
        const tag = event.target.tagName || "RESOURCE";
        const src = event.target.src || event.target.href || "";
        if (src) {
          const item = { type: tag.toLowerCase(), url: src, status: 404, ts: Date.now() };
          pushLimited(failedRequests, item);
          postToParent("RESOURCE_ERROR", item);
        }
        return;
      }
      const item = {
        message: event.message || "Uncaught Error",
        source: event.filename || "",
        line: event.lineno || 0,
        col: event.colno || 0,
        ts: Date.now()
      };
      pushLimited(uncaughtErrors, item);
      postToParent("UNCAUGHT_ERROR", item);
    },
    true
  );

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason);
    const item = { message: `UnhandledRejection: ${reason}`.slice(0, 600), ts: Date.now() };
    pushLimited(uncaughtErrors, item);
    postToParent("UNCAUGHT_ERROR", item);
  });

  // 3. Bắt fetch & XHR lỗi 4xx/5xx
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      try {
        const res = await origFetch(...args);
        if (!res.ok) {
          const item = { type: "fetch", url: reqUrl, status: res.status, ts: Date.now() };
          pushLimited(failedRequests, item);
          postToParent("RESOURCE_ERROR", item);
        }
        return res;
      } catch (err) {
        const item = { type: "fetch", url: reqUrl, status: 0, error: err?.message || String(err), ts: Date.now() };
        pushLimited(failedRequests, item);
        postToParent("RESOURCE_ERROR", item);
        throw err;
      }
    };
  }

  // 4. Đo FPS & Frame Time (ms) liên tục bằng requestAnimationFrame
  function rafLoop(now) {
    const dt = now - lastFrameAt;
    lastFrameAt = now;
    if (dt > 0 && dt < 2000) {
      frameSamples.push(dt);
      if (frameSamples.length > 60) frameSamples.shift();
    }
    window.requestAnimationFrame(rafLoop);
  }
  window.requestAnimationFrame(rafLoop);

  function collectCanvasStats() {
    const canvases = [...document.querySelectorAll("canvas")];
    if (canvases.length === 0) return null;
    const primary = canvases.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return {
      count: canvases.length,
      width: primary.width,
      height: primary.height,
      clientWidth: Math.round(primary.clientWidth),
      clientHeight: Math.round(primary.clientHeight)
    };
  }

  function captureCanvasScreenshot() {
    const canvases = [...document.querySelectorAll("canvas")];
    if (canvases.length === 0) return null;
    const primary = canvases.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    try {
      return primary.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  function buildReport({ includeScreenshot = false } = {}) {
    if (frameSamples.length > 0) {
      const avgDt = frameSamples.reduce((a, b) => a + b, 0) / frameSamples.length;
      latestFrameMs = Number(avgDt.toFixed(2));
      latestAvgFps = avgDt > 0 ? Math.round(1000 / avgDt) : 0;
    }
    return {
      url: window.location.href,
      avgFps: latestAvgFps,
      avgFrameTimeMs: latestFrameMs,
      canvas: collectCanvasStats(),
      consoleErrors: [...consoleErrors],
      uncaughtErrors: [...uncaughtErrors],
      failedRequests: [...failedRequests],
      screenshotDataUrl: includeScreenshot ? captureCanvasScreenshot() : null
    };
  }

  setInterval(() => {
    postToParent("TELEMETRY_TICK", buildReport({ includeScreenshot: false }));
  }, 500);

  // Lắng nghe yêu cầu thu thập snapshot từ IDE
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.source !== "ANTIGRAVITY_IDE") return;
    if (data.type === "COLLECT_SNAPSHOT") {
      postToParent("SNAPSHOT_RESULT", {
        requestId: data.requestId || null,
        report: buildReport({ includeScreenshot: Boolean(data.includeScreenshot) })
      });
    }
  });
})();
