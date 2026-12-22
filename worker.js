/* Cinehound provider worker — one provider per thread so a hang or crash can't take the server down. */
const { parentPort, workerData } = require("worker_threads");

const { file, args } = workerData;

(async () => {
  try {
    const mod = require(file);
    const fn = (mod && (mod.getStreams || (mod.default && mod.default.getStreams))) || globalThis.getStreams;
    if (typeof fn !== "function") throw new Error("provider does not export getStreams");
    const res = await fn(...args);
    const list = Array.isArray(res) ? res : [];
    parentPort.postMessage({ ok: true, streams: list });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: String((err && err.message) || err || "unknown error").slice(0, 300) });
  }
})();
