import { app, Session } from "electron";
import { ElectronBlocker, fullLists } from "@ghostery/adblocker-electron";
import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";

// Filter lists are downloaded again once the cached engine is older than this
const CACHE_MAX_AGE = 24 * 60 * 60 * 1000;

let blocker: ElectronBlocker | null = null;
const enabledSessions = new WeakSet<Session>();

async function loadBlocker(): Promise<ElectronBlocker> {
  if (blocker) return blocker;

  const cachePath = path.join(app.getPath("userData"), "adblocker-engine.bin");
  const readCache = async () => ElectronBlocker.deserialize(new Uint8Array(await fs.readFile(cachePath)));
  const cacheAge = await fs.stat(cachePath).then(
    stat => Date.now() - stat.mtimeMs,
    () => Infinity
  );

  if (cacheAge < CACHE_MAX_AGE) {
    try {
      blocker = await readCache();
    } catch (error) {
      log.warn("[AdBlocker] Cached engine is unreadable, downloading filter lists", error);
    }
  }

  if (!blocker) {
    try {
      blocker = await ElectronBlocker.fromLists(fetch, fullLists, { enableCompression: true });
      await fs.writeFile(cachePath, blocker.serialize());
    } catch (error) {
      // Filter lists could not be downloaded, fall back to the last cached engine
      log.warn("[AdBlocker] Failed to download filter lists, using cached engine", error);
      blocker = await readCache();
    }
  }

  blocker.on("request-blocked", request => log.debug("[AdBlocker] blocked", request.url));
  blocker.on("request-redirected", request => log.debug("[AdBlocker] redirected", request.url));
  blocker.on("request-whitelisted", request => log.debug("[AdBlocker] whitelisted", request.url));

  return blocker;
}

export async function enableAdBlocker(session: Session): Promise<void> {
  if (enabledSessions.has(session)) return;

  try {
    log.info("[AdBlocker] Initializing");
    (await loadBlocker()).enableBlockingInSession(session);
    enabledSessions.add(session);
    log.info("[AdBlocker] Enabled");
  } catch (error) {
    log.error("[AdBlocker] Failed to enable", error);
  }
}
