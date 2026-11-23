const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, rm, rmdir } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

// Each run owns one private SQLite file and one loopback port assigned by the OS.
async function createServerFixture() {
  const root = path.resolve(__dirname, "..");
  const folder = await mkdtemp(path.join(os.tmpdir(), "mukosvod-qa-"));
  const dbPath = path.join(folder, "qa.sqlite");
  let child;
  let exit;
  let baseUrl;
  async function start() {
    child = spawn(process.execPath, ["--experimental-sqlite", "server.cjs"], {
      cwd: root, env: { ...process.env, PORT: "0", DB_PATH: dbPath },
      windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
    });
    exit = once(child, "exit");
    let output = "";
    let errors = "";
    child.stderr.on("data", data => { errors += data; });
    const deadline = AbortSignal.timeout(15000);
    const ready = new Promise((resolve, reject) => {
      child.stdout.on("data", data => {
        output += data;
        const found = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (found) resolve(found[0]);
      });
      deadline.addEventListener("abort", () => reject(new Error("Сервер не сообщил порт. " + errors)), { once: true });
    });
    baseUrl = await Promise.race([ready, exit.then(() => { throw new Error("Запуск сервера прерван. " + errors); })]);
  }
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exit;
    }
    child = null;
  }
  async function dispose() {
    await stop();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      await rm(dbPath + suffix, { force: true });
    }
    await rmdir(folder);
  }
  return { start, stop, dispose, get url() { return baseUrl; } };
}
module.exports = { createServerFixture };
